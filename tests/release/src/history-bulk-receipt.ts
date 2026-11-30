import type { Page } from "@playwright/test";

interface DeletionWrite {
  writerChannel: string;
  owner: string | null;
  receipt: string | null;
  deadline: number;
  bulk: string | null;
  selectedGroup: (string | null)[];
  returnedIds: string[];
  tag: string;
  commitCall: string;
  flushCall: string;
  committedAt: number;
  flushedAt: number;
}

/** Observe the writing document's own PostgreSQL messages. The independent SQL
 * reader later verifies the same receipt; neither observer issues the deletion. */
export function observeDeletionWrite(page: Page) {
  return page.evaluateHandle(() => {
    const original = BroadcastChannel.prototype.postMessage;
    let channel: BroadcastChannel | undefined;
    let values: (string | null)[] = [];
    let tag = "",
      commitCall = "",
      committedAt = 0;
    const returnedIds: string[] = [];
    const completion = Promise.withResolvers<DeletionWrite>();
    const timeout = window.setTimeout(() => {
      dispose();
      completion.reject(Error("Missing deletion INSERT, COMMIT or flush acknowledgement"));
    }, 15_000);
    function dispose() {
      clearTimeout(timeout);
      BroadcastChannel.prototype.postMessage = original;
    }
    const decode = new TextDecoder();
    function parameters(packet: Uint8Array) {
      const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
      let offset = 5;
      for (let i = 0; i < 2; i++) {
        const end = packet.indexOf(0, offset);
        if (end < 0) throw Error("Malformed bind");
        offset = end + 1;
      }
      const formats = view.getUint16(offset);
      offset += 2 + formats * 2;
      const count = view.getUint16(offset);
      offset += 2;
      const params: (string | null)[] = [];
      for (let i = 0; i < count; i++) {
        const length = view.getInt32(offset);
        offset += 4;
        params.push(length < 0 ? null : decode.decode(packet.subarray(offset, offset + length)));
        if (length >= 0) offset += length;
      }
      return params;
    }
    interface Reply {
      name?: string;
      text?: string;
      fields?: (string | null)[];
    }
    BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, message: unknown) {
      const call = message as { type?: string; method?: string; callId?: string; args?: unknown[] };
      if (
        this.name.startsWith("pglite-tab:") &&
        !this.name.startsWith("pglite-tab:history-fixture-") &&
        call?.type === "rpc-call" &&
        typeof call.callId === "string"
      ) {
        const callId = call.callId;
        const after = (observe: (messages: Reply[]) => void) => {
          const receive = (
            e: MessageEvent<{ callId?: string; type?: string; result?: Reply[] }>,
          ) => {
            if (e.data?.callId !== callId) return;
            this.removeEventListener("message", receive);
            if (e.data.type === "rpc-return")
              observe(Array.isArray(e.data.result) ? e.data.result : []);
          };
          this.addEventListener("message", receive);
        };
        const packet = call.args?.[0];
        if (call.method === "execProtocolStream" && packet instanceof Uint8Array) {
          if (
            !channel &&
            packet[0] === 80 &&
            /INSERT INTO history_hidden_group\s*\(/i.test(decode.decode(packet))
          ) {
            channel = this;
          } else if (channel === this && packet[0] === 66 && !tag) {
            values = parameters(packet);
          } else if (channel === this && packet[0] === 69 && !tag) {
            after((messages) => {
              for (const m of messages) {
                if (m.name === "dataRow" && typeof m.fields?.[0] === "string")
                  returnedIds.push(m.fields[0]);
                if (m.name === "commandComplete" && m.text?.startsWith("INSERT ")) tag = m.text;
              }
            });
          } else if (
            channel === this &&
            tag &&
            packet[0] === 81 &&
            decode.decode(packet.subarray(5, -1)) === "COMMIT"
          ) {
            after((messages) => {
              if (messages.some((m) => m.name === "commandComplete" && m.text === "COMMIT")) {
                commitCall = callId;
                committedAt = Date.now();
              }
            });
          }
        } else if (channel === this && commitCall && call.method === "syncToFs") {
          after(() => {
            dispose();
            completion.resolve({
              writerChannel: this.name,
              selectedGroup: values.slice(4),
              owner: values[0] ?? null,
              receipt: values[1] ?? null,
              deadline: Number(values[2]),
              bulk: values[3] ?? null,
              returnedIds,
              tag,
              commitCall,
              flushCall: callId,
              committedAt,
              flushedAt: Date.now(),
            });
          });
        }
      }
      return original.call(this, message);
    };
    return { received: completion.promise, dispose };
  });
}
