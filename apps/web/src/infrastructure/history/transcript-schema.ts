/** Appended to the existing History worker migration chain. Legacy visibility is
 * decided by the owner's committed migration state, never by copied row presence. */
export const transcriptTables = [
  "ALTER TABLE meeting_session ADD COLUMN owner text",
  "ALTER TABLE meeting_session ADD COLUMN guest boolean",
  "ALTER TABLE meeting_session ADD COLUMN transcript_observation text CHECK (transcript_observation = 'never-local')",
  "CREATE INDEX meeting_owner ON meeting_session(owner,joined_at DESC,id DESC)",
  "ALTER TABLE recording ADD COLUMN IF NOT EXISTS timing jsonb",
  `CREATE TABLE history_transcript (
     owner text NOT NULL, id text NOT NULL, occurrence_id text, epoch_id text,
     label text NOT NULL, saved_at text NOT NULL, incomplete boolean NOT NULL,
     revision integer NOT NULL, provenance text NOT NULL, fingerprint text NOT NULL,
     PRIMARY KEY(owner,id)
   )`,
  "CREATE TABLE history_retention (owner text NOT NULL, occurrence_id text NOT NULL, PRIMARY KEY(owner,occurrence_id))",
  "CREATE INDEX transcript_occurrence ON history_transcript(owner,occurrence_id)",
  `CREATE TABLE history_segment (
     owner text NOT NULL, entry_id text NOT NULL, id integer NOT NULL,
     start_ms float8 NOT NULL, end_ms float8 NOT NULL, text text NOT NULL,
     gap boolean NOT NULL, speaker text, timing jsonb,
     PRIMARY KEY(owner,entry_id,id),
     FOREIGN KEY(owner,entry_id) REFERENCES history_transcript(owner,id) ON DELETE CASCADE
   )`,
  `CREATE TABLE history_import (
     owner text PRIMARY KEY, state text NOT NULL CHECK(state IN ('staged','promoted','clean')),
     staged_boot text NOT NULL
   )`,
  // The old History schema kept device-wide meetings, with no transcript ownership.
  // Bind just this fixed upgrade cohort once. A released tab can still create later
  // ownerless rows and a rotated guest key must never claim them automatically.
  "CREATE TABLE legacy_history_occurrence AS SELECT id FROM meeting_session",
] as const;
