import { expect, type Page, type TestInfo } from "@playwright/test";
import { observeDeletionWrite } from "./history-bulk-receipt";
import { observeExpiryWrite } from "./history-catalog-expiry";
import { catalogSql, historySql, ledger, quote } from "./history-catalog-fixture";
import { entryIds, row, rows, unique, who } from "./history-catalog-migration-fixture";
import { reopenAfterLeaderExit } from "./history-catalog-reopen";
import { fullImportRows } from "./history-catalog-stage";

export async function purged(page: Page, title: string | null, info: TestInfo) {
  const scope = title ? "single" : "bulk";
  const titleToRestore = title ?? "Original words";
  const original = await rows(page, "new");
  const identities = await entryIds(page, "new");
  const payloads = await fullImportRows(page, "catalog");
  const expectedGroups = title
    ? [["transcript", unique.id]]
    : await historySql(
        page,
        `
    SELECT 'meeting' AS kind,id FROM meeting_session WHERE owner=${who}
    UNION ALL SELECT 'transcript',id FROM history_transcript WHERE owner=${who} AND occurrence_id IS NULL
    ORDER BY kind,id`,
      );
  if (title === null)
    expect(expectedGroups).toEqual([
      ["meeting", ledger.one],
      ["meeting", ledger.two],
      ["transcript", ledger.standalone],
    ]);
  async function prompt() {
    if (title) {
      await row(page, title).click();
      await page.getByRole("tab", { name: "Details" }).click();
      await page.getByTestId("km-history-delete").click();
    } else {
      const drawer = page.getByRole("dialog", { name: "Saved on this device" });
      if (!(await drawer.isVisible()))
        await page
          .getByRole("button", { name: /Saved on this device/ })
          .filter({ visible: true })
          .click();
      await drawer.getByRole("button", { name: "Delete all history", exact: true }).click();
    }
    return page.getByRole("alertdialog").getByTestId("km-history-delete-confirm");
  }
  async function readReceipt(exactId: string) {
    const records = await catalogSql(
      page,
      `SELECT kind,id,receipt,expires_at,bulk FROM history_hidden_group
      WHERE owner=${who} AND NOT purged ORDER BY kind,id`,
      "know-meet-history",
      true,
    );
    expect(records.map(([kind, id]) => [kind, id])).toEqual(expectedGroups);
    const [firstRecord] = records;
    if (!firstRecord?.[2] || !firstRecord[3]) throw Error("Missing durable deletion receipt");
    const id = firstRecord[2],
      expiresAt = firstRecord[3];
    for (const record of records)
      expect(record.slice(2)).toEqual([exactId, expiresAt, title ? "f" : "t"]);
    return { id, deadline: Number(expiresAt), groups: records.map((r) => r.slice(0, 2)) };
  }
  async function confirmDeletion(label: string) {
    const confirm = await prompt();
    const observer = await observeDeletionWrite(page);
    const before = await page.evaluate(() => Date.now());
    try {
      await confirm.click();
      const write = await observer.evaluate((w) => w.received);
      await info.attach(label, { body: JSON.stringify(write), contentType: "application/json" });
      expect(write.owner).toBe(ledger.owner);
      if (!write.receipt) throw Error("Missing acknowledged deletion receipt identity");
      expect(title === null ? ["true", "t", "1"] : ["false", "f", "0"]).toContain(write.bulk);
      expect(write.selectedGroup).toEqual(
        title === null ? [null, null] : ["transcript", unique.id],
      );
      expect(write.tag).toBe(`INSERT 0 ${expectedGroups.length}`);
      expect(write.returnedIds.slice().sort()).toEqual(expectedGroups.map((r) => r[1]).sort());
      expect(write.flushedAt).toBeGreaterThanOrEqual(write.committedAt);
      // Keep the elected engine and both documents intact until an independent
      // transaction-locked read ties this writer's flushed receipt to every group.
      const receipt = await readReceipt(write.receipt);
      expect(receipt.id).toBe(write.receipt);
      expect(receipt.deadline).toBe(write.deadline);
      expect(receipt.deadline).toBeGreaterThanOrEqual(before + 7000);
      expect(receipt.deadline).toBeLessThanOrEqual(write.flushedAt + 7000);
      return { receipt, before, flushedBy: write.flushedAt };
    } finally {
      try {
        await observer.evaluate((w) => w.dispose());
      } finally {
        await observer.dispose();
      }
    }
  }
  const reader = await page.context().newPage();
  try {
    await reader.goto("/history");
    await expect(row(reader, titleToRestore)).toBeVisible();
    const { receipt, before, flushedBy } = await confirmDeletion(`${scope}-committed-insert`);
    await reader.reload({ waitUntil: "domcontentloaded" });
    const activation = await reader.evaluateHandle((titleToRestore) => {
      const navigation = performance.getEntriesByType(
        "navigation",
      )[0] as PerformanceNavigationTiming;
      return {
        clicked: new Promise<{
          at: number;
          trusted: boolean;
          load: string;
          navigationStart: number;
          hidden: boolean;
        }>((resolve) => {
          const capture = (e: MouseEvent) => {
            const button = e.target instanceof Element ? e.target.closest("button") : null;
            if (button?.textContent?.trim() !== "Undo") return;
            document.removeEventListener("click", capture, true);
            const rows = document.querySelectorAll('[data-testid="km-history-entry-open"]');
            resolve({
              at: Date.now(),
              trusted: e.isTrusted,
              load: navigation.type,
              navigationStart: performance.timeOrigin,
              hidden: !Array.from(rows).some((item) => item.textContent?.includes(titleToRestore)),
            });
          };
          document.addEventListener("click", capture, true);
        }),
      };
    }, titleToRestore);
    await reader.getByRole("button", { name: "Undo", exact: true }).click();
    const action = await activation.evaluate((a) => a.clicked);
    await activation.dispose();
    await info.attach(`${scope}-undo-deadline`, {
      body: JSON.stringify({ before, flushedBy, receipt, action }),
      contentType: "application/json",
    });
    expect(action.load).toBe("reload");
    expect(action.navigationStart).toBeGreaterThanOrEqual(flushedBy);
    expect(action.trusted && action.hidden).toBe(true);
    expect(action.at).toBeLessThan(receipt.deadline);
    await expect(row(page, titleToRestore)).toBeVisible();
    await expect
      .poll(() =>
        historySql(
          page,
          `SELECT receipt FROM history_hidden_group WHERE owner=${who} AND receipt=${quote(receipt.id)}`,
        ),
      )
      .toEqual([]);
  } finally {
    await reader.close();
  }
  await reopenAfterLeaderExit(page);
  const restored = await fullImportRows(page, "catalog");
  const restoredIds = await entryIds(page, "new");
  expect(restoredIds).toEqual(identities);
  expect(restored).toEqual(payloads);
  expect(await rows(page, "new")).toEqual(original);
  await info.attach(`${scope}-undo-restored`, {
    body: JSON.stringify({ identities, restoredIds, payloads, restored }),
    contentType: "application/json",
  });

  const expiryObserver = await observeExpiryWrite(page, ledger.owner, expectedGroups.length);
  const expired = await (async () => {
    try {
      const { receipt } = await confirmDeletion(`${scope}-expiry-committed-insert`);
      await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
      const purge = await expiryObserver.evaluate((w) => w.received);
      expect(purge.cutoff).toBeGreaterThanOrEqual(receipt.deadline);
      expect(purge.committedAt).toBeGreaterThanOrEqual(purge.cutoff);
      expect(purge.flushedAt).toBeGreaterThanOrEqual(purge.committedAt);
      return { receipt, purge };
    } finally {
      try {
        await expiryObserver.evaluate((w) => w.dispose());
      } finally {
        await expiryObserver.dispose();
      }
    }
  })();
  const { receipt, purge } = expired;
  const purgedRows = () =>
    catalogSql(
      page,
      `SELECT kind,id,receipt,expires_at,bulk FROM history_hidden_group
    WHERE owner=${who} AND receipt=${quote(receipt.id)} AND purged ORDER BY kind,id`,
      "know-meet-history",
      true,
    );
  const expectedPurged = expectedGroups.map((r) => [
    ...r,
    receipt.id,
    String(receipt.deadline),
    title ? "f" : "t",
  ]);
  const committed = await purgedRows();
  expect(committed).toEqual(expectedPurged);
  await reopenAfterLeaderExit(page);
  await expect
    .poll(() => rows(page, "new", ledger.owner, true))
    .toEqual(title ? original.filter((r) => r[0] !== unique.id) : []);
  await expect
    .poll(() => entryIds(page, "new", ledger.owner, true))
    .toEqual(title ? identities.filter((r) => r[0] !== unique.id) : []);
  const cold = await purgedRows();
  expect(cold).toEqual(committed);
  await info.attach(`${scope}-expiry`, {
    body: JSON.stringify({
      receipt,
      purge,
      committed,
      cold,
      reopenedAt: await page.evaluate(() => Date.now()),
    }),
    contentType: "application/json",
  });
}
