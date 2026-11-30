import type { BrowserContext, Page } from "@playwright/test";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";

interface MixConnection {
  at: number;
  sourceTracks: string[];
  destinationTracks: string[];
  gain: number;
}
interface RecordingObserver {
  connections: MixConnection[];
  encoders: { at: number; tracks: string[] }[];
  diagnostics: { at: number; detail: { clipId: string; kind: string } }[];
}
declare global {
  interface Window {
    __historyRecording: RecordingObserver;
  }
}

// Observe the browser's audio graph independently of the fixture producing its input.
export async function observeRecording({ context }: { context: BrowserContext }) {
  await context.addInitScript((origin) => {
    if (location.origin !== origin) return;
    const observations: RecordingObserver = { connections: [], encoders: [], diagnostics: [] };
    window.__historyRecording = observations;
    window.addEventListener("km-recording-diagnostic", (event) => {
      if (event instanceof CustomEvent)
        observations.diagnostics.push({ at: performance.now(), detail: event.detail });
    });
    const sources = new WeakMap<AudioNode, MediaStream>();
    const inputs = new WeakMap<AudioNode, MediaStream>();
    const outputs = new WeakMap<AudioNode, MediaStream>();
    const createSource = AudioContext.prototype.createMediaStreamSource;
    AudioContext.prototype.createMediaStreamSource = function (this: AudioContext, stream) {
      const node = createSource.call(this, stream);
      inputs.set(node, stream);
      return node;
    };
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (
      this: AudioNode,
      target: AudioNode | AudioParam,
      output?: number,
      input?: number,
    ) {
      const result = Reflect.apply(
        connect,
        this,
        target instanceof AudioNode ? [target, output ?? 0, input ?? 0] : [target, output ?? 0],
      );
      if (!(target instanceof AudioNode)) return result;
      const inputStream = inputs.get(this);
      if (inputStream && target instanceof GainNode) sources.set(target, inputStream);
      if (target instanceof MediaStreamAudioDestinationNode) outputs.set(this, target.stream);
      const stream = sources.get(this);
      const bus = outputs.get(target);
      if (stream && bus && this instanceof GainNode) {
        observations.connections.push({
          at: performance.now(),
          gain: this.gain.value,
          sourceTracks: stream.getAudioTracks().map((track) => track.id),
          destinationTracks: bus.getAudioTracks().map((track) => track.id),
        });
      }
      return result;
    } as typeof connect;
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (this: MediaRecorder, timeslice?: number) {
      start.call(this, timeslice);
      observations.encoders.push({
        at: performance.now(),
        tracks: this.stream.getAudioTracks().map((t) => t.id),
      });
    };
  }, historyEvidenceOrigin());
}

export const recordingObservations = (page: Page, since: number) =>
  page.evaluate(
    (start) => ({
      connections: window.__historyRecording.connections.filter((c) => c.at >= start),
      encoders: window.__historyRecording.encoders.filter((e) => e.at >= start),
      diagnostics: window.__historyRecording.diagnostics.filter((d) => d.at >= start),
      microphones: window.__historyLive.microphones.filter((m) => m.at >= start),
    }),
    since,
  );
