import type { MeetingCaptureClock, RecordingSourceInterval } from "@know-meet/domain";

// Only transient amplitude summaries of the already admitted encoder mix. Raw
// samples never leave this call and no diagnostic audio or marker is injected.
export const ENVELOPE_BIN_MS = 5;
const WITNESS_SAMPLES = 24;

export interface MixWitness {
  readonly meetingStartMs: number;
  readonly uncertaintyMs: number;
  readonly envelope: readonly number[];
  readonly bandwidth?: readonly number[];
  readonly transitionStrength?: number;
}

export interface MixObservations {
  readonly encoderStartMs: number;
  readonly admittedMs: number;
  readonly cutoffMs: number;
  readonly continuous: boolean;
  readonly sourceIntervals: readonly RecordingSourceInterval[];
  readonly witnesses: readonly MixWitness[];
  readonly landmarks: readonly MixWitness[];
}

export interface MixTap {
  sample(): { latest: MixWitness | null; landmark: MixWitness | null } | null;
  continuous(): boolean;
  dispose(): void;
}

export function createMixTap(
  context: AudioContext,
  bus: AudioNode,
  clock: MeetingCaptureClock,
): MixTap {
  const analyser = context.createAnalyser();
  analyser.fftSize = 16384;
  bus.connect(analyser);
  const pcm = new Float32Array(analyser.fftSize);
  let continuous = true;
  const stateChanged = () => {
    if (context.state !== "running") continuous = false;
  };
  context.addEventListener("statechange", stateChanged);
  const step = (context.sampleRate * ENVELOPE_BIN_MS) / 1000;
  return {
    continuous: () => continuous && context.state === "running",
    sample: () => {
      if (context.state !== "running" || !continuous) return null;
      const before = performance.now();
      const frameBefore = context.currentTime;
      analyser.getFloatTimeDomainData(pcm);
      const frameAfter = context.currentTime;
      const after = performance.now();
      // Include the recent rendered history so an onset first observed at the
      // edge of a polling window can later be retained with both of its sides.
      const count = Math.min(64, Math.floor(pcm.length / step));
      if (count < WITNESS_SAMPLES) return null;
      const windowLength = Math.round(step * count);
      const envelope: number[] = [];
      const bandwidth: number[] = [];
      for (let i = 0; i < count; i++) {
        const from = pcm.length - windowLength + Math.round(i * step);
        const to = pcm.length - windowLength + Math.round((i + 1) * step);
        let energy = 0;
        let slopeEnergy = 0;
        for (let j = from; j < to; j++) {
          const value = pcm[j] ?? 0;
          energy += value * value;
          if (j > 0) slopeEnergy += (value - (pcm[j - 1] ?? value)) ** 2;
        }
        envelope.push(Math.sqrt(energy / (to - from)));
        // RMS sample derivative divided by signal RMS. Same units at either
        // sample rate; an amplitude edge alone cannot identify a tonal event.
        bandwidth.push(energy > 0 ? context.sampleRate * Math.sqrt(slopeEnergy / energy) : 0);
      }
      pcm.fill(0);
      const startMs =
        (before + after) / 2 - clock.originMs - (windowLength * 1000) / context.sampleRate;
      const uncertaintyMs =
        after - before + (frameAfter - frameBefore) * 1000 + 128_000 / context.sampleRate;
      const witness = (bin: number, strength?: number): MixWitness | null => {
        const values = envelope.slice(bin, bin + WITNESS_SAMPLES);
        const peak = Math.max(...values);
        if (peak < 0.002 || Math.min(...values) > peak * 0.8) return null;
        return {
          meetingStartMs: startMs + bin * ENVELOPE_BIN_MS,
          uncertaintyMs,
          envelope: values,
          ...(strength === undefined
            ? {}
            : {
                bandwidth: bandwidth.slice(bin, bin + WITNESS_SAMPLES),
                transitionStrength: strength,
              }),
        };
      };
      const half = WITNESS_SAMPLES / 2;
      let edge = half;
      let strongest = 0;
      for (let center = half; center <= count - half; center++) {
        let difference = 0;
        for (let i = 0; i < half; i++) {
          difference += (envelope[center + i] ?? 0) - (envelope[center - 1 - i] ?? 0);
        }
        // Require the transition itself at the center, with a full half
        // window already rendered on each side of it.
        const local =
          (envelope[center] ?? 0) +
          (envelope[center + 1] ?? 0) -
          (envelope[center - 1] ?? 0) -
          (envelope[center - 2] ?? 0);
        const strength = Math.abs(difference * local);
        if (strength > strongest) {
          strongest = strength;
          edge = center;
        }
      }
      return {
        latest: witness(count - WITNESS_SAMPLES),
        landmark: strongest > 0 ? witness(edge - half, strongest) : null,
      };
    },
    dispose: () => {
      context.removeEventListener("statechange", stateChanged);
      bus.disconnect(analyser);
      analyser.disconnect();
      pcm.fill(0);
    },
  };
}
