import { expect, type Page, test } from "@playwright/test";
import { fixtureId, historySql, ledger, quote, seedHistory } from "./src/history-catalog-fixture";

import { nativeProtection, storageFacts, withStorageProfile } from "./src/history-catalog-storage";

const row = (page: Page, name: string) =>
  page.getByTestId("km-history-entry-open").filter({ hasText: name });
async function transcript(page: Page, name: string) {
  await row(page, name).click();
  await page.getByRole("tab", { name: "Transcript", exact: true }).click();
}
const drawer = (page: Page) =>
  page.getByRole("button", { name: /Saved on this device/ }).filter({ visible: true });
async function installEmptyCases(page: Page) {
  const owner = quote(ledger.owner);
  const observed = quote(fixtureId(81)),
    cleared = quote(fixtureId(82));
  await historySql(
    page,
    `BEGIN;
    INSERT INTO meeting_session(id,room_code,title,joined_at,left_at,owner,guest,transcript_observation)
    VALUES(${observed},'km-cdf-bdf','Observed silence',100,200,${owner},true,'never-local'),
          (${cleared},'km-cdf-bdf','Cleared source',300,400,${owner},true,NULL);
    INSERT INTO history_retention VALUES(${owner},${cleared});COMMIT`,
  );
  await page.reload();
}
test("H-4 @history-workspace distinguishes measured gaps, unknown duration and positively observed states", async ({
  page,
}) => {
  test.setTimeout(160_000);
  await seedHistory(page);
  await installEmptyCases(page);
  await transcript(page, "Partner onboarding review");
  await expect(page.locator(".hw-gap")).toHaveCount(2);
  await expect(page.locator(".hw-gap")).toHaveText([
    "00:1018 s not captured",
    "00:403 s not captured",
  ]);
  await expect(page.getByText("21 s of known gaps.", { exact: false })).toBeVisible();
  await transcript(page, "Original words");
  await expect(page.getByText("The missing duration is unknown.", { exact: false })).toBeVisible();
  await expect(page.locator(".hw-gap")).toHaveCount(0);
  await transcript(page, "Cleared source");
  await expect(page.getByRole("heading", { name: "Transcript cleared" })).toBeVisible();
  await transcript(page, "Observed silence");
  await expect(
    page.getByRole("heading", { name: "No local transcription ran on this device" }),
  ).toBeVisible();
});
test("H-4 @history-control surviving chat gives no cause or duration for absent words", async ({
  page,
}) => {
  test.setTimeout(140_000);
  await seedHistory(page);
  await row(page, "Meeting Two").click();
  await expect(page.getByText("amber is in chat", { exact: true })).toBeVisible();
  await transcript(page, "Meeting Two");
  const panel = page.getByRole("tabpanel", { name: "Transcript" });
  await expect(panel.getByRole("heading", { name: "No saved transcript available" })).toBeVisible();
  await expect(panel).not.toContainText(/cleared|evicted|never ran|\d+ s not captured/i);
  await transcript(page, "Original words");
  await expect(page.getByText("The missing duration is unknown.", { exact: false })).toBeVisible();
  await expect(page.locator(".hw-gap")).toHaveCount(0);
});
async function reopenedProtection(page: Page, origin: string) {
  await page.goto("/history");
  await transcript(page, "Partner onboarding review");
  await expect(page.getByText("return the amber ledger", { exact: true })).toBeVisible();
  const facts = await storageFacts(page);
  expect(facts.origin).toBe(origin);
  await drawer(page).click();
  const sheet = page.getByRole("dialog", { name: "Saved on this device" });
  await expect(
    sheet.getByText(
      facts.protected
        ? "Protected from automatic clearing."
        : "Off. The browser may clear history when space runs low.",
      { exact: true },
    ),
  ).toBeVisible();
  return facts;
}
test("H-8 @history-workspace browser grant, site usage and owner counts agree with the storage drawer", async ({
  baseURL,
  browser,
}, info) => {
  test.setTimeout(180_000);
  await withStorageProfile(baseURL, async (page, reopen) => {
    await seedHistory(page);
    const { sheet, after: raw } = await nativeProtection(page, "granted", info);
    await expect(
      sheet.getByText("Protected from automatic clearing.", { exact: true }),
    ).toBeVisible();
    expect(raw.estimate.usage).toBeGreaterThan(0);
    const amount = (n: number) =>
      n >= 1_000_000
        ? `${(n / 1_000_000).toFixed(1)} MB`
        : n >= 1000
          ? `${Math.round(n / 1000)} KB`
          : `${n} B`;
    // Compare the independently read origin estimate with the displayed estimate, using its display precision.
    await expect(sheet.getByText("All site data uses", { exact: false })).toContainText(
      amount(raw.estimate.usage ?? 0),
    );
    await expect(sheet.getByText("Saved History data · estimate", { exact: true })).toBeVisible();
    await expect(
      sheet.getByText("2 meetings · 1 standalone transcripts · 2 with transcripts"),
    ).toBeVisible();
    await expect(sheet.getByText(/History lives in this browser/)).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Delete all history" })).toBeVisible();
    const fresh = await browser.newContext({ baseURL: new URL(page.url()).origin });
    try {
      const p = await fresh.newPage();
      await p.goto("/history");
      await drawer(p).click();
      await expect(p.getByText(/0 meetings · 0 with transcripts/)).toBeVisible();
      await expect(row(p, "Partner onboarding review")).toHaveCount(0);
    } finally {
      await fresh.close();
    }
    const cold = await reopenedProtection(await reopen(), raw.origin);
    await info.attach("grant-cold-profile", {
      body: JSON.stringify(cold),
      contentType: "application/json",
    });
  });
});
test("H-8 @history-control refusal preserves words, missing capability and blocked storage cannot claim protection", async ({
  baseURL,
  browser,
}, info) => {
  test.setTimeout(180_000);
  if (!baseURL) throw Error("BLOCKED: packaged origin unavailable");
  const origin = new URL(baseURL).origin;
  await withStorageProfile(baseURL, async (page, reopen) => {
    await seedHistory(page);
    const { sheet } = await nativeProtection(page, "denied", info);
    await expect(sheet.getByText(/Protection was declined by the browser/)).toBeVisible();
    const cold = await reopenedProtection(await reopen(), origin);
    await info.attach("denial-cold-profile", {
      body: JSON.stringify(cold),
      contentType: "application/json",
    });
  });
  const fresh = await browser.newContext({ baseURL: origin });
  try {
    const clean = await fresh.newPage();
    await clean.goto("/history");
    await expect(clean.getByRole("heading", { name: "No history on this device" })).toBeVisible();
    await expect(row(clean, "Partner onboarding review")).toHaveCount(0);
  } finally {
    await fresh.close();
  }
  for (const fault of ["unsupported", "blocked"] as const) {
    const ctx = await browser.newContext({ baseURL: origin });
    try {
      await ctx.addInitScript(
        ({ fault, origin }) => {
          if (location.origin !== origin) return;
          if (fault === "unsupported")
            Object.defineProperty(navigator.storage, "persist", { value: undefined });
          else {
            Object.defineProperty(window, "indexedDB", {
              get() {
                throw new DOMException("Storage disabled", "SecurityError");
              },
            });
            Object.defineProperty(window, "localStorage", {
              get() {
                throw new DOMException("Storage disabled", "SecurityError");
              },
            });
          }
        },
        { fault, origin },
      );
      const p = await ctx.newPage();
      await p.goto("/history");
      if (fault === "unsupported") {
        expect(await p.evaluate(() => typeof navigator.storage.persist)).toBe("undefined");
        await expect(p.getByRole("heading", { name: "No history on this device" })).toBeVisible();
        await drawer(p).click();
        await expect(p.getByText("This browser does not offer storage protection.")).toBeVisible();
        await expect(
          p.getByRole("button", { name: "Protect from automatic clearing" }),
        ).toHaveCount(0);
      } else {
        const denials = await p.evaluate(() =>
          [() => window.localStorage, () => window.indexedDB].map((read) => {
            try {
              read();
              return "";
            } catch (e) {
              return e instanceof DOMException ? e.name : "Unclassified";
            }
          }),
        );
        expect(denials).toEqual(["SecurityError", "SecurityError"]);
        await expect(p.getByRole("alert")).toBeVisible();
        await expect(
          p.getByRole("button", { name: /^(save|delete)\b/i }).filter({ visible: true }),
        ).toHaveCount(0);
        await drawer(p).click();
        await expect(p.getByRole("button", { name: "Delete all history" })).toBeDisabled();
        await expect(
          p.getByRole("button", { name: "Protect from automatic clearing" }),
        ).toHaveCount(0);
      }
      await info.attach(`${fault}-profile`, {
        body: JSON.stringify({
          fault,
          substitution: "browser API unavailable in disposable profile",
        }),
        contentType: "application/json",
      });
    } finally {
      await ctx.close();
    }
  }
});
