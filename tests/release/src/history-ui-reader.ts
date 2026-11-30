import { readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import { ledger } from "./history-catalog-fixture";
export const row = (page: Page, id: string) =>
  page.locator(`[data-history-id="${id}"]`).getByTestId("km-history-entry-open");
export const rows = (page: Page) =>
  page
    .getByRole("grid", { name: "Meetings and standalone transcripts" })
    .getByTestId("km-history-entry-open");
export const section = (page: Page, name: string) =>
  page
    .getByRole("tablist", { name: "Meeting sections" })
    .getByRole("tab", { name: name === "Chat" ? /^Chat(?:\s*\d+)?$/ : name, exact: true });
export const reader = (page: Page) => page.getByRole("region", { name: "Transcript reader" });
export async function openOne(page: Page) {
  await row(page, ledger.one).click();
  await section(page, "Transcript").click();
  await expect(reader(page)).toBeVisible();
}
export async function search(page: Page, query: string) {
  const input = page.getByLabel("Search History", { exact: true }).filter({ visible: true });
  await input.fill(query);
  await input.press("Enter");
  await expect(page.getByRole("region", { name: "Search results" })).toContainText(
    `matching “${query}”`,
  );
}
export async function downloaded(page: Page, format: "TXT" | "MD" | "SRT") {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: `Save ${format}` }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(new RegExp(`\\.${format.toLowerCase()}$`));
  const location = await file.path();
  if (!location) throw Error("Download is missing on disk");
  return (await readFile(location, "utf8")).replaceAll("\r\n", "\n");
}
export function allowedText(text: string) {
  expect(text).not.toMatch(/private moss|sealedviolet|group river|unusedquartz|amber is in chat/iu);
}
export async function keyboardTo(page: Page, selector: string) {
  const target = page.locator(selector).filter({ visible: true }).first();
  for (let i = 0; i < 120; i++) {
    if (await target.evaluate((e) => e === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw Error(`Keyboard could not reach ${selector}`);
}

export async function chooseTheme(page: Page, theme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: theme });
  if ((await page.locator("html").getAttribute("data-theme")) !== theme) {
    await keyboardTo(page, '[data-testid="km-theme-toggle"]');
    await page.keyboard.press("Enter");
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}
