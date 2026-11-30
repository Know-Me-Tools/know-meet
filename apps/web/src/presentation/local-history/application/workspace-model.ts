// TJ-ARCH-MOB-001 compliant
/** This view receives only content authorized for the current local owner. */
export type GroupKey = `meeting:${string}` | `transcript:${string}`;
export type HistorySection = "overview" | "transcript" | "chat" | "recording" | "details";

export interface ReaderLine {
  /** Stable within the source group, including across repeated saves. */
  id: string;
  text: string;
  speaker: string | null;
  startMs: number | null;
  endMs: number | null;
  recordingIntervals?: readonly {
    clipId: string;
    startMs: number;
    endMs: number;
    uncertaintyMs: number;
  }[];
}
export interface ReaderTranscript {
  id: string;
  label: string;
  incomplete: boolean;
  lines: readonly ReaderLine[];
  gaps: readonly { startMs: number; endMs: number }[];
}
export interface WorkspaceEntry {
  key: GroupKey;
  title: string;
  code: string | null;
  at: number;
  durationMs: number | null;
  people: readonly string[];
  guest: boolean | null;
  transcripts: readonly ReaderTranscript[];
  /** Used when no retained transcript is available. */
  speechState: "cleared" | "never" | "unknown";
  chat: readonly {
    id: string;
    text: string;
    sender: string;
    at: number;
    audience: string;
    sent: boolean;
  }[];
  clips: readonly {
    id: string;
    title: string;
    status: "available" | "missing" | "pending" | "unknown";
    coverage: "known" | "unknown";
    spans?: readonly {
      meetingStartMs: number;
      meetingEndMs: number;
      mediaStartMs: number;
      mediaEndMs: number;
      uncertaintyMs: number;
    }[];
  }[];
  bytes: number | null;
  summary?: { text: string; author: string };
}
export interface HistoryWorkspaceModel {
  ownerGeneration: number;
  ownerKey: string;
  entries: readonly WorkspaceEntry[];
  status: "loading" | "ready" | "blocked" | "error";
  error: string | null;
  migrationPending: boolean;
  readonly legacyOnly: boolean;
  storage: {
    historyBytes: number | null;
    originUsage: number | null;
    originQuota: number | null;
    protection: "granted" | "off" | "refused" | "unsupported" | "unknown" | "error";
  };
  pendingUndo: { id: string; expiresAt: number; all: boolean; key: GroupKey | null } | null;
  reload(): void;
  rename(key: GroupKey, title: string | null): Promise<void>;
  deleteGroup(key: GroupKey): Promise<void>;
  removeFromLegacy(key: GroupKey): Promise<void>;
  deleteAll(): Promise<void>;
  undo(id: string): Promise<void>;
  requestPersistence(): Promise<void>;
}
