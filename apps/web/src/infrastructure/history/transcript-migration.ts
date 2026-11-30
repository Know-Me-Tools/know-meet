import type { SavedTranscript } from "@know-meet/domain";
import { LEGACY_GROUP, openTranscriptDatabase } from "../local-transcription/transcript-database";
import type { HistoryDatabase, SqlRunner } from "./history-database";
import { fingerprint, putCatalogEntry, readEntries, readSegments } from "./transcript-rows";

interface Journal {
  state: "staged" | "promoted" | "clean";
  staged_boot: string;
}

export async function importState(db: HistoryDatabase, owner: string) {
  // A previous transaction may have committed in PostgreSQL but failed its IndexedDB
  // flush. A read of that hot owner flag alone must never authorize source cleanup.
  return db.transaction(
    async (tx) =>
      (
        await tx.query<Journal>("SELECT state,staged_boot FROM history_import WHERE owner=$1", [
          owner,
        ])
      ).rows[0],
  );
}

async function bootId(db: HistoryDatabase) {
  // The leader owns one PostgreSQL session. This TEMP table disappears on an engine
  // restart, including leader turnover; a new client of a still-live engine is insufficient.
  return db.transaction(async (tx) => {
    await tx.query(
      "CREATE TEMP TABLE IF NOT EXISTS history_running_engine (singleton boolean PRIMARY KEY, id text NOT NULL)",
    );
    await tx.query("INSERT INTO history_running_engine VALUES(true,$1) ON CONFLICT DO NOTHING", [
      crypto.randomUUID(),
    ]);
    const engine = (
      await tx.query<{ id: string }>("SELECT id FROM history_running_engine WHERE singleton")
    ).rows[0];
    if (!engine) throw new Error("Cannot identify the current History engine");
    return engine.id;
  });
}

export async function hidden(db: SqlRunner, owner: string, id: string, meeting: string | null) {
  return (
    (
      await db.query(
        `SELECT 1 FROM history_hidden_group WHERE owner=$1
     AND ((kind='transcript' AND id=$2) OR (kind='meeting' AND id=$3)) LIMIT 1`,
        [owner, id, meeting],
      )
    ).rows.length > 0
  );
}

async function reconcile(
  db: HistoryDatabase,
  legacy: HistoryDatabase,
  owner: string,
  boot: string,
  checkOwner: () => void,
) {
  const sources = await readEntries(legacy, owner, "legacy");
  const ids = sources.map((entry) => entry.id);
  const staged = (
    await db.query<{ id: string; fingerprint: string }>(
      "SELECT id,fingerprint FROM history_transcript WHERE owner=$1",
      [owner],
    )
  ).rows;
  const prior = new Map(staged.map((row) => [row.id, row.fingerprint]));
  let changed = staged.some((row) => !ids.includes(row.id));
  for (const source of sources) {
    checkOwner();
    const copy = await legacy.transaction(async (tx) => {
      // A released writer may have changed the header since enumeration.
      const entry = (await readEntries(tx, owner, "legacy", source.id))[0];
      if (!entry) return null;
      const lines = await readSegments(tx, owner, entry.id, "legacy");
      return { entry, lines };
    });
    if (!copy) {
      changed = true;
      continue;
    }
    const digest = await fingerprint(copy.entry, copy.lines);
    if (prior.get(source.id) === digest) continue;
    changed = true;
    await db.transaction(async (tx) => {
      checkOwner();
      if (await hidden(tx, owner, source.id, source.occurrenceId))
        throw new Error("Deleted transcript");
      await putCatalogEntry(tx, owner, copy.entry, copy.lines, digest);
      await stage(tx, owner, boot);
    });
  }
  const journal = await importState(db, owner);
  if (changed || !journal) {
    await db.transaction(async (tx) => {
      checkOwner();
      await tx.query("DELETE FROM history_transcript WHERE owner=$1 AND NOT (id=ANY($2::text[]))", [
        owner,
        ids,
      ]);
      await stage(tx, owner, boot);
    });
  }
  return sources;
}

async function stage(tx: SqlRunner, owner: string, boot: string) {
  await tx.query(
    `INSERT INTO history_import(owner,state,staged_boot) VALUES($1,'staged',$2)
    ON CONFLICT(owner) DO UPDATE SET staged_boot=EXCLUDED.staged_boot WHERE history_import.state='staged'`,
    [owner, boot],
  );
}

async function parity(
  db: HistoryDatabase,
  source: HistoryDatabase,
  owner: string,
  entries: SavedTranscript[],
) {
  const copies = await readEntries(db, owner, "catalog");
  if (copies.length !== entries.length) return false;
  for (const entry of entries) {
    const copy = copies.find((row) => row.id === entry.id);
    if (!copy) return false;
    const sourceLines = await readSegments(source, owner, entry.id, "legacy");
    const destLines = await readSegments(db, owner, entry.id, "catalog");
    if ((await fingerprint(entry, sourceLines)) !== (await fingerprint(copy, destLines)))
      return false;
  }
  return true;
}

async function cleanup(
  db: HistoryDatabase,
  legacy: HistoryDatabase,
  owner: string,
  check: () => void,
) {
  // The fence persists in the old DB after cleanup. Only this transaction bypasses it.
  await legacy.transaction(async (tx) => {
    check();
    await tx.query("SELECT set_config('knowmeet.cleanup_owner',$1,true)", [owner]);
    await tx.query("DELETE FROM speech_entries WHERE owner=$1", [owner]);
  });
  await db.transaction((tx) =>
    tx.query("UPDATE history_import SET state='clean' WHERE owner=$1", [owner]),
  );
}

/** Call under this owner's operation lock. The released client already participates
 * in the PGlite 0.5.16 leader election lock. Its cached builds cannot elect a leader
 * while we own that lock. Permanent SQL triggers protect the source afterwards. */
export async function advanceImport(db: HistoryDatabase, owner: string, check: () => void) {
  const journal = await importState(db, owner);
  if (journal?.state === "clean") return true;
  if (!navigator.locks) return journal?.state === "promoted";
  return navigator.locks.request(
    `pglite-election-lock:${LEGACY_GROUP}`,
    { ifAvailable: true },
    async (lock) => {
      const exclusive = lock !== null;
      if (!exclusive && journal?.state === "promoted") return true;
      const source = await openTranscriptDatabase("retained", exclusive);
      try {
        check();
        if (!source.extended) return journal?.state === "promoted";
        if (journal?.state === "promoted") {
          await cleanup(db, source.db, owner, check);
          return true;
        }
        // A durable legacy fence is written only after independently reopened parity.
        // A crash can occur before the new authority journal is flushed. Resume that
        // exact promotion even if a cached client is currently connected: persistent
        // table triggers already prevent all of its owner writes.
        const fenced =
          (await source.db.query("SELECT 1 FROM history_legacy_fence WHERE owner=$1", [owner])).rows
            .length > 0;
        if (fenced && !journal)
          throw new Error("The retired transcript store has no matching History journal");
        const boot = await bootId(db);
        const sources = fenced
          ? await readEntries(source.db, owner, "legacy")
          : await reconcile(db, source.db, owner, boot, check);
        if (!fenced) {
          if (!exclusive) return false;
          // An old tab in a room may not have opened the speech store yet.
          if (
            (
              await db.query(
                "SELECT 1 FROM meeting_session WHERE left_at IS NULL AND guest IS NULL AND (owner=$1 OR owner IS NULL) LIMIT 1",
                [owner],
              )
            ).rows.length
          )
            return false;
          const current = await importState(db, owner);
          if (sources.length && current?.staged_boot === boot) return false;
        }
        if (!(await parity(db, source.db, owner, sources)))
          throw new Error("Transcript migration parity is incomplete");
        check();
        await source.db.transaction((tx) =>
          tx.query("INSERT INTO history_legacy_fence(owner) VALUES($1) ON CONFLICT DO NOTHING", [
            owner,
          ]),
        );
        // At this point the source is durable and intact. On an uncertain destination
        // commit, leave it fenced and reconcile on the next independently reopened engine.
        await db.transaction(async (tx) => {
          check();
          await tx.query("UPDATE history_import SET state='promoted' WHERE owner=$1", [owner]);
        });
        await cleanup(db, source.db, owner, check);
        return true;
      } finally {
        await source.close();
      }
    },
  );
}
