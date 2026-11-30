import type { CDPSession } from "@playwright/test";

type Envelope = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  error?: { message: string };
};
type Command = {
  id: number;
  method: string;
  result: "pending" | "acknowledged" | "failed";
  detail?: string;
};
type Worker = {
  id: string;
  type: string;
  pausedAtAttach: boolean;
  commands: Command[];
  networkEvents: number;
  detached: boolean;
};

/** The outer send only delivers an envelope. Its inner id and session identify the worker's actual reply. */
export function observeWorkerCoverage(
  cdp: CDPSession,
  inspect: (scope: string, message: Envelope, targetId: string) => void,
  gaps: string[],
) {
  const sessions = new Map<string, Worker>();
  const pending = new Map<number, { session: string; settle: (error?: string) => void }>();
  const setup = new Set<Promise<void>>();
  let nextId = 0;
  let closing = false;

  function send(
    session: string,
    target: Worker,
    method: string,
    params: Record<string, unknown> = {},
  ) {
    const command: Command = { id: ++nextId, method, result: "pending" };
    target.commands.push(command);
    return new Promise<boolean>((resolve) => {
      function settle(error?: string) {
        if (!pending.delete(command.id)) return;
        clearTimeout(deadline);
        command.result = error ? "failed" : "acknowledged";
        if (error) {
          command.detail = error;
          gaps.push(`${target.type} ${target.id} ${method}: ${error}`);
        }
        resolve(!error);
      }
      const deadline = setTimeout(() => settle("no protocol reply"), 5000);
      pending.set(command.id, { session, settle });
      void cdp
        .send("Target.sendMessageToTarget", {
          sessionId: session,
          message: JSON.stringify({ id: command.id, method, params }),
        })
        .catch((error: unknown) => settle(String(error)));
    });
  }

  cdp.on("Target.receivedMessageFromTarget", ({ message, sessionId }) => {
    const target = sessions.get(sessionId);
    if (!target) {
      gaps.push(`message from untracked target session ${sessionId}`);
      return;
    }
    const reply = JSON.parse(message) as Envelope;
    if (reply.id !== undefined) {
      const call = pending.get(reply.id);
      if (call?.session === sessionId) call.settle(reply.error?.message);
    } else if (reply.method?.startsWith("Network.")) {
      target.networkEvents++;
      inspect(target.type.endsWith("worker") ? "worker" : target.type, reply, target.id);
    }
  });
  cdp.on("Target.attachedToTarget", ({ sessionId, targetInfo, waitingForDebugger }) => {
    const target: Worker = {
      id: targetInfo.targetId,
      type: targetInfo.type,
      pausedAtAttach: waitingForDebugger,
      commands: [],
      networkEvents: 0,
      detached: false,
    };
    sessions.set(sessionId, target);
    if (!waitingForDebugger && target.type.endsWith("worker"))
      gaps.push(`${target.id} worker already running at attach`);
    const work = (async () => {
      await send(sessionId, target, "Network.enable", { maxPostDataSize: 4_194_304 });
      if (!target.detached) await send(sessionId, target, "Runtime.runIfWaitingForDebugger");
    })();
    setup.add(work);
    void work.finally(() => setup.delete(work));
  });
  cdp.on("Target.detachedFromTarget", ({ sessionId }) => {
    const target = sessions.get(sessionId);
    if (!target) return;
    target.detached = true;
    for (const call of pending.values())
      if (call.session === sessionId) call.settle("target detached before reply");
    if (
      !closing &&
      !target.commands.some(
        (c) => c.method === "Runtime.runIfWaitingForDebugger" && c.result === "acknowledged",
      )
    )
      gaps.push(`${target.id} detached before setup completed`);
  });

  return {
    async armedWorker(url: string) {
      const { targetInfos } = await cdp.send("Target.getTargets");
      const info = targetInfos.find((target) => target.type === "worker" && target.url === url);
      if (!info) return undefined;
      const worker = [...sessions.values()].find((target) => target.id === info.targetId);
      if (!worker || worker.detached || !worker.pausedAtAttach) return undefined;
      const acknowledged = (method: string) =>
        worker.commands.some(
          (command) => command.method === method && command.result === "acknowledged",
        );
      if (acknowledged("Network.enable") && acknowledged("Runtime.runIfWaitingForDebugger"))
        return worker.id;
      return undefined;
    },
    async finish() {
      // Drain the page session and all nested setup before intentionally ending coverage.
      const { targetInfos } = await cdp.send("Target.getTargets");
      const live = new Set(targetInfos.map((target) => target.targetId));
      for (const target of sessions.values())
        if (target.detached && live.has(target.id))
          gaps.push(`${target.id} still alive after observer detached`);
      while (setup.size) await Promise.all([...setup]);
      closing = true;
      await cdp.send("Target.setAutoAttach", {
        autoAttach: false,
        waitForDebuggerOnStart: false,
        flatten: false,
      });
      await cdp.send("Target.getTargets");
      for (const target of sessions.values())
        if (!target.detached) gaps.push(`${target.id} missing detach acknowledgement`);
      return [...sessions.values()];
    },
  };
}
