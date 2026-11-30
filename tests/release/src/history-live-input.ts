import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";
import { blocked } from "./release-env.ts";

export type Phrase = "amber" | "return" | "ephemeral" | "superseded";
type Interval = [number, number, number];
export interface PhraseSource {
  words: string;
  samples: number;
  intervals: Interval[];
  sha256: string;
}
export function source(key: Phrase) {
  const root = process.env["HISTORY_LIVE_FIXTURES"];
  if (!root) throw blocked("missing frozen HISTORY_LIVE_FIXTURES");
  const ledger = JSON.parse(readFileSync(join(root, "ledger.json"), "utf8")) as {
    rate: number;
    phrases: Record<Phrase, PhraseSource>;
  };
  const wav = readFileSync(join(root, `${key}.wav`));
  const reference = ledger.phrases[key];
  expect(createHash("sha256").update(wav).digest("hex")).toBe(reference.sha256);
  return { rate: ledger.rate, reference, base64: wav.toString("base64") };
}

interface Receipt {
  contextTime: number;
  scheduledDelayMs: number;
  before: number;
  after: number;
  tracks: readonly string[];
}
interface WorkletReceipt {
  node: number;
  offset: number;
  count: number;
  rate: number;
  quantum: number;
  at: number;
  amplitude: number;
}
interface Observation {
  persistedMeetings: Record<string, number>;
  frames: WorkletReceipt[];
  edges: number[];
  ids: { id: string; at: number }[];
  microphones: {
    at: number;
    requested: string | string[] | null;
    selected?: string | null;
    track?: string;
    error?: string;
  }[];
  microphoneState: () => {
    context: AudioContextState | null;
    clock: number | null;
    startError: string | null;
    tracks: { id: string; readyState: MediaStreamTrackState; enabled: boolean; muted: boolean }[];
  };
  gpu: () => Promise<{ capable: boolean; adapter: unknown }>;
  emit: (b64: string) => Promise<Receipt>;
}
declare global {
  interface Window {
    __historyLive: Observation;
  }
}

export async function observeInput(context: BrowserContext) {
  await context.addInitScript((origin) => {
    // The disposable bootstrap tab has an opaque origin and no crypto.randomUUID.
    if (location.origin !== origin) return;
    const ids: Observation["ids"] = [];
    const persistedMeetings: Record<string, number> = {};
    const changes = new BroadcastChannel("know-meet-history-changes");
    changes.onmessage = ({ data }) => {
      if (data?.kind === "meeting-changed" && typeof data.meetingId === "string")
        persistedMeetings[data.meetingId] ??= performance.now();
    };
    const random = crypto.randomUUID.bind(crypto);
    crypto.randomUUID = () => {
      const id = random();
      ids.push({ id, at: performance.now() });
      return id;
    };
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let audio: AudioContext | undefined;
    let startError: string | null = null;
    const outputs: MediaStreamAudioDestinationNode[] = [];
    const microphones: Observation["microphones"] = [];
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const selector = typeof constraints?.audio === "object" ? constraints.audio.deviceId : null;
      const requested =
        selector && typeof selector === "object" && "exact" in selector
          ? (selector.exact ?? null)
          : null;
      const at = performance.now();
      const stream = await gum(constraints).catch((error: unknown) => {
        if (constraints?.audio)
          microphones.push({
            at,
            requested,
            error: error instanceof DOMException ? error.name : "capture-failed",
          });
        throw error;
      });
      if (!constraints?.audio) return stream;
      if (stream.getAudioTracks().length === 0) {
        microphones.push({ at, requested, error: "native-source-has-no-audio-track" });
      }
      if (!audio) {
        audio = new AudioContext();
        void audio.resume().catch((error: unknown) => {
          startError = String(error);
        });
      }
      for (const track of stream.getAudioTracks()) {
        const settings = track.getSettings();
        const target = audio.createMediaStreamDestination();
        const replacement = target.stream.getAudioTracks()[0];
        if (!replacement) {
          microphones.push({ at, requested, error: "destination-has-no-audio-track" });
          throw Error("BLOCKED: synthetic microphone destination has no audio track");
        }
        // Keep the real RTP source clock advancing through silence. The WAV
        // remains disconnected until the consent-gated scenario emits it.
        const silence = audio.createConstantSource();
        silence.offset.value = 0;
        silence.connect(target);
        silence.start();
        replacement.getSettings = () => ({ ...settings });
        microphones.push({
          at,
          requested,
          selected: settings.deviceId ?? null,
          track: replacement.id,
        });
        outputs.push(target);
        stream.removeTrack(track);
        track.stop();
        stream.addTrack(replacement);
      }
      return stream;
    };
    const frames: WorkletReceipt[] = [];
    const edges: number[] = [];
    const NativeNode = window.AudioWorkletNode;
    let nodeSequence = 0;
    window.AudioWorkletNode = class extends NativeNode {
      constructor(ctx: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(ctx, name, options);
        if (name !== "know-meet-local-speech-pcm") return;
        const node = ++nodeSequence;
        this.port.addEventListener("message", (event: MessageEvent) => {
          if (event.data.silence || event.data.pcm) edges.push(performance.now());
          const { offset, quantum, pcm } = event.data;
          if (!(pcm instanceof Float32Array)) return;
          let peak = 0;
          const angle = (2 * Math.PI * 1301) / ctx.sampleRate,
            size = 320;
          for (let k = 0; k + size <= pcm.length; k += size) {
            let x = 0,
              y = 0;
            for (let j = 0; j < size; j++) {
              const sample = pcm[k + j];
              if (sample === undefined) throw Error("Incomplete PCM observer window");
              x += sample * Math.cos(j * angle);
              y += sample * Math.sin(j * angle);
            }
            peak = Math.max(peak, (2 * Math.hypot(x, y)) / size);
          }
          frames.push({
            node,
            offset,
            count: pcm.length,
            rate: ctx.sampleRate,
            quantum,
            at: performance.now(),
            amplitude: peak,
          });
        });
      }
    };
    window.__historyLive = {
      persistedMeetings,
      frames,
      edges,
      ids,
      microphones,
      microphoneState: () => ({
        context: audio?.state ?? null,
        clock: audio?.currentTime ?? null,
        startError,
        tracks: outputs.flatMap(({ stream }) =>
          stream.getAudioTracks().map((track) => ({
            id: track.id,
            readyState: track.readyState,
            enabled: track.enabled,
            muted: track.muted,
          })),
        ),
      }),
      async gpu() {
        const nav = navigator as Navigator & {
          gpu?: {
            requestAdapter(): Promise<{
              features: ReadonlySet<string>;
              info?: {
                vendor?: string;
                architecture?: string;
                description?: string;
              };
            } | null>;
          };
        };
        const adapter = await nav.gpu?.requestAdapter();
        return {
          capable: adapter?.features.has("shader-f16") === true,
          adapter: adapter?.info
            ? {
                vendor: adapter.info.vendor,
                architecture: adapter.info.architecture,
                description: adapter.info.description,
              }
            : null,
        };
      },
      async emit(b64) {
        if (!audio) throw new Error("BLOCKED: real meeting never requested a microphone");
        const tracks = outputs.filter((o) => o.stream.active);
        if (!tracks.length) throw new Error("BLOCKED: microphone source has no live output");
        await audio.resume();
        const buffer = await audio.decodeAudioData(
          Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer,
        );
        const node = audio.createBufferSource();
        node.buffer = buffer;
        for (const target of tracks) node.connect(target);
        const before = performance.now();
        // Keep the speech inside one actual four-second ASR window. The frozen marker
        // begins 3.25 s into its waveform, with a different guard on either side.
        const boundary = edges.at(-1);
        if (boundary === undefined) throw new Error("BLOCKED: no observed source window");
        const phase = ((before - boundary) / 1000 + 3.25) % 4;
        const delay = (1 - phase + 4) % 4;
        const contextTime = audio.currentTime + delay;
        node.start(contextTime);
        const receipt = {
          before,
          contextTime,
          scheduledDelayMs: delay * 1000,
          after: performance.now(),
          tracks: tracks.flatMap((t) => t.stream.getAudioTracks().map((track) => track.id)),
        };
        await new Promise<void>((resolve) => {
          node.onended = () => resolve();
        });
        node.disconnect();
        return receipt;
      },
    };
  }, historyEvidenceOrigin());
}

export async function emitSpeech(page: Page, key: Phrase, info: TestInfo) {
  const { reference, rate, base64 } = source(key);
  await expect
    .poll(() => page.evaluate(() => window.__historyLive.edges.length))
    .toBeGreaterThan(0);
  const receipt = await page.evaluate((data) => window.__historyLive.emit(data), base64);
  await attachJson(info, `source-${key}.json`, {
    rate,
    reference,
    receipt,
  });
  return receipt;
}
