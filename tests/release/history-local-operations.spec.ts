import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { fixtureId, historySql, ledger, quote, seedHistory } from "./src/history-catalog-fixture";
import { observeHistory } from "./src/history-egress";
import { controlCollector } from "./src/history-egress-control";

const original = "Partner onboarding review";
const override = "Local orchard minutes";
const route = (id: string, section = "overview") => `/history#meeting:${id}/${section}`;
const recordingPath = `/recordings#recording:${ledger.clip}`;
const section = (page: Page, name: string | RegExp) =>
  page
    .getByRole("tablist", { name: "Meeting sections" })
    .getByRole("tab", { name, exact: typeof name === "string" });
const recordingLink = (page: Page) =>
  page.getByRole("link", { name: "Open in Recordings", exact: true });

async function rename(page: Page, value: string, key = "Enter") {
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  const field = page.getByLabel("Local meeting title");
  await field.fill(value);
  await field.press(key);
  await expect(field).toBeHidden();
}
async function exportText(page: Page) {
  await section(page, "Transcript").click();
  await page.getByRole("button", { name: /^(Export|Share)$/ }).click();
  const sheet = page.getByRole("dialog", { name: "Share transcript" });
  await expect(sheet).toBeVisible();
  const file = page.waitForEvent("download");
  await sheet.getByRole("button", { name: "Save TXT", exact: true }).click();
  const download = await file;
  const path = await download.path();
  if (!path) throw Error("Local export unavailable");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  return {
    name: download.suggestedFilename(),
    text: await readFile(path, "utf8"),
  };
}

test("H-11 History operations stay on device @history-workspace", async ({
  page,
  context,
}, info) => {
  await seedHistory(page);
  // Reopen with the seeded profile after its original database worker exits.
  await page.close();
  const reader = await context.newPage();
  const search = "amber ledger";
  const markers = [
    ledger.one,
    ledger.two,
    ledger.clip,
    ledger.missingClip,
    ledger.oneTranscript,
    original,
    override,
    search,
    "private moss",
    ...ledger.words.map(({ text }) => text),
    fixtureId(900),
  ];
  const observer = await observeHistory(reader, markers, () => {
    const dir = process.env["HISTORY_B4_EVIDENCE"];
    if (dir)
      writeFileSync(
        join(dir, "unsafe-stop"),
        "H-11 detected an outbound synthetic History marker.",
      );
  });
  try {
    await reader.goto(route(ledger.one));
    await expect(reader.getByRole("heading", { name: original })).toBeVisible();
    await reader.reload();
    await expect(section(reader, "Overview")).toHaveAttribute("aria-selected", "true");
    await reader.getByPlaceholder("Words, people, titles").fill(search);
    await reader.getByPlaceholder("Words, people, titles").press("Enter");
    await expect(
      reader
        .getByRole("region", { name: "Search results" })
        .getByRole("heading", { name: original }),
    ).toBeVisible();
    await reader.getByRole("button", { name: "Clear search", exact: true }).click();
    await expect(reader.getByRole("heading", { name: original })).toBeVisible();
    await rename(reader, override);
    expect((await exportText(reader)).text).toContain(override);
    await section(reader, "Recording").click();
    await expect(section(reader, "Recording")).toHaveAttribute("aria-selected", "true");
    await expect(recordingLink(reader)).toHaveAttribute("href", recordingPath);
    await recordingLink(reader).click();
    await expect(reader).toHaveURL((url) => url.pathname + url.hash === recordingPath);
    await expect(reader.getByTestId("km-recording-play")).toBeVisible();
    await reader.goto(route(fixtureId(900)));
    await expect(reader.getByRole("heading", { name: "Entry unavailable" })).toBeVisible();
    await reader.getByRole("button", { name: "Back to History", exact: true }).click();
    await reader.getByTestId("km-history-entry-open").filter({ hasText: override }).click();
    await section(reader, "Details").click();
    await reader.getByTestId("km-history-delete").click();
    await reader.getByTestId("km-history-delete-confirm").click();
    await reader.getByRole("button", { name: "Undo", exact: true }).click();
    await reader.getByTestId("km-history-entry-open").filter({ hasText: override }).click();
    await expect(reader.getByRole("heading", { name: override })).toBeVisible();
  } finally {
    const report = await observer.finish();
    await info.attach("independent network observation", {
      body: JSON.stringify(report),
      contentType: "application/json",
    });
    expect(report.matches).toEqual([]);
    expect(report.channels).toContain("page:url");
    expect(report.workerCount).toBeGreaterThan(0);
    expect(report.gaps).toEqual([]);
  }
});

test("H-11 reject canaries on each outbound channel @history-control", async ({ page }, info) => {
  const marker = "synthetic-h11-canary";
  const collector = await controlCollector(marker);
  const observer = await observeHistory(page, [marker]);
  let releaseWorker: (() => Promise<void>) | undefined;
  let targetId: string | undefined;
  try {
    await page.goto(collector.url);
    const workerHandle = await page.evaluateHandle(async (marker) => {
      history.replaceState(null, "", `/referrer/${marker}`);
      await fetch(`/url?q=${marker}`, {
        headers: { "x-history-fixture": marker },
        referrerPolicy: "unsafe-url",
      });
      await fetch("/post", { method: "POST", body: marker });
      if (!navigator.sendBeacon("/beacon", marker)) throw Error("Beacon refused");
      const script =
        "onmessage=async e=>{const r=await fetch(e.data.url,{method:'POST',body:e.data.marker});await r.arrayBuffer();postMessage(r.ok)}";
      const blob = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
      const worker = new Worker(blob);
      return { worker, blob };
    }, marker);
    releaseWorker = async () => {
      try {
        await workerHandle.evaluate(({ worker, blob }) => {
          worker.terminate();
          URL.revokeObjectURL(blob);
        });
      } finally {
        await workerHandle.dispose();
      }
    };
    const scriptUrl = await workerHandle.evaluate(({ blob }) => blob);
    await expect
      .poll(async () => {
        targetId = await observer.armedWorker(scriptUrl);
        return targetId;
      })
      .toBeTruthy();
    if (!targetId) throw Error("The control worker has no acknowledged observer session");
    await workerHandle.evaluate(
      ({ worker }, marker) =>
        new Promise<void>((resolve, reject) => {
          worker.onmessage = (event) =>
            event.data === true ? resolve() : reject(Error("Worker POST failed"));
          worker.onerror = reject;
          worker.postMessage({ url: `${location.origin}/worker`, marker });
        }),
      marker,
    );
    await page.evaluate(
      (marker) =>
        new Promise<void>((ok, no) => {
          const ws = new WebSocket(`${location.origin.replace("http:", "ws:")}/socket`);
          ws.onopen = () => ws.send(marker);
          ws.onerror = no;
          ws.onmessage = () => {
            ws.close();
            ok();
          };
        }),
      marker,
    );
    const armedId = targetId;
    await expect
      .poll(() => observer.completedWorkerPost(armedId, `${collector.url}/worker`, marker))
      .toBe(true);
    await expect
      .poll(() => [...collector.received].sort())
      .toEqual(["/beacon", "/post", "/worker", "header", "referrer", "socket", "url"].sort());
  } finally {
    try {
      const report = await observer.finish();
      await info.attach("local collector and observer", {
        body: JSON.stringify({ report, targetId, received: [...collector.received] }),
        contentType: "application/json",
      });
      expect(report.workerCount).toBeGreaterThan(0);
      if (targetId) {
        expect(report.targets).toContainEqual(
          expect.objectContaining({
            id: targetId,
            type: "worker",
            pausedAtAttach: true,
            detached: true,
          }),
        );
      }
      expect(report.matches.map((m) => m.channel)).toEqual(
        expect.arrayContaining([
          "page:url",
          "page:headers",
          "page:referrer",
          "page:body",
          "page:beacon",
          "worker:body",
          "page:socket",
        ]),
      );
      expect(report.gaps).toEqual([]);
    } finally {
      try {
        await releaseWorker?.();
      } finally {
        await collector.close();
      }
    }
  }
});

test("H-15 describe saved sources and rename a meeting locally @history-workspace", async ({
  page,
}, info) => {
  await seedHistory(page);
  await page.goto(route(ledger.one));
  const heading = (title: string) => page.getByRole("heading", { name: title, exact: true });
  await expect(heading(original)).toBeVisible();
  await expect(page.getByText("No summary was saved for this guest meeting.")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Ada share of saved words" })).toHaveAttribute(
    "value",
    "20",
  );
  await expect(page.getByRole("progressbar", { name: "Ben share of saved words" })).toHaveAttribute(
    "value",
    "40",
  );
  await expect(page.getByText(/Share of the 10 words/)).toBeVisible();
  await expect(page.getByRole("button", { name: "2 messages" })).toBeVisible();
  await page.getByRole("button", { name: "Incomplete", exact: true }).click();
  await expect(section(page, "Transcript")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("region", { name: "Transcript reader" })).toContainText(
    ledger.words[0].text,
  );
  await section(page, "Overview").click();
  await page.getByRole("button", { name: "On this device", exact: true }).click();
  await expect(recordingLink(page)).toHaveAttribute("href", recordingPath);
  await expect(page.getByText("Available on this device", { exact: true })).toBeVisible();
  await expect(page.getByText("Recording file is missing from this device")).toBeVisible();
  await recordingLink(page).click();
  await expect(page).toHaveURL((url) => url.pathname + url.hash === recordingPath);
  await expect(page.getByTestId("km-recording-play")).toBeVisible();
  await page.goto(route(ledger.one));
  await page.getByRole("button", { name: "2 messages", exact: true }).click();
  await expect(section(page, /^Chat\b/)).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("km-history-message")).toHaveCount(2);
  await section(page, "Details").click();
  await expect(page.getByText("This browser", { exact: true })).toBeVisible();
  const facts = page.getByRole("tabpanel", { name: "Details" });
  await expect(facts.getByText("km-abc-def", { exact: true })).toBeVisible();
  await expect(facts.getByText("1 min", { exact: true })).toBeVisible();
  await rename(page, override);
  await expect(heading(override)).toBeVisible();
  await expect(
    page.getByTestId("km-history-entry-open").filter({ hasText: override }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: override, exact: true })).toBeVisible();
  await page.getByPlaceholder("Words, people, titles").fill(override);
  await page.getByPlaceholder("Words, people, titles").press("Enter");
  await expect(
    page.getByRole("region", { name: "Search results" }).getByRole("heading", { name: override }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear search", exact: true }).click();
  await expect(heading(override)).toBeVisible();
  const file = await exportText(page);
  expect(file.name).toBe(`${override}.txt`);
  expect(file.text).toContain(override);
  expect(file.text).toContain(ledger.words[0].text);
  const fresh = "Refreshed meeting title";
  await historySql(
    page,
    `UPDATE meeting_session SET title=${quote(fresh)} WHERE id=${quote(ledger.one)}`,
  );
  await page.reload();
  await expect(heading(override)).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await rename(page, "Discard this title", "Escape");
  await expect(heading(override)).toBeVisible();
  const phoneTitle = "Phone orchard minutes";
  await rename(page, phoneTitle);
  await expect(heading(phoneTitle)).toBeVisible();
  await rename(page, "");
  await page.reload();
  await expect(heading(fresh)).toBeVisible();
  await info.attach("producer scope", {
    body: "No real summary or action-item producer was supplied. Populated producer branches are unmeasured.",
    contentType: "text/plain",
  });
});

test("H-15 empty sources and isolated profile reject fabricated facts @history-control", async ({
  page,
  browser,
  baseURL,
}) => {
  await seedHistory(page);
  await page.goto(route(ledger.one));
  await rename(page, override);
  const other = await browser.newContext(baseURL === undefined ? {} : { baseURL });
  try {
    const reader = await other.newPage();
    await seedHistory(reader);
    await reader.goto(route(ledger.one));
    await expect(reader.getByRole("heading", { name: original })).toBeVisible();
    await expect(reader.getByText(override, { exact: true })).toHaveCount(0);
    await reader.goto(route(ledger.one, "recording"));
    const missing = reader.getByRole("listitem").filter({ hasText: "Recording file is missing" });
    await expect(missing).toBeVisible();
    await expect(missing.getByRole("link")).toHaveCount(0);
    await historySql(
      reader,
      `UPDATE meeting_session SET left_at=NULL, guest=false WHERE id=${quote(ledger.two)}`,
    );
    await reader.getByTestId("km-history-entry-open").filter({ hasText: "Meeting Two" }).click();
    await section(reader, "Details").click();
    await reader.reload();
    await expect(
      reader
        .locator("dt")
        .filter({ hasText: /^Duration$/ })
        .locator(".."),
    ).toContainText("Unknown");
    await section(reader, "Overview").click();
    await expect(reader.getByText("No summary was saved for this entry.")).toBeVisible();
    await expect(reader.getByText("Guest meeting", { exact: true })).toHaveCount(0);
    await expect(reader.getByRole("checkbox")).toHaveCount(0);
    await expect(reader.getByRole("progressbar")).toHaveCount(0);
    await reader.getByRole("tab", { name: "Recording", exact: true }).click();
    await expect(reader.getByText(/No recording was linked/)).toBeVisible();
    await expect(reader.getByText(/on the server/i)).toHaveCount(0);
  } finally {
    await other.close();
  }
});
