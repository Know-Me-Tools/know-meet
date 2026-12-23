/** Real hosted/packaged path: fresh identifier, independent guest contexts, reusable name/link. */
import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import { CONNECT_TIMEOUT_MS, leave } from "./src/meeting-flow.ts";
import { LOBBY, ROOM, SCREEN } from "./src/test-ids.ts";

async function join(page: Page, code: string, name: string) {
  await expect(page.getByTestId(SCREEN.join)).toBeVisible();
  await page.getByTestId(LOBBY.displayName).fill(name);
  await page.getByTestId(LOBBY.join).click();
  await expect(page.getByTestId(ROOM.localTile)).toBeVisible({ timeout: CONNECT_TIMEOUT_MS });
  await expect(page.getByTestId(ROOM.roomCode)).toHaveText(code);
}

test("a cold shared name and independently entered name converge and stay reusable", {
  tag: ["@value-critical"],
}, async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  if (baseURL === undefined) throw new Error("Release base URL is required");
  const name = `qa-${randomUUID().slice(0, 12)}`;
  const code = `km-room-${name}`;
  const url = new URL(`/join#join:${code}`, baseURL).href;
  const a = await browser.newContext({
    baseURL,
    permissions: ["camera", "microphone", "clipboard-read", "clipboard-write"],
  });
  const b = await browser.newContext({ baseURL, permissions: ["camera", "microphone"] });
  try {
    const p = await a.newPage();
    const q = await b.newPage();
    // No prior API creation: the invitation precedes the media room and admission.
    await p.goto(url);
    await join(p, code, "QA A");
    const successToast = p.locator('[data-slot="toast"]').filter({ hasText: "Join link copied" });
    // Both the in-room control bar and the in-room share card copy the same link.
    const toolbarCopy = p
      .getByRole("navigation", { name: "Meeting controls" })
      .getByRole("button", { name: "Copy join link" });
    await toolbarCopy.click();
    await expect(successToast).toBeVisible();
    expect(await p.evaluate(() => navigator.clipboard.readText())).toBe(url);
    await expect(successToast).toHaveCount(0, { timeout: 15_000 });
    await p.evaluate(() => navigator.clipboard.writeText(""));
    await p.getByLabel("Copy join link", { exact: true }).click();
    await expect(successToast).toBeVisible();
    expect(await p.evaluate(() => navigator.clipboard.readText())).toBe(url);
    await q.goto("/");
    await q.getByTestId("km-named-room-input").fill(name.toUpperCase());
    await q.getByTestId("km-named-room-open").click();
    await join(q, code, "QA B");
    await expect(p.getByTestId(ROOM.remoteTile)).toBeVisible({ timeout: CONNECT_TIMEOUT_MS });
    await expect(q.getByTestId(ROOM.remoteTile)).toBeVisible({ timeout: CONNECT_TIMEOUT_MS });
    await leave(q);
    await leave(p);
    await q.goto(url);
    await join(q, code, "QA B again");
    await leave(q);
  } finally {
    await a.close();
    await b.close();
  }
});
