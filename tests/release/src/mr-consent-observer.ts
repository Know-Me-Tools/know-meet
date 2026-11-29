import type { BrowserContext, Page } from "@playwright/test";
import { blocked } from "./release-env.ts";

export interface ConsentWireSample {
  at: number;
  kind: "request" | "response" | "status";
  requestId: string;
  roomEpoch: string;
  revision: number;
  value: string;
}

export interface Observer {
  control: (action: "arm" | "old-ack" | "release" | "late-preview") => boolean;
  seen: () => {
    acked: number;
    held: number;
    preview: string[];
    final: string[];
    replayed: number;
    packets: string[];
    unknownBodies: number;
    consent: ConsentWireSample[];
    states: { at: number; state: string | null; grants: string[] }[];
  };
}
export async function installObserver(context: BrowserContext) {
  await context.addInitScript(() => {
    const scope = window as Window & {
      __mrProbe?: Observer;
      __mrPlay?: (data: string) => Promise<number>;
    };
    const destinations: MediaStreamAudioDestinationNode[] = [];
    const create = AudioContext.prototype.createMediaStreamDestination;
    AudioContext.prototype.createMediaStreamDestination = function () {
      const dest = create.call(this);
      destinations.push(dest);
      return dest;
    };
    scope.__mrPlay = async (data) => {
      const destination = destinations[0];
      if (!destination) throw new Error("BLOCKED: microphone destination missing");
      const ctx = destination.context as AudioContext;
      await ctx.resume();
      const source = ctx.createBufferSource();
      source.buffer = await ctx.decodeAudioData(
        Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer,
      );
      source.connect(destination);
      source.onended = () => source.disconnect();
      source.start();
      return performance.timeOrigin + performance.now();
    };
    const previews: string[] = [],
      finals: string[] = [],
      packets: string[] = [];
    const consent: ConsentWireSample[] = [];
    const states: ReturnType<Observer["seen"]>["states"] = [];
    const now = () => performance.timeOrigin + performance.now();
    let previousState = "";
    const observeState = () => {
      const state =
        document
          .querySelector('[role="status"].km-transcript-state[data-state]')
          ?.getAttribute("data-state") ?? null;
      const grants = [...document.querySelectorAll(".km-consent-progress li")].map(
        (item) => item.textContent?.trim() ?? "",
      );
      const current = JSON.stringify({ state, grants });
      if (current === previousState) return;
      previousState = current;
      states.push({ at: now(), state, grants });
    };
    new MutationObserver(observeState).observe(document, {
      attributes: true,
      attributeFilter: ["data-state"],
      characterData: true,
      childList: true,
      subtree: true,
    });
    let replay: (() => void) | undefined;
    let replayed = 0,
      unknownBodies = 0;
    const NativeWorker = window.Worker;
    window.Worker = class extends NativeWorker {
      constructor(script: string | URL, options?: WorkerOptions) {
        super(script, options);
        if (!new URL(script, location.href).pathname.endsWith("/transcription-speech-worker.js"))
          return;
        this.addEventListener("message", (event) => {
          const val = event.data;
          if (typeof val?.preview === "string") {
            previews.push(val.preview);
            // Keep an actual result from this worker and lease so a delayed callback can be replayed at revocation.
            const original = structuredClone(val);
            replay = () => {
              this.dispatchEvent(new MessageEvent("message", { data: original }));
              replayed++;
            };
          }
          if (Array.isArray(val?.result))
            for (const segment of val.result)
              if (typeof segment.text === "string") finals.push(segment.text);
        });
      }
    };
    type Payload = string | ArrayBuffer | ArrayBufferView<ArrayBuffer> | Blob;
    const native = RTCDataChannel.prototype.send as (body: Payload) => void;
    const send = (ch: RTCDataChannel, body: Payload) => native.call(ch, body);
    const acks: { id: string; transmit: () => void }[] = [];
    const held = new Map<string, () => void>();
    let armed = false;
    RTCDataChannel.prototype.send = function (this: RTCDataChannel, body: Payload) {
      if (body instanceof Blob) {
        unknownBodies++;
        return send(this, body);
      }
      const data =
        typeof body === "string"
          ? body
          : new Uint8Array(
              body instanceof ArrayBuffer
                ? body.slice(0)
                : new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice().buffer,
            );
      const decoded = typeof data === "string" ? data : new TextDecoder().decode(data);
      packets.push(decoded);
      const encoded = decoded
        .match(/\{[^{}]{1,640}\}/g)
        ?.find((m) => m.includes('"purpose":"speech-to-text-on-requesters-device"'));
      let signal: ConsentWireSample | undefined;
      if (encoded) {
        try {
          const payload = JSON.parse(encoded) as Record<string, unknown>;
          const { kind, requestId, roomEpoch, revision } = payload;
          const value = payload["retention"] ?? payload["response"] ?? payload["status"];
          if (
            (kind === "request" || kind === "response" || kind === "status") &&
            typeof requestId === "string" &&
            typeof roomEpoch === "string" &&
            typeof revision === "number" &&
            Number.isSafeInteger(revision) &&
            typeof value === "string"
          ) {
            signal = { at: now(), kind, requestId, roomEpoch, revision, value };
            consent.push(signal);
          }
        } catch {
          // Application data is forwarded unchanged, even if the witness cannot parse it.
        }
      }
      if (signal?.kind === "status" && signal.value === "ended") {
        const id = signal.requestId;
        const transmit = () => send(this, data);
        if (armed) {
          held.set(id, transmit);
          return;
        }
        acks.push({ id, transmit });
      }
      return send(this, body);
    };
    scope.__mrProbe = {
      control(action) {
        if (action === "arm") {
          armed = true;
          return true;
        }
        if (action === "old-ack") {
          const previous = acks.findLast((a) => !held.has(a.id));
          if (!previous) return false;
          previous.transmit();
          return true;
        }
        if (action === "late-preview") {
          if (!replay) return false;
          replay();
          return true;
        }
        if (!held.size) return false;
        armed = false;
        for (const [id, transmit] of held) {
          transmit();
          acks.push({ id, transmit });
        }
        held.clear();
        return true;
      },
      seen: () => ({
        acked: acks.length,
        held: held.size,
        preview: previews,
        final: finals,
        replayed,
        packets,
        unknownBodies,
        consent,
        states,
      }),
    };
  });
}
export async function seen(page: Page) {
  const result = await page.evaluate(() =>
    (window as Window & { __mrProbe?: Observer }).__mrProbe?.seen(),
  );
  if (!result) throw blocked("speech and outgoing RTC observer missing");
  return result;
}
export async function control(page: Page, action: Parameters<Observer["control"]>[0]) {
  if (
    !(await page.evaluate(
      (a) => (window as Window & { __mrProbe?: Observer }).__mrProbe?.control(a),
      action,
    ))
  )
    throw blocked("no correlated packet or reply available for " + action);
}
