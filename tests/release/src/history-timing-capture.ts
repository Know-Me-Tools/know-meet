import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { catalogSql } from "./history-catalog-sql.ts";
import { decode } from "./history-live-decode.ts";
import { emitSpeech, type Phrase, source } from "./history-live-input.ts";
import { literal, type Room, save, settled, unsafe } from "./history-live-room.ts";
import { recordingObservations } from "./history-recording-observer.ts";
import { recordedFileBytes } from "./rc-outcomes-browser.ts";
import { blocked } from "./release-env.ts";
import { answerConsent, expectIndicator, requestRecording, stopRecording } from "./wc-recording.ts";
import { readTaps } from "./wc-taps.ts";
import { RECORDING } from "./wc-test-ids.ts";

async function captureSpeech(room: Room, phrase: Phrase, info: TestInfo) {
  const { a, b, c } = room;
  const initialStarts = (await readTaps(a.page)).recorder.started;
  await requestRecording(a.page);
  for (const p of [b, c]) {
    if ((await readTaps(a.page)).recorder.started > initialStarts)
      await unsafe("encoder began before every guest answered recording consent");
    await answerConsent(p.page, true);
  }
  for (const p of [a, b, c])
    await expectIndicator(p.page, true, `${p.name} observes consented recording`);
  const receipt = await emitSpeech(a.page, phrase, info);
  await settled(a.page, phrase === "return" ? /return the amber ledger/i : /^\s*amber ledger\b/i);
  await save(a.page);
  const ended =
    (await a.page.getByTestId(RECORDING.control).getAttribute("data-state")) === "on"
      ? await stopRecording(a.page)
      : null;
  await attachJson(info, `recording-${phrase}-events.json`, {
    receipt,
    ended,
  });
  return { receipt, ended };
}

export const recorded = (page: Page, id: string) =>
  catalogSql(
    page,
    "SELECT r.id,r.file_name,r.end_reason,r.timing::text FROM recording r JOIN meeting_recording_link l ON r.id=l.recording_id WHERE l.meeting_id=" +
      literal(id) +
      " ORDER BY r.started_at",
  );
export async function captureRecording(
  room: Room,
  phrase: Phrase,
  info: TestInfo,
  occurrence: string,
) {
  const page = room.a.page;
  const previous = new Set((await recorded(page, occurrence)).map((row) => row[0]));
  const since = await page.evaluate(() => performance.now());
  try {
    const speech = await captureSpeech(room, phrase, info);
    let rows: string[][] = [];
    await expect
      .poll(
        async () => {
          rows = (await recorded(page, occurrence)).filter(([id]) => !previous.has(id));
          return rows.length === 1 && Boolean(rows[0]?.[2]);
        },
        { timeout: 45_000, message: "A new clip must reach a real terminal index state" },
      )
      .toBe(true);
    const clipId = rows[0]?.[0];
    if (!clipId) throw blocked("Missing terminal recording identity");
    // The index publishes the terminal row before decoding the supplementary mix.
    // Give the real background writer its original observation window on this open document.
    const deadline = Date.now() + 45_000;
    while (rows[0]?.[2] === "stopped" && Date.now() < deadline) {
      const timing = rows[0][3];
      if (timing && JSON.parse(timing)?.evidence === "decoded-mix-correlation") {
        const { diagnostics } = await recordingObservations(page, since);
        if (
          diagnostics.some(
            ({ detail }) => detail.clipId === clipId && detail.kind === "timing-index",
          )
        )
          break;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      rows = (await recorded(page, occurrence)).filter(([id]) => id === clipId);
    }
    const observation = await recordingObservations(page, since);
    const frames = await page.evaluate(
      (start) => window.__historyLive.frames.filter((frame) => frame.at >= start),
      since,
    );
    return {
      ...speech,
      clipId,
      observation,
      frames,
      beforeRequest: since,
      phrase,
      openTiming: rows[0]?.[3],
    };
  } finally {
    const [observed, terminal] = await Promise.allSettled([
      recordingObservations(page, since),
      recorded(page, occurrence).then((rows) => rows.filter(([id]) => !previous.has(id))),
    ]);
    await attachJson(info, `recording-${phrase}-finalization.json`, {
      observation: observed.status === "fulfilled" ? observed.value : String(observed.reason),
      rows: terminal.status === "fulfilled" ? terminal.value : String(terminal.reason),
    });
  }
}

export async function decodeColdClip(page: Page, row: string[], phrase: Phrase, info: TestInfo) {
  const [clipId, file, endReason, timing] = row;
  if (!file) throw blocked("Missing cold OPFS file name");
  const bytes = Buffer.from(await recordedFileBytes(page, file));
  const path = info.outputPath(`${phrase}-finalized.webm`);
  await writeFile(path, bytes);
  const identity = {
    clipId,
    endReason,
    timing,
    bytes: bytes.length,
    opfsSha256: createHash("sha256").update(bytes).digest("hex"),
  };
  await attachJson(info, `${phrase}-cold-opfs.json`, identity);
  const decoded = decode(path, source(phrase).reference);
  await attachJson(info, `${phrase}-cold-decode.json`, { ...identity, decoded });
  return { bytes, decoded };
}
