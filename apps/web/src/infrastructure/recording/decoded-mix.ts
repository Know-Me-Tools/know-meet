import { ENVELOPE_BIN_MS, type MixObservations, type MixWitness } from "./mix-timing-witness";
import { OpusPacketRun } from "./opus-packet-timeline";
import { type OpusBlock, readWebmCoverage } from "./webm-track-coverage";

/** Chromium WebCodecs audio is not in all supported DOM type libraries. */
interface Pcm {
  readonly timestamp: number;
  readonly sampleRate: number;
  readonly numberOfFrames: number;
  readonly numberOfChannels: number;
  copyTo(destination: Float32Array, options: { planeIndex: number; format: "f32-planar" }): void;
  close(): void;
}
interface AudioDecoderPort {
  configure(config: { codec: "opus"; sampleRate: number; numberOfChannels: number }): void;
  decode(chunk: object): void;
  flush(): Promise<void>;
  close(): void;
  readonly state: string;
}

interface Codecs {
  readonly AudioDecoder?: new (init: {
    output: (pcm: Pcm) => void;
    error: () => void;
  }) => AudioDecoderPort;
  readonly EncodedAudioChunk?: new (init: {
    type: "key";
    timestamp: number;
    data: ArrayBuffer;
  }) => object;
}

interface Bucket {
  energy: number;
  slopeEnergy: number;
  count: number;
}
interface Match {
  mediaMs: number;
  score: number;
  uncertaintyMs: number;
}

/** PTS is kept on each decoded PCM frame. Retain envelope bins only around
 * the observed candidates. No full-clip decode buffer or second recording. */
function appendBins(pcm: Pcm, bins: Map<number, Bucket>): void {
  const channel = new Float32Array(pcm.numberOfFrames);
  const mixed = new Float32Array(pcm.numberOfFrames);
  try {
    for (let i = 0; i < pcm.numberOfChannels; i++) {
      pcm.copyTo(channel, { planeIndex: i, format: "f32-planar" });
      for (let j = 0; j < mixed.length; j++) {
        mixed[j] = (mixed[j] ?? 0) + (channel[j] ?? 0) / pcm.numberOfChannels;
      }
    }
    const pts = pcm.timestamp / 1000;
    for (let j = 0; j < mixed.length; j++) {
      const key = Math.floor((pts + (j * 1000) / pcm.sampleRate) / ENVELOPE_BIN_MS);
      let bucket = bins.get(key);
      if (!bucket) {
        bucket = { energy: 0, slopeEnergy: 0, count: 0 };
        bins.set(key, bucket);
      }
      const value = mixed[j] ?? 0;
      bucket.energy += value ** 2;
      if (j > 0) bucket.slopeEnergy += ((value - (mixed[j - 1] ?? value)) * pcm.sampleRate) ** 2;
      bucket.count++;
    }
  } finally {
    channel.fill(0);
    mixed.fill(0);
    pcm.close();
  }
}

function correlation(left: readonly number[], right: readonly number[]): number {
  const a = left.reduce((total, x) => total + x, 0) / left.length;
  const b = right.reduce((total, x) => total + x, 0) / right.length;
  let numerator = 0;
  let xx = 0;
  let yy = 0;
  for (let i = 0; i < left.length; i++) {
    const x = (left[i] ?? 0) - a;
    const y = (right[i] ?? 0) - b;
    numerator += x * y;
    xx += x * x;
    yy += y * y;
  }
  return xx > 0 && yy > 0 ? numerator / Math.sqrt(xx * yy) : -1;
}

// Requiring a distinctive local maximum keeps repeated signals or silence unknown.
function match(
  witness: MixWitness,
  estimate: number,
  bins: Map<number, Bucket>,
  radius: number,
): Match | null {
  const scores: { mediaMs: number; score: number }[] = [];
  const first = Math.floor((estimate - radius) / ENVELOPE_BIN_MS);
  const last = Math.ceil((estimate + radius) / ENVELOPE_BIN_MS);
  for (let key = first; key <= last; key++) {
    const values: number[] = [];
    let spectralAgreement = 0;
    let weight = 0;
    for (let k = 0; k < witness.envelope.length; k++) {
      const bin = bins.get(key + k);
      if (!bin) break;
      values.push(Math.sqrt(bin.energy / bin.count));
      if (witness.bandwidth) {
        const admitted = witness.bandwidth[k] ?? 0;
        const decoded = bin.energy > 0 ? Math.sqrt(bin.slopeEnergy / bin.energy) : 0;
        const power = (witness.envelope[k] ?? 0) ** 2;
        const maximum = Math.max(admitted, decoded);
        spectralAgreement += power * (maximum > 0 ? Math.min(admitted, decoded) / maximum : 0);
        weight += power;
      }
    }
    if (values.length === witness.envelope.length) {
      const amplitude = correlation(witness.envelope, values);
      const score = witness.bandwidth
        ? amplitude * (weight > 0 ? spectralAgreement / weight : 0)
        : amplitude;
      scores.push({ mediaMs: key * ENVELOPE_BIN_MS, score });
    }
  }
  scores.sort((a, b) => b.score - a.score);
  const best = scores[0];
  if (!best || best.score < 0.88) return null;
  const peers = scores.filter((item) => item.score >= best.score - 0.06);
  const width = Math.max(...peers.map((item) => Math.abs(item.mediaMs - best.mediaMs)));
  if (width > ENVELOPE_BIN_MS * 3) return null;
  return { ...best, uncertaintyMs: width + ENVELOPE_BIN_MS + witness.uncertaintyMs };
}

export interface DecodedMatch {
  readonly firstPtsMs: number;
  readonly offsetMs: number;
  readonly uncertaintyMs: number;
  readonly residualMs: number;
  readonly meetingWitnessMs: readonly [number, number];
  readonly mediaWitnessMs: readonly [number, number];
}

interface PacketTime {
  readonly sampleMs: number;
  readonly endMs: number;
  readonly ptsMs: number;
}

export interface MixAlignmentReceipt {
  stage: "capture" | "decode" | "correlation" | "coverage" | "aligned";
  runs: number;
  witnessedWindows: number;
  centeredWindows: number;
  matchedWindows: number;
  inconsistentSets: number;
}

function alignRun(
  run: OpusPacketRun,
  bins: Map<number, Bucket>,
  observed: MixObservations,
  firstPtsMs: number,
  radius: number,
  packetTimes: readonly PacketTime[],
  finalRun: boolean,
  witnesses: readonly MixWitness[],
  receipt: MixAlignmentReceipt,
): DecodedMatch | null {
  const anchors: { mediaMs: number; meetingMs: number; uncertaintyMs: number }[] = [];
  for (const witness of witnesses) {
    const estimate = witness.meetingStartMs - observed.encoderStartMs + firstPtsMs;
    // A second run inside this witness's search could hide a competing hit.
    if (run.firstPtsMs !== firstPtsMs && estimate - radius < run.firstPtsMs) continue;
    if (
      !finalRun &&
      estimate + radius + witness.envelope.length * ENVELOPE_BIN_MS > run.endSampleMs
    )
      continue;
    const hit = match(witness, estimate, bins, radius);
    if (!hit) continue;
    const packet = packetTimes.find((p) => p.sampleMs <= hit.mediaMs && hit.mediaMs < p.endMs);
    if (!packet) continue;
    const phase = packet.ptsMs - packet.sampleMs;
    anchors.push({
      mediaMs: hit.mediaMs + phase,
      meetingMs: witness.meetingStartMs,
      uncertaintyMs: hit.uncertaintyMs + run.uncertaintyAt(phase),
    });
  }
  receipt.matchedWindows += anchors.length;
  const first = anchors[0];
  const last = anchors.at(-1);
  if (!first || !last || first === last) return null;
  const offset = first.mediaMs - first.meetingMs;
  let maxResidual = 0;
  let maxUncertainty = first.uncertaintyMs;
  for (const anchor of anchors) {
    const residual = Math.abs(anchor.mediaMs - anchor.meetingMs - offset);
    if (residual > first.uncertaintyMs + anchor.uncertaintyMs) {
      receipt.inconsistentSets++;
      return null;
    }
    maxResidual = Math.max(maxResidual, residual);
    maxUncertainty = Math.max(maxUncertainty, anchor.uncertaintyMs);
  }
  return {
    firstPtsMs,
    offsetMs: offset,
    uncertaintyMs: maxUncertainty + maxResidual,
    residualMs: last.mediaMs - last.meetingMs - offset,
    meetingWitnessMs: [first.meetingMs, last.meetingMs],
    mediaWitnessMs: [first.mediaMs, last.mediaMs],
  };
}

export async function alignFinalizedMix(
  file: Blob,
  observed: MixObservations,
  receipt: MixAlignmentReceipt,
): Promise<DecodedMatch | null> {
  const { AudioDecoder, EncodedAudioChunk } = globalThis as unknown as Codecs;
  const windows = [...observed.witnesses, ...observed.landmarks];
  if (!observed.continuous || Math.max(observed.witnesses.length, observed.landmarks.length) < 2) {
    return null;
  }
  receipt.stage = "decode";
  if (!AudioDecoder || !EncodedAudioChunk) {
    return null;
  }
  const bins = new Map<number, Bucket>();
  const packetTimes: PacketTime[] = [];
  let firstPtsMs: number | undefined;
  let priorPts = -Infinity;
  let run: OpusPacketRun | undefined;
  let best: DecodedMatch | null = null;
  let failed = false;
  let activeDecoder: AudioDecoderPort | null = null;
  // The start call bounds the search only. Every published anchor must match audio.
  const radius = 1000 + (observed.admittedMs - observed.encoderStartMs);
  const openWindow = () => {
    if (activeDecoder) return activeDecoder;
    const decoder = new AudioDecoder({
      output: (pcm) => {
        try {
          appendBins(pcm, bins);
        } catch {
          failed = true;
        }
      },
      error: () => {
        failed = true;
      },
    });
    activeDecoder = decoder;
    decoder.configure({ codec: "opus", sampleRate: 48_000, numberOfChannels: 2 });
    return decoder;
  };
  const closeWindow = () => {
    if (activeDecoder && activeDecoder.state !== "closed") activeDecoder.close();
    activeDecoder = null;
  };
  const flushWindow = async () => {
    if (!activeDecoder) return;
    // Each disjoint group starts a fresh codec prediction and timestamp state.
    // The 300-ms decode margin includes samples preceding the search itself.
    await activeDecoder.flush();
    closeWindow();
  };
  const finishRun = async (finalRun: boolean) => {
    await flushWindow();
    if (run) receipt.runs++;
    if (run && firstPtsMs !== undefined && bins.size) {
      const current = run;
      const first = firstPtsMs;
      const matchSet = (witnesses: readonly MixWitness[]) =>
        alignRun(current, bins, observed, first, radius, packetTimes, finalRun, witnesses, receipt);
      const latest = matchSet(observed.witnesses);
      const centered = matchSet(observed.landmarks);
      let candidate = latest ?? centered;
      if (latest && centered) {
        const disagreement = Math.abs(latest.offsetMs - centered.offsetMs);
        if (disagreement > latest.uncertaintyMs + centered.uncertaintyMs) {
          receipt.inconsistentSets++;
          candidate = null;
        } else if (
          centered.meetingWitnessMs[1] - centered.meetingWitnessMs[0] >
          latest.meetingWitnessMs[1] - latest.meetingWitnessMs[0]
        ) {
          candidate = centered;
        }
      }
      if (
        candidate &&
        (!best ||
          candidate.meetingWitnessMs[1] - candidate.meetingWitnessMs[0] >
            best.meetingWitnessMs[1] - best.meetingWitnessMs[0])
      ) {
        best = candidate;
      }
    }
    bins.clear();
    packetTimes.length = 0;
  };
  let queued = 0;
  try {
    const packets = await readWebmCoverage(file, async (block: OpusBlock) => {
      if (block.ptsMs <= priorPts) throw new RangeError("Nonmonotonic recording timeline");
      priorPts = block.ptsMs;
      firstPtsMs ??= block.ptsMs;
      run ??= new OpusPacketRun(block.ptsMs);
      let sampleMs = run.append(block);
      if (sampleMs === null) {
        await finishRun(false);
        run = new OpusPacketRun(block.ptsMs);
        sampleMs = run.append(block);
        if (sampleMs === null) throw new RangeError("Invalid recording packet");
      }
      const estimateOrigin = firstPtsMs - observed.encoderStartMs;
      const wanted = windows.some(
        (w) => Math.abs(block.ptsMs - w.meetingStartMs - estimateOrigin) <= radius + 300,
      );
      if (!wanted) {
        await flushWindow();
        return;
      }
      packetTimes.push({ sampleMs, endMs: sampleMs + block.durationMs, ptsMs: block.ptsMs });
      const decoder = openWindow();
      // Decode adjacent samples on their actual sample grid. Their mux PTS
      // remain the independent bounds on this run's phase and uncertainty.
      decoder.decode(
        new EncodedAudioChunk({
          type: "key",
          timestamp: Math.round(sampleMs * 1000),
          data: await block.payload.arrayBuffer(),
        }),
      );
      if (++queued % 32 === 0) await decoder.flush();
    });
    await finishRun(true);
    if (!packets || failed) return null;
    receipt.stage = best ? "aligned" : "correlation";
    return best;
  } catch {
    return null;
  } finally {
    bins.clear();
    closeWindow();
  }
}
