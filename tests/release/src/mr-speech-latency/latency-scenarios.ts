import type { ConsoleMessage, Page, TestInfo } from "@playwright/test";
import { expect } from "@playwright/test";
import { attachJson } from "../evidence.ts";
import { latencyCues, readerCues } from "../mr-speech-corpus.ts";
import {
  capturePaintCalibration,
  collectPaintCandidates,
  paintedWord,
  startFrames,
  verifyPaintCalibration,
  words,
} from "../mr-speech-frames.ts";
import { align, bins, clock, renders, speechTransport } from "../mr-speech-media.ts";
import {
  type SpeechRoom,
  sayAndSettle,
  schedule,
  speechMediaState,
  speechWarmupEvidence,
} from "../mr-speech-room.ts";
import { blocked } from "../release-env.ts";
import { cue04OnsetWitness } from "./cue-04-onset-witness.ts";
import { activeGrant, grantStatuses, sameGrant, sentGrantPackets } from "./grant-observer.ts";

const reader = '[aria-label="Transcript turns"]';

async function captureState(page: Page) {
  const state = await page.evaluate(() => ({
    at: performance.timeOrigin + performance.now(),
    transcript: document.querySelector(".km-transcript-state")?.getAttribute("data-state") ?? null,
    visibility: document.visibilityState,
  }));
  const admitted = await bins(page, state.at - 320);
  return {
    ...state,
    tracks: [...new Map(admitted.map(({ track, local }) => [track, { track, local }])).values()],
  };
}

async function proveReady(
  room: SpeechRoom,
  info: TestInfo,
  disruptions: readonly { at: number; event: string }[],
) {
  await expect
    .poll(async () => Boolean(await activeGrant(room)), {
      timeout: 6000,
      message: "fresh requester grant matched both live peer permissions",
    })
    .toBe(true)
    .catch(() => {});
  const grant = await activeGrant(room);
  if (!grant) {
    await attachJson(info, "mr-1-readiness.json", {
      consentRequestedAt: room.consentRequestedAt,
      sent: await Promise.all([room.a, room.b, room.c].map(sentGrantPackets)),
      received: await Promise.all([room.b, room.c].map(grantStatuses)),
      capture: await captureState(room.a),
      connectionEvents: disruptions,
    });
    throw blocked("MR-1 fixture has no fresh matching active grant before playback");
  }
  const before = await speechMediaState(room);
  const local = await sayAndSettle(room.a, room.a, readerCues.prior, info);
  const remote = await sayAndSettle(room.b, room.a, readerCues.next, info);
  const after = await speechMediaState(room);
  const warmupMedia = await speechWarmupEvidence(room.a, before, after, local, remote);
  const capture = await captureState(room.a);
  const current = await activeGrant(room);
  await attachJson(info, "mr-1-readiness.json", {
    grant,
    current,
    before,
    after,
    local,
    remote,
    warmupMedia,
    capture,
    connectionEvents: disruptions,
  });
  if (
    !warmupMedia.ready ||
    disruptions.length ||
    !current ||
    !sameGrant(grant.started, current.started) ||
    capture.transcript !== "capturing" ||
    capture.visibility !== "visible" ||
    !capture.tracks.some((track) => track.local && track.track === local.track) ||
    !capture.tracks.some((track) => !track.local && track.track === remote.track)
  )
    throw blocked("MR-1 fixture did not sustain live peer media and both admitted speech sources");
  return { grant: current.started, devonTrack: remote.track };
}

async function paintedPartial(
  page: Page,
  expected: string,
  excluded: string[],
  speaker: string,
  at: number,
  info: TestInfo,
  key: string,
) {
  const stop = await startFrames(page);
  await page.waitForTimeout(8500);
  const { frames, summary } = await stop();
  if (!summary.stableClock || summary.failedAck || frames.length === 0)
    throw blocked("compositor clock unavailable for " + key);
  const eligible = (await renders(page, at)).filter(
    (row) => !excluded.includes(row.id) && row.speaker === speaker,
  );
  const candidates = await collectPaintCandidates(frames, eligible, expected, info, key);
  const result = await paintedWord(candidates, expected, info, key);
  return result.credited ? result : null;
}

export async function measureLatency(room: SpeechRoom, info: TestInfo) {
  const { a, b, c } = room;
  const disruptions: { at: number; event: string }[] = [];
  const observeConnection = (message: ConsoleMessage) => {
    const event = message
      .text()
      .match(
        /^local connection quality lost while publishing|^connection state changed: \w+ -> \w+/,
      )?.[0];
    if (event) disruptions.push({ at: Date.now(), event });
  };
  a.on("console", observeConnection);
  const calibration = await capturePaintCalibration(a).catch(() => null);
  const { grant: prepared, devonTrack } = await proveReady(room, info, disruptions);
  const observations = [];
  for (const [index, cue] of latencyCues.entries()) {
    const local = index % 2 === 0,
      speaker = local ? "You" : "Devon";
    const expected = words(cue.text)[0] as string;
    const prior = await a.locator(reader + " li[data-line-id]").evaluateAll((rows) =>
      rows.map((row) => ({
        id: (row as HTMLElement).dataset["lineId"] as string,
        top: (row as HTMLElement).offsetTop,
      })),
    );
    const excluded = prior.map((r) => r.id);
    const offset = (index % 4) * 250;
    const before = await captureState(a);
    let failure: string | null = null;
    const stop = await startFrames(a).catch((error: unknown) => {
      failure = String(error);
      return null;
    });
    const scheduled = await schedule(local ? a : b, a, cue, offset).catch((error: unknown) => {
      failure = String(error);
      return null;
    });
    if (!scheduled) {
      await stop?.().catch(() => {});
      observations.push({
        scheduled: false as const,
        key: cue.key,
        sha: cue.sha,
        source: speaker,
        expected,
        offsetMs: offset,
        captureBefore: before,
        hasPrior: prior.length > 0,
        observerError: failure,
        alignedToCaptureTick: false,
        upperMs: null,
      });
      continue;
    }
    const { at, wav, alignedToCaptureTick } = scheduled;
    // Keep the original observation window. Defer pixel analysis until all
    // twenty cues were driven so the OCR load stays off the live call.
    await a.waitForTimeout(Math.max(0, at + 9000 - (await clock(a))));
    const recording = await stop?.().catch((error: unknown) => {
      failure = String(error);
      return null;
    });
    const { frames, summary } = recording ?? { frames: [], summary: null };
    const pcm = await bins(a, at - 250);
    const render = await renders(a, at);
    const transport = await speechTransport(a, at - 250);
    const after = await captureState(a);
    const changed = render.filter((r) => !excluded.includes(r.id) && r.speaker === speaker);
    const candidates = await collectPaintCandidates(frames, changed, expected, info, cue.key).catch(
      (error: unknown) => {
        failure = String(error);
        return [];
      },
    );
    observations.push({
      scheduled: true as const,
      key: cue.key,
      sha: cue.sha,
      source: speaker,
      expected,
      offsetMs: offset,
      captureBefore: before,
      captureAfter: after,
      at,
      wav,
      alignedToCaptureTick,
      pcm,
      render,
      changed,
      transport,
      summary,
      candidates,
      failure,
      prior,
      local,
    });
  }
  a.off("console", observeConnection);
  const [peerB, peerC] = await Promise.all([grantStatuses(b), grantStatuses(c)]);
  const grantEvents = [...peerB, ...peerC];
  const missingGrantTiming = grantEvents.some((event) => event.at === null);
  const calibrated =
    calibration !== null && (await verifyPaintCalibration(calibration, info).catch(() => false));
  await attachJson(info, "mr-1-call-timeline.json", {
    calibrated,
    connectionEvents: disruptions,
    grantStatusByPeer: { Devon: peerB, Linden: peerC },
    missingGrantTiming,
  });
  const ledger = [];
  for (const observation of observations) {
    if (!observation.scheduled) {
      await attachJson(info, "mr-1-" + observation.key + ".json", observation);
      ledger.push({
        key: observation.key,
        upper: null,
        covered: false,
        turn: false,
        previousStable: false,
        hasPrior: observation.hasPrior,
        first: null,
        settled: null,
      });
      continue;
    }
    const {
      key,
      sha,
      source,
      expected,
      offsetMs,
      captureBefore,
      captureAfter,
      at,
      wav,
      alignedToCaptureTick,
      pcm,
      render,
      changed,
      transport,
      summary,
      candidates,
      prior,
      local,
    } = observation;
    let failure: string | null = observation.failure;
    const mapping =
      align(pcm, wav.envelope, wav.onset, local, at) ??
      (key === "04" && !local
        ? cue04OnsetWitness(pcm, wav.envelope, wav.onset, at, devonTrack)
        : null);
    const frame = calibrated
      ? await paintedWord(candidates, expected, info, key).catch((error: unknown) => {
          failure = String(error);
          return null;
        })
      : null;
    const first = changed.find((r) => r.partial && r.visible && words(r.word)[0] === expected);
    const final = changed.find(
      (r) => !r.partial && r.id === (first?.id ?? (frame?.credited ? frame.id : undefined)),
    );
    const previousStable = prior.every((prev) =>
      render.filter((r) => r.id === prev.id).every((r) => Math.abs(r.top - prev.top) <= 1),
    );
    const grantB = peerB.findLast((event) => event.at !== null && event.at < at);
    const grantC = peerC.findLast((event) => event.at !== null && event.at < at);
    const grantProved =
      !missingGrantTiming &&
      grantB?.status === "running" &&
      grantC?.status === "running" &&
      sameGrant(grantB, prepared) &&
      sameGrant(grantC, prepared) &&
      !grantEvents.some(
        (event) =>
          event.requestId === grantB.requestId &&
          event.status === "ended" &&
          event.at !== null &&
          event.at >= at &&
          event.at <= captureAfter.at,
      );
    const continuous =
      captureBefore.transcript === "capturing" &&
      captureAfter.transcript === "capturing" &&
      captureBefore.visibility === "visible" &&
      captureAfter.visibility === "visible" &&
      !disruptions.some((event) => event.at >= captureBefore.at && event.at <= captureAfter.at) &&
      mapping !== null &&
      [captureBefore, captureAfter].every(({ tracks }) =>
        tracks.some((track) => track.track === mapping.track && track.local === local),
      );
    const clockCovered =
      calibrated &&
      grantProved &&
      continuous &&
      mapping !== null &&
      alignedToCaptureTick &&
      summary?.stableClock === true &&
      !summary.failedAck &&
      summary.captured > 0 &&
      !failure &&
      (!first || frame?.credited === true);
    const upper =
      clockCovered && mapping && frame?.credited && frame.upper !== undefined
        ? frame.upper - mapping.lo
        : null;
    const receipt = {
      key,
      sha,
      source,
      expected,
      offsetMs,
      scheduled: at,
      frame,
      candidateFrames: frame === null ? candidates : undefined,
      compositor: summary,
      captureBefore,
      captureAfter,
      observedGrant: { Devon: grantB, Linden: grantC, correlated: grantProved },
      transport,
      alignment: mapping,
      referenceOnsetMs: wav.onset * 10,
      referenceEnvelope: wav.envelope,
      admitted: pcm,
      rendered: changed,
      observerError: failure,
      alignedToCaptureTick,
      firstCorrectVisible: first ?? null,
      settled: final ?? null,
      previousStable,
      hasPrior: prior.length > 0,
      upperMs: upper,
      clockCovered,
      sameTurn: !!first && !!final && first.id === final.id && words(final.word)[0] === expected,
    };
    await attachJson(info, "mr-1-" + key + ".json", receipt);
    ledger.push({
      key,
      upper,
      covered: receipt.clockCovered,
      turn: receipt.sameTurn,
      previousStable,
      hasPrior: receipt.hasPrior,
      first: first?.word ?? null,
      settled: final?.word ?? null,
    });
  }
  await attachJson(info, "mr-1-all-20.json", { coldMs: room.cold, ledger });
  const fast = ledger.filter((r) => r.upper !== null && r.upper >= 0 && r.upper <= 1000).length;
  const usable = ledger.filter((r) => r.upper !== null && r.upper >= 0 && r.upper <= 2000).length;
  const missing = ledger.filter((r) => !r.covered).length;
  if (fast + missing < 10 || usable + missing < 19)
    throw new Error(
      "MR-1 failed first-word deadlines: " + fast + "/20 within 1 s, " + usable + "/20 within 2 s",
    );
  if (missing > 0)
    throw blocked(
      missing + " of 20 samples lacked an unambiguous PCM-to-paint witness; all 20 are attached",
    );
  expect(fast).toBeGreaterThanOrEqual(10);
  expect(usable).toBeGreaterThanOrEqual(19);
  expect(ledger.some((x) => x.turn && x.previousStable && x.hasPrior)).toBe(true);
  expect(ledger.every((x) => x.previousStable)).toBe(true);
}

export async function controlLatency(room: SpeechRoom, info: TestInfo) {
  const { a, b } = room,
    cue = latencyCues[0];
  const calibration = await capturePaintCalibration(a);
  const { at } = await schedule(b, a, cue);
  await expect(
    a
      .locator(reader + " li")
      .filter({ hasText: /Green folders/i })
      .last(),
  ).toBeVisible({ timeout: 16000 });
  const prior = await a
    .locator(reader + " li[data-line-id]")
    .evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset["lineId"] as string));
  const silence = await clock(a);
  // The prior marker belongs to Devon. No audio is emitted on the requester's track.
  const wrong = await paintedPartial(a, "green", prior, "You", silence, info, "silence");
  expect(wrong).toBeNull();
  const actual = await renders(a, silence);
  expect(actual.filter((x) => !prior.includes(x.id) && !x.word.includes("not captured"))).toEqual(
    [],
  );
  await expect(
    a
      .locator(reader + " li p:not([data-provisional])")
      .filter({ hasText: /Green folders/i })
      .last(),
  ).toBeVisible();
  const finalOnly = await paintedPartial(a, "green", [], "Devon", await clock(a), info, "settled");
  expect(finalOnly).toBeNull();
  await a.locator("#km-room-open-transcript").click();
  expect(
    await paintedPartial(a, "green", [], "Devon", await clock(a), info, "offscreen"),
  ).toBeNull();
  await b.getByRole("button", { name: /Withdraw permission from/ }).click();
  await b.getByRole("button", { name: "Withdraw permission", exact: true }).click();
  await expect(b.getByText(/Permission withdrawn\./)).toBeVisible();
  const cut = await clock(a);
  await schedule(b, a, latencyCues[1]);
  await a.waitForTimeout(5200);
  await a.locator("#km-room-open-transcript").click();
  await expect(a.locator(reader + " li").filter({ hasText: /Please send the notes/i })).toHaveCount(
    0,
  );
  expect(await bins(a, cut + 600)).toHaveLength(0);
  if (!(await verifyPaintCalibration(calibration, info)))
    throw blocked("visible calibration word did not match the measured compositor crop");
  await attachJson(info, "mr-1-control.json", {
    prior,
    wrongSpeaker: null,
    silentUntil: cut,
    initialMarker: at,
    finalOnly: null,
    offscreen: null,
    withdrawnPCM: 0,
    frames: actual,
  });
}
