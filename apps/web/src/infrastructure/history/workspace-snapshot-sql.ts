// TJ-ARCH-MOB-001 compliant
import { SUMMARY_SELECT } from "./history-rows";
import { transcriptHeaderColumns } from "./transcript-rows";

/** One PostgreSQL statement gives the browser a consistent owner-scoped projection,
 * without opening a write transaction or issuing a worker RPC for every relation. */
export const workspaceSnapshotSql = `
  WITH hidden AS (
    SELECT * FROM history_hidden_group WHERE owner=$1
  ), visible_meeting AS (
    SELECT s.* FROM meeting_session s WHERE s.owner=$1 AND NOT EXISTS (
      SELECT 1 FROM hidden h WHERE h.kind='meeting' AND h.id=s.id)
  ), summaries AS (
    ${SUMMARY_SELECT} WHERE s.id IN (SELECT id FROM visible_meeting)
  ), messages AS (
    SELECT c.* FROM chat_message c JOIN visible_meeting m ON m.id=c.meeting_id
  ), meetings AS (
    SELECT s.*, m.guest, m.transcript_observation, o.title AS override_title,
      EXISTS (SELECT 1 FROM history_retention t WHERE t.owner=$1 AND t.occurrence_id=s.id)
        AS had_transcript
    FROM summaries s JOIN visible_meeting m ON m.id=s.id
    LEFT JOIN history_title_override o ON o.owner=m.owner AND o.id=m.id
  ), catalog AS (
    SELECT EXISTS (SELECT 1 FROM history_import WHERE owner=$1 AND state='clean') AS clean
  ), words AS (
    SELECT t.* FROM history_transcript t WHERE t.owner=$1 AND (SELECT clean FROM catalog)
      AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.kind='transcript' AND h.id=t.id)
      AND (t.occurrence_id IS NULL OR t.occurrence_id IN (SELECT id FROM visible_meeting))
  ), headers AS (
    SELECT ${transcriptHeaderColumns("catalog")} FROM words e
  ), sizes AS (
    SELECT 'meeting:'||m.id AS key, pg_column_size(m) AS n FROM visible_meeting m
    UNION ALL SELECT 'meeting:'||c.meeting_id,pg_column_size(c) FROM messages c
    UNION ALL SELECT 'meeting:'||l.meeting_id,pg_column_size(l)
      FROM meeting_recording_link l JOIN visible_meeting m ON m.id=l.meeting_id
    UNION ALL SELECT 'meeting:'||o.id,pg_column_size(o)
      FROM history_title_override o JOIN visible_meeting m ON o.id=m.id AND o.owner=m.owner
    UNION ALL SELECT COALESCE('meeting:'||t.occurrence_id,'transcript:'||t.id),pg_column_size(t) FROM words t
    UNION ALL SELECT COALESCE('meeting:'||t.occurrence_id,'transcript:'||t.id),pg_column_size(s)
      FROM history_segment s JOIN words t ON t.owner=s.owner AND t.id=s.entry_id
  ), totals AS (
    SELECT key,sum(n) AS bytes FROM sizes GROUP BY key
  ), undo AS (
    SELECT kind,id,receipt,expires_at,bulk FROM hidden
    WHERE NOT purged AND expires_at>$2 ORDER BY expires_at DESC,receipt DESC LIMIT 1
  )
  SELECT catalog.clean,
    COALESCE((SELECT jsonb_agg(m ORDER BY m.joined_at DESC,m.id) FROM meetings m),'[]') AS meetings,
    COALESCE((SELECT jsonb_agg(c ORDER BY c.meeting_id,c.sent_at,c.id) FROM messages c),'[]') AS messages,
    COALESCE((SELECT jsonb_agg(e ORDER BY e."savedAt" DESC,e.id) FROM headers e),'[]') AS transcripts,
    COALESCE((SELECT jsonb_agg(kind||':'||id) FROM hidden),'[]') AS hidden,
    COALESCE((SELECT jsonb_object_agg(key,bytes) FROM totals),'{}') AS sizes,
    (SELECT to_jsonb(u) FROM undo u) AS undo,
    EXISTS (SELECT 1 FROM hidden WHERE NOT purged AND expires_at<=$2) AS expired
  FROM catalog`;
