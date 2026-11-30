// TJ-ARCH-MOB-001 compliant
import type { HistoryChatMessage, SavedTranscript } from "@know-meet/domain";
import type { HistoryDatabase } from "./history-database";
import {
  type ChatRow,
  type SessionRow,
  toHistoryChatMessageRow,
  toMeetingSummary,
} from "./history-rows";
import { toUndoReceipt, type UndoRow } from "./workspace-deletions";
import { workspaceSnapshotSql } from "./workspace-snapshot-sql";

interface WorkspaceMeetingRow extends SessionRow {
  override_title: string | null;
  guest: boolean | null;
  had_transcript: boolean;
  transcript_observation: string | null;
}

interface SnapshotRow {
  clean: boolean;
  meetings: WorkspaceMeetingRow[];
  messages: ChatRow[];
  transcripts: SavedTranscript[];
  hidden: string[];
  sizes: Record<string, number>;
  undo: UndoRow | null;
  expired: boolean;
}

export async function workspaceRows(db: HistoryDatabase, owner: string) {
  const { rows } = await db.query<SnapshotRow>(workspaceSnapshotSql, [owner, Date.now()]);
  const snapshot = rows[0];
  if (!snapshot) throw new Error("History snapshot unavailable");
  const meetings = snapshot.meetings.flatMap((row) => {
    const summary = toMeetingSummary(row);
    if (!summary) return [];
    return [
      {
        ...summary,
        title: row.override_title ?? summary.title,
        guest: row.guest,
        hadTranscript: row.had_transcript,
        transcriptObservation: row.transcript_observation,
      },
    ];
  });
  const chat = new Map<string, HistoryChatMessage[]>();
  for (const row of snapshot.messages) {
    const message = toHistoryChatMessageRow(row);
    if (!message) continue;
    const group = chat.get(row.meeting_id);
    if (group) group.push(message);
    else chat.set(row.meeting_id, [message]);
  }
  return {
    meetings,
    chat,
    clean: snapshot.clean,
    transcripts: snapshot.transcripts,
    sizes: new Map(Object.entries(snapshot.sizes)),
    hidden: new Set(snapshot.hidden),
    undo: toUndoReceipt(snapshot.undo),
    expired: snapshot.expired,
  };
}
