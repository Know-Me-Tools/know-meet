import { createHash } from "node:crypto";
import { expect, type Page, type Route, type TestInfo } from "@playwright/test";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";

const probeName = "history-boundary-quota-control-v1";
const destinationDb = "/pglite/know-meet-history";
const fileStore = "FILE_DATA";

export async function catalogFileSizes(page: Page) {
  return page.evaluate(
    ({ name, store }) =>
      new Promise<Record<string, number>>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const files: Record<string, number> = {};
          const tx = db.transaction(store, "readonly");
          const request = tx.objectStore(store).openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            const value = cursor.value as { contents?: Uint8Array };
            files[String(cursor.key)] = value.contents?.byteLength ?? 0;
            cursor.continue();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
          tx.oncomplete = () => {
            db.close();
            resolve(files);
          };
        };
      }),
    { name: destinationDb, store: fileStore },
  );
}

export interface DestinationWrite {
  database: string;
  growthBytes: number;
  at: number;
  event: "complete" | "abort" | "error";
  error: string | null;
}

/** Observe the packaged worker's actual writes and native events. The file sizes
 * come from a separate read-only connection before the native cap is applied. */
export async function observeDestinationQuota(
  page: Page,
  baseline: Record<string, number>,
  demand: { owner: string; entry: string },
) {
  const origin = historyEvidenceOrigin();
  const routeWorker = (url: URL) =>
    url.origin === origin && /\/assets\/history-worker-[\w-]+\.js$/u.test(url.pathname);
  let assetDigest: string | undefined;
  const serve = async (route: Route) => {
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const body = await response.text();
    assetDigest = createHash("sha256").update(body).digest("hex");
    const observe = `{
      const sizes = new Map(Object.entries(${JSON.stringify(baseline)}));
      const pending = new WeakMap();
      const dbName = ${JSON.stringify(destinationDb)};
      const fileStore = ${JSON.stringify(fileStore)};
      const transaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function(...args) {
        const tx = Reflect.apply(transaction, this, args);
        if (this.name !== dbName || tx.mode !== 'readwrite' || !tx.objectStoreNames.contains(fileStore)) return tx;
        const changes = new Map();
        pending.set(tx, changes);
        const report = (event) => {
          if (!event.isTrusted) return;
          let growthBytes = 0;
          for (const [key, bytes] of changes) growthBytes += (bytes ?? 0) - (sizes.get(key) ?? 0);
          self.postMessage({type: 'history-native-destination-write', database: this.name,
            growthBytes, at: Date.now(), event: event.type, error: event.target?.error?.name ?? null});
          if (event.type === 'complete') for (const [key, bytes] of changes) {
            if (bytes === null) sizes.delete(key);
            else sizes.set(key, bytes);
          }
        };
        tx.addEventListener('error', report, true);
        tx.addEventListener('abort', report);
        tx.addEventListener('complete', report);
        return tx;
      };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value, key) {
        const request = Reflect.apply(put, this, arguments);
        pending.get(this.transaction)?.set(String(key), value.contents?.byteLength ?? 0);
        return request;
      };
      const remove = IDBObjectStore.prototype.delete;
      IDBObjectStore.prototype.delete = function(key) {
        const request = Reflect.apply(remove, this, arguments);
        pending.get(this.transaction)?.set(String(key), null);
        return request;
      };
    }`;
    const headers = response.headers();
    delete headers["content-encoding"];
    delete headers["content-length"];
    await route.fulfill({ response, headers, body: observe + body });
  };
  const context = page.context();
  await context.route(routeWorker, serve);
  await page.addInitScript(
    ({ origin, demand }) => {
      if (location.origin !== origin) return;
      const observed: DestinationWrite[] = [];
      const demandCalls: { id: string; at: number }[] = [];
      Object.assign(window, {
        historyNativeQuota: observed,
        historyDestinationDemand: demandCalls,
      });
      const send = BroadcastChannel.prototype.postMessage;
      const stages = new WeakMap<BroadcastChannel, "insert" | "bound">();
      const decoder = new TextDecoder();
      BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, payload: unknown) {
        const call = payload as {
          type?: string;
          method?: string;
          callId?: string;
          args?: unknown[];
        };
        const packet = call?.args?.[0];
        if (
          this.name.startsWith("pglite-tab:") &&
          !this.name.startsWith("pglite-tab:history-fixture-") &&
          call?.type === "rpc-call" &&
          call.method === "execProtocolStream" &&
          packet instanceof Uint8Array
        ) {
          if (packet[0] === 80) {
            stages.delete(this);
            if (/INSERT INTO history_segment\(/i.test(decoder.decode(packet)))
              stages.set(this, "insert");
          } else if (packet[0] === 66 && stages.get(this) === "insert") {
            const values = decoder.decode(packet);
            if (values.includes(demand.owner) && values.includes(demand.entry))
              stages.set(this, "bound");
          } else if (packet[0] === 69 && stages.get(this) === "bound" && call.callId) {
            demandCalls.push({ id: call.callId, at: Date.now() });
            stages.delete(this);
          }
        }
        return send.call(this, payload);
      };
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          if (options?.name === "know-meet-history")
            this.addEventListener("message", ({ data }) => {
              if (data?.type !== "history-native-destination-write") return;
              const { database, growthBytes, at, event, error } = data;
              observed.push({ database, growthBytes, at, event, error });
            });
        }
      };
    },
    { origin, demand },
  );
  return {
    async receipt() {
      const { observed, demandCalls } = await page.evaluate(() => {
        const proof = window as Window & {
          historyNativeQuota?: DestinationWrite[];
          historyDestinationDemand?: { id: string; at: number }[];
        };
        return {
          observed: proof.historyNativeQuota ?? [],
          demandCalls: proof.historyDestinationDemand ?? [],
        };
      });
      return { assetDigest, database: destinationDb, observed, demandCalls };
    },
    close: () => context.unroute(routeWorker, serve),
  };
}

/** Create the empty store while capacity is available. Close the entire profile
 * afterwards so no IndexedDB connection or cached disk-space grant is reused. */
export async function prepareQuotaProbe(page: Page) {
  await page.evaluate(
    (name) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore("sample");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
      }),
    probeName,
  );
}

/** Start on an inert document in the restarted profile. Keep the DevTools
 * override attached to that document while a separate tab runs the package. */
export async function withNativeQuotaFault(
  page: Page,
  info: TestInfo,
  attempt: () => Promise<void>,
) {
  const origin = new URL(page.url()).origin;
  const cdp = await page.context().newCDPSession(page);
  const probe = await page.evaluateHandle((name) => {
    const data = new Uint8Array(16 * 1024 * 1024);
    for (let offset = 0; offset < data.length; offset += 65536)
      crypto.getRandomValues(data.subarray(offset, offset + 65536));

    async function write() {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => request.transaction?.abort();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      try {
        return await new Promise<{
          bytes: number;
          outcome: "aborted" | "committed";
          transactionError: string | null;
          requestError: string | null;
        }>((resolve) => {
          const tx = db.transaction("sample", "readwrite", { durability: "strict" });
          const request = tx.objectStore("sample").add(data, "bounded-growth");
          tx.onabort = () =>
            resolve({
              bytes: data.length,
              outcome: "aborted",
              transactionError: tx.error?.name ?? null,
              requestError: request.error?.name ?? null,
            });
          tx.oncomplete = () =>
            resolve({
              bytes: data.length,
              outcome: "committed",
              transactionError: null,
              requestError: null,
            });
        });
      } finally {
        db.close();
      }
    }
    return { write };
  }, probeName);
  try {
    await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 1 });
    try {
      const applied = await cdp.send("Storage.getUsageAndQuota", { origin });
      const estimate = await page.evaluate(() => navigator.storage.estimate());
      await info.attach("quota-selected", {
        body: JSON.stringify({ origin, applied, estimate }),
        contentType: "application/json",
      });
      expect(applied.overrideActive).toBe(true);
      expect(applied.quota).toBe(1);
      const nativeWrite = await probe.evaluate((p) => p.write());
      await info.attach("quota-fault", {
        body: JSON.stringify({ applied, nativeWrite }),
        contentType: "application/json",
      });
      expect(nativeWrite.outcome).toBe("aborted");
      expect([nativeWrite.transactionError, nativeWrite.requestError]).toContain(
        "QuotaExceededError",
      );
      await attempt();
    } finally {
      await cdp.send("Storage.overrideQuotaForOrigin", { origin });
      const restored = await cdp.send("Storage.getUsageAndQuota", { origin });
      await info.attach("quota-restored", {
        body: JSON.stringify(restored),
        contentType: "application/json",
      });
      expect(restored.overrideActive).toBe(false);
    }
    const nativeWrite = await probe.evaluate((p) => p.write());
    await info.attach("quota-write-after-restoration", {
      body: JSON.stringify(nativeWrite),
      contentType: "application/json",
    });
    expect(nativeWrite.outcome).toBe("committed");
  } finally {
    await probe.dispose();
    await cdp.detach();
  }
}
