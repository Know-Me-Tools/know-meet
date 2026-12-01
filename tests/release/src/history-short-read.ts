import { expect, type Page, type TestInfo } from "@playwright/test";
import { fixtureId, historySql, ledger, quote, setFixtureOwner } from "./history-catalog-fixture";
import { row, rows } from "./history-ui-reader";

const occurrence = fixtureId(208);
const initialTitle = "Warm catalog meeting";
const updatedTitle = "Confirmed meeting time";

/** One isolated guest, one durable source row and a settled migration on the packaged origin. */
async function warmCatalog(page: Page) {
  await page.bringToFront();
  await page.setViewportSize({ width: 1440, height: 900 });
  await setFixtureOwner(page);
  await page.goto("/history");
  await expect(page.getByRole("heading", { name: "No history on this device" })).toBeVisible();
  const owner = quote(ledger.owner);
  const migration = await historySql(
    page,
    `SELECT owner,state FROM history_import WHERE owner=${owner}`,
  );
  expect(migration).toEqual([[ledger.owner, "clean"]]);
  const home = page.getByTestId("km-nav-home").filter({ visible: true });
  await home.click();
  await expect(home).toHaveAttribute("aria-current", "page");
  const id = quote(occurrence);
  const at = Date.now() - 60_000;
  await historySql(
    page,
    `INSERT INTO meeting_session
    (id,room_code,title,joined_at,left_at,end_reason,owner,guest)
    VALUES(${id},'km-abc-def',${quote(initialTitle)},${at},${at + 60_000},'left',${owner},true)`,
  );
  await page.getByTestId("km-nav-history").filter({ visible: true }).click();
  await expect(row(page, occurrence)).toContainText(initialTitle);
  await expect(rows(page)).toHaveCount(1);
  await expect(page.locator(".hw-list-scroll")).toHaveAttribute("aria-busy", "false");
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await home.click();
  await expect(home).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".hw-list-scroll")).toHaveCount(0);

  // The completed warm-up cannot supply this title. Only the next real read can expose it.
  const source = await historySql(
    page,
    `UPDATE meeting_session SET title=${quote(updatedTitle)}
    WHERE owner=${owner} AND id=${id} RETURNING id,title`,
  );
  expect(source).toEqual([[occurrence, updatedTitle]]);
  return { migration, source, timeOrigin };
}

export async function verifyShortHistoryRead(page: Page, info: TestInfo) {
  const prepared = await warmCatalog(page);
  const timing = await page.evaluateHandle(
    ({ id, title }) => {
      const sample = {
        timeOrigin: performance.timeOrigin,
        foreground: document.visibilityState,
        inputCount: 0,
        inputAt: 0,
        busyAt: 0,
        readyAt: 0,
        visibleAt: 0,
        skeletonAt: 0,
      };
      document.addEventListener(
        "pointerdown",
        (event) => {
          if (!event.isTrusted || !(event.target instanceof Element)) return;
          if (!event.target.closest('[data-testid="km-nav-history"]')) return;
          sample.inputCount++;
          if (!sample.inputAt) sample.inputAt = event.timeStamp;
        },
        true,
      );
      const listSelector = ".hw-list-scroll";
      const skeletonSelector = ".hw-skeleton";
      const observer = new MutationObserver((changes) => {
        const list = document.querySelector(listSelector);
        const addedSkeleton = changes.some((change) =>
          Array.from(change.addedNodes).some(
            (node) =>
              node instanceof Element &&
              (node.matches(skeletonSelector) || node.querySelector(skeletonSelector)),
          ),
        );
        if (!sample.skeletonAt && (addedSkeleton || list?.querySelector(skeletonSelector))) {
          sample.skeletonAt = performance.now();
        }
        if (!list) return;
        const busy = list.getAttribute("aria-busy");
        if (busy === "true" && !sample.busyAt) sample.busyAt = performance.now();
        if (busy !== "false") return;
        if (!sample.readyAt) sample.readyAt = performance.now();
        requestAnimationFrame(() => {
          const entry = list.querySelector<HTMLButtonElement>(
            `[role="grid"] [data-testid="km-history-entry"][data-history-id="${id}"] button[data-testid="km-history-entry-open"]`,
          );
          if (sample.visibleAt || document.visibilityState !== "visible" || !list.isConnected)
            return;
          if (list.getAttribute("aria-busy") !== "false" || !entry?.checkVisibility()) return;
          if (getComputedStyle(entry).visibility !== "visible") return;
          if (entry.querySelector(".hw-row-title strong")?.textContent !== title) return;
          const box = entry.getBoundingClientRect();
          if (
            box.width <= 0 ||
            box.height <= 0 ||
            box.bottom <= 0 ||
            box.top >= innerHeight ||
            box.right <= 0 ||
            box.left >= innerWidth
          )
            return;
          sample.visibleAt = performance.now();
          observer.disconnect();
        });
      });
      observer.observe(document.body, { attributes: true, childList: true, subtree: true });
      return sample;
    },
    { id: occurrence, title: updatedTitle },
  );

  try {
    await page.getByTestId("km-nav-history").filter({ visible: true }).click();
    await page.waitForFunction((sample) => sample.visibleAt > 0, timing);
  } finally {
    await info.attach("short-read", {
      body: JSON.stringify({ prepared, observed: await timing.jsonValue() }),
      contentType: "application/json",
    });
  }
  const observed = await timing.jsonValue();
  expect(observed.timeOrigin).toBe(prepared.timeOrigin);
  expect(observed.foreground).toBe("visible");
  expect(observed.inputCount).toBe(1);
  expect(observed.inputAt).toBeGreaterThan(0);
  expect(observed.busyAt).toBeGreaterThanOrEqual(observed.inputAt);
  expect(observed.readyAt).toBeGreaterThanOrEqual(observed.busyAt);
  expect(observed.visibleAt).toBeGreaterThanOrEqual(observed.readyAt);
  const elapsed = observed.visibleAt - observed.inputAt;
  if (elapsed >= 300) throw Error(`BLOCKED: the single warmed History read took ${elapsed} ms`);
  expect(observed.skeletonAt).toBe(0);
}
