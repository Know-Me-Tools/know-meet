// TJ-ARCH-MOB-001 compliant
import { parseMeetingHistoryId } from "@know-meet/domain";
import type { GroupKey, HistorySection } from "./workspace-model";
import { sections } from "./workspace-reading";
export type Tab = { key: GroupKey; section: HistorySection };
export function readTabs(storageKey: string): Tab[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const tabs: Tab[] = [];
    for (const value of raw as unknown[]) {
      if (
        typeof value !== "object" ||
        value === null ||
        !("key" in value) ||
        typeof value.key !== "string" ||
        !("section" in value)
      )
        continue;
      const parsed = parseFragment(value.key);
      const section = sections.find((s) => s === value.section);
      if (parsed.key === value.key && section && !tabs.some((t) => t.key === parsed.key))
        tabs.push({ key: parsed.key, section });
    }
    return tabs;
  } catch {
    return [];
  }
}
export function parseFragment(hash: string) {
  const [key, section, encodedAnchor] = hash.replace(/^#/, "").split("/");
  if (!key || key === "results") return { key: null, section: null, anchor: null, invalid: false };
  const valid = key.startsWith("meeting:")
    ? parseMeetingHistoryId(key.slice(8)) !== null
    : key.startsWith("transcript:") && key.length > 11;
  if (!valid || (section && !sections.some((s) => s === section)))
    return { key: null, section: null, anchor: null, invalid: true };
  try {
    const anchor = encodedAnchor
      ? (JSON.parse(decodeURIComponent(encodedAnchor)) as unknown)
      : null;
    const obj =
      anchor &&
      typeof anchor === "object" &&
      "sourceId" in anchor &&
      typeof anchor.sourceId === "string"
        ? {
            sourceId: anchor.sourceId,
            ...("transcriptId" in anchor && typeof anchor.transcriptId === "string"
              ? { transcriptId: anchor.transcriptId }
              : {}),
            ...("offset" in anchor &&
            typeof anchor.offset === "number" &&
            Number.isSafeInteger(anchor.offset) &&
            anchor.offset >= 0
              ? { offset: anchor.offset }
              : {}),
          }
        : null;
    return {
      key: key as GroupKey,
      section: sections.find((s) => s === section) ?? null,
      anchor: obj,
      invalid: false,
    };
  } catch {
    return { key: null, section: null, anchor: null, invalid: true };
  }
}
