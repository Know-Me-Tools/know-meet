import { expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson, attachScreenshot } from "./evidence.ts";
import { leave } from "./meeting-flow.ts";
import {
  bounds,
  closePanel,
  type Guests,
  inside,
  invoker,
  near,
  panel,
  settled,
  stable,
} from "./mr-panel-room.ts";
import { joinRoom, startRoom } from "./wc-room.ts";
import { CHAT, DEVICES } from "./wc-test-ids.ts";

export const widths = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 375, height: 812 },
] as const;

async function widthIs(page: Page, expected: number) {
  near((await bounds(page)).panel.width, expected, "visible dock width");
  await expect(page.getByRole("separator", { name: "Resize meeting panel" })).toHaveAttribute(
    "aria-valuenow",
    String(expected),
  );
}

async function drag(page: Page, info: TestInfo, delta: number) {
  await settled(page);
  const handle = page.getByRole("separator", { name: "Resize meeting panel" });
  const { x, y, hit } = await handle.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
  });
  await attachJson(info, `resize-${delta}.json`, { x, y, hit });
  expect(hit, "pointer starts inside the rendered dock handle").toBe(true);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta, y);
  await page.mouse.up();
}

export async function layoutPositive(guests: Guests, info: TestInfo, code: string) {
  const [a, b, c] = guests;
  const page = a.page;
  for (const size of widths) {
    await page.setViewportSize(size);
    const before = await bounds(page);
    await invoker(page).click();
    const opened = await bounds(page);
    await attachJson(info, "stage-" + size.width + ".json", { before, opened });
    await attachScreenshot(info, page, "stage-" + size.width);
    stable(before, opened, size.width >= 1024);
    if (size.width >= 1024) {
      await widthIs(page, size.width === 1440 ? 400 : 416);
      if (size.width === 1440) {
        await drag(page, info, -32);
        await widthIs(page, 432);
        await page.getByRole("separator").press("ArrowRight");
        await widthIs(page, 416);
      }
    } else if (size.width === 375) {
      const ratio = opened.panel.height / opened.shell.height;
      expect(ratio).toBeGreaterThanOrEqual(0.55);
      expect(ratio).toBeLessThanOrEqual(0.65);
      await page.getByRole("button", { name: "Expand meeting panel" }).press("Enter");
      const expanded = await bounds(page);
      near(expanded.panel.height, expanded.shell.height, "expanded height");
      inside(expanded);
    }
    await closePanel(page).click();
    await expect(panel(page)).toBeHidden();
    await expect(invoker(page)).toBeFocused();
  }
  await leave(a.page);
  await leave(b.page);
  await leave(c.page);
  await page.setViewportSize(widths[0]);
  const fresh = await startRoom(a);
  expect(fresh, "new meeting").not.toEqual(code);
  await joinRoom(b, fresh);
  await invoker(page).click();
  await widthIs(page, 400);
  await page.getByRole("tab", { name: "Chat", exact: true }).click();
  await expect(page.getByTestId(CHAT.input)).toHaveValue("");
}

export async function layoutControl(guests: Guests, info: TestInfo) {
  const page = guests[0].page;
  await invoker(page).click();
  await drag(page, info, -350);
  await widthIs(page, 560);
  await page.getByRole("separator").press("ArrowLeft");
  await widthIs(page, 560);
  await drag(page, info, 400);
  await widthIs(page, 320);
  await page.getByRole("separator").press("ArrowRight");
  await widthIs(page, 320);
  await page.getByRole("separator").press("End");
  await widthIs(page, 560);
  await page.getByRole("separator").press("Home");
  await widthIs(page, 320);
  await closePanel(page).click();
  await page.setViewportSize(widths[2]);
  const before = await bounds(page);
  const opener = page.getByTestId(CHAT.toggle);
  await opener.click();
  await page.getByTestId(CHAT.input).fill("Unsent by design");
  await page.getByRole("tab", { name: "Transcript" }).click();
  await page.getByRole("tab", { name: "Chat", exact: true }).click();
  await expect(page.getByTestId(CHAT.input)).toHaveValue("Unsent by design");
  const after = await bounds(page);
  await attachJson(info, "tablet-overlay-control.json", { before, after });
  stable(before, after, false);
  await page.mouse.click(Math.max(1, after.panel.x / 2), after.panel.y + 20);
  await expect(panel(page)).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.press("Enter");
  await settled(page);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeHidden();
  await expect(opener).toBeFocused();
  await page.getByTestId(DEVICES.roomSettings).click();
  await expect(page.getByTestId(DEVICES.roomMicSelect)).toBeVisible();
  await attachScreenshot(info, page, "settings-after-dismissal");
}
