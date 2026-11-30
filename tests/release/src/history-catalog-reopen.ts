import { expect, type Page } from "@playwright/test";
import { ledger, quote } from "./history-catalog-fixture";
import { historySql } from "./history-catalog-sql";

export async function catalogState(page: Page) {
  const exists = await historySql(page, "SELECT to_regclass('history_import') IS NOT NULL");
  if (exists[0]?.[0] !== "t") return [];
  return historySql(page, `SELECT state FROM history_import WHERE owner=${quote(ledger.owner)}`);
}

/** Prove the running destination PostgreSQL engine and the released-source
 * leader have both retired before reading their durable data on a fresh boot. */
export async function reopenAfterLeaderExit(page: Page) {
  const waitPage = new URL("/__history_fixture__/closed-engines", page.url()).href;
  await page.route(
    waitPage,
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Storage observer</title>",
      }),
    { times: 1 },
  );
  await page.goto(waitPage);
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const { held } = await navigator.locks.query();
          return (held ?? [])
            .filter(
              (lock) =>
                lock.name === "pglite-election-lock:know-meet-history" ||
                lock.name === "pglite-election-lock:know-meet-local-transcripts-v1",
            )
            .map((l) => l.name);
        }),
      { timeout: 30_000 },
    )
    .toEqual([]);
  await page.goto("/history");
}
