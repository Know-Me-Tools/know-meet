import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, Request, Route } from "@playwright/test";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";

const historyGroup = "know-meet-history";
export const releasedGroup = "know-meet-local-transcripts-v1";
const fixtureModule = "/__history_fixture__/pglite/";
const defaultDist = fileURLToPath(
  new URL("../../../apps/web/node_modules/@electric-sql/pglite/dist/", import.meta.url),
);

/** Independent client of the pinned worker protocol in a run-owned packaged profile. */
export async function catalogSql(
  page: Page,
  sql: string,
  group = historyGroup,
  committedSelect = false,
): Promise<string[][]> {
  return page.evaluate(
    async ({ sql, group, committedSelect, origin }) => {
      if (location.origin !== origin) throw Error("Fixture requires its packaged origin");
      const id = `history-fixture-${crypto.randomUUID()}`;
      const tab = new BroadcastChannel(`pglite-tab:${id}`);
      const leader = new BroadcastChannel(`pglite-broadcast:${group}`);
      const timeout = AbortSignal.timeout(20_000);
      let unlock = () => {};
      const finish = new Promise<void>((resolve) => {
        unlock = resolve;
      });
      let gotLock = () => {};
      const ready = new Promise<void>((resolve) => {
        gotLock = resolve;
      });
      const hold = navigator.locks.request(`pglite-tab-close:${id}`, async () => {
        gotLock();
        await finish;
      });
      const wait = (match: (m: Record<string, unknown>) => boolean) =>
        new Promise<Record<string, unknown>>((resolve, reject) => {
          const stop = () => {
            tab.removeEventListener("message", received);
            timeout.removeEventListener("abort", expired);
          };
          const expired = () => {
            stop();
            reject(Error(`BLOCKED: database observer timed out for ${group}`));
          };
          const received = (event: MessageEvent<Record<string, unknown>>) => {
            if (match(event.data)) {
              stop();
              resolve(event.data);
            }
          };
          if (timeout.aborted) return expired();
          timeout.addEventListener("abort", expired, { once: true });
          tab.addEventListener("message", received);
        });
      async function rpc(method: string, args: unknown[] = []) {
        const callId = crypto.randomUUID();
        const reply = wait((m) => m["callId"] === callId);
        tab.postMessage({ type: "rpc-call", callId, method, args });
        const m = await reply;
        if (m["type"] !== "rpc-return")
          throw Error(`Database observer: ${method} refused: ${JSON.stringify(m["error"])}`);
        return m["result"];
      }
      try {
        await ready;
        const connected = wait((m) => m["type"] === "connected");
        const hello = () => leader.postMessage({ type: "tab-here", id });
        const interval = setInterval(hello, 250);
        try {
          hello();
          await connected;
        } finally {
          clearInterval(interval);
        }
        const query = new TextEncoder().encode(sql);
        const packet = new Uint8Array(query.length + 6);
        packet[0] = 81;
        new DataView(packet.buffer).setUint32(1, query.length + 5);
        packet.set(query, 5);
        let raw: unknown;
        // A receipt read must not slip between commands on another tab's
        // transaction. Take the pinned client's normal lock order.
        if (committedSelect) await rpc("_acquireTransactionLock");
        try {
          await rpc("_acquireQueryLock");
          try {
            raw = await rpc("execProtocolRaw", [packet]);
          } finally {
            await rpc("_releaseQueryLock");
          }
        } finally {
          if (committedSelect) await rpc("_releaseTransactionLock");
        }
        if (!(raw instanceof Uint8Array)) throw Error("Database observer returned no response");
        const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
        const rows: string[][] = [];
        let completion = "",
          idle = false;
        for (let i = 0; i + 5 <= raw.length; ) {
          const n = view.getUint32(i + 1);
          if (n < 4 || i + 1 + n > raw.length) throw Error("Incomplete SQL response");
          if (raw[i] === 69)
            throw Error(
              `SQL fixture/observation failed: ${new TextDecoder().decode(raw.subarray(i + 5, i + n + 1)).replaceAll("\0", " ")}`,
            );
          if (committedSelect && raw[i] === 67)
            completion = new TextDecoder().decode(raw.subarray(i + 5, i + n));
          if (committedSelect && raw[i] === 90) idle = raw[i + 5] === 73;
          if (raw[i] === 68) {
            const row: string[] = [];
            const count = view.getUint16(i + 5);
            let p = i + 7;
            for (let k = 0; k < count; k++) {
              const size = view.getInt32(p);
              p += 4;
              row.push(size < 0 ? "" : new TextDecoder().decode(raw.subarray(p, p + size)));
              if (size >= 0) p += size;
            }
            rows.push(row);
          }
          i += n + 1;
        }
        if (committedSelect && (!idle || completion !== `SELECT ${rows.length}`))
          throw Error("Incomplete committed SELECT receipt");
        if (!/^\s*SELECT\b/i.test(sql)) await rpc("syncToFs");
        return rows;
      } finally {
        unlock();
        tab.close();
        leader.close();
        await hold;
      }
    },
    { group, sql, committedSelect, origin: historyEvidenceOrigin() },
  );
}
export const historySql = (page: Page, sql: string) => catalogSql(page, sql);

/** Bring a pinned PGlite worker up on the legacy data directory for cold readback.
 * It does not create the application's schema or implement its writer or migration. */
export const openLegacyObserver = (page: Page) => openStoreObserver(page, releasedGroup);

interface ObserverReceipt {
  group: string;
  isolated: boolean;
  scriptStartedAt: number | null;
  databaseReadyAt: number | null;
  error: string | null;
  failedRequests: { path: string; error: string | null }[];
}

export async function openStoreObserver(
  page: Page,
  group: typeof releasedGroup | typeof historyGroup,
  record?: (receipt: ObserverReceipt) => Promise<void>,
): Promise<() => Promise<void>> {
  const dist = path.resolve(process.env["HISTORY_PGLITE_DIST"] ?? defaultDist);
  const serve = async (route: Route) => {
    const suffix = new URL(route.request().url()).pathname.slice(fixtureModule.length);
    if (suffix === "observer.js") {
      await route.fulfill({
        contentType: "text/javascript",
        headers: { "Cross-Origin-Embedder-Policy": "require-corp" },
        body: `
        import {worker} from "./worker/index.js";
        import {PGlite} from "./index.js";
        let failed = false;
        function report(error) {
          if (failed) return;
          failed = true;
          self.postMessage({type:"history-observer-error",name:error?.name,message:error?.message});
          self.close();
        }
        const onRejection = event => report(event.reason);
        self.addEventListener("unhandledrejection", onRejection);
        worker({init:()=>PGlite.create(${JSON.stringify(`idb://${group}`)})}).catch(report)
          .finally(()=>self.removeEventListener("unhandledrejection",onRejection));`,
      });
      return;
    }
    const filename = path.resolve(dist, suffix);
    if (!filename.startsWith(dist + path.sep)) throw Error("Invalid fixture asset path");
    const contentType = suffix.endsWith(".js")
      ? "text/javascript"
      : suffix.endsWith(".wasm")
        ? "application/wasm"
        : "application/octet-stream";
    const body = await readFile(filename).catch(() => null);
    if (body === null) {
      await route.abort("failed");
      return;
    }
    await route.fulfill({ body, contentType });
  };
  const pattern = `**${fixtureModule}**`;
  // Context routes also intercept dedicated worker subrequests, unlike page routes.
  const context = page.context();
  const failedRequests: ObserverReceipt["failedRequests"] = [];
  const moduleURL = new URL(fixtureModule, page.url());
  const onRequestFailed = (request: Request) => {
    const url = new URL(request.url());
    if (url.origin === moduleURL.origin && url.pathname.startsWith(moduleURL.pathname)) {
      failedRequests.push({ path: url.pathname, error: request.failure()?.errorText ?? null });
    }
  };
  await context.route(pattern, serve);
  context.on("requestfailed", onRequestFailed);
  const connect = () =>
    page.evaluateHandle(
      async ({ prefix, group }) => {
        interface ObserverClient {
          readonly waitReady: Promise<void>;
          close(): Promise<void>;
        }
        let client: ObserverClient | undefined;
        let worker: Worker | undefined;
        let clientClosed = false;
        const receipt = {
          group,
          isolated: crossOriginIsolated,
          scriptStartedAt: null as number | null,
          databaseReadyAt: null as number | null,
          error: null as string | null,
        };
        const failure = Promise.withResolvers<never>();
        const onMessage = (
          event: MessageEvent<{ type?: string; name?: string; message?: string }>,
        ) => {
          // "here" is PGlite 0.5.16's first message from the evaluated worker script.
          if (event.data?.type === "here") receipt.scriptStartedAt = Date.now();
          if (event.data?.type === "history-observer-error") {
            failure.reject(
              new Error(
                [event.data.name, event.data.message].filter(Boolean).join(" ") ||
                  "Observer worker initialization failed",
              ),
            );
          }
        };
        const onError = (event: ErrorEvent) =>
          failure.reject(new Error(event.message || "Observer worker emitted an error event"));
        const close = async () => {
          if (clientClosed) return;
          clientClosed = true;
          try {
            await client?.close();
          } finally {
            worker?.terminate();
          }
        };
        const timeout = window.setTimeout(
          () =>
            failure.reject(
              new Error(
                receipt.scriptStartedAt === null
                  ? "Observer script did not start within 20 seconds"
                  : "Database leader did not acknowledge this observer within 20 seconds",
              ),
            ),
          20_000,
        );
        try {
          const { PGliteWorker } = (await Promise.race([
            import(`${location.origin + prefix}worker/index.js`),
            failure.promise,
          ])) as {
            PGliteWorker: new (worker: Worker, options: { id: string }) => ObserverClient;
          };
          worker = new Worker(`${prefix}observer.js`, { type: "module" });
          worker.addEventListener("message", onMessage);
          worker.addEventListener("error", onError);
          client = new PGliteWorker(worker, { id: group });
          // create() sets up the client's channels. waitReady requires a connection
          // to the actual leader serving this store, before the first evidence SQL.
          await Promise.race([client.waitReady, failure.promise]);
          if (receipt.scriptStartedAt === null)
            throw Error("Missing worker script startup acknowledgement");
          receipt.databaseReadyAt = Date.now();
        } catch (error) {
          const message = error instanceof Error ? error.message : "Observer startup failed";
          receipt.error = message
            .replace(/https?:\/\/[^\s"'<>]+/g, "[resource]")
            .replace(/[\r\n]+/g, " ")
            .slice(0, 240);
          await close();
        } finally {
          clearTimeout(timeout);
          worker?.removeEventListener("message", onMessage);
          worker?.removeEventListener("error", onError);
        }
        return { receipt, close };
      },
      { prefix: fixtureModule, group },
    );

  let connection: Awaited<ReturnType<typeof connect>> | undefined;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      if (connection) {
        try {
          await connection.evaluate((o) => o.close());
        } finally {
          await connection.dispose();
        }
      }
    } finally {
      await context.unroute(pattern, serve);
    }
  };
  try {
    connection = await connect();
    const receipt = await connection.evaluate((o) => o.receipt);
    if (receipt.error !== null) await close();
    await record?.({ ...receipt, failedRequests });
    if (receipt.error !== null)
      throw Error(`BLOCKED: independent ${group} observer failed: ${receipt.error}`);
    return close;
  } catch (error) {
    await close();
    throw error;
  } finally {
    context.off("requestfailed", onRequestFailed);
  }
}
