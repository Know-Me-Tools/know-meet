// TJ-ARCH-MOB-001 compliant
// The live meeting keeps the stage and call controls mounted while opening the
// Transcript and Chat panel or the separate media Settings sheet.
import type { RoomSnapshot } from "@know-meet/application";
import type { TrackKind } from "@know-meet/domain";
import { Toaster } from "@know-meet/ui/components/toast";
import type * as React from "react";
import { useId, useState, useSyncExternalStore } from "react";
import { ErrorCard } from "../../guest-meeting/error-card";
import { LiveStatus, useAnnouncer } from "../../guest-meeting/live-status";
import type { MeetingServicesView } from "../../guest-meeting/meeting-services";
import { copyJoinLink } from "../../guest-meeting/share-actions";
import { videoProcessorName } from "./background/background-options";
import { ChatControl } from "./chat/chat-control";
import { ChatPanel } from "./chat/chat-panel";
import { useChat } from "./chat/use-chat";
import { DeviceSettingsPane } from "./device-settings/device-settings-pane";
import { SettingsControl } from "./device-settings/settings-control";
import { EnableAudioPrompt } from "./enable-audio-prompt";
import { LocalTranscriptPanel } from "./local-transcript/local-transcript-panel";
import { MeetingCaptions } from "./local-transcript/meeting-captions";
import {
  PeerTranscriptChips,
  PeerTranscriptRequests,
} from "./local-transcript/peer-transcript-consent";
import { MeetingPanel } from "./meeting-panel/meeting-panel";
import {
  MEETING_PANEL_ID,
  type MeetingTab,
  panelControlId,
  useMeetingPanel,
} from "./meeting-panel/meeting-panel-state";
import { usePhoneViewport } from "./meeting-panel/use-phone-viewport";
import { ConsentPrompt } from "./recording/consent-prompt";
import { RecordControl } from "./recording/record-control";
import { RecordingIndicator } from "./recording/recording-indicator";
import { RecordingNotice } from "./recording/recording-notice";
import { type RecordingUi, useRecordingUi } from "./recording/use-recording-ui";
import { Ctl } from "./room-control";
import { RoomControls } from "./room-controls";
import { RoomHead } from "./room-head";
import { RoomSheet, RoomSheetScrim } from "./room-sheet/room-sheet";
import { useRoomSheet } from "./room-sheet/use-room-sheet";
import { RoomStage } from "./room-stage";
import { useScreenShare } from "./screen-share/use-screen-share";
import { useConferencing } from "./use-conferencing";
import { useLocalMedia } from "./use-local-media";
import { useRoomAnnouncements } from "./use-room-announcements";
import "./meeting-panel/meeting-panel.css";

/** Who the head's recording notice names: "you" here, the recorder's name elsewhere. */
function recorderName({ recording, nameOf }: RecordingUi): string {
  const { state } = recording;
  return state.status === "remote-recording" ? nameOf(state.recorder) : "you";
}

const noTranscriptSubscription = () => () => undefined;

interface RoomViewProps {
  readonly services: MeetingServicesView;
  readonly snapshot: RoomSnapshot;
  readonly code: string;
  readonly blockedAtJoin: readonly TrackKind[];
  readonly themeControl: React.ReactNode;
  /** Leaves and waits for history to be saved (useLeaveAndSave). */
  readonly onLeave: () => void;
}

export function RoomView({
  services,
  snapshot,
  code,
  blockedAtJoin,
  themeControl,
  onLeave,
}: RoomViewProps) {
  const { room, useCases, localTranscript } = services;
  const { local, remotes, connection } = snapshot;
  const conferencing = useConferencing(services);
  const { message, announce } = useAnnouncer();
  useRoomAnnouncements(snapshot, announce);
  const media = useLocalMedia(useCases, local, blockedAtJoin, announce);
  const share = useScreenShare(conferencing, snapshot.screenShares, snapshot.support, announce);
  const panelControls = useMeetingPanel();
  const settings = useRoomSheet("settings");
  const rec = useRecordingUi(snapshot, announce);
  // The separate recording consent dialog takes focus for its own explicit answer.
  const recordingConsentOpen = rec.recording.prompt?.running === false;
  const panel = { ...panelControls, open: panelControls.open && !recordingConsentOpen };
  const chatOpen = panel.open && panel.tab === "chat";
  const transcriptOpen = panel.open && panel.tab === "transcript";
  const settingsOpen = settings.state.open;
  const chat = useChat(conferencing, snapshot.chat, chatOpen, announce);
  const [startedAt] = useState(() => Date.now());
  const [expanded, setExpanded] = useState(false);
  const [captionPreference, setCaptionPreference] = useState<boolean | null>(null);
  const captionReasonId = useId();
  const modal = panel.open && panel.layout !== "dock";
  const keyboardHeight = usePhoneViewport(panel.open && panel.layout === "phone");
  const sheetExpanded = expanded || keyboardHeight !== null;
  const canShowCaptions = useSyncExternalStore(
    localTranscript?.subscribe ?? noTranscriptSubscription,
    () => {
      const transcript = localTranscript?.getSnapshot();
      return transcript?.roomReady === true && transcript.localCaptureSupported;
    },
  );
  const captionsOn = canShowCaptions && (captionPreference ?? panel.layout === "phone");

  const togglePanel = (tab: MeetingTab) => {
    if (settingsOpen) settings.close();
    if (!panel.open) setExpanded(false);
    panel.toggle(tab);
  };

  return (
    <Toaster>
      <div
        className="meeting-room grid h-[calc(100dvh-var(--km-titlebar-h,0px))] grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)_auto] overflow-clip"
        style={keyboardHeight === null ? undefined : { height: keyboardHeight }}
      >
        <RoomHead
          code={code}
          participantCount={(local === null ? 0 : 1) + remotes.length}
          connection={connection}
          themeControl={themeControl}
          inert={modal}
          recordingIndicator={
            rec.recording.indicatorOn ? <RecordingIndicator recorder={recorderName(rec)} /> : null
          }
          transcriptIndicator={
            localTranscript ? <PeerTranscriptChips services={localTranscript} /> : null
          }
        />
        {/* The notices row stays in the grid when empty (no padding, zero height). Hiding
            it would move the body into the `auto` row and the controls into the `1fr`
            row: the sheet shrinks to the tiles and the bar floats (WC-13, 2026-11-20). */}
        <div inert={modal} className="grid gap-s2 px-s5 pb-s2 empty:pb-0 max-bp768:px-s4">
          {media.problem === null ? null : (
            <ErrorCard
              copy={media.problem.copy}
              {...(media.problem.permission ? { testId: "km-state-permission-denied" } : {})}
              className="mx-auto w-[min(100%,760px)]"
            />
          )}
          {snapshot.audioPlayback === "blocked" ? (
            <EnableAudioPrompt conferencing={conferencing} announce={announce} />
          ) : null}
          <RecordingNotice recording={rec.recording} nameOf={rec.nameOf} />
          {localTranscript ? <PeerTranscriptRequests services={localTranscript} /> : null}
        </div>
        <div
          className="meeting-room-body"
          data-docked={panel.open && panel.layout === "dock"}
          data-modal={modal}
          data-expanded={sheetExpanded}
          style={{ "--meeting-dock-width": `${panel.width}px` } as React.CSSProperties}
        >
          <RoomStage
            room={room}
            code={code}
            local={local}
            localProcessor={videoProcessorName(snapshot.backgroundEffect)}
            remotes={remotes}
            shares={snapshot.screenShares}
            settingsOpen={settingsOpen}
            inert={modal}
            captions={
              captionsOn && localTranscript ? <MeetingCaptions services={localTranscript} /> : null
            }
            announce={announce}
          />
          <MeetingPanel
            panel={panel}
            interruptedByConsent={recordingConsentOpen}
            expanded={sheetExpanded}
            onExpand={keyboardHeight === null ? setExpanded : undefined}
            unread={chat.unread}
            liveStatus={modal ? <LiveStatus message={message} /> : null}
            transcript={
              localTranscript ? (
                <LocalTranscriptPanel services={localTranscript} active={transcriptOpen} />
              ) : (
                <p className="px-s4 text-sm text-muted-foreground">
                  On-device transcription is unavailable.
                </p>
              )
            }
            chat={
              <ChatPanel active={chatOpen} messages={snapshot.chat} remotes={remotes} chat={chat} />
            }
          />
          <RoomSheetScrim open={settingsOpen} onClose={settings.close} />
          <RoomSheet state={settings.state} onClose={settings.close}>
            <DeviceSettingsPane
              room={room}
              snapshot={snapshot}
              conferencing={conferencing}
              announce={announce}
              blockedAtJoin={blockedAtJoin}
              shown
              active={settingsOpen}
              onClose={settings.close}
            />
          </RoomSheet>
        </div>
        <RoomControls
          inert={modal}
          startedAt={startedAt}
          micOn={local !== null && !local.microphone.muted}
          cameraOn={local !== null && !local.camera.muted}
          onToggleMic={() => media.toggle("microphone")}
          onToggleCamera={() => media.toggle("camera")}
          share={share}
          recordControl={<RecordControl action={rec.action} onPress={rec.onRecordControl} />}
          panelControls={
            <>
              <Ctl
                icon="cc"
                label="Captions"
                tone={captionsOn ? "active" : "rest"}
                aria-pressed={captionsOn}
                aria-disabled={canShowCaptions ? undefined : true}
                aria-describedby={canShowCaptions ? undefined : captionReasonId}
                data-testid="km-room-captions-toggle"
                onClick={() => {
                  if (canShowCaptions) setCaptionPreference(!captionsOn);
                }}
              />
              <Ctl
                id={panelControlId("transcript")}
                icon="book"
                label="Transcript"
                tone={transcriptOpen ? "active" : "rest"}
                aria-controls={MEETING_PANEL_ID}
                aria-expanded={transcriptOpen}
                data-testid="km-room-transcript-toggle"
                onClick={() => togglePanel("transcript")}
              />
              <ChatControl
                open={chatOpen}
                unread={chat.unread}
                onToggle={() => togglePanel("chat")}
              />
              <SettingsControl
                open={settingsOpen}
                onToggle={() => {
                  panel.close();
                  settings.toggle("settings");
                }}
              />
            </>
          }
          onCopyLink={() => copyJoinLink(code, announce)}
          onLeave={onLeave}
        />
        {canShowCaptions ? null : (
          <span id={captionReasonId} className="sr-only">
            Local captions are unavailable. Open Transcript for details.
          </span>
        )}
        <ConsentPrompt
          prompt={rec.recording.prompt}
          nameOf={rec.nameOf}
          onAnswer={rec.recording.answer}
        />
        {modal ? null : <LiveStatus message={message} />}
      </div>
    </Toaster>
  );
}
