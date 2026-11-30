// TJ-ARCH-MOB-001 compliant
import type { FormEvent, ReactNode, RefObject } from "react";
import type {
  GroupKey,
  HistorySection,
  HistoryWorkspaceModel,
  WorkspaceEntry,
} from "../application/workspace-model";
import { bytes } from "../application/workspace-reading";
import { useDelayedFlag } from "./use-delayed-flag";
import { Action, Icon } from "./workspace-controls";
import { WorkspaceEntryList } from "./workspace-entry-list";

export const filterNames = ["Transcript", "Chat", "Recording"] as const;
export type Filter = (typeof filterNames)[number];
type SidebarProps = {
  model: HistoryWorkspaceModel;
  rows: readonly WorkspaceEntry[];
  active: GroupKey | null;
  query: string;
  input: RefObject<HTMLInputElement | null>;
  filters: readonly Filter[];
  page: number;
  collapsed: boolean;
  visibleHeading: boolean;
  showToggle: boolean;
  results?: ReactNode;
  setQuery(value: string): void;
  submit(): void;
  toggleFilter(f: Filter): void;
  clearFilters(): void;
  more(): void;
  toggle(): void;
  open(key: GroupKey, section?: HistorySection): void;
  openRecording(id: string): void;
  remove(key: GroupKey): void;
  storage(): void;
};
export function WorkspaceSidebar(p: SidebarProps) {
  const visible = p.rows.slice(0, p.page);
  const slow = useDelayedFlag(p.model.status === "loading");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    p.submit();
  };
  return (
    <aside className="hw-sidebar" aria-label="Meeting history">
      <div className="hw-side-head">
        {p.visibleHeading ? (
          <h1 id="hw-page-title" tabIndex={-1}>
            History
          </h1>
        ) : (
          <span className="hw-history-label" aria-hidden="true">
            History
          </span>
        )}
        {p.showToggle && (
          <Action
            className="hw-toggle"
            icon="menu"
            aria-label={p.collapsed ? "Expand meeting list" : "Close meeting list"}
            onClick={p.toggle}
          />
        )}
      </div>
      <div className="hw-side-full">
        <form className="hw-searchbox" onSubmit={submit}>
          <label htmlFor="history-search">Search History</label>
          <div className="hw-search-input">
            <Icon name="search" />
            <input
              id="history-search"
              ref={p.input}
              value={p.query}
              placeholder="Words, people, titles"
              autoComplete="off"
              maxLength={200}
              onChange={(e) => p.setQuery(e.target.value)}
            />
            {p.query ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  p.setQuery("");
                  p.input.current?.focus();
                }}
              >
                <Icon name="x" />
              </button>
            ) : (
              <kbd>⌘K</kbd>
            )}
          </div>
          <button type="submit" className="hw-phone-submit">
            Search
          </button>
        </form>
        <section className="hw-chips" aria-label="Saved content filters">
          {filterNames.map((name, i) => (
            <button
              type="button"
              key={name}
              aria-pressed={p.filters.includes(name)}
              onClick={() => p.toggleFilter(name)}
            >
              <Icon name={i === 0 ? "cc" : i === 1 ? "chat" : "film"} />
              {name}
            </button>
          ))}
        </section>
        {p.model.migrationPending && (
          <p className="hw-list-status" role="status">
            {p.model.legacyOnly
              ? "Migration paused. You can browse and search your original saved transcripts."
              : "Migration paused. Older transcripts are still available from their original store."}
          </p>
        )}
        <div
          id="hw-browse-scroll"
          className="hw-list-scroll"
          aria-busy={p.model.status === "loading"}
        >
          {slow && (
            <p className="hw-skeleton" role="status">
              Loading history…
            </p>
          )}
          {p.results ? (
            p.results
          ) : (
            <>
              {p.model.status === "ready" && !p.rows.length && (
                <div className="hw-empty">
                  <h2>
                    {p.model.legacyOnly
                      ? "No original transcripts to show"
                      : p.filters.length
                        ? "No meetings match these filters"
                        : "No history on this device"}
                  </h2>
                  {p.filters.length > 0 && <Action onClick={p.clearFilters}>Clear filters</Action>}
                  {!p.filters.length && !p.model.legacyOnly && (
                    <p>Meetings you join in this browser will appear here.</p>
                  )}
                </div>
              )}
              <WorkspaceEntryList
                entries={visible}
                active={p.active}
                allowDelete={!p.model.migrationPending}
                open={p.open}
                openRecording={p.openRecording}
                remove={p.remove}
              />
              {p.rows.length > p.page && <Action onClick={p.more}>Show 50 more</Action>}
            </>
          )}
        </div>
        <button className="hw-storage-card" type="button" onClick={p.storage}>
          <Icon name="database" />
          <span>
            <strong>Saved on this device</strong>
            {p.model.status === "blocked" ? (
              <small>Local storage is unavailable.</small>
            ) : p.model.legacyOnly ? (
              <small>Original transcripts available · History size unavailable</small>
            ) : (
              <small>
                {p.model.entries.length} entries · {bytes(p.model.storage.historyBytes)}
              </small>
            )}
            <small>
              {p.model.storage.protection === "granted"
                ? "Protected from automatic clearing"
                : "Only here. Manage browser storage."}
            </small>
          </span>
          <Icon name="chevron-right" />
        </button>
      </div>
      <section className="hw-side-rail" aria-label="Meeting shortcuts">
        <Action
          icon="search"
          aria-label="Search History"
          title="Search History"
          onClick={() => {
            p.toggle();
            requestAnimationFrame(() => p.input.current?.focus());
          }}
        />
        {visible.map((e) => (
          <button
            type="button"
            className="hw-rail-entry"
            aria-label={e.title}
            aria-current={p.active === e.key ? "page" : undefined}
            title={e.title}
            data-label={e.title}
            key={e.key}
            onClick={() => p.open(e.key)}
          >
            <Icon name={e.transcripts.length ? "cc" : e.chat.length ? "chat" : "book"} />
          </button>
        ))}
        <Action
          icon="database"
          title="Saved on this device"
          aria-label="Saved on this device"
          onClick={p.storage}
        />
      </section>
    </aside>
  );
}
