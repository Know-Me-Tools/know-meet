// TJ-ARCH-MOB-001 compliant

import type { KeyboardEvent } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWidthClass } from "../../../app/frame/use-width-class";
import type {
  HistorySection,
  HistoryWorkspaceModel,
  WorkspaceEntry,
} from "../application/workspace-model";
import {
  bytes,
  duration,
  sectionNames,
  sections,
  speechLabel,
} from "../application/workspace-reading";
import { DeviceOnlyNotice } from "./device-only-notice";
import { Action, focusSource, Highlight, Icon, sourceElement } from "./workspace-controls";
import { OriginalTranscriptConfirmation, WorkspaceSheet } from "./workspace-dialogs";
import { Recordings } from "./workspace-recordings";
import type { ReaderTarget } from "./workspace-transcript";
import { TranscriptReader } from "./workspace-transcript";

const icons = {
  overview: "info",
  transcript: "cc",
  chat: "chat",
  recording: "film",
  details: "database",
} as const;
type Props = {
  entry: WorkspaceEntry;
  model: HistoryWorkspaceModel;
  section: HistorySection;
  target: ReaderTarget | null;
  choose(s: HistorySection): void;
  remove(): void;
  originalRemoved(): void;
  back(): void;
  sidebar(): void;
};
function Overview({
  entry,
  choose,
  query,
}: {
  entry: WorkspaceEntry;
  choose(s: HistorySection): void;
  query: string;
}) {
  const states = [
    { section: "transcript", available: entry.transcripts.length > 0, label: speechLabel(entry) },
    {
      section: "chat",
      available: entry.chat.length > 0,
      label: entry.chat.length ? `${entry.chat.length} messages` : "None received",
    },
    {
      section: "recording",
      available: entry.clips.length > 0,
      label: entry.clips.some((c) => c.status === "available")
        ? "On this device"
        : entry.clips.length
          ? "See recording status"
          : "No linked clips",
    },
  ] as const;
  const wordCounts = new Map<string, number>();
  const seenNames = new Map<string, number>();
  let total = 0;
  for (const t of entry.transcripts)
    for (const l of t.lines) {
      const words = l.text.trim().split(/\s+/u).filter(Boolean).length;
      total += words;
      if (l.speaker) wordCounts.set(l.speaker, (wordCounts.get(l.speaker) ?? 0) + words);
    }
  return (
    <div className="hw-page hw-overview">
      <section>
        <h3>Saved for this {entry.key.startsWith("transcript:") ? "transcript" : "meeting"}</h3>
        <div className="hw-source-cards">
          {states.map((s) => (
            <div key={s.section}>
              <small>
                <Icon name={icons[s.section]} />
                {sectionNames[s.section]}
              </small>
              {s.available ? (
                <button type="button" onClick={() => choose(s.section)}>
                  {s.label}
                </button>
              ) : (
                <strong>{s.label}</strong>
              )}
            </div>
          ))}
        </div>
      </section>
      <section id={sourceElement("summary")} tabIndex={-1}>
        <h3>Summary</h3>
        {entry.summary ? (
          <>
            <p>
              <Highlight text={entry.summary.text} query={query} />
            </p>
            <small>Written by {entry.summary.author}</small>
          </>
        ) : (
          <p>
            No summary was saved{" "}
            {entry.guest === true ? "for this guest meeting" : "for this entry"}.
          </p>
        )}
      </section>
      <section>
        <h3>Who was there</h3>
        {entry.people.length === 0 ? (
          <p>Participant details are unavailable.</p>
        ) : (
          <ul className="hw-people">
            {entry.people.map((p, i) => {
              const occurrence = (seenNames.get(p) ?? 0) + 1;
              seenNames.set(p, occurrence);
              const n = wordCounts.get(p);
              const pct = total && n !== undefined ? Math.round((100 * n) / total) : null;
              return (
                <li
                  key={`${p.length}:${p}:${occurrence}`}
                  id={sourceElement(`person-${i}`)}
                  tabIndex={-1}
                >
                  <span className="hw-avatar" aria-hidden="true">
                    {p
                      .trim()
                      .split(/\s+/u)
                      .slice(0, 2)
                      .map((v) => v[0])
                      .join("")}
                  </span>
                  <span>
                    <Highlight text={p} query={query} />
                  </span>
                  {pct !== null && (
                    <>
                      <progress max={100} value={pct} aria-label={`${p} share of saved words`} />
                      <span>{pct}%</span>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {total > 0 && entry.people.some((p) => wordCounts.has(p)) && (
          <small>
            Share of the {total} words in the saved transcripts, including unattributed words.
          </small>
        )}
      </section>
    </div>
  );
}
export function WorkspaceMeeting(p: Props) {
  const phone = useWidthClass() === "bar";
  const Heading = phone ? "h1" : "h2";
  const e = p.entry;
  const [editing, setEditing] = useState(false),
    [title, setTitle] = useState(e.title),
    [error, setError] = useState(""),
    [saving, setSaving] = useState(false);
  const [originalConfirm, setOriginalConfirm] = useState(false);
  const renameRef = useRef<HTMLButtonElement>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (editing) renameInput.current?.focus();
  }, [editing]);
  const target = p.target;
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!target || p.section === "transcript") {
      setMissing(false);
      return;
    }
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(sourceElement(target.sourceId));
      const available = Boolean(el?.getClientRects().length);
      setMissing(!available);
      if (available) focusSource(target.sourceId);
    });
    return () => cancelAnimationFrame(frame);
  }, [p.section, target]);
  function sectionKey(ev: KeyboardEvent<HTMLButtonElement>, s: HistorySection) {
    const i = sections.indexOf(s);
    const dest =
      ev.key === "ArrowRight"
        ? sections[(i + 1) % sections.length]
        : ev.key === "ArrowLeft"
          ? sections[(i + sections.length - 1) % sections.length]
          : ev.key === "Home"
            ? sections[0]
            : ev.key === "End"
              ? sections.at(-1)
              : undefined;
    if (dest) {
      ev.preventDefault();
      p.choose(dest);
      document.getElementById(`hw-section-${dest}`)?.focus();
    }
  }
  async function rename() {
    setSaving(true);
    setError("");
    try {
      await p.model.rename(e.key, title.trim() || null);
      setEditing(false);
      renameRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t rename this meeting.");
    } finally {
      setSaving(false);
    }
  }
  const beginRename = () => {
    setTitle(e.title);
    setError("");
    setEditing(true);
  };
  const renameForm = (
    <form
      className="hw-rename"
      onSubmit={(ev) => {
        ev.preventDefault();
        void rename();
      }}
      onKeyDown={(ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          setEditing(false);
          renameRef.current?.focus();
        }
      }}
    >
      <label>
        Local meeting title
        <input
          ref={renameInput}
          value={title}
          onChange={(ev) => setTitle(ev.target.value)}
          placeholder="Use original meeting title"
        />
      </label>
      <div className="hw-actions">
        <Action disabled={saving} type="submit">
          Save
        </Action>
        <Action
          disabled={saving}
          onClick={() => {
            setEditing(false);
            renameRef.current?.focus();
          }}
        >
          Cancel
        </Action>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
  const header = (
    <>
      <span id={sourceElement("title")} tabIndex={-1}>
        <Highlight text={e.title} query={target?.sourceId === "title" ? target.query : ""} />
      </span>
    </>
  );
  const renameAction = !e.key.startsWith("transcript:") && (
    <Action icon="edit" ref={renameRef} onClick={beginRename} disabled={p.model.status !== "ready"}>
      Rename
    </Action>
  );
  return (
    <article className="hw-meeting">
      {missing && (
        <p role="status" className="hw-warning">
          This result is no longer available.
        </p>
      )}
      <div className="hw-mobile-nav">
        <Action
          icon="chevron-right"
          className="hw-phone-back"
          aria-label="Back to History"
          onClick={p.back}
        >
          History
        </Action>
        {phone && renameAction}
        <Action icon="menu" className="hw-medium-menu" onClick={p.sidebar}>
          Meetings
        </Action>
      </div>
      <header className="hw-meeting-head">
        <div className="hw-title-line">
          <Heading className="hw-entry-heading" tabIndex={-1}>
            {header}
          </Heading>
          {!phone && renameAction}
        </div>
        {editing &&
          (phone ? (
            <WorkspaceSheet title="Rename meeting" onClose={() => setEditing(false)}>
              {renameForm}
            </WorkspaceSheet>
          ) : (
            <div className="hw-inline-rename">{renameForm}</div>
          ))}
        <div className="hw-metadata">
          <span>
            <Icon name="calendar" />
            {new Date(e.at).toLocaleDateString(undefined, {
              weekday: "short",
              month: "short",
              day: "numeric",
            })}
          </span>
          <span>
            <Icon name="clock" />
            {new Date(e.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
            {e.durationMs !== null && ` · ${duration(e.durationMs)}`}
          </span>
          {e.people.length > 0 && (
            <span title={e.people.join(", ")}>
              <Icon name="users" />
              {e.people.map((name) => name.split(/\s+/u)[0]).join(", ")}
            </span>
          )}
          {e.guest === true && <small>Guest meeting</small>}
          {e.key.startsWith("transcript:") && <small>Standalone transcript</small>}
        </div>
      </header>
      <div className="hw-sections" role="tablist" aria-label="Meeting sections">
        {sections.map((s) => (
          <button
            key={s}
            id={`hw-section-${s}`}
            role="tab"
            type="button"
            aria-selected={s === p.section}
            tabIndex={s === p.section ? 0 : -1}
            aria-controls={`hw-panel-${s}`}
            onClick={() => p.choose(s)}
            onKeyDown={(ev) => sectionKey(ev, s)}
          >
            <Icon name={icons[s]} />
            {sectionNames[s]}
            {s === "chat" && e.chat.length > 0 && <small>{e.chat.length}</small>}
          </button>
        ))}
      </div>
      {sections.map((s) => (
        <div
          key={s}
          role="tabpanel"
          hidden={p.section !== s}
          id={`hw-panel-${s}`}
          aria-labelledby={`hw-section-${s}`}
        >
          {s === "overview" && (
            <Overview
              entry={e}
              choose={p.choose}
              query={p.section === s ? (target?.query ?? "") : ""}
            />
          )}
          {s === "transcript" && (
            <TranscriptReader entry={e} target={p.section === s ? target : null} />
          )}
          {s === "chat" && (
            <div className="hw-page">
              {!e.chat.length ? (
                <p>No chat messages were saved in this browser for this entry.</p>
              ) : (
                <ol className="hw-chats">
                  {e.chat.map((msg) => (
                    <li
                      key={msg.id}
                      data-testid="km-history-message"
                      data-audience={msg.audience === "Everyone" ? "everyone" : "private"}
                      data-sent={msg.sent}
                      id={sourceElement(msg.id)}
                      tabIndex={-1}
                    >
                      <small>
                        {msg.sender} · {msg.audience} · {new Date(msg.at).toLocaleTimeString()}
                      </small>
                      <p>
                        <Highlight
                          text={msg.text}
                          query={p.section === s && target?.sourceId === msg.id ? target.query : ""}
                          {...(target?.sourceId === msg.id ? { current: target.offset } : {})}
                        />
                      </p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
          {s === "recording" && <Recordings entry={e} />}
          {s === "details" && (
            <div className="hw-page">
              <h3>Details</h3>
              <dl className="hw-details">
                {Object.entries({
                  "Meeting code": e.code ?? "Unknown",
                  Date: new Date(e.at).toLocaleString(),
                  Duration: e.durationMs === null ? "Unknown" : duration(e.durationMs),
                  Transcript: speechLabel(e),
                  "Saved data size": bytes(e.bytes),
                  Storage: "This browser",
                }).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <DeviceOnlyNotice
                nonPersistent={
                  p.model.storage.protection === "off" || p.model.storage.protection === "refused"
                }
              />
              <Action
                variant="destructive"
                icon="trash"
                data-testid="km-history-delete"
                disabled={p.model.status !== "ready" || p.model.migrationPending}
                onClick={p.remove}
              >
                {e.key.startsWith("transcript:") ? "Delete transcript" : "Delete meeting"}
              </Action>
              {p.model.migrationPending && e.key.startsWith("transcript:") && (
                <Action icon="trash" variant="destructive" onClick={() => setOriginalConfirm(true)}>
                  Delete original transcript
                </Action>
              )}
            </div>
          )}
        </div>
      ))}
      {originalConfirm && (
        <OriginalTranscriptConfirmation
          entryKey={e.key}
          title={e.title}
          model={p.model}
          onCancel={() => setOriginalConfirm(false)}
          onDone={p.originalRemoved}
        />
      )}
    </article>
  );
}
