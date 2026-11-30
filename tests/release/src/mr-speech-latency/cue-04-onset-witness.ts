import { alignEnvelope, type Bin } from "../mr-speech-media.ts";

const BIN_MS = 10;
const BIN_SAMPLES = 160;
const CUE_04_LEADING_BINS = 60;
// The frozen reference has a quiet trough at 270 ms between its leading lobes.
const CUE_04_SPLIT_BIN = 27;

export function cue04OnsetWitness(
  samples: Bin[],
  reference: number[],
  onset: number,
  scheduled: number,
  devonTrack: string,
) {
  if (reference.length < CUE_04_LEADING_BINS || onset < 0 || onset >= CUE_04_SPLIT_BIN) return null;

  function matchWindow(start: number, end: number) {
    const offsets = new Set<number>();
    const match = alignEnvelope(
      samples,
      reference.slice(start, end),
      Math.max(0, onset - start),
      false,
      scheduled + start * BIN_MS,
      offsets,
    );
    if (!match) return null;
    const projectionMs = Math.max(0, start - onset) * BIN_MS;
    return {
      ...match,
      lo: match.lo - projectionMs,
      hi: match.hi - projectionMs,
      reference: { start, end },
      projectedStarts: [...offsets].map((offset) => offset - start * BIN_SAMPLES),
    };
  }

  const leading = matchWindow(0, CUE_04_LEADING_BINS);
  const first = matchWindow(0, CUE_04_SPLIT_BIN);
  const second = matchWindow(CUE_04_SPLIT_BIN, CUE_04_LEADING_BINS);
  // Search all remote tracks before checking the warmup source. Filtering to
  // Devon first would hide competing tracks from the existing ambiguity tests.
  if (!leading || !first || !second || leading.track !== devonTrack) return null;
  const windows = [leading, first, second];
  if (
    windows.some(({ track }) => track !== leading.track) ||
    Math.max(...windows.map(({ lo }) => lo)) > Math.min(...windows.map(({ hi }) => hi))
  )
    return null;

  // Clock uncertainty alone can make nearby false matches overlap. All three
  // windows must also agree on the exact projected start in admitted samples.
  const admittedOffsets = new Set(
    samples
      .filter(({ local, track }) => !local && track === leading.track)
      .map((row) => row.offset),
  );
  const leadingOffsets = Array.from({ length: CUE_04_LEADING_BINS }, (_, i) => i * BIN_SAMPLES);
  const commonStarts = leading.projectedStarts.filter(
    (start) =>
      first.projectedStarts.includes(start) &&
      second.projectedStarts.includes(start) &&
      leadingOffsets.every((offset) => admittedOffsets.has(start + offset)),
  );
  if (commonStarts.length === 0) return null;

  // Keep the earliest plausible onset across windows when grading paint time.
  return {
    track: leading.track,
    lo: Math.min(...windows.map(({ lo }) => lo)),
    hi: Math.max(...windows.map(({ hi }) => hi)),
    score: Math.min(...windows.map(({ score }) => score)),
    method: "cue-04-leading-lobes" as const,
    windows,
    commonStarts,
  };
}
