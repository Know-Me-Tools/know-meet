import { type Browser, expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { observeVideo, remoteTiles } from "./media-probes.ts";
import { isMeetingEvidenceOrigin } from "./mr-phone-origin.ts";
import { blocked } from "./release-env.ts";
import {
  closeAll,
  contextDefaults,
  expectRemoteCount,
  joinRoom,
  newParticipant,
  type Participant,
  startRoom,
} from "./wc-room.ts";

export type Guests = readonly [Participant, Participant, Participant];
export const panel = (page: Page) => page.locator("#km-room-sheet.meeting-panel");
export const invoker = (page: Page) =>
  page.getByRole("button", { name: "Transcript", exact: true });
export const closePanel = (page: Page) => page.getByRole("button", { name: "Close meeting panel" });
export type Theme = "dark" | "light";

export async function withPanelRoom(
  browser: Browser,
  baseURL: string | undefined,
  info: TestInfo,
  action: (guests: Guests, code: string) => Promise<void>,
  theme: Theme = "dark",
  denyLocalRecognition = false,
) {
  if (!baseURL || !isMeetingEvidenceOrigin(baseURL)) {
    throw blocked("panel fixtures require the isolated packaged origin");
  }
  const participants: Participant[] = [];
  async function create(name: string) {
    const p = await newParticipant(browser, name, info, {
      contextOptions: {
        ...contextDefaults(baseURL),
        viewport: { width: 1440, height: 900 },
        colorScheme: theme,
      },
    });
    participants.push(p);
    if (denyLocalRecognition && name === "Guest A") {
      await p.context.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, "gpu"));
    }
    return p;
  }
  try {
    const guests: Guests = [
      await create("Guest A"),
      await create("Guest B"),
      await create("Guest C"),
    ];
    const code = await startRoom(guests[0]);
    await joinRoom(guests[1], code);
    await joinRoom(guests[2], code);
    for (const p of guests) {
      await expectRemoteCount(p.page, 2, p.name);
      await expect
        .poll(
          async () => {
            const v = await observeVideo(remoteTiles(p.page).first());
            return v.liveVideoTrack && v.videoWidth > 0;
          },
          { message: `${p.name} receives decoded camera video` },
        )
        .toBe(true);
    }
    await action(guests, code);
  } finally {
    await closeAll(participants);
  }
}

export async function settled(page: Page) {
  await page.evaluate(async () => {
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await frame();
    await frame();
    await Promise.all(
      document
        .getAnimations()
        .filter(
          (a) => a.effect instanceof KeyframeEffect && a.effect.getTiming().iterations !== Infinity,
        )
        .map((a) => a.finished.catch(() => undefined)),
    );
    await frame();
  });
}

export async function bounds(page: Page) {
  await settled(page);
  return page.evaluate(() => {
    const rect = (el: Element) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    };
    const required = (selector: string) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Missing room surface ${selector}`);
      return rect(el);
    };
    const room = document.querySelector(".meeting-room");
    if (!room) throw new Error("Missing room layout root");
    return {
      room: rect(room),
      roomScrollLeft: room.scrollLeft,
      stage: required(".meeting-stage"),
      shell: required(".meeting-room-body"),
      controls: required('nav[aria-label="Meeting controls"]'),
      panel: required("#km-room-sheet.meeting-panel"),
      tiles: [...document.querySelectorAll("[data-meeting-tile]")].map(rect),
      width: innerWidth,
      height: innerHeight,
      contentWidth: document.documentElement.scrollWidth,
      theme: document.documentElement.dataset["theme"],
      active: document.activeElement?.getAttribute("aria-label"),
    };
  });
}
export type Bounds = Awaited<ReturnType<typeof bounds>>;
export function near(actual: number, expected: number, label: string) {
  expect(Math.abs(actual - expected), label).toBeLessThanOrEqual(1);
}

export async function assertPanelContentLayout(page: Page) {
  const surface = panel(page);
  await settled(page);
  const selectedTab = surface
    .getByRole("tablist", { name: "Meeting panel" })
    .getByRole("tab", { selected: true });
  const panelId = await selectedTab.evaluate((tab) => {
    const id = tab.getAttribute("aria-controls");
    if (!id) throw new Error("Selected meeting tab has no panel ID");
    return CSS.escape(id);
  });
  const activePanel = surface.locator(`#${panelId}[role="tabpanel"]:not([hidden]):not([inert])`);
  await expect(activePanel).toBeVisible();
  const layout = await activePanel.evaluate((el) => {
    const frame = el.closest("#km-room-sheet.meeting-panel");
    const tabs = el.closest('[data-slot="tabs"]');
    const list = tabs?.querySelector('[role="tablist"]');
    const header = list?.parentElement;
    const close = header?.querySelector('[aria-label="Close meeting panel"]');
    if (!frame || !header || !list || !close) throw new Error("Missing meeting panel layout");
    const rect = (node: Element) => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    return {
      panel: rect(frame),
      header: rect(header),
      list: rect(list),
      close: rect(close),
      body: rect(el),
    };
  });
  const { panel: frame, header, list, close, body } = layout;
  expect(list.right, "tab list ends before Close").toBeLessThanOrEqual(close.left + 1);
  expect(close.top, "Close is inside the header").toBeGreaterThanOrEqual(header.top - 1);
  expect(close.bottom, "Close is above the body").toBeLessThanOrEqual(header.bottom + 1);
  expect(body.top, "content starts below the header").toBeGreaterThanOrEqual(header.bottom - 1);
  near(body.left, frame.left, "content starts at the panel's left edge");
  near(body.right, frame.right, "content ends at the panel's right edge");
  return layout;
}

export function inside(b: Bounds) {
  const p = b.panel;
  expect(p.x).toBeGreaterThanOrEqual(-1);
  expect(p.y).toBeGreaterThanOrEqual(-1);
  expect(p.x + p.width).toBeLessThanOrEqual(b.width + 1);
  expect(p.y + p.height).toBeLessThanOrEqual(b.controls.y + 1);
  expect(b.contentWidth).toBeLessThanOrEqual(b.width + 1);
  near(b.roomScrollLeft, 0, "room horizontal scroll");
  near(b.shell.x, b.room.x, "room body stays anchored to the viewport");
}
export function stable(before: Bounds, after: Bounds, dock: boolean) {
  inside(after);
  near(after.stage.y, before.stage.y, "stage top");
  near(after.stage.x, before.stage.x, "stage left edge");
  near(after.stage.height, before.stage.height, "stage height");
  near(after.controls.y, before.controls.y, "control bar top");
  near(after.stage.width, before.stage.width - (dock ? after.panel.width : 0), "stage width");
  expect(after.tiles.length).toBe(before.tiles.length);
  before.tiles.forEach((tile, index) => {
    const item = after.tiles[index];
    if (!item) throw new Error("Participant tile disappeared");
    near(item.y, tile.y, "tile top");
    near(item.height, tile.height, "tile height");
    if (!dock) near(item.width, tile.width, "overlay tile width");
  });
}

export async function observeCells(
  info: TestInfo,
  jobs: readonly {
    name: string;
    run(): Promise<void>;
  }[],
) {
  const results: { cell: string; status: string; reason?: string }[] = [];
  for (const job of jobs) {
    try {
      await job.run();
      results.push({ cell: job.name, status: "PASS" });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      results.push({
        cell: job.name,
        status: reason.includes("BLOCKED:") ? "BLOCKED" : "FAIL",
        reason,
      });
    }
    await attachJson(info, `${job.name}-outcome.json`, results.at(-1));
  }
  const failure =
    results.find((r) => r.status === "FAIL") ?? results.find((r) => r.status === "BLOCKED");
  if (failure) throw new Error(`${failure.cell}: ${failure.reason}`);
}
