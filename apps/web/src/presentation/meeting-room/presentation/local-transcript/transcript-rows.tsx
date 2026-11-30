import { Button } from "@know-meet/ui/components/button";
import { memo, type ReactNode } from "react";
import type {
  LocalTranscriptLine,
  TranscriptOccurrence,
} from "../../../guest-meeting/local-transcript-services";

export function chronological(a: LocalTranscriptLine, b: LocalTranscriptLine) {
  return (a.windowStartMs ?? a.startMs) - (b.windowStartMs ?? b.startMs) || a.id - b.id;
}

export function speakerLabel(line: LocalTranscriptLine) {
  return line.speaker?.trim() || "Unknown speaker";
}

function timestamp(ms: number) {
  const seconds = Math.floor(ms / 1_000);
  const minutes = Math.floor(seconds / 60);
  return [
    ...(minutes >= 60 ? [String(Math.floor(minutes / 60))] : []),
    String(minutes % 60).padStart(2, "0"),
    String(seconds % 60).padStart(2, "0"),
  ].join(":");
}

function highlighted(text: string, matches: readonly TranscriptOccurrence[], activeStart?: number) {
  // Overlapping phrase hits share characters. Give the active hit the entire
  // highlighted range while emitting each character of the original line once.
  const active = matches.find((hit) => hit.start === activeStart);
  const parts: ReactNode[] = [];
  let offset = 0;
  function addRange(start: number, end: number, current: boolean) {
    const from = Math.max(offset, start);
    if (from >= end) return;
    parts.push(text.slice(offset, from));
    parts.push(
      <mark key={from} data-current={current || undefined}>
        {text.slice(from, end)}
      </mark>,
    );
    offset = end;
  }
  for (const match of matches) {
    if (!active || match.end <= active.start || match.start >= active.end) {
      addRange(match.start, match.end, false);
    } else {
      addRange(match.start, Math.min(match.end, active.start), false);
      addRange(active.start, active.end, true);
      addRange(Math.max(active.end, match.start), match.end, false);
    }
  }
  parts.push(text.slice(offset));
  return parts;
}

export const TranscriptRow = memo(function TranscriptRow({
  line,
  showHeader,
  provisional,
  matches,
  activeStart,
  saveSelection,
}: {
  readonly line: LocalTranscriptLine;
  readonly showHeader: boolean;
  readonly provisional: boolean;
  readonly matches?: readonly TranscriptOccurrence[] | undefined;
  readonly activeStart?: number | undefined;
  readonly saveSelection?:
    | {
        readonly open: boolean;
        readonly included: boolean;
        readonly toggle: () => void;
        readonly change: () => void;
      }
    | undefined;
}) {
  const text = matches?.length ? highlighted(line.text, matches, activeStart) : line.text;
  return (
    <li data-line-id={line.id} className={showHeader || line.gap ? "km-turn-start" : undefined}>
      {showHeader || line.gap ? (
        <div className="km-turn-header">
          {line.gap ? null : <strong>{speakerLabel(line)}</strong>}
          <time dateTime={`PT${line.startMs / 1000}S`}>{timestamp(line.startMs)}</time>
        </div>
      ) : null}
      <p data-provisional={provisional || undefined} data-gap={line.gap || undefined}>
        {saveSelection ? (
          <button
            type="button"
            className="km-transcript-save-line"
            aria-expanded={saveSelection.open}
            onClick={saveSelection.toggle}
          >
            {text}
          </button>
        ) : (
          text
        )}
      </p>
      {saveSelection?.open ? (
        <section className="km-transcript-save-choice" aria-label="Settled transcript result">
          <span>
            {saveSelection.included ? "Included in next save" : "Excluded from next save"}
          </span>
          <Button size="sm" variant="secondary" onClick={saveSelection.change}>
            {saveSelection.included
              ? "Exclude this line from the next save"
              : "Include this line in the next save"}
          </Button>
        </section>
      ) : null}
    </li>
  );
});
