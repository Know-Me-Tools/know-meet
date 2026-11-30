import { expect, type Page } from "@playwright/test";
import { historySql } from "./history-catalog-sql";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";

export { catalogSql, historySql, openLegacyObserver } from "./history-catalog-sql";
export const fixtureId = (n: number) => `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
export const ledger = {
  version: 1,
  owner: "11111111-1111-4111-8111-111111111111",
  otherOwner: "22222222-2222-4222-8222-222222222222",
  one: fixtureId(1),
  two: fixtureId(2),
  standalone: fixtureId(3),
  oneTranscript: fixtureId(4),
  otherTranscript: fixtureId(5),
  clip: fixtureId(6),
  missingClip: fixtureId(7),
  words: [
    { id: 1, startMs: 1000, endMs: 2400, speaker: "Ada", text: "amber ledger" },
    { id: 2, startMs: 3000, endMs: 4500, speaker: "Ben", text: "return the amber ledger" },
    { id: 3, startMs: 5000, endMs: 6800, speaker: null, text: "Literal <b>résumé</b> & notes" },
  ],
  gaps: [
    [10_000, 20_000],
    [18_000, 25_000],
    [25_000, 28_000],
    [40_000, 43_000],
  ],
} as const;

interface Group {
  id: string;
  title: string;
  at: number;
  kind: "meeting" | "standalone";
}
export function volumeLedger(now: Date): Group[] {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const hour = 3_600_000;
  const base: Group[] = [
    { id: ledger.one, title: "Partner onboarding review", at: start + hour, kind: "meeting" },
    { id: ledger.two, title: "Meeting Two", at: start + 2 * hour, kind: "meeting" },
    { id: ledger.standalone, title: "Original words", at: start - hour, kind: "standalone" },
  ];
  // First two bound the midnight cutoff, next pair share a timestamp. Last two span the page edge.
  for (let i = 0; i < 48; i++) {
    const at =
      i === 0
        ? start - 1
        : i === 1
          ? start + 1
          : i === 2 || i === 3
            ? start - 2 * hour
            : start - (i - 3) * 12 * hour;
    base.push({
      id: fixtureId(100 + i),
      title: `Catalog volume ${String(i + 1).padStart(2, "0")}`,
      at,
      kind: "meeting",
    });
  }
  return base;
}

async function writeClip(page: Page) {
  return page.evaluate(async (id) => {
    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("No canvas capture");
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
    const parts: Blob[] = [];
    const stopped = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (e) => parts.push(e.data);
      recorder.onerror = () => reject(Error("Synthetic clip production failed"));
      recorder.onstop = () => resolve(new Blob(parts, { type: "video/webm" }));
    });
    try {
      recorder.start();
      for (const color of ["red", "green", "blue", "white"]) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 96, 64);
        await new Promise<void>((r) => setTimeout(r, 100));
      }
      recorder.stop();
      const blob = await stopped;
      if (blob.size === 0) throw Error("Empty synthetic recording");
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(
        "know-meet-recordings",
        { create: true },
      );
      const out = await (await dir.getFileHandle(`${id}.webm`, { create: true })).createWritable();
      await out.write(blob);
      await out.close();
      return blob.size;
    } finally {
      for (const track of stream.getTracks()) track.stop();
    }
  }, ledger.clip);
}
export async function clipDigest(page: Page) {
  return page.evaluate(async (id) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(
      "know-meet-recordings",
    );
    const f = await (await dir.getFileHandle(`${id}.webm`)).getFile();
    const digest = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
    return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, "0")).join("");
  }, ledger.clip);
}
export async function setFixtureOwner(page: Page, owner = String(ledger.owner)) {
  await page.goto("/");
  await page.evaluate(
    ({ owner, origin }) => {
      if (location.origin !== origin) throw Error("Requires its run-owned packaged origin");
      localStorage.setItem("km-transcript-local-guest-v1", owner);
    },
    { owner, origin: historyEvidenceOrigin() },
  );
}
export async function seedHistory(
  page: Page,
  {
    volume = false,
    importedStandalone = false,
  }: { volume?: boolean; importedStandalone?: boolean } = {},
) {
  await setFixtureOwner(page);
  await page.goto("/history");
  const owner = quote(ledger.owner);
  await expect
    .poll(async () => historySql(page, "SELECT to_regclass('history_import') IS NOT NULL"), {
      timeout: 60_000,
    })
    .toEqual([["t"]]);
  await expect
    .poll(async () => historySql(page, `SELECT state FROM history_import WHERE owner=${owner}`), {
      timeout: 60_000,
    })
    .toEqual([["clean"]]);
  const size = await writeClip(page);
  const groups = volumeLedger(new Date(await page.evaluate(() => Date.now())));
  const [one, two, standalone] = groups;
  if (!one || !two || !standalone) throw Error("Incomplete versioned profile");
  const q = quote;
  const inserts: string[] = ["BEGIN"];
  for (const g of (volume ? groups : groups.slice(0, 3)).filter((g) => g.kind === "meeting")) {
    const people =
      g.id === ledger.one
        ? [
            { identity: "ada", name: "Ada" },
            { identity: "ben", name: "Ben" },
          ]
        : g.id === ledger.two
          ? [{ identity: "quartzperson", name: "Quartzperson" }]
          : [];
    inserts.push(`INSERT INTO meeting_session(id,room_code,title,joined_at,left_at,end_reason,participants,owner,guest)
      VALUES(${q(g.id)},'km-abc-def',${q(g.title)},${g.at},${g.at + 60_000},'left',${q(JSON.stringify(people))},${owner},true)`);
  }
  for (const [id, meeting, label, when, who] of [
    [ledger.oneTranscript, ledger.one, "One saved transcript", one.at, ledger.owner],
    [ledger.standalone, null, standalone.title, standalone.at, ledger.owner],
    [ledger.otherTranscript, null, "Foreign owner's transcript", standalone.at, ledger.otherOwner],
  ] as const) {
    // H-7 prepared these exact standalone rows with the original released writer.
    // The foreign row remains in its own source until that owner requests an import.
    if (importedStandalone && meeting === null) continue;
    inserts.push(`INSERT INTO history_transcript(owner,id,occurrence_id,label,saved_at,incomplete,revision,provenance,fingerprint)
      VALUES(${q(who)},${q(id)},${meeting ? q(meeting) : "NULL"},${q(label)},${q(new Date(when).toISOString())},true,1,${q(meeting ? "local-save" : "legacy")},'versioned-fixture-1')`);
    for (const w of ledger.words) {
      const text =
        id === ledger.otherTranscript
          ? `foreigncanary ${w.id}`
          : id === ledger.standalone
            ? w.text.replace("amber", "indigo")
            : w.text;
      inserts.push(`INSERT INTO history_segment(owner,entry_id,id,start_ms,end_ms,text,gap,speaker)
        VALUES(${q(who)},${q(id)},${w.id},${w.startMs},${w.endMs},${q(text)},false,${w.speaker ? q(w.speaker) : "NULL"})`);
    }
  }
  if (!importedStandalone)
    inserts.push(`INSERT INTO history_import VALUES(${q(ledger.otherOwner)},'clean','fixture-v1')`);
  for (const [i, [start, end]] of ledger.gaps.entries())
    inserts.push(
      `INSERT INTO history_segment(owner,entry_id,id,start_ms,end_ms,text,gap) VALUES(${owner},${q(ledger.oneTranscript)},${4 + i},${start},${end},'',true)`,
    );
  inserts.push(`INSERT INTO history_retention VALUES(${owner},${q(ledger.one)})`);
  inserts.push(`INSERT INTO chat_message VALUES
    (${q(ledger.one)},'group','sent','ada','Ada','everyone',NULL,NULL,'group river',${one.at + 1000}),
    (${q(ledger.one)},'private','sent','ada','Ada','private','ben','Ben','private moss <b>room</b> https://example.invalid/moss',${one.at + 2000}),
    (${q(ledger.two)},'received','received','ben','Ben','everyone',NULL,NULL,'amber is in chat',${two.at + 1000})`);
  for (const [i, id] of [ledger.clip, ledger.missingClip].entries()) {
    inserts.push(`INSERT INTO recording(id,room_code,file_name,mime_type,started_at,ended_at,size_bytes,end_reason)
      VALUES(${q(id)},'km-abc-def',${q(`${id}.webm`)},'video/webm',${one.at + i * 1000},${one.at + i * 1000 + 400},${size},'stopped')`);
    inserts.push(
      `INSERT INTO meeting_recording_link VALUES(${q(ledger.one)},${q(id)},${one.at + i * 1000})`,
    );
  }
  await historySql(page, inserts.concat("COMMIT").join(";"));
  await page.reload();
  await expect(
    page.getByTestId("km-history-entry-open").filter({ hasText: one.title }),
  ).toBeVisible({ timeout: 45_000 });
}
