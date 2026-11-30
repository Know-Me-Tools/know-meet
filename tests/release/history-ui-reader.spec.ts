import { expect, type Page, type TestInfo, test } from "@playwright/test";
import { fixtureId, historySql, ledger, seedHistory } from "./src/history-catalog-fixture";
import { allowedText, downloaded, openOne, reader, search, section } from "./src/history-ui-reader";

test("H-3 search opens the exact authorized passage and chat message @history-workspace", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await seedHistory(page);
  await openOne(page);
  await reader(page)
    .getByRole("combobox", { name: "Speaker", exact: true })
    .selectOption({ label: "Ada" });
  await search(page, "amber");
  const groups = page.locator(".hw-result-group");
  await expect(groups.locator("h3")).toHaveText(["Partner onboarding review", "Meeting Two"]);
  await expect(groups.first()).toContainText("2 matches");
  await expect(groups.last()).toContainText("1 match");
  await expect(groups.locator(".hw-hit mark")).toHaveText(["amber", "amber", "amber"]);
  await page.getByRole("combobox", { name: "Sort by", exact: true }).selectOption("newest");
  await expect(groups.locator("h3")).toHaveText(["Meeting Two", "Partner onboarding review"]);
  await groups
    .last()
    .getByRole("button", { name: /Transcript.*return the amber ledger/i })
    .click();
  const target = reader(page).locator(".hw-turn").filter({ hasText: "return the amber ledger" });
  await expect(target).toHaveAttribute("data-history-segment", `${ledger.oneTranscript}/2`);
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  await expect(target.locator("mark")).toHaveText("amber");
  await expect(reader(page).getByRole("combobox", { name: "Speaker", exact: true })).toHaveValue(
    "",
  );
  await page.getByRole("tab", { name: /Results.*amber/ }).click();
  await groups
    .first()
    .getByRole("button", { name: /Chat.*amber is in chat/i })
    .click();
  await expect(section(page, "Chat")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(":focus")).toHaveAttribute("id", "hw-source-received");
  await expect(page.locator(":focus")).toContainText("amber is in chat");
  for (const [q, label] of [
    ["Quartzperson", "People"],
    ["Partner onboarding review", "Title"],
  ] as const) {
    await search(page, q);
    await expect(groups).toHaveCount(1);
    await expect(groups.locator(".hw-hit small").first()).toContainText(new RegExp(label, "i"));
  }
  await search(page, "indigo");
  const standalone = groups.filter({ has: page.getByRole("heading", { name: "Original words" }) });
  await standalone.getByRole("button", { name: /return the indigo ledger/i }).click();
  const url = page.url();
  expect(decodeURIComponent(url)).toContain(`transcript:${ledger.standalone}`);
  await page.reload();
  const originalLine = reader(page)
    .locator(".hw-turn")
    .filter({ hasText: "return the indigo ledger" });
  await expect(originalLine).toHaveAttribute("data-history-segment", `${ledger.standalone}/2`);
  await expect(originalLine).toBeFocused();
  // Compare a standalone save against two occurrence starts, including a stable tie.
  const epoch = Date.UTC(2026, 0, 10, 12);
  const tie1 = fixtureId(830),
    tie2 = fixtureId(831);
  await historySql(
    page,
    `BEGIN;
    UPDATE history_transcript SET label='Chronology standalone',saved_at='${new Date(epoch + 1_000).toISOString()}'
      WHERE owner='${ledger.owner}' AND id='${ledger.standalone}';
    INSERT INTO meeting_session(id,room_code,title,joined_at,left_at,end_reason,owner,guest) VALUES
      ('${tie2}','km-abc-def','Chronology second',${epoch},${epoch + 1_000_000},'left','${ledger.owner}',true),
      ('${tie1}','km-abc-def','Chronology first',${epoch},${epoch + 2_000_000},'left','${ledger.owner}',true);COMMIT`,
  );
  for (let cold = 0; cold < 2; cold++) {
    await page.reload();
    await search(page, "Chronology");
    for (const order of ["newest", "relevance"]) {
      await page.getByRole("combobox", { name: "Sort by", exact: true }).selectOption(order);
      await expect(groups.locator("h3")).toHaveText([
        "Chronology standalone",
        "Chronology first",
        "Chronology second",
      ]);
    }
  }
  await search(page, "e"); // More than three hits exercises progressive disclosure.
  const many = groups.filter({
    has: page.getByRole("heading", { name: "Partner onboarding review" }),
  });
  await expect(many.locator(".hw-hit")).toHaveCount(3);
  const all = many.getByRole("button", { name: /See all .* matches/ });
  const label = await all.textContent();
  const count = label?.match(/\d+/)?.[0];
  if (!count) throw Error("The reveal control did not report its total match count");
  const total = Number(count);
  expect(total).toBeGreaterThan(3);
  await all.click();
  await expect(many.locator(".hw-hit")).toHaveCount(total);
  await page.getByRole("textbox", { name: "Search History" }).press("Control+k");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "Search History" })).toHaveValue("");
});

test("H-3 no leaked matches or retained stale source @history-control", async ({ page }) => {
  test.setTimeout(140_000);
  await seedHistory(page);
  for (const s of ["unusedquartz", "sealedviolet"]) {
    await search(page, s);
    await expect(page.getByRole("heading", { name: "No results" })).toBeVisible();
    await expect(page.locator(".hw-hit,.hw-result-group")).toHaveCount(0);
  }
  await search(page, "indigo");
  await page.getByRole("button", { name: /return the indigo ledger/i }).click();

  await expect(reader(page)).toContainText("return the indigo ledger");
  await historySql(
    page,
    `DELETE FROM history_transcript WHERE owner='${ledger.owner}' AND id='${ledger.standalone}'`,
  );
  await page.reload();
  await expect(page.locator(".hw-list-scroll")).toHaveAttribute("aria-busy", "false");
  await expect(reader(page)).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText("return the indigo ledger");
  await search(page, "return the amber ledger");
  await page.getByRole("button", { name: /Transcript.*return the amber ledger/i }).click();
  const stillPresent = page.url();
  await expect(reader(page)).toContainText("return the amber ledger");
  await page.evaluate(() =>
    localStorage.setItem("km-transcript-local-guest-v1", crypto.randomUUID()),
  );
  await page.goto(stillPresent);
  await page.reload();
  await expect(page.locator(".hw-list-scroll")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("body")).not.toContainText("indigo ledger");
  await expect(page.locator("body")).not.toContainText("return the amber ledger");
});

async function phoneShareSheet(page: Page, info: TestInfo) {
  const sheet = page.getByRole("dialog", { name: "Share transcript" });
  const copy = sheet.getByRole("button", { name: "Copy transcript" });
  await expect(copy).toBeInViewport({ ratio: 1 });
  const geometry = await sheet.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return {
      left: box.left,
      right: box.right,
      bottom: box.bottom,
      width: innerWidth,
      height: innerHeight,
      translate: style.translate,
      transform: style.transform,
    };
  });
  await info.attach("phone-share-placement", {
    body: JSON.stringify(geometry),
    contentType: "application/json",
  });
  await expect(sheet).toBeInViewport({ ratio: 1 });
  return sheet;
}

test("H-14 filter, find and take away the retained transcript @history-workspace", async ({
  page,
  context,
}, info) => {
  test.setTimeout(150_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await seedHistory(page);
  await openOne(page);
  const r = reader(page),
    find = r.getByLabel("Find in transcript");
  await r.getByRole("combobox", { name: "Speaker", exact: true }).selectOption({ label: "Ada" });
  await find.fill("amber");
  await expect(r.locator(".hw-find")).toContainText("1/1");
  await expect(r.locator(".hw-turn p")).toHaveText(["amber ledger"]);
  await r
    .getByRole("combobox", { name: "Speaker", exact: true })
    .selectOption({ label: "Everyone" });
  await expect(r.locator(".hw-find")).toContainText("1/2");
  await find.press("Enter");
  await expect(r.locator(".hw-turn").nth(1)).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await expect(r.locator(".hw-turn").first()).toBeFocused();
  await find.fill("<b>");
  await expect(r.locator("mark")).toHaveText("<b>");
  await expect(r.locator(".hw-turn b")).toHaveCount(0);
  await expect(r.locator(".hw-turn").nth(2)).toContainText("Unattributed");
  await find.press("Escape");
  await r.getByRole("button", { name: "Copy", exact: true }).click();
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  await r.getByRole("button", { name: "Export", exact: true }).click();
  const txt = await downloaded(page, "TXT"),
    md = await downloaded(page, "MD"),
    srt = await downloaded(page, "SRT");
  const words = ["amber ledger", "return the amber ledger", "Literal <b>résumé</b> & notes"];
  const times = ["00:01", "00:03", "00:05"];
  const expected = words.map((text, i) =>
    [times[i], ["Ada:", "Ben:", ""][i], text].filter(Boolean).join(" "),
  );
  expect(clipboard).toBe(txt);
  expect(txt.split("\n")).toEqual(["Partner onboarding review", "", ...expected]);
  expect(md.split("\n").map((line) => line.replace(/\\([^\p{L}\p{N}\s])/gu, "$1"))).toEqual([
    "# Partner onboarding review",
    "",
    ...expected,
  ]);
  const clock = [
    "00:00:01,000 --> 00:00:02,400",
    "00:00:03,000 --> 00:00:04,500",
    "00:00:05,000 --> 00:00:06,800",
  ];
  expect(srt.split("\n\n")).toEqual(
    words.map((word, i) => [String(i + 1), clock[i], word].join("\n")),
  );
  for (const payload of [txt, md, srt]) allowedText(payload);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(find).toBeInViewport();
  const bounds = await find.boundingBox();
  expect(bounds?.y).toBeGreaterThan(812 / 2);
  await r.getByRole("button", { name: "Share", exact: true }).click();
  const phone = await phoneShareSheet(page, info);
  info.annotations.push({
    type: "native-share",
    description:
      "OS share-sheet handoff unverified. Clipboard and files read from the packaged browser.",
  });
  await page.evaluate(() => navigator.clipboard.writeText("previous clipboard content"));
  await phone.getByRole("button", { name: "Copy transcript" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(txt);
  expect(await downloaded(page, "TXT")).toBe(txt);
  expect(await downloaded(page, "MD")).toBe(md);
  expect(await downloaded(page, "SRT")).toBe(srt);
});

test("H-14 rejected and cancelled system share preserve authorized fallback @history-control", async ({
  page,
  context,
}, info) => {
  test.setTimeout(150_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (payload: ShareData) => {
        sessionStorage.setItem(
          "test-share",
          JSON.stringify({ payload, activated: navigator.userActivation.isActive }),
        );
        throw new DOMException(
          "Controlled share rejection",
          sessionStorage.getItem("test-share-error") ?? "AbortError",
        );
      },
    });
  });
  await seedHistory(page);
  await historySql(
    page,
    `UPDATE history_segment SET end_ms=start_ms WHERE owner='${ledger.owner}' AND entry_id='${ledger.oneTranscript}' AND text LIKE 'Literal%'`,
  );
  await page.reload();
  await openOne(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await reader(page).getByRole("button", { name: "Share", exact: true }).click();
  const dlg = await phoneShareSheet(page, info);
  const btn = dlg.getByRole("button", { name: "Share with another app" });
  await btn.click();
  const receipt = await page.evaluate(
    () =>
      JSON.parse(sessionStorage.getItem("test-share") ?? "null") as {
        activated: boolean;
        payload: ShareData;
      } | null,
  );
  expect(receipt?.activated).toBe(true);
  expect(receipt?.payload.title).toBe("Partner onboarding review");
  const payload = receipt?.payload.text ?? "";
  allowedText(payload);
  expect(payload).toContain("Literal <b>résumé</b> & notes");
  await expect(dlg).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("test-share-error", "NotAllowedError"));
  await btn.click();
  await expect(dlg.getByRole("status")).toContainText("Sharing unavailable");
  await page.evaluate(() => navigator.clipboard.writeText("previous clipboard content"));
  await dlg.getByRole("button", { name: "Copy transcript" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(payload);
  const srt = await downloaded(page, "SRT");
  expect(srt).not.toContain("Literal");
  expect(srt.split("\n\n")).toHaveLength(2);
  info.annotations.push({
    type: "substitute",
    description: "User-activated application share callback; OS handoff unverified.",
  });
});
