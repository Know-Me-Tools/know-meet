import {
  type LocalTranscriptLine,
  transcriptOccurrences,
  transcriptWords,
} from "@know-meet/domain";
import type { SqlRunner } from "../history/history-database";

const REPLY_TIMEOUT_MS = 8_000;

export async function createLiveTranscriptSearch(db: SqlRunner, lifetime: AbortController) {
  const { signal } = lifetime;

  async function queryDb<T>(sql: string, params?: readonly unknown[]) {
    signal.throwIfAborted();
    let removeAbortListener: (() => void) | undefined;
    const interrupted = new Promise<never>((_, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      removeAbortListener = () => signal.removeEventListener("abort", onAbort);
    });
    // Worker termination can leave the client waiting for a reply that will never arrive.
    const timeout = setTimeout(() => {
      lifetime.abort(new Error("Live transcript search did not respond"));
    }, REPLY_TIMEOUT_MS);
    try {
      return await Promise.race([db.query<T>(sql, params), interrupted]);
    } finally {
      clearTimeout(timeout);
      removeAbortListener?.();
    }
  }

  await queryDb("CREATE TABLE live_speech(id integer PRIMARY KEY, lexemes tsvector NOT NULL)");
  await queryDb("CREATE INDEX live_speech_words ON live_speech USING GIN(lexemes)");
  let indexed = new Set<number>();
  let lastSnapshot: readonly LocalTranscriptLine[] | undefined;
  let serial = Promise.resolve();

  async function search(lines: readonly LocalTranscriptLine[], query: string) {
    signal.throwIfAborted();
    const terms = transcriptWords(query).map((word) => word.term);
    if (!terms.length) return [];
    if (lastSnapshot !== lines) {
      const spoken = lines.filter((line) => !line.gap);
      const ids = new Set(spoken.map((line) => line.id));
      const removed = Array.from(indexed).filter((id) => !ids.has(id));
      const fresh = spoken
        .filter((line) => !indexed.has(line.id))
        .map((line) => ({
          id: line.id,
          terms: transcriptWords(line.text)
            .map((word) => word.term)
            .join(" "),
        }));
      if (removed.length)
        await queryDb("DELETE FROM live_speech WHERE id = ANY($1::int[])", [removed]);
      if (fresh.length)
        await queryDb(
          `INSERT INTO live_speech(id,lexemes)
         SELECT x.id,to_tsvector('simple',x.terms)
         FROM jsonb_to_recordset($1::jsonb) AS x(id integer, terms text)
         ON CONFLICT(id) DO UPDATE SET lexemes=excluded.lexemes`,
          [JSON.stringify(fresh)],
        );
      indexed = ids;
      lastSnapshot = lines;
    }
    const result = await queryDb<{ id: number }>(
      `/* kmt-live-lexical-search */
       SELECT id FROM live_speech WHERE lexemes @@ plainto_tsquery('simple',$1)`,
      [terms.join(" ")],
    );
    const matching = new Set(result.rows.map((row) => row.id));
    return lines
      .filter((line) => matching.has(line.id))
      .sort((a, b) => a.startMs - b.startMs || a.id - b.id)
      .flatMap((line) => transcriptOccurrences(line, terms));
  }

  return (lines: readonly LocalTranscriptLine[], query: string) => {
    const operation = serial.then(() => search(lines, query));
    serial = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  };
}
