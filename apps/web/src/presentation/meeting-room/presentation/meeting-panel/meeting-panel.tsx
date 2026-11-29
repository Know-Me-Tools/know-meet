// TJ-ARCH-MOB-001 compliant
import { Button } from "@know-meet/ui/components/button";
import { KmIcon } from "@know-meet/ui/components/km-icon";
import { Tabs, TabsContent, TabsCount, TabsList, TabsTrigger } from "@know-meet/ui/components/tabs";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import { chatControlName } from "../chat/chat-copy";
import { badgeText } from "../room-control";
import { DockResizeHandle } from "./dock-resize-handle";
import { keepTabWithinPanel } from "./meeting-panel-focus";
import { MEETING_PANEL_ID, panelControlId, type useMeetingPanel } from "./meeting-panel-state";
import { PhoneSheetHandle } from "./phone-sheet-handle";

interface MeetingPanelProps {
  readonly panel: ReturnType<typeof useMeetingPanel>;
  readonly interruptedByConsent: boolean;
  readonly expanded: boolean;
  readonly onExpand: ((expanded: boolean) => void) | undefined;
  readonly unread: number;
  readonly transcript: ReactNode;
  readonly chat: ReactNode;
  readonly liveStatus: ReactNode;
}

export function MeetingPanel({
  panel,
  interruptedByConsent,
  expanded,
  onExpand,
  unread,
  transcript,
  chat,
  liveStatus,
}: MeetingPanelProps) {
  const dock = panel.layout === "dock";
  const popupRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const previousPanel = useRef({ open: false, layout: panel.layout, opener: panel.opener });
  const { close, open, layout, opener } = panel;

  useLayoutEffect(() => {
    const previous = previousPanel.current;
    previousPanel.current = { open, layout, opener };
    const popup = popupRef.current;
    const active = document.activeElement;
    if (!popup) return;

    if (open) {
      const opened = !previous.open || previous.opener !== opener;
      if (!opened && (previous.layout === layout || popup.contains(active))) return;
      const composer =
        opened && dock && opener === "chat"
          ? popup.querySelector<HTMLTextAreaElement>('[role="tabpanel"]:not([hidden]) textarea')
          : null;
      (composer ?? closeRef.current)?.focus({ preventScroll: true });
    } else if (
      previous.open &&
      !interruptedByConsent &&
      (previous.layout !== "dock" || active === document.body || popup.contains(active))
    ) {
      document.getElementById(panelControlId(previous.opener))?.focus({ preventScroll: true });
    }
  }, [dock, interruptedByConsent, layout, open, opener]);

  useEffect(() => {
    if (dock || !open) return;

    const dismissAfterFocusLoss = (event: KeyboardEvent) => {
      // Consent updates can remove the focused action while this sheet is open.
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        document.activeElement === document.body
      ) {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener("keydown", dismissAfterFocusLoss);
    return () => document.removeEventListener("keydown", dismissAfterFocusLoss);
  }, [close, dock, open]);

  return (
    <>
      {dock ? null : (
        <button
          type="button"
          aria-label="Dismiss meeting panel"
          tabIndex={-1}
          inert={!open}
          data-open={open}
          onMouseDown={(event) => event.preventDefault()}
          onClick={panel.close}
          className="meeting-panel-scrim"
        />
      )}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: aria-modal is set only when the sheet renders with role="dialog". */}
      <aside
        ref={popupRef}
        id={MEETING_PANEL_ID}
        role={dock ? "complementary" : "dialog"}
        aria-modal={dock ? undefined : true}
        aria-labelledby={titleId}
        inert={!open}
        data-open={open}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            !open ||
            !(event.target instanceof Node) ||
            !event.currentTarget.contains(event.target)
          ) {
            return;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            panel.close();
          } else if (!dock && event.key === "Tab") {
            keepTabWithinPanel(event);
          }
        }}
        className="meeting-panel"
      >
        <h2 id={titleId} className="sr-only">
          Meeting panel
        </h2>
        {dock ? <DockResizeHandle width={panel.width} onResize={panel.resize} /> : null}
        {panel.layout === "phone" && onExpand ? (
          <PhoneSheetHandle expanded={expanded} onExpand={onExpand} />
        ) : null}
        <Tabs
          value={panel.tab}
          onValueChange={(tab) => {
            if (tab === "transcript" || tab === "chat") panel.select(tab);
          }}
          className="min-h-0 flex-1 flex-col gap-0"
        >
          <div className="flex min-w-0 items-center justify-between gap-s1 px-s3 py-s2">
            <TabsList aria-label="Meeting panel" activateOnFocus className="min-w-0">
              <TabsTrigger value="transcript">Transcript</TabsTrigger>
              <TabsTrigger value="chat" aria-label={chatControlName(unread)}>
                Chat
                {unread === 0 ? null : (
                  <TabsCount aria-hidden="true">{badgeText(unread)}</TabsCount>
                )}
              </TabsTrigger>
            </TabsList>
            <Button
              ref={closeRef}
              type="button"
              variant="action"
              size="icon"
              className="flex-none"
              aria-label="Close meeting panel"
              onClick={panel.close}
            >
              <KmIcon name="x" />
            </Button>
          </div>
          <TabsContent value="transcript" keepMounted className="meeting-tab-panel">
            {transcript}
          </TabsContent>
          <TabsContent value="chat" keepMounted className="meeting-tab-panel">
            {chat}
          </TabsContent>
        </Tabs>
        {liveStatus}
      </aside>
    </>
  );
}
