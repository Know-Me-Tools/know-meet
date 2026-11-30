// TJ-ARCH-MOB-001 compliant
import type { GroupKey, HistorySection, ReaderTranscript, WorkspaceEntry } from "./workspace-model";

export const sections = ["overview", "transcript", "chat", "recording", "details"] as const;
export const sectionNames = {
  overview: "Overview",
  transcript: "Transcript",
  chat: "Chat",
  recording: "Recording",
  details: "Details",
} as const;
export const initialSection = (e: WorkspaceEntry): HistorySection =>
  e.key.startsWith("transcript:")
    ? "transcript"
    : !e.transcripts.length && e.chat.length
      ? "chat"
      : "overview";
export const duration = (ms: number) =>
  ms < 60_000 ? `${Math.floor(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min`;
export function timestamp(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .slice(s >= 3600 ? 0 : 1)
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export function bytes(n: number | null) {
  if (n === null) return "Size unavailable";
  return n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)} MB`
    : n >= 1_000
      ? `${Math.round(n / 1000)} KB`
      : `${n} B`;
}
export function dayBucket(at: number, now = new Date()) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (at >= day.getTime()) return "Today";
  day.setDate(day.getDate() - 1);
  if (at >= day.getTime()) return "Yesterday";
  day.setDate(day.getDate() - 5);
  return at >= day.getTime() ? "Past 7 days" : "Earlier";
}
export function gaps(transcript: ReaderTranscript) {
  const merged: { startMs: number; endMs: number }[] = [];
  const sorted = transcript.gaps
    .filter(
      (g) =>
        Number.isFinite(g.startMs) &&
        Number.isFinite(g.endMs) &&
        g.startMs >= 0 &&
        g.endMs > g.startMs,
    )
    .sort((a, b) => a.startMs - b.startMs);
  for (const gap of sorted) {
    const last = merged.at(-1);
    if (last && last.endMs >= gap.startMs) last.endMs = Math.max(last.endMs, gap.endMs);
    else merged.push({ ...gap });
  }
  return merged;
}
export function speechLabel(e: WorkspaceEntry) {
  if (e.transcripts.length)
    return e.transcripts.some((t) => t.incomplete || t.gaps.length) ? "Incomplete" : "Complete";
  return { unknown: "Unavailable", never: "Never transcribed", cleared: "Cleared" }[e.speechState];
}
export type Source = "Title" | "People" | "Summary" | "Transcript" | "Chat";
export interface Hit {
  source: Source;
  section: HistorySection;
  text: string;
  offset: number;
  sourceId: string;
  transcriptId?: string;
  meta: string;
}
export function offsets(text: string, query: string) {
  if (!query) return [];
  // Regex match indices refer to the original text even when Unicode case folding changes length.
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Array.from(text.matchAll(new RegExp(escaped, "giu")), (m) => m.index);
}
export function searchEntries(entries: readonly WorkspaceEntry[], query: string, newest: boolean) {
  const groups = entries.map((entry) => {
    const hits: Hit[] = [];
    function add(
      source: Source,
      section: HistorySection,
      text: string,
      sourceId: string,
      meta: string,
      transcriptId?: string,
    ) {
      for (const offset of offsets(text, query))
        hits.push({
          source,
          section,
          text,
          sourceId,
          offset,
          meta,
          ...(transcriptId === undefined ? {} : { transcriptId }),
        });
    }
    add("Title", "overview", entry.title, "title", "");
    entry.people.forEach((name, i) => {
      add("People", "overview", name, `person-${i}`, "");
    });
    if (entry.summary)
      add("Summary", "overview", entry.summary.text, "summary", entry.summary.author);
    for (const t of entry.transcripts)
      for (const line of t.lines)
        add(
          "Transcript",
          "transcript",
          line.text,
          line.id,
          [line.speaker, line.startMs === null ? null : timestamp(line.startMs)]
            .filter(Boolean)
            .join(" · "),
          t.id,
        );
    for (const msg of entry.chat)
      add(
        "Chat",
        "chat",
        msg.text,
        msg.id,
        [msg.sender, msg.audience, new Date(msg.at).toLocaleTimeString()].join(" · "),
      );
    return {
      entry,
      hits,
      score: hits.reduce(
        (s, h) => s + { Title: 4, People: 2, Summary: 2, Transcript: 1, Chat: 1 }[h.source],
        0,
      ),
    };
  });
  return groups
    .filter((g) => g.hits.length)
    .sort(
      (a, b) =>
        (newest ? 0 : b.score - a.score) ||
        b.entry.at - a.entry.at ||
        compareKeys(a.entry.key, b.entry.key),
    );
}
export const compareKeys = (a: GroupKey, b: GroupKey) => (a < b ? -1 : a > b ? 1 : 0);
export function exportTranscript(
  e: WorkspaceEntry,
  t: ReaderTranscript,
  format: "txt" | "md" | "srt",
) {
  const srtTime = (n: number) =>
    [Math.floor(n / 3600000), Math.floor(n / 60000) % 60, Math.floor(n / 1000) % 60]
      .map((v) => String(v).padStart(2, "0"))
      .join(":") +
    "," +
    String(Math.floor(n) % 1000).padStart(3, "0");
  if (format === "srt")
    return t.lines
      .flatMap((l) =>
        l.startMs !== null && l.endMs !== null && l.startMs >= 0 && l.endMs > l.startMs
          ? [{ start: l.startMs, end: l.endMs, text: l.text }]
          : [],
      )
      .sort((a, b) => a.start - b.start)
      .map((l, i) => `${i + 1}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${l.text}`)
      .join("\n\n");
  const escapeMarkdown = (s: string) =>
    format === "md" ? s.replace(/[\\`*_{}[\]()#+.!<>|~-]/g, "\\$&") : s;
  return [
    format === "md" ? `# ${escapeMarkdown(e.title)}` : e.title,
    "",
    ...t.lines.map((l) =>
      [
        l.startMs === null ? "" : timestamp(l.startMs),
        l.speaker ? `${escapeMarkdown(l.speaker)}:` : "",
        escapeMarkdown(l.text),
      ]
        .filter(Boolean)
        .join(" "),
    ),
  ].join("\n");
}
