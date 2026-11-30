import { Button } from "@know-meet/ui/components/button";
import { Input } from "@know-meet/ui/components/input";
import { KmIcon } from "@know-meet/ui/components/km-icon";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  LocalTranscriptServices,
  LocalTranscriptView,
  TranscriptOccurrence,
} from "../../../guest-meeting/local-transcript-services";
import { chronological, TranscriptRow } from "./transcript-rows";

const PAGE_SIZE = 40;
const noHits: readonly TranscriptOccurrence[] = [];

interface SearchReply {
  readonly query: string;
  readonly hits: readonly TranscriptOccurrence[] | null;
}

function readingAnchor(box: HTMLElement) {
  const top = box.getBoundingClientRect().top;
  for (const row of box.querySelectorAll<HTMLElement>("[data-line-id]")) {
    const bounds = row.getBoundingClientRect();
    if (bounds.bottom > top && row.dataset.lineId) {
      return { id: row.dataset.lineId, offset: bounds.top - top };
    }
  }
  return null;
}

function restoreReadingAnchor(box: HTMLElement, saved: ReturnType<typeof readingAnchor>) {
  if (!saved) return;
  const row = box.querySelector(`[data-line-id="${saved.id}"]`);
  if (row)
    box.scrollTop +=
      row.getBoundingClientRect().top - box.getBoundingClientRect().top - saved.offset;
}

export function LiveTranscriptReader({
  services,
  view,
  active,
  canSelectLines,
}: {
  readonly services: LocalTranscriptServices;
  readonly view: LocalTranscriptView;
  readonly active: boolean;
  readonly canSelectLines: boolean;
}) {
  const [query, setQuery] = useState("");
  const [reply, setReply] = useState<SearchReply | null>(null);
  const [lineForSave, setLineForSave] = useState<number | null>(null);
  const [selected, setSelected] = useState<TranscriptOccurrence | null>(null);
  const [following, setFollowing] = useState(true);
  const [newCount, setNewCount] = useState(0);
  const [sessionStartId, setSessionStartId] = useState<number | null>(null);
  const [extraRows, setExtraRows] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const timeline = useRef<HTMLElement>(null);
  const anchor = useRef<{ id: string; offset: number } | null>(null);
  const lastLines = useRef(view.lines);
  const previousHit = useRef<TranscriptOccurrence | null>(null);
  const term = query.trim();
  const searching = term.length > 0;
  const { lines, provisionalLines } = view;
  const finals = useMemo(() => [...lines].sort(chronological), [lines]);
  const ordered = useMemo(() => {
    if (provisionalLines.length === 0) return finals;
    const merged = [...finals];
    for (const partial of provisionalLines) {
      let position = merged.length;
      while (position > 0 && chronological(merged[position - 1], partial) > 0) position--;
      merged.splice(position, 0, partial);
    }
    return merged;
  }, [finals, provisionalLines]);
  const provisionalIds = useMemo(
    () => new Set(provisionalLines.map((line) => line.id)),
    [provisionalLines],
  );
  const currentReply = reply?.query === term ? reply : null;
  const hits = currentReply?.hits ?? noHits;
  const currentIndex = Math.max(
    0,
    hits.findIndex((hit) => hit.lineId === selected?.lineId && hit.start === selected.start),
  );
  const current = hits[currentIndex];
  const hitMap = useMemo(() => {
    const grouped = new Map<number, TranscriptOccurrence[]>();
    for (const hit of hits) {
      const found = grouped.get(hit.lineId);
      if (found) found.push(hit);
      else grouped.set(hit.lineId, [hit]);
    }
    return grouped;
  }, [hits]);
  const tailStart = Math.max(0, ordered.length - PAGE_SIZE);
  let start =
    following || sessionStartId === null
      ? tailStart
      : Math.max(
          0,
          ordered.findIndex((line) => line.id === sessionStartId),
        );
  let end = ordered.length;
  if (current) {
    const center = ordered.findIndex((line) => line.id === current.lineId);
    start = Math.max(0, Math.min(center - PAGE_SIZE / 2, tailStart));
    end = start + PAGE_SIZE;
  }
  start = Math.max(0, start - extraRows);

  useEffect(() => {
    if (!searching) return;
    if (!lines.length) {
      setReply({ query: term, hits: noHits });
      return;
    }
    let relevant = true;
    const timer = window.setTimeout(() => {
      void services.searchOccurrences(term).then(
        (found) => {
          if (relevant) setReply({ query: term, hits: found });
        },
        () => {
          if (relevant) setReply({ query: term, hits: null });
        },
      );
    }, 100);
    return () => {
      relevant = false;
      window.clearTimeout(timer);
    };
  }, [term, lines, services, searching]);

  useLayoutEffect(() => {
    const previous = lastLines.current;
    lastLines.current = lines;
    if (previous === lines || following || searching) return;
    const known = new Set(previous.map((line) => line.id));
    const additional = lines.filter((line) => !line.gap && !known.has(line.id)).length;
    if (additional) setNewCount((count) => count + additional);
  }, [lines, following, searching]);

  // Row revisions can change heights without changing the selected hit.
  // biome-ignore lint/correctness/useExhaustiveDependencies: restore the reader anchor after rows or the visible window change.
  useLayoutEffect(() => {
    const box = timeline.current;
    if (!active || !box) return;
    if (following && !searching) {
      box.scrollTop = box.scrollHeight;
      return;
    }
    const oldHit = previousHit.current;
    if (current && (current.lineId !== oldHit?.lineId || current.start !== oldHit.start)) {
      previousHit.current = current;
      const mark = box.querySelector("mark[data-current]");
      if (mark) {
        const top = mark.getBoundingClientRect().top - box.getBoundingClientRect().top;
        box.scrollTop += top - box.clientHeight / 2;
        anchor.current = readingAnchor(box);
      }
      return;
    }
    restoreReadingAnchor(box, anchor.current);
  }, [ordered, current, start, following, searching, active]);

  useEffect(() => {
    const box = timeline.current;
    if (!active || !box) return;
    const observer = new ResizeObserver(() => {
      if (following && !searching) box.scrollTop = box.scrollHeight;
      else restoreReadingAnchor(box, anchor.current);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [active, following, searching]);

  const resume = useCallback(() => {
    setQuery("");
    setReply(null);
    setSelected(null);
    setFollowing(true);
    setNewCount(0);
    setSessionStartId(null);
    setExtraRows(0);
    anchor.current = null;
    previousHit.current = null;
  }, []);

  useEffect(() => {
    if (!active || query === "") return;
    const popup = input.current?.closest<HTMLElement>('[role="dialog"], [role="complementary"]');
    if (!popup) return;
    const clearBeforeDismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      resume();
      input.current?.focus();
    };
    popup.addEventListener("keydown", clearBeforeDismiss, true);
    return () => popup.removeEventListener("keydown", clearBeforeDismiss, true);
  }, [active, query, resume]);

  function step(direction: number) {
    if (hits.length)
      setSelected(hits[(currentIndex + direction + hits.length) % hits.length] ?? null);
  }

  function trackReading(box: HTMLElement) {
    if (!active || box.clientHeight === 0) return;
    if (!searching && box.scrollHeight - box.clientHeight - box.scrollTop <= 2) {
      if (!following) resume();
      return;
    }
    anchor.current = readingAnchor(box);
    if (following && !searching) {
      setFollowing(false);
      setSessionStartId(ordered[start]?.id ?? null);
    }
  }

  return (
    <div className="km-transcript-reader">
      <div className="km-transcript-search">
        <Input
          aria-label="Search this meeting"
          placeholder="Search this meeting"
          ref={input}
          type="search"
          autoComplete="off"
          maxLength={200}
          value={query}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (!value.trim()) {
              resume();
              setQuery(value);
              return;
            }
            setQuery(value);
            setReply(null);
            setSelected(null);
            setFollowing(false);
            if (!searching) setSessionStartId(ordered[start]?.id ?? null);
            previousHit.current = null;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && searching && !event.nativeEvent.isComposing) {
              event.preventDefault();
              step(event.shiftKey ? -1 : 1);
            }
          }}
        />
        {searching ? (
          <div className="km-find-navigation">
            <span role="status">
              {currentReply === null
                ? "Searching…"
                : currentReply.hits === null
                  ? "Search unavailable. Try again."
                  : hits.length
                    ? `${currentIndex + 1} of ${hits.length}`
                    : "No matches"}
            </span>
            <Button
              variant="action"
              size="icon"
              aria-label="Previous match"
              disabled={hits.length < 2}
              onClick={() => step(-1)}
            >
              <KmIcon name="chevron-down" className="rotate-180" />
            </Button>
            <Button
              variant="action"
              size="icon"
              aria-label="Next match"
              disabled={hits.length < 2}
              onClick={() => step(1)}
            >
              <KmIcon name="chevron-down" />
            </Button>
            <Button
              variant="action"
              size="icon"
              aria-label="Clear search"
              onClick={() => {
                resume();
                input.current?.focus();
              }}
            >
              <KmIcon name="x" />
            </Button>
          </div>
        ) : null}
      </div>
      <div className="km-transcript-timeline-wrap">
        <section
          ref={timeline}
          className="km-transcript-timeline"
          aria-label="Transcript turns"
          aria-keyshortcuts="Control+End Meta+End"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard readers need to focus the timeline to scroll and return to live.
          tabIndex={0}
          onKeyDown={(event) => {
            if (
              event.target === event.currentTarget &&
              event.key === "End" &&
              (event.ctrlKey || event.metaKey) &&
              !event.altKey &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              resume();
            }
          }}
          onScroll={(event) => trackReading(event.currentTarget)}
        >
          {view.omittedLines && start === 0 ? (
            <p>Earlier lines exceeded this device’s session limit.</p>
          ) : null}
          {start > 0 && !searching ? (
            <Button
              variant="action"
              size="sm"
              onClick={() => {
                if (timeline.current) trackReading(timeline.current);
                setFollowing(false);
                setSessionStartId(ordered[start + extraRows]?.id ?? null);
                setExtraRows((value) => value + PAGE_SIZE);
              }}
            >
              Show earlier turns
            </Button>
          ) : null}
          <ol>
            {ordered.slice(start, end).map((line, index) => {
              const previous = index > 0 ? ordered[start + index - 1] : undefined;
              const showHeader =
                !line.gap &&
                (!previous ||
                  previous.gap ||
                  !line.speakerKey ||
                  previous.speakerKey !== line.speakerKey);
              const provisional = provisionalIds.has(line.id);
              const included =
                canSelectLines && !provisional ? services.includedInSave(line.id) : null;
              return (
                <TranscriptRow
                  key={line.id}
                  line={line}
                  provisional={provisional}
                  saveSelection={
                    included === null
                      ? undefined
                      : {
                          included,
                          open: lineForSave === line.id,
                          toggle: () => setLineForSave((id) => (id === line.id ? null : line.id)),
                          change: () => services.selectForSave(line.id, !included),
                        }
                  }
                  showHeader={showHeader}
                  matches={hitMap.get(line.id)}
                  activeStart={line.id === current?.lineId ? current.start : undefined}
                />
              );
            })}
          </ol>
          {view.state === "capturing" ? (
            <p className="km-listening">
              <KmIcon name="wave" />
              Listening
            </p>
          ) : null}
        </section>
        {!following && !searching ? (
          <Button className="km-jump-live" variant="action" onClick={resume}>
            <KmIcon name="chevron-down" />
            Jump to live{newCount > 0 ? ` · ${newCount} new` : ""}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
