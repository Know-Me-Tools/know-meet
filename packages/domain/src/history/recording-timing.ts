/** One browser-local monotonic epoch opened with this History occurrence. */
export interface MeetingCaptureClock {
  readonly occurrenceId: string;
  readonly epochId: string;
  readonly originMs: number;
}

export interface TranscriptCaptureTiming {
  readonly sourceKey: string;
  readonly occurrenceId: string;
  readonly epochId: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly sourceStartSample: number;
  readonly sourceEndSample: number;
  readonly sampleRate: number;
  readonly chunkStartMs: number;
  readonly decoderStartMs: number;
  readonly decoderEndMs: number;
  readonly decoderResolutionMs: number;
  readonly uncertaintyMs: number;
}

export interface RecordingSourceInterval {
  readonly sourceKey: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface RecordingCoverageSpan {
  readonly meetingStartMs: number;
  readonly meetingEndMs: number;
  readonly mediaStartMs: number;
  readonly mediaEndMs: number;
  readonly uncertaintyMs: number;
}

export interface RecordingTiming {
  readonly version: 1;
  readonly occurrenceId: string;
  readonly epochId: string;
  readonly clipId: string;
  readonly encoderStartMs: number;
  readonly admittedMs: number;
  readonly cutoffMs: number;
  readonly firstAudioPtsMs: number | null;
  readonly evidence: "decoded-mix-correlation" | "unknown";
  readonly spans: readonly RecordingCoverageSpan[];
  readonly sourceIntervals: readonly RecordingSourceInterval[];
  readonly witness?: {
    readonly meetingMs: readonly number[];
    readonly mediaMs: readonly number[];
    readonly residualMs: number;
  };
}

/** Half-open, epoch-scoped mapping. Partial overlap does not establish a passage. */
export function mapRecordingInterval(
  clip: RecordingTiming | null | undefined,
  segment: TranscriptCaptureTiming | null | undefined,
): { startMs: number; endMs: number; uncertaintyMs: number } | null {
  if (
    !clip ||
    !segment ||
    clip.evidence !== "decoded-mix-correlation" ||
    segment.occurrenceId !== clip.occurrenceId ||
    segment.epochId !== clip.epochId ||
    !(segment.endMs > segment.startMs) ||
    !Number.isFinite(segment.uncertaintyMs) ||
    segment.uncertaintyMs < 0
  )
    return null;

  const earliest = segment.startMs - segment.uncertaintyMs;
  const latest = segment.endMs + segment.uncertaintyMs;
  const included = clip.sourceIntervals.some(
    (entry) =>
      entry.sourceKey === segment.sourceKey && entry.startMs <= earliest && entry.endMs >= latest,
  );
  if (!included) return null;
  const span = clip.spans.find(
    (entry) => entry.meetingStartMs <= earliest && entry.meetingEndMs >= latest,
  );
  if (!span) return null;
  return {
    startMs: span.mediaStartMs + (segment.startMs - span.meetingStartMs),
    endMs: span.mediaStartMs + (segment.endMs - span.meetingStartMs),
    uncertaintyMs: span.uncertaintyMs + segment.uncertaintyMs,
  };
}
