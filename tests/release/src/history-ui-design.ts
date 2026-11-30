import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { type Browser, expect, type Page } from "@playwright/test";
import { fixtureId, historySql, ledger, quote } from "./history-catalog-fixture";
import { blocked } from "./release-env.ts";

const origin = "http://127.0.0.1:59487";
const sources = new Map<string, string>([
  ["/history/mobile.html", "docs/design/history/mobile.html"],
  ["/history/index.html", "docs/design/history/index.html"],
  ["/history/history-data.js", "docs/design/history/history-data.js"],
  ...["km.css", "km.js", "favicon.svg"].map(
    (s) => [`/prototype/assets/${s}`, `docs/design/prototype/assets/${s}`] as [string, string],
  ),
  ...[
    "inter-regular",
    "inter-medium",
    "inter-semibold",
    "jetbrains-mono-medium",
    "jetbrains-mono-semibold",
    "space-grotesk-variable",
  ].map(
    (s) => [`/fonts/${s}.woff2`, `packages/design-tokens/fonts/${s}.woff2`] as [string, string],
  ),
]);
const mime: Record<string, string> = {
  html: "text/html",
  js: "application/javascript",
  css: "text/css",
  svg: "image/svg+xml",
  woff2: "font/woff2",
};
export async function reference(browser: Browser) {
  const root = process.env["HISTORY_DESIGN_ROOT"];
  if (!root || !path.isAbsolute(root))
    throw blocked("missing frozen History prototype reference root");
  const files = new Map(
    await Promise.all(
      [...sources].map(
        async ([url, file]) => [url, await readFile(path.join(root, file))] as const,
      ),
    ),
  );
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const fonts = [
    ["Inter", "inter-regular", "400"],
    ["Inter", "inter-medium", "500"],
    ["Inter", "inter-semibold", "600"],
    ["Space Grotesk", "space-grotesk-variable", "300 700"],
    ["JetBrains Mono", "jetbrains-mono-medium", "500"],
    ["JetBrains Mono", "jetbrains-mono-semibold", "600"],
  ]
    .map(
      ([family, file, weight]) =>
        `@font-face{font-family:'${family}';src:url('${origin}/fonts/${file}.woff2');font-weight:${weight};}`,
    )
    .join("\n");
  await context.route("**/*", async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === "fonts.googleapis.com")
      return route.fulfill({ contentType: "text/css", body: fonts });
    const body = files.get(u.pathname);
    if (u.origin !== origin || !body) return route.abort();
    const extension = u.pathname.split(".").at(-1) ?? "";
    return route.fulfill({
      contentType: mime[extension] ?? "application/octet-stream",
      body,
      headers: { "access-control-allow-origin": "*" },
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4500);
  await page.goto(`${origin}/history/mobile.html`);
  const hashes = Object.fromEntries(
    Array.from(files, ([url, bytes]) => [url, createHash("sha256").update(bytes).digest("hex")]),
  );
  return { context, page, hashes };
}
type DesignMeeting = {
  id: string;
  title: string;
  code: string;
  start: number;
  durMin: number;
  people: string[];
  agents: string[];
  guest?: boolean;
  transcript: string;
  recording?: string;
  chat: { from: string; t: number; text: string; private?: string }[];
  lines: [number, string, string | number][];
};
declare global {
  interface Window {
    KMHistoryData?: {
      SPK: Record<string, { name: string }>;
      SEED: (Omit<DesignMeeting, "start"> & { start: Date })[];
    };
  }
}

export async function populateDesign(candidate: Page, ref: Page) {
  const data = await ref.evaluate(() => {
    const reference = window.KMHistoryData;
    if (!reference) throw Error("Missing prototype meeting data");
    const { SPK, SEED } = reference;
    return { speakers: SPK, meetings: SEED.map((m) => ({ ...m, start: m.start.getTime() })) };
  });
  const owner = quote(ledger.owner),
    sql = [
      "BEGIN",
      `DELETE FROM history_transcript WHERE owner=${owner}`,
      `DELETE FROM meeting_session WHERE owner=${owner}`,
      `DELETE FROM history_title_override WHERE owner=${owner}`,
    ];
  function name(key: string) {
    const n = data.speakers[key];
    if (!n) throw Error(`Unknown prototype speaker ${key}`);
    return n.name;
  }
  let partner = "";
  for (const [i, m] of data.meetings.entries()) {
    const id = fixtureId(500 + i),
      tx = fixtureId(600 + i);
    if (m.id === "partner-onboarding") partner = id;
    const people = [...m.people, ...m.agents].map((key) => ({ identity: key, name: name(key) }));
    sql.push(`INSERT INTO meeting_session(id,owner,room_code,title,joined_at,left_at,end_reason,participants,guest)
    VALUES(${quote(id)},${owner},${quote(m.code)},${quote(m.title || `Meeting ${m.code}`)},${m.start},${m.start + m.durMin * 60_000},'left',${quote(JSON.stringify(people))},${m.guest === true})`);
    if (m.transcript === "complete" || m.transcript === "incomplete") {
      sql.push(
        `INSERT INTO history_transcript(owner,id,occurrence_id,label,saved_at,incomplete,revision,provenance,fingerprint) VALUES(${owner},${quote(tx)},${quote(id)},'Design transcript',${quote(new Date(m.start + m.durMin * 60_000).toISOString())},${m.transcript === "incomplete"},1,'local-save','signed-design-data')`,
      );
      for (const [j, [t, spk, value]] of m.lines.entries()) {
        const gap = spk === "gap",
          end = gap ? t + Number(value) : t + 1;
        sql.push(`INSERT INTO history_segment(owner,entry_id,id,start_ms,end_ms,text,gap,speaker)
        VALUES(${owner},${quote(tx)},${j + 1},${t * 1000},${end * 1000},${quote(gap ? "" : String(value))},${gap},${gap ? "NULL" : quote(name(spk))})`);
      }
    }
    for (const [j, msg] of m.chat.entries()) {
      sql.push(
        `INSERT INTO chat_message VALUES(${quote(id)},${quote(`design-${j}`)},${quote(msg.from === "you" ? "sent" : "received")},${quote(msg.from)},${quote(name(msg.from))},${quote(msg.private ? "private" : "everyone")},${msg.private ? quote(msg.private) : "NULL"},${msg.private ? quote(name(msg.private)) : "NULL"},${quote(msg.text)},${m.start + msg.t * 1000})`,
      );
    }
  }
  const meeting = data.meetings.find((m) => m.id === "partner-onboarding");
  if (!partner || !meeting) throw Error("Signed dataset has no Partner onboarding meeting");
  await historySql(candidate, sql.concat("COMMIT").join(";"));
  await candidate.reload();
  return {
    partner,
    lines: meeting.lines.filter((l) => l[1] !== "gap").map((l) => String(l[2])),
  };
}
export async function selectReference(page: Page, width: number, theme: "light" | "dark") {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((t) => localStorage.setItem("km-meet-theme", t), theme);
  await page.goto(`${origin}/history/${width === 375 ? "mobile.html" : "index.html"}`);
  if (width === 768) await page.getByRole("button", { name: "Show meeting list" }).click();
  await page.locator("#row-partner-onboarding").click();
  await page.getByRole("tab", { name: "Transcript", exact: true }).click();
  await expect(page.locator(width === 375 ? ".line p.s" : ".tx-line p.s").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => {}));
}
export async function measured(page: Page, selectors: Record<string, string>) {
  return page.evaluate((selectors) => {
    const parts: Record<
      string,
      {
        x: number;
        y: number;
        w: number;
        h: number;
        text: string;
        px: number;
        family: string;
        color: string;
        background: string;
        weight: string;
        lineHeight: string;
        clipped: boolean;
      }
    > = {};
    for (const [part, selector] of Object.entries(selectors)) {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) throw Error(`Missing ${part} (${selector})`);
      const rect = el.getBoundingClientRect(),
        s = getComputedStyle(el);
      let bg = "transparent";
      for (let e: Element | null = el; e; e = e.parentElement) {
        const c = getComputedStyle(e).backgroundColor;
        if (!["transparent", "rgba(0, 0, 0, 0)"].includes(c)) {
          bg = c;
          break;
        }
      }
      parts[part] = {
        x: rect.x,
        y: rect.y,
        w: rect.width,
        h: rect.height,
        // biome-ignore lint/performance/useDomNodeTextContent: Compare only the rendered text of each captured region.
        text: el.innerText,
        px: parseFloat(s.fontSize),
        family: (s.fontFamily.split(",")[0] ?? "").replaceAll('"', "").toLowerCase().trim(),
        color: s.color,
        background: bg,
        weight: s.fontWeight,
        lineHeight: s.lineHeight,
        clipped: el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1,
      };
    }
    return {
      theme: document.documentElement.dataset["theme"],
      overflow: document.documentElement.scrollWidth - innerWidth,
      parts,
    };
  }, selectors);
}
