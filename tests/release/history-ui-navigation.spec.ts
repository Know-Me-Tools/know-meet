import { expect, type Page, test } from "@playwright/test";
import { ledger, seedHistory, volumeLedger } from "./src/history-catalog-fixture";
import { verifyShortHistoryRead } from "./src/history-short-read";
import {
  chooseTheme,
  keyboardTo,
  openOne,
  reader,
  row,
  rows,
  section,
} from "./src/history-ui-reader";
import { leave } from "./src/meeting-flow";
import { participantInContext, startRoom } from "./src/wc-room";

declare global {
  interface Window {
    historyInputs?: string[];
    slowHistoryTiming?: { busy: number; skeleton: number; complete: number };
  }
}

function calendarBucket(epoch: number, now: Date) {
  const midnight = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const stamp = new Date(epoch);
  const days =
    (midnight - Date.UTC(stamp.getFullYear(), stamp.getMonth(), stamp.getDate())) / 86_400_000;
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : days < 7 ? "Past 7 days" : "Earlier";
}
test("H-2 browse local occurrences, paginate and reach words in two inputs @history-workspace", async ({
  page,
  context,
}, info) => {
  test.setTimeout(210_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const now = new Date();
  await seedHistory(page, { volume: true });
  const expected = volumeLedger(now).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
  const ids = () =>
    page
      .locator("[data-history-id]")
      .evaluateAll((es) => es.map((e) => e.getAttribute("data-history-id")));
  await expect(rows(page)).toHaveCount(50);
  expect(await ids()).toEqual(expected.slice(0, 50).map((e) => e.id));
  await page.evaluate(() => {
    const observed: string[] = [];
    window.historyInputs = observed;
    document.addEventListener(
      "click",
      (ev) => {
        if (ev.isTrusted && ev.target instanceof Element) {
          // biome-ignore lint/performance/useDomNodeTextContent: Witness the control's rendered label.
          observed.push(ev.target.closest("button")?.innerText ?? "other");
        }
      },
      true,
    );
  });
  await openOne(page);
  await expect(reader(page).getByText("return the amber ledger", { exact: true })).toBeVisible();
  const inputLedger = await page.evaluate(() => {
    if (!window.historyInputs) throw Error("History input observer is missing");
    return window.historyInputs;
  });
  expect(inputLedger).toHaveLength(2);
  await info.attach("deliberate-inputs", {
    body: JSON.stringify(inputLedger),
    contentType: "application/json",
  });
  const more = page.getByRole("button", { name: "Show 50 more" });
  await more.scrollIntoViewIfNeeded();
  const position = await page.locator(".hw-list-scroll").evaluate((e) => e.scrollTop);
  await more.click();
  expect(await ids()).toEqual(expected.map((e) => e.id));
  expect(
    Math.abs(position - (await page.locator(".hw-list-scroll").evaluate((e) => e.scrollTop))),
  ).toBeLessThanOrEqual(1);
  await expect(row(page, ledger.one)).toHaveAttribute("aria-current", "page");
  for (const bucket of ["Today", "Yesterday", "Past 7 days", "Earlier"]) {
    const expectedIds = expected
      .filter((e) => calendarBucket(e.at, now) === bucket)
      .map((e) => e.id);
    expect(expectedIds.length).toBeGreaterThan(0);
    expect(
      await page
        .getByRole("rowgroup", { name: bucket, exact: true })
        .locator("[data-history-id]")
        .evaluateAll((es) => es.map((e) => e.getAttribute("data-history-id"))),
    ).toEqual(expectedIds);
  }
  const chips = page.locator(".hw-chips");
  for (const name of ["Transcript", "Chat", "Recording"]) {
    await chips.getByRole("button", { name }).click();
    await expect(row(page, ledger.one)).toBeVisible();
  }
  await expect(rows(page)).toHaveCount(1);
  for (const name of ["Transcript", "Chat", "Recording"])
    await chips.getByRole("button", { name }).click();
  const sourceFree = expected.find(
    (e) => e.id !== ledger.one && e.id !== ledger.two && e.id !== ledger.standalone,
  );
  if (!sourceFree) throw Error("Catalog volume lacks a source-free meeting");
  await row(page, sourceFree.id).click();
  await expect(section(page, "Overview")).toHaveAttribute("aria-selected", "true");
  const second = await participantInContext(context, "History second tab");
  try {
    const code = await startRoom(second, { mic: false, camera: false });
    await leave(second.page);
    await expect(
      page
        .getByRole("rowgroup", { name: "Today", exact: true })
        .getByTestId("km-history-entry-open")
        .filter({ hasText: code }),
    ).toBeVisible({ timeout: 20_000 });
  } finally {
    await second.page.close();
  }
});

test("H-2 a chat-only occurrence, empty filters and empty catalog do not expose saved words @history-control", async ({
  page,
  context,
}, info) => {
  test.setTimeout(110_000);
  await page.goto("/history");
  await expect(page.getByRole("heading", { name: "No history on this device" })).toBeVisible();
  await page.locator(".hw-chips").getByRole("button", { name: "Transcript" }).click();
  await expect(
    page.getByRole("heading", { name: "No meetings match these filters" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByRole("heading", { name: "No history on this device" })).toBeVisible();
  await seedHistory(page);
  await row(page, ledger.two).click();
  await expect(section(page, "Chat")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("amber is in chat", { exact: true })).toBeVisible();
  await expect(page.getByText("return the amber ledger", { exact: true })).not.toBeVisible();
  const browser = context.browser();
  if (!browser) throw Error("The History test needs a browser controller");
  const delayed = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    const slow = await delayed.newPage();
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    await slow.addInitScript(() => {
      const timings = { busy: 0, skeleton: 0, complete: 0 };
      window.slowHistoryTiming = timings;
      new MutationObserver(() => {
        const list = document.querySelector(".hw-list-scroll");
        if (list?.getAttribute("aria-busy") === "true" && !timings.busy)
          timings.busy = performance.now();
        if (list?.querySelector(".hw-skeleton") && !timings.skeleton)
          timings.skeleton = performance.now();
        if (timings.busy && list?.getAttribute("aria-busy") === "false" && !timings.complete)
          timings.complete = performance.now();
      }).observe(document, { childList: true, attributes: true, subtree: true });
    });
    let delayedRequests = 0;
    await delayed.route(/(?:\.wasm|\.data)(?:\?|$)/, async (route) => {
      delayedRequests++;
      await hold;
      await route.continue();
    });
    try {
      await slow.goto("/history", { waitUntil: "domcontentloaded" });
      await expect(slow.locator(".hw-list-scroll")).toHaveAttribute("aria-busy", "true");
      await expect(slow.getByText("Loading history…")).toBeVisible();
      expect(delayedRequests).toBeGreaterThan(0);
    } finally {
      release();
    }
    await expect(slow.getByRole("heading", { name: "No history on this device" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(slow.getByText("Loading history…")).toHaveCount(0);
    const held = await slow.evaluate(() => {
      if (!window.slowHistoryTiming) throw Error("History read timing observer is missing");
      return window.slowHistoryTiming;
    });
    await info.attach("held-read", {
      body: JSON.stringify({ delayedRequests, ...held }),
      contentType: "application/json",
    });
    expect(held.busy).toBeGreaterThan(0);
    expect(held.skeleton - held.busy).toBeGreaterThanOrEqual(300);
    expect(held.complete).toBeGreaterThanOrEqual(held.skeleton);
  } finally {
    await delayed.close();
  }
  const warm = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    await verifyShortHistoryRead(await warm.newPage(), info);
  } finally {
    await warm.close();
  }
});

test("H-10 traverse History by keyboard, keep focus and measure accessible controls @history-workspace", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedHistory(page);
  await page.keyboard.press("Control+Backslash");
  await page.keyboard.press("Control+k");
  await expect(page.getByPlaceholder("Words, people, titles")).toBeFocused();
  await page.keyboard.type("amber");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Search results" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByPlaceholder("Words, people, titles")).toHaveValue("");
  await keyboardTo(page, '[role="grid"] [tabindex="0"]');
  await page.keyboard.press("End");
  await expect(rows(page).last()).toBeFocused();
  await page.keyboard.press("Home");
  await expect(rows(page).first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(rows(page).nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(rows(page).first()).toBeFocused();
  const n = await rows(page).count();
  for (let i = 0; i < n; i++) {
    if (await row(page, ledger.one).evaluate((e) => e === document.activeElement)) break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(row(page, ledger.one)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".hw-entry-heading")).toBeFocused();
  await keyboardTo(page, '[aria-label="Meeting sections"] [role="tab"][aria-selected="true"]');
  await page.keyboard.press("ArrowRight");
  await expect(section(page, "Transcript")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+f");
  await expect(page.getByLabel("Find in transcript")).toBeFocused();
  await page.keyboard.type("amber");
  await page.keyboard.press("Enter");
  await expect(reader(page).locator(".hw-turn").nth(1)).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await expect(reader(page).locator(".hw-turn").first()).toBeFocused();
  await page.keyboard.press("Alt+w");
  await expect(page.getByRole("tab", { name: "Partner onboarding review" })).toHaveCount(0);
  const measures = [];
  for (const theme of ["light", "dark"] as const) {
    await chooseTheme(page, theme);
    for (const width of [375, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator(".hw-root")).toHaveAttribute(
        "data-width",
        width < 600 ? "bar" : width < 1024 ? "rail" : "inline",
      );
      await page.keyboard.press("Control+k");
      const input = page.getByPlaceholder("Words, people, titles").filter({ visible: true });
      await expect(input).toBeFocused();
      await settleFills(page);
      const { metrics, failures } = await measureControls(page, width, theme);
      measures.push(metrics);
      expect.soft(failures, `History controls at ${theme} ${width}`).toEqual([]);
      await page.keyboard.press("Escape");
    }
  }
  await info.attach("keyboard-dimensions-and-colors", {
    body: JSON.stringify(measures),
    contentType: "application/json",
  });
});

async function settleFills(page: Page) {
  await page.evaluate(async () => {
    const transitions = document.getAnimations().filter((a) => a instanceof CSSTransition);
    await Promise.allSettled(transitions.map((a) => a.finished));
  });
}

async function measureControls(page: Page, width: number, theme: string) {
  return page.evaluate(
    ({ width, theme }) => {
      type Rgb = [number, number, number];
      const rgb = (color: string): Rgb =>
        (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number) as Rgb;
      function background(el: Element | null): Rgb {
        if (!el) return [255, 255, 255];
        const style = getComputedStyle(el),
          color = style.backgroundColor;
        if (color === "transparent" || color === "rgba(0, 0, 0, 0)")
          return background(el.parentElement);
        const v = rgb(color),
          a = Number(color.match(/,\s*([\d.]+)\)$/)?.[1] ?? 1);
        if (!color.startsWith("rgba") || a === 1) return v;
        const parent = background(el.parentElement);
        const blend = (foreground: number, behind: number) => foreground * a + behind * (1 - a);
        return [blend(v[0], parent[0]), blend(v[1], parent[1]), blend(v[2], parent[2])];
      }
      function lum(c: Rgb) {
        const linear = (channel: number) => {
          const n = channel / 255;
          return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * linear(c[0]) + 0.7152 * linear(c[1]) + 0.0722 * linear(c[2]);
      }
      function ratio(a: Rgb, b: Rgb) {
        const x = lum(a),
          y = lum(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      }
      const failures: string[] = [],
        metrics: unknown[] = [];
      const actualTheme = document.documentElement.dataset["theme"];
      if (actualTheme !== theme) failures.push(`wrong applied theme: ${actualTheme}`);
      for (const el of document.querySelectorAll<HTMLElement>(
        '.hw-root button,.hw-root input,.hw-root [role="option"],.hw-side-dialog button,.hw-side-dialog input',
      )) {
        if (!el.checkVisibility() || el.closest('[aria-hidden="true"]') || el.matches(":disabled"))
          continue;
        const box = el.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        const minimum = width === 375 ? 44 : 24;
        const name =
          el.getAttribute("aria-label") ||
          el.textContent?.trim() ||
          el.getAttribute("placeholder") ||
          "";
        // The compound search control paints its field boundary on its wrapper.
        const field = el.closest(".hw-search-input");
        const painted = el instanceof HTMLInputElement && field ? field : el;
        const style = getComputedStyle(el),
          surface = background(painted.parentElement),
          fill = background(painted);
        const target = box.width >= minimum && box.height >= minimum;
        const text = ratio(rgb(style.color), fill),
          boundary = ratio(fill, surface);
        metrics.push({ name, width: box.width, height: box.height, text, boundary });
        if (!target || text < 4.5 || boundary < 3 || !name)
          failures.push(
            `${name} target=${target} text=${text.toFixed(2)} boundary=${boundary.toFixed(2)}`,
          );
      }
      if (!metrics.length) failures.push("No controls measured");
      return { metrics: { width, theme, controls: metrics }, failures };
    },
    { width, theme },
  );
}

test("H-10 cancel traps and returns focus; invisible focus is rejected @history-control", async ({
  page,
}, info) => {
  test.setTimeout(110_000);
  await seedHistory(page);
  await keyboardTo(page, '[role="grid"] [tabindex="0"]');
  const selected = await page.locator(":focus").getAttribute("id");
  if (!selected) throw Error("The focused History control has no id");
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  for (let n = 0; n < 5; n++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(":focus")).toHaveAttribute("id", selected);
  await expect(rows(page)).not.toHaveCount(0);
  const samples = [];
  for (const theme of ["light", "dark"] as const) {
    await chooseTheme(page, theme);
    await page.keyboard.press("Control+k");
    const input = page.getByPlaceholder("Words, people, titles").filter({ visible: true });
    const read = () =>
      input.evaluate((e) => {
        const el = e.parentElement;
        if (!el) throw Error("The focused search input has no parent surface");
        const st = getComputedStyle(el);
        return { fill: st.backgroundColor, shadow: st.boxShadow };
      });
    await expect(input).toBeFocused();
    await settleFills(page);
    const focused = await read();
    await page.keyboard.press("Shift+Tab");
    await settleFills(page);
    const unfocused = await read();
    const contrast = (a: string, b: string) => {
      const l = (s: string) => {
        const c = (s.match(/[\d.]+/g) ?? [])
          .slice(0, 3)
          .map(Number)
          .map((v) => v / 255)
          .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        const [red, green, blue] = c;
        if (red === undefined || green === undefined || blue === undefined)
          throw Error(`Missing RGB channels: ${s}`);
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      };
      const x = l(a),
        y = l(b);
      return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    };
    expect(contrast(unfocused.fill, unfocused.fill)).toBeLessThan(3);
    const actual = contrast(focused.fill, unfocused.fill);
    samples.push({ theme, focused, unfocused, actual });
    expect.soft(actual, `${theme} search focus-fill`).toBeGreaterThanOrEqual(3);
  }
  await info.attach("focus-fill-negative-control", {
    body: JSON.stringify(samples),
    contentType: "application/json",
  });
});
