// TJ-ARCH-MOB-001 compliant
import { Button } from "@know-meet/ui/components/button";
import { useRef } from "react";

const DRAG_THRESHOLD = 28;

export function PhoneSheetHandle({
  expanded,
  onExpand,
}: {
  readonly expanded: boolean;
  readonly onExpand: (expanded: boolean) => void;
}) {
  const start = useRef<number | null>(null);
  const moved = useRef(false);

  return (
    <Button
      type="button"
      aria-expanded={expanded}
      aria-label={expanded ? "Collapse meeting panel" : "Expand meeting panel"}
      variant="ghost"
      className="meeting-phone-handle"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        start.current = event.clientY;
        moved.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={(event) => {
        if (start.current === null) return;
        const distance = event.clientY - start.current;
        start.current = null;
        if (Math.abs(distance) < DRAG_THRESHOLD) return;
        moved.current = true;
        onExpand(distance < 0);
      }}
      onPointerCancel={() => {
        start.current = null;
      }}
      onClick={(event) => {
        if (!moved.current || event.detail === 0) onExpand(!expanded);
        moved.current = false;
      }}
    >
      <span aria-hidden="true" />
    </Button>
  );
}
