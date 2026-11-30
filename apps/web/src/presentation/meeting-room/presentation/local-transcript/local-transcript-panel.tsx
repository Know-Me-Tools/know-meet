import { Button } from "@know-meet/ui/components/button";
import { Checkbox } from "@know-meet/ui/components/checkbox";
import { KmIcon } from "@know-meet/ui/components/km-icon";
import { Progress } from "@know-meet/ui/components/progress";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import type {
  LocalTranscriptServices,
  LocalTranscriptState,
} from "../../../guest-meeting/local-transcript-services";
import { LiveTranscriptReader } from "./live-transcript-reader";
import "./transcript.css";

const stateLabels: Record<LocalTranscriptState, string> = {
  off: "Off",
  "checking-device": "Checking device",
  preparing: "Downloading",
  ready: "Ready",
  "checking-peers": "Checking",
  "waiting-for-consent": "Waiting",
  "waiting-for-audio": "Waiting for audio",
  capturing: "Live",
  paused: "Paused",
  unavailable: "Unavailable",
};

const saveCopy = {
  unsaved: "Only saved text will be available after you leave.",
  saving: "Saving in this browser…",
  saved: "Saved. Reopen it in History.",
  changed: "Your previous copy is saved in History. Save again to keep your latest changes.",
  unconfirmed: "Save could not be verified. Try again before leaving.",
};

const sizeFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

export function LocalTranscriptPanel({
  services,
  active,
}: {
  readonly services: LocalTranscriptServices;
  readonly active: boolean;
}) {
  const view = useSyncExternalStore(services.subscribe, services.getSnapshot, services.getSnapshot);
  const [retention, setRetention] = useState(false);
  const [failure, setFailure] = useState<{ state: LocalTranscriptState; message: string } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const attempt = useRef(0);
  const retentionId = useId();
  const canKeep = services.canOfferRetention();
  const canSelectLines = view.canKeep && canKeep;
  const hasSelectedWords =
    canSelectLines &&
    view.lines.some((line) => !line.gap && services.includedInSave(line.id) === true);
  const total = sizeFormat.format(services.downloadBytes / 1_000_000);
  const unsupported = view.roomReady && view.state === "unavailable" && !view.localCaptureSupported;
  const state = unsupported ? "unavailable" : view.state;
  const showReader =
    state === "capturing" ||
    state === "paused" ||
    state === "waiting-for-audio" ||
    view.lines.length > 0;
  const showSetup = state !== "capturing" && state !== "paused" && state !== "waiting-for-audio";
  const footer =
    state === "capturing" ||
    state === "paused" ||
    state === "waiting-for-audio" ||
    (view.canKeep && canKeep);

  async function run(action: () => Promise<boolean>, message: string) {
    const id = ++attempt.current;
    setFailure(null);
    setBusy(true);
    try {
      if (!(await action()) && attempt.current === id) setFailure({ state, message });
    } catch {
      if (attempt.current === id) setFailure({ state, message });
    } finally {
      if (attempt.current === id) setBusy(false);
    }
  }

  function cancel(action: () => void) {
    attempt.current += 1;
    setBusy(false);
    setFailure(null);
    action();
  }

  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: The transcript pane is a named scroll target for keyboard readers.
    <section className="km-transcript-pane" aria-label="Local transcript" tabIndex={0}>
      <div className="km-transcript-strip">
        <KmIcon name="lock" className="size-4" />
        <span>On this device · Only you can see this</span>
        <span role="status" className="km-transcript-state" data-state={state}>
          {stateLabels[state]}
        </span>
      </div>
      {showSetup ? (
        <section
          className="km-transcript-setup"
          aria-label="Transcription setup"
          data-reader={showReader || undefined}
          tabIndex={showReader ? 0 : undefined}
        >
          {state === "off" ? (
            <>
              <h3>See what’s said, as it’s said</h3>
              <p>
                The English speech model runs on this device. Your audio and transcript stay in this
                browser for transcription.
              </p>
              <Button
                disabled={!view.roomReady || busy}
                onClick={() =>
                  void run(
                    services.prepare,
                    "The model could not be prepared. Try downloading it again.",
                  )
                }
              >
                Download English model · {total} MB
              </Button>
            </>
          ) : null}
          {state === "checking-device" ? (
            <p>Checking whether this device can run local captions.</p>
          ) : null}
          {state === "preparing" ? (
            <>
              <h3>Getting ready</h3>
              <Progress
                aria-label="Model download"
                value={Math.min(100, (view.downloadedBytes * 100) / services.downloadBytes)}
              />
              <p>
                {sizeFormat.format(view.downloadedBytes / 1_000_000)} of {total} MB · You can keep
                talking.
              </p>
              <Button variant="action" onClick={() => cancel(services.cancelPrepare)}>
                Cancel download
              </Button>
            </>
          ) : null}
          {state === "ready" ? (
            <>
              <h3>Ask everyone first</h3>
              <p>
                Everyone in the call must agree before this device listens. Anyone can withdraw
                permission.
              </p>
              {canKeep ? (
                <label htmlFor={retentionId} className="km-retention-choice">
                  <Checkbox
                    id={retentionId}
                    checked={retention}
                    onCheckedChange={(value) => setRetention(value === true)}
                  />
                  <span>Also ask whether I may save a copy in this browser</span>
                </label>
              ) : null}
              {!view.roomSupportsConsent && view.roomReady ? (
                <p>Check whether everyone in the call can respond to a transcription request.</p>
              ) : null}
              <Button
                disabled={!view.roomReady || !view.localCaptureSupported || busy}
                onClick={() =>
                  void run(
                    () => services.request(canKeep && retention ? "may-save-locally" : "ephemeral"),
                    "Listening has not started. Once everyone can respond, ask again.",
                  )
                }
              >
                Ask to transcribe
              </Button>
            </>
          ) : null}
          {state === "checking-peers" ? (
            <>
              <h3>Checking whether everyone can respond…</h3>
              <p>Listening will start only after everyone agrees.</p>
              <Button variant="action" onClick={() => cancel(services.cancelRequest)}>
                Cancel request
              </Button>
            </>
          ) : null}
          {state === "waiting-for-consent" ? (
            <>
              <h3>Waiting for everyone to agree</h3>
              <ul className="km-consent-progress">
                {view.consentProgress.map((peer, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the roster order is frozen for this request, including peers with duplicate display names.
                  <li key={index}>
                    <span>{peer.displayName}</span>
                    <span data-agreed={peer.agreed || undefined}>
                      {peer.agreed ? "Agreed" : "Waiting"}
                    </span>
                  </li>
                ))}
              </ul>
              <p>Listening starts when everyone agrees.</p>
              <Button variant="action" onClick={() => cancel(services.cancelRequest)}>
                Cancel request
              </Button>
            </>
          ) : null}
          {state === "unavailable" ? (
            <>
              <h3>
                {unsupported
                  ? "Local captions are unavailable on this device"
                  : "Local transcription is unavailable"}
              </h3>
              <p>
                {unsupported
                  ? "This browser and device do not support the local speech profile. You can still chat and respond to transcription requests."
                  : "The speech model could not run. You can retry while the meeting continues."}
              </p>
              {!unsupported && view.roomReady && view.localCaptureSupported ? (
                <Button
                  variant="action"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      services.prepare,
                      "The model is still unavailable. Check your connection and try again.",
                    )
                  }
                >
                  Retry preparation
                </Button>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
      {failure?.state === state ? (
        <p className="km-transcript-error" role="alert">
          {failure.message}
        </p>
      ) : null}
      {showReader ? (
        <LiveTranscriptReader
          services={services}
          view={view}
          active={active}
          canSelectLines={canSelectLines}
        />
      ) : null}
      {footer ? (
        <footer className="km-transcript-footer">
          {state === "paused" ? (
            <p>Listening has stopped. Resume to ask everyone for fresh permission.</p>
          ) : null}
          {state === "waiting-for-audio" ? <p>Waiting for a microphone track.</p> : null}
          <div>
            {state === "capturing" || state === "waiting-for-audio" ? (
              <Button size="sm" variant="action" onClick={services.pause}>
                <KmIcon name="pause" />
                Pause
              </Button>
            ) : null}
            {state === "paused" ? (
              <Button
                size="sm"
                variant="action"
                disabled={busy || !view.roomReady || !view.localCaptureSupported}
                onClick={() =>
                  void run(
                    services.resume,
                    "Could not resume. Check who is in the call and try again.",
                  )
                }
              >
                <KmIcon name="play" />
                Resume
              </Button>
            ) : null}
            {view.canKeep && canKeep ? (
              <Button
                size="sm"
                variant="action"
                disabled={
                  !hasSelectedWords || view.saveStatus === "saving" || view.saveStatus === "saved"
                }
                onClick={() => void services.save()}
              >
                Save a copy in this browser
              </Button>
            ) : null}
          </div>
          {canSelectLines ? (
            <p role="status">
              {hasSelectedWords || view.lines.length === 0
                ? saveCopy[view.saveStatus]
                : "Include at least one spoken line to save a copy."}
            </p>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}
