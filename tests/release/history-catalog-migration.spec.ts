import { expect, type Page, type TestInfo, test } from "@playwright/test";
import {
  importedDeletionProfile,
  legacyDeletionSnapshot,
} from "./src/history-catalog-deletion-profile";
import {
  catalogSql,
  clipDigest,
  historySql,
  ledger,
  openLegacyObserver,
  setFixtureOwner,
} from "./src/history-catalog-fixture";
import { witnessNativeHeadroom } from "./src/history-catalog-headroom.ts";
import { purged } from "./src/history-catalog-migration-deletion";
import {
  deleted,
  entryIds,
  expectedRows,
  first,
  foreign,
  group,
  prepare,
  row,
  rows,
  unique,
  who,
  words,
} from "./src/history-catalog-migration-fixture";
import { prepareQuotaProbe, withNativeQuotaFault } from "./src/history-catalog-quota";
import { installReleasedWriter } from "./src/history-catalog-released";
import { reopenAfterLeaderExit, catalogState as state } from "./src/history-catalog-reopen";
import { openStoreObserver } from "./src/history-catalog-sql";
import {
  awaitDurableStage,
  fullImportRows,
  migrationJournal,
  observeDurableStage,
} from "./src/history-catalog-stage";
import { withStorageProfile } from "./src/history-catalog-storage";
import { emitSpeech } from "./src/history-live-input";
import { save, settled, transcribe, withRoom } from "./src/history-live-room";

async function migration(page: Page, info: TestInfo) {
  const { ctx, release, writerTab, old } = await prepare(page, info);
  const sleeping = await ctx.newPage(),
    stale = await release.releasedPage(sleeping, false, "/");
  const cdp = await ctx.newCDPSession(sleeping);
  await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
  try {
    await observeDurableStage(page);
    await page.goto("/history");
    await awaitDurableStage(page, info, "initial-overlap");
    await old.save(ledger.owner, first, words("revisedpassage"));
    await old.remove(ledger.owner, deleted.id);
    // Interrupt cleanup after the destination has committed promotion, with the
    // source rows still present for real abandoned and cached writer attempts.
    await catalogSql(
      writerTab,
      `CREATE FUNCTION fixture_pause_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF current_setting('knowmeet.cleanup_owner',true)=OLD.owner THEN RAISE EXCEPTION 'fixture interruption during cleanup'; END IF; RETURN OLD; END; $$;
      CREATE TRIGGER fixture_pause_cleanup BEFORE DELETE ON speech_entries FOR EACH ROW EXECUTE FUNCTION fixture_pause_cleanup()`,
      group,
    );
    const final = expectedRows([
      [first, "revisedpassage"],
      [unique, "solsticepassage"],
    ]);
    expect(await rows(writerTab, "old")).toEqual(final);
    await page.reload();
    await expect.poll(() => rows(page, "new")).toEqual(final);
    const staged = await awaitDurableStage(page, info, "revised-overlap");
    await writerTab.close();
    // Closing all candidate pages relinquishes its running PostgreSQL engine.
    await reopenAfterLeaderExit(page);
    await expect.poll(() => state(page), { timeout: 60_000 }).toEqual([["promoted"]]);
    const promoted = await migrationJournal(page);
    expect(promoted.stagedBoot).toBe(staged.journal.stagedBoot);
    expect(promoted.runningBoot).not.toBe(staged.journal.runningBoot);
    expect(await fullImportRows(page, "catalog")).toEqual(staged.source);
    await cdp.send("Page.setWebLifecycleState", { state: "active" });
    const replay = await ctx.newPage(),
      cached = await release.releasedPage(replay, true, "/");
    for (const writer of [stale, cached]) {
      const source = await writer.list(ledger.owner);
      expect(source.map((e) => e.id).sort()).toEqual([first.id, unique.id].sort());
      await expect(writer.save(ledger.owner, first, words("forbiddenrewrite"))).rejects.toThrow(
        /reload to change migrated transcripts/,
      );
      await expect(writer.remove(ledger.owner, first.id)).rejects.toThrow(
        /reload to change migrated transcripts/,
      );
    }
    expect(await entryIds(replay, "old")).toEqual([[first.id], [unique.id]]);
    expect(await rows(replay, "old")).toEqual(final);
    expect(
      await catalogSql(replay, `SELECT owner FROM history_legacy_fence WHERE owner=${who}`, group),
    ).toEqual([[ledger.owner]]);
    await info.attach("writer-exclusion", {
      body: JSON.stringify({
        oldEngine: staged.journal.runningBoot,
        newEngine: promoted.runningBoot,
        state: "promoted",
        blocked: ["sleeping.save", "sleeping.remove", "cached.save", "cached.remove"],
      }),
      contentType: "application/json",
    });
    await catalogSql(replay, "DROP TRIGGER fixture_pause_cleanup ON speech_entries", group);
    await replay.close();
    await sleeping.close();
    await reopenAfterLeaderExit(page);
    await expect.poll(() => state(page), { timeout: 60_000 }).toEqual([["clean"]]);
    expect(await entryIds(page, "new")).toEqual([[first.id], [unique.id]]);
    expect(await rows(page, "new")).toEqual(final);
    expect(
      await historySql(
        page,
        `SELECT occurrence_id FROM history_transcript WHERE owner=${who} ORDER BY id`,
      ),
    ).toEqual([[""], [""]]);
    const close = await openLegacyObserver(page);
    try {
      expect(await entryIds(page, "old")).toEqual([]);
      expect(await rows(page, "old")).toEqual([]);
      expect(await rows(page, "old", ledger.otherOwner)).toEqual(
        expectedRows([[foreign, "foreigncanary"]]),
      );
    } finally {
      await close();
    }
    const search = page.getByRole("textbox", { name: "Search History", exact: true });
    await search.fill("solsticepassage");
    await search.press("Enter");
    await page.getByRole("button", { name: /Transcript.*solsticepassage/i }).click();
    const fragment = new URL(page.url()).hash;
    expect(decodeURIComponent(fragment)).toContain(`transcript:${unique.id}/transcript/`);
    await page.reload();
    await expect(page.getByText("solsticepassage", { exact: true })).toBeVisible();
    await purged(page, "Original words", info);
    const independent = await openLegacyObserver(page);
    try {
      expect(await entryIds(page, "old")).toEqual([]);
      expect(await rows(page, "old")).toEqual([]);
      expect(await rows(page, "old", ledger.otherOwner)).toEqual(
        expectedRows([[foreign, "foreigncanary"]]),
      );
    } finally {
      await independent();
    }
    await info.attach("cutover-and-source-fragment", {
      body: JSON.stringify({ final, fragment, oldTabAndCachedWriterRejected: true }),
      contentType: "application/json",
    });
  } finally {
    if (!sleeping.isClosed()) {
      await cdp.send("Page.setWebLifecycleState", { state: "active" });
      await sleeping.close();
    }
    if (!writerTab.isClosed()) await writerTab.close();
  }
}
test("H-12 @history-workspace promotes verified standalone content, fences actual released writers and resumes interrupted cleanup", async ({
  baseURL,
}, info) => {
  test.setTimeout(900_000);
  await withRoom(
    baseURL,
    info,
    async (room) => {
      await transcribe(room, true, info);
      await emitSpeech(room.a.page, "amber", info);
      await settled(room.a.page, /amber ledger/i);
      await save(room.a.page);
      await expect
        .poll(() =>
          rows(room.a.page, "new").then((rs) => rs.some((r) => /amber ledger/i.test(r[7] ?? ""))),
        )
        .toBe(true);
      const cold = await room.cold(room.a.name);
      await cold.page.goto("/history");
      await expect.poll(() => state(cold.page), { timeout: 45_000 }).toEqual([["clean"]]);
      expect((await rows(cold.page, "new")).some((r) => /amber ledger/i.test(r[7] ?? ""))).toBe(
        true,
      );
      const close = await openLegacyObserver(cold.page);
      try {
        expect(await rows(cold.page, "old")).toEqual([]);
      } finally {
        await close();
      }
    },
    async (a) => migration(a.page, info),
  );
  // Bulk starts with its own intact imported standalone, linked meeting, real
  // recording and foreign source. Single-entry expiry cannot deplete this case.
  await withStorageProfile(baseURL, async (page) => {
    await importedDeletionProfile(page, info, "h12-bulk-import");
    const legacy = await legacyDeletionSnapshot(page);
    const originalClip = await clipDigest(page);
    await purged(page, null, info);
    expect(await legacyDeletionSnapshot(page)).toEqual(legacy);
    expect(await clipDigest(page)).toBe(originalClip);
    expect(await historySql(page, "SELECT id FROM recording ORDER BY id")).toEqual([
      [ledger.clip],
      [ledger.missingClip],
    ]);
  });
});
// Crash a disposable candidate page immediately before its first actual PG-wire
// insert. No transaction or response from the application is synthesized.
async function interruptedInsert(candidate: Page, info: TestInfo) {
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
test("H-12 @history-control unsafe cutover preserves released operations, scoped data and recovery after capacity returns", async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(900_000);
  if (!baseURL) throw Error("BLOCKED: packaged origin missing");
  const scratch = await browser.newContext({ baseURL });
  try {
    await interruptedInsert(await scratch.newPage(), info);
  } finally {
    await scratch.close();
  }
  await withStorageProfile(baseURL, async (stagingPage, reopenProfile) => {
    const { old, writerTab } = await prepare(stagingPage, info);
    await prepareQuotaProbe(stagingPage);
    await observeDurableStage(stagingPage);
    await stagingPage.goto("/history");
    await awaitDurableStage(stagingPage, info, "quota-initial");
    await old.save(ledger.owner, first, words("revisionduringoverlap"));
    await old.remove(ledger.owner, deleted.id);
    expect(await rows(writerTab, "old")).toEqual(
      expectedRows([
        [first, "revisionduringoverlap"],
        [unique, "solsticepassage"],
      ]),
    );
    await stagingPage.reload();
    await expect(row(stagingPage, "Removed at source")).toHaveCount(0);
    const before = await awaitDurableStage(stagingPage, info, "before-quota");
    const page = await reopenProfile();
    const observerURL = new URL("/__history_fixture__/capacity-observer", baseURL).href;
    await page.route(
      observerURL,
      (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>Capacity observer</title>",
          headers: {
            "Cross-Origin-Opener-Policy": "same-origin",
            "Cross-Origin-Embedder-Policy": "require-corp",
          },
        }),
      { times: 1 },
    );
    await page.goto(observerURL);
    expect(await page.evaluate(() => localStorage.getItem("km-transcript-local-guest-v1"))).toBe(
      ledger.owner,
    );
    expect(
      await page.evaluate(async () =>
        (await navigator.locks.query()).held?.filter((lock) =>
          lock.name?.startsWith("pglite-election-lock:"),
        ),
      ),
    ).toEqual([]);
    await withNativeQuotaFault(page, info, async () => {
      const candidate = await page.context().newPage();
      try {
        await candidate.goto("/history");
        const history = candidate.getByTestId("km-screen-history");
        const scopedAlert = history.getByRole("alert");
        const unavailable = scopedAlert.getByRole("heading", {
          name: /^(Local storage is unavailable|History couldn’t be read)$/,
        });
        const pending = history
          .getByRole("status")
          .filter({ hasText: /Migration paused|older transcripts/i });
        await expect(pending.or(unavailable)).toBeVisible({ timeout: 60_000 });
        await expect(history.locator(".hw-list-scroll")).toHaveAttribute("aria-busy", "false");
        if (await pending.isVisible()) {
          await expect(row(candidate, "Original words")).toBeVisible();
          await expect(row(candidate, "Retained discussion")).toBeVisible();
          await expect(row(candidate, "Removed at source")).toHaveCount(0);
        } else {
          await expect(unavailable).toBeVisible();
          await expect(scopedAlert.getByRole("button", { name: "Try again" })).toBeVisible();
        }
        await info.attach("capacity-deferral-ui", {
          body: JSON.stringify({
            pending: await pending.allTextContents(),
            terminalAlert: await unavailable.allTextContents(),
            busy: await history.locator(".hw-list-scroll").getAttribute("aria-busy"),
          }),
          contentType: "application/json",
        });
      } finally {
        await candidate.close();
      }
      const refused = await page.context().newPage();
      try {
        const release = await installReleasedWriter(page.context());
        const writer = await release.releasedPage(refused);
        let failure: string | null = null;
        try {
          await writer.save(ledger.owner, first, words("hardfullunacknowledged"));
        } catch (error) {
          failure = String(error);
        }
        await info.attach("released-write-under-native-hard-full", {
          body: JSON.stringify({ failure, acknowledged: failure === null }),
          contentType: "application/json",
        });
        expect(
          failure,
          "the real released path must report failure, not confirm a save under the native hard-full control",
        ).toBeTruthy();
      } finally {
        await refused.close();
      }
    });
    // Capacity is available for cold inspection, but the candidate has not
    // reopened since its failed-capacity attempt. These readers never migrate.
    const observe = (store: typeof group | "know-meet-history", stage: string) =>
      openStoreObserver(page, store, (receipt) =>
        info.attach(`${stage}-observer-startup`, {
          body: JSON.stringify(receipt),
          contentType: "application/json",
        }),
      );
    const closeDestination = await observe("know-meet-history", "deferred-destination");
    try {
      const journal = await historySql(
        page,
        `SELECT owner,state,staged_boot FROM history_import WHERE owner=${who}`,
      );
      const destination = await fullImportRows(page, "catalog");
      await info.attach("capacity-deferral", {
        body: JSON.stringify({ journal, destination }),
        contentType: "application/json",
      });
      expect(journal).toEqual([[ledger.owner, "staged", before.journal.stagedBoot]]);
      expect(destination).toEqual(before.source);
    } finally {
      await closeDestination();
    }
    const closeSource = await observe(group, "deferred-source");
    try {
      const source = await fullImportRows(page, "source");
      const fence = await catalogSql(
        page,
        `SELECT owner FROM history_legacy_fence WHERE owner=${who}`,
        group,
      );
      const otherOwner = await rows(page, "old", ledger.otherOwner);
      await info.attach("capacity-deferred-source", {
        body: JSON.stringify({ source, fence, otherOwner }),
        contentType: "application/json",
      });
      expect(source).toEqual(before.source);
      expect(fence).toEqual([]);
      expect(otherOwner).toEqual(expectedRows([[foreign, "foreigncanary"]]));
    } finally {
      await closeSource();
    }
    await reopenAfterLeaderExit(page);
    await expect.poll(() => state(page), { timeout: 60_000 }).toEqual([["clean"]]);
    expect(await rows(page, "new")).toEqual(
      expectedRows([
        [first, "revisionduringoverlap"],
        [unique, "solsticepassage"],
      ]),
    );
    const recoveredJournal = await migrationJournal(page);
    expect(recoveredJournal.runningBoot).not.toBe(before.journal.runningBoot);
    expect(recoveredJournal.stagedBoot).toBe(before.journal.stagedBoot);
    expect(await fullImportRows(page, "catalog")).toEqual(before.source);
    await reopenAfterLeaderExit(page);
    await expect.poll(() => state(page), { timeout: 60_000 }).toEqual([["clean"]]);
    const destination = await fullImportRows(page, "catalog");
    const recovered = await observe(group, "recovered-source");
    try {
      const source = await fullImportRows(page, "source");
      const sourceIds = await entryIds(page, "old");
      const otherOwner = await rows(page, "old", ledger.otherOwner);
      const fence = await catalogSql(
        page,
        `SELECT owner FROM history_legacy_fence WHERE owner=${who}`,
        group,
      );
      await info.attach("restored-capacity-cold-parity", {
        body: JSON.stringify({
          expected: before.source,
          destination,
          source,
          sourceIds,
          otherOwner,
          fence,
          recoveredJournal,
        }),
        contentType: "application/json",
      });
      expect(destination).toEqual(before.source);
      expect(source).toEqual([]);
      expect(sourceIds).toEqual([]);
      expect(fence).toEqual([[ledger.owner]]);
      expect(otherOwner).toEqual(expectedRows([[foreign, "foreigncanary"]]));
    } finally {
      await recovered();
    }
    await setFixtureOwner(page, ledger.otherOwner);
    await page.goto(`/history#transcript:${unique.id}/transcript`);
    await expect(row(page, "Foreign source")).toBeVisible();
    await expect(row(page, "Original words")).toHaveCount(0);
    await expect(page.getByText("solsticepassage", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("km-history-entry-open")).toHaveCount(1);
    await row(page, "Foreign source").click();
    await expect(page.getByText("foreigncanary", { exact: true })).toBeVisible();
  });
  await witnessNativeHeadroom(baseURL, info);
});
