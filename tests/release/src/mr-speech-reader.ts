import { expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { completedKmtSearch } from "./kmt-search-witness.ts";
import { type Cue, latencyCues, readerCues } from "./mr-speech-corpus.ts";
import {
  align,
  alignReaderControlCue10,
  alignReaderSeedInteriorWindows,
  bins,
  clock,
  interruptSearch,
  type Render,
  renders,
  searchInterrupted,
  speechTransport,
} from "./mr-speech-media.ts";
import { type SpeechRoom, sayAndSettle, schedule, speechMediaState } from "./mr-speech-room.ts";
import { blocked } from "./release-env.ts";

const box = (p: Page) => p.getByRole("region", { name: "Transcript turns" });
const query = (p: Page) => p.getByRole("searchbox", { name: "Search this meeting" });
const jump = (p: Page) => p.getByRole("button", { name: /Jump to live/ });
async function position(page: Page) {
  return box(page).evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const first = [...el.querySelectorAll<HTMLElement>("li")].find(
      (row) => row.getBoundingClientRect().bottom > top,
    );
    const last = el.querySelector("li:last-child");
    return {
      id: first?.dataset["lineId"],
      offset: (first?.getBoundingClientRect().top ?? 0) - top,
      bottom: el.scrollHeight - el.clientHeight - el.scrollTop,
      tail: last?.getAttribute("data-line-id"),
      tailVisible:
        !!last && last.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom,
    };
  });
}
async function fillTimeline(
  room: SpeechRoom,
  n: number,
  purpose: "reading" | "reading-control" | "search" = "reading",
) {
  const ledger = [];
  for (let i = 0; i < n; i++) {
    const source = i % 2 === 0 ? room.a : room.b;
    const cue = latencyCues[i % latencyCues.length] as Cue;
    const cue10Control = purpose === "reading-control" && cue.key === "10";
    const fallback = cue10Control
      ? alignReaderControlCue10
      : purpose === "search" && (cue.key === "02" || cue.key === "18")
        ? alignReaderSeedInteriorWindows
        : undefined;
    const turn = await sayAndSettle(source, room.a, cue, room.info, "distinct-turn", fallback);
    if (
      (cue.key === "02" || cue10Control) &&
      turn.alignment.method === "concordant-interior-source-windows"
    ) {
      const { peers } = await speechMediaState(room);
      const devon = peers.filter((peer) => peer.label?.split(", ", 1)[0] === "Devon");
      let reply: ReturnType<typeof exactFinalReply>;
      let settledRow: Render | undefined;
      if (cue10Control) {
        settledRow = (await renders(room.a, turn.at)).find(
          (row) => row.id === turn.id && !row.partial && !row.gap && row.speaker === "Devon",
        );
        if (settledRow?.word === cue.text) {
          reply = exactFinalReply(
            await speechTransport(room.a, turn.at),
            cue.text,
            turn.at,
            settledRow.at,
          );
        }
      } else {
        reply = exactFinalReply(await speechTransport(room.a, turn.at), cue.text, turn.at);
        settledRow =
          reply &&
          (await renders(room.a, reply.at)).find(
            (row) =>
              row.id === turn.id &&
              !row.partial &&
              row.speaker === "Devon" &&
              row.word === cue.text,
          );
      }
      const witness = cue10Control
        ? "reader-control-seed-cue-10-source.json"
        : `search-seed-${i}-cue-02-source.json`;
      await attachJson(room.info, witness, {
        ...(cue10Control ? { alignment: turn.alignment } : {}),
        lineId: turn.id,
        track: turn.track,
        devonTracks: devon.map((peer) => peer.audio?.id),
        request: reply?.request,
        worker: reply?.worker,
        settledAt: settledRow?.at,
      });
      if (devon.length !== 1 || devon[0]?.audio?.id !== turn.track || !reply || !settledRow) {
        throw blocked(
          cue10Control
            ? "cue 10 interior evidence did not identify Devon's track and exact settled worker result"
            : "cue 02 interior evidence did not identify Devon's track and exact settled worker result",
        );
      }
    }
    ledger.push({ cue: cue.key, ...turn });
  }
  return ledger;
}
async function scrollUp(page: Page) {
  await box(page).hover();
  await page.mouse.wheel(0, -1200);
  await expect(jump(page)).toBeVisible();
}
export async function readEarlier(room: SpeechRoom, info: TestInfo, control = false) {
  const { a, b } = room;
  const seed = await fillTimeline(room, 12, control ? "reading-control" : "reading");
  if (!control) await scrollUp(a);
  const before = await position(a);
  if (!control && before.bottom < 80)
    throw blocked("fixed reading fixture did not produce an earlier scroll position");
  const initial = await clock(a);
  const afterFirst = await sayAndSettle(a, a, readerCues.later, info);
  if (!control) await expect(jump(a)).toContainText("1 new");
  else await expect(jump(a)).toHaveCount(0);
  const afterSecond = await sayAndSettle(b, a, readerCues.final, info);
  if (!control) await expect(jump(a)).toContainText("2 new");
  else await expect(jump(a)).toHaveCount(0);
  const end = await position(a);
  const updates = (await renders(a, initial)).filter(
    (r) => r.id === afterFirst.id || r.id === afterSecond.id,
  );
  await attachJson(info, "reading-position.json", {
    seed,
    before,
    afterFirst,
    afterSecond,
    end,
    updates,
  });
  expect(afterFirst.id).not.toBe(afterSecond.id);
  const revised = [afterFirst.id, afterSecond.id].some(
    (id) => new Set(updates.filter((r) => r.partial && r.id === id).map((r) => r.word)).size >= 2,
  );
  if (!revised)
    throw blocked("two settled cues observed but no provisional revision was witnessed");
  const firstPreviews = updates.filter((r) => r.id === afterFirst.id && r.partial);
  expect(firstPreviews.every((r) => !/[1-9]\d* new/.test(r.pill))).toBe(true);
  if (control) {
    expect(updates.every((r) => r.pill === "")).toBe(true);
    expect(end.tail).toBe(afterSecond.id);
    expect(end.tailVisible).toBe(true);
    return;
  }
  expect(end.id).toBe(before.id);
  expect(Math.abs(end.offset - before.offset)).toBeLessThanOrEqual(1);
  await jump(a).click();
  await expect(jump(a)).toHaveCount(0);
  expect((await position(a)).tailVisible).toBe(true);
  await scrollUp(a);
  await box(a).focus();
  await a.keyboard.press("Control+End");
  await expect(jump(a)).toHaveCount(0);
  const extra = await sayAndSettle(a, a, readerCues.next, info);
  await expect(jump(a)).toHaveCount(0);
  const resumed = await position(a);
  expect(resumed.tail).toBe(extra.id);
  expect(resumed.tailVisible).toBe(true);
}

function exactFinalReply(
  events: Awaited<ReturnType<typeof speechTransport>>,
  text: string,
  at: number,
  firstSettlementAt?: number,
) {
  const matches = (event: (typeof events)[number]) => {
    const output = event.output;
    if (
      event.at < at ||
      event.worker === undefined ||
      event.request === undefined ||
      typeof output !== "object" ||
      output === null ||
      !("ok" in output) ||
      output.ok !== true ||
      !("result" in output) ||
      !Array.isArray(output.result) ||
      output.result.length !== 1
    )
      return false;
    const turn: unknown = output.result[0];
    return (
      typeof turn === "object" &&
      turn !== null &&
      "text" in turn &&
      typeof turn.text === "string" &&
      turn.text.trim() === text &&
      events.some(
        (request) =>
          request.at >= at &&
          request.at < event.at &&
          request.kind === "final" &&
          request.worker === event.worker &&
          request.request === event.request,
      )
    );
  };
  if (firstSettlementAt === undefined) return events.find(matches);
  const replies = events.filter((event) => event.at <= firstSettlementAt && matches(event));
  return replies.length === 1 ? replies[0] : undefined;
}

export async function searchOccurrences(room: SpeechRoom, info: TestInfo) {
  const { a, b } = room;
  const prior = await sayAndSettle(a, a, readerCues.prior, info);
  const target = await sayAndSettle(b, a, readerCues.residency, info);
  const next = await sayAndSettle(a, a, readerCues.next, info);
  const normalized = (target.text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (normalized?.join(" ") !== "residency matters residency matters")
    throw blocked("ASR fixture did not settle both source phrases in one line");
  const ledger = await fillTimeline(room, 42, "search");
  const row = box(a).locator('li[data-line-id="' + target.id + '"]');
  await expect(row).toHaveCount(0);
  const sqlBefore = await completedKmtSearch(a);
  await query(a).fill("ReSiDeNcY");
  await expect(a.getByText("1 of 2", { exact: true })).toBeVisible();
  await expect(row.locator("mark")).toHaveCount(2);
  await expect(row.locator("mark").nth(0)).toHaveAttribute("data-current", "true");
  await expect(row.locator("mark")).toHaveText([/^residency$/i, /^residency$/i]);
  const surrounding = await row.evaluate((row) => [
    row.previousElementSibling?.getAttribute("data-line-id"),
    row.nextElementSibling?.getAttribute("data-line-id"),
  ]);
  expect(surrounding).toEqual([prior.id, next.id]);
  await query(a).press("Enter");
  await expect(a.getByText("2 of 2", { exact: true })).toBeVisible();
  await expect(row.locator("mark").nth(1)).toHaveAttribute("data-current", "true");
  await query(a).press("Shift+Enter");
  await expect(a.getByText("1 of 2", { exact: true })).toBeVisible();
  await expect(row.locator("mark").nth(0)).toHaveAttribute("data-current", "true");
  const sqlBeforeCue = await completedKmtSearch(a);
  const before = await position(a);
  const cue = readerCues.final;
  const { at, wav } = await schedule(b, a, cue);
  await expect
    .poll(async () => Boolean(exactFinalReply(await speechTransport(a, at), cue.text, at)), {
      timeout: 16000,
    })
    .toBe(true)
    .catch(() => {});
  const transport = await speechTransport(a, at);
  const reply = exactFinalReply(transport, cue.text, at);
  const alignment = align(await bins(a, at - 250), wav.envelope, wav.onset, false, at);
  if (!reply || !alignment) {
    await attachJson(info, "reader-cue-" + cue.key + "-unproved.json", {
      cue: cue.key,
      at,
      expected: cue.text,
      alignment,
      transport,
    });
    throw blocked("search cue lacked correlated remote PCM and exact final worker output");
  }
  // Settlement refreshes the current query without moving its earlier window.
  await expect
    .poll(async () => (await completedKmtSearch(a)).live, { timeout: 16000 })
    .toBeGreaterThan(sqlBeforeCue.live);
  const after = await position(a);
  expect(after.id).toBe(before.id);
  expect(Math.abs(after.offset - before.offset)).toBeLessThanOrEqual(1);
  await expect(query(a)).toHaveValue("ReSiDeNcY");
  await expect(a.getByText("1 of 2", { exact: true })).toBeVisible();
  await query(a).fill("residency matters");
  await expect(a.getByText("1 of 2", { exact: true })).toBeVisible();
  await expect(row.locator("mark")).toHaveText([/^residency matters$/i, /^residency matters$/i]);
  // The original hit pins an earlier 40-row window. Seek the exact new
  // phrase through the real settled index, then verify the same row at live.
  const sqlBeforeFinal = await completedKmtSearch(a);
  await query(a).fill("final invoice");
  await expect(a.getByText("1 of 1", { exact: true })).toBeVisible();
  const finalMark = a.locator("mark[data-current]").filter({ hasText: /^final invoice$/i });
  const finalRow = box(a).locator("li[data-line-id]").filter({ has: finalMark });
  await expect(finalRow.locator("p:not([data-provisional])")).toHaveText(cue.text);
  const finalId = await finalRow.getAttribute("data-line-id");
  expect(finalId).toBeTruthy();
  expect([prior, target, next, ...ledger].some((turn) => turn.id === finalId)).toBe(false);
  const renderedSettled = (await renders(a, reply.at)).find(
    (item) =>
      item.id === finalId && !item.partial && item.speaker === "Devon" && item.word === cue.text,
  );
  if (!renderedSettled)
    throw blocked("settled search hit lacked an exact remote rendered row observation");
  const sqlAfterFinal = await completedKmtSearch(a);
  expect(sqlAfterFinal.live).toBeGreaterThan(sqlBeforeFinal.live);
  await query(a).press("Escape");
  await expect(query(a)).toHaveValue("");
  await expect(jump(a)).toHaveCount(0);
  const tail = box(a).locator("li").last();
  await expect(tail).toHaveAttribute("data-line-id", renderedSettled.id);
  await expect(tail.locator("p:not([data-provisional])")).toHaveText(cue.text);
  expect((await position(a)).tailVisible).toBe(true);
  const sqlAfter = await completedKmtSearch(a);
  expect(sqlAfter.live).toBeGreaterThan(sqlBefore.live);
  await attachJson(info, "search-context.json", {
    prior,
    target,
    next,
    ledger,
    surrounding,
    before,
    after,
    duringSearch: {
      at,
      alignment,
      reply,
      renderedSettled,
      sqlBeforeCue,
      sqlBeforeFinal,
      sqlAfterFinal,
    },
    sqlBefore,
    sqlAfter,
  });
}

export async function rejectSearch(room: SpeechRoom, info: TestInfo) {
  const { a, b } = room;
  const target = await sayAndSettle(b, a, readerCues.residency, info);
  const larger = await sayAndSettle(a, a, readerCues.larger, info);
  if (!/cupboards/i.test(larger.text ?? "") || !/residency matters/i.test(target.text ?? ""))
    throw blocked("negative lexical fixture lacks its known source terms");
  for (const term of ["are cupboards", "cupboard", "quasar"]) {
    await query(a).fill(term);
    await expect(a.getByText("No matches", { exact: true })).toBeVisible();
    await expect(box(a).locator("mark")).toHaveCount(0);
  }
  // Arm the real PGlite query before playback. The browser-side observer
  // captures the query result and provisional row in the same snapshot.
  await query(a).fill("green");
  await expect(a.getByText("No matches", { exact: true })).toBeVisible();
  await box(a).hover();
  const beforeCue = await position(a);
  const { at, wav } = await schedule(a, a, latencyCues[0]);
  const isProvisionalTarget = (row: Render) =>
    row.search?.term === "green" &&
    row.speaker === "You" &&
    row.partial &&
    /\bgreen\b/i.test(row.word);
  const appeared = await expect
    .poll(async () => (await renders(a, at)).some(isProvisionalTarget), {
      intervals: [25, 50, 100],
      timeout: 9000,
    })
    .toBe(true)
    .then(
      () => true,
      () => false,
    );
  if (appeared) {
    // The reader holds its scroll anchor during search. Bring the new row
    // into view while it is still provisional, using the scrollable reader.
    await a.mouse.wheel(0, 1200);
    await expect
      .poll(
        async () => (await renders(a, at)).some((row) => isProvisionalTarget(row) && row.visible),
        {
          intervals: [25, 50, 100],
          timeout: 4000,
        },
      )
      .toBe(true)
      .catch(() => {});
  }
  const observations = (await renders(a, at)).filter(isProvisionalTarget);
  const provisional = observations.filter((row) => row.visible);
  const afterScroll = await position(a);
  const remainingAudio = at + wav.duration + 160 - (await clock(a));
  if (remainingAudio > 0) await a.waitForTimeout(remainingAudio);
  const alignment = align(await bins(a, at - 250), wav.envelope, wav.onset, true, at);
  await attachJson(info, "active-provisional-search.json", {
    at,
    beforeCue,
    afterScroll,
    alignment,
    observations,
    transport: await speechTransport(a, at - 250),
  });
  const [firstProvisional] = provisional;
  if (!alignment || !firstProvisional)
    throw blocked(
      "the authorized cue and a visible provisional target were not observed together during its real query",
    );
  for (const row of provisional) expect(row.search?.marks).toEqual([]);
  expect(provisional.some((row) => row.search?.status === "No matches")).toBe(true);
  await expect(a.getByText("1 of 1", { exact: true })).toBeVisible({
    timeout: 14000,
  });
  const row = box(a).locator(`li[data-line-id="${firstProvisional.id}"]`);
  await expect(row.locator("p[data-provisional]")).toHaveCount(0);
  await expect(row.locator("mark")).toHaveText(/^green$/i);
  await interruptSearch(a);
  await query(a).fill("residency");
  await expect
    .poll(() => searchInterrupted(a), {
      message: "actual query reached interrupted search worker",
    })
    .toBe(true);
  await expect(a.getByText(/Search unavailable/)).toBeVisible({
    timeout: 30000,
  });
  await expect(a.getByText("No matches", { exact: true })).toHaveCount(0);
  const sqlBeforeRetry = await completedKmtSearch(a);
  await query(a).fill("green");
  await expect(a.getByText("1 of 1", { exact: true })).toBeVisible({
    timeout: 30000,
  });
  await expect(row.locator("mark")).toHaveText(/^green$/i);
  const sqlAfterRetry = await completedKmtSearch(a);
  expect(sqlAfterRetry.live).toBeGreaterThan(sqlBeforeRetry.live);
  await room.nextMeeting();
  await sayAndSettle(a, a, readerCues.final, info);
  await query(a).fill("residency");
  await expect(a.getByText("No matches", { exact: true })).toBeVisible();
  await attachJson(info, "search-negative.json", {
    target,
    larger,
    deniedTerms: ["cupboard", "quasar", "reversed phrase", "provisional green"],
    workerFaultObserved: true,
    sameRoomRetry: { lineId: firstProvisional.id, sqlBeforeRetry, sqlAfterRetry },
  });
}
