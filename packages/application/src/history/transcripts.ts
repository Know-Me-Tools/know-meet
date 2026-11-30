import type { SavedTranscript, SavedTranscriptLine } from "@know-meet/domain";

export interface HistoryTranscriptCatalog {
  list(owner: string): Promise<{
    entries: readonly SavedTranscript[];
    migration: "ready" | "pending";
    authority: "legacy" | "catalog";
  }>;
  lines(owner: string, id: string): Promise<readonly SavedTranscriptLine[]>;
  search(owner: string, id: string, query: string): Promise<readonly number[]>;
  ready(owner: string): Promise<boolean>;
  save(owner: string, entry: SavedTranscript, lines: readonly SavedTranscriptLine[]): Promise<void>;
  /** Erases only the still-authoritative released source. Rejects a stale confirmation after cutover. */
  removeFromLegacy(owner: string, id: string): Promise<void>;
  remove(owner: string, id: string): Promise<void>;
}
