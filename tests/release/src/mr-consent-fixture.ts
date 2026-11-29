import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { MULTI_DEVICE_ARGS } from "./browser-args.ts";
import { attachJson } from "./evidence.ts";
import { fetchedModels, panel } from "./kmt-flow.ts";
import {
  installKmtMedia,
  MARKERS,
  REPLACEMENT_MARKER,
  readKmtMedia,
  speechGpu,
  tone,
} from "./kmt-media.ts";
import { expectOneRemoteWithMedia } from "./media-probes.ts";
import { calibrateTransport } from "./mr-consent-network.ts";
import { installObserver } from "./mr-consent-observer.ts";
import { isMeetingEvidenceOrigin } from "./mr-phone-origin.ts";
import { blocked } from "./release-env.ts";
import { DATA_STATE, ROOM } from "./test-ids.ts";
import {
  closeAll,
  contextDefaults,
  joinRoom,
  newParticipant,
  type Participant,
  participantInContext,
  startRoom,
} from "./wc-room.ts";

export const toggler = (page: Page) => page.getByTestId("km-room-transcript-toggle");
export const captions = (page: Page) => page.getByRole("region", { name: "Captions" });
export const captionToggle = (page: Page) => page.getByTestId("km-room-captions-toggle");
export const requestBox = (page: Page) =>
  page.getByRole("region", { name: "Transcription request" });
export const state = (page: Page, name: string) =>
  panel(page)
    .locator('[role="status"][data-state]')
    .filter({ hasText: new RegExp("^" + name + "$") });
export const lines = (page: Page) =>
  panel(page).locator("li[data-line-id] p:not([data-provisional]):not([data-gap])");
export const utterances = [
  {
    name: "01",
    text: "Green folders belong on the shelf",
    digest: "458d919525a48f0bda71f2af9a93901a7ead8d49e02fcd048a1ea3eb71bcf264",
  },
  {
    name: "02",
    text: "Please send the notes today",
    digest: "afaf35f4ab380e8ee34dd28a3a62e9ac11d12ee731af599f11a5bfeefa5fcc9a",
  },
  {
    name: "03",
    text: "Rain fell near the station",
    digest: "1a9e7099375645325f9ef4a9f57a267ac4735f6a40973904175371ae1d988d7a",
  },
] as const;
export type Utterance = (typeof utterances)[number];
export async function play(page: Page, cue: Utterance) {
  const file = join(
    homedir(),
    ".local/share/knowmeet-takeover/web-meeting-refactor/latency-corpus",
    cue.name + ".wav",
  );
  const bytes = readFileSync(file);
  if (createHash("sha256").update(bytes).digest("hex") !== cue.digest)
    throw blocked("input WAV identity changed");
  return page.evaluate(async (input) => {
    const play = (window as Window & { __mrPlay?: (encoded: string) => Promise<number> }).__mrPlay;
    if (!play) throw new Error("BLOCKED: fixture audio observer unavailable");
    return play(input);
  }, bytes.toString("base64"));
}

export interface ConsentRoom {
  host: Participant;
  peer: Participant;
  room: string;
  joined: readonly [number, number];
  origin: string;
  createPeer: (name: string, denyGpu?: boolean) => Promise<Participant>;
  reopen: (who: "host" | "peer") => Promise<Page>;
}
export async function withRoom(
  browser: Browser,
  url: string | undefined,
  info: TestInfo,
  use: (room: ConsentRoom) => Promise<void>,
  calibrate = false,
) {
  if (!url || !isMeetingEvidenceOrigin(url)) throw blocked("expected isolated local package");
  const baseURL = url;
  const profiles = mkdtempSync(join(tmpdir(), "mr-consent-"));
  const contexts: BrowserContext[] = [];
  const others: Participant[] = [];
  const launch = async (who: string, flags: string[] = []) => {
    const ctx = await browser.browserType().launchPersistentContext(join(profiles, who), {
      ...contextDefaults(baseURL),
      viewport: { width: 1440, height: 900 },
      headless: false,
      args: [
        ...MULTI_DEVICE_ARGS,
        ...flags,
        ...(process.env["MR_SFU_SPKI"]
          ? ["--ignore-certificate-errors-spki-list=" + process.env["MR_SFU_SPKI"]]
          : []),
      ],
    });
    contexts.push(ctx);
    return ctx;
  };
  const install = async (p: Participant, hz: number) => {
    await installKmtMedia(p.context, hz);
    await installObserver(p.context);
    return p;
  };
  try {
    const host = await install(
      await participantInContext(await launch("host"), "Mira"),
      MARKERS[0],
    );
    const peer = await install(
      await participantInContext(await launch("peer"), "Robin"),
      MARKERS[1],
    );
    if (calibrate) await calibrateTransport(host);
    const connecting = Date.now();
    const room = await startRoom(host);
    const connected = Date.now();
    await joinRoom(peer, room);
    await expectOneRemoteWithMedia(host.page, "real audio and video from Robin");
    await host.page.bringToFront();
    await use({
      host,
      peer,
      room,
      joined: [connecting, connected],
      origin: new URL(url).origin,
      createPeer: async (name, denyGpu = false) => {
        const third = denyGpu
          ? await participantInContext(
              await launch("denied", [
                "--disable-blink-features=WebGPU",
                "--disable-gpu",
                "--disable-software-rasterizer",
              ]),
              name,
            )
          : await newParticipant(browser, name, info, {
              contextOptions: contextDefaults(baseURL),
            });
        others.push(third);
        return install(third, MARKERS[2]);
      },
      reopen: async (who) => {
        await (who === "host" ? host : peer).context.close();
        const fresh = await (await launch(who)).newPage();
        await fresh.goto("/");
        return fresh;
      },
    });
  } finally {
    await closeAll(others);
    await Promise.all(contexts.filter((c) => c.pages().length > 0).map((c) => c.close()));
    rmSync(profiles, { recursive: true, force: true });
  }
}

/** Each client observes everyone else's subscribed microphone before the consent request. */
export async function waitForRoomReadiness(participants: readonly Participant[]) {
  let previous = "";
  let stableSince = 0;
  let observed: {
    client: string;
    micOn: boolean;
    remote: { label: string; identity: string | null; tracks: string[] }[];
  }[] = [];
  await expect
    .poll(
      async () => {
        observed = await Promise.all(
          participants.map(async ({ name, page }) => ({
            client: name,
            micOn: (await page.getByTestId(ROOM.muteMic).getAttribute(DATA_STATE)) === "on",
            remote: await page.getByTestId(ROOM.remoteTile).evaluateAll((tiles) =>
              tiles
                .map((tile) => {
                  const audio = tile.querySelector("audio");
                  const stream = audio?.srcObject;
                  const tracks =
                    stream instanceof MediaStream
                      ? stream
                          .getAudioTracks()
                          .filter(
                            (track) => track.readyState === "live" && track.enabled && !track.muted,
                          )
                          .map((track) => track.id)
                      : [];
                  return {
                    label: tile.getAttribute("aria-label") ?? "",
                    identity: tile.getAttribute("data-participant-identity"),
                    tracks: tracks.sort(),
                  };
                })
                .sort((a, b) => a.label.localeCompare(b.label)),
            ),
          })),
        );
        const ready = observed.every(
          (view) =>
            view.micOn &&
            view.remote.length === participants.length - 1 &&
            new Set(view.remote.map((peer) => peer.identity)).size === view.remote.length &&
            view.remote.every((peer) => peer.identity && peer.tracks.length === 1) &&
            participants
              .filter((participant) => participant.name !== view.client)
              .every((participant) =>
                view.remote.some((peer) => peer.label.includes(participant.name)),
              ),
        );
        const sample = ready ? JSON.stringify(observed) : "";
        const now = Date.now();
        if (sample !== previous || !ready) {
          previous = sample;
          stableSince = now;
        }
        return ready && now - stableSince >= 800;
      },
      {
        timeout: 25_000,
        message: "BLOCKED: each client needs stable subscribed microphone tracks",
      },
    )
    .toBe(true);
  return { stableMs: Date.now() - stableSince, clients: observed };
}

export async function openTranscript(page: Page) {
  if (!(await panel(page).isVisible())) await toggler(page).click();
  await expect(panel(page)).toBeVisible();
}
export async function prepare(f: ConsentRoom, info: TestInfo, cancel = false) {
  const p = f.host.page;
  await openTranscript(p);
  if (!(await speechGpu(p))) throw blocked("desktop shader-f16 adapter unavailable");
  const download = panel(p).getByRole("button", {
    name: /Download English model.*[\d.]+ MB/,
  });
  await expect(download).toBeVisible();
  expect(fetchedModels(await f.host.net.collect(), f.origin)).toHaveLength(0);
  if (cancel) {
    const glob = "**/capabilities/local-speech/**";
    let release!: () => void;
    const gate = new Promise<void>((done) => {
      release = done;
    });
    await p.route(glob, async (route) => {
      await gate;
      await route.continue().catch(() => undefined);
    });
    try {
      await download.click();
      await expect(p.getByRole("progressbar", { name: "Model download" })).toBeVisible();
      await p.getByRole("button", { name: "Cancel download" }).click();
      await expect(download).toBeVisible();
    } finally {
      release();
      await p.unroute(glob);
    }
  }
  const started = Date.now();
  await download.click();
  await expect(state(p, "Ready")).toBeVisible({ timeout: 145_000 });
  const downloads = fetchedModels(await f.host.net.collect(), f.origin);
  expect(downloads.some((x) => x.path.endsWith(".onnx"))).toBe(true);
  await attachJson(info, "model-preparation.json", {
    coldMs: Date.now() - started,
    assets: downloads,
  });
}
export async function ask(f: ConsentRoom, retention = false) {
  const p = f.host.page;
  if (retention) await panel(p).getByRole("checkbox").check();
  await panel(p).getByRole("button", { name: "Ask to transcribe" }).click();
  await expect(requestBox(f.peer.page)).toContainText(retention ? /save a copy/ : /discarded/);
  await expect(panel(p).getByRole("listitem").filter({ hasText: f.peer.name })).toContainText(
    "Waiting",
  );
}
export async function allow(peer: Participant) {
  await expect(panel(peer.page)).toBeHidden();
  await requestBox(peer.page).getByRole("button", { name: "Allow local transcription" }).click();
}
export async function grant(f: ConsentRoom, retention = false) {
  await ask(f, retention);
  await allow(f.peer);
  await expect(state(f.host.page, "Live")).toBeVisible();
}
export async function markedAdmission(f: ConsentRoom) {
  await Promise.all([tone(f.host.page, true), tone(f.peer.page, true)]);
  try {
    await expect
      .poll(async () =>
        [...new Set((await readKmtMedia(f.host.page)).pcm.flatMap((p) => p.markers))].sort(),
      )
      .toEqual([MARKERS[0], MARKERS[1]]);
  } finally {
    await Promise.all([tone(f.host.page, false), tone(f.peer.page, false)]);
  }
}

export const REPLACEMENT_MARKER_FLOOR = 0.012;

/** Measure the calibrated replacement tone on Robin's actual subscribed requester track. */
export async function replacementMarkerAtPeer({ host, peer }: ConsentRoom) {
  return peer.page.getByTestId(ROOM.remoteTile).evaluateAll(
    async (tiles, { name, frequency }) => {
      const matches = tiles.filter((tile) => tile.getAttribute("aria-label")?.includes(name));
      const tile = matches.length === 1 ? matches[0] : undefined;
      const identity = tile?.getAttribute("data-participant-identity");
      const stream = tile?.querySelector("audio")?.srcObject;
      if (!identity || !(stream instanceof MediaStream)) return null;
      const tracks = stream.getAudioTracks();
      const track = tracks.length === 1 ? tracks[0] : undefined;
      if (track?.readyState !== "live" || !track.enabled || track.muted) return null;
      const context = new AudioContext({ sampleRate: 16_000 });
      try {
        const analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        const silent = context.createGain();
        silent.gain.value = 0;
        context
          .createMediaStreamSource(new MediaStream([track]))
          .connect(analyser)
          .connect(silent)
          .connect(context.destination);
        let activationTimer: ReturnType<typeof setTimeout> | undefined;
        const active = await Promise.race([
          context.resume().then(
            () => true,
            () => false,
          ),
          new Promise<boolean>((done) => {
            activationTimer = setTimeout(() => done(false), 1500);
          }),
        ]);
        clearTimeout(activationTimer);
        if (!active) return null;
        // Let a complete analyser window fill with decoded audio before measuring it.
        const started = context.currentTime;
        await new Promise<void>((done) => setTimeout(done, 250));
        if (context.currentTime - started < analyser.fftSize / context.sampleRate) return null;
        if (track.readyState !== "live" || track.muted) return null;
        const samples = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(samples);
        let x = 0;
        let y = 0;
        for (const [i, sample] of samples.entries()) {
          const phase = (2 * Math.PI * frequency * i) / context.sampleRate;
          x += sample * Math.cos(phase);
          y += sample * Math.sin(phase);
        }
        return {
          identity,
          trackId: track.id,
          at: performance.timeOrigin + performance.now(),
          amplitude: (2 * Math.hypot(x, y)) / samples.length,
        };
      } finally {
        await context.close();
      }
    },
    { name: host.name, frequency: REPLACEMENT_MARKER },
  );
}
