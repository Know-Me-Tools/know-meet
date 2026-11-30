import type { Page, Request } from "@playwright/test";
import { observeWorkerCoverage } from "./history-worker-coverage";

type Message = { method?: string; params?: Record<string, unknown> };
type WorkerRequest = {
  targetId: string;
  requestId: string;
  method: string;
  url: string;
  finished: boolean;
};
export async function observeHistory(page: Page, markers: readonly string[], onLeak?: () => void) {
  const context = page.context();
  const debuggerSession = await context.newCDPSession(page);
  const matches: { channel: string; marker: string; request?: WorkerRequest }[] = [];
  const channels = new Set<string>();
  const gaps: string[] = [];
  function inspect(channel: string, value: unknown, request?: WorkerRequest) {
    channels.add(channel);
    const raw = typeof value === "string" ? value : (JSON.stringify(value) ?? "");
    let text = raw;
    try {
      text += ` ${decodeURIComponent(raw)}`;
    } catch {
      /* Literal percent. */
    }
    for (const marker of markers)
      if (text.includes(marker)) {
        matches.push(request ? { channel, marker, request } : { channel, marker });
        onLeak?.();
      }
  }
  function record(scope: string, message: Message, targetId?: string) {
    const p = message.params;
    if (!p) return;
    if (message.method === "Network.requestWillBeSent") {
      const r = p["request"] as {
        url: string;
        method: string;
        headers: unknown;
        postData?: string;
        hasPostData?: boolean;
        postDataEntries?: { bytes?: string }[];
      };
      if (!/^https?:/.test(r.url)) return;
      const request =
        scope === "worker" && targetId && typeof p["requestId"] === "string"
          ? { targetId, requestId: p["requestId"], method: r.method, url: r.url, finished: false }
          : undefined;
      inspect(`${scope}:url`, r.url);
      inspect(`${scope}:headers`, r.headers);
      inspect(`${scope}:body`, r.postData, request);
      if (p["type"] === "Ping") inspect(`${scope}:beacon`, r.postData);
      for (const [name, value] of Object.entries(r.headers ?? {})) {
        if (name.toLowerCase() === "referer") inspect(`${scope}:referrer`, value);
      }
      for (const part of r.postDataEntries ?? [])
        if (part.bytes)
          inspect(`${scope}:body`, Buffer.from(part.bytes, "base64").toString(), request);
      if (r.hasPostData && !r.postData && !r.postDataEntries?.length)
        gaps.push(`${scope}:opaque upload`);
    } else if (scope === "worker" && message.method === "Network.loadingFinished") {
      for (const { request } of matches)
        if (request && request.targetId === targetId && request.requestId === p["requestId"])
          request.finished = true;
    } else if (message.method === "Network.requestWillBeSentExtraInfo")
      inspect(`${scope}:headers`, p["headers"]);
    else if (message.method === "Network.webSocketCreated")
      inspect(`${scope}:socket-url`, p["url"]);
    else if (message.method === "Network.webSocketWillSendHandshakeRequest")
      inspect(`${scope}:socket-headers`, p["request"]);
    else if (message.method === "Network.webSocketFrameSent") {
      const frame = p["response"] as { opcode: number; payloadData: string };
      inspect(
        `${scope}:socket`,
        frame.opcode === 2
          ? Buffer.from(frame.payloadData, "base64").toString()
          : frame.payloadData,
      );
    }
  }
  // Playwright can resume a new worker before our nested CDP session is ready.
  // Its context-level HTTP observation also sees requests during that interval.
  function contextRequest(request: Request) {
    if (!/^https?:/.test(request.url())) return;
    const body = request.postDataBuffer();
    if (body) inspect("context:body", body.toString());
  }
  context.on("request", contextRequest);
  for (const event of [
    "Network.requestWillBeSent",
    "Network.requestWillBeSentExtraInfo",
    "Network.webSocketCreated",
    "Network.webSocketWillSendHandshakeRequest",
    "Network.webSocketFrameSent",
  ] as const) {
    debuggerSession.on(event, (p) => record("page", { method: event, params: p }));
  }
  const workers = observeWorkerCoverage(debuggerSession, record, gaps);
  await debuggerSession.send("Network.enable", { maxPostDataSize: 4_194_304 });
  await debuggerSession.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: false,
  });
  return {
    armedWorker: workers.armedWorker,
    completedWorkerPost(targetId: string, url: string, marker: string) {
      return matches.some(
        (match) =>
          match.channel === "worker:body" &&
          match.marker === marker &&
          match.request?.targetId === targetId &&
          match.request.method === "POST" &&
          match.request.url === url &&
          match.request.finished,
      );
    },
    async finish() {
      const targets = await workers.finish().finally(() => {
        context.off("request", contextRequest);
        return debuggerSession.detach();
      });
      return {
        matches: [...matches],
        channels: [...channels],
        gaps: [...gaps],
        targets,
        workerCount: targets.filter((target) => target.type.endsWith("worker")).length,
      };
    },
  };
}
