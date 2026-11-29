export interface LocalTranscriptLine {
  readonly id: number;
  readonly startMs: number;
  readonly windowStartMs?: number;
  readonly endMs: number;
  readonly text: string;
  readonly gap: boolean;
  readonly speaker: string | null;
  readonly speakerKey?: string;
}

export interface TranscriptOccurrence {
  readonly lineId: number;
  readonly start: number;
  readonly end: number;
}

export interface LocalTranscriptEntry {
  readonly id: string;
  readonly label: string;
  readonly savedAt: string;
  readonly incomplete: boolean;
}

export function transcriptWords(text: string) {
  return Array.from(text.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu), (match) => ({
    term: match[0].normalize("NFC").toLowerCase(),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

// The GIN index narrows the corpus. Exact offsets come from the original text
// so repeated words, mixed case and punctuation keep their display positions.
export function transcriptOccurrences(
  line: LocalTranscriptLine,
  terms: readonly string[],
): TranscriptOccurrence[] {
  const tokens = transcriptWords(line.text);
  const hits: TranscriptOccurrence[] = [];
  for (let i = 0; i + terms.length <= tokens.length; i++) {
    if (!terms.every((term, offset) => tokens[i + offset]?.term === term)) continue;
    const first = tokens[i];
    const last = tokens[i + terms.length - 1];
    if (first && last) hits.push({ lineId: line.id, start: first.start, end: last.end });
  }
  return hits;
}
