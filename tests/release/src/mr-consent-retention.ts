import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Browser, expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { panel } from "./kmt-flow.ts";
import { denyTranscriptDurability } from "./kmt-storage.ts";
import { leave } from "./meeting-flow.ts";
import {
  allow,
  type ConsentRoom,
  lines,
  play,
  prepare,
  requestBox,
  state,
  type Utterance,
  utterances,
  waitForRoomReadiness,
  withRoom,
} from "./mr-consent-fixture.ts";
import { assertRetentionChannels } from "./mr-consent-network.ts";
import { type ConsentWireSample, seen } from "./mr-consent-observer.ts";
import { retainedSnapshot, storedRows } from "./mr-consent-storage.ts";
import { blocked } from "./release-env.ts";
import { joinRoom } from "./wc-room.ts";

async function grantWithBystander(
  f: ConsentRoom,
  info: TestInfo,
  label: string,
  guests: readonly [ConsultedPeer, ConsultedPeer],
  retain: boolean,
  resume = false,
) {
  const host = f.host.page;
  const readiness = await waitForRoomReadiness([f.host, ...guests]);
  const since = (await seen(host)).consent.length;
  const earlierStates = (await seen(host)).states.length;
  const peerBefore = await Promise.all(
    guests.map(async (guest) => (await seen(guest.page)).consent.length),
  );
  const consentRow = (name: string) =>
    panel(host)
      .locator(".km-consent-progress")
      .getByRole("listitem")
      .filter({ has: host.getByText(name, { exact: true }) });
  const decisions: { peer: string; receipt: ConsentWireSample }[] = [];
  let request: ConsentWireSample | undefined;
  try {
    if (resume) {
      await panel(host).getByRole("button", { name: "Resume" }).click();
    } else {
      if (retain) await panel(host).getByRole("checkbox").check();
      await panel(host).getByRole("button", { name: "Ask to transcribe" }).click();
    }
    const latestRequest = async () =>
      (await seen(host)).consent.slice(since).find((event) => event.kind === "request");
    await expect
      .poll(async () => (await latestRequest())?.value, {
        message: "BLOCKED: consent observer could not correlate the request",
      })
      .toBe(retain ? "may-save-locally" : "ephemeral");
    request = await latestRequest();
    const exactRequest = request;
    if (!exactRequest) throw blocked("missing consent request identity");
    const sameRequest = (event: ConsentWireSample) =>
      event.requestId === exactRequest.requestId &&
      event.roomEpoch === exactRequest.roomEpoch &&
      event.revision === exactRequest.revision;
    for (const guest of guests) {
      await expect(requestBox(guest.page)).toContainText(retain ? /save a copy/ : /discarded/, {
        timeout: 135_000,
      });
      await expect(consentRow(guest.name)).toContainText("Waiting");
    }
    for (const [index, guest] of guests.entries()) {
      await allow(guest);
      const receipt = async () =>
        (await seen(guest.page)).consent
          .slice(peerBefore[index])
          .find(
            (event) => sameRequest(event) && event.kind === "response" && event.value === "allow",
          );
      await expect
        .poll(receipt, {
          message: "BLOCKED: exact peer grant was not observed",
        })
        .toBeDefined();
      const matched = await receipt();
      if (!matched) throw blocked("missing peer grant");
      decisions.push({ peer: guest.name, receipt: matched });
      if (index === 0) {
        await expect(state(host, "Waiting")).toBeVisible();
        await expect(consentRow(guest.name)).toContainText("Agreed");
      }
    }
    await expect(state(host, "Live")).toBeVisible();
    await expect
      .poll(
        async () =>
          (await seen(host)).consent
            .slice(since)
            .some(
              (event) => sameRequest(event) && event.kind === "status" && event.value === "running",
            ),
        {
          message: "BLOCKED: running acknowledgement was not witnessed for this revision",
        },
      )
      .toBe(true);
  } finally {
    const after = await seen(host);
    await attachJson(info, `${label}-grant.json`, {
      readiness,
      request,
      decisions,
      sent: after.consent.slice(since),
      transitions: after.states.slice(earlierStates),
      peers: await Promise.all(
        guests.map(async (guest, i) => ({
          name: guest.name,
          sent: (await seen(guest.page)).consent.slice(peerBefore[i]),
        })),
      ),
    });
  }
}
type ConsultedPeer = ConsentRoom["peer"];
function norm(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
async function utter(f: ConsentRoom, speaker: Page, cue: Utterance) {
  const host = f.host.page;
  const emitted = await play(speaker, cue);
  const target = lines(host)
    .filter({ hasText: new RegExp(cue.text, "i") })
    .last();
  await expect(target, "actual settled spoken fixture in reader").toBeVisible({
    timeout: 55_000,
  });
  const row = target.locator(".."),
    id = Number(await row.getAttribute("data-line-id"));
  expect(Number.isSafeInteger(id)).toBe(true);
  // biome-ignore lint/performance/useDomNodeTextContent: Witness the rendered transcript text.
  const text = await target.innerText();
  const probe = await seen(host);
  expect(
    probe.final.some((line) => norm(line) === norm(text)),
    "settled line corroborated by independent recognizer response",
  ).toBe(true);
  const search = panel(host).getByRole("searchbox");
  await search.fill(cue.text.split(" ").slice(0, 2).join(" "));
  await expect(target.locator("mark").first()).toBeVisible();
  await search.fill("");
  return { emitted, id, text };
}
async function openHistory(page: Page) {
  await page.getByTestId("km-nav-history").click();
  await expect(page).toHaveURL(/\/history(?:#|$)/);
  const history = page.getByTestId("km-screen-history");
  await expect(
    history.getByRole("textbox", { name: "Search History", exact: true }).filter({ visible: true }),
  ).toBeVisible();
  return history;
}

async function assertNothingRetained(page: Page) {
  const { catalog, legacy } = await retainedSnapshot(page);
  for (const [name, snapshot] of [
    ["catalog", catalog],
    ["legacy", legacy],
  ] as const) {
    expect(snapshot, `${name} has no persisted transcript headers or segments`).toEqual({
      entries: 0,
      segments: 0,
      words: [],
    });
  }
  return { catalog, legacy };
}

async function emptyOnReopen(f: ConsentRoom, who: "host" | "peer") {
  const fresh = await f.reopen(who);
  const history = await openHistory(fresh);
  const stores = await assertNothingRetained(fresh);
  await expect(history.getByTestId("km-history-open-transcript")).toHaveCount(0);
  return { coldStart: true, stores };
}
async function markers(f: ConsentRoom, text: string, id: number) {
  const observed = await seen(f.host.page);
  const part = [...new Set(observed.preview.map((x) => x.trim()))].filter(
    (x) =>
      x.length >= 7 &&
      norm(x).split(" ").length >= 2 &&
      norm(text).includes(norm(x)) &&
      norm(x) !== norm(text),
  );
  if (!part.length)
    throw blocked("no distinct, sufficiently specific provisional marker was observed");
  return [...part, text, `"segmentId":${id}`, `"lineId":${id}`];
}
export async function retainCase(
  browser: Browser,
  url: string | undefined,
  info: TestInfo,
  negative: boolean,
) {
  const errors: unknown[] = [];
  async function observe(name: string, exercise: () => Promise<void>) {
    try {
      await exercise();
      await attachJson(info, `${name}-outcome.json`, { status: "PASS" });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await attachJson(info, `${name}-outcome.json`, {
        status: reason.includes("BLOCKED:") ? "BLOCKED" : "FAIL",
        reason,
      });
      const evidence = process.env["MR_B4_EVIDENCE"];
      if (evidence && existsSync(join(evidence, "unsafe-stop"))) throw error;
      errors.push(error);
    }
  }
  function exercise(use: (room: ConsentRoom) => Promise<void>) {
    return withRoom(browser, url, info, use, true);
  }
  async function prepareRoom(f: ConsentRoom, label: string, retain: boolean) {
    const bystander = await f.createPeer("Sage");
    await joinRoom(bystander, f.room);
    await prepare(f, info);
    await grantWithBystander(f, info, label, [f.peer, bystander], retain);
    return bystander;
  }

  if (negative) {
    await observe("omitted-save-action", () =>
      exercise(async (f) => {
        const bystander = await prepareRoom(f, "omitted-save-action", true);
        const host = f.host.page;
        const spoken = await utter(f, f.peer.page, utterances[1]);
        await expect(saveButton(host)).toBeEnabled();
        await assertNothingRetained(host);
        await observe("omitted-save-egress", async () => {
          const network = await assertRetentionChannels(
            f.host,
            bystander,
            await markers(f, spoken.text, spoken.id),
          );
          await attachJson(info, "omitted-save-egress.json", network);
        });
        await observe("omitted-save-cold-reopen", async () => {
          await leave(host);
          await attachJson(info, "omitted-save-action.json", await emptyOnReopen(f, "host"));
        });
        await observe("unrelated-cold-profile", async () => {
          await leave(f.peer.page);
          await attachJson(info, "unrelated-cold-profile.json", await emptyOnReopen(f, "peer"));
        });
      }),
    );
  } else {
    await observe("explicit-save", () =>
      exercise(async (f) => {
        const bystander = await prepareRoom(f, "explicit-save", true);
        const host = f.host.page;
        const approved = await utter(f, f.peer.page, utterances[1]);
        await expect(saveButton(host)).toBeEnabled();
        await assertNothingRetained(host);
        const rows = await saveAndInspect(f, approved);
        const row = rows.find((line) => line.id === approved.id);
        if (!row) throw new Error("accepted line lacks durable row");
        await observe("explicit-save-egress", async () => {
          const network = await assertRetentionChannels(f.host, bystander, [
            ...(await markers(f, approved.text, approved.id)),
            row.entry,
          ]);
          await attachJson(info, "explicit-save-egress.json", network);
        });
        await observe("unrelated-cold-profile", async () => {
          await leave(f.peer.page);
          const after = await emptyOnReopen(f, "peer");
          await attachJson(info, "unrelated-cold-profile.json", after);
        });
        await leave(host);
        const cold = await reopenSaved(f);
        expect(cold).toEqual(rows);
        await attachJson(info, "explicit-save-and-cold-reopen.json", {
          approved,
          rows,
          cold,
        });
      }),
    );
    await observe("quota-denial", () =>
      exercise(async (f) => {
        const bystander = await prepareRoom(f, "quota-initial-save", true);
        const host = f.host.page;
        const approved = await utter(f, f.peer.page, utterances[1]);
        const rows = await saveAndInspect(f, approved);
        await grantWithBystander(f, info, "quota-resume", [f.peer, bystander], true, true);
        const next = await utter(f, host, utterances[2]);
        const denied = await denyTranscriptDurability(host, "history");
        await saveButton(host).click();
        await expect(panel(host).getByText(/Save could not be verified/)).toBeVisible();
        await expect(panel(host).getByText("Saved. Reopen it in History.")).toBeHidden();
        expect(await denied(), "independent quota witness").toBe(true);
        await leave(host);
        const cold = await reopenSaved(f);
        expect(cold).toEqual(rows);
        expect(cold.some((r) => r.id === next.id)).toBe(false);
        await attachJson(info, "quota-denial.json", {
          rows,
          cold,
          deniedSaveId: next.id,
        });
      }),
    );
  }

  // Use a fresh origin profile with a real capture grant and no permission to save.
  await observe("capture-only", () =>
    exercise(async (f) => {
      const bystander = await prepareRoom(f, "capture-only", false);
      const captureOnly = await utter(f, f.host.page, utterances[0]);
      await expect(saveButton(f.host.page)).toBeHidden();
      await observe("capture-only-egress", async () => {
        const network = await assertRetentionChannels(
          f.host,
          bystander,
          await markers(f, captureOnly.text, captureOnly.id),
        );
        await attachJson(info, "capture-only-egress.json", network);
      });
      await leave(f.host.page);
      await attachJson(info, "capture-only.json", {
        after: await emptyOnReopen(f, "host"),
        captureOnly,
      });
    }),
  );

  const failed = errors.find(
    (error) => !(error instanceof Error && error.message.includes("BLOCKED:")),
  );
  if (failed) throw failed;
  if (errors.length) throw errors[0];
}

const saveButton = (page: Page) =>
  panel(page).getByRole("button", { name: "Save a copy in this browser" });

async function saveAndInspect(f: ConsentRoom, approved: Awaited<ReturnType<typeof utter>>) {
  const host = f.host.page;
  await panel(host).getByRole("button", { name: "Pause", exact: true }).click();
  await expect(state(host, "Paused")).toBeVisible();
  await saveButton(host).click();
  await expect(panel(host).getByText("Saved. Reopen it in History.")).toBeVisible();
  const rows = await storedRows(host);
  const row = rows.find((line) => line.id === approved.id);
  if (!row) throw new Error("accepted line lacks durable row");
  expect(row.occurrence, "the saved segment is linked to its authorized meeting").toBeTruthy();
  expect(row.text).toBe(approved.text);
  expect(row.speaker).toBe(f.peer.name);
  expect(row.start).toBeGreaterThanOrEqual(approved.emitted - f.joined[1] - 4000);
  expect(row.end).toBeLessThanOrEqual(approved.emitted - f.joined[0] + 4000);
  expect(row.end).toBeGreaterThan(row.start);
  const approvedFinals = (await seen(host)).final.map(norm);
  expect(
    rows.every((line) => approvedFinals.includes(norm(line.text))),
    "only actual settled results were retained",
  ).toBe(true);
  return rows;
}

async function reopenSaved(f: ConsentRoom) {
  const fresh = await f.reopen("host");
  const history = await openHistory(fresh);
  const saved = await storedRows(fresh);
  const occurrence = saved.find((line) => /send the notes/i.test(line.text))?.occurrence;
  if (!occurrence) throw new Error("Reopened marker has no durable meeting occurrence");
  const entry = history
    .getByTestId("km-history-entry")
    .and(fresh.locator(`[data-history-id="${occurrence}"]`));
  await entry.getByTestId("km-history-open-transcript").click();
  await history.getByLabel("Find in transcript").fill("send the notes");
  await expect(history.locator(".hw-turn mark[data-current]")).toHaveText("send the notes", {
    ignoreCase: true,
  });
  return saved;
}
