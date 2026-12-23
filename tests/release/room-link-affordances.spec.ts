/** Reusable meeting UI: actual pointer and clipboard feedback, no room creation or media join. */
import { expect, test } from "@playwright/test";

const CODE = "km-zzz-zzz"; // synthetic, never request a token for it
const LOBBY = `/join#join:${CODE}`;
const TOAST = '[data-slot="toast"]';

test.describe("Room link affordances", () => {
  test("enabled text and icon buttons show a hand", async ({ page }) => {
    await page.goto("/");
    const start = page.getByTestId("km-home-start-meeting");
    await start.hover();
    await expect(start).toHaveCSS("cursor", "pointer");
    await page.goto(LOBBY);
    const copy = page.getByRole("button", { name: "Copy join link" });
    await copy.hover();
    await expect(copy).toHaveCSS("cursor", "pointer");
    // Simulate an ordinary late cursor override, then a disabled state. The shared
    // affordance must still identify the enabled control but must not mask disabled.
    await copy.evaluate((button) => {
      button.style.cursor = "auto";
    });
    await expect(copy).toHaveCSS("cursor", "pointer");
    await copy.evaluate((button) => {
      button.setAttribute("aria-disabled", "true");
    });
    await expect(copy).not.toHaveCSS("cursor", "pointer");
  });

  test("copying the lobby link writes the exact URL and visibly confirms it", async ({
    page,
    context,
    baseURL,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(LOBBY);
    await page.getByRole("button", { name: "Copy join link" }).click();
    const value = await page.evaluate(() => navigator.clipboard.readText());
    expect(value).toBe(new URL(LOBBY, baseURL).href);
    await expect(page.locator(TOAST).filter({ hasText: "Join link copied" })).toBeVisible();
  });

  test("clipboard failure gives visible corrective feedback, not success", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        value: () =>
          Promise.reject(new DOMException("Clipboard permission denied", "NotAllowedError")),
      });
    });
    await page.goto(LOBBY);
    await page.getByRole("button", { name: "Copy join link" }).click();
    await expect(page.locator(TOAST).filter({ hasText: /couldn.t copy/i })).toBeVisible();
    await expect(page.locator(TOAST).filter({ hasText: "Join link copied" })).toHaveCount(0);
  });
});
