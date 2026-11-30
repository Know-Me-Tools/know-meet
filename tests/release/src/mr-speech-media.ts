import type { BrowserContext, Page } from "@playwright/test";
import { isMeetingEvidenceOrigin } from "./mr-phone-origin.ts";
import { blocked } from "./release-env.ts";

export interface Bin {
  track: string;
  local: boolean;
  offset: number;
  lo: number;
  hi: number;
  rms: number;
}
export interface Render {
  at: number;
  id: string;
  word: string;
  speaker: string;
  partial: boolean;
  visible: boolean;
  time: string | null;
  previous: string;
  top: number;
  pill: string;
  gap: boolean;
  search: { term: string; status: string; marks: string[] } | undefined;
  box: { x: number; y: number; width: number; height: number } | undefined;
}
interface SpeechTransport {
  at: number;
  worker?: number;
  request?: number;
  kind?: string;
  samples?: number;
  output?: unknown;
  gap?: { start: number; end: number };
}
interface ConsentSend {
  at: number;
  text: string;
}
type SpeechBrowser = typeof window & {
  __mrPlay?: (wave: string, at: number) => Promise<number>;
  __mrBins: (since: number) => Bin[];
  __mrNextTick: (offset: number) => number | null;
  __mrRender: (since: number) => Render[];
  __mrTransport: (since: number) => SpeechTransport[];
  __mrConsentSends: () => ConsentSend[];
  __mrBreakSearch: () => void;
  __mrSearchFault: () => boolean;
};

export async function instrument(context: BrowserContext) {
  await context.addInitScript(() => {
    const host = window as SpeechBrowser;
    const now = () => performance.timeOrigin + performance.now();
    const consentSends: ConsentSend[] = [];
    const decode = new TextDecoder();
    const sendData = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (
      this: RTCDataChannel,
      data: string | ArrayBuffer | ArrayBufferView | Blob,
    ) {
      const at = Date.now();
      Reflect.apply(sendData, this, [data]);
      if (consentSends.length >= 200) return;
      if (typeof data !== "string" && !(data instanceof ArrayBuffer) && !ArrayBuffer.isView(data))
        return;
      const text = typeof data === "string" ? data : decode.decode(data);
      if (
        text.includes("io.know-me.local-transcription.v1") &&
        text.includes('"purpose":"speech-to-text-on-requesters-device"')
      )
        consentSends.push({ at, text });
    } as typeof sendData;
    host.__mrConsentSends = () => consentSends;
    let mic: AudioContext | null = null;
    let outlet: MediaStreamAudioDestinationNode | null = null;
    const localIds = new Set<string>();
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await gum(constraints);
      if (!constraints?.audio) return stream;
      if (!mic) {
        mic = new AudioContext({ sampleRate: 16000 });
        outlet = mic.createMediaStreamDestination();
      }
      for (const original of stream.getAudioTracks()) {
        stream.removeTrack(original);
        original.stop();
      }
      const destination = outlet as MediaStreamAudioDestinationNode;
      const track = (destination.stream.getAudioTracks()[0] as MediaStreamTrack).clone();
      localIds.add(track.id);
      stream.addTrack(track);
      return stream;
    };
    host.__mrPlay = async (wave, at) => {
      if (!mic || !outlet) throw new Error("BLOCKED: microphone was never published");
      await mic.resume();
      const decoded = await mic.decodeAudioData(
        Uint8Array.from(atob(wave), (x) => x.charCodeAt(0)).buffer,
      );
      const source = mic.createBufferSource();
      source.buffer = decoded;
      source.connect(outlet);
      source.onended = () => source.disconnect();
      const delay = (at - now()) / 1000;
      if (delay < 0) throw new Error("BLOCKED: scheduler missed frozen onset tick");
      source.start(mic.currentTime + delay);
      return decoded.duration;
    };

    const bins: Bin[] = [];
    const transport: SpeechTransport[] = [];
    const record = (item: SpeechTransport) => {
      transport.push(item);
      if (transport.length > 1000) transport.shift();
    };
    host.__mrTransport = (since) => transport.filter((event) => event.at >= since);
    let captureClock: BaseAudioContext | null = null;
    host.__mrNextTick = (offset) => {
      if (captureClock?.state !== "running") return null;
      const ms = captureClock.currentTime * 1000;
      return now() + (Math.ceil((ms + 350) / 1000) * 1000 - ms) + offset;
    };
    const NativeWorklet = window.AudioWorkletNode;
    const inputs = new WeakMap<AudioNode, MediaStreamTrack>();
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
      const [destination] = args;
      if (this instanceof MediaStreamAudioSourceNode && destination instanceof NativeWorklet) {
        const track = this.mediaStream.getAudioTracks()[0];
        if (track) inputs.set(destination, track);
      }
      return Reflect.apply(connect, this, args);
    } as typeof connect;
    window.AudioWorkletNode = class extends NativeWorklet {
      constructor(ctx: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(ctx, name, options);
        if (name !== "know-meet-local-speech-pcm") return;
        captureClock = ctx;
        this.port.addEventListener("message", (event) => {
          const { pcm, offset, gap } = event.data ?? {};
          if (gap && Number.isSafeInteger(gap.start) && Number.isSafeInteger(gap.end))
            record({ at: now(), gap: { start: gap.start, end: gap.end } });
          const track = inputs.get(this);
          if (!track || !(pcm instanceof Float32Array) || !Number.isSafeInteger(offset)) return;
          // currentTime advances in render quanta. Bound the clock mapping by a
          // full quantum either side, and enclose each complete 10 ms RMS bin.
          const before = now();
          const frameTime = ctx.currentTime;
          const after = now();
          const quantum = 128000 / ctx.sampleRate;
          for (let i = 0; i + 160 <= pcm.length; i += 160) {
            let power = 0;
            for (let j = 0; j < 160; j++) power += (pcm[i + j] as number) ** 2;
            const delta = (offset + i) / 16 - frameTime * 1000;
            bins.push({
              track: track.id,
              local: localIds.has(track.id),
              offset: offset + i,
              lo: before + delta - quantum,
              hi: after + delta + quantum + 10,
              rms: Math.sqrt(power / 160),
            });
          }
          if (bins.length > 30000) bins.splice(0, 3000);
        });
        this.port.start();
      }
    };
    host.__mrBins = (since) => bins.filter((v) => v.hi >= since);
    const seen: Render[] = [];
    let lastSignature = "";
    function observe() {
      const timeline = document.querySelector<HTMLElement>('[aria-label="Transcript turns"]');
      if (!timeline || document.hidden) return;
      const rows = Array.from(timeline.querySelectorAll<HTMLElement>("li[data-line-id]"));
      let speaker = "";
      const observedAt = now();
      const searchBox = document.querySelector<HTMLInputElement>(
        '[aria-label="Search this meeting"]',
      );
      const navigation = document.querySelector(".km-find-navigation");
      const search =
        searchBox?.value.trim() && navigation
          ? {
              term: searchBox.value.trim(),
              status: navigation.querySelector('[role="status"]')?.textContent?.trim() ?? "",
              marks: [...timeline.querySelectorAll("mark")].map((m) => m.textContent ?? ""),
            }
          : undefined;
      const items = rows.map((row, i) => {
        const head = row.querySelector("strong")?.textContent;
        if (head) speaker = head;
        const p = row.querySelector("p");
        const b = p?.getBoundingClientRect(),
          a = timeline.getBoundingClientRect();
        const visible = Boolean(
          p &&
            b?.height &&
            b.width &&
            b.left >= 0 &&
            b.right <= innerWidth &&
            b.top >= a.top &&
            b.bottom <= a.bottom &&
            b.bottom <= innerHeight &&
            p.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
        );
        return {
          at: observedAt,
          id: row.dataset["lineId"] as string,
          word: p?.textContent ?? "",
          speaker,
          partial: p?.dataset["provisional"] === "true",
          visible,
          gap: p?.dataset["gap"] === "true",
          search,
          box: visible && b ? { x: b.x, y: b.y, width: b.width, height: b.height } : undefined,
          top: row.offsetTop,
          time: row.querySelector("time")?.getAttribute("datetime") ?? null,
          pill: document.querySelector(".km-jump-live")?.textContent?.trim() ?? "",
          previous: i > 0 ? ((rows[i - 1] as HTMLElement).dataset["lineId"] as string) : "",
        };
      });
      const signature =
        items
          .map((v) => [v.id, v.word, v.partial, v.visible, v.speaker, v.box?.y].join("|"))
          .join(";") + JSON.stringify(search);
      if (signature === lastSignature) return;
      lastSignature = signature;
      seen.push(...items);
      if (seen.length > 32000) seen.splice(0, 2000);
    }
    new MutationObserver(observe).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-provisional"],
    });
    document.addEventListener("scroll", observe, true);
    host.__mrRender = (since) => seen.filter((v) => v.at >= since);
    let armed = false,
      injected = false;
    let liveSearch: Worker | null = null;
    const NativeWorker = window.Worker;
    const speechWorkers = new WeakMap<Worker, number>();
    let workerCount = 0;
    const nativeWorkerSend = NativeWorker.prototype.postMessage;
    NativeWorker.prototype.postMessage = function (
      this: Worker,
      message: unknown,
      ...args: unknown[]
    ) {
      const worker = speechWorkers.get(this);
      if (
        worker &&
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === "transcribe" &&
        "id" in message &&
        typeof message.id === "number" &&
        "kind" in message &&
        typeof message.kind === "string" &&
        "samples" in message &&
        message.samples instanceof Float32Array
      ) {
        record({
          at: now(),
          worker,
          request: message.id,
          kind: message.kind,
          samples: message.samples.length,
        });
      }
      Reflect.apply(nativeWorkerSend, this, [message, ...args]);
    };
    window.Worker = class extends NativeWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (options?.name === "know-meet-local-transcript-search") liveSearch = this;
        const path = new URL(url, location.href).pathname;
        if (path.endsWith("/transcription-speech-worker.js")) {
          const worker = ++workerCount;
          speechWorkers.set(this, worker);
          this.addEventListener("message", ({ data }) => {
            if (typeof data?.id !== "number") return;
            if ("result" in data || "ok" in data || "preview" in data)
              record({
                at: now(),
                worker,
                request: data.id,
                output: { ok: data.ok, result: data.result, preview: data.preview },
              });
          });
        }
      }
    };
    const send = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (this: BroadcastChannel, m) {
      if (
        armed &&
        this.name.startsWith("pglite-tab:") &&
        m?.type === "rpc-call" &&
        m.args?.[0] instanceof Uint8Array &&
        new TextDecoder().decode(m.args[0]).includes("kmt-live-lexical-search")
      ) {
        // Fail the real outbound IndexedDB worker RPC, after observing its SQL.
        armed = false;
        if (liveSearch) {
          send.call(this, m);
          liveSearch.terminate();
          injected = true;
          return;
        }
      }
      return send.call(this, m);
    };
    host.__mrBreakSearch = () => {
      armed = true;
    };
    host.__mrSearchFault = () => injected;
  });
}

export const nextTick = (page: Page, offset: number) =>
  page.evaluate((offset) => (window as SpeechBrowser).__mrNextTick(offset), offset);
export const clock = (page: Page) =>
  page.evaluate(() => performance.timeOrigin + performance.now());
export async function play(page: Page, data: string, at: number) {
  return page.evaluate(
    async ({ data, at }) => {
      const fn = (window as SpeechBrowser).__mrPlay;
      if (!fn) throw new Error("BLOCKED: audio fixture missing");
      return fn(data, at);
    },
    { data, at },
  );
}
export const bins = (page: Page, since: number) =>
  page.evaluate((t) => (window as SpeechBrowser).__mrBins(t), since);
export const renders = (page: Page, since: number) =>
  page.evaluate((t) => (window as SpeechBrowser).__mrRender(t), since);
export const speechTransport = (page: Page, since: number) =>
  page.evaluate((t) => (window as SpeechBrowser).__mrTransport(t), since);
export const consentSends = (page: Page) =>
  page.evaluate(() => (window as SpeechBrowser).__mrConsentSends());
export const interruptSearch = (page: Page) =>
  page.evaluate(() => (window as SpeechBrowser).__mrBreakSearch());
export const searchInterrupted = (page: Page) =>
  page.evaluate(() => (window as SpeechBrowser).__mrSearchFault());

export function align(
  samples: Bin[],
  reference: number[],
  onset: number,
  local: boolean,
  scheduled: number,
) {
  const whole = alignEnvelope(samples, reference, onset, local, scheduled);
  if (whole) return { ...whole, method: "whole-utterance" as const };
  // Remote media jitter may distort the tail even when two onset windows
  // independently identify the same admitted track and acoustic start.
  if (reference.length < 80 || onset >= 60) return null;
  const short = alignEnvelope(samples, reference.slice(0, 60), onset, local, scheduled);
  const long = alignEnvelope(samples, reference.slice(0, 80), onset, local, scheduled);
  if (
    !short ||
    !long ||
    short.track !== long.track ||
    Math.max(short.lo, long.lo) > Math.min(short.hi, long.hi)
  )
    return null;
  return {
    track: short.track,
    lo: Math.min(short.lo, long.lo),
    hi: Math.max(short.hi, long.hi),
    score: Math.min(short.score, long.score),
    method: "concordant-onset-windows" as const,
    windows: [short, long],
  };
}

export function alignReaderSeedInteriorWindows(
  samples: Bin[],
  reference: number[],
  local: boolean,
  scheduled: number,
  starts: readonly [number, number] = [30, 90],
) {
  const [firstStart, secondStart] = starts;
  if (local || secondStart < firstStart + 60 || reference.length < secondStart + 60) return null;
  // Match two disjoint 600 ms windows with the existing correlation and
  // ambiguity criteria. Their projected start intervals prove identity only.
  function matchWindow(start: number) {
    const referenceOffsetMs = start * 10;
    const match = alignEnvelope(
      samples,
      reference.slice(start, start + 60),
      0,
      false,
      scheduled + referenceOffsetMs,
    );
    return (
      match && {
        referenceOffsetMs,
        match,
        fixtureStart: { lo: match.lo - referenceOffsetMs, hi: match.hi - referenceOffsetMs },
      }
    );
  }
  const first = matchWindow(firstStart);
  const second = matchWindow(secondStart);
  if (
    !first ||
    !second ||
    first.match.track !== second.match.track ||
    Math.max(first.fixtureStart.lo, second.fixtureStart.lo) >
      Math.min(first.fixtureStart.hi, second.fixtureStart.hi)
  )
    return null;
  return {
    track: first.match.track,
    method: "concordant-interior-source-windows" as const,
    windows: [first, second],
  };
}

export function alignReaderControlCue10(
  samples: Bin[],
  reference: number[],
  local: boolean,
  scheduled: number,
) {
  // Cue 10's 1.37 s fixture cannot supply the longer search-seed windows.
  return alignReaderSeedInteriorWindows(samples, reference, local, scheduled, [1, 61]);
}

export { alignReaderSeedInteriorWindows as alignReaderSeedCue18 };

export function alignEnvelope(
  samples: Bin[],
  reference: number[],
  onset: number,
  local: boolean,
  scheduled: number,
  viableStarts?: Set<number>,
) {
  const tracks = [...new Set(samples.filter((x) => x.local === local).map((x) => x.track))];
  const hits: (Pick<Bin, "track" | "lo" | "hi" | "offset"> & { score: number })[] = [];
  for (const track of tracks) {
    const rows = samples.filter((x) => x.track === track);
    for (let i = 0; i + reference.length <= rows.length; i++) {
      const first = rows[i] as Bin;
      if (first.hi < scheduled - 120 || first.lo > scheduled + 2000) continue;
      if (
        (rows[i + reference.length - 1] as Bin).offset - first.offset !==
        (reference.length - 1) * 160
      )
        continue;
      let xy = 0,
        xx = 0,
        yy = 0;
      const avg = reference.reduce((a, b) => a + b, 0) / reference.length;
      const mean =
        rows.slice(i, i + reference.length).reduce((a, b) => a + b.rms, 0) / reference.length;
      for (let j = 0; j < reference.length; j++) {
        const x = (reference[j] as number) - avg,
          y = (rows[i + j] as Bin).rms - mean;
        xy += x * y;
        xx += x * x;
        yy += y * y;
      }
      const score = xy / Math.sqrt(xx * yy);
      if (score >= 0.68) {
        const match = rows[i + onset] as Bin;
        hits.push({ track, lo: match.lo, hi: match.hi, score, offset: first.offset });
      }
    }
  }
  hits.sort((a, b) => b.score - a.score);
  const best = hits[0];
  if (!best) return null;
  const viable = hits.filter((x) => x.score >= best.score - 0.05);
  if (viable.some((x) => x.track !== best.track || Math.abs(x.lo - best.lo) > 100)) return null;
  for (const hit of viable) viableStarts?.add(hit.offset);
  return {
    track: best.track,
    lo: Math.min(...viable.map((x) => x.lo)) - 10,
    hi: Math.max(...viable.map((x) => x.hi)) + 10,
    score: best.score,
  };
}
export function requireSpeechOrigin(url: string | undefined) {
  if (!isMeetingEvidenceOrigin(url))
    throw blocked("speech fixture requires the run-owned packaged origin");
}
