// TJ-ARCH-MOB-001 compliant
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useWidthClass } from "../../../app/frame/use-width-class";
import type {
  GroupKey,
  HistorySection,
  HistoryWorkspaceModel,
} from "../application/workspace-model";
import { parseFragment, readTabs, type Tab } from "../application/workspace-navigation";
import type { Hit } from "../application/workspace-reading";
import { compareKeys, initialSection, searchEntries } from "../application/workspace-reading";
import {
  restoreBookmark,
  saveRecordingReturn,
  takeRecordingReturn,
  useWorkspaceBookmarks,
} from "./use-workspace-bookmarks";
import { useWorkspaceUndo } from "./use-workspace-undo";
import { Action, Icon } from "./workspace-controls";
import { DeleteConfirmation, StorageDrawer } from "./workspace-dialogs";
import { WorkspaceListDrawer } from "./workspace-list-drawer";
import { WorkspaceMeeting } from "./workspace-meeting";
import { resultControlId, WorkspaceResults } from "./workspace-results";
import type { Filter } from "./workspace-sidebar";
import { WorkspaceSidebar } from "./workspace-sidebar";
import { WorkspaceTabs } from "./workspace-tabs";
import type { ReaderTarget } from "./workspace-transcript";
import "./workspace.css";

function deletionNotice(key: GroupKey | null, all: boolean) {
  if (all) return "History deleted from this browser.";
  return key?.startsWith("transcript:")
    ? "Transcript deleted from this browser."
    : "Meeting deleted from this browser.";
}

export function HistoryWorkspace({ model }: { model: HistoryWorkspaceModel }) {
  const width = useWidthClass(),
    phone = width === "bar";
  const nav = useNavigate(),
    hash = useLocation({ select: (l) => l.hash });
  const route = useMemo(() => parseFragment(hash), [hash]);
  const inline = width === "inline";
  const inDetail = Boolean(route.key || route.invalid);
  const results = hash.replace(/^#/, "") === "results";
  const active = model.entries.find((e) => e.key === route.key);
  const section = route.section ?? (active ? initialSection(active) : "overview");
  const storageKey = `km-history-tabs-v2:${model.ownerKey}`;
  const [tabs, setTabs] = useState<Tab[]>(() =>
    model.status === "ready" ? readTabs(storageKey) : [],
  );
  const hydrated = useRef(model.status === "ready");
  const [query, setQuery] = useState(""),
    [search, setSearch] = useState(""),
    [sort, setSort] = useState(false);
  const [expanded, setExpanded] = useState<readonly GroupKey[]>([]);
  const [filters, setFilters] = useState<Filter[]>([]),
    [page, setPage] = useState(50);
  const [collapsed, setCollapsed] = useState(false),
    [side, setSide] = useState(false),
    [storage, setStorage] = useState(false);
  const [deletion, setDeletion] = useState<GroupKey | "all" | null>(null),
    [notice, setNotice] = useState("");
  const [target, setTarget] = useState<(ReaderTarget & { key: GroupKey }) | null>(null);
  const serial = useRef(0),
    priorSearch = useRef(""),
    returnHash = useRef("");
  const rows = useMemo(
    () =>
      model.entries
        .filter((e) =>
          filters.every((f) =>
            f === "Chat"
              ? e.chat.length
              : f === "Recording"
                ? e.clips.length
                : e.transcripts.length,
          ),
        )
        .sort((a, b) => b.at - a.at || compareKeys(a.key, b.key)),
    [model.entries, filters],
  );
  const groups = useMemo(
    () => (search.trim() ? searchEntries(rows, search.trim(), sort) : []),
    [rows, search, sort],
  );
  const input = useRef<HTMLInputElement>(null);
  const drawerOpener = useRef<HTMLElement | null>(null);
  const { focusReader, browsing, beforeSearch, restore, remember } = useWorkspaceBookmarks(
    hash,
    inline,
    inDetail,
    input,
  );
  const go = (next: string, replace = false) =>
    void nav({ to: "/history", hash: next, replace, resetScroll: false });
  const recordingRestoreReady = useRef(true);
  useEffect(() => {
    if (model.status !== "ready" || !recordingRestoreReady.current) return;
    recordingRestoreReady.current = false;
    const saved = takeRecordingReturn(model.ownerKey, hash);
    if (!saved) return;
    setQuery(saved.query);
    setSearch(saved.search);
    setSort(saved.sort);
    setFilters([...saved.filters]);
    setPage(saved.page);
    priorSearch.current = saved.query;
    requestAnimationFrame(() => restoreBookmark(saved.bookmark, inline, input.current));
  }, [model.status, model.ownerKey, hash, inline]);
  function focusRow(key: GroupKey | null) {
    requestAnimationFrame(() => {
      const row = key && document.getElementById(`hw-row-${key}`);
      if (row?.getClientRects().length) row.focus();
      else document.getElementById("hw-page-title")?.focus();
    });
  }
  function back() {
    const saved = browsing.current;
    if (saved) restore.current = saved;
    go(saved?.fragment ?? "");
    if (!saved) focusRow(route.key);
  }
  function editSearch(value: string) {
    setQuery(value);
    if (!value.trim()) {
      setSearch("");
      setExpanded([]);
      priorSearch.current = "";
      if (results) {
        restore.current = beforeSearch.current;
        go(returnHash.current, true);
      }
    }
  }
  function runSearch(from = hash) {
    if (!query.trim()) return;
    if (!results) {
      returnHash.current = from;
      beforeSearch.current = inDetail
        ? null
        : remember(from, false, input.current?.id ?? "hw-page-title");
    }
    if (search !== query.trim()) setExpanded([]);
    setSearch(query.trim());
    priorSearch.current = query;
    setSide(false);
    if (!results) go("results");
  }
  const runDeferredSearch = useEffectEvent(runSearch);
  useEffect(() => {
    if (phone || !query.trim() || priorSearch.current === query) return;
    const id = setTimeout(() => runDeferredSearch(hash), 200);
    return () => clearTimeout(id);
  }, [query, phone, hash]);
  useEffect(() => {
    if (model.status !== "ready") return;
    const previous = hydrated.current ? tabs : readTabs(storageKey);
    hydrated.current = true;
    const next = previous.filter((t) => model.entries.some((e) => e.key === t.key));
    if (active) {
      const tab = next.find((t) => t.key === active.key);
      if (!tab) next.push({ key: active.key, section });
      else next[next.indexOf(tab)] = { key: tab.key, section };
    }
    if (JSON.stringify(next) !== JSON.stringify(tabs)) setTabs(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Storage may be blocked while an already-open reader remains usable. */
    }
  }, [active, section, model.status, model.entries, tabs, storageKey]);
  const open = (key: GroupKey, s?: HistorySection, hit?: Hit) => {
    setSide(false);
    const clickedId = document.activeElement?.id || `hw-row-${key}`;
    if (hit) {
      browsing.current = remember("results", true, resultControlId(key, hit));
      restore.current = browsing.current;
      drawerOpener.current = null;
      setTarget({
        key,
        sourceId: hit.sourceId,
        ...(hit.transcriptId ? { transcriptId: hit.transcriptId } : {}),
        offset: hit.offset,
        query: search.trim(),
        serial: ++serial.current,
      });
      const a = encodeURIComponent(
        JSON.stringify({
          sourceId: hit.sourceId,
          transcriptId: hit.transcriptId,
          offset: hit.offset,
        }),
      );
      go(`${key}/${hit.section}/${a}`);
    } else {
      if (!inDetail || clickedId.startsWith("hw-row-")) {
        browsing.current = remember("", false, clickedId);
        restore.current = browsing.current;
      }
      drawerOpener.current = null;
      setTarget(null);
      focusReader.current = true;
      go(key + (s ? `/${s}` : ""));
    }
  };
  function closeTab(key: GroupKey) {
    const next = tabs.filter((t) => t.key !== key);
    setTabs(next);
    if (route.key === key) {
      const tab = next.at(-1);
      if (tab) open(tab.key, tab.section);
      else back();
    }
  }
  useEffect(() => {
    if (width !== "rail") setSide(false);
  }, [width]);
  function showDrawer() {
    const opener = document.activeElement;
    drawerOpener.current = opener instanceof HTMLElement ? opener : null;
    setSide(true);
  }
  function showSearch() {
    if (phone && inDetail) go(search ? "results" : "");
    if (width === "rail" && inDetail && !side) showDrawer();
    setCollapsed(false);
    requestAnimationFrame(() => input.current?.focus());
  }
  useEffect(() => {
    function onKey(ev: globalThis.KeyboardEvent) {
      const mod = ev.metaKey || ev.ctrlKey;
      if (
        ev.defaultPrevented ||
        storage ||
        deletion ||
        document.querySelector('[role="dialog"]:not(.hw-side-dialog),[role="alertdialog"]')
      )
        return;
      if (mod && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        showSearch();
      } else if (mod && ev.key === "\\" && width === "inline") {
        ev.preventDefault();
        setCollapsed((v) => !v);
      } else if (ev.altKey && ev.key.toLowerCase() === "w" && route.key) {
        ev.preventDefault();
        closeTab(route.key);
      } else if (ev.key === "Escape" && query && !side) {
        editSearch("");
        input.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const sidebarHeading = inline ? !collapsed : !inDetail;
  const searchResults = (
    <WorkspaceResults
      groups={groups}
      query={search}
      newest={sort}
      limited={model.migrationPending}
      expanded={expanded}
      expand={(key) => setExpanded((keys) => [...keys, key])}
      sort={setSort}
      clear={() => {
        editSearch("");
        input.current?.focus();
      }}
      open={(key, hit) => open(key, hit.section, hit)}
    />
  );
  const sidebar = (
    <WorkspaceSidebar
      model={model}
      rows={rows}
      active={route.key}
      query={query}
      input={input}
      filters={filters}
      page={page}
      collapsed={inline && collapsed}
      visibleHeading={sidebarHeading}
      showToggle={inline || inDetail}
      results={!inline && results && model.status === "ready" ? searchResults : undefined}
      setQuery={editSearch}
      submit={runSearch}
      toggleFilter={(f) => {
        setPage(50);
        setFilters((prev) => (prev.includes(f) ? prev.filter((v) => v !== f) : [...prev, f]));
      }}
      clearFilters={() => {
        setFilters([]);
        setPage(50);
      }}
      more={() => setPage((p) => p + 50)}
      toggle={() => (width === "rail" ? setSide(false) : setCollapsed((v) => !v))}
      open={(key, nextSection) => open(key, nextSection)}
      openRecording={(id) => {
        const control = document.activeElement?.id ?? "";
        saveRecordingReturn({
          ownerKey: model.ownerKey,
          bookmark: remember(hash, false, control),
          query,
          search,
          sort,
          filters,
          page,
        });
        void nav({ to: "/recordings", hash: `recording:${id}` });
      }}
      remove={setDeletion}
      storage={() => {
        setSide(false);
        setStorage(true);
      }}
    />
  );
  const { pending, rememberDeletion, undo } = useWorkspaceUndo({
    model,
    storageKey,
    setNotice,
    go,
    open,
  });
  const deepTarget = useMemo(
    () =>
      route.key && route.anchor
        ? {
            key: route.key,
            ...route.anchor,
            query: "",
            offset: route.anchor.offset ?? 0,
            serial: hash,
          }
        : null,
    [route, hash],
  );
  const currentTarget =
    target &&
    target.key === route.key &&
    route.anchor?.sourceId === target.sourceId &&
    route.anchor?.transcriptId === target.transcriptId &&
    route.anchor?.offset === target.offset
      ? target
      : deepTarget;
  const unavailable = route.invalid || Boolean(route.key && !active && model.status === "ready");
  const viewLabel =
    inline && results ? "hw-tab-results" : !phone && active ? `hw-tab-${active.key}` : null;
  const viewPanel = viewLabel ? { role: "tabpanel", "aria-labelledby": viewLabel } : {};
  return (
    <div
      className="hw-root"
      data-testid="km-screen-history"
      data-width={width}
      data-collapsed={collapsed}
      data-view={results ? "results" : inDetail ? "meeting" : "list"}
    >
      {!sidebarHeading && !(phone && active) && (
        <h1 id="hw-page-title" tabIndex={-1} className="sr-only">
          History
        </h1>
      )}
      {(inline || !inDetail) && sidebar}
      {width === "rail" && inDetail && (
        <WorkspaceListDrawer open={side} onOpenChange={setSide} input={input} opener={drawerOpener}>
          {sidebar}
        </WorkspaceListDrawer>
      )}
      <div id="hw-reader-scroll" className="hw-main">
        <WorkspaceTabs
          medium={width === "rail" && inDetail}
          showList={showDrawer}
          search={search}
          results={results}
          openResults={() => go("results")}
          tabs={tabs}
          entries={model.entries}
          active={route.key}
          open={(key, s) => {
            setTarget(null);
            go(`${key}/${s}`);
          }}
          closeTab={closeTab}
        />

        <div id="hw-open-view" {...viewPanel}>
          {model.migrationPending && inDetail && (
            <p role="status" className="hw-warning">
              Older transcripts are still managed by their original store. Finish active meetings
              and close other meeting tabs, then reopen History. If old writers or storage limits
              prevent a safe transfer, migration stays paused.
            </p>
          )}
          {model.status === "blocked" || model.status === "error" ? (
            <div className="hw-empty" role="alert">
              <h2>
                {model.status === "blocked"
                  ? "Local storage is unavailable"
                  : "History couldn’t be read"}
              </h2>
              <p>{model.error}</p>
              <Action onClick={model.reload}>Try again</Action>
            </div>
          ) : results ? (
            inline ? (
              searchResults
            ) : null
          ) : unavailable ? (
            <div className="hw-empty">
              <h2>Entry unavailable</h2>
              <p>
                {model.legacyOnly
                  ? "This entry isn’t in the original transcripts available during migration."
                  : "This entry could not be found in this browser."}
              </p>
              <Action onClick={back}>Back to History</Action>
            </div>
          ) : active ? (
            <WorkspaceMeeting
              key={active.key}
              entry={active}
              section={section}
              target={currentTarget}
              choose={(s) => {
                setTarget(null);
                go(`${active.key}/${s}`);
              }}
              model={model}
              remove={() => setDeletion(active.key)}
              originalRemoved={() => {
                setNotice("Original transcript deleted from this browser.");
                go("", true);
                focusRow(null);
              }}
              back={back}
              sidebar={showDrawer}
            />
          ) : (
            model.status === "ready" && (
              <div className="hw-welcome">
                <Icon name="book" />
                <h2>{model.entries.length ? "Open a meeting" : "History"}</h2>
                <p>
                  {model.entries.length
                    ? "Choose a meeting from the list or search your saved words."
                    : "Meetings and explicitly saved transcripts appear here."}
                </p>
              </div>
            )
          )}
        </div>
      </div>
      {storage && (
        <StorageDrawer
          model={model}
          onClose={() => setStorage(false)}
          onDelete={() => setDeletion("all")}
        />
      )}
      {deletion && (
        <DeleteConfirmation
          target={deletion}
          title={model.entries.find((e) => e.key === deletion)?.title ?? "this entry"}
          model={model}
          onClose={() => setDeletion(null)}
          onDone={() => {
            const all = deletion === "all";
            const key = all ? null : (deletion as GroupKey);
            const i = rows.findIndex((e) => e.key === key);
            rememberDeletion(key, all || route.key === key ? hash : "");
            setDeletion(null);
            setStorage(false);
            setSide(false);
            setNotice(deletionNotice(key, all));
            go("", true);
            focusRow(all ? null : (rows[i + 1]?.key ?? null));
          }}
        />
      )}
      {(pending || notice) && (
        <div className="hw-toast">
          <span role="status">
            {notice || (pending && deletionNotice(pending.key, pending.all))}
          </span>
          {pending && <Action onClick={() => void undo()}>Undo</Action>}
          {!pending && (
            <Action aria-label="Dismiss notice" icon="x" onClick={() => setNotice("")} />
          )}
        </div>
      )}
    </div>
  );
}
