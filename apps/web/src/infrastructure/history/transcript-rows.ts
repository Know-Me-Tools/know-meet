import type { SavedTranscript, SavedTranscriptLine } from "@know-meet/domain";
import type { SqlRunner } from "./history-database";

export type TranscriptStore = "legacy" | "released" | "catalog";

const names = {
  catalog: { entry: "history_transcript", line: "history_segment", entryId: "entry_id" },
  released: { entry: "speech_entries", line: "speech_lines", entryId: "entry" },
  legacy: { entry: "speech_entries", line: "speech_lines", entryId: "entry" },
} as const;

export function transcriptHeaderColumns(store: TranscriptStore) {
  const occurrence = store === "released" ? "NULL::text" : "e.occurrence_id";
  const epoch = store === "released" ? "NULL::text" : "e.epoch_id";
  const revision = store === "released" ? "1" : "e.revision";
  return `e.id,e.label,e.saved_at AS "savedAt",e.incomplete,${occurrence} AS "occurrenceId",
    ${epoch} AS "epochId",${revision} AS revision,
    CASE WHEN ${occurrence} IS NULL THEN 'legacy' ELSE 'local-save' END AS provenance`;
}

export async function readEntries(
  db: SqlRunner,
  owner: string,
  store: TranscriptStore,
  id?: string,
) {
  const t = names[store];
  return (
    await db.query<SavedTranscript>(
      `SELECT ${transcriptHeaderColumns(store)}
     FROM ${t.entry} e WHERE e.owner=$1 AND ($2::text IS NULL OR e.id=$2) ORDER BY e.saved_at DESC,e.id`,
      [owner, id ?? null],
    )
  ).rows;
}

export async function readSegments(
  db: SqlRunner,
  owner: string,
  id: string,
  store: TranscriptStore,
) {
  const t = names[store];
  const rows = (
    await db.query<SavedTranscriptLine & { timing: SavedTranscriptLine["timing"] | null }>(
      `SELECT id,start_ms AS "startMs",end_ms AS "endMs",text,gap,speaker,${store === "released" ? "NULL::jsonb AS timing" : "timing"}
     FROM ${t.line} WHERE owner=$1 AND ${t.entryId}=$2 ORDER BY start_ms,id`,
      [owner, id],
    )
  ).rows;
  return rows.map(({ timing, ...line }) => (timing ? { ...line, timing } : line));
}

export async function findSegments(
  db: SqlRunner,
  owner: string,
  id: string,
  query: string,
  store: TranscriptStore,
) {
  const t = names[store];
  const { rows } = await db.query<{ id: number }>(
    `/* kmt-retained-lexical-search */ SELECT id FROM ${t.line}
     WHERE owner=$1 AND ${t.entryId}=$2 AND NOT gap
       AND regexp_split_to_array(lower(text),'[^[:alnum:]]+')
           @> array_remove(regexp_split_to_array(lower($3),'[^[:alnum:]]+'),'')
     ORDER BY start_ms,id`,
    [owner, id, query],
  );
  return rows.map((row) => row.id);
}

// Preserve the ordered segment payload and id instead of deriving id from display position.
export async function writeSegments(
  db: SqlRunner,
  owner: string,
  id: string,
  lines: readonly SavedTranscriptLine[],
  store: TranscriptStore,
) {
  const t = names[store];
  await db.query(`DELETE FROM ${t.line} WHERE owner=$1 AND ${t.entryId}=$2`, [owner, id]);
  await db.query(
    `INSERT INTO ${t.line}(owner,${t.entryId},id,start_ms,end_ms,text,gap,speaker,timing)
     SELECT $1,$2,x.id,x."startMs",x."endMs",x.text,x.gap,x.speaker,x.timing
     FROM jsonb_to_recordset($3::jsonb) AS x(id integer,"startMs" float8,"endMs" float8,
         text text,gap boolean,speaker text,timing jsonb)`,
    [owner, id, JSON.stringify(lines)],
  );
}

export async function fingerprint(entry: SavedTranscript, lines: readonly SavedTranscriptLine[]) {
  // PostgreSQL canonicalizes jsonb member order; canonicalize recursively on both sides.
  const bytes = new TextEncoder().encode(
    JSON.stringify([entry, lines], (_key, value: unknown) =>
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : value,
    ),
  );
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function putCatalogEntry(
  tx: SqlRunner,
  owner: string,
  entry: SavedTranscript,
  lines: readonly SavedTranscriptLine[],
  digest: string,
) {
  await tx.query(
    `INSERT INTO history_transcript(owner,id,occurrence_id,epoch_id,label,saved_at,incomplete,revision,provenance,fingerprint)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT(owner,id) DO UPDATE SET occurrence_id=EXCLUDED.occurrence_id,epoch_id=EXCLUDED.epoch_id,
       label=EXCLUDED.label,saved_at=EXCLUDED.saved_at,incomplete=EXCLUDED.incomplete,
       revision=EXCLUDED.revision,provenance=EXCLUDED.provenance,fingerprint=EXCLUDED.fingerprint`,
    [
      owner,
      entry.id,
      entry.occurrenceId,
      entry.epochId,
      entry.label,
      entry.savedAt,
      entry.incomplete,
      entry.revision,
      entry.provenance,
      digest,
    ],
  );
  await writeSegments(tx, owner, entry.id, lines, "catalog");
  if (entry.occurrenceId !== null)
    await tx.query(
      "INSERT INTO history_retention(owner,occurrence_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [owner, entry.occurrenceId],
    );
}
