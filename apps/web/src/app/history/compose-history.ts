// TJ-ARCH-MOB-001 compliant
import {
  createHistoryChangeBus,
  createPgliteHistoryRepository,
  openHistoryDatabase,
  readStoragePersisted,
  requestStoragePersistence,
} from "../../infrastructure/history";
import type { HistoryDatabase } from "../../infrastructure/history/history-database";
import { currentHistoryOwner } from "../../infrastructure/history/history-owner";
import { migrateHistory } from "../../infrastructure/history/history-schema";
import { createHistoryTranscripts } from "../../infrastructure/history/history-transcripts";
import type { HistoryServices } from "./history-services";

/**
 * Local history over PGlite: nothing opens until the first read or write, so a tab that
 * never joins a meeting or opens the history screen never loads the database. Composed
 * once; a second call would start a second change bus for the same store.
 */
export function composeHistory(isGuest: () => boolean): HistoryServices {
  const owner = (create = false) => currentHistoryOwner(isGuest(), create);
  const changes = createHistoryChangeBus();
  const notify = () => changes.publish({ kind: "cleared" });
  // One worker client for the whole tab: the recordings index shares it (wc10).
  let opening: Promise<HistoryDatabase> | null = null;
  const openDatabase = (): Promise<HistoryDatabase> => {
    if (opening === null) {
      const attempt = openHistoryDatabase().then(async (db) => {
        try {
          await migrateHistory(db);
          const firstOwner = owner(true);
          if (firstOwner !== null) {
            await db.transaction(async (tx) => {
              if (owner() !== firstOwner) throw new Error("History scope changed");
              await tx.query(
                `UPDATE meeting_session SET owner=$1 WHERE owner IS NULL
                AND id IN (SELECT id FROM legacy_history_occurrence)`,
                [firstOwner],
              );
              await tx.query("DELETE FROM legacy_history_occurrence");
              if (owner() !== firstOwner) throw new Error("History scope changed");
            });
          }
          return db;
        } catch (error) {
          // A failed upgrade must release this client and its leader before a
          // later read retries, even when the IndexedDB flush rejected.
          await db.close().catch(() => undefined);
          throw error;
        }
      });
      opening = attempt;
      // A failed open is tried again on the next call.
      attempt.catch(() => {
        if (opening === attempt) opening = null;
      });
    }
    return opening;
  };
  const repository = createPgliteHistoryRepository({
    openDatabase,
    changes,
    owner,
    isPersisted: readStoragePersisted,
  });
  return {
    owner,
    notify,
    async recordNeverTranscribed(subject, occurrence) {
      const db = await openDatabase();
      const written = await db.transaction(async (tx) => {
        if (owner() !== subject) return false;
        const result = await tx.query(
          `UPDATE meeting_session SET transcript_observation='never-local'
          WHERE owner=$1 AND id=$2 AND end_reason='left' AND left_at IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM history_retention WHERE owner=$1 AND occurrence_id=$2)
          AND NOT EXISTS(SELECT 1 FROM history_hidden_group WHERE owner=$1 AND kind='meeting' AND id=$2)
          RETURNING id`,
          [subject, occurrence],
        );
        if (owner() !== subject) throw new Error("History owner changed");
        return result.rows.length > 0;
      });
      if (written) notify();
    },
    transcripts: createHistoryTranscripts(openDatabase, owner, notify),
    repository,
    openDatabase,
    requestPersistence: async () => {
      await requestStoragePersistence();
      return repository.status();
    },
  };
}
