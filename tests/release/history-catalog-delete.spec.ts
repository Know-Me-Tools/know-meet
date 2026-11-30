import { expect, type Page, test } from "@playwright/test";
import {
  importedDeletionProfile,
  legacyDeletionSnapshot,
} from "./src/history-catalog-deletion-profile";
import { clipDigest, historySql, ledger, quote } from "./src/history-catalog-fixture";

const owner = quote(ledger.owner);
const row = (p: Page, title: string) =>
  p.getByTestId("km-history-entry-open").filter({ hasText: title });
async function prompt(p: Page, title: string | null) {
  if (title === null) {
    const drawer = p.getByRole("dialog", { name: "Saved on this device" });
    if (!(await drawer.isVisible())) {
      await p
        .getByRole("button", { name: /Saved on this device/ })
        .filter({ visible: true })
        .click();
    }
    await drawer.getByRole("button", { name: "Delete all history", exact: true }).click();
  } else {
    await row(p, title).click();
    await p.getByRole("tab", { name: "Details" }).click();
    await p.getByTestId("km-history-delete").click();
  }
  return p.getByRole("alertdialog");
}
async function snapshot(p: Page, scope = String(ledger.owner)) {
  const who = quote(scope);
  return historySql(
    p,
    `SELECT v FROM (
    SELECT 'meeting:'||row_to_json(m)::text v FROM meeting_session m WHERE owner=${who}
    UNION ALL SELECT 'entry:'||row_to_json(t)::text FROM history_transcript t WHERE owner=${who}
    UNION ALL SELECT 'line:'||row_to_json(s)::text FROM history_segment s WHERE owner=${who}
    UNION ALL SELECT 'chat:'||row_to_json(c)::text FROM chat_message c JOIN meeting_session m ON m.id=c.meeting_id WHERE m.owner=${who}
    UNION ALL SELECT 'link:'||row_to_json(l)::text FROM meeting_recording_link l JOIN meeting_session m ON m.id=l.meeting_id WHERE m.owner=${who}
    ) a ORDER BY v`,
  );
}
async function expire(p: Page, title: string | null) {
  const box = await prompt(p, title);
  const before = Date.now();
  await box.getByTestId("km-history-delete-confirm").click();
  await expect(box).toBeHidden();
  await expect(p.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  const expected = title
    ? `kind='transcript' AND id=${quote(ledger.standalone)} AND NOT bulk`
    : "bulk";
  const [[raw] = []] = await historySql(
    p,
    `SELECT DISTINCT expires_at FROM history_hidden_group WHERE owner=${owner} AND ${expected} AND NOT purged`,
  );
  const after = Date.now(),
    deadline = Number(raw);
  expect(deadline).toBeGreaterThanOrEqual(before + 7000);
  expect(deadline).toBeLessThanOrEqual(after + 7000);
  await new Promise((r) => setTimeout(r, Math.max(0, deadline - Date.now()) + 50));
  await p.reload();
  await expect(p.getByRole("button", { name: "Undo", exact: true })).toHaveCount(0);
  await expect
    .poll(
      () =>
        historySql(
          p,
          `SELECT count(*) FROM history_hidden_group WHERE owner=${owner} AND NOT purged`,
        ),
      { timeout: 20_000 },
    )
    .toEqual([["0"]]);
}
test("H-7 @history-workspace restores identifiers and payloads on Undo and purges owned rows at seven seconds", async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(900_000);
  await importedDeletionProfile(page, info, "entry-delete");
  const legacy = await legacyDeletionSnapshot(page);
  expect(legacy.map((r) => [r[0], r[1], r[8]])).toEqual(
    ledger.words.map((w) => [ledger.otherOwner, ledger.otherTranscript, `foreigncanary ${w.id}`]),
  );
  const foreign = await snapshot(page, ledger.otherOwner),
    original = await snapshot(page),
    hash = await clipDigest(page);
  const other = await page.context().newPage();
  await other.goto("/history");
  for (const title of ["Original words", null]) {
    const dialog = await prompt(page, title);
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    expect(await snapshot(page)).toEqual(original);
    const confirm = await prompt(page, title);
    await confirm.getByTestId("km-history-delete-confirm").click();
    await expect(
      page.getByRole("status").filter({
        hasText: title
          ? "Transcript deleted from this browser."
          : "History deleted from this browser.",
      }),
    ).toBeVisible();
    await expect(row(other, "Original words")).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        document.activeElement?.matches('[data-testid="km-history-entry-open"],h1,h2'),
      ),
    ).toBe(true);
    await other.reload();
    await expect(
      other.getByRole("status").filter({
        hasText: title
          ? "Transcript deleted from this browser."
          : "History deleted from this browser.",
      }),
    ).toBeVisible();
    await other.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(row(page, "Original words")).toBeVisible();
    expect(await snapshot(page)).toEqual(original);
  }
  await other.close();
  await expire(page, "Original words");
  expect(
    await historySql(
      page,
      `SELECT id FROM history_transcript WHERE owner=${owner} AND id=${quote(ledger.standalone)}`,
    ),
  ).toEqual([]);
  await expire(page, null);
  expect(await snapshot(page)).toEqual([]);
  expect(await snapshot(page, ledger.otherOwner)).toEqual(foreign);
  expect(await legacyDeletionSnapshot(page)).toEqual(legacy);
  if (!baseURL) throw Error("BLOCKED: packaged origin missing");
  const bulkCopy = await browser.newContext({ baseURL });
  try {
    const bulkPage = await bulkCopy.newPage();
    await importedDeletionProfile(bulkPage, info, "bulk-delete");
    const source = await legacyDeletionSnapshot(bulkPage),
      media = await clipDigest(bulkPage);
    await expect(row(bulkPage, "Original words")).toBeVisible();
    await expire(bulkPage, null);
    expect(await snapshot(bulkPage)).toEqual([]);
    expect(await legacyDeletionSnapshot(bulkPage)).toEqual(source);
    expect(await clipDigest(bulkPage)).toBe(media);
  } finally {
    await bulkCopy.close();
  }
  await page.goto("/recordings");
  await expect(page.getByRole("heading", { name: /Recordings/i }).first()).toBeVisible();
  expect(await clipDigest(page)).toBe(hash);
  expect(await historySql(page, "SELECT id FROM recording ORDER BY id")).toEqual([
    [ledger.clip],
    [ledger.missingClip],
  ]);
  await info.attach("preserved-recording", { body: hash, contentType: "text/plain" });
});
test("H-7 @history-control expired Undo and an independently rejected deletion never report recovery or success", async ({
  page,
}, info) => {
  test.setTimeout(900_000);
  const released = await importedDeletionProfile(page, info, "expired-undo");
  const before = await snapshot(page);
  await historySql(
    page,
    "ALTER TABLE history_hidden_group ADD CONSTRAINT reject_fixture_delete CHECK (false) NOT VALID",
  );
  const dialog = await prompt(page, "Partner onboarding review");
  await dialog.getByTestId("km-history-delete-confirm").click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: /deleted from this browser/ }),
  ).toHaveCount(0);
  expect(await snapshot(page)).toEqual(before);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await historySql(page, "ALTER TABLE history_hidden_group DROP CONSTRAINT reject_fixture_delete");
  await expire(page, "Original words");
  const staleTab = await page.context().newPage();
  try {
    const writer = await released.releasedPage(staleTab, true);
    await expect(
      writer.save(
        ledger.owner,
        {
          id: ledger.standalone,
          label: "Original words",
          savedAt: "2024-06-01T12:00:00.000Z",
          incomplete: false,
        },
        [{ id: 1, startMs: 100, endMs: 200, text: "staleresurrection", speaker: null, gap: false }],
      ),
    ).rejects.toThrow(/reload to change migrated transcripts/);
  } finally {
    await staleTab.close();
  }
  await page.reload();
  await expect(row(page, "Original words")).toHaveCount(0);
  await expect(row(page, "Partner onboarding review")).toBeVisible();
});
