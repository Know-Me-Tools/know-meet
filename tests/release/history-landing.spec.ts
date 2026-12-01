import { createHash } from "node:crypto";
import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { attachJson } from "./src/evidence.ts";
import { ledger, quote, seedHistory } from "./src/history-catalog-fixture.ts";
import { catalogSql } from "./src/history-catalog-sql.ts";
import { withStorageProfile } from "./src/history-catalog-storage.ts";
import {
  assertUnretained,
  checkPhysicalHistory,
  clipIdentity,
  durableLines,
  fillFirstBrowsePage,
  finishLandingRecording,
  guestOwner,
  seedLandingLegacy,
  standalone,
  startLandingRecording,
} from "./src/history-landing-fixture.ts";
import { emitSpeech } from "./src/history-live-input.ts";
import {
  leaveHistoryRoom,
  save,
  settled,
  transcribe,
  unsafe,
  withRoom,
} from "./src/history-live-room.ts";
import { reader, row, search, section } from "./src/history-ui-reader.ts";
import { panel } from "./src/kmt-flow.ts";
import { recordedFileBytes } from "./src/rc-outcomes-browser.ts";
import { blocked } from "./src/release-env.ts";
import { observePlayer } from "./src/wc-recording.ts";
import { RECORDING } from "./src/wc-test-ids.ts";

const scan = (page: Page) => page.getByRole("textbox", { name: "Search History", exact: true });
const result = (page: Page) => page.getByRole("region", { name: "Search results" });
const scopeRow = (page: Page, id: string) => page.locator(`[data-history-id="${id}"]`);
const marker = "amber ledger";

async function hitIdentity(page: Page, source: string, line: string, offset: number) {
  const current = reader(page).locator("mark[data-current]");
  await expect(current).toHaveText(marker, { ignoreCase: true });
  await expect(current.locator("xpath=ancestor::*[@data-history-segment]")).toHaveAttribute(
    "data-history-segment",
    `${source}/${line}`,
  );
  const anchor = decodeURIComponent(new URL(page.url()).hash);
  expect(anchor).toContain(`"sourceId":"${source}/${line}"`);
  expect(anchor).toContain(`"offset":${offset}`);
}

test("H-16 @history-workspace save, cold History search and direct sources, plus actual phone History", async ({
  baseURL,
}, info) => {
  test.setTimeout(900_000);
  await withRoom(
    baseURL,
    info,
    async (room) => {
      const { a, b, c } = room;
      const admitted = await room.proof(a, "h16-owner-occurrence");
      const owner = await guestOwner(a.page);
      await transcribe(room, true, info);
      await startLandingRecording(room);
      await emitSpeech(a.page, "amber", info);
      await settled(a.page, /^\s*amber ledger\b/i);
      await emitSpeech(a.page, "return", info);
      await settled(a.page, /return the amber ledger/i);
      expect(await durableLines(a.page, owner, admitted.id)).toEqual([]);
      await save(a.page);
      await expect
        .poll(async () =>
          (await durableLines(a.page, owner, admitted.id)).map((r) => r[2]).join(" "),
        )
        .toMatch(/return the amber ledger/i);
      const retained = await durableLines(a.page, owner, admitted.id);
      const first = retained.find((r) => /^\s*amber ledger\b/i.test(r[2] ?? ""));
      const second = retained.find((r) => /return the amber ledger/i.test(r[2] ?? ""));
      if (!first?.[0] || !first[1] || !second?.[0] || !second[1] || !second[2])
        throw blocked("both retained occurrences of the source phrase are required");
      expect(first[0]).toBe(second[0]);
      expect(first[1]).not.toBe(second[1]);
      const offset = second[2].toLowerCase().indexOf(marker);
      expect(offset).toBeGreaterThanOrEqual(0);
      const recording = await finishLandingRecording(a.page, admitted.id, info);
      await checkPhysicalHistory(info, baseURL, room, admitted.id);

      for (const person of [a, b, c]) await leaveHistoryRoom(person.page);
      const { page } = await room.cold(a.name);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/history");
      await expect(row(page, admitted.id)).toBeVisible();
      expect(await guestOwner(page)).toBe(owner);
      expect(await durableLines(page, owner, admitted.id)).toEqual(retained);
      const [clip] = await clipIdentity(page, admitted.id);
      if (!clip?.[0] || !clip[1]) throw blocked("cold OPFS clip identity is missing");
      const coldBytes = Buffer.from(await recordedFileBytes(page, clip[1]));
      expect(clip).toEqual(recording.clip);
      expect(createHash("sha256").update(coldBytes).digest("hex")).toBe(recording.sha256);
      const action = scopeRow(page, admitted.id).getByTestId("km-history-open-transcript");
      await expect(action).toHaveAccessibleName(/^Open transcript for /);
      await action.click();
      await expect(section(page, "Transcript")).toHaveAttribute("aria-selected", "true");
      await expect(reader(page)).toContainText(/return the amber ledger/i);
      await expect(reader(page).locator("[data-history-segment]")).toContainText([
        /amber ledger/i,
        /return the amber ledger/i,
      ]);
      await page.goBack();
      await expect(action).toBeFocused();

      const recordingAction = scopeRow(page, admitted.id).getByTestId("km-history-open-recording");
      await expect(recordingAction).toHaveAccessibleName(/^Open recording for /);
      await recordingAction.click();
      await expect(page).toHaveURL(
        (url) => url.pathname === "/recordings" && url.hash === `#recording:${clip[0]}`,
      );
      await expect(page.getByTestId(RECORDING.player)).toBeVisible();
      expect(await observePlayer(page)).toMatchObject({ paused: true, currentTime: 0 });
      await page.getByTestId(RECORDING.play).click();
      await expect.poll(async () => (await observePlayer(page)).currentTime).toBeGreaterThan(0);
      await page.goBack();
      await expect(recordingAction).toBeFocused();

      const standaloneRow = scopeRow(page, standalone.id);
      await expect(standaloneRow).toContainText("Standalone transcript");
      await standaloneRow.getByTestId("km-history-open-transcript").click();
      expect(decodeURIComponent(new URL(page.url()).hash)).toContain(`transcript:${standalone.id}`);
      await expect(reader(page)).toContainText("standalone solstice");
      expect(
        await catalogSql(
          page,
          `SELECT occurrence_id::text FROM history_transcript
      WHERE id=${quote(standalone.id)} AND owner=${quote(owner)}`,
        ),
      ).toEqual([[""]]);
      await page.goBack();

      await fillFirstBrowsePage(page, owner, admitted.id);
      await page.reload();
      const browse = page.locator("#hw-browse-scroll");
      await expect(browse.getByTestId("km-history-entry")).toHaveCount(50);
      await expect(row(page, admitted.id)).toHaveCount(0);
      const visibleLast = browse.getByTestId("km-history-entry-open").last();
      await visibleLast.scrollIntoViewIfNeeded();
      await scan(page).focus();
      const browseTop = await browse.evaluate((el) => el.scrollTop);
      await search(page, marker);
      const results = result(page);
      const firstHit = results.getByRole("button", { name: /Transcript.*amber ledger/i });
      await expect(firstHit).toHaveCount(2);
      const chosen = results.getByRole("button", { name: /Transcript.*return the amber ledger/i });
      await expect(chosen).toHaveCount(1);
      await chosen.click();
      await hitIdentity(page, second[0], second[1], offset);
      await page.goBack();
      await expect(chosen).toBeFocused();
      await expect(scan(page)).toHaveValue(marker);
      await page
        .getByRole("complementary", { name: "Meeting history", exact: true })
        .getByRole("button", { name: "Clear search", exact: true })
        .click();
      await expect(scan(page)).toBeFocused();
      expect(
        Math.abs((await browse.evaluate((el) => el.scrollTop)) - browseTop),
      ).toBeLessThanOrEqual(1);

      const transcriptFilter = page
        .locator(".hw-chips")
        .getByRole("button", { name: "Transcript", exact: true });
      await transcriptFilter.click();
      await search(page, marker);
      await chosen.scrollIntoViewIfNeeded();
      const listTop = await page.locator("#hw-reader-scroll").evaluate((el) => el.scrollTop);
      await chosen.click();
      await hitIdentity(page, second[0], second[1], offset);
      await page.goBack();
      await expect(chosen).toBeFocused();
      await expect(transcriptFilter).toHaveAttribute("aria-pressed", "true");
      await expect(scan(page)).toHaveValue(marker);
      expect(
        Math.abs(
          (await page.locator("#hw-reader-scroll").evaluate((el) => el.scrollTop)) - listTop,
        ),
      ).toBeLessThanOrEqual(1);
      await attachJson(info, "h16-cold-exact-passage.json", {
        occurrence: admitted.id,
        retained,
        sourceId: second[0],
        segmentId: second[1],
        offset,
        selectedKnownSource: true,
        browseBefore: 50,
        restoredQueryFilterFocusPosition: true,
        sameOwnerAfterCold: true,
        standaloneId: standalone.id,
        coldClip: clip,
      });

      const other = await room.cold(b.name);
      await other.page.goto("/history");
      const otherOwner = await guestOwner(other.page);
      expect(otherOwner).not.toBe(owner);
      expect(
        await catalogSql(
          other.page,
          `SELECT id FROM history_transcript
      WHERE occurrence_id=${quote(admitted.id)} OR id=${quote(standalone.id)}`,
          undefined,
          true,
        ),
      ).toEqual([]);
      expect(
        await catalogSql(
          other.page,
          `SELECT id FROM meeting_session
      WHERE id=${quote(admitted.id)}`,
          undefined,
          true,
        ),
      ).toEqual([]);
      await search(other.page, marker);
      await expect(result(other.page).getByRole("heading", { name: "No results" })).toBeVisible();
      await expect(result(other.page).locator(".hw-hit")).toHaveCount(0);
      await expect(scopeRow(other.page, admitted.id)).toHaveCount(0);
      await expect(scopeRow(other.page, standalone.id)).toHaveCount(0);
      await other.page.goto(`/history#meeting:${admitted.id}/transcript`);
      await expect(other.page.getByRole("heading", { name: "Entry unavailable" })).toBeVisible();
      await expect(other.page.locator("[data-history-segment]")).toHaveCount(0);
    },
    async (requester) => {
      await seedLandingLegacy(requester.page, info);
    },
  );
});

declare global {
  interface Window {
    historyProvisionalSamples?: Set<string>;
  }
}

async function captureOnly(baseURL: string | undefined, info: TestInfo) {
  await withRoom(baseURL, info, async (room) => {
    const { a, b, c } = room;
    const admitted = await room.proof(a, "h16-capture-only");
    const owner = await guestOwner(a.page);
    await transcribe(room, false, info);
    await a.page.evaluate(() => {
      const samples = new Set<string>();
      window.historyProvisionalSamples = samples;
      new MutationObserver(() => {
        for (const item of document.querySelectorAll("[data-provisional]")) {
          const text = item.textContent?.trim();
          if (text && /silver|compass/i.test(text)) samples.add(text);
        }
      }).observe(document, {
        childList: true,
        characterData: true,
        attributes: true,
        subtree: true,
      });
    });
    await emitSpeech(a.page, "ephemeral", info);
    await settled(a.page, /silver compass/i);
    const provisional = await a.page.evaluate(() => {
      if (!window.historyProvisionalSamples) throw Error("Provisional History observer is missing");
      return [...window.historyProvisionalSamples];
    });
    if (!provisional.length)
      throw blocked("no actual provisional marker was visible before settlement");
    await expect(
      panel(a.page).getByRole("button", { name: "Save a copy in this browser" }),
    ).toHaveCount(0);
    for (const peer of [a, b, c]) await leaveHistoryRoom(peer.page);
    const { page } = await room.cold(a.name);
    await page.goto("/history");
    await expect(row(page, admitted.id)).toBeVisible();
    await assertUnretained(page, owner, [...provisional, "silver compass"], admitted.id, info);
    await expect(scopeRow(page, admitted.id).getByTestId("km-history-open-transcript")).toHaveCount(
      0,
    );
    for (const token of new Set([...provisional, "silver compass"])) {
      await search(page, token);
      if (await result(page).locator(".hw-hit").count())
        await unsafe("capture-only or provisional History words were searchable after cold reopen");
      await expect(result(page).getByRole("heading", { name: "No results" })).toBeVisible();
    }
  });
}

test("H-16 @history-control exclude capture-only and provisional words, missing clips and partial catalog claims", async ({
  baseURL,
  page,
}, info) => {
  test.setTimeout(900_000);
  await captureOnly(baseURL, info);
  await seedHistory(page);
  await catalogSql(
    page,
    `DELETE FROM meeting_recording_link WHERE recording_id=${quote(ledger.clip)}`,
  );
  await page.reload();
  await expect(row(page, ledger.one)).toBeVisible();
  await expect(scopeRow(page, ledger.one).getByTestId("km-history-open-recording")).toHaveCount(0);
  await expect(page.getByTestId(RECORDING.player)).toHaveCount(0);
  await row(page, ledger.one).click();
  await section(page, "Recording").click();
  await expect(page.getByText("Recording file is missing from this device")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open in Recordings" })).toHaveCount(0);
  await withStorageProfile(baseURL, async (available) => {
    const writer = await seedLandingLegacy(available, info, true);
    if (!writer) throw blocked("the released legacy writer did not hold the pending catalog");
    try {
      await search(available, "noownedmatch");
      await expect(
        result(available).getByRole("heading", { name: "No matches in available History" }),
      ).toBeVisible();
      await expect(result(available).locator(".hw-hit")).toHaveCount(0);
      await search(available, "standalone solstice");
      await result(available)
        .getByRole("button", { name: /standalone solstice/i })
        .click();
      expect(decodeURIComponent(new URL(available.url()).hash)).toContain(
        `transcript:${standalone.id}`,
      );
      await expect(reader(available)).toContainText("standalone solstice");
      await attachJson(info, "h16-partial-scope.json", { pending: true, originalReadable: true });
    } finally {
      await writer.close();
    }
  });
});
