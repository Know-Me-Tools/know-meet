import type { Page } from "@playwright/test";
import { catalogSql, openLegacyObserver, releasedGroup } from "./history-catalog-sql.ts";

const catalogGroup = "know-meet-history";

interface Stored {
  entry: string;
  occurrence: string | null;
  id: number;
  text: string;
  speaker: string | null;
  start: number;
  end: number;
}

interface Snapshot {
  entries: number;
  segments: number;
  words: Stored[];
}

const empty = { entries: 0, segments: 0, words: [] };

async function snapshot(page: Page, authority: "catalog" | "legacy"): Promise<Snapshot> {
  const catalog = authority === "catalog";
  const group = catalog ? catalogGroup : releasedGroup;
  const exists = await page.evaluate(async (group) => {
    if (typeof indexedDB.databases !== "function")
      throw new Error("BLOCKED: browser IndexedDB inventory is unavailable");
    return (await indexedDB.databases()).some(({ name }) => name?.includes(group));
  }, group);
  if (!exists) return empty;

  // Only run-owned disposable profiles are queried. The history observer
  // connects independently of the feature's read/store API.
  const close = catalog ? undefined : await openLegacyObserver(page);
  try {
    const entries = catalog ? "history_transcript" : "speech_entries";
    const segments = catalog ? "history_segment" : "speech_lines";
    const key = catalog ? "entry_id" : "entry";
    const present = await catalogSql(
      page,
      `SELECT to_regclass('${entries}')::text, to_regclass('${segments}')::text`,
      group,
      true,
    );
    if (!present[0]?.[0] && !present[0]?.[1]) return empty;
    const [result] = await catalogSql(
      page,
      `SELECT json_build_object(
        'entries', (SELECT count(*) FROM ${entries}),
        'segments', (SELECT count(*) FROM ${segments}),
        'words', (SELECT coalesce(json_agg(
          json_build_object('entry', line.${key}, 'occurrence', ${catalog ? "header.occurrence_id" : "NULL"},
            'id', line.id, 'text', line.text, 'speaker', line.speaker,
            'start', line.start_ms, 'end', line.end_ms)
          ORDER BY line.${key},line.id), '[]'::json)
          FROM ${segments} line JOIN ${entries} header
            ON header.owner=line.owner AND header.id=line.${key}
          WHERE NOT line.gap)
      )::text`,
      group,
      true,
    );
    const raw = result?.[0];
    if (!raw) throw new Error("BLOCKED: independent retention observer received no snapshot");
    return JSON.parse(raw) as Snapshot;
  } finally {
    await close?.();
  }
}

export async function retainedSnapshot(page: Page) {
  const catalog = await snapshot(page, "catalog");
  const legacy = await snapshot(page, "legacy");
  return { catalog, legacy };
}

export async function storedRows(page: Page): Promise<Stored[]> {
  const { catalog, legacy } = await retainedSnapshot(page);
  if (legacy.entries || legacy.segments)
    throw new Error("Unexpected durable transcript rows remain in the legacy store");
  return catalog.words;
}
