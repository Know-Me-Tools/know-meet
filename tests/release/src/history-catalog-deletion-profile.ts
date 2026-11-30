import { expect, type Page, type TestInfo } from "@playwright/test";
import {
  catalogSql,
  historySql,
  ledger,
  openLegacyObserver,
  quote,
  seedHistory,
  volumeLedger,
} from "./history-catalog-fixture";
import { installReleasedWriter, prepareReleasedOwner } from "./history-catalog-released";
import { catalogState, reopenAfterLeaderExit } from "./history-catalog-reopen";
import {
  awaitDurableStage,
  fullImportRows,
  migrationJournal,
  observeDurableStage,
} from "./history-catalog-stage";

const group = "know-meet-local-transcripts-v1";
export async function importedDeletionProfile(page: Page, info: TestInfo, label: string) {
  await prepareReleasedOwner(page, ledger.owner);
  const release = await installReleasedWriter(page.context());
  const sourceTab = await page.context().newPage();
  const timestamp = new Date(await page.evaluate(() => Date.now()));
  const standalone = volumeLedger(timestamp).find((item) => item.id === ledger.standalone);
  if (!standalone) throw Error("Missing standalone fixture definition");
  const savedAt = new Date(standalone.at).toISOString();
  await observeDurableStage(page);
  let stage: Awaited<ReturnType<typeof awaitDurableStage>>;
  try {
    const source = await release.releasedPage(sourceTab);
    const lines = ledger.words.map((w) => ({
      ...w,
      text: w.text.replace("amber", "indigo"),
      gap: false,
    }));
    await source.save(
      ledger.owner,
      { id: ledger.standalone, label: standalone.title, savedAt, incomplete: true },
      lines,
    );
    await sourceTab.evaluate(
      (key) => localStorage.setItem("km-transcript-local-guest-v1", key),
      ledger.otherOwner,
    );
    await source.save(
      ledger.otherOwner,
      {
        id: ledger.otherTranscript,
        label: "Foreign owner's transcript",
        savedAt,
        incomplete: true,
      },
      ledger.words.map((w) => ({ ...w, text: `foreigncanary ${w.id}`, gap: false })),
    );
    await sourceTab.evaluate(
      (key) => localStorage.setItem("km-transcript-local-guest-v1", key),
      ledger.owner,
    );
    const owned = await catalogSql(
      sourceTab,
      `SELECT e.id,e.label,e.saved_at,l.id,l.text FROM speech_entries e JOIN speech_lines l ON l.owner=e.owner AND l.entry=e.id WHERE e.owner=${quote(ledger.owner)} ORDER BY l.id`,
      group,
    );
    expect(owned).toEqual(
      lines.map((l) => [ledger.standalone, standalone.title, savedAt, String(l.id), l.text]),
    );
    await page.goto("/history");
    stage = await awaitDurableStage(page, info, label);
  } finally {
    await sourceTab.close();
  }
  await reopenAfterLeaderExit(page);
  await expect.poll(() => catalogState(page), { timeout: 60_000 }).toEqual([["clean"]]);
  const journal = await migrationJournal(page);
  const destination = await fullImportRows(page, "catalog");
  await info.attach(`${label}-after-leader-exit`, {
    body: JSON.stringify({ journal, destination }),
    contentType: "application/json",
  });
  expect(journal.stagedBoot).toBe(stage.journal.stagedBoot);
  expect(journal.runningBoot).not.toBe(stage.journal.runningBoot);
  expect(destination).toEqual(stage.source);
  expect(
    await historySql(
      page,
      `SELECT id,label,saved_at,occurrence_id FROM history_transcript WHERE owner=${quote(ledger.owner)}`,
    ),
  ).toEqual([[ledger.standalone, standalone.title, savedAt, ""]]);
  await seedHistory(page, { importedStandalone: true });
  return release;
}
export async function legacyDeletionSnapshot(page: Page) {
  const close = await openLegacyObserver(page);
  try {
    return await catalogSql(
      page,
      `SELECT e.owner,e.id,e.label,e.saved_at,e.incomplete,l.id,l.start_ms,l.end_ms,l.text,l.speaker,l.gap
      FROM speech_entries e LEFT JOIN speech_lines l ON l.owner=e.owner AND l.entry=e.id
      WHERE e.owner IN (${quote(ledger.owner)},${quote(ledger.otherOwner)}) ORDER BY e.owner,e.id,l.id`,
      group,
    );
  } finally {
    await close();
  }
}
