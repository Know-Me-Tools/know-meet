// TJ-ARCH-MOB-001 compliant
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReaderLine, ReaderTranscript, WorkspaceEntry } from "../application/workspace-model";
import {
  duration,
  exportTranscript,
  gaps,
  offsets,
  timestamp,
} from "../application/workspace-reading";
import { Action, focusSource, Highlight, sourceElement } from "./workspace-controls";
import { WorkspaceSheet } from "./workspace-dialogs";
export interface ReaderTarget {
  sourceId: string;
  transcriptId?: string;
  query: string;
  offset: number;
  serial: number | string;
}
const formats = ["txt", "md", "srt"] as const;
function save(e: WorkspaceEntry, t: ReaderTranscript, format: (typeof formats)[number]) {
  const content = exportTranscript(e, t, format);
  const url = URL.createObjectURL(
    new Blob([content], {
      type: format === "srt" ? "application/x-subrip;charset=utf-8" : "text/plain;charset=utf-8",
    }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download =
    (e.title.replace(/[^\p{L}\p{N} ._-]+/gu, "-").trim() || "Transcript") + "." + format;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Turn({
  line,
  showSpeaker,
  query,
  current,
}: {
  line: ReaderLine;
  showSpeaker: boolean;
  query: string;
  current: number | undefined;
}) {
  return (
    <div
      className="hw-turn"
      id={sourceElement(line.id)}
      tabIndex={-1}
      data-history-segment={line.id}
    >
      <span className="hw-time">{line.startMs === null ? "" : timestamp(line.startMs)}</span>
      <div>
        {showSpeaker && <strong>{line.speaker ?? "Unattributed"}</strong>}
        <p>
          <Highlight
            text={line.text}
            query={query}
            {...(current === undefined ? {} : { current })}
          />
        </p>
      </div>
    </div>
  );
}
export function TranscriptReader({
  entry,
  target,
}: {
  entry: WorkspaceEntry;
  target: ReaderTarget | null;
}) {
  const [chosen, setChosen] = useState<string | null>(null),
    [filter, setFilter] = useState(""),
    [query, setQuery] = useState(""),
    [index, setIndex] = useState(0);
  const [sheet, setSheet] = useState<"share" | "speakers" | null>(null),
    [status, setStatus] = useState("");
  const t = entry.transcripts.find((s) => s.id === chosen) ?? entry.transcripts[0];
  const lastTarget = useRef<number | string | null>(null);
  const find = useRef<HTMLInputElement>(null);
  const lines = useMemo(
    () => t?.lines.filter((l) => !filter || l.speaker === filter) ?? [],
    [t, filter],
  );
  const hits = useMemo(
    () => lines.flatMap((l) => offsets(l.text, query).map((offset) => ({ id: l.id, offset }))),
    [lines, query],
  );
  const activeIndex = hits.length ? Math.min(index, hits.length - 1) : 0;
  const current = hits[activeIndex];
  useEffect(() => {
    if (!target) {
      lastTarget.current = null;
      return;
    }
    const source = entry.transcripts.find((s) => s.id === target.transcriptId);
    const line = source?.lines.find((l) => l.id === target.sourceId);
    if (
      !source ||
      !line ||
      (target.query && !offsets(line.text, target.query).includes(target.offset))
    ) {
      setStatus("This passage is no longer available.");
      return;
    }
    if (target.serial === lastTarget.current) return;
    lastTarget.current = target.serial;
    setStatus("");
    const matches = source.lines.flatMap((l) =>
      offsets(l.text, target.query).map((offset) => ({ id: l.id, offset })),
    );
    setChosen(source.id);
    setFilter("");
    setQuery(target.query);
    setIndex(
      Math.max(
        0,
        matches.findIndex((h) => h.id === target.sourceId && h.offset === target.offset),
      ),
    );
    requestAnimationFrame(() => focusSource(target.sourceId));
  }, [target, entry.transcripts]);
  const step = (amount: number) => {
    if (!hits.length) return;
    const next = (activeIndex + amount + hits.length) % hits.length;
    setIndex(next);
    const hit = hits[next];
    if (hit) requestAnimationFrame(() => focusSource(hit.id));
  };
  useEffect(() => {
    function readerKey(ev: globalThis.KeyboardEvent) {
      if (
        !find.current?.getClientRects().length ||
        document.querySelector('[role="dialog"],[role="alertdialog"]')
      )
        return;
      const mod = ev.metaKey || ev.ctrlKey;
      if (mod && ev.key.toLowerCase() === "f") {
        ev.preventDefault();
        find.current.focus();
        find.current.select();
      } else if (
        ev.key === "F3" ||
        (mod && ev.key.toLowerCase() === "g") ||
        (ev.key === "Enter" && ev.target instanceof HTMLElement && ev.target.closest(".hw-turn"))
      ) {
        ev.preventDefault();
        step(ev.shiftKey ? -1 : 1);
      }
    }
    window.addEventListener("keydown", readerKey);
    return () => window.removeEventListener("keydown", readerKey);
  });
  if (!t)
    return (
      <div className="hw-empty">
        <h3>
          {entry.speechState === "cleared"
            ? "Transcript cleared"
            : entry.speechState === "never"
              ? "No local transcription ran on this device"
              : "No saved transcript available"}
        </h3>
        <p>This browser has no retained words for this meeting.</p>
      </div>
    );
  const transcript = t;
  const speakers = [...new Set(t.lines.flatMap((l) => (l.speaker ? [l.speaker] : [])))];
  const merged = gaps(t),
    missing = merged.reduce((total, g) => total + g.endMs - g.startMs, 0);

  async function copy() {
    try {
      await navigator.clipboard.writeText(exportTranscript(entry, transcript, "txt"));
      setStatus("Transcript copied.");
    } catch {
      setStatus("Copy unavailable. Download the transcript instead.");
    }
  }
  async function share() {
    try {
      await navigator.share({
        title: entry.title,
        text: exportTranscript(entry, transcript, "txt"),
      });
      setSheet(null);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        setStatus("Sharing unavailable. Copy or download the transcript.");
    }
  }
  const selectSpeaker = (name: string) => {
    setFilter(name);
    setIndex(0);
    setSheet(null);
  };
  const shown = new Set<number>();
  const gapRows = (before: number) =>
    merged
      .filter((g) => g.startMs <= before && !shown.has(g.startMs))
      .map((g) => {
        shown.add(g.startMs);
        return (
          <div className="hw-gap" key={"gap-" + g.startMs}>
            <span className="hw-time">{timestamp(g.startMs)}</span>
            <span>{duration(g.endMs - g.startMs)} not captured</span>
          </div>
        );
      });
  const fileButtons = formats.map((f) => (
    <Action
      key={f}
      icon="download"
      disabled={f === "srt" && !exportTranscript(entry, t, "srt")}
      onClick={() => save(entry, t, f)}
    >
      Save {f.toUpperCase()}
    </Action>
  ));
  return (
    <section className="hw-transcript" aria-label="Transcript reader">
      {entry.transcripts.length > 1 && (
        <label>
          Saved transcript
          <select
            value={t.id}
            onChange={(e) => {
              setChosen(e.target.value);
              setIndex(0);
              setFilter("");
            }}
          >
            {entry.transcripts.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="hw-reader-tools">
        <div className="hw-find">
          <label htmlFor="hw-find">Find in transcript</label>
          <div>
            <input
              id="hw-find"
              ref={find}
              placeholder="Find a word or phrase"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  step(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.stopPropagation();
                  setQuery("");
                  setIndex(0);
                }
              }}
            />
            <span aria-live="polite">
              {query ? (hits.length ? `${activeIndex + 1}/${hits.length}` : "0 matches") : ""}
            </span>
            <button
              type="button"
              aria-label="Previous match"
              disabled={!hits.length}
              onClick={() => step(-1)}
            >
              ↑
            </button>
            <button
              type="button"
              aria-label="Next match"
              disabled={!hits.length}
              onClick={() => step(1)}
            >
              ↓
            </button>
          </div>
        </div>
        <label className="hw-speaker-select">
          Speaker
          <select value={filter} onChange={(e) => selectSpeaker(e.target.value)}>
            <option value="">Everyone</option>
            {speakers.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
        <Action className="hw-phone-only" icon="users" onClick={() => setSheet("speakers")}>
          {filter || "Everyone"}
        </Action>
        <div className="hw-transcript-actions">
          <Action icon="copy" className="hw-wide-only" onClick={() => void copy()}>
            Copy
          </Action>
          <Action icon="download" onClick={() => setSheet("share")}>
            <span className="hw-wide-only">Export</span>
            <span className="hw-phone-only">Share</span>
          </Action>
        </div>
      </div>
      <div className="hw-page">
        <p className="hw-status" role="status">
          {status}
        </p>
        {(t.incomplete || merged.length > 0) && (
          <aside className="hw-warning">
            <strong>Incomplete transcript.</strong>{" "}
            {missing > 0
              ? `${duration(missing)} of known gaps.`
              : "The missing duration is unknown."}
            <p>
              Speech may be missed when a microphone changes, a connection drops or the meeting tab
              sleeps. Timed gaps are marked below.
            </p>
          </aside>
        )}
        {lines.map((line, i) => (
          <div key={line.id}>
            {line.startMs === null ? null : gapRows(line.startMs)}
            <Turn
              line={line}
              showSpeaker={i === 0 || lines[i - 1]?.speaker !== line.speaker}
              query={query}
              current={current?.id === line.id ? current.offset : undefined}
            />
          </div>
        ))}
        {gapRows(Infinity)}
        {!lines.length && <p>No saved words for this selection.</p>}
      </div>
      {sheet === "share" && (
        <WorkspaceSheet title="Share transcript" onClose={() => setSheet(null)}>
          <p>{entry.title}</p>
          <div className="hw-share-actions">
            {typeof navigator.share === "function" && (
              <Action onClick={() => void share()}>Share with another app</Action>
            )}
            <Action onClick={() => void copy()}>Copy transcript</Action>
            {fileButtons}
          </div>
          <p role="status">{status}</p>
        </WorkspaceSheet>
      )}
      {sheet === "speakers" && (
        <WorkspaceSheet title="Speaker" onClose={() => setSheet(null)}>
          {["", ...speakers].map((name) => (
            <Action key={name} aria-pressed={filter === name} onClick={() => selectSpeaker(name)}>
              {name || "Everyone"}
            </Action>
          ))}
        </WorkspaceSheet>
      )}
    </section>
  );
}
