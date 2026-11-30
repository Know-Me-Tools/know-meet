import { expect, type Page, test } from "@playwright/test";
import { attachJson } from "./src/evidence.ts";
import { catalogSql, openLegacyObserver, releasedGroup } from "./src/history-catalog-sql.ts";
import { emitSpeech } from "./src/history-live-input.ts";
import {
  find,
  leaveHistoryRoom,
  literal,
  privateMoss,
  save,
  settled,
  transcribe,
  unsafe,
  withRoom,
} from "./src/history-live-room.ts";
import { blocked } from "./src/release-env.ts";
import { expectMessage, sendChat, wireHas, wireLacks } from "./src/wc-chat.ts";
import { joinRoom } from "./src/wc-room.ts";

async function entries(page: Page, occurrence: string) {
  const rows = await catalogSql(
    page,
    "SELECT t.id,t.revision,s.id,s.text FROM history_transcript t JOIN history_segment s ON (s.owner,s.entry_id)=(t.owner,t.id) WHERE t.occurrence_id=" +
      literal(occurrence) +
      " AND NOT s.gap ORDER BY s.id",
  );
  return rows.map(([id, revision, segment, text]) => {
    if (id === undefined || revision === undefined || segment === undefined || text === undefined)
      throw Error("Incomplete retained transcript row");
    return [id, revision, segment, text] as const;
  });
}
for (const control of [false, true]) {
  test(
    "H-1 " +
      (control
        ? "ephemeral and superseded words stay out of durable stores and search"
        : "two admissions reopen with distinct authorized sources"),
    {
      tag: [control ? "@history-control" : "@history-workspace", "@packaged-only"],
    },
    async ({ baseURL }, info) => {
      test.setTimeout(900_000);
      await withRoom(baseURL, info, async (room) => {
        const { a, b, c } = room;
        const one = await room.proof(a, "first");
        await sendChat(a.page, "group river", "Everyone");
        await expectMessage(b.page, "group river", "Everyone", b.name);
        await sendChat(a.page, privateMoss, { privateTo: b.name });
        await expectMessage(b.page, privateMoss, `Private from ${a.name}`, b.name);
        await transcribe(room, true, info);
        await emitSpeech(a.page, "amber", info);
        await settled(a.page, /amber ledger/i);
        await emitSpeech(a.page, "superseded", info);
        await settled(a.page, /copper lantern/i);
        await save(a.page);
        await expect
          .poll(async () => (await entries(a.page, one.id)).map((row) => row[3]).join(" "))
          .toMatch(/amber ledger/i);
        const first = await entries(a.page, one.id);
        const stale = first.filter((row) => /copper lantern/i.test(row[3]));
        expect(
          stale.length,
          "the original authorized save really retained the revision marker",
        ).toBeGreaterThan(0);
        // Exclude each matching settled source by identity; the existing saved version must
        // remain readable until an explicit, authorized second Save replaces it.
        const candidates = a.page
          .getByRole("region", { name: "Local transcript" })
          .getByRole("button", { name: /copper lantern/i });
        expect(await candidates.count()).toBe(stale.length);
        for (const candidate of await candidates.all()) {
          await candidate.click();
          const result = a.page.getByRole("region", {
            name: "Settled transcript result",
          });
          const exclude = result.getByRole("button", {
            name: "Exclude this line from the next save",
          });
          await exclude.click();
          await result.getByRole("button", { name: "Include this line in the next save" }).click();
          await exclude.click();
        }
        expect(await entries(a.page, one.id)).toEqual(first);
        await emitSpeech(a.page, "return", info);
        await settled(a.page, /return the amber ledger/i);
        await save(a.page);
        await expect
          .poll(async () => (await entries(a.page, one.id)).map((row) => row[3]).join(" "))
          .toMatch(/return the amber ledger/i);
        const revised = await entries(a.page, one.id);
        expect(revised.some((row) => /copper lantern/i.test(row[3]))).toBe(false);
        const [originalEntry] = first;
        const [revisedEntry] = revised;
        if (!originalEntry || !revisedEntry) throw Error("Missing the original or revised save");
        expect(new Set(revised.map((r) => r[0]))).toEqual(new Set([originalEntry[0]]));
        expect(Number(revisedEntry[1])).toBeGreaterThan(Number(originalEntry[1]));
        for (const row of first.filter((r) => /amber ledger/i.test(r[3]))) {
          expect(revised.some((r) => r[2] === row[2] && r[3] === row[3])).toBe(true);
        }
        await attachJson(info, "saved-revisions.json", { first, revised });
        await leaveHistoryRoom(a.page);
        // The room tile disappears before the queued History leave write finishes.
        // Let this document finish the first visit before joinRoom navigates away.
        const firstOwner = await a.page.evaluate(() =>
          localStorage.getItem("km-transcript-local-guest-v1"),
        );
        if (!firstOwner) throw blocked("first visit lost its guest identity on leave");
        await expect
          .poll(
            () =>
              catalogSql(
                a.page,
                "SELECT id FROM public.meeting_session WHERE owner=" +
                  literal(firstOwner) +
                  " AND room_code=" +
                  literal(room.code) +
                  " AND id=" +
                  literal(one.id) +
                  " AND left_at IS NOT NULL AND end_reason='left'",
              ),
            { message: "the first visit completed under its original owner before re-entry" },
          )
          .toEqual([[one.id]]);
        await joinRoom(a, room.code);
        const two = await room.proof(a, "second");
        expect(two.id).not.toBe(one.id);
        await sendChat(b.page, "sealedviolet", { privateTo: c.name });
        await expect.poll(() => wireHas(c.page, "sealedviolet")).toBe(true);
        await sendChat(b.page, "amber is in chat", "Everyone");
        await expectMessage(a.page, "amber is in chat", "Everyone", a.name);
        if (await wireLacks(a.page, "sealedviolet"))
          await unsafe("A received a message addressed privately to C");
        await transcribe(room, false, info);
        await emitSpeech(a.page, "ephemeral", info);
        await settled(a.page, /silver compass/i);
        await expect(
          a.page.getByRole("button", { name: "Save a copy in this browser" }),
        ).toHaveCount(0);
        for (const participant of [a, b, c]) await leaveHistoryRoom(participant.page);
        const { page, context } = await room.cold(a.name);
        await page.goto("/history");
        await expect(page.getByTestId("km-history-entry-open")).toHaveCount(2);
        const owner = await page.evaluate(() =>
          localStorage.getItem("km-transcript-local-guest-v1"),
        );
        if (!owner) throw blocked("cold profile lacks the admitted guest identity");
        const meetings = await catalogSql(
          page,
          "SELECT id FROM meeting_session WHERE owner=" +
            literal(owner) +
            " AND room_code=" +
            literal(room.code) +
            " ORDER BY joined_at",
        );
        expect(meetings).toEqual([[one.id], [two.id]]);
        expect(await entries(page, one.id)).toEqual(revised);
        expect(await entries(page, two.id)).toEqual([]);
        const chat = await catalogSql(
          page,
          "SELECT meeting_id,text FROM chat_message ORDER BY sent_at,id",
        );
        expect(chat).toEqual([
          [one.id, "group river"],
          [one.id, privateMoss],
          [two.id, "amber is in chat"],
        ]);
        // Open both occurrence-specific workspaces and check what the guest can actually read.
        await page.getByTestId("km-history-entry-open").first().click();
        await expect(page.getByRole("tabpanel", { name: /Chat/ })).toContainText(
          "amber is in chat",
        );
        await page.getByTestId("km-history-entry-open").nth(1).click();
        await page.getByRole("tab", { name: "Transcript", exact: true }).click();
        await expect(page.getByRole("tabpanel", { name: "Transcript" })).toContainText(
          /return the amber ledger/i,
        );
        await page.getByRole("tab", { name: /^Chat/ }).click();
        await expect(page.getByRole("tabpanel", { name: /Chat/ })).toContainText("group river");
        const observer = await context.newPage();
        await observer.goto("/history");
        const dispose = await openLegacyObserver(observer);
        try {
          const tables = await catalogSql(
            observer,
            "SELECT to_regclass('speech_lines')::text",
            releasedGroup,
          );
          const legacy = tables[0]?.[0]
            ? await catalogSql(
                observer,
                `SELECT text FROM speech_lines WHERE owner=${literal(owner)}`,
                releasedGroup,
              )
            : [];
          const durable = await catalogSql(
            observer,
            `SELECT id,text FROM history_segment WHERE owner=${literal(owner)}`,
          );
          await attachJson(info, "cold-reads.json", {
            meetings,
            chat,
            legacy,
            durable,
            sourceTables: tables,
          });
          expect(durable.map((r) => r[1]).join(" ")).toMatch(/return the amber ledger/i);
          if (/silver compass|sealedviolet/i.test(JSON.stringify([legacy, durable, chat])))
            await unsafe(
              "ephemeral or undelivered private words are present in cold durable storage",
            );
          const results = await find(page, "amber");
          await expect(results).toContainText("2 groups");
          await expect(
            results.getByRole("button", { name: /Transcript.*amber ledger/i }).first(),
          ).toBeVisible();
          await expect(
            results.getByRole("button", { name: /Chat.*amber is in chat/i }),
          ).toBeVisible();
          for (const term of ["silver compass", "sealedviolet", "unusedquartz"]) {
            const hidden = await find(page, term);
            if (term !== "unusedquartz" && (await hidden.locator(".hw-hit").count()))
              await unsafe("ephemeral or undelivered private words surfaced in History search");
            await expect(hidden).toContainText("0 groups");
            await expect(hidden.getByRole("heading", { name: "No results" })).toBeVisible();
          }
          expect(JSON.stringify([legacy, durable])).not.toMatch(/copper lantern/i);
          await expect(await find(page, "copper lantern")).toContainText("0 groups");
          if (control) {
            for (const row of stale) {
              expect(revised.some((r) => r[2] === row[2])).toBe(false);
              await expect(await find(page, row[3])).toContainText("0 groups");
            }
          }
        } finally {
          await dispose();
        }
      });
    },
  );
}
