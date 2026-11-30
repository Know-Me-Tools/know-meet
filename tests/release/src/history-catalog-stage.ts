import { expect, type Page, type TestInfo } from "@playwright/test";
import { catalogSql, historySql, ledger, quote } from "./history-catalog-fixture";
import { releasedGroup } from "./history-catalog-sql";

interface StageReceipt {
  commitId: string;
  flushId: string;
  committedAt: number;
  flushedAt: number;
}

interface WitnessWindow extends Window {
  historyStageReceipt?: StageReceipt;
}

export async function witnessReleasedWrite(
  page: Page,
  operation: "update" | "delete",
  owner: string,
  id: string,
  write: () => Promise<void>,
) {
  const observer = await page.evaluateHandle(
    ({ operation, owner, id }) => {
      const send = BroadcastChannel.prototype.postMessage;
      const decoder = new TextDecoder();
      const statement =
        operation === "update"
          ? /INSERT INTO speech_entries\(/i
          : /DELETE FROM speech_entries WHERE owner=/i;
      const command = operation === "update" ? "INSERT 0 1" : "DELETE 1";
      let writer: BroadcastChannel | undefined;
      let matched = false;
      let mutationCall = "";
      let commitCall = "";
      let committedAt = 0;
      interface Reply {
        name?: string;
        text?: string;
      }
      const completion = Promise.withResolvers<{
        operation: string;
        owner: string;
        id: string;
        command: string;
        channel: string;
        mutationCall: string;
        commitCall: string;
        flushCall: string;
        committedAt: number;
        flushedAt: number;
      }>();
      const timeout = window.setTimeout(() => {
        completion.reject(
          new Error(`BLOCKED: released ${operation} lacks a matching COMMIT and flush`),
        );
      }, 20_000);
      void completion.promise.catch(() => undefined);

      function firstValues(packet: Uint8Array) {
        const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
        const portalEnd = packet.indexOf(0, 5);
        const statementEnd = packet.indexOf(0, portalEnd + 1);
        const formatCount = view.getUint16(statementEnd + 1);
        let offset = statementEnd + 3 + 2 * formatCount;
        if (view.getUint16(offset) < 2) return [];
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
        const after = (receive: (replies: Reply[]) => void) => {
          const listener = (
            event: MessageEvent<{ callId?: string; type?: string; result?: Reply[] }>,
          ) => {
            if (event.data?.callId !== callId) return;
            this.removeEventListener("message", listener);
            if (event.data.type === "rpc-return")
              receive(Array.isArray(event.data.result) ? event.data.result : []);
          };
          this.addEventListener("message", listener);
        };
        const packet = call.args?.[0];
        if (call.method === "execProtocolStream" && packet instanceof Uint8Array) {
          if (packet[0] === 80 && statement.test(decoder.decode(packet.subarray(5)))) {
            writer = this;
            matched = false;
          } else if (this === writer && packet[0] === 66 && !mutationCall) {
            const [subject, entry] = firstValues(packet);
            matched = subject === owner && entry === id;
          } else if (this === writer && matched && packet[0] === 69 && !mutationCall) {
            after((replies) => {
              if (replies.some(({ name, text }) => name === "commandComplete" && text === command))
                mutationCall = callId;
            });
          } else if (
            this === writer &&
            mutationCall &&
            packet[0] === 81 &&
            decoder.decode(packet.subarray(5, -1)) === "COMMIT"
          ) {
            after((replies) => {
              if (
                replies.some(({ name, text }) => name === "commandComplete" && text === "COMMIT")
              ) {
                commitCall = callId;
                committedAt = Date.now();
              }
            });
          }
        } else if (this === writer && commitCall && call.method === "syncToFs") {
          after(() =>
            completion.resolve({
              operation,
              owner,
              id,
              command,
              channel: this.name,
              mutationCall,
              commitCall,
              flushCall: callId,
              committedAt,
              flushedAt: Date.now(),
            }),
          );
        }
        return send.call(this, message);
      };
      return {
        receipt: completion.promise,
        dispose: () => {
          clearTimeout(timeout);
          BroadcastChannel.prototype.postMessage = send;
        },
      };
    },
    { operation, owner, id },
  );
  try {
    await write();
    return await observer.evaluate(({ receipt }) => receipt);
  } finally {
    await observer.evaluate(({ dispose }) => dispose());
    await observer.dispose();
  }
}

/** Watch the packaged application's final keyset reconciliation, its PostgreSQL
 * COMMIT acknowledgement and the following IndexedDB flush on the same client.
 * The independent SQL reader has its own channel and never supplies this signal. */
export async function observeDurableStage(page: Page) {
  await page.addInitScript(() => {
    const send = BroadcastChannel.prototype.postMessage;
    const phases = new WeakMap<BroadcastChannel, "keyset" | "journal">();
    const commits = new WeakMap<BroadcastChannel, { commitId: string; committedAt: number }>();
    BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, message: unknown) {
      const call = message as { type?: string; method?: string; callId?: string; args?: unknown[] };
      if (
        this.name.startsWith("pglite-tab:") &&
        !this.name.startsWith("pglite-tab:history-fixture-") &&
        call?.type === "rpc-call" &&
        typeof call.callId === "string"
      ) {
        const callId = call.callId;
        const listen = (receive: (result: unknown) => void) => {
          const handler = (
            event: MessageEvent<{ callId?: string; type?: string; result?: unknown }>,
          ) => {
            if (event.data?.callId !== callId) return;
            this.removeEventListener("message", handler);
            if (event.data.type === "rpc-return") receive(event.data.result);
          };
          this.addEventListener("message", handler);
        };
        const bytes = call.args?.[0];
        if (
          call.method === "execProtocolStream" &&
          bytes instanceof Uint8Array &&
          (bytes[0] === 80 || bytes[0] === 81)
        ) {
          const sql = new TextDecoder().decode(bytes);
          if (
            bytes[0] === 80 &&
            /DELETE FROM history_transcript WHERE owner=\$1 AND NOT \(id=ANY/i.test(sql)
          ) {
            phases.set(this, "keyset");
          } else if (
            bytes[0] === 80 &&
            phases.get(this) === "keyset" &&
            /INSERT INTO history_import\(/i.test(sql)
          ) {
            phases.set(this, "journal");
          } else if (bytes[0] === 81) {
            const stageCommit = phases.get(this) === "journal" && sql.slice(5, -1) === "COMMIT";
            phases.delete(this);
            if (stageCommit)
              listen((result) => {
                const acknowledged =
                  Array.isArray(result) &&
                  result.some(
                    (message: unknown) =>
                      typeof message === "object" &&
                      message !== null &&
                      "name" in message &&
                      message.name === "commandComplete" &&
                      "text" in message &&
                      message.text === "COMMIT",
                  );
                if (acknowledged)
                  commits.set(this, { commitId: callId, committedAt: performance.now() });
              });
          }
        } else if (call.method === "syncToFs") {
          const commit = commits.get(this);
          if (commit) {
            commits.delete(this);
            listen(() => {
              (window as WitnessWindow).historyStageReceipt = {
                ...commit,
                flushId: callId,
                flushedAt: performance.now(),
              };
            });
          }
        }
      }
      return send.call(this, message);
    };
  });
}

/** Use JSON rows so SQL NULL and empty text remain distinguishable in the digest. */
export async function fullImportRows(page: Page, store: "source" | "catalog") {
  const source = store === "source";
  const header = source ? "speech_entries" : "history_transcript";
  const lines = source ? "speech_lines" : "history_segment";
  const entry = source ? "entry" : "entry_id";
  const who = quote(ledger.owner);
  return catalogSql(
    page,
    `SELECT row_to_json(v)::text FROM (
    SELECT e.owner,e.id,e.label,e.saved_at,e.incomplete,e.occurrence_id,e.epoch_id,e.revision,
      l.id AS line,l.start_ms,l.end_ms,l.speaker,l.text,l.gap,l.timing
    FROM ${header} e LEFT JOIN ${lines} l ON e.owner=l.owner AND e.id=l.${entry}
    WHERE e.owner=${who} ORDER BY e.id,l.start_ms,l.id
  ) v`,
    source ? releasedGroup : "know-meet-history",
  );
}

export async function migrationJournal(page: Page) {
  const rows = await historySql(
    page,
    `SELECT h.state,h.staged_boot,r.id
    FROM history_import h CROSS JOIN history_running_engine r
    WHERE h.owner=${quote(ledger.owner)} AND r.singleton`,
  );
  expect(rows).toHaveLength(1);
  const [state, stagedBoot, runningBoot] = rows[0] ?? [];
  if (!stagedBoot || !runningBoot) throw Error("Missing staged or running engine identity");
  return { state, stagedBoot, runningBoot };
}

export async function awaitDurableStage(page: Page, info: TestInfo, label: string) {
  await expect
    .poll(() => page.evaluate(() => !!(window as WitnessWindow).historyStageReceipt), {
      timeout: 60_000,
      message: "Observe the application's acknowledged commit and successful stage flush",
    })
    .toBe(true);
  await expect(
    page.getByTestId("km-history-entry-open").filter({ hasText: "Original words" }),
  ).toBeVisible();
  const receipt = await page.evaluate(() => (window as WitnessWindow).historyStageReceipt);
  const journal = await migrationJournal(page);
  const source = await fullImportRows(page, "source");
  const destination = await fullImportRows(page, "catalog");
  await info.attach(`${label}-durable-stage`, {
    body: JSON.stringify({ receipt, journal, source, destination }),
    contentType: "application/json",
  });
  expect(journal.state).toBe("staged");
  expect(journal.runningBoot).toBe(journal.stagedBoot);
  expect(source.length).toBeGreaterThan(0);
  expect(destination).toEqual(source);
  return { journal, source };
}
