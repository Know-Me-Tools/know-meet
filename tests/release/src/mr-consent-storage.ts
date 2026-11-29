import type { Page } from "@playwright/test";

const GROUP = "know-meet-local-transcripts-v1";
interface Stored {
  entry: string;
  id: number;
  text: string;
  speaker: string | null;
  start: number;
  end: number;
}
/** Adapted from the KMT independent, read-only simple-query reader. The parent adapter exposes counts and a hash only. */
export async function storedRows(page: Page): Promise<Stored[]> {
  return page.evaluate(async (group): Promise<Stored[]> => {
    const tab = `kmt-observer-${crypto.randomUUID()}`;
    const stage = new AbortController();
    let unlock: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const ready = new Promise<void>((resolve, reject) => {
      void navigator.locks
        .request(`pglite-tab-close:${tab}`, { signal: stage.signal }, async () => {
          resolve();
          await held;
        })
        .catch(reject);
    });
    const channel = new BroadcastChannel(`pglite-tab:${tab}`);
    const leader = new BroadcastChannel(`pglite-broadcast:${group}`);
    const deadline = AbortSignal.timeout(8_000);

    function receive<T>(selection: (data: Record<string, unknown>) => T | undefined): Promise<T> {
      return new Promise((resolve, reject) => {
        const cleanup = (): void => {
          channel.removeEventListener("message", message);
          deadline.removeEventListener("abort", expired);
        };
        const expired = (): void => {
          cleanup();
          reject(new Error("BLOCKED: independent PGlite observer timed out"));
        };
        const message = (event: MessageEvent<Record<string, unknown>>): void => {
          const result = selection(event.data);
          if (result === undefined) return;
          cleanup();
          resolve(result);
        };
        if (deadline.aborted) {
          expired();
          return;
        }
        deadline.addEventListener("abort", expired, { once: true });
        channel.addEventListener("message", message);
      });
    }

    async function rpc(method: string, args: readonly unknown[] = []): Promise<unknown> {
      const callId = crypto.randomUUID();
      const reply = receive((data) => (data["callId"] === callId ? data : undefined));
      channel.postMessage({ type: "rpc-call", callId, method, args });
      const found = await reply;
      if (found["type"] !== "rpc-return")
        throw new Error("BLOCKED: independent PGlite query failed");
      return found["result"];
    }

    try {
      await ready;
      const connected = receive((data) => (data["type"] === "connected" ? true : undefined));
      leader.postMessage({ type: "tab-here", id: tab });
      await connected;
      // Only the disposable requester profile opened by this boundary is inspected.
      const sql = `SELECT coalesce(json_agg(json_build_object('entry',entry,'id',id,'text',text,'speaker',speaker,'start',start_ms,'end',end_ms) ORDER BY id),'[]'::json)::text FROM speech_lines WHERE NOT gap`;
      const body = new TextEncoder().encode(sql);
      const packet = new Uint8Array(body.length + 6);
      packet[0] = 81; // Q, the Postgres simple-query message type.
      new DataView(packet.buffer).setUint32(1, body.length + 5);
      packet.set(body, 5);
      await rpc("_acquireQueryLock");
      let raw: unknown;
      try {
        raw = await rpc("execProtocolRaw", [packet]);
      } finally {
        await rpc("_releaseQueryLock");
      }
      if (!(raw instanceof Uint8Array)) throw new Error("BLOCKED: unexpected PGlite wire result");
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      for (let offset = 0; offset + 5 <= raw.length; ) {
        const frame = view.getUint32(offset + 1);
        if (frame < 4 || offset + 1 + frame > raw.length) break;
        if (raw[offset] === 68 && frame >= 10 && view.getUint16(offset + 5) === 1) {
          const size = view.getInt32(offset + 7);
          if (size >= 0 && offset + 11 + size <= offset + 1 + frame) {
            const receipt = JSON.parse(
              new TextDecoder().decode(raw.subarray(offset + 11, offset + 11 + size)),
            ) as Stored[];
            if (
              Array.isArray(receipt) &&
              receipt.every(
                (row) =>
                  typeof row.entry === "string" &&
                  Number.isSafeInteger(row.id) &&
                  typeof row.text === "string" &&
                  typeof row.start === "number" &&
                  typeof row.end === "number",
              )
            )
              return receipt;
          }
        }
        offset += frame + 1;
      }
      throw new Error("BLOCKED: PGlite read-only observer got no valid data row");
    } finally {
      stage.abort();
      unlock();
      channel.close();
      leader.close();
    }
  }, GROUP);
}
