import type { MeetingCaptureClock, RecordingTiming } from "@know-meet/domain";
import { alignFinalizedMix, type MixAlignmentReceipt } from "./decoded-mix";
import type { MixObservations } from "./mix-timing-witness";

export async function finalizeRecordingTiming(
  clipId: string,
  clock: MeetingCaptureClock | null,
  observed: MixObservations | null,
  finalized: Blob | null,
  onAlignment?: (receipt: MixAlignmentReceipt) => void,
): Promise<RecordingTiming | null> {
  if (!clock || !observed || observed.cutoffMs <= observed.admittedMs) return null;

  const base = {
    version: 1 as const,
    occurrenceId: clock.occurrenceId,
    epochId: clock.epochId,
    clipId,
    sourceIntervals: observed.sourceIntervals.map((interval) => ({
      ...interval,
      endMs: Math.min(interval.endMs, observed.cutoffMs),
    })),
    encoderStartMs: observed.encoderStartMs,
    admittedMs: observed.admittedMs,
    cutoffMs: observed.cutoffMs,
  };
  const receipt: MixAlignmentReceipt = {
    stage: "capture",
    runs: 0,
    witnessedWindows: observed.witnesses.length,
    centeredWindows: observed.landmarks.length,
    matchedWindows: 0,
    inconsistentSets: 0,
  };
  const match = finalized
    ? await alignFinalizedMix(finalized, observed, receipt).catch(() => null)
    : null;
  if (match) {
    // Publish only between two observed anchors in the same packet run.
    // Consent edges and uncertain endpoints remain outside that span.
    const [first, last] = match.meetingWitnessMs;
    const start = Math.max(observed.admittedMs, first, -match.offsetMs) + match.uncertaintyMs;
    const end = Math.min(observed.cutoffMs, last) - match.uncertaintyMs;
    if (end > start) {
      onAlignment?.(receipt);
      return {
        ...base,
        firstAudioPtsMs: match.firstPtsMs,
        evidence: "decoded-mix-correlation",
        witness: {
          meetingMs: match.meetingWitnessMs,
          mediaMs: match.mediaWitnessMs,
          residualMs: match.residualMs,
        },
        spans: [
          {
            meetingStartMs: start,
            meetingEndMs: end,
            mediaStartMs: start + match.offsetMs,
            mediaEndMs: end + match.offsetMs,
            uncertaintyMs: match.uncertaintyMs,
          },
        ],
      };
    }
    receipt.stage = "coverage";
  }
  if (finalized) onAlignment?.(receipt);
  return { ...base, firstAudioPtsMs: null, evidence: "unknown", spans: [] };
}
