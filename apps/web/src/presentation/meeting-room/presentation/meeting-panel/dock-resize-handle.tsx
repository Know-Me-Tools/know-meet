// TJ-ARCH-MOB-001 compliant
import { focusFillClass } from "@know-meet/ui/lib/focus";
import { cn } from "@know-meet/ui/lib/utils";
import { useRef } from "react";
import { MAX_DOCK_WIDTH, MEETING_PANEL_ID, MIN_DOCK_WIDTH } from "./meeting-panel-state";

const RESIZE_STEP = 16;

export function DockResizeHandle({
  width,
  onResize,
}: {
  readonly width: number;
  readonly onResize: (width: number) => void;
}) {
  const drag = useRef<{
    readonly pointer: number;
    readonly x: number;
    readonly width: number;
  } | null>(null);

  return (
    // biome-ignore lint/a11y/useSemanticElements: The focusable window splitter implements range controls and contains its visual drag handle.
    <div
      role="separator"
      aria-label="Resize meeting panel"
      aria-orientation="vertical"
      aria-controls={MEETING_PANEL_ID}
      aria-valuemin={MIN_DOCK_WIDTH}
      aria-valuemax={MAX_DOCK_WIDTH}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      tabIndex={0}
      className={cn("meeting-dock-resizer", focusFillClass)}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointer === event.pointerId) onResize(start.width + start.x - event.clientX);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        let next: number;
        switch (event.key) {
          case "ArrowLeft":
            next = width + RESIZE_STEP;
            break;
          case "ArrowRight":
            next = width - RESIZE_STEP;
            break;
          case "Home":
            next = MIN_DOCK_WIDTH;
            break;
          case "End":
            next = MAX_DOCK_WIDTH;
            break;
          default:
            return;
        }
        event.preventDefault();
        onResize(next);
      }}
    >
      <span aria-hidden="true" />
    </div>
  );
}
