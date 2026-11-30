import { expect, type Page, type TestInfo } from "@playwright/test";
import { catalogSql, fixtureId, historySql, ledger, quote } from "./history-catalog-fixture";
import {
  installReleasedWriter,
  type LegacyEntry,
  type LegacyLine,
  prepareReleasedOwner,
} from "./history-catalog-released";

export const group = "know-meet-local-transcripts-v1";
export const who = quote(ledger.owner);
const at = Date.UTC(2024, 5, 1, 12);
const header = (n: number, label: string, time = at): LegacyEntry => ({
  id: fixtureId(n),
  label,
  savedAt: new Date(time).toISOString(),
  incomplete: true,
});
export const first = header(200, "Retained discussion");
export const unique = header(201, "Original words", at + 20_000);
export const deleted = header(202, "Removed at source");
export const foreign = header(203, "Foreign source");
export const words = (text: string): LegacyLine[] => [
  { id: 31, startMs: 1015, endMs: 2017, speaker: "Ada", text, gap: false },
  { id: 900, startMs: 2017, endMs: 2217, speaker: null, text: "", gap: true },
  { id: 43, startMs: 2401, endMs: 3022, speaker: null, text: "café <i>literal</i>", gap: false },
];
export const expectedRows = (entries: [LegacyEntry, string][]) =>
  entries
    .flatMap(([e, m]) =>
      words(m).map((l) => [
        e.id,
        e.label,
        e.savedAt,
        "t",
        String(l.id),
        String(l.startMs),
        String(l.endMs),
        l.text,
        l.gap ? "t" : "f",
        l.speaker ?? "",
      ]),
    )
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || Number(a[5]) - Number(b[5]));
export function rows(
  page: Page,
  db: "old" | "new",
  owner = String(ledger.owner),
  committedSelect = false,
) {
  const catalog = db === "new",
    entry = catalog ? "history_transcript" : "speech_entries",
    line = catalog ? "history_segment" : "speech_lines";
  return catalogSql(
    page,
    `SELECT e.id,e.label,e.saved_at,e.incomplete,s.id,s.start_ms,s.end_ms,s.text,s.gap,s.speaker
    FROM ${entry} e JOIN ${line} s ON s.owner=e.owner AND s.${catalog ? "entry_id" : "entry"}=e.id
    WHERE e.owner=${quote(owner)} ORDER BY e.id,s.start_ms,s.id`,
    catalog ? "know-meet-history" : group,
    committedSelect,
  );
}
export async function entryIds(
  page: Page,
  store: "old" | "new",
  owner = String(ledger.owner),
  committedSelect = false,
) {
  return catalogSql(
    page,
    `SELECT id FROM ${store === "old" ? "speech_entries" : "history_transcript"} WHERE owner=${quote(owner)} ORDER BY id`,
    store === "old" ? group : "know-meet-history",
    committedSelect,
  );
}
export const row = (page: Page, title: string) =>
  page.getByTestId("km-history-entry-open").filter({ hasText: title });
// An actual released writer holds a PGlite leader. It saves the full ledger
// before a candidate tab opens, so the History UI never supplies its own oracle.
export async function prepare(page: Page, info: TestInfo) {
  await prepareReleasedOwner(page, ledger.owner);
  const ctx = page.context(),
    release = await installReleasedWriter(ctx);
  const writerTab = await ctx.newPage(),
    old = await release.releasedPage(writerTab);
  for (const [e, marker] of [
    [first, "before revision"],
    [unique, "solsticepassage"],
    [deleted, "deletedpassage"],
  ] as const) {
    await old.save(ledger.owner, e, words(marker));
  }
  await writerTab.evaluate(
    (key) => localStorage.setItem("km-transcript-local-guest-v1", key),
    ledger.otherOwner,
  );
  await old.save(ledger.otherOwner, foreign, words("foreigncanary"));
  await writerTab.evaluate(
    (key) => localStorage.setItem("km-transcript-local-guest-v1", key),
    ledger.owner,
  );
  await historySql(
    writerTab,
    `INSERT INTO meeting_session(id,room_code,title,joined_at,left_at,end_reason)
    VALUES(${quote(fixtureId(240))},'km-abc-def','Overlapping meeting',${at - 1000},${at + 8000},'left'),
          (${quote(fixtureId(241))},'km-abc-def','Unique window',${at - 2000},${at + 30000},'left')`,
  );
  expect(await rows(writerTab, "old")).toEqual(
    expectedRows([
      [first, "before revision"],
      [unique, "solsticepassage"],
      [deleted, "deletedpassage"],
    ]),
  );
  await info.attach("released-source-ledger", {
    body: JSON.stringify({ identity: release.identity, rows: await rows(writerTab, "old") }),
    contentType: "application/json",
  });
  return { ctx, release, writerTab, old };
}
// Crash a disposable candidate page immediately before its first actual PG-wire
// insert. No transaction or response from the application is synthesized.
export async function interruptedInsert(candidate: Page, info: TestInfo) {
  const { ctx, writerTab } = await prepare(candidate, info);
  const victim = await ctx.newPage();
  let signal!: () => void;
  const sawInsert = new Promise<void>((resolve) => {
    signal = resolve;
  });
  await victim.exposeBinding("historyFixtureInterrupt", () => signal());
  await victim.addInitScript(() => {
    const send = BroadcastChannel.prototype.postMessage;
    BroadcastChannel.prototype.postMessage = function (payload: unknown) {
      const message = payload as { type?: string; args?: unknown[] };
      const bytes = message.args?.find((a) => a instanceof Uint8Array);
      if (
        message.type === "rpc-call" &&
        bytes instanceof Uint8Array &&
        /INSERT INTO history_transcript\s*\(/i.test(new TextDecoder().decode(bytes))
      ) {
        void (
          window as unknown as { historyFixtureInterrupt: () => Promise<void> }
        ).historyFixtureInterrupt();
        return;
      }
      return send.call(this, payload);
    };
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await victim.goto("/history");
    await Promise.race([
      sawInsert,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(Error("BLOCKED: the precommit PG-wire insertion was never observed")),
          45_000,
        );
      }),
    ]);
    await victim.close();
    expect(await rows(writerTab, "old")).toEqual(
      expectedRows([
        [first, "before revision"],
        [unique, "solsticepassage"],
        [deleted, "deletedpassage"],
      ]),
    );
    // The old History UI holds the same destination leader; a detached writer
    // cannot leave its first attempted entry visible in that destination.
    expect(await rows(writerTab, "new")).toEqual([]);
    await writerTab.close();
    await candidate.goto("/history");
    await expect
      .poll(() => rows(candidate, "new"), { timeout: 60_000 })
      .toEqual(
        expectedRows([
          [first, "before revision"],
          [unique, "solsticepassage"],
          [deleted, "deletedpassage"],
        ]),
      );
    await info.attach("precommit-interruption", {
      body: "Stopped discarded page before its first observed INSERT. Reopened both durable snapshots.",
      contentType: "text/plain",
    });
  } finally {
    clearTimeout(timeout);
    if (!victim.isClosed()) await victim.close();
    if (!writerTab.isClosed()) await writerTab.close();
  }
}
