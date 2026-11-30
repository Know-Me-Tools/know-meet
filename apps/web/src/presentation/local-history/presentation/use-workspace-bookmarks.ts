// TJ-ARCH-MOB-001 compliant

import type { RefObject } from "react";
import { useLayoutEffect, useRef } from "react";
import type { Filter } from "./workspace-sidebar";

type Bookmark = {
  readonly fragment: string;
  readonly results: boolean;
  readonly offset: number;
  readonly controlId: string;
};

type RecordingReturn = {
  readonly ownerKey: string;
  readonly bookmark: Bookmark;
  readonly query: string;
  readonly search: string;
  readonly sort: boolean;
  readonly filters: readonly Filter[];
  readonly page: number;
};

// The Recordings route unmounts History. Keep one in-memory return position
// for this tab and owner without persisting the query or putting it in the URL.
let recordingReturn: RecordingReturn | null = null;

export function saveRecordingReturn(value: RecordingReturn) {
  recordingReturn = value;
}

export function takeRecordingReturn(ownerKey: string, fragment: string) {
  const saved = recordingReturn;
  recordingReturn = null;
  return saved?.ownerKey === ownerKey && saved.bookmark.fragment === fragment ? saved : null;
}

export function restoreBookmark(saved: Bookmark, inline: boolean, input: HTMLInputElement | null) {
  const scroller = viewScroller(saved.results, inline);
  if (scroller) scroller.scrollTop = saved.offset;
  const control = document.getElementById(saved.controlId);
  if (control?.getClientRects().length) control.focus({ preventScroll: true });
  else input?.focus({ preventScroll: true });
}

function viewScroller(results: boolean, inline: boolean) {
  return document.getElementById(results && inline ? "hw-reader-scroll" : "hw-browse-scroll");
}

export function useWorkspaceBookmarks(
  hash: string,
  inline: boolean,
  inDetail: boolean,
  input: RefObject<HTMLInputElement | null>,
) {
  const focusReader = useRef(false);
  const browsing = useRef<Bookmark | null>(null);
  const beforeSearch = useRef<Bookmark | null>(null);
  const restore = useRef<Bookmark | null>(null);
  function remember(fragment: string, fromResults: boolean, controlId: string): Bookmark {
    return {
      fragment,
      results: fromResults,
      offset: viewScroller(fromResults, inline)?.scrollTop ?? 0,
      controlId,
    };
  }
  useLayoutEffect(() => {
    const saved = restore.current;
    if (saved && saved.fragment.replace(/^#/, "") === hash.replace(/^#/, "")) {
      restoreBookmark(saved, inline, input.current);
      restore.current = null;
      return;
    }
    if (focusReader.current && inDetail) {
      focusReader.current = false;
      document.getElementById("hw-reader-scroll")?.scrollTo(0, 0);
      document.querySelector<HTMLElement>(".hw-entry-heading")?.focus({ preventScroll: true });
    }
  }, [hash, inline, inDetail, input]);
  return { focusReader, browsing, beforeSearch, restore, remember };
}
