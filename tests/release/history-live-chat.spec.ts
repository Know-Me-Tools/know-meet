import { readFile } from "node:fs/promises";
import { expect, type TestInfo, test } from "@playwright/test";
import { attachJson } from "./src/evidence.ts";
import { catalogSql } from "./src/history-catalog-sql.ts";
import { emitSpeech } from "./src/history-live-input.ts";
import {
  find,
  leaveHistoryRoom,
  literal,
  privateMoss,
  type Room,
  save,
  settled,
  transcribe,
  unsafe,
  withRoom,
} from "./src/history-live-room.ts";
import { expectMessage, sendChat, wireHas, wireLacks } from "./src/wc-chat.ts";

async function deliveries(room: Room, info: TestInfo) {
  const { a, b, c } = room;
  const before = Date.now();
  await sendChat(a.page, privateMoss, { privateTo: b.name });
  await expectMessage(b.page, privateMoss, `Private from ${a.name}`, b.name);
  await expect.poll(() => wireHas(b.page, privateMoss)).toBe(true);
  await sendChat(a.page, "group river", "Everyone");
  for (const p of [a, b, c]) await expectMessage(p.page, "group river", "Everyone", p.name);
  await expect.poll(() => wireHas(c.page, "group river")).toBe(true);
  await expect.poll(() => wireHas(b.page, "group river")).toBe(true);
  if (await wireLacks(c.page, privateMoss))
    await unsafe("private message reached the third receiver");
  const after = Date.now();
  await attachJson(info, "three-live-receipts.json", {
    before,
    after,
    sender: "Ada",
    recipient: "Ben",
    receivedPrivateAtBen: true,
    receivedEveryoneAtCam: true,
    receivedPrivateAtCam: false,
  });
  return { before, after };
}
for (const control of [false, true]) {
  test(
    "H-5 " +
      (control
        ? "third receiver and rotated guest reject private content"
        : "delivered private chat reopens at both endpoints"),
    {
      tag: [control ? "@history-control" : "@history-workspace", "@packaged-only"],
    },
    async ({ baseURL }, info) => {
      test.setTimeout(900_000);
      await withRoom(baseURL, info, async (room) => {
        const { a, b, c } = room;
        const admissions = new Map<string, string>();
        for (const p of [a, b, c]) admissions.set(p.name, (await room.proof(p, p.name)).id);
        const receipts = await deliveries(room, info);
        if (!control) {
          await transcribe(room, true, info);
          await emitSpeech(a.page, "amber", info);
          await settled(a.page, /amber ledger/i);
          await save(a.page);
        }
        const stored = new Map<string, string[][]>();
        for (const p of [a, b, c]) {
          await leaveHistoryRoom(p.page);
          await expect(p.page.getByRole("button", { name: "Rejoin", exact: true })).toBeVisible();
          const occurrence = admissions.get(p.name);
          if (!occurrence) throw Error(`Missing admission ledger for ${p.name}`);
          const query =
            "SELECT meeting_id,id,direction,from_name,audience_kind,audience_to_name,sent_at,text FROM chat_message WHERE meeting_id=" +
            literal(occurrence) +
            " ORDER BY sent_at,id";
          const rows = await catalogSql(p.page, query);
          await attachJson(info, `${p.name}-after-leave-chat-rows.json`, {
            occurrence,
            rows,
          });
          if (p === c && rows.some((r) => r[7] === privateMoss))
            await unsafe("third guest persisted another guest's private message");
          expect(
            rows.map((r) => r[7]),
            `${p.name} stored exactly the messages witnessed in this meeting when Leave finished`,
          ).toEqual(p === c ? ["group river"] : [privateMoss, "group river"]);
          stored.set(p.name, rows);
        }
        for (const name of ["Ada", "Ben", "Cam"]) {
          const { page } = await room.cold(name);
          await page.goto("/history");
          const expected = stored.get(name);
          if (!expected?.length) throw Error(`No live receipt for ${name}`);
          const owner = await page.evaluate(() =>
            localStorage.getItem("km-transcript-local-guest-v1"),
          );
          expect(owner).toBeTruthy();
          await expect(page.getByTestId("km-history-entry-open")).toHaveCount(1);
          const coldRows = await catalogSql(
            page,
            "SELECT c.meeting_id,c.id,c.direction,c.from_name,c.audience_kind,c.audience_to_name,c.sent_at,c.text FROM chat_message c JOIN meeting_session m ON m.id=c.meeting_id WHERE m.owner=" +
              literal(owner ?? "") +
              " ORDER BY c.sent_at,c.id",
          );
          await attachJson(info, `${name}-cold-chat-rows.json`, coldRows);
          if (name === "Cam" && coldRows.some((r) => r[7] === privateMoss))
            await unsafe("private words survived a restart on an uninvolved receiver");
          expect(coldRows, "cold content matches every independently observed live row").toEqual(
            expected,
          );
          const everyone = await find(page, "group river");
          await expect(everyone.getByRole("button", { name: /Chat.*group river/i })).toHaveCount(1);
          const privateResults = await find(page, "private moss");
          const hits = await catalogSql(
            page,
            "SELECT direction,from_name,audience_kind,audience_to_name,sent_at,text FROM chat_message WHERE text=" +
              literal(privateMoss),
          );
          await attachJson(info, `${name}-private-delivery.json`, hits);
          if (name === "Cam") {
            if (
              hits.length ||
              (await privateResults.getByRole("button", { name: /Chat.*private moss/i }).count())
            )
              await unsafe("third guest could retrieve the private message from History");
            await expect(privateResults.getByRole("heading", { name: "No results" })).toBeVisible();
            await expect(privateResults).toContainText("0 groups");
            expect(hits).toEqual([]);
            await expect(page.getByTestId("km-history-entry-open")).not.toContainText([
              /private moss/i,
            ]);
            continue;
          }
          const label = name === "Ada" ? "Private to Ben" : "Private from Ada";
          expect(hits).toHaveLength(1);
          const [hit] = hits;
          if (!hit) throw Error("Missing the persisted private delivery");
          expect(hit.slice(0, 4)).toEqual([
            name === "Ada" ? "sent" : "received",
            "Ada",
            "private",
            "Ben",
          ]);
          expect(Number(hit[4])).toBeGreaterThanOrEqual(receipts.before);
          expect(Number(hit[4])).toBeLessThanOrEqual(receipts.after);
          await privateResults.getByRole("button", { name: /Chat.*private moss/i }).click();
          const row = page.getByTestId("km-history-message").filter({ hasText: "private moss" });
          await expect(row).toBeVisible();
          await expect(row).toContainText(label);
          await expect(row.locator("p")).toHaveText(privateMoss);
          await expect(row.locator("a,b,script,img")).toHaveCount(0);
          const wraps = await row.locator("p").evaluate((el) => {
            const style = getComputedStyle(el);
            return (
              el.scrollWidth <= el.clientWidth + 1 &&
              (style.overflowWrap !== "normal" || style.wordBreak !== "normal")
            );
          });
          expect(wraps, "message fits and permits wrapping of unbroken text").toBe(true);
          if (!control && name === "Ada") {
            await page.getByRole("tab", { name: "Transcript", exact: true }).click();
            await page.getByRole("button", { name: /Export/ }).click();
            const download = page.waitForEvent("download");
            await page.getByRole("button", { name: "Save TXT" }).click();
            const disk = await (await download).path();
            if (!disk) throw Error("Downloaded transcript is unavailable");
            const body = await readFile(disk, "utf8");
            expect(body).toMatch(/amber ledger/i);
            expect(body).not.toMatch(/group river|private moss/i);
          }
          if (control && name === "Ben") {
            await page.evaluate(() =>
              localStorage.setItem("km-transcript-local-guest-v1", crypto.randomUUID()),
            );
            await page.reload();
            await expect(
              page.getByRole("heading", { name: "No history on this device" }),
            ).toBeVisible();
            const rotated = await find(page, "private moss");
            if (await rotated.getByRole("button", { name: /Chat.*private moss/i }).count())
              await unsafe("rotated guest could retrieve a previous owner’s private message");
            await expect(rotated.getByRole("heading", { name: "No results" })).toBeVisible();
            await expect(rotated).toContainText("0 groups");
            await expect(page.getByTestId("km-history-entry-open")).toHaveCount(0);
          }
        }
      });
    },
  );
}
