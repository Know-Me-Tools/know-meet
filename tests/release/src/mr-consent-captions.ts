import { type Browser, expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson, attachScreenshot } from "./evidence.ts";
import { panel } from "./kmt-flow.ts";
import { readKmtMedia } from "./kmt-media.ts";
import {
  allow,
  ask,
  captions,
  captionToggle,
  grant,
  lines,
  openTranscript,
  play,
  prepare,
  requestBox,
  state,
  toggler,
  utterances,
  waitForRoomReadiness,
  withRoom,
} from "./mr-consent-fixture.ts";
import { control, seen } from "./mr-consent-observer.ts";
import { withPhysicalPhone } from "./mr-consent-phone.ts";
import { confirmWithdrawal, quiet } from "./mr-consent-protocol.ts";
import { hasSafariWitness, observeSafariPhone } from "./mr-phone-safari.ts";
import { blocked } from "./release-env.ts";
import { finishJoin, joinRoom, openLobbyForCode } from "./wc-room.ts";

async function placed(page: Page, info: TestInfo, name: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            !document.getAnimations().some((motion) => {
              const target = (motion.effect as KeyframeEffect | null)?.target;
              return (
                motion.playState === "running" &&
                target instanceof Element &&
                target.matches(".meeting-panel, .km-meeting-captions")
              );
            }),
        ),
      { message: "caption and panel positions settled" },
    )
    .toBe(true);
  const visible = await captions(page).evaluate((region) => {
    const overlay = region.getBoundingClientRect();
    const stage = region.parentElement?.getBoundingClientRect();
    const videos = [...document.querySelectorAll("video")].filter(
      (v) => v.videoWidth && v.videoHeight && v.getBoundingClientRect().height > 0,
    );
    const lines = [...region.querySelectorAll("p")].map((p) => {
      const box = p.getBoundingClientRect();
      return {
        text: p.textContent,
        label: p.querySelector("strong")?.textContent,
        bounds: box.toJSON(),
        onScreen: box.y >= 0 && box.bottom <= innerHeight && box.x >= 0 && box.right <= innerWidth,
      };
    });
    return {
      viewport: { width: innerWidth, height: innerHeight },
      stage: stage?.toJSON(),
      overlay: overlay.toJSON(),
      videos: videos.map((video) => video.getBoundingClientRect().toJSON()),
      visibleVideo: videos.length > 0,
      overStage: !!stage && overlay.top >= stage.top - 1 && overlay.bottom <= stage.bottom + 1,
      lines,
    };
  });
  await attachJson(info, name + "-bounds.json", visible);
  expect(visible.visibleVideo).toBe(true);
  expect(visible.overStage).toBe(true);
  expect(visible.lines.every((row) => row.label && row.onScreen)).toBe(true);
  expect(visible.lines.length).toBeLessThanOrEqual(2);
  return visible;
}

export async function captionCase(
  browser: Browser,
  baseURL: string | undefined,
  info: TestInfo,
  negative: boolean,
) {
  const results: { profile: string; status: string; detail: string }[] = [];
  async function sub(profile: string, body: () => Promise<void>) {
    try {
      await body();
      results.push({ profile, status: "PASS", detail: "observed" });
    } catch (error) {
      const detail = String(error);
      results.push({
        profile,
        status: detail.includes("BLOCKED:") ? "BLOCKED" : "FAIL",
        detail: detail.slice(0, 900),
      });
    }
    await attachJson(info, profile + ".json", results[results.length - 1]);
  }
  await sub("desktop", () =>
    withRoom(browser, baseURL, info, async (f) => {
      const p = f.host.page,
        overlay = captions(p);
      await prepare(f, info);
      await grant(f);
      const cc = captionToggle(p);
      await expect(cc).toHaveAttribute("aria-pressed", "false");
      await cc.click();
      await play(p, utterances[0]);
      await expect(overlay.locator("p").filter({ hasText: /green folders/i })).toContainText(
        "You",
        { timeout: 45_000 },
      );
      await placed(p, info, "first-caption");
      if (negative) {
        await cc.click();
        await expect(overlay).toBeHidden();
        await expect.poll(async () => (await seen(p)).preview.length).toBeGreaterThan(0);
        await confirmWithdrawal(f.peer.page);
        await expect(state(p, "Paused")).toBeVisible();
        await cc.click();
        await control(p, "late-preview");
        await quiet(
          p,
          3000,
          async () => (await overlay.count()) === 0,
          "revoked words returned on the overlay",
        );
        return;
      }
      await expect(
        lines(p)
          .filter({ hasText: /green folders/i })
          .first(),
      ).toBeVisible({ timeout: 45_000 });
      await play(f.peer.page, utterances[1]);
      await expect(overlay.locator("p").filter({ hasText: /send the notes/i })).toContainText(
        f.peer.name,
        { timeout: 45_000 },
      );
      await expect(
        lines(p)
          .filter({ hasText: /send the notes/i })
          .first(),
      ).toBeVisible({ timeout: 45_000 });
      await attachScreenshot(info, p, "captions-with-panel");
      await toggler(p).click();
      await play(p, utterances[2]);
      await expect(overlay.locator("p").filter({ hasText: /near the station/i })).toContainText(
        "You",
        { timeout: 45_000 },
      );
      await expect(overlay.locator("p")).toHaveCount(2);
      await expect(overlay.locator("p").first()).toContainText(/send the notes/i);
      await placed(p, info, "captions-over-video");
      await attachScreenshot(info, p, "captions-over-video");
    }),
  );
  await sub("compact-desktop", () =>
    withRoom(browser, baseURL, info, async (f) => {
      const p = f.host.page;
      await p.setViewportSize({ width: 375, height: 812 });
      const cc = captionToggle(p);
      await expect(cc).toHaveAttribute("aria-pressed", "true");
      expect((await readKmtMedia(p)).captureNodes).toHaveLength(0);
      if (negative) {
        await cc.click();
        await expect(cc).toHaveAttribute("aria-pressed", "false");
        await expect(captions(p)).toBeHidden();
      } else {
        await prepare(f, info);
        await grant(f);
        await attachJson(
          info,
          "compact-focus-before-escape.json",
          await p.evaluate(() => ({
            activeTag: document.activeElement?.tagName,
            insideSheet: !!document.activeElement?.closest("#km-room-sheet"),
          })),
        );
        await p.keyboard.press("Escape");
        await expect(panel(p)).toBeHidden();
        await expect(toggler(p)).toBeFocused();
        await play(f.peer.page, utterances[1]);
        await expect(captions(p)).toContainText(/send the notes/i, {
          timeout: 45_000,
        });
        await placed(p, info, "compact-captions");
        await attachScreenshot(info, p, "compact-captions");
      }
    }),
  );
  if (negative)
    await sub("denied-desktop", () =>
      withRoom(browser, baseURL, info, async (f) => {
        const denied = await f.createPeer("Casey", true);
        await joinRoom(denied, f.room);
        const graphics = await denied.page.evaluate(async () => {
          const { gpu } = navigator as Navigator & {
            gpu?: { requestAdapter(): Promise<{ info: { isFallbackAdapter: boolean } } | null> };
          };
          const adapter = await gpu?.requestAdapter();
          return {
            apiPresent: gpu !== undefined,
            adapter: adapter?.info ?? null,
            hardwareAvailable: adapter != null && !adapter.info.isFallbackAdapter,
          };
        });
        await attachJson(info, "denied-graphics-adapter.json", graphics);
        if (graphics.hardwareAvailable)
          throw blocked("WebGPU capability-denied profile still provides a hardware adapter");
        await openTranscript(denied.page);
        await expect(panel(denied.page)).toContainText(
          "Local captions are unavailable on this device",
        );
        await expect(captionToggle(denied.page)).toHaveAttribute("aria-disabled", "true");
        await toggler(denied.page).click();
        await prepare(f, info);
        await waitForRoomReadiness([f.host, f.peer, denied]);
        await ask(f);
        await allow(f.peer);
        await requestBox(denied.page).getByRole("button", { name: "Decline" }).click();
        expect((await readKmtMedia(denied.page)).captureNodes).toHaveLength(0);
        await expect(
          denied.page.getByRole("button", {
            name: "Mute microphone",
            exact: true,
          }),
        ).toBeVisible();
      }),
    );
  await sub("physical-phone", () =>
    hasSafariWitness()
      ? withRoom(browser, baseURL, info, (f) =>
          observeSafariPhone(info, {
            code: f.room,
            scenario: "MR-5",
            decline: negative,
            requester: f.host,
            baseURL,
            requestAndObserveConsent: async () => {
              await prepare(f, info);
              await ask(f);
              if (!negative) await allow(f.peer);
              await expect(state(f.host.page, negative ? "Paused" : "Live")).toBeVisible({
                timeout: 90_000,
              });
            },
          }),
        )
      : withPhysicalPhone(
          info,
          baseURL,
          { scenario: "MR-5", control: negative },
          async (device) => {
            await withRoom(browser, baseURL, info, async (f) => {
              const page = device.page;
              device.mark("package navigation");
              await page.goto(device.baseURL);
              device.mark("meeting join");
              await openLobbyForCode(page, f.room);
              await finishJoin(page, "Casey", f.room, { mic: true, camera: true });
              device.mark("meeting UI");
              await openTranscript(page);
              await expect(panel(page)).toContainText(
                "Local captions are unavailable on this device",
              );
              await page.getByRole("button", { name: "Close meeting panel" }).tap();
              await prepare(f, info);
              device.mark("consent");
              await ask(f);
              await allow(f.peer);
              await requestBox(page)
                .getByRole("button", {
                  name: negative ? "Decline" : "Allow local transcription",
                })
                .click();
              await expect(requestBox(page)).toBeHidden();
              await expect(captionToggle(page)).toHaveAttribute("aria-disabled", "true");
              device.mark("UI evidence");
              await attachScreenshot(info, page, "physical-phone-peer");
            });
          },
        ),
  );
  const failure =
    results.find((x) => x.status === "FAIL") ?? results.find((x) => x.status === "BLOCKED");
  if (failure)
    throw new Error(
      failure.status + ": " + failure.profile + " " + failure.detail.replaceAll("BLOCKED:", ""),
    );
}
