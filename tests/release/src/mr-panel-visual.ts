import { type Browser, expect, type Page, type TestInfo } from "@playwright/test";
import { auditCell, focusStopProblems, readFocusStop } from "./a11y-probes.ts";
import { attachJson, attachScreenshot } from "./evidence.ts";
import { withKmtRoom } from "./kmt-flow.ts";
import { playPhrase, speechGpu } from "./kmt-media.ts";
import { widths } from "./mr-panel-layout.ts";
import {
  assertPanelContentLayout,
  bounds,
  closePanel,
  invoker,
  near,
  panel,
  stable,
  type Theme,
} from "./mr-panel-room.ts";
import { blocked } from "./release-env.ts";
import { joinRoom } from "./wc-room.ts";
import { CHAT } from "./wc-test-ids.ts";

async function tabTo(page: Page, selector: string) {
  const element = page.locator(selector);
  for (let step = 0; step < 80; step++) {
    if (await element.evaluate((el) => document.activeElement === el)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Cannot reach " + selector + " by keyboard");
}

const MAX_REDUCED_MOTION_MS = 0.001; // --dur-reduced-motion in the pinned design tokens.

function reducedMotionTiming(value: string): boolean {
  return value.split(",").every((time) => {
    const text = time.trim();
    const ms = Number.parseFloat(text) * (text.endsWith("ms") ? 1 : 1000);
    return Math.abs(ms) <= MAX_REDUCED_MOTION_MS;
  });
}

async function tabInsideOverlay(page: Page, direction: "Tab" | "Shift+Tab") {
  const count = await panel(page)
    .locator("button, a[href], input, select, textarea, [tabindex]")
    .count();
  const stops = [];
  for (let i = 0; i <= count; i++) {
    await page.keyboard.press(direction);
    const stop = await page.evaluate(() => {
      const active = document.activeElement;
      return {
        label: active?.getAttribute("aria-label") || active?.textContent?.trim(),
        inside: active !== null && active.closest("#km-room-sheet") !== null,
      };
    });
    expect(stop.inside, `modal focus stays inside on ${direction}`).toBe(true);
    stops.push(stop.label);
  }
  return stops;
}

export async function visualCell(
  page: Page,
  info: TestInfo,
  size: (typeof widths)[number],
  theme: Theme,
  control: boolean,
) {
  const key = theme + "-" + size.width;
  await page.bringToFront();
  await page.setViewportSize(size);
  await page.emulateMedia({
    reducedMotion: control ? "reduce" : "no-preference",
  });
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(panel(page)).toBeHidden();
  await attachScreenshot(info, page, key + "-closed");
  const closed = await bounds(page);
  if (control) {
    await tabTo(page, "#km-room-open-transcript");
    await page.keyboard.press("Enter");
  } else await invoker(page).click();
  await expect(panel(page)).toBeVisible();
  const opened = await bounds(page);
  await attachScreenshot(info, page, key + "-open");
  const css = await panel(page).evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      transitionDuration: s.transitionDuration,
      transitionDelay: s.transitionDelay,
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      borderWidth: s.borderWidth,
      background: s.backgroundColor,
    };
  });
  await attachJson(info, key + "-bounds.json", { closed, opened, css });
  stable(closed, opened, size.width >= 1024);
  if (size.width >= 1024) near(opened.panel.width, 400, "default desktop dock");
  else near(opened.stage.width, closed.stage.width, "overlay leaves stage width unchanged");
  await expect(panel(page)).toHaveRole(size.width >= 1024 ? "complementary" : "dialog");
  if (size.width < 1024) await expect(panel(page)).toHaveAttribute("aria-modal", "true");
  const tabs = panel(page).getByRole("tablist", { name: "Meeting panel" });
  await expect(tabs.getByRole("tab", { name: "Transcript" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const transcriptLayout = await assertPanelContentLayout(page);
  await attachJson(info, key + "-transcript-layout.json", transcriptLayout);
  if (control && size.width === 375) {
    await expect(
      page.getByRole("heading", {
        name: "Local captions are unavailable on this device",
      }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask to transcribe" })).toHaveCount(0);
  }
  const findings = await auditCell(page).catch((error: unknown) => {
    if (error instanceof Error && error.message.includes("Target crashed")) {
      throw blocked("Accessibility browser target crashed in " + key);
    }
    throw error;
  });
  await attachJson(info, key + "-contrast.json", findings);
  if (control) {
    expect(css.reducedMotion).toBe(true);
    expect(reducedMotionTiming(css.transitionDuration), "effectively instant panel motion").toBe(
      true,
    );
    expect(reducedMotionTiming(css.transitionDelay), "no retained transition delay").toBe(true);
    if (size.width < 1024) {
      await attachJson(info, key + "-modal-tab-order.json", {
        forward: await tabInsideOverlay(page, "Tab"),
        reverse: await tabInsideOverlay(page, "Shift+Tab"),
      });
    }
    await tabTo(page, '.meeting-panel [role="tab"][aria-selected="true"]');
    const focus = await readFocusStop(page);
    await attachJson(info, key + "-focus.json", focus);
    expect(focus).not.toBeNull();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
    await attachJson(info, key + "-chat-layout.json", await assertPanelContentLayout(page));
    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeHidden();
    await expect(invoker(page)).toBeFocused();
    await page.keyboard.press("Tab");
    expect(
      await page.getByTestId(CHAT.toggle).evaluate((el) => document.activeElement === el),
    ).toBe(true);
    if (focus) expect(focusStopProblems(focus)).toEqual([]);
  } else {
    if (size.width === 375) {
      await page.getByRole("button", { name: "Expand meeting panel" }).click();
      const expanded = await bounds(page);
      near(expanded.shell.height, expanded.panel.height, "expanded phone sheet height");
      stable(closed, expanded, false);
      await attachScreenshot(info, page, key + "-expanded");
    }
    await tabs.getByRole("tab", { name: "Chat", exact: true }).click();
    await attachJson(info, key + "-chat-layout.json", await assertPanelContentLayout(page));
    await closePanel(page).click();
    await expect(panel(page)).toBeHidden();
    await expect(invoker(page)).toBeFocused();
  }
  expect(findings.problems).toEqual([]);
}

export async function collectVisualStates(
  browser: Browser,
  baseURL: string | undefined,
  info: TestInfo,
) {
  await withKmtRoom(
    browser,
    baseURL,
    info,
    async ({ host, peer, room, createLateGuest }) => {
      const third = await createLateGuest();
      await joinRoom(third, room);
      const page = host.page;
      await page.setViewportSize(widths[0]);
      await invoker(page).click();
      if (!(await speechGpu(page)))
        throw blocked("real desktop WebGPU unavailable for live design states");
      await page.getByRole("button", { name: /Download English model/ }).click();
      const ask = page.getByRole("button", { name: "Ask to transcribe" });
      await expect(ask).toBeVisible({ timeout: 150_000 });
      await attachScreenshot(info, page, "transcript-ready");
      await ask.click();
      const allow = (p: Page) => p.getByRole("button", { name: "Allow local transcription" });
      await expect(allow(peer.page)).toBeVisible();
      await attachScreenshot(info, page, "transcript-waiting");
      await allow(peer.page).click();
      await allow(third.page).click();
      await expect(page.locator('.km-transcript-state[data-state="capturing"]')).toBeVisible();
      await playPhrase(peer.page);
      const timeline = page.getByRole("region", { name: "Transcript turns" });
      await expect(timeline.getByText(/blue folder/i).first()).toBeVisible({
        timeout: 60_000,
      });
      await attachScreenshot(info, page, "transcript-live");
      const search = page.getByRole("searchbox", {
        name: "Search this meeting",
      });
      await search.fill("blue folder");
      await expect(timeline.locator("mark[data-current]").first()).toHaveText(/blue folder/i, {
        timeout: 60_000,
      });
      await attachScreenshot(info, page, "transcript-searched");
      await search.fill("");
      const hasScroll = () => timeline.evaluate((el) => el.scrollHeight - el.clientHeight > 12);
      for (let n = 0; n < 18 && !(await hasScroll()); n++) {
        const rows = timeline.locator("[data-line-id] p:not([data-provisional]):not([data-gap])");
        const before = await rows.count();
        await playPhrase(n % 2 === 0 ? host.page : peer.page);
        await expect.poll(() => rows.count(), { timeout: 60_000 }).toBeGreaterThan(before);
      }
      if (!(await hasScroll()))
        throw blocked("not enough independent speech turns to observe scrolled design");
      await timeline.hover();
      await page.mouse.wheel(0, -300);
      await expect
        .poll(() => timeline.evaluate((el) => el.scrollTop + el.clientHeight < el.scrollHeight - 5))
        .toBe(true);
      await attachScreenshot(info, page, "transcript-scrolled");
      await closePanel(page).click();
      const captions = page.getByRole("button", {
        name: "Captions",
        exact: true,
      });
      if ((await captions.getAttribute("aria-pressed")) !== "true") await captions.click();
      await expect(page.getByRole("region", { name: "Captions" })).toBeVisible();
      await attachScreenshot(info, page, "captions-only");
      await peer.page.getByRole("button", { name: /Withdraw permission from/ }).click();
      await expect(peer.page.getByRole("alertdialog")).toBeVisible();
      await attachScreenshot(info, peer.page, "withdrawal");
    },
    "mr9-live-design",
  );
}
