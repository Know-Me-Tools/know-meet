import type { Page } from "@playwright/test";

interface PurgeMutation {
  owner: string;
  cutoff: number;
  command: string;
  mutationCall: string;
}

interface PurgeCommit extends PurgeMutation {
  commitCall: string;
  committedAt: number;
}

interface PurgeFlush extends PurgeCommit {
  writerChannel: string;
  flushCall: string;
  flushedAt: number;
}

/** Observe the product timer's purge through the writing client's COMMIT and
 * acknowledged flush. The caller reads the exact receipt with independent SQL. */
export function observeExpiryWrite(page: Page, owner: string, groups: number) {
  return page.evaluateHandle(
    ({ owner, groups }) => {
      const send = BroadcastChannel.prototype.postMessage;
      const decoder = new TextDecoder();
      const parsed = new WeakSet<BroadcastChannel>();
      const cutoffs = new WeakMap<BroadcastChannel, number>();
      const mutations = new WeakMap<BroadcastChannel, PurgeMutation>();
      const commits = new WeakMap<BroadcastChannel, PurgeCommit>();
      const completion = Promise.withResolvers<PurgeFlush>();
      const timeout = window.setTimeout(() => {
        completion.reject(
          new Error("BLOCKED: exact purge UPDATE, COMMIT or flush was not acknowledged"),
        );
      }, 25_000);
      void completion.promise.catch(() => undefined);

      function bindValues(packet: Uint8Array) {
        const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
        const portalEnd = packet.indexOf(0, 5);
        const statementEnd = packet.indexOf(0, portalEnd + 1);
        const formatCount = view.getUint16(statementEnd + 1);
        let offset = statementEnd + 3 + 2 * formatCount;
        if (view.getUint16(offset) !== 2) return [];
        offset += 2;
        return Array.from({ length: 2 }, () => {
          const length = view.getInt32(offset);
          offset += 4;
          if (length < 0) return null;
          const value = decoder.decode(packet.subarray(offset, offset + length));
          offset += length;
          return value;
        });
      }

      interface Reply {
        name?: string;
        text?: string;
      }
      BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, message: unknown) {
        const call = message as {
          type?: string;
          method?: string;
          callId?: string;
          args?: unknown[];
        };
        if (
          !this.name.startsWith("pglite-tab:") ||
          this.name.startsWith("pglite-tab:history-fixture-") ||
          call?.type !== "rpc-call" ||
          typeof call.callId !== "string"
        )
          return send.call(this, message);
        const callId = call.callId;
        const after = (observe: (replies: Reply[]) => void) => {
          const receive = (
            event: MessageEvent<{ callId?: string; type?: string; result?: Reply[] }>,
          ) => {
            if (event.data?.callId !== callId) return;
            this.removeEventListener("message", receive);
            if (event.data.type === "rpc-return")
              observe(Array.isArray(event.data.result) ? event.data.result : []);
          };
          this.addEventListener("message", receive);
        };
        const packet = call.args?.[0];
        if (call.method === "execProtocolStream" && packet instanceof Uint8Array) {
          if (packet[0] === 80) {
            parsed.delete(this);
            cutoffs.delete(this);
            if (
              /UPDATE history_hidden_group h SET purged=true WHERE h\.owner=\$1 AND NOT h\.purged AND h\.expires_at <= \$2/u.test(
                decoder.decode(packet),
              )
            ) {
              parsed.add(this);
            }
          } else if (packet[0] === 66 && parsed.has(this)) {
            const [subject, cutoff] = bindValues(packet);
            if (subject === owner && cutoff && Number.isSafeInteger(Number(cutoff)))
              cutoffs.set(this, Number(cutoff));
          } else if (packet[0] === 69) {
            const cutoff = cutoffs.get(this);
            cutoffs.delete(this);
            if (cutoff !== undefined) {
              const command = `UPDATE ${groups}`;
              after((replies) => {
                if (
                  replies.some(
                    (reply) => reply.name === "commandComplete" && reply.text === command,
                  )
                ) {
                  mutations.set(this, { owner, cutoff, command, mutationCall: callId });
                }
              });
            }
          } else if (packet[0] === 81) {
            const statement = decoder.decode(packet.subarray(5, -1));
            const mutation = mutations.get(this);
            if (statement === "COMMIT" && mutation) {
              mutations.delete(this);
              after((replies) => {
                if (
                  replies.some(
                    (reply) => reply.name === "commandComplete" && reply.text === "COMMIT",
                  )
                ) {
                  commits.set(this, { ...mutation, commitCall: callId, committedAt: Date.now() });
                }
              });
            } else if (statement === "ROLLBACK" || statement === "BEGIN") {
              mutations.delete(this);
              commits.delete(this);
            }
          }
        } else if (call.method === "syncToFs") {
          const commit = commits.get(this);
          if (commit) {
            commits.delete(this);
            after(() =>
              completion.resolve({
                ...commit,
                writerChannel: this.name,
                flushCall: callId,
                flushedAt: Date.now(),
              }),
            );
          }
        }
        return send.call(this, message);
      };
      return {
        received: completion.promise,
        dispose: () => {
          clearTimeout(timeout);
          BroadcastChannel.prototype.postMessage = send;
        },
      };
    },
    { owner, groups },
  );
}
