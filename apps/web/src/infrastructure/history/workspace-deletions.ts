// TJ-ARCH-MOB-001 compliant
import type { HistoryDatabase } from "./history-database";

export interface LocalGroup {
  readonly kind: "meeting" | "transcript";
  readonly id: string;
}

export interface UndoReceipt {
  readonly id: string;
  readonly expiresAt: number;
  readonly all: boolean;
  readonly group: LocalGroup | null;
}

/** Only content owned by this principal may be hidden. Linked transcripts follow their meeting. */
const ownedGroups = `
  SELECT 'meeting'::text AS kind, id FROM meeting_session WHERE owner = $1
  UNION ALL
  SELECT 'transcript' AS kind, id FROM history_transcript
  WHERE owner = $1 AND occurrence_id IS NULL`;

export async function hideGroups(
  db: HistoryDatabase,
  owner: string,
  selected: LocalGroup | null,
  assertOwner: () => void,
): Promise<number> {
  return db.transaction(async (tx) => {
    assertOwner();
    const deadline = Date.now() + 7000;
    const written = await tx.query<{ id: string }>(
      `INSERT INTO history_hidden_group (owner,kind,id,receipt,expires_at,bulk)
       SELECT $1, g.kind, g.id, $2, $3, $4
       FROM (${ownedGroups}) g
       WHERE ($5::text IS NULL OR (g.kind = $5 AND g.id = $6))
       ON CONFLICT (owner,kind,id) DO NOTHING RETURNING id`,
      [
        owner,
        crypto.randomUUID(),
        deadline,
        selected === null,
        selected?.kind ?? null,
        selected?.id ?? null,
      ],
    );
    if (written.rows.length === 0) throw new Error("The selected history is no longer available.");
    assertOwner();
    return deadline;
  });
}

export interface UndoRow {
  kind: LocalGroup["kind"];
  id: string;
  receipt: string;
  expires_at: number | string;
  bulk: boolean;
}

export function toUndoReceipt(row: UndoRow | null): UndoReceipt | null {
  return row
    ? {
        id: row.receipt,
        expiresAt: Number(row.expires_at),
        all: row.bulk,
        group: row.bulk ? null : { kind: row.kind, id: row.id },
      }
    : null;
}

export async function restoreGroups(
  db: HistoryDatabase,
  owner: string,
  receipt: string,
  assertOwner: () => void,
) {
  await db.transaction(async (tx) => {
    assertOwner();
    const restored = await tx.query<{ id: string }>(
      `DELETE FROM history_hidden_group WHERE owner=$1 AND receipt=$2
       AND expires_at>$3 AND NOT purged RETURNING id`,
      [owner, receipt, Date.now()],
    );
    if (!restored.rows.length) throw new Error("The undo period has ended.");
    assertOwner();
  });
}

/** A single transaction drops the payload and marks its tombstones. OPFS and recording rows are independent. */
export async function purgeExpired(db: HistoryDatabase, owner: string, assertOwner: () => void) {
  const params = [owner, Date.now()];
  const due = "h.owner=$1 AND NOT h.purged AND h.expires_at <= $2";
  // Most reads have nothing to purge. Do not open a write transaction and flush IndexedDB then.
  const pending = await db.query(
    `SELECT 1 FROM history_hidden_group h WHERE ${due} LIMIT 1`,
    params,
  );
  if (!pending.rows.length) return;
  await db.transaction(async (tx) => {
    assertOwner();
    await tx.query(
      `DELETE FROM history_transcript t USING history_hidden_group h
       WHERE ${due} AND t.owner=h.owner AND (
         (h.kind='meeting' AND t.occurrence_id=h.id) OR (h.kind='transcript' AND t.id=h.id))`,
      params,
    );
    await tx.query(
      `DELETE FROM history_retention t USING history_hidden_group h
       WHERE ${due} AND h.kind='meeting' AND t.owner=h.owner AND t.occurrence_id=h.id`,
      params,
    );
    await tx.query(
      `DELETE FROM history_title_override t USING history_hidden_group h
       WHERE ${due} AND h.kind='meeting' AND t.owner=h.owner AND t.id=h.id`,
      params,
    );
    await tx.query(
      `UPDATE recording r SET timing=NULL FROM meeting_recording_link l, history_hidden_group h
       WHERE ${due} AND h.kind='meeting' AND h.id=l.meeting_id AND r.id=l.recording_id
       AND r.timing->>'occurrenceId'=l.meeting_id`,
      params,
    );
    await tx.query(
      `DELETE FROM meeting_session m USING history_hidden_group h
       WHERE ${due} AND h.kind='meeting' AND m.owner=h.owner AND m.id=h.id`,
      params,
    );
    await tx.query(`UPDATE history_hidden_group h SET purged=true WHERE ${due}`, params);
    assertOwner();
  });
}

export async function renameMeeting(
  db: HistoryDatabase,
  owner: string,
  id: string,
  value: string | null,
  assertOwner: () => void,
) {
  await db.transaction(async (tx) => {
    assertOwner();
    const visible = await tx.query(
      `SELECT 1 FROM meeting_session m WHERE m.owner=$1 AND m.id=$2 AND NOT EXISTS (
        SELECT 1 FROM history_hidden_group h WHERE h.owner=m.owner AND h.kind='meeting' AND h.id=m.id)`,
      [owner, id],
    );
    if (!visible.rows.length) throw new Error("This meeting is no longer available.");
    const title = value?.trim();
    if (title) {
      await tx.query(
        `INSERT INTO history_title_override (owner,id,title) VALUES ($1,$2,$3)
        ON CONFLICT (owner,id) DO UPDATE SET title=EXCLUDED.title`,
        [owner, id, title],
      );
    } else {
      await tx.query("DELETE FROM history_title_override WHERE owner=$1 AND id=$2", [owner, id]);
    }
    assertOwner();
  });
}
