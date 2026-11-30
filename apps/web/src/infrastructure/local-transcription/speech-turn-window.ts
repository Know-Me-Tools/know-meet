import {
  LOCAL_SPEECH_RATE,
  MAX_SPEECH_CHUNK_MS,
  type SpeechChunk,
  type SpeechSampleWindow,
} from "./speech-ingress";

// Each source has its own window. Retain the preceding 80 ms for quiet consonants.
export const CAPTURE_FRAME_SAMPLES = 1_280;
const MAX_SAMPLES = (LOCAL_SPEECH_RATE * MAX_SPEECH_CHUNK_MS) / 1_000;
const FIRST_PREVIEW = 5_120;
const PREVIEW_STEP = 6_400;
const END_SILENCE = 7_680;
const RMS_FLOOR = 0.0025;

function audible(frame: Float32Array): boolean {
  // Look for voice in 10 ms intervals rather than averaging a transient across 80 ms.
  for (let offset = 0; offset < frame.length; offset += 160) {
    const end = Math.min(frame.length, offset + 160);
    let energy = 0;
    // The loop bounds keep every sample index inside the frame.
    for (let i = offset; i < end; i += 1) energy += (frame[i] as number) ** 2;
    if (energy >= (end - offset) * RMS_FLOOR ** 2) return true;
  }
  return false;
}

export function createSpeechTurnWindow(
  emit: (chunk: SpeechChunk) => void,
  gap: (startMs: number, endMs: number) => void,
) {
  const samples = new Float32Array(MAX_SAMPLES);
  const preceding = new Float32Array(CAPTURE_FRAME_SAMPLES);
  let precedingStart: number | null = null;
  let precedingTiming: SpeechSampleWindow | undefined;
  let turnId: string | null = null;
  let timing: SpeechSampleWindow | undefined;
  let startMs = 0;
  let filled = 0;
  let quiet = 0;
  let nextPreview = FIRST_PREVIEW;

  function reset() {
    samples.fill(0, 0, filled);
    preceding.fill(0);
    precedingStart = null;
    precedingTiming = undefined;
    turnId = null;
    timing = undefined;
    filled = 0;
    quiet = 0;
    nextPreview = FIRST_PREVIEW;
  }
  function send(kind: SpeechChunk["kind"]) {
    if (turnId === null) return;
    emit({
      turnId,
      kind,
      startMs,
      pcm: samples.subarray(0, filled),
      ...(kind === "final" && timing ? { samples: timing } : {}),
    });
  }
  return {
    frame(time: number, pcm: Float32Array, frameTiming?: SpeechSampleWindow) {
      const speech = audible(pcm);
      if (turnId === null) {
        if (!speech) {
          preceding.set(pcm);
          precedingStart = time;
          precedingTiming = frameTiming;
          return;
        }
        turnId = crypto.randomUUID();
        startMs = precedingStart ?? time;
        if (precedingStart !== null) {
          samples.set(preceding);
          filled = preceding.length;
          timing = precedingTiming;
          nextPreview += preceding.length;
        }
      }
      if (filled === 0) timing = frameTiming;
      else if (
        !timing ||
        !frameTiming ||
        timing.sourceEndSample !== frameTiming.sourceStartSample ||
        timing.sourceKey !== frameTiming.sourceKey ||
        timing.occurrenceId !== frameTiming.occurrenceId ||
        timing.epochId !== frameTiming.epochId ||
        timing.sampleRate !== frameTiming.sampleRate
      ) {
        timing = undefined;
      } else {
        // Bound skew against the clock observation for every contiguous frame.
        const observedSkew = Math.abs(time - (startMs + (filled * 1_000) / LOCAL_SPEECH_RATE));
        timing = {
          ...timing,
          sourceEndSample: frameTiming.sourceEndSample,
          uncertaintyMs: Math.max(timing.uncertaintyMs, frameTiming.uncertaintyMs + observedSkew),
        };
      }
      samples.set(pcm, filled);
      filled += pcm.length;
      quiet = speech ? 0 : quiet + pcm.length;
      if (quiet >= END_SILENCE || filled === MAX_SAMPLES) {
        send("final");
        reset();
      } else if (filled >= nextPreview) {
        send("preview");
        nextPreview = filled + PREVIEW_STEP;
      }
    },
    discontinuity() {
      // The preceding contiguous samples are still eligible for aligned settlement.
      if (filled > 0) send("final");
      reset();
    },
    cut() {
      if (filled > 0) gap(startMs, startMs + (filled * 1_000) / LOCAL_SPEECH_RATE);
      reset();
    },
  };
}
