import { createHash } from "node:crypto";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { fixtureId, ledger } from "./history-catalog-fixture.ts";
import { installReleasedWriter, prepareReleasedOwner } from "./history-catalog-released.ts";
import { catalogState, reopenAfterLeaderExit } from "./history-catalog-reopen.ts";
import { catalogSql, openLegacyObserver, releasedGroup } from "./history-catalog-sql.ts";
import { awaitDurableStage, observeDurableStage } from "./history-catalog-stage.ts";
import { literal, type Room, unsafe } from "./history-live-room.ts";
import { leave } from "./meeting-flow.ts";
import { withPhysicalPhone } from "./mr-consent-phone.ts";
import { recordedFileBytes } from "./rc-outcomes-browser.ts";
import { blocked } from "./release-env.ts";
import { answerConsent, expectIndicator, requestRecording, stopRecording } from "./wc-recording.ts";
import { joinRoom, participantInContext } from "./wc-room.ts";
import { readTaps } from "./wc-taps.ts";
import { RECORDING } from "./wc-test-ids.ts";

export const standalone = {
  id: fixtureId(480),
  label: "Original words",
  savedAt: new Date(Date.UTC(2024, 5, 1, 12)).toISOString(),
  incomplete: true,
};
export const standaloneSource = [
  {
    id: 31,
    startMs: 1000,
    endMs: 2000,
    speaker: "Ada",
    text: "standalone solstice",
    gap: false,
  },
];

export async function seedLandingLegacy(page: Page, info: TestInfo, pending = false) {
  await prepareReleasedOwner(page, ledger.owner);
  const release = await installReleasedWriter(page.context());
  const writerPage = await page.context().newPage();
  const old = await release.releasedPage(writerPage);
  await old.save(ledger.owner, standalone, standaloneSource);
  expect(await old.readLines(ledger.owner, standalone.id)).toEqual(standaloneSource);
  await observeDurableStage(page);
  await page.goto("/history");
  await awaitDurableStage(page, info, "h16-original-source");
  if (pending) return writerPage;
  await writerPage.close();
  await reopenAfterLeaderExit(page);
  await expect.poll(() => catalogState(page), { timeout: 60_000 }).toEqual([["clean"]]);
  expect(
    await catalogSql(
      page,
      `SELECT occurrence_id::text,provenance
    FROM history_transcript WHERE owner=${literal(ledger.owner)} AND id=${literal(standalone.id)}`,
    ),
  ).toEqual([["", "legacy"]]);
  return null;
}

export async function guestOwner(page: Page) {
  const owner = await page.evaluate(() => localStorage.getItem("km-transcript-local-guest-v1"));
  if (!owner) throw blocked("no observed guest owner in the current synthetic profile");
  return owner;
}

export const durableLines = (page: Page, owner: string, occurrence: string) =>
  catalogSql(
    page,
    `SELECT t.id,s.id,s.text FROM history_transcript t
    JOIN history_segment s ON (s.owner,s.entry_id)=(t.owner,t.id)
    WHERE t.owner=${literal(owner)} AND t.occurrence_id=${literal(occurrence)} AND NOT s.gap
    ORDER BY s.start_ms,s.id`,
    undefined,
    true,
  );

export async function assertUnretained(
  page: Page,
  owner: string,
  words: readonly string[],
  occurrence: string,
  info: TestInfo,
) {
  const allForOwner = await catalogSql(
    page,
    `SELECT text FROM history_segment WHERE owner=${literal(owner)}`,
    undefined,
    true,
  );
  const close = await openLegacyObserver(page);
  try {
    const table = await catalogSql(page, "SELECT to_regclass('speech_lines')::text", releasedGroup);
    const source = table[0]?.[0]
      ? await catalogSql(
          page,
          `SELECT text FROM speech_lines WHERE owner=${literal(owner)}`,
          releasedGroup,
          true,
        )
      : [];
    const leaked = words.some((word) =>
      [...allForOwner, ...source].some(([text]) =>
        text?.toLowerCase().includes(word.toLowerCase()),
      ),
    );
    if (leaked) await unsafe("an unretained History marker reached a durable store");
    expect(await durableLines(page, owner, occurrence)).toEqual([]);
    await attachJson(info, "h16-cold-retention-control.json", {
      markerCount: words.length,
      catalogLines: allForOwner.length,
      legacyLines: source.length,
      leaked,
    });
  } finally {
    await close();
  }
}

export async function fillFirstBrowsePage(page: Page, owner: string, occurrence: string) {
  const truth = await catalogSql(
    page,
    `SELECT joined_at FROM meeting_session WHERE owner=${literal(owner)} AND id=${literal(occurrence)}`,
  );
  const stamp = Number(truth[0]?.[0]);
  expect(Number.isSafeInteger(stamp) && stamp > 0).toBe(true);
  const inserted = Array.from({ length: 51 }, (_, i) => {
    const start = stamp + (i + 1) * 60_000;
    return `(${literal(fixtureId(1600 + i))},'km-abc-def','Reference browse row ${i + 1}',
      ${start},${start + 40_000},'left',${literal(owner)},true)`;
  });
  await catalogSql(
    page,
    `INSERT INTO meeting_session
    (id,room_code,title,joined_at,left_at,end_reason,owner,guest) VALUES ${inserted.join(",")}`,
  );
}

export async function startLandingRecording(room: Room) {
  const host = room.a.page;
  const initial = (await readTaps(host)).recorder.started;
  await requestRecording(host);
  for (const peer of [room.b, room.c]) {
    if ((await readTaps(host)).recorder.started !== initial)
      await unsafe("History landing clip encoder started before recording consent");
    await answerConsent(peer.page, true);
  }
  await expectIndicator(host, true, "consented landing fixture clip");
  await expect.poll(async () => (await readTaps(host)).recorder.started).toBe(initial + 1);
}

export const clipIdentity = (page: Page, occurrence: string) =>
  catalogSql(
    page,
    `SELECT r.id,r.file_name,r.end_reason FROM recording r
     JOIN meeting_recording_link l ON r.id=l.recording_id
     WHERE l.meeting_id=${literal(occurrence)} ORDER BY r.started_at`,
    undefined,
    true,
  );

export async function finishLandingRecording(page: Page, occurrence: string, info: TestInfo) {
  await stopRecording(page);
  await expect
    .poll(async () => (await clipIdentity(page, occurrence)).map((row) => row[2]))
    .toEqual(["stopped"]);
  const [clip] = await clipIdentity(page, occurrence);
  const file = clip?.[1];
  if (!file) throw blocked("landing clip was never finalized in OPFS");
  const bytes = Buffer.from(await recordedFileBytes(page, file));
  expect(bytes.byteLength).toBeGreaterThan(0);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await attachJson(info, "h16-landing-finalized-clip.json", { clip, sha256, bytes: bytes.length });
  return { clip, sha256 };
}

export async function checkPhysicalHistory(
  info: TestInfo,
  baseURL: string | undefined,
  room: Room,
  desktopOccurrence: string,
) {
  await withPhysicalPhone(info, baseURL, { scenario: "H-16", control: false }, async (device) => {
    device.mark("meeting join");
    const guest = await participantInContext(device.context, "History handset");
    try {
      await joinRoom(guest, room.code, { mic: false, camera: false });
      await leave(guest.page);
      await expect(guest.page.getByRole("button", { name: "Rejoin", exact: true })).toBeVisible();
      device.mark("History");
      await guest.page.goto("/history");
      const occurrence = guest.page
        .getByTestId("km-history-entry")
        .filter({ hasText: room.code })
        .filter({ visible: true });
      await expect(occurrence).toHaveCount(1);
      const handsetOccurrence = await occurrence.getAttribute("data-history-id");
      expect(handsetOccurrence).toBeTruthy();
      expect(handsetOccurrence).not.toBe(desktopOccurrence);
      const phoneOwner = await guestOwner(guest.page);
      expect(phoneOwner).not.toBe(await guestOwner(room.a.page));
      expect(
        await catalogSql(
          guest.page,
          `SELECT id FROM meeting_session
        WHERE owner=${literal(phoneOwner)} AND room_code=${literal(room.code)} AND left_at IS NOT NULL`,
        ),
      ).toEqual([[handsetOccurrence]]);
      await occurrence.getByTestId("km-history-entry-open").click();
      await expect(guest.page.locator(".hw-entry-heading")).toContainText(room.code);
      await guest.page.getByRole("button", { name: "Back to History", exact: true }).click();
      await expect(occurrence).toBeVisible();
      const input = guest.page.getByRole("textbox", { name: "Search History", exact: true });
      await input.fill("amber ledger");
      await input.press("Enter");
      await expect(guest.page.getByRole("heading", { name: "No results" })).toBeVisible();
      await expect(guest.page.locator(".hw-hit")).toHaveCount(0);
      await expect(guest.page.getByTestId(RECORDING.player)).toHaveCount(0);
      await attachJson(info, "h16-physical-history.json", {
        model: device.model,
        os: device.os,
        browser: device.browser,
        origin: device.baseURL,
        handsetOccurrence,
        differentOwner: true,
        openedAndReturned: true,
        desktopMarkerAbsent: true,
      });
    } finally {
      await guest.page.close();
    }
  });
}
