// TJ-ARCH-MOB-001 compliant

import type { KeyboardEvent } from "react";
import { useRef, useState } from "react";
import type { GroupKey, HistorySection, WorkspaceEntry } from "../application/workspace-model";
import { dayBucket, duration, speechLabel } from "../application/workspace-reading";
import { Action } from "./workspace-controls";

const buckets = ["Today", "Yesterday", "Past 7 days", "Earlier"] as const;
const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
type Cell = "entry" | "transcript" | "chat" | "recording" | "delete";
type Cursor = { key: GroupKey; cell: Cell };
interface Props {
  entries: readonly WorkspaceEntry[];
  active: GroupKey | null;
  allowDelete: boolean;
  open(key: GroupKey, section?: HistorySection): void;
  openRecording(id: string): void;
  remove(key: GroupKey): void;
}

function sourceCells(entry: WorkspaceEntry): Cell[] {
  const cells: Cell[] = ["entry"];
  if (entry.transcripts.length) cells.push("transcript");
  if (entry.chat.length) cells.push("chat");
  if (entry.clips.some((clip) => clip.status === "available")) cells.push("recording");
  return cells;
}

function controlId(key: GroupKey, cell: Cell) {
  return cell === "entry" ? `hw-row-${key}` : `hw-row-${key}-${cell}`;
}

function initials(name: string) {
  return name
    .trim()
    .split(/\s+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join("");
}

export function WorkspaceEntryList({
  entries,
  active,
  allowDelete,
  open,
  openRecording,
  remove,
}: Props) {
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [swiped, setSwiped] = useState<GroupKey | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const currentEntry = entries.find((entry) => entry.key === cursor?.key);
  const useCursor =
    currentEntry &&
    cursor &&
    (sourceCells(currentEntry).includes(cursor.cell) ||
      (cursor.cell === "delete" && allowDelete && currentEntry.key === swiped));
  const selected = useCursor
    ? cursor
    : { key: entries.find((entry) => entry.key === active)?.key ?? entries[0]?.key, cell: "entry" };
  const grouped = new Map<string, WorkspaceEntry[]>();
  for (const entry of entries) {
    const day = dayBucket(entry.at);
    const bucket = grouped.get(day);
    if (bucket) bucket.push(entry);
    else grouped.set(day, [entry]);
  }

  function onCellKey(event: KeyboardEvent<HTMLButtonElement>, entry: WorkspaceEntry, cell: Cell) {
    const rowIndex = entries.indexOf(entry);
    const row = sourceCells(entry);
    if (swiped === entry.key && allowDelete) row.push("delete");
    let next: Cursor | undefined;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        const direction = event.key === "ArrowDown" ? 1 : -1;
        const neighbor = entries[rowIndex + direction];
        if (neighbor) {
          next = { key: neighbor.key, cell: sourceCells(neighbor).includes(cell) ? cell : "entry" };
        }
        break;
      }
      case "ArrowLeft":
      case "ArrowRight": {
        const direction = event.key === "ArrowRight" ? 1 : -1;
        const neighbor = row[row.indexOf(cell) + direction];
        if (neighbor) next = { key: entry.key, cell: neighbor };
        break;
      }
      case "Home":
      case "End": {
        const neighbor = event.key === "Home" ? entries[0] : entries.at(-1);
        if (neighbor) next = { key: neighbor.key, cell: "entry" };
        break;
      }
      case "Delete": {
        if (allowDelete) {
          event.preventDefault();
          remove(entry.key);
        }
        return;
      }
      default:
        return;
    }
    event.preventDefault();
    if (next) document.getElementById(controlId(next.key, next.cell))?.focus();
  }

  function cellProps(entry: WorkspaceEntry, cell: Cell) {
    return {
      id: controlId(entry.key, cell),
      tabIndex: selected.key === entry.key && selected.cell === cell ? 0 : -1,
      onFocus: () => setCursor({ key: entry.key, cell }),
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => onCellKey(event, entry, cell),
    };
  }

  function recording(entry: WorkspaceEntry) {
    const clip = entry.clips[0];
    if (entry.clips.length === 1 && clip?.status === "available") openRecording(clip.id);
    else open(entry.key, "recording");
  }

  if (!entries.length) return null;
  return (
    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: The WAI-ARIA grid pattern permits table[role=grid] with roving focus on cell buttons.
    <table className="hw-entry-grid" role="grid" aria-label="Meetings and standalone transcripts">
      {buckets.map((day) => {
        const group = grouped.get(day);
        if (!group?.length) return null;
        return (
          <tbody key={day} aria-label={day}>
            <tr className="hw-day-row">
              <td>
                <h2 className="hw-day">{day}</h2>
              </td>
            </tr>
            {group.map((entry) => {
              const isStandalone = entry.key.startsWith("transcript:");
              const isActive = active === entry.key;
              const cells = sourceCells(entry);
              const flags = [
                speechLabel(entry),
                entry.chat.length ? `${entry.chat.length} chat messages` : "",
                entry.clips.length ? `${entry.clips.length} recordings` : "",
              ].filter(Boolean);
              return (
                <tr
                  className="hw-row-wrap"
                  key={entry.key}
                  aria-selected={isActive}
                  data-testid="km-history-entry"
                  data-history-id={entry.key.slice(entry.key.indexOf(":") + 1)}
                >
                  <td>
                    <button
                      {...cellProps(entry, "entry")}
                      type="button"
                      className="hw-row"
                      aria-current={isActive ? "page" : undefined}
                      aria-label={[entry.title, new Date(entry.at).toLocaleString(), ...flags].join(
                        ", ",
                      )}
                      data-testid="km-history-entry-open"
                      onTouchStart={(event) => {
                        const touch = event.touches[0];
                        touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
                      }}
                      onTouchEnd={(event) => {
                        const touch = event.changedTouches[0];
                        const origin = touchStart.current;
                        if (
                          allowDelete &&
                          touch &&
                          origin &&
                          origin.x - touch.clientX > 50 &&
                          Math.abs(origin.y - touch.clientY) < 35
                        ) {
                          setSwiped(entry.key);
                        }
                        touchStart.current = null;
                      }}
                      onClick={() => {
                        if (swiped === entry.key) setSwiped(null);
                        else open(entry.key);
                      }}
                    >
                      <span className="hw-row-title">
                        <strong>{entry.title}</strong>
                        <time
                          data-testid="km-history-entry-date"
                          dateTime={new Date(entry.at).toISOString()}
                        >
                          {(day === "Today" || day === "Yesterday"
                            ? timeFormat
                            : dateFormat
                          ).format(entry.at)}
                        </time>
                      </span>
                      <span className="hw-row-meta">
                        <span className="hw-faces">
                          {entry.people.slice(0, 3).map((name, index) => (
                            // biome-ignore lint/suspicious/noArrayIndexKey: display names may repeat.
                            <span key={name + index}>{initials(name)}</span>
                          ))}
                          {entry.people.length > 3 && <span>+{entry.people.length - 3}</span>}
                        </span>
                        {entry.durationMs !== null && duration(entry.durationMs)}
                        {isStandalone && "Standalone transcript"}
                        {speechLabel(entry) === "Incomplete" && (
                          <small>Incomplete transcript</small>
                        )}
                        {entry.speechState === "cleared" && !entry.transcripts.length && (
                          <small>Cleared</small>
                        )}
                      </span>
                    </button>
                  </td>
                  {cells.includes("transcript") && (
                    <td className="hw-row-source">
                      <Action
                        {...cellProps(entry, "transcript")}
                        icon="cc"
                        size="sm"
                        variant="action"
                        data-testid="km-history-open-transcript"
                        aria-label={`Open transcript for ${entry.title}`}
                        onClick={() => open(entry.key, "transcript")}
                      >
                        Transcript
                      </Action>
                    </td>
                  )}
                  {cells.includes("chat") && (
                    <td className="hw-row-source">
                      <Action
                        {...cellProps(entry, "chat")}
                        icon="chat"
                        size="sm"
                        variant="action"
                        data-testid="km-history-open-chat"
                        aria-label={`Open chat for ${entry.title}`}
                        onClick={() => open(entry.key, "chat")}
                      >
                        Chat
                      </Action>
                    </td>
                  )}
                  {cells.includes("recording") && (
                    <td className="hw-row-source">
                      <Action
                        {...cellProps(entry, "recording")}
                        icon="film"
                        size="sm"
                        variant="action"
                        data-testid="km-history-open-recording"
                        aria-label={`Open recording for ${entry.title}`}
                        onClick={() => recording(entry)}
                      >
                        Recording
                      </Action>
                    </td>
                  )}
                  {allowDelete && swiped === entry.key && (
                    <td className="hw-row-source">
                      <button
                        {...cellProps(entry, "delete")}
                        type="button"
                        className="hw-swipe-delete"
                        onClick={() => remove(entry.key)}
                      >
                        Delete
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        );
      })}
    </table>
  );
}
