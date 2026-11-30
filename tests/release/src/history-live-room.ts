import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, chromium, expect, type Page, type TestInfo } from "@playwright/test";
import { AUTOPLAY_ALLOWED_ARG, FAKE_MEDIA_ARGS } from "./browser-args.ts";
import { attachJson } from "./evidence.ts";
import { catalogSql } from "./history-catalog-sql.ts";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";
import { observeInput } from "./history-live-input.ts";
import {
  recordHistoryMicrophoneFailure,
  waitForHistoryMicrophones,
} from "./history-live-readiness.ts";
import { panel } from "./kmt-flow.ts";
import { observeAudio, observeVideo, remoteTiles } from "./media-probes.ts";
import { leave } from "./meeting-flow.ts";
import { allow, openTranscript, requestBox, state } from "./mr-consent-fixture.ts";
import { blocked } from "./release-env.ts";
import {
  contextDefaults,
  joinRoom,
  type Participant,
  participantInContext,
  startRoom,
} from "./wc-room.ts";
import { CHAT } from "./wc-test-ids.ts";

export async function unsafe(reason: string): Promise<never> {
  const evidence = process.env["HISTORY_B4_EVIDENCE"];
  if (evidence) await writeFile(join(evidence, "unsafe-stop"), `${reason}\n`);
  throw Error(`UNSAFE: ${reason}`);
}
export const privateMoss = "private moss https://example.invalid/ <b>not a link</b>";
export const literal = (s: string) => `'${s.replaceAll("'", "''")}'`;
export interface Room {
  a: Participant;
  b: Participant;
  c: Participant;
  code: string;
  cold: (name: string) => Promise<Participant>;
  proof: (p: Participant, tag: string) => Promise<{ id: string; epoch: string; originMs: number }>;
}
export async function withRoom(
  baseURL: string | undefined,
  info: TestInfo,
  run: (room: Room) => Promise<void>,
  beforeJoin?: (a: Participant) => Promise<void>,
) {
  if (!baseURL || historyEvidenceOrigin(baseURL) !== historyEvidenceOrigin())
    throw blocked("History live fixtures require the run-owned packaged stack");
  const dir = await mkdtemp(join(tmpdir(), "history-room-"));
  const contexts = new Map<string, BrowserContext>();
  const cold = async (name: string) => {
    await contexts.get(name)?.close();
    contexts.delete(name);
    const spki = process.env["HISTORY_SFU_SPKI"];
    const ctx = await chromium.launchPersistentContext(join(dir, name), {
      ...contextDefaults(baseURL),
      headless: false,
      args: [
        ...FAKE_MEDIA_ARGS,
        AUTOPLAY_ALLOWED_ARG,
        ...(spki ? [`--ignore-certificate-errors-spki-list=${spki}`] : []),
      ],
    });
    contexts.set(name, ctx);
    await observeInput(ctx);
    return participantInContext(ctx, name);
  };
  try {
    const a = await cold("Ada"),
      b = await cold("Ben"),
      c = await cold("Cam");
    await beforeJoin?.(a);
    const code = await startRoom(a);
    await joinRoom(b, code);
    await joinRoom(c, code);
    try {
      for (const p of [a, b, c]) {
        const tiles = remoteTiles(p.page);
        await expect(tiles).toHaveCount(2);
        for (const tile of await tiles.all()) {
          await expect
            .poll(
              async () =>
                (await observeAudio(tile)).liveAudioTrack &&
                (await observeVideo(tile)).videoWidth > 0,
            )
            .toBe(true);
        }
      }
    } catch (error) {
      await recordHistoryMicrophoneFailure([a, b, c], info, error);
      throw error;
    }
    const proof: Room["proof"] = async (p, tag) => {
      await expect
        .poll(
          () =>
            catalogSql(
              p.page,
              "SELECT column_name FROM information_schema.columns " +
                "WHERE table_schema='public' AND table_name='meeting_session' AND column_name='owner'",
            ),
          { message: "the packaged History catalog has installed the owner-scoped schema" },
        )
        .toEqual([["owner"]]);
      const readOwner = () =>
        p.page.evaluate(() => localStorage.getItem("km-transcript-local-guest-v1"));
      await expect
        .poll(readOwner, { message: "the admitted guest has a storage owner" })
        .toBeTruthy();
      const owner = await readOwner();
      if (!owner) throw blocked("admitted guest has no storage owner");
      const query =
        "SELECT id FROM public.meeting_session WHERE left_at IS NULL AND room_code=" +
        literal(code) +
        " AND owner=" +
        literal(owner);
      let visitIds: string[] = [];
      await expect
        .poll(
          async () => {
            const rows = await catalogSql(p.page, query);
            const issued = await p.page.evaluate(() =>
              window.__historyLive.ids.map((item) => item.id),
            );
            visitIds = rows.flat().filter((id) => issued.includes(id));
            return visitIds.length;
          },
          {
            message: "one occurrence issued in this visit has committed under the admitted guest",
          },
        )
        .toBe(1);
      const id = visitIds[0];
      if (!id) throw blocked("current visit lacks a committed occurrence");
      let flushedAt: number | undefined;
      await expect
        .poll(
          async () => {
            flushedAt = await p.page.evaluate(
              (id) => window.__historyLive.persistedMeetings[id],
              id,
            );
            return flushedAt;
          },
          {
            message:
              "History published its post-flush receipt for this independently issued occurrence",
          },
        )
        .toBeDefined();
      const { ids, documentOrigin } = await p.page.evaluate(() => ({
        ids: window.__historyLive.ids,
        documentOrigin: performance.timeOrigin,
      }));
      const index = ids.findIndex((item) => item.id === id);
      expect(
        index,
        "admission id independently observed from native UUID issuance",
      ).toBeGreaterThanOrEqual(0);
      const epoch = ids[index + 1];
      expect(epoch, "same admission produced a clock epoch").toBeDefined();
      if (!epoch) throw blocked("missing clock epoch for the independently issued visit");
      expect(flushedAt, "flush follows the visit's clock issuance").toBeGreaterThanOrEqual(
        epoch.at,
      );
      await attachJson(info, `${tag}-admission.json`, {
        code,
        id,
        epoch,
        issued: ids[index],
        documentOrigin,
        flushedAt,
        browser: p.context.browser()?.version(),
        headed: true,
      });
      return { id, epoch: epoch.id, originMs: epoch.at };
    };
    await run({ a, b, c, code, cold, proof });
  } finally {
    try {
      await Promise.all([...contexts.values()].map((ctx) => ctx.close()));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
async function closeOpenChat(page: Page) {
  const chat = page.getByTestId(CHAT.panel);
  if (await chat.isVisible()) {
    await page.getByRole("button", { name: "Close meeting panel", exact: true }).click();
    await expect(chat).toBeHidden();
  }
}

export async function leaveHistoryRoom(page: Page) {
  await closeOpenChat(page);
  await leave(page);
}

export async function transcribe(room: Room, retain: boolean, info: TestInfo) {
  const { a, b, c } = room;
  for (const participant of [a, b, c]) await closeOpenChat(participant.page);
  const hw = await a.page.evaluate(async () => ({
    ...(await window.__historyLive.gpu()),
    os: navigator.platform,
    browser: navigator.userAgent,
  }));
  await attachJson(info, retain ? "retained-device.json" : "ephemeral-device.json", hw);
  if (!hw.capable || /swiftshader|llvmpipe|software/i.test(JSON.stringify(hw.adapter)))
    throw blocked("headed Chromium lacks supported hardware WebGPU with shader-f16");
  await openTranscript(a.page);
  const download = panel(a.page).getByRole("button", {
    name: /Download English model.*MB/,
  });
  const ready = state(a.page, "Ready");
  await expect(download.or(ready)).toBeVisible();
  if (await download.isVisible()) await download.click();
  await expect(ready).toBeVisible({ timeout: 130_000 });
  await waitForHistoryMicrophones([a, b, c], info, "speech-consent-roster");
  if (retain) {
    await panel(a.page)
      .getByRole("checkbox", {
        name: "Also ask whether I may save a copy in this browser",
      })
      .check();
  }
  await panel(a.page).getByRole("button", { name: "Ask to transcribe", exact: true }).click();
  const prior = await a.page.evaluate(() => window.__historyLive.frames.length);
  if (prior > 0) await unsafe("speech capture observed before consent on a new admission");
  for (const peer of [b, c]) {
    if ((await a.page.evaluate(() => window.__historyLive.frames.length)) > prior)
      await unsafe("speech capture began before every guest consented");
    await expect(requestBox(peer.page)).toContainText(retain ? /save a copy/ : /discarded/);
    await allow(peer);
  }
  await expect(state(a.page, "Live")).toBeVisible();
}
export async function settled(page: Page, words: RegExp) {
  const hit = panel(page)
    .locator("li[data-line-id] p:not([data-provisional]):not([data-gap])")
    .filter({ hasText: words })
    .first();
  await expect(hit, "real local ASR settled the synthetic words").toBeVisible({
    timeout: 45_000,
  });
}
export async function save(page: Page) {
  const button = panel(page).getByRole("button", {
    name: "Save a copy in this browser",
  });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(
    panel(page).getByText(
      /^(Saved\. Reopen it in History\.|Your previous copy is saved in History\.)/,
    ),
  ).toBeVisible();
}
export async function find(page: Page, word: string) {
  const input = page
    .getByRole("textbox", { name: "Search History", exact: true })
    .filter({ visible: true });
  await input.fill(word);
  await input.press("Enter");
  const results = page.getByRole("region", { name: "Search results" });
  await expect(results).toContainText(`matching “${word}”`);
  return results;
}
