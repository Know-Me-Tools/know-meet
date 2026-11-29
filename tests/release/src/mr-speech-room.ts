import { type Browser, expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { installKmtSearchWitness } from "./kmt-search-witness.ts";
import { observeAudio, observeVideo, remoteTiles } from "./media-probes.ts";
import { leave } from "./meeting-flow.ts";
import { type Cue, loadCue } from "./mr-speech-corpus.ts";
import {
  align,
  type alignReaderSeedCue18,
  bins,
  clock,
  instrument,
  nextTick,
  play,
  renders,
  requireSpeechOrigin,
  speechTransport,
} from "./mr-speech-media.ts";
import { blocked } from "./release-env.ts";
import {
  closeAll,
  contextDefaults,
  expectRemoteCount,
  joinRoom,
  newParticipant,
  type Participant,
  startRoom,
} from "./wc-room.ts";

export interface SpeechRoom {
  a: Page;
  b: Page;
  c: Page;
  room: string;
  cold: number;
  consentRequestedAt: number;
  nextMeeting: () => Promise<void>;
  info: TestInfo;
}
export async function withSpeechRoom(
  browser: Browser,
  baseURL: string | undefined,
  info: TestInfo,
  run: (room: SpeechRoom) => Promise<void>,
) {
  requireSpeechOrigin(baseURL);
  const people: Participant[] = [];
  try {
    for (const name of ["Mira", "Devon", "Linden"]) {
      const p = await newParticipant(browser, name, info, {
        contextOptions: {
          ...contextDefaults(baseURL),
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: 1,
        },
      });
      people.push(p);
      await instrument(p.context);
      await installKmtSearchWitness(p.context);
    }
    const [one, two, three] = people as [Participant, Participant, Participant];
    const { page: a } = one,
      { page: b } = two,
      { page: c } = three;
    const room = await startRoom(one);
    await joinRoom(two, room);
    await joinRoom(three, room);
    await Promise.all(
      [a, b, c].map(async (page) => {
        await expectRemoteCount(page, 2, "three-person meeting");
        for (const index of [0, 1]) {
          const tile = remoteTiles(page).nth(index);
          await expect
            .poll(async () => (await observeAudio(tile)).liveAudioTrack, {
              message: "BLOCKED: remote audio track publication was not ready before transcription",
            })
            .toBe(true);
        }
      }),
    );
    await a.bringToFront();
    await a.locator("#km-room-open-transcript").click();
    const state = a.locator(".km-transcript-state");
    const adapter = await a.evaluate(async () => {
      const browser = navigator as Navigator & {
        gpu?: {
          requestAdapter(): Promise<{
            features: ReadonlySet<string>;
            info?: {
              vendor: string;
              architecture: string;
              description: string;
            };
          } | null>;
        };
      };
      const gpu = await browser.gpu?.requestAdapter();
      return {
        visible: document.visibilityState,
        focus: document.hasFocus(),
        shader: gpu?.features.has("shader-f16") ?? false,
        gpu: gpu?.info
          ? {
              vendor: gpu.info.vendor,
              architecture: gpu.info.architecture,
              description: gpu.info.description,
            }
          : null,
        userAgent: navigator.userAgent,
        scale: devicePixelRatio,
      };
    });
    await attachJson(info, "speech-desktop.json", {
      ...adapter,
      version: browser.version(),
    });
    if (!adapter.shader || adapter.visible !== "visible")
      throw blocked("headed requester has no visible qualified GPU context");
    const start = await clock(a);
    await a.getByRole("button", { name: /Download English model/ }).click();
    await expect(state).toHaveText("Ready", { timeout: 180000 });
    const cold = (await clock(a)) - start;
    const consentRequestedAt = await a.evaluate(() => Date.now());
    await a.getByRole("button", { name: "Ask to transcribe" }).click();
    await b.getByRole("button", { name: "Allow local transcription" }).click();
    await c.getByRole("button", { name: "Allow local transcription" }).click();
    await a.bringToFront();
    await expect(state).toHaveText("Live", { timeout: 45000 });
    await expect
      .poll(
        async () => {
          const recent = await bins(a, (await clock(a)) - 320);
          return new Set(recent.map((sample) => sample.track)).size;
        },
        {
          message: "BLOCKED: three admitted worklet tracks must be delivering before the first cue",
        },
      )
      .toBe(3);
    const av = await Promise.all(
      [0, 1].map(async (index) => {
        const tile = remoteTiles(a).nth(index);
        return {
          audio: await observeAudio(tile),
          video: await observeVideo(tile),
        };
      }),
    );
    await attachJson(info, "speech-active-call.json", {
      coldPreparationMs: cold,
      peerGrants: [two.name, three.name],
      av,
    });
    for (const peer of av) {
      expect(peer.video.liveVideoTrack).toBe(true);
      expect(peer.video.videoWidth).toBeGreaterThan(0);
      expect(peer.audio.liveAudioTrack).toBe(true);
    }
    async function nextMeeting() {
      await leave(a);
      const next = await startRoom(one);
      expect(next).not.toBe(room);
      await a.locator("#km-room-open-transcript").click();
      await a.getByRole("button", { name: /Download English model/ }).click();
      await expect(state).toHaveText("Ready", { timeout: 180000 });
      await a.getByRole("button", { name: "Ask to transcribe" }).click();
      await expect(state).toHaveText("Live", { timeout: 45000 });
    }
    await run({ a, b, c, room, cold, consentRequestedAt, nextMeeting, info });
  } finally {
    await closeAll(people);
  }
}

export async function schedule(source: Page, host: Page, cue: Cue, offset = 0) {
  const wav = loadCue(cue);
  const tick = await nextTick(host, offset);
  // Post-withdrawal markers deliberately use the page clock after the tap has closed.
  const at = tick ?? Math.ceil(((await clock(host)) + 350) / 1000) * 1000 + offset;
  await play(source, wav.data, at);
  return { at, wav, alignedToCaptureTick: tick !== null };
}

export async function speechMediaState(room: SpeechRoom) {
  const { a, b, c } = room;
  const connected = await Promise.all(
    [a, b, c].map((page) =>
      page
        .locator('header [role="status"][aria-live="off"]')
        .filter({ hasText: /^Connected$/ })
        .isVisible(),
    ),
  );
  const peers = await remoteTiles(a).evaluateAll((tiles) =>
    tiles.map((tile) => {
      const video = tile.querySelector("video");
      const audio = tile.querySelector("audio");
      const media = video?.srcObject;
      const remoteAudio = audio?.srcObject;
      const audioTracks = remoteAudio instanceof MediaStream ? remoteAudio.getAudioTracks() : [];
      const microphone = audioTracks.length === 1 ? audioTracks[0] : undefined;
      return {
        identity: tile.getAttribute("data-participant-identity"),
        label: tile.getAttribute("aria-label"),
        audio: microphone
          ? {
              id: microphone.id,
              enabled: microphone.enabled,
              muted: microphone.muted,
              readyState: microphone.readyState,
            }
          : null,
        video:
          media instanceof MediaStream
            ? (media
                .getVideoTracks()
                .find((track) => track.enabled && !track.muted && track.readyState === "live")
                ?.id ?? null)
            : null,
        frames: video?.getVideoPlaybackQuality().totalVideoFrames ?? 0,
      };
    }),
  );
  return { connected, peers };
}

type MediaSnapshot = Awaited<ReturnType<typeof speechMediaState>>;
type AcousticAlignment = NonNullable<ReturnType<typeof align>>;
type ReaderSeedAlignment = NonNullable<ReturnType<typeof alignReaderSeedCue18>>;
type SettlementMode = "known-words" | "distinct-turn";

interface SettledCue<Alignment> {
  at: number;
  id: string;
  text: string;
  track: string;
  alignment: Alignment;
}

export async function speechWarmupEvidence(
  page: Page,
  before: MediaSnapshot,
  after: MediaSnapshot,
  local: SettledCue<AcousticAlignment>,
  remote: SettledCue<AcousticAlignment>,
) {
  const pcm = await bins(page, Math.min(local.alignment.lo, remote.alignment.lo));
  const windows = [local, remote].map(({ at, alignment, track }) => {
    const { lo, hi } = alignment;
    const tracks = new Map<
      string,
      { track: string; local: boolean; bins: number; peakRms: number }
    >();
    for (const sample of pcm) {
      if (sample.lo > hi || sample.hi < lo) continue;
      const key = `${sample.local}:${sample.track}`;
      const entry = tracks.get(key);
      tracks.set(key, {
        track: sample.track,
        local: sample.local,
        bins: (entry?.bins ?? 0) + 1,
        peakRms: Math.max(entry?.peakRms ?? 0, sample.rms),
      });
    }
    return { at, lo, hi, track, admitted: [...tracks.values()] };
  });
  const admittedInBoth = (track: string, isLocal: boolean) =>
    windows.every((window) =>
      window.admitted.some((sample) => sample.track === track && sample.local === isLocal),
    );
  const peers = ["Devon", "Linden"].map((label) => {
    // Fixture names contain no commas. Tile labels can append media state.
    const previous = before.peers.find((peer) => peer.label?.split(", ", 1)[0] === label);
    const current = after.peers.find((peer) => peer.label?.split(", ", 1)[0] === label);
    const audio = previous?.audio;
    const live = current?.audio;
    const stable = Boolean(
      previous?.identity &&
        current &&
        current.identity === previous.identity &&
        previous.video &&
        current.video === previous.video &&
        current.frames > previous.frames &&
        audio?.enabled &&
        audio.readyState === "live" &&
        live?.enabled &&
        live.readyState === "live" &&
        live.id === audio.id &&
        admittedInBoth(audio.id, false),
    );
    return { label, identity: previous?.identity, track: audio?.id, stable };
  });
  const localAdmitted = admittedInBoth(local.track, true);
  const devonMatched = peers[0]?.track === remote.track;
  // A quiet browser track can report muted between cues. The live attachment,
  // source identity and admitted PCM during the warmups establish continuity.
  const ready =
    before.connected.every(Boolean) &&
    after.connected.every(Boolean) &&
    before.peers.length === 2 &&
    after.peers.length === 2 &&
    peers.every((peer) => peer.stable) &&
    new Set(peers.map((peer) => peer.identity)).size === 2 &&
    new Set(peers.map((peer) => peer.track)).size === 2 &&
    localAdmitted &&
    devonMatched;
  return { ready, localAdmitted, devonMatched, peers, windows };
}

export function sayAndSettle(
  source: Page,
  host: Page,
  cue: Cue,
  info: TestInfo,
  mode?: SettlementMode,
): Promise<SettledCue<AcousticAlignment>>;
export function sayAndSettle(
  source: Page,
  host: Page,
  cue: Cue,
  info: TestInfo,
  mode: SettlementMode,
  alignFallback: typeof alignReaderSeedCue18 | undefined,
): Promise<SettledCue<AcousticAlignment | ReaderSeedAlignment>>;
export async function sayAndSettle(
  source: Page,
  host: Page,
  cue: Cue,
  info: TestInfo,
  mode: SettlementMode = "known-words",
  alignFallback?: typeof alignReaderSeedCue18,
) {
  const baseline = await host
    .locator('[aria-label="Transcript turns"] li[data-line-id]')
    .evaluateAll((rows) =>
      rows.map((row) => {
        const content = row.querySelector("p");
        return {
          id: (row as HTMLElement).dataset["lineId"] as string,
          provisional: content?.getAttribute("data-provisional") === "true",
          text: content?.textContent ?? "",
        };
      }),
    );
  const prior = new Map(baseline.map((row) => [row.id, row]));
  const { at, wav } = await schedule(source, host, cue);
  const word = (cue.text.split(" ")[0] as string).toLowerCase();
  const speaker = source === host ? "You" : "Devon";
  const hasExpectedWord = (text: string) =>
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.includes(word);
  const after = (rows: Awaited<ReturnType<typeof renders>>) =>
    rows.find((row) => {
      if (row.speaker !== speaker || row.at < at || row.gap || row.partial || !row.word.trim())
        return false;
      const original = prior.get(row.id);
      if (!original) return true;
      // A provisional identity may settle in place. The same ID must show a
      // changed, cue-specific preview before its final; a stale baseline
      // final or an unchanged preview that merely settles cannot qualify.
      return (
        original.provisional &&
        rows.some(
          (revision) =>
            revision.id === row.id &&
            revision.at >= at &&
            revision.at < row.at &&
            revision.speaker === speaker &&
            revision.partial &&
            revision.word !== original.text &&
            hasExpectedWord(revision.word),
        )
      );
    });
  await expect
    .poll(async () => Boolean(after(await renders(host, at))), { timeout: 16000 })
    .toBe(true)
    .catch(() => {});
  const observed = await renders(host, at);
  const row = after(observed);
  const pcm = await bins(host, at - 250);
  const local = source === host;
  const alignment =
    align(pcm, wav.envelope, wav.onset, local, at) ?? alignFallback?.(pcm, wav.envelope, local, at);
  if (!row || (mode === "known-words" && !hasExpectedWord(row.word)) || !alignment) {
    await attachJson(info, "reader-cue-" + cue.key + "-unproved.json", {
      cue: cue.key,
      at,
      expected: cue.text,
      speaker,
      row,
      alignment,
      pcm,
      transport: await speechTransport(host, at - 250),
      changes: observed.filter((item) => prior.get(item.id)?.provisional || !prior.has(item.id)),
    });
    throw blocked("spoken reader cue did not produce the required settled input: " + cue.key);
  }
  return { at, id: row.id, text: row.word, track: alignment.track, alignment };
}
