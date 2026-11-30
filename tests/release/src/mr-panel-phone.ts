import { type Browser, expect, type TestInfo } from "@playwright/test";
import { attachJson, attachScreenshot } from "./evidence.ts";
import { withPhysicalPhone } from "./mr-consent-phone.ts";
import {
  assertPanelContentLayout,
  bounds,
  closePanel,
  inside,
  invoker,
  withPanelRoom,
} from "./mr-panel-room.ts";
import { hasSafariWitness, observeSafariPhone } from "./mr-phone-safari.ts";
import { HOME } from "./test-ids.ts";
import { expectMessage, runTag, sendChat, uniqueText } from "./wc-chat.ts";
import { finishJoin } from "./wc-room.ts";
import { CHAT } from "./wc-test-ids.ts";

export async function physicalLayout(
  browser: Browser,
  baseURL: string | undefined,
  info: TestInfo,
  control: boolean,
) {
  if (hasSafariWitness()) {
    await withPanelRoom(browser, baseURL, info, async ([a, b, c], code) => {
      await observeSafariPhone(info, {
        code,
        scenario: "MR-9",
        decline: control,
        requester: a,
        baseURL,
        requestAndObserveConsent: async () => {
          await invoker(a.page).click();
          await a.page.getByRole("button", { name: /Download English model/ }).click();
          const ask = a.page.getByRole("button", { name: "Ask to transcribe" });
          await expect(ask).toBeVisible({ timeout: 150_000 });
          await ask.click();
          if (!control) {
            for (const peer of [b, c]) {
              await peer.page.getByRole("button", { name: "Allow local transcription" }).click();
            }
          }
          await expect(
            a.page
              .getByRole("region", { name: "Local transcript" })
              .locator("[data-state][role=status]"),
          ).toContainText(control ? "Paused" : "Live", { timeout: 90_000 });
        },
      });
    });
    return;
  }
  await withPhysicalPhone(info, baseURL, { scenario: "MR-9", control }, async (phone) => {
    await withPanelRoom(browser, baseURL, info, async ([a, b, c], code) => {
      const page = phone.page;
      phone.mark("package navigation");
      await page.goto(phone.baseURL);
      phone.mark("meeting join");
      await page.getByTestId(HOME.joinCode).fill(code);
      await page.getByTestId(HOME.join).tap();
      await finishJoin(page, "Phone guest", code, {
        mic: false,
        camera: false,
      });
      phone.mark("meeting UI");
      await invoker(page).tap();
      const before = await bounds(page);
      inside(before);
      await attachJson(
        info,
        "physical-phone-transcript-layout.json",
        await assertPanelContentLayout(page),
      );
      await expect(
        page.getByRole("heading", {
          name: "Local captions are unavailable on this device",
        }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Ask to transcribe" })).toHaveCount(0);
      await page.getByRole("button", { name: "Expand meeting panel" }).tap();
      phone.mark("keyboard and chat");
      await page.getByRole("tab", { name: "Chat", exact: true }).tap();
      await attachJson(
        info,
        "physical-phone-chat-layout.json",
        await assertPanelContentLayout(page),
      );
      const marker = uniqueText(runTag(), "phone");
      const viewportBefore = await page.evaluate(() => visualViewport?.height ?? innerHeight);
      await page.getByTestId(CHAT.input).tap();
      await expect
        .poll(() => page.evaluate(() => visualViewport?.height ?? innerHeight), {
          message: "physical handset keyboard reduces the visual viewport",
        })
        .toBeLessThan(viewportBefore);
      await attachJson(
        info,
        "physical-phone-keyboard-layout.json",
        await assertPanelContentLayout(page),
      );
      await attachScreenshot(info, page, "physical-phone-keyboard");
      await page.getByTestId(CHAT.input).fill(marker);
      await page.getByTestId(CHAT.send).tap();
      await expectMessage(a.page, marker, "Everyone", "physical phone sent to meeting");
      await closePanel(page).tap();
      await sendChat(a.page, `${marker}-reply`, { privateTo: "Phone guest" });
      await page.getByTestId(CHAT.toggle).tap();
      await expectMessage(page, `${marker}-reply`, "Private from Guest A", "phone");
      await closePanel(page).tap();
      await invoker(a.page).click();
      await a.page.getByRole("button", { name: /Download English model/ }).click();
      const ask = a.page.getByRole("button", { name: "Ask to transcribe" });
      await expect(ask).toBeVisible({ timeout: 150_000 });
      phone.mark("consent");
      await ask.click();
      if (!control) {
        for (const peer of [b, c]) {
          await peer.page.getByRole("button", { name: "Allow local transcription" }).click();
        }
      }
      const consent = page.getByRole("button", {
        name: control ? "Decline" : "Allow local transcription",
      });
      await expect(consent).toBeVisible();
      await consent.tap();
      await expect(consent).toBeHidden();
      if (!control) {
        await expect(
          page.getByRole("button", {
            name: /Withdraw permission from Guest A/,
          }),
        ).toBeVisible();
      }
      await expect(
        a.page
          .getByRole("region", { name: "Local transcript" })
          .locator("[data-state][role=status]"),
      ).toContainText(control ? "Paused" : "Live", { timeout: 90_000 });
      phone.mark("UI evidence");
      await attachScreenshot(info, page, "physical-phone-peer");
      await attachJson(info, "physical-phone-profile.json", {
        model: phone.model,
        os: phone.os,
        browser: phone.browser,
        bounds: before,
        control,
      });
    });
  });
}
