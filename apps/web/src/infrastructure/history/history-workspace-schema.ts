// TJ-ARCH-MOB-001 compliant
/** Keep the deletion marker after purging its content so a stale writer cannot replay it. */
export const historyWorkspaceTables = [
  `CREATE TABLE IF NOT EXISTS history_hidden_group (
    owner text NOT NULL, kind text NOT NULL CHECK (kind IN ('meeting','transcript')),
    id text NOT NULL, receipt text NOT NULL, expires_at bigint NOT NULL,
    bulk boolean NOT NULL DEFAULT false, purged boolean NOT NULL DEFAULT false,
    PRIMARY KEY (owner, kind, id))`,
  `CREATE INDEX IF NOT EXISTS history_undo_deadline ON history_hidden_group (owner, expires_at)
    WHERE purged = false`,
  `CREATE TABLE IF NOT EXISTS history_title_override (
    owner text NOT NULL, id text NOT NULL, title text NOT NULL,
    PRIMARY KEY (owner,id))`,
] as const;
