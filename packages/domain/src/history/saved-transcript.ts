import type { TranscriptCaptureTiming } from "./recording-timing.ts";

/** Identity is the tuple (owner, transcript id, line id). Sequence is assigned at capture. */
export interface SavedTranscriptLine {
  readonly id: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly gap: boolean;
  readonly speaker: string | null;
  readonly timing?: TranscriptCaptureTiming;
}

export interface SavedTranscript {
  readonly id: string;
  readonly label: string;
  readonly savedAt: string;
  readonly incomplete: boolean;
  readonly occurrenceId: string | null;
  readonly epochId: string | null;
  readonly revision: number;
  readonly provenance: "local-save" | "legacy";
}
