import { expect, type Page, type TestInfo } from "@playwright/test";
import { chooseTheme, reader } from "./history-ui-reader.ts";

async function settled(page: Page) {
  await page.evaluate(async () => {
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((animation) => animation instanceof CSSTransition)
        .map((transition) => transition.finished),
    );
  });
}

export async function tabletDrawer(page: Page, info: TestInfo) {
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(page.locator(".hw-root")).toHaveAttribute("data-width", "rail");
  const opener = page.getByRole("button", { name: "Meetings", exact: true });
  const drawer = page.getByTestId("km-history-meetings-drawer");
  const rail = page.locator('.km-nav[data-nav-class="rail"]');
  const hit = reader(page).locator("mark[data-current]");
  const expectedSource = await hit
    .locator("xpath=ancestor::*[@data-history-segment]")
    .getAttribute("data-history-segment");
  expect(expectedSource).toBeTruthy();
  const expectedText = await hit.textContent();
  const sourceUrl = page.url();

  for (const theme of ["light", "dark"] as const) {
    await chooseTheme(page, theme);
    const observations = [];
    for (const close of ["Escape", "scrim"] as const) {
      await opener.focus();
      await opener.click();
      await expect(drawer).toBeVisible();
      await settled(page);
      const bounds = await drawer.boundingBox();
      const nav = await rail.boundingBox();
      if (!bounds || !nav) throw new Error("BLOCKED: drawer and rail bounds are required");
      expect(bounds.x).toBeGreaterThanOrEqual(nav.x + nav.width - 1);
      expect(bounds.y).toBeGreaterThanOrEqual(nav.y - 1);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(768);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(900);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        768,
      );
      const scroll = drawer.locator(".hw-list-scroll");
      const rows = scroll.getByTestId("km-history-entry-open");
      expect(await rows.count()).toBeGreaterThan(1);
      const reach = async (edge: "first" | "last") => {
        const row = edge === "first" ? rows.first() : rows.last();
        await row.focus();
        await expect(row).toBeFocused();
        await expect(row).toBeInViewport({ ratio: 1 });
        const box = await row.boundingBox();
        if (!box) throw new Error("BLOCKED: drawer row bounds are required");
        expect(box.y).toBeGreaterThanOrEqual(bounds.y);
        expect(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1);
        return {
          box,
          scroll: await scroll.evaluate((element) => ({
            top: element.scrollTop,
            client: element.clientHeight,
            height: element.scrollHeight,
          })),
        };
      };
      const first = await reach("first");
      const last = await reach("last");
      if (last.scroll.height > last.scroll.client)
        expect(last.scroll.top).toBeGreaterThan(first.scroll.top);
      await info.attach(`medium-list-${theme}-${close}`, {
        body: await page.screenshot(),
        contentType: "image/png",
      });
      if (close === "Escape") await page.keyboard.press("Escape");
      else
        await page.getByTestId("km-history-meetings-scrim").click({ position: { x: 740, y: 640 } });
      await expect(drawer).toBeHidden();
      await expect(opener).toBeFocused();
      await expect(page).toHaveURL(sourceUrl);
      await expect(hit).toHaveText(expectedText ?? "");
      await expect(hit.locator("xpath=ancestor::*[@data-history-segment]")).toHaveAttribute(
        "data-history-segment",
        expectedSource ?? "",
      );
      observations.push({
        close,
        bounds,
        nav,
        first,
        last,
        sourceUrl,
        expectedSource,
        expectedText,
      });
    }
    await info.attach(`medium-list-geometry-${theme}`, {
      body: JSON.stringify(observations),
      contentType: "application/json",
    });
  }
}
