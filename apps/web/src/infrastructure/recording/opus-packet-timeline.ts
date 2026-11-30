// TJ-ARCH-MOB-001 compliant
import type { OpusBlock } from "./webm-track-coverage";

/** WebM's capture timestamps can jitter even when consecutive Opus payloads
 * carry exactly their declared sample counts. Track the entire phase range
 * against the sample clock. Restart before it can admit a different packet
 * position, including accumulated drift across many individually small steps. */
export class OpusPacketRun {
  readonly firstPtsMs: number;
  private nextSampleMs: number;
  private lastPacketPts = -Infinity;
  private shortestMs = Infinity;
  private minPhase = 0;
  private maxPhase = 0;
  private resolutionMs = 0;

  constructor(firstPtsMs: number) {
    this.firstPtsMs = firstPtsMs;
    this.nextSampleMs = firstPtsMs;
  }

  append(packet: OpusBlock): number | null {
    const sampleMs = this.nextSampleMs;
    const phase = packet.ptsMs - sampleMs;
    const min = Math.min(this.minPhase, phase);
    const max = Math.max(this.maxPhase, phase);
    const shortest = Math.min(this.shortestMs, packet.durationMs);
    const resolution = Math.max(this.resolutionMs, packet.resolutionMs);
    if (
      packet.ptsMs <= this.lastPacketPts ||
      (this.lastPacketPts !== -Infinity && max - min + 2 * resolution >= shortest / 2)
    ) {
      return null;
    }
    this.minPhase = min;
    this.maxPhase = max;
    this.shortestMs = shortest;
    this.resolutionMs = resolution;
    this.lastPacketPts = packet.ptsMs;
    this.nextSampleMs += packet.durationMs;
    return sampleMs;
  }

  get endSampleMs(): number {
    return this.nextSampleMs;
  }

  uncertaintyAt(phaseMs: number): number {
    return Math.max(this.maxPhase - phaseMs, phaseMs - this.minPhase) + this.resolutionMs;
  }
}
