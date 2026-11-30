import type { HistoryTranscriptCatalog } from "@know-meet/application";
import type { SavedTranscript, SavedTranscriptLine } from "@know-meet/domain";
import { openTranscriptDatabase } from "../local-transcription/transcript-database";
import type { HistoryDatabase, SqlRunner } from "./history-database";
import { validTranscriptKey } from "./history-owner";
import { advanceImport, hidden, importState } from "./transcript-migration";
import {
  findSegments,
  fingerprint,
  putCatalogEntry,
  readEntries,
  readSegments,
  type TranscriptStore,
  writeSegments,
} from "./transcript-rows";

type Work<T> = (
  db: HistoryDatabase,
  store: TranscriptStore,
  catalog: HistoryDatabase | null,
  check: () => void,
) => Promise<T>;

export function createHistoryTranscripts(
  openCatalog: () => Promise<HistoryDatabase>,
  currentOwner: () => string | null,
  notify: () => void,
): HistoryTranscriptCatalog {
  function authorize(owner: string) {
    if (currentOwner() !== owner) throw new Error("Transcript scope changed");
  }
  const withStore = async <T>(owner: string, work: Work<T>, migrate = false): Promise<T> => {
    validTranscriptKey(owner);
    const check = () => authorize(owner);
    const run = async () => {
      check();
      const catalog = await openCatalog().catch(() => null);
      const state = catalog ? await importState(catalog, owner).catch(() => undefined) : undefined;
      let ready = state?.state === "clean" || state?.state === "promoted";
      if (migrate && catalog && state?.state !== "clean") {
        try {
          ready = await advanceImport(catalog, owner, check);
        } catch {
          check();
          const latest = await importState(catalog, owner).catch(() => undefined);
          ready = latest?.state === "clean" || latest?.state === "promoted";
        }
      }
      if (ready && catalog) {
        const result = await work(catalog, "catalog", catalog, check);
        check();
        return result;
      }
      const legacy = await openTranscriptDatabase("retained");
      try {
        if (
          legacy.extended &&
          (await legacy.db.query("SELECT 1 FROM history_legacy_fence WHERE owner=$1", [owner])).rows
            .length
        )
          throw new Error("Migrated History is currently unavailable");
        const result = await work(
          legacy.db,
          legacy.extended ? "legacy" : "released",
          catalog,
          check,
        );
        check();
        return result;
      } finally {
        await legacy.close();
      }
    };
    return navigator.locks ? navigator.locks.request(`km-transcript-owner:${owner}`, run) : run();
  };

  async function linked(tx: SqlRunner, owner: string, entry: SavedTranscript) {
    if (
      entry.occurrenceId === null ||
      !(
        await tx.query("SELECT 1 FROM meeting_session WHERE id=$1 AND owner=$2", [
          entry.occurrenceId,
          owner,
        ])
      ).rows.length
    )
      throw new Error("The current meeting is unavailable");
    if (await hidden(tx, owner, entry.id, entry.occurrenceId))
      throw new Error("Transcript was deleted");
  }
  async function visibleEntry(
    db: HistoryDatabase,
    store: TranscriptStore,
    catalog: HistoryDatabase | null,
    owner: string,
    id: string,
  ) {
    const entry = (await readEntries(db, owner, store, id))[0];
    return entry && (!catalog || !(await hidden(catalog, owner, id, entry.occurrenceId)))
      ? entry
      : null;
  }

  async function remove(owner: string, id: string, legacyOnly: boolean) {
    validTranscriptKey(id);
    await withStore(owner, async (db, store, _catalog, check) => {
      if (legacyOnly && store === "catalog") {
        throw new Error("History migration finished. Reopen the entry before deleting it.");
      }
      await db.transaction(async (tx) => {
        check();
        const table = store === "catalog" ? "history_transcript" : "speech_entries";
        await tx.query(`DELETE FROM ${table} WHERE owner=$1 AND id=$2`, [owner, id]);
        check();
      });
      // Destination staging is reconciled against the authoritative keyset
      // during promotion. A durable source delete needs no destination write.
      if ((await readEntries(db, owner, store, id)).length > 0)
        throw new Error("Transcript removal could not be verified");
    });
    notify();
  }

  return {
    async list(owner) {
      authorize(owner);
      if (owner.startsWith("device-"))
        return { entries: [], migration: "ready", authority: "catalog" };
      return withStore(
        owner,
        async (db, store, catalog) => {
          const entries = await readEntries(db, owner, store);
          const suppressed = catalog
            ? (
                await catalog.query<{ kind: string; id: string }>(
                  "SELECT kind,id FROM history_hidden_group WHERE owner=$1",
                  [owner],
                )
              ).rows
            : [];
          const hiddenMeetings = new Set(
            suppressed.filter((row) => row.kind === "meeting").map((row) => row.id),
          );
          const hiddenEntries = new Set(
            suppressed.filter((row) => row.kind === "transcript").map((row) => row.id),
          );
          return {
            authority: store === "catalog" ? ("catalog" as const) : ("legacy" as const),
            entries: entries.filter(
              (entry) =>
                !hiddenEntries.has(entry.id) &&
                !(entry.occurrenceId !== null && hiddenMeetings.has(entry.occurrenceId)),
            ),
            migration:
              store === "catalog" &&
              catalog &&
              (await importState(catalog, owner))?.state === "clean"
                ? ("ready" as const)
                : ("pending" as const),
          };
        },
        true,
      );
    },
    async ready(owner) {
      authorize(owner);
      if (owner.startsWith("device-")) return true;
      // Unified erase requires durable source cleanup. Ordinary reads and new saves
      // may use the promoted catalog while duplicate cleanup is still in progress.
      return withStore(
        owner,
        async (_db, store, catalog) =>
          store === "catalog" &&
          catalog !== null &&
          (await importState(catalog, owner))?.state === "clean",
        true,
      );
    },
    async lines(owner, id) {
      validTranscriptKey(id);
      return withStore(owner, async (db, store, catalog) =>
        (await visibleEntry(db, store, catalog, owner, id))
          ? readSegments(db, owner, id, store)
          : [],
      );
    },
    async search(owner, id, query) {
      validTranscriptKey(id);
      return withStore(owner, async (db, store, catalog) =>
        (await visibleEntry(db, store, catalog, owner, id))
          ? findSegments(db, owner, id, query, store)
          : [],
      );
    },
    async save(owner, entry, lines) {
      validTranscriptKey(entry.id);
      if (!lines.length || lines.length > 4000 || entry.label.length > 120 || !entry.epochId)
        throw new Error("Transcript cannot be saved");
      await withStore(
        owner,
        async (db, store, catalog, check) => {
          if (store === "released" || (store === "legacy" && !catalog))
            throw new Error("Browser storage needs space to keep occurrence metadata");
          if (store === "legacy" && catalog) await linked(catalog, owner, entry);
          let saved: SavedTranscript = entry;
          const sorted: SavedTranscriptLine[] = [...lines].sort(
            (a, b) => a.startMs - b.startMs || a.id - b.id,
          );
          await db.transaction(async (tx) => {
            check();
            if (store === "catalog") await linked(tx, owner, entry);
            const entries = await readEntries(tx, owner, store);
            const prior = entries.find((row) => row.id === entry.id);
            if (prior && prior.occurrenceId !== entry.occurrenceId)
              throw new Error("Transcript occurrence changed");
            if (!prior && entries.length >= 100)
              throw new Error("Remove an older transcript before saving another");
            saved = { ...entry, revision: (prior?.revision ?? 0) + 1 };
            if (store === "catalog") {
              await putCatalogEntry(tx, owner, saved, sorted, await fingerprint(saved, sorted));
            } else {
              await tx.query(
                `INSERT INTO speech_entries(owner,id,label,saved_at,incomplete,occurrence_id,epoch_id)
               VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(owner,id) DO UPDATE SET
               label=EXCLUDED.label,saved_at=EXCLUDED.saved_at,incomplete=EXCLUDED.incomplete`,
                [
                  owner,
                  saved.id,
                  saved.label,
                  saved.savedAt,
                  saved.incomplete,
                  saved.occurrenceId,
                  saved.epochId,
                ],
              );
              await writeSegments(tx, owner, saved.id, sorted, "legacy");
            }
            check();
          });
          // The migration upsert records this legacy save's retention in the
          // catalog. Its acknowledgment depends only on the active store.
          const actual = (await readEntries(db, owner, store, saved.id))[0];
          if (
            !actual ||
            (await fingerprint(actual, await readSegments(db, owner, saved.id, store))) !==
              (await fingerprint(saved, sorted))
          )
            throw new Error("Transcript save could not be verified");
        },
        true,
      );
      notify();
    },
    remove: (owner, id) => remove(owner, id, false),
    removeFromLegacy: (owner, id) => remove(owner, id, true),
  };
}
