import type {
  LocalTranscriptionFence,
  TranscriptCaptureTiming,
  TranscriptionLease,
  TranscriptionSource,
} from "@know-meet/domain";

export const LOCAL_SPEECH_RATE = 16_000;
export const MAX_SPEECH_CHUNK_MS = 4_000;
const MAX_SAMPLES = (LOCAL_SPEECH_RATE / 1000) * MAX_SPEECH_CHUNK_MS;
const MAX_WAITING = 8;
const WORKER_DEADLINE_MS = 12_000;
const MAX_TEXT_LENGTH = 2_000;
// Whisper tiny.en's 30-second grid has 1,500 encoder positions.
const DECODER_RESOLUTION_MS = 30_000 / 1_500;

export type SpeechSampleWindow = Pick<
  TranscriptCaptureTiming,
  | "sourceKey"
  | "occurrenceId"
  | "epochId"
  | "sourceStartSample"
  | "sourceEndSample"
  | "sampleRate"
  | "uncertaintyMs"
>;

export interface SpeechChunk {
  readonly turnId: string;
  readonly kind: "preview" | "final";
  readonly startMs: number;
  readonly pcm: Float32Array;
  readonly samples?: SpeechSampleWindow;
}

export interface LocalSpeechEndpoint {
  transcribe(
    samples: Float32Array,
    signal: AbortSignal,
    kind: SpeechChunk["kind"],
    preview: (text: string) => void,
  ): Promise<unknown>;
  close(): void;
}

export interface SettledLocalSpeech {
  readonly turnId: string;
  readonly windowStartMs: number;
  readonly source: TranscriptionSource;
  readonly retention: TranscriptionLease["retention"];
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
  readonly timing?: TranscriptCaptureTiming;
}

type GapReason =
  | "capturing-overload"
  | "inference-unavailable"
  | "alignment-unavailable"
  | "consent-cut";
export interface LocalSpeechSink {
  preview(segment: SettledLocalSpeech): void;
  clearPreview(turnId: string): void;
  settle(segment: SettledLocalSpeech): void;
  gap(startMs: number, endMs: number, reason: GapReason): void;
  unavailable(): void;
}

interface Job extends SpeechChunk {
  readonly lease: TranscriptionLease;
  readonly endMs: number;
  discarded: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function aligned(value: unknown, durationMs: number) {
  if (!isRecord(value)) return null;
  const { startMs, endMs, text } = value;
  if (
    typeof startMs !== "number" ||
    !Number.isFinite(startMs) ||
    startMs < 0 ||
    typeof endMs !== "number" ||
    !Number.isFinite(endMs) ||
    endMs <= startMs ||
    endMs > durationMs ||
    typeof text !== "string" ||
    !text.trim() ||
    text.length > MAX_TEXT_LENGTH
  )
    return null;
  return { startMs, endMs, text: text.trim() };
}

/** One decoder, one replaceable queued preview per turn. Finals have precedence. */
export function createLocalSpeechIngress(
  fence: LocalTranscriptionFence,
  endpoint: LocalSpeechEndpoint,
  sink: LocalSpeechSink,
) {
  const queue: Job[] = [];
  const shown = new Set<string>();
  const controller = new AbortController();
  let active: Job | null = null;
  let closed = false;

  const clear = (id: string) => {
    if (shown.delete(id)) sink.clearPreview(id);
  };
  function dispose(reason: GapReason) {
    if (closed) return;
    closed = true;
    controller.abort();
    endpoint.close();
    for (const job of [...(active ? [active] : []), ...queue]) {
      job.pcm.fill(0);
      if (job.kind === "final") sink.gap(job.startMs, job.endMs, reason);
    }
    active = null;
    queue.length = 0;
    for (const id of shown) clear(id);
  }
  const fail = () => {
    if (closed) return;
    dispose("inference-unavailable");
    sink.unavailable();
  };

  async function run(job: Job) {
    active = job;
    const current = () => !closed && !job.discarded && fence.isCurrent(job.lease);
    const identity = {
      turnId: job.turnId,
      windowStartMs: job.startMs,
      source: job.lease.source,
      retention: job.lease.retention,
    };
    const preview = (text: string) => {
      if (!current() || job.kind !== "preview" || text.length > MAX_TEXT_LENGTH || !text.trim())
        return;
      shown.add(job.turnId);
      sink.preview({ ...identity, startMs: job.startMs, endMs: job.endMs, text: text.trim() });
    };
    const timeout = setTimeout(fail, WORKER_DEADLINE_MS);
    try {
      if (!current()) return;
      const result = await endpoint.transcribe(job.pcm, controller.signal, job.kind, preview);
      if (!current()) return;
      if (job.kind === "preview") {
        if (typeof result === "string") preview(result);
        return;
      }
      if (Array.isArray(result) && result.length === 0) {
        clear(job.turnId);
        return;
      }
      const segment =
        Array.isArray(result) && result.length === 1
          ? aligned(result[0], job.endMs - job.startMs)
          : null;
      if (segment === null) {
        clear(job.turnId);
        sink.gap(job.startMs, job.endMs, "alignment-unavailable");
        return;
      }
      shown.delete(job.turnId);
      const startMs = job.startMs + segment.startMs;
      const endMs = job.startMs + segment.endMs;
      sink.settle({
        ...identity,
        startMs,
        endMs,
        ...(job.samples
          ? {
              timing: {
                ...job.samples,
                startMs,
                endMs,
                chunkStartMs: job.startMs,
                decoderStartMs: segment.startMs,
                decoderEndMs: segment.endMs,
                decoderResolutionMs: DECODER_RESOLUTION_MS,
                uncertaintyMs: job.samples.uncertaintyMs + DECODER_RESOLUTION_MS,
              },
            }
          : {}),
        text: segment.text,
      });
    } catch {
      fail();
    } finally {
      job.pcm.fill(0);
      clearTimeout(timeout);
      if (!closed) {
        active = null;
        const next = queue.shift();
        if (next) void run(next);
      }
    }
  }

  return {
    offer(lease: TranscriptionLease, frame: SpeechChunk): boolean {
      if (
        closed ||
        !fence.isCurrent(lease) ||
        frame.pcm.length === 0 ||
        frame.pcm.length > MAX_SAMPLES ||
        !Number.isSafeInteger(frame.startMs) ||
        frame.startMs < 0
      )
        return false;
      const endMs = frame.startMs + (frame.pcm.length * 1000) / LOCAL_SPEECH_RATE;
      // A longer snapshot contains the previous preview's entire audio prefix.
      const earlier = queue.findIndex(
        (job) => job.turnId === frame.turnId && job.kind === "preview",
      );
      if (earlier >= 0) queue.splice(earlier, 1)[0]?.pcm.fill(0);
      if (queue.length >= MAX_WAITING) {
        if (frame.kind === "preview") return false;
        const expendable = queue.findIndex((job) => job.kind === "preview");
        if (expendable >= 0) queue.splice(expendable, 1)[0]?.pcm.fill(0);
        else {
          if (active?.turnId === frame.turnId) active.discarded = true;
          clear(frame.turnId);
          sink.gap(frame.startMs, endMs, "capturing-overload");
          return false;
        }
      }
      const job: Job = { ...frame, lease, endMs, pcm: frame.pcm.slice(), discarded: false };
      const firstPreview = queue.findIndex((item) => item.kind === "preview");
      if (active === null) void run(job);
      else if (frame.kind === "final" && firstPreview >= 0) queue.splice(firstPreview, 0, job);
      else queue.push(job);
      return true;
    },
    cut: () => dispose("consent-cut"),
  };
}
