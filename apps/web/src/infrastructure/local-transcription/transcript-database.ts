import { adaptPglite, type HistoryDatabase } from "../history/history-database";

import { awaitStorageLeader } from "../history/storage-worker-startup";

export const LEGACY_GROUP = "know-meet-local-transcripts-v1";
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS speech_entries(
    owner text NOT NULL, id text NOT NULL, label text NOT NULL, saved_at text NOT NULL,
    incomplete boolean NOT NULL, PRIMARY KEY(owner,id))`,
  `CREATE TABLE IF NOT EXISTS speech_lines(
    owner text NOT NULL, entry text NOT NULL, id integer NOT NULL, start_ms float8 NOT NULL,
    end_ms float8 NOT NULL, text text NOT NULL, gap boolean NOT NULL, speaker text,
    PRIMARY KEY(owner,entry,id), FOREIGN KEY(owner,entry) REFERENCES speech_entries(owner,id) ON DELETE CASCADE)`,
  "ALTER TABLE speech_entries ADD COLUMN IF NOT EXISTS occurrence_id text",
  "ALTER TABLE speech_entries ADD COLUMN IF NOT EXISTS epoch_id text",
  "ALTER TABLE speech_entries ADD COLUMN IF NOT EXISTS revision integer NOT NULL DEFAULT 1",
  "ALTER TABLE speech_lines ADD COLUMN IF NOT EXISTS timing jsonb",
  "CREATE TABLE IF NOT EXISTS history_legacy_fence (owner text PRIMARY KEY)",
  `CREATE OR REPLACE FUNCTION history_fence_retired_owner() RETURNS trigger LANGUAGE plpgsql AS $$
   DECLARE subject text;
   BEGIN
     IF TG_OP = 'DELETE' THEN subject := OLD.owner; ELSE subject := NEW.owner; END IF;
     IF EXISTS (SELECT 1 FROM history_legacy_fence WHERE owner=subject)
       AND current_setting('knowmeet.cleanup_owner',true) IS DISTINCT FROM subject THEN
       RAISE EXCEPTION 'This browser must reload to change migrated transcripts';
     END IF;
     IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
     RETURN NEW;
   END; $$`,
  ...["speech_entries", "speech_lines"].map(
    (table) =>
      `CREATE OR REPLACE TRIGGER history_owner_fence BEFORE INSERT OR UPDATE OR DELETE ON ${table}
     FOR EACH ROW EXECUTE FUNCTION history_fence_retired_owner()`,
  ),
  `CREATE OR REPLACE FUNCTION history_revision() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN NEW.revision := OLD.revision + 1; RETURN NEW; END; $$`,
  `CREATE OR REPLACE TRIGGER history_save_revision BEFORE UPDATE ON speech_entries
   FOR EACH ROW EXECUTE FUNCTION history_revision()`,
];

export interface TranscriptDatabase {
  readonly db: HistoryDatabase;
  readonly extended: boolean;
  readonly close: () => Promise<void>;
}

export async function openTranscriptDatabase(
  storage: "retained" | "memory",
  exclusive = false,
): Promise<TranscriptDatabase> {
  if (storage === "retained" && typeof indexedDB === "undefined") {
    throw new Error("Browser storage is unavailable");
  }
  const { PGliteWorker } = await import("@electric-sql/pglite/worker");
  const localWorker = new Worker(new URL("./local-transcript-worker.ts", import.meta.url), {
    name:
      storage === "retained" ? "know-meet-local-transcripts" : "know-meet-local-transcript-search",
    type: "module",
  });
  const id = storage === "retained" && !exclusive ? LEGACY_GROUP : crypto.randomUUID();
  const live = new PGliteWorker(localWorker, { id, meta: { transcriptStorage: storage } });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const storageUnavailable = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error("Transcript storage did not start")), 15_000);
  });
  try {
    // Live text belongs only to one requester and room scope. The unique worker
    // group prevents reuse of that in-memory database by another tab.
    await awaitStorageLeader(localWorker, live, storageUnavailable);
    const db = adaptPglite(live);
    let extended = false;
    if (storage === "retained") {
      // A full destination or a failed upgrade must not disable access to readable
      // released bytes. Detect the original schema before attempting additive DDL.
      const catalog = await db.query<{ original: boolean; extended: boolean }>(`SELECT
        to_regclass('speech_entries') IS NOT NULL AND to_regclass('speech_lines') IS NOT NULL AS original,
        to_regclass('history_legacy_fence') IS NOT NULL AS extended`);
      extended = catalog.rows[0]?.extended === true;
      if (!extended) {
        try {
          await Promise.race([
            db.transaction(async (tx) => {
              for (const statement of SCHEMA) await tx.query(statement);
            }),
            storageUnavailable,
          ]);
          extended = true;
        } catch (error) {
          if (catalog.rows[0]?.original !== true) throw error;
          // Retry ordinary reads/deletes through the original columns. Promote only
          // after a later fresh engine can establish the full durable fence schema.
        }
      }
    }
    const connection = live;
    return {
      db,
      extended,
      close: async () => {
        try {
          await connection.close();
        } finally {
          localWorker.terminate();
        }
      },
    };
  } catch (error) {
    await live.close();
    localWorker.terminate();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
