import { createHash } from "node:crypto";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { fixtureId, ledger, quote } from "./history-catalog-fixture.ts";
import { catalogFileSizes, observeDestinationQuota } from "./history-catalog-quota.ts";
import {
  installReleasedWriter,
  type LegacyEntry,
  type LegacyLine,
  prepareReleasedOwner,
} from "./history-catalog-released.ts";
import { catalogSql, historySql, openStoreObserver, releasedGroup } from "./history-catalog-sql.ts";
import {
  awaitDurableStage,
  fullImportRows,
  observeDurableStage,
  witnessReleasedWrite,
} from "./history-catalog-stage.ts";
import { withStorageProfile } from "./history-catalog-storage.ts";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";
import { blocked } from "./release-env.ts";

const destination = "know-meet-history";
// Three allowances from measured origin usage. Even the largest is less
// than the seeded data whose new destination copy must independently fit.
const aliquots = [1 / 8, 1 / 4, 1 / 2] as const;
const savedAt = new Date(Date.UTC(2024, 5, 1, 12)).toISOString();
const legacyEntry = (id: number, label: string): LegacyEntry => ({
  id: fixtureId(id),
  label,
  savedAt,
  incomplete: true,
});
const revision = legacyEntry(280, "Original words");
const removal = legacyEntry(281, "Legacy deletion target");
const foreign = legacyEntry(282, "Other owner words");
const growth = legacyEntry(283, "Legacy migration volume");
const beforeMarker = "headroombefore";
const afterMarker = "headroomrevised";
const removedMarker = "headroomremoved";
const lines = (text: string): LegacyLine[] => [
  {
    id: 31,
    startMs: 1015,
    endMs: 2017,
    speaker: "Ada",
    text,
    gap: false,
  },
];

function frozenGrowth(): LegacyLine[] {
  return Array.from({ length: 2400 }, (_, index) => ({
    id: index + 1,
    startMs: index * 1000,
    endMs: index * 1000 + 1000,
    speaker: "Ada",
    text: Array.from({ length: 29 }, (_, cell) =>
      createHash("sha256").update(`history-headroom-v1/${index}/${cell}`).digest("hex"),
    ).join(" "),
    gap: false,
  }));
}

function originalRows(page: Page, owner: string, id: string) {
  return catalogSql(
    page,
    `SELECT id,start_ms,end_ms,speaker,text,gap FROM speech_lines
      WHERE owner=${quote(owner)} AND entry=${quote(id)} ORDER BY id`,
    releasedGroup,
    true,
  );
}
function sourceState(page: Page) {
  return catalogSql(
    page,
    `SELECT owner FROM history_legacy_fence WHERE owner=${quote(ledger.owner)}`,
    releasedGroup,
    true,
  );
}

function headers(page: Page, owner: string) {
  return catalogSql(
    page,
    `SELECT id,label,saved_at,incomplete FROM speech_entries WHERE owner=${quote(owner)} ORDER BY id`,
    releasedGroup,
    true,
  );
}

const expectedHeader = (entry: LegacyEntry) => [entry.id, entry.label, entry.savedAt, "t"];
const expectedLines = (records: readonly LegacyLine[]) =>
  records.map((line) => [
    String(line.id),
    String(line.startMs),
    String(line.endMs),
    line.speaker,
    line.text,
    line.gap ? "t" : "f",
  ]);

async function openHeadroomPage(page: Page, purpose: "observer" | "released-writer") {
  const url = new URL("/__history_fixture__/headroom-anchor", historyEvidenceOrigin()).href;
  // The released document and worker have no COEP header.
  const headers: Record<string, string> =
    purpose === "observer"
      ? {
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Embedder-Policy": "require-corp",
        }
      : {};
  await page.route(
    url,
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Native headroom observer</title>",
        headers,
      }),
    { times: 1 },
  );
  await page.goto(url);
  expect(await page.evaluate(() => localStorage.getItem("km-transcript-local-guest-v1"))).toBe(
    ledger.owner,
  );
}

function storageLeaders(page: Page) {
  return page.evaluate(async () => {
    const { held } = await navigator.locks.query();
    return (held ?? [])
      .map(({ name }) => name)
      .filter(
        (name) =>
          name === "pglite-election-lock:know-meet-local-transcripts-v1" ||
          name === "pglite-election-lock:know-meet-history",
      )
      .sort();
  });
}

async function find(page: Page, marker: string) {
  const field = page.getByRole("textbox", { name: "Search History", exact: true });
  await field.fill(marker);
  await field.press("Enter");
  const results = page.getByRole("region", { name: "Search results" });
  await expect(results).toContainText(marker);
  return results;
}

export async function witnessNativeHeadroom(
  baseURL: string,
  info: TestInfo,
  mode: "full" | "calibration-only" = "full",
) {
  const volume = frozenGrowth();
  const payload = JSON.stringify(volume);
  const bytes = Buffer.byteLength(payload);
  const seedSha256 = createHash("sha256").update(payload).digest("hex");
  expect(bytes).toBeGreaterThan(4 * 1024 * 1024);
  await info.attach("headroom-frozen-ladder", {
    body: JSON.stringify({ seedSha256, bytes, aliquots, lines: volume.length }),
    contentType: "application/json",
  });
  for (const fraction of aliquots) {
    const qualified = await withStorageProfile(baseURL, async (initial, reopen) => {
      const origin = historyEvidenceOrigin();
      const label = `headroom-${fraction}`;
      await prepareReleasedOwner(initial, ledger.owner);
      const seedRelease = await installReleasedWriter(initial.context());
      const seedWriter = await initial.context().newPage();
      const seed = await seedRelease.releasedPage(seedWriter);
      await seed.save(ledger.owner, revision, lines(beforeMarker));
      await seed.save(ledger.owner, removal, lines(removedMarker));
      await seed.save(ledger.otherOwner, foreign, lines("headroomforeign"));
      const initialCandidate = await initial.context().newPage();
      await observeDurableStage(initialCandidate);
      await initialCandidate.goto("/history");
      const staged = await awaitDurableStage(initialCandidate, info, `${label}-baseline`);
      await initialCandidate.close();
      await seed.save(ledger.owner, growth, volume);
      expect(await seed.readLines(ledger.owner, growth.id)).toEqual(volume);
      const seedCdp = await initial.context().newCDPSession(initial);
      const warmUsage = await seedCdp.send("Storage.getUsageAndQuota", { origin });
      await seedCdp.detach();

      // Close all live IndexedDB clients and their browser before limiting the
      // next flush. A hot profile could reuse earlier native space allowances.
      const anchor = await reopen();
      await openHeadroomPage(anchor, "observer");
      expect(await storageLeaders(anchor)).toEqual([]);
      const baseline = await catalogFileSizes(anchor);
      expect(Object.values(baseline).some((size) => size > 0)).toBe(true);
      const context = anchor.context();
      const release = await installReleasedWriter(context);
      const writer = await context.newPage();
      const candidate = await context.newPage();
      const cdp = await context.newCDPSession(anchor);
      let observer: Awaited<ReturnType<typeof observeDestinationQuota>> | undefined;
      let releasedUi: Page | undefined;
      let faultSet = false;
      try {
        await openHeadroomPage(writer, "released-writer");
        const old = await release.writerOnPage(writer);
        try {
          expect(await old.readLines(ledger.owner, growth.id)).toEqual(volume);
        } catch (error) {
          await info.attach(`${label}-legacy-source-unqualified`, {
            body: JSON.stringify({ warmUsage, failure: String(error) }),
            contentType: "application/json",
          });
          return false;
        }
        const mounted = await storageLeaders(anchor);
        expect(mounted).toEqual([`pglite-election-lock:${releasedGroup}`]);
        const usage = await cdp.send("Storage.getUsageAndQuota", { origin });
        expect(usage.overrideActive).toBe(false);
        const allowance = Math.floor(bytes * fraction);
        const quotaSize = Math.ceil(Math.max(warmUsage.usage, usage.usage)) + allowance;
        await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize });
        faultSet = true;
        const applied = await cdp.send("Storage.getUsageAndQuota", { origin });
        expect(applied.overrideActive).toBe(true);
        expect(applied.quota).toBe(quotaSize);
        // Expire Chromium's 30-second IndexedDB bucket allowance before starting the destination.
        await new Promise<void>((resolve) => setTimeout(resolve, 31_000));
        const capped = await storageLeaders(anchor);
        expect(capped).toEqual(mounted);
        await info.attach(`${label}-source-before-cap`, {
          body: JSON.stringify({ mounted, capped, released: release.identity, usage, applied }),
          contentType: "application/json",
        });
        const nativeQuota = await observeDestinationQuota(candidate, baseline, {
          owner: ledger.owner,
          entry: growth.id,
        });
        observer = nativeQuota;
        await candidate.goto("/history");
        const observeRefusal = async () => {
          const native = await nativeQuota.receipt();
          return native.observed.find(
            (write) =>
              write.database === native.database &&
              write.error === "QuotaExceededError" &&
              write.growthBytes > allowance &&
              native.demandCalls.some(({ at }) => at <= write.at),
          );
        };
        try {
          await expect
            .poll(observeRefusal, {
              timeout: 25_000,
            })
            .toBeDefined();
        } catch {
          await info.attach(`${label}-unqualified`, {
            body: JSON.stringify({
              warmUsage,
              usage,
              applied,
              allowance,
              native: await nativeQuota.receipt(),
            }),
            contentType: "application/json",
          });
          return false;
        }
        const refusal = await observeRefusal();
        if (!refusal) throw blocked("the destination growth refusal receipt is missing");
        const native = await nativeQuota.receipt();
        expect(native.assetDigest).toMatch(/^[0-9a-f]{64}$/u);

        // Qualify the native budget by acknowledging a separate small save
        // through the released adapter. No calibration is repeated after the
        // required legacy operations below start.
        const calibration = legacyEntry(284, "Legacy headroom calibration");
        let calibrationWrite: Awaited<ReturnType<typeof witnessReleasedWrite>>;
        try {
          calibrationWrite = await witnessReleasedWrite(
            writer,
            "update",
            ledger.owner,
            calibration.id,
            () => old.save(ledger.owner, calibration, lines("headroomcalibration")),
          );
        } catch (error) {
          await info.attach(`${label}-legacy-capacity-refused`, {
            body: JSON.stringify({ usage, applied, native, failure: String(error) }),
            contentType: "application/json",
          });
          return false;
        }
        expect(await originalRows(writer, ledger.owner, calibration.id)).toEqual(
          expectedLines(lines("headroomcalibration")),
        );
        expect(calibrationWrite.committedAt).toBeGreaterThanOrEqual(refusal.at);
        expect(calibrationWrite.flushedAt).toBeGreaterThanOrEqual(calibrationWrite.committedAt);
        if (mode === "calibration-only") {
          const effective = await cdp.send("Storage.getUsageAndQuota", { origin });
          expect(effective.overrideActive).toBe(true);
          expect(effective.quota).toBe(quotaSize);
          await info.attach(`${label}-native-calibration`, {
            body: JSON.stringify({
              seedSha256,
              mounted,
              capped,
              applied,
              effective,
              refusal,
              calibrationWrite,
            }),
            contentType: "application/json",
          });
          return true;
        }
        await expect(
          candidate.getByRole("status").filter({ hasText: /Migration paused|older transcripts/i }),
        ).toBeVisible();
        // The released History page opens the destination store on mount.
        const ui = await context.newPage();
        releasedUi = ui;
        await release.releasedPage(ui);
        await ui.getByRole("button", { name: "Open local transcripts", exact: true }).click();
        const original = ui.getByRole("listitem").filter({ hasText: revision.label });
        await original.getByRole("button", { name: "Open transcript", exact: true }).click();
        await expect(original.getByText(beforeMarker, { exact: false })).toBeVisible();
        const before = await old.readLines(ledger.owner, revision.id);
        expect(before).toEqual(lines(beforeMarker));
        const toRemove = ui.getByRole("listitem").filter({ hasText: removal.label });
        let update: Awaited<ReturnType<typeof witnessReleasedWrite>> | undefined;
        let deletion: Awaited<ReturnType<typeof witnessReleasedWrite>>;
        try {
          update = await witnessReleasedWrite(writer, "update", ledger.owner, revision.id, () =>
            old.save(ledger.owner, revision, lines(afterMarker)),
          );
          expect(await originalRows(writer, ledger.owner, revision.id)).toEqual(
            expectedLines(lines(afterMarker)),
          );
          deletion = await witnessReleasedWrite(
            ui,
            "delete",
            ledger.owner,
            removal.id,
            async () => {
              await toRemove
                .getByRole("button", { name: "Delete transcript", exact: true })
                .click();
              await toRemove
                .getByRole("button", { name: "Delete from this browser", exact: true })
                .click();
            },
          );
        } catch (error) {
          await info.attach(`${label}-legacy-mutation-unqualified`, {
            body: JSON.stringify({ applied, native, refusal, update, failure: String(error) }),
            contentType: "application/json",
          });
          return false;
        }
        await expect(toRemove).toHaveCount(0);
        expect(await originalRows(writer, ledger.owner, removal.id)).toEqual([]);
        expect(await sourceState(writer)).toEqual([]);
        expect(update.committedAt).toBeGreaterThanOrEqual(refusal.at);
        expect(update.flushedAt).toBeGreaterThanOrEqual(update.committedAt);
        expect(deletion.committedAt).toBeGreaterThanOrEqual(update.flushedAt);
        expect(deletion.flushedAt).toBeGreaterThanOrEqual(deletion.committedAt);
        const effective = await cdp.send("Storage.getUsageAndQuota", { origin });
        expect(effective.overrideActive).toBe(true);
        expect(effective.quota).toBe(quotaSize);
        expect(refusal.growthBytes).toBeGreaterThan(
          quotaSize - Math.max(warmUsage.usage, effective.usage),
        );

        await ui.close();
        await writer.close();
        await candidate.close();
        await nativeQuota.close();
        observer = undefined;
        await expect
          .poll(
            () =>
              anchor.evaluate(
                async () =>
                  (await navigator.locks.query()).held?.filter(
                    ({ name }) =>
                      name === "pglite-election-lock:know-meet-local-transcripts-v1" ||
                      name === "pglite-election-lock:know-meet-history",
                  ) ?? [],
              ),
            { timeout: 30_000 },
          )
          .toEqual([]);
        const closeSource = await openStoreObserver(anchor, releasedGroup);
        try {
          expect(await headers(anchor, ledger.owner)).toEqual(
            [revision, growth, calibration].map(expectedHeader),
          );
          expect(await headers(anchor, ledger.otherOwner)).toEqual([expectedHeader(foreign)]);
          expect(await originalRows(anchor, ledger.owner, revision.id)).toEqual(
            expectedLines(lines(afterMarker)),
          );
          expect(await originalRows(anchor, ledger.owner, removal.id)).toEqual([]);
          expect(await originalRows(anchor, ledger.otherOwner, foreign.id)).toEqual(
            expectedLines(lines("headroomforeign")),
          );
          expect(await originalRows(anchor, ledger.owner, calibration.id)).toEqual(
            expectedLines(lines("headroomcalibration")),
          );
          expect(await originalRows(anchor, ledger.owner, growth.id)).toEqual(
            expectedLines(volume),
          );
          expect(await sourceState(anchor)).toEqual([]);
        } finally {
          await closeSource();
        }
        const closeDestination = await openStoreObserver(anchor, destination);
        let journal: string[][];
        try {
          journal = await historySql(
            anchor,
            `SELECT state,staged_boot FROM history_import WHERE owner=${quote(ledger.owner)}`,
          );
          expect(journal).toEqual([["staged", staged.journal.stagedBoot]]);
          expect(await fullImportRows(anchor, "catalog")).toEqual(staged.source);
        } finally {
          await closeDestination();
        }

        const cold = await context.newPage();
        try {
          await cold.goto("/history");
          await expect(
            cold.getByRole("status").filter({ hasText: /Migration paused|older transcripts/i }),
          ).toBeVisible();
          const current = await find(cold, afterMarker);
          const hit = current.getByRole("button", { name: new RegExp(afterMarker) });
          await expect(hit).toHaveCount(1);
          await hit.click();
          expect(decodeURIComponent(new URL(cold.url()).hash)).toContain(
            `transcript:${revision.id}/transcript/`,
          );
          for (const stale of [beforeMarker, removedMarker, "headroomforeign"]) {
            const results = await find(cold, stale);
            await expect(
              results.getByRole("heading", { name: "No matches in available History" }),
            ).toBeVisible();
            await expect(results.locator(".hw-hit")).toHaveCount(0);
          }
        } finally {
          await cold.close();
        }
        await info.attach(`${label}-native-continuity`, {
          body: JSON.stringify({
            seedSha256,
            warmUsage,
            usage,
            applied,
            effective,
            release: release.identity,
            native,
            refusal,
            mounted,
            capped,
            calibrationWrite,
            update,
            deletion,
            journal,
            sourceFence: false,
            independentlyReopened: true,
            otherOwnerRetained: true,
          }),
          contentType: "application/json",
        });
        return true;
      } finally {
        try {
          await observer?.close();
          await Promise.all(
            [writer, candidate, releasedUi].map((page) => page?.close().catch(() => undefined)),
          );
        } finally {
          try {
            if (faultSet) {
              await cdp.send("Storage.overrideQuotaForOrigin", { origin });
              expect((await cdp.send("Storage.getUsageAndQuota", { origin })).overrideActive).toBe(
                false,
              );
            }
          } finally {
            await cdp.detach();
          }
        }
      }
    });
    if (qualified) return;
  }
  throw blocked(
    "no frozen native quota capacity isolated a refused destination from a writable released source",
  );
}
