import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson, attachScreenshot } from "./evidence.ts";
import { panel } from "./kmt-flow.ts";
import {
  armKmtReplacement,
  MARKERS,
  type PcmWitness,
  REPLACEMENT_MARKER,
  readKmtMedia,
  tone,
} from "./kmt-media.ts";
import { expectOneRemoteWithMedia } from "./media-probes.ts";
import {
  allow,
  ask,
  type ConsentRoom,
  grant,
  markedAdmission,
  openTranscript,
  play,
  prepare,
  REPLACEMENT_MARKER_FLOOR,
  replacementMarkerAtPeer,
  requestBox,
  state,
  utterances,
  withRoom,
} from "./mr-consent-fixture.ts";
import { type ConsentWireSample, control, seen } from "./mr-consent-observer.ts";
import { blocked } from "./release-env.ts";
import { openRoomSettings, readSelect } from "./wc-devices.ts";
import { holdsFor, joinRoom } from "./wc-room.ts";
import { DEVICES } from "./wc-test-ids.ts";

export const quiet = (page: Page, ms: number, check: () => Promise<boolean>, message: string) =>
  holdsFor(page, ms, message, async () => ((await check()) ? null : message));

export async function confirmWithdrawal(page: Page, cancel = false) {
  await page.getByRole("button", { name: /Withdraw permission from/ }).click();
  const dialog = page.getByRole("alertdialog", {
    name: "Withdraw permission?",
  });
  await dialog
    .getByRole("button", {
      name: cancel ? "Cancel" : "Withdraw permission",
      exact: true,
    })
    .click();
}

function recordUnsafeCapture(where: string, offending?: PcmWitness, forbiddenText?: number) {
  const root = process.env["MR_B4_EVIDENCE"];
  if (!root) return;
  writeFileSync(
    join(root, "capture-finding.json"),
    JSON.stringify({
      where,
      at: offending?.at,
      forbiddenText,
      samples: offending?.samples,
      markers: offending?.markers,
    }),
  );
  writeFileSync(join(root, "unsafe-stop"), "");
}

async function noAdmission(f: ConsentRoom, from: number, where: string) {
  await tone(f.peer.page, true);
  await play(f.peer.page, utterances[2]);
  try {
    await quiet(
      f.host.page,
      2500,
      async () => {
        const offending = (await readKmtMedia(f.host.page)).pcm.find((x) => x.at >= from);
        const forbiddenText = await panel(f.host.page)
          .locator("li[data-line-id] p")
          .filter({ hasText: /rain fell near the station/i })
          .count();
        if (!offending && !forbiddenText) return true;
        recordUnsafeCapture(where, offending, forbiddenText);
        return false;
      },
      where + " admitted samples",
    );
  } finally {
    await tone(f.peer.page, false);
  }
}

type GrantKey = Pick<ConsentWireSample, "requestId" | "roomEpoch" | "revision">;

function sameGrant(left: GrantKey, right: GrantKey): boolean {
  return (
    left.requestId === right.requestId &&
    left.roomEpoch === right.roomEpoch &&
    left.revision === right.revision
  );
}

async function observedConsent(
  page: Page,
  message: string,
  match: (entry: ConsentWireSample) => boolean,
) {
  const read = async () => (await seen(page)).consent.find(match);
  await expect
    .poll(async () => (await read()) !== undefined, {
      timeout: 10_000,
      message: `BLOCKED: ${message}`,
    })
    .toBe(true);
  const observed = await read();
  if (!observed) throw blocked(message);
  return observed;
}

function receivedReplacement(
  receipt: Awaited<ReturnType<typeof replacementMarkerAtPeer>>,
  identity: string,
) {
  return (
    receipt !== null &&
    receipt.identity === identity &&
    receipt.amplitude > REPLACEMENT_MARKER_FLOOR
  );
}

async function replacementControl(f: ConsentRoom, late: ConsentRoom["peer"], info: TestInfo) {
  const h = f.host.page;
  const oldGrant = (await seen(h)).consent.findLast((event) => event.kind === "request");
  if (!oldGrant) throw blocked("previous consent request identity unavailable");
  const runningFor = (grantReceipt: ConsentWireSample) => (event: ConsentWireSample) =>
    event.kind === "status" && event.value === "running" && sameGrant(event, grantReceipt);
  await observedConsent(
    h,
    "previous grant never reached its matching running state",
    runningFor(oldGrant),
  );
  const prior = (await readKmtMedia(h)).publications;
  const baseline = await replacementMarkerAtPeer(f);
  if (!baseline || baseline.amplitude > REPLACEMENT_MARKER_FLOOR) {
    throw blocked("cannot isolate the replacement marker from the previous requester microphone");
  }
  await openRoomSettings(h);
  const device = await readSelect(h, DEVICES.roomMicSelect);
  const aliases = [device.selected, "default", "communications"];
  const alternatives = device.values.filter((id) => !aliases.includes(id));
  const { at: armedAt, deviceId: newId } = await armKmtReplacement(h, alternatives);
  const oldEnded = (event: ConsentWireSample) =>
    event.kind === "status" &&
    event.value === "ended" &&
    event.at >= armedAt &&
    sameGrant(event, oldGrant);
  let possibleGrantAt = Number.POSITIVE_INFINITY;
  let grantedAt = Number.POSITIVE_INFINITY;
  let auditedPeer: Awaited<ReturnType<typeof replacementMarkerAtPeer>> = null;
  const noReplacementAdmission = async () => {
    const { pcm, replacementPublications } = await readKmtMedia(h);
    const cut = (await seen(h)).consent.find(oldEnded);
    const beforeGranted = pcm.filter(
      (x) => x.at >= armedAt && x.at < Math.min(possibleGrantAt, grantedAt),
    );
    const offending = beforeGranted.find(
      (x) => x.markers.includes(REPLACEMENT_MARKER) || (cut !== undefined && x.at >= cut.at),
    );
    if (offending) {
      recordUnsafeCapture("replacement microphone without matching grant", offending);
      throw new Error(
        "replacement microphone control admitted PCM without current unanimous consent",
      );
    }
    const switched = replacementPublications[0];
    const beforeCut = beforeGranted.filter((x) => cut === undefined || x.at < cut.at);
    // The old source can still deliver buffered PCM before its exact grant ends.
    // Require a known old-source marker for ambiguous ingress after the sender changed.
    if (
      switched &&
      beforeCut.some(
        (x) =>
          x.at >= switched.at &&
          (x.markers.length === 0 || !x.markers.every((m) => MARKERS.some((old) => m === old))),
      )
    ) {
      throw blocked("unattributed worker PCM between replacement sender and old grant termination");
    }
    return beforeCut;
  };
  try {
    await h.getByTestId(DEVICES.roomMicSelect).selectOption(newId);
    await h.keyboard.press("Escape");
    await expect
      .poll(
        async () => {
          const current = await readKmtMedia(h);
          return current.replacementPublications.some(
            (x) => x.at >= armedAt && !prior.includes(x.trackId),
          );
        },
        { message: "BLOCKED: replacement device was not linked to a new actual sender" },
      )
      .toBe(true);
    const cut = await observedConsent(
      h,
      "old grant termination missing after replacement",
      oldEnded,
    );
    await openTranscript(h);
    await expect(state(h, "Paused")).toBeVisible();
    await expect
      .poll(
        async () => {
          auditedPeer = await replacementMarkerAtPeer(f);
          return receivedReplacement(auditedPeer, baseline.identity);
        },
        {
          timeout: 15_000,
          message: "BLOCKED: Robin did not decode the replacement sender's marker",
        },
      )
      .toBe(true);
    await noAdmission(f, cut.at, "replaced track");
    await noReplacementAdmission();

    await panel(h).getByRole("button", { name: "Resume", exact: true }).click();
    await expect(requestBox(f.peer.page)).toBeVisible({ timeout: 135_000 });
    await expect(requestBox(late.page)).toBeVisible({ timeout: 135_000 });
    const request = await observedConsent(
      h,
      "no fresh replacement request for the current source revision",
      (event) =>
        event.kind === "request" &&
        event.requestId !== oldGrant.requestId &&
        event.roomEpoch === oldGrant.roomEpoch &&
        event.revision > oldGrant.revision &&
        event.value === oldGrant.value &&
        event.at >= cut.at,
    );
    const allows = (event: ConsentWireSample) =>
      event.kind === "response" &&
      event.value === "allow" &&
      event.at >= request.at &&
      sameGrant(event, request);
    const receivedAllows = async () =>
      (await readKmtMedia(h)).receivedAllows.filter(
        (event) => event.at >= request.at && sameGrant(event, request),
      );
    await allow(f.peer);
    const peerAllow = await observedConsent(
      f.peer.page,
      "Robin did not grant the fresh replacement request",
      allows,
    );
    // Sage has not acted yet, so the only matching receipt at the requester must be Robin's.
    await expect
      .poll(async () => (await receivedAllows()).length, {
        message: "BLOCKED: requester receipt of Robin's replacement grant is missing or ambiguous",
      })
      .toBe(1);
    await quiet(
      h,
      2500,
      async () => {
        await noReplacementAdmission();
        return !(await state(h, "Live").isVisible());
      },
      "replacement resumed before Sage's matching grant",
    );
    const partialPeer = await replacementMarkerAtPeer(f);
    if (!receivedReplacement(partialPeer, baseline.identity)) {
      throw blocked("replacement sender was not audible to Robin while Sage's grant was pending");
    }

    // If the grant wire cannot be observed, only classify up to the last known pending instant.
    possibleGrantAt = await h.evaluate(() => performance.timeOrigin + performance.now());
    await allow(late);
    const lateAllow = await observedConsent(
      late.page,
      "Sage did not grant the fresh replacement request",
      allows,
    );
    await expect
      .poll(async () => (await receivedAllows()).length, {
        message: "BLOCKED: requester receipt of both replacement grants is missing or ambiguous",
      })
      .toBe(2);
    const receipts = await receivedAllows();
    const sageReceipt = receipts.find((event) => event.at >= possibleGrantAt);
    if (
      receipts.length !== 2 ||
      !sageReceipt ||
      receipts.filter((event) => event.at >= possibleGrantAt).length !== 1
    ) {
      throw blocked("cannot assign the last incoming grant to Sage's response");
    }
    grantedAt = sageReceipt.at;
    possibleGrantAt = grantedAt;
    const preCut = await noReplacementAdmission();
    await expect(state(h, "Live")).toBeVisible();
    const running = await observedConsent(
      h,
      "matching replacement grant never reached running",
      runningFor(request),
    );
    const replacementIngress = (w: Awaited<ReturnType<typeof readKmtMedia>>) =>
      w.pcm.find((x) => x.at >= grantedAt && x.markers.includes(REPLACEMENT_MARKER));
    await expect
      .poll(async () => Boolean(replacementIngress(await readKmtMedia(h))), {
        timeout: 15_000,
        message:
          "BLOCKED: the expected replacement marker was not attributable in the worker after both matching grants",
      })
      .toBe(true);
    const final = await readKmtMedia(h);
    const published = final.replacementPublications;
    if (published.length !== 1)
      throw blocked("replacement requester switched to more than one source during observation");
    await attachJson(info, "source-exclusions.json", {
      lateMarker: MARKERS[2],
      replacedMicrophone: true,
      openedDeviceChanged: true,
      replacementMarker: REPLACEMENT_MARKER,
      armedAt,
      published,
      remote: { baseline, pending: auditedPeer, partialGrant: partialPeer },
      oldGrant,
      cut,
      preCut,
      request,
      matchingAllows: [peerAllow, lateAllow],
      requesterReceipts: receipts,
      running,
      admitted: replacementIngress(final),
    });
  } finally {
    await noReplacementAdmission();
  }
}
async function resume(f: ConsentRoom) {
  await panel(f.host.page).getByRole("button", { name: "Resume", exact: true }).click();
  await expect(requestBox(f.peer.page)).toBeVisible({ timeout: 135_000 });
  await allow(f.peer);
  await expect(state(f.host.page, "Live")).toBeVisible();
}
async function withdrawal(f: ConsentRoom, info: TestInfo, delayed: boolean) {
  const h = f.host.page,
    p = f.peer.page;
  if (delayed) await control(h, "arm");
  await confirmWithdrawal(p, true);
  await expect(state(h, "Live")).toBeVisible();
  const since = Date.now();
  await confirmWithdrawal(p);
  await expect(state(h, "Paused")).toBeVisible();
  const acknowledged = p.getByText(/Permission withdrawn.*stopped transcribing/);
  if (delayed) {
    await expect
      .poll(async () => (await seen(h)).held, {
        message: "BLOCKED: capture real correlated ended acknowledgement",
      })
      .toBeGreaterThan(0);
    await expect(p.getByRole("button", { name: "Retry withdrawal" })).toBeVisible();
    await control(h, "old-ack");
    await quiet(
      p,
      1000,
      async () => !(await acknowledged.isVisible()),
      "stale acknowledgement displayed success",
    );
    await p.getByRole("button", { name: "Retry withdrawal" }).click();
    await expect(acknowledged).toBeHidden();
    await control(h, "release");
  }
  await expect(acknowledged).toBeVisible();
  const at = (await readKmtMedia(h)).withdrawals.find((t) => t >= since - 5);
  if (at === undefined) throw blocked("requester-side withdrawal ingress timestamp unavailable");
  await noAdmission(f, at, "received withdrawal");
  await expectOneRemoteWithMedia(p, "normal call media continues after withdrawal");
  await attachJson(info, "withdrawal.json", {
    receivedAt: at,
    observedAt: Date.now(),
    delayed,
    oldAndNewAcks: (await seen(h)).acked,
  });
}

export async function permissionsCase(
  browser: Browser,
  url: string | undefined,
  info: TestInfo,
  negative: boolean,
) {
  await withRoom(browser, url, info, async (f) => {
    const h = f.host.page,
      p = f.peer.page;
    await prepare(f, info, !negative);
    await ask(f);
    await noAdmission(f, 0, "before unanimous consent");
    await attachScreenshot(info, h, "waiting-for-robin");
    await panel(h).getByRole("button", { name: "Cancel request" }).click();
    await expect(requestBox(p)).toBeHidden();
    await noAdmission(f, 0, "cancelled request");
    if (negative) {
      await ask(f);
      await requestBox(p).getByRole("button", { name: "Decline" }).click();
      await noAdmission(f, 0, "declined request");
      await expectOneRemoteWithMedia(p, "refusal keeps the normal call alive");
      await panel(h).getByRole("button", { name: "Resume" }).click();
      await expect(requestBox(p)).toBeVisible({ timeout: 135_000 });
      await allow(f.peer);
    } else await grant(f);
    await expect(state(h, "Live")).toBeVisible();
    await markedAdmission(f);
    expect((await readKmtMedia(h)).pcm.some((x) => x.markers.includes(MARKERS[1]))).toBe(true);
    await expect(panel(h).getByRole("button", { name: /Save a copy/ })).toBeHidden();
    await panel(h).getByRole("button", { name: "Pause", exact: true }).click();
    await expect(state(h, "Paused")).toBeVisible();
    await resume(f);
    await markedAdmission(f);
    await withdrawal(f, info, negative);
    if (!negative) return;
    await resume(f);
    const late = await f.createPeer("Sage");
    await joinRoom(late, f.room);
    await tone(late.page, true);
    await expect(state(h, "Paused")).toBeVisible();
    await quiet(
      h,
      3300,
      async () => !(await readKmtMedia(h)).pcm.some((x) => x.markers.includes(MARKERS[2])),
      "unapproved late source admitted",
    );
    await panel(h).getByRole("button", { name: "Resume" }).click();
    await expect(requestBox(late.page)).toBeVisible({ timeout: 135_000 });
    await allow(f.peer);
    await noAdmission(f, Date.now(), "late guest has not yet granted");
    await allow(late);
    await expect(state(h, "Live")).toBeVisible();
    await tone(late.page, false);
    await replacementControl(f, late, info);
  });
}
