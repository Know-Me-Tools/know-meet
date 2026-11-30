// TJ-ARCH-MOB-001 compliant
import {
  Sheet,
  SheetOverlay,
  SheetPopup,
  SheetPortal,
  SheetTitle,
} from "@know-meet/ui/components/sheet";
import type { ReactNode, RefObject } from "react";

type Props = {
  readonly open: boolean;
  readonly input: RefObject<HTMLInputElement | null>;
  readonly opener: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
  onOpenChange(open: boolean): void;
};

export function WorkspaceListDrawer({ open, onOpenChange, input, opener, children }: Props) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPortal>
        <SheetOverlay data-testid="km-history-meetings-scrim" />
        <SheetPopup
          className="hw-side-dialog"
          data-testid="km-history-meetings-drawer"
          initialFocus={input}
          finalFocus={() => opener.current ?? false}
        >
          <SheetTitle className="sr-only">Meetings</SheetTitle>
          {children}
        </SheetPopup>
      </SheetPortal>
    </Sheet>
  );
}
