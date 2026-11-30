// TJ-ARCH-MOB-001 compliant
import type { GroupKey, HistorySection, WorkspaceEntry } from "../application/workspace-model";
import type { Tab } from "../application/workspace-navigation";
import { Action, Icon } from "./workspace-controls";
export function WorkspaceTabs({
  medium,
  showList,
  search,
  results,
  openResults,
  tabs,
  entries,
  active,
  open,
  closeTab,
}: {
  medium: boolean;
  showList(): void;
  search: string;
  results: boolean;
  openResults(): void;
  tabs: readonly Tab[];
  entries: readonly WorkspaceEntry[];
  active: GroupKey | null;
  open(key: GroupKey, section: HistorySection): void;
  closeTab(key: GroupKey): void;
}) {
  return (
    <div className="hw-tabs">
      {medium && (
        <Action icon="menu" onClick={showList}>
          Meetings
        </Action>
      )}
      <div
        className="hw-tab-strip"
        role="tablist"
        aria-label="Open views"
        onKeyDown={(ev) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
          const buttons = Array.from(
            ev.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
          );
          if (!(ev.target instanceof HTMLButtonElement)) return;
          const i = buttons.indexOf(ev.target);
          if (i < 0) return;
          ev.preventDefault();
          const next =
            ev.key === "Home"
              ? buttons[0]
              : ev.key === "End"
                ? buttons.at(-1)
                : buttons[
                    (i + buttons.length + (ev.key === "ArrowRight" ? 1 : -1)) % buttons.length
                  ];
          next?.focus();
          next?.click();
        }}
      >
        {search && (
          <button
            type="button"
            className="hw-tab"
            role="tab"
            id="hw-tab-results"
            aria-controls="hw-open-view"
            aria-selected={results}
            tabIndex={results || !active ? 0 : -1}
            aria-current={results ? "page" : undefined}
            onClick={openResults}
          >
            <Icon name="search" />
            Results · {search}
          </button>
        )}
        {tabs.map((t) => {
          const e = entries.find((e) => e.key === t.key);
          return (
            e && (
              <div key={t.key} className="hw-tab-pair" data-active={active === t.key}>
                <button
                  type="button"
                  role="tab"
                  id={`hw-tab-${t.key}`}
                  aria-controls="hw-open-view"
                  aria-selected={active === t.key}
                  tabIndex={
                    active === t.key || (!active && !search && tabs[0]?.key === t.key) ? 0 : -1
                  }
                  aria-current={active === t.key ? "page" : undefined}
                  onClick={() => open(t.key, t.section)}
                >
                  {e.title}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${e.title}`}
                  onClick={() => closeTab(t.key)}
                >
                  <Icon name="x" />
                </button>
              </div>
            )
          );
        })}
      </div>
    </div>
  );
}
