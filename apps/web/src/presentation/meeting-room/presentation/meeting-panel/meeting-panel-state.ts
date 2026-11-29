// TJ-ARCH-MOB-001 compliant
import { useState, useSyncExternalStore } from "react";

export type MeetingTab = "transcript" | "chat";
export type MeetingPanelLayout = "dock" | "tablet" | "phone";

interface PanelSelection {
  readonly open: boolean;
  readonly tab: MeetingTab;
  readonly opener: MeetingTab;
}

export const MEETING_PANEL_ID = "km-room-sheet";
export const MIN_DOCK_WIDTH = 320;
export const MAX_DOCK_WIDTH = 560;
const DEFAULT_DOCK_WIDTH = 400;

const DOCK_QUERY = "(min-width: 1024px)";
const TABLET_QUERY = "(min-width: 600px)";

export function panelControlId(tab: MeetingTab): string {
  return `km-room-open-${tab}`;
}

function roomPanelLayout(): MeetingPanelLayout {
  if (window.matchMedia(DOCK_QUERY).matches) return "dock";
  return window.matchMedia(TABLET_QUERY).matches ? "tablet" : "phone";
}

function subscribeToLayout(onChange: () => void) {
  const dock = window.matchMedia(DOCK_QUERY);
  const tablet = window.matchMedia(TABLET_QUERY);
  dock.addEventListener("change", onChange);
  tablet.addEventListener("change", onChange);
  return () => {
    dock.removeEventListener("change", onChange);
    tablet.removeEventListener("change", onChange);
  };
}

export function useMeetingPanel() {
  const layout = useSyncExternalStore(subscribeToLayout, roomPanelLayout);
  const [panel, setPanel] = useState<PanelSelection>({
    open: false,
    tab: "transcript",
    opener: "transcript",
  });
  const [width, setWidth] = useState(DEFAULT_DOCK_WIDTH);

  function toggle(tab: MeetingTab): void {
    setPanel((previous) =>
      previous.open && previous.tab === tab
        ? { ...previous, open: false }
        : { open: true, tab, opener: tab },
    );
  }

  function select(tab: MeetingTab): void {
    setPanel((previous) => ({ ...previous, tab }));
  }

  function close(): void {
    setPanel((previous) => (previous.open ? { ...previous, open: false } : previous));
  }

  function resize(value: number): void {
    setWidth(Math.max(MIN_DOCK_WIDTH, Math.min(MAX_DOCK_WIDTH, value)));
  }

  return { ...panel, layout, width, toggle, select, close, resize };
}
