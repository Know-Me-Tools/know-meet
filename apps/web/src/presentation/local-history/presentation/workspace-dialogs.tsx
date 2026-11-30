// TJ-ARCH-MOB-001 compliant
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@know-meet/ui/components/alert-dialog";
import { Dialog, DialogBody, DialogContent, DialogTitle } from "@know-meet/ui/components/dialog";
import type { KeyboardEvent, ReactNode } from "react";
import { useRef, useState } from "react";
import type { GroupKey, HistoryWorkspaceModel } from "../application/workspace-model";
import { bytes } from "../application/workspace-reading";
import { DeviceOnlyNotice } from "./device-only-notice";
import { Action } from "./workspace-controls";

export function WorkspaceSheet({
  title,
  children,
  onClose,
  side = false,
}: {
  title: string;
  children: ReactNode;
  onClose(): void;
  side?: boolean;
}) {
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className={`hw-dialog ${side ? "hw-drawer" : "hw-sheet"}`}>
        <DialogTitle>{title}</DialogTitle>
        <DialogBody>{children}</DialogBody>
      </DialogContent>
    </Dialog>
  );
}
function cycleConfirmation(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Tab") return;
  const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled");
  const first = buttons[0],
    last = buttons[buttons.length - 1];
  if (!first || !last) return;
  if (event.shiftKey && event.target === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && event.target === last) {
    event.preventDefault();
    first.focus();
  }
}

export function DeleteConfirmation({
  target,
  title,
  model,
  onClose,
  onDone,
}: {
  target: GroupKey | "all";
  title: string;
  model: HistoryWorkspaceModel;
  onClose(): void;
  onDone(): void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const all = target === "all";
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      if (target === "all") await model.deleteAll();
      else await model.deleteGroup(target);
      onDone();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Couldn’t delete from this browser. Try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <AlertDialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <AlertDialogContent
        className="hw-dialog hw-sheet"
        initialFocus={cancel}
        finalFocus={opener ? () => opener : true}
        onKeyDown={cycleConfirmation}
      >
        <AlertDialogTitle>
          {all
            ? "Delete all history?"
            : target.startsWith("transcript:")
              ? "Delete this transcript?"
              : "Delete this meeting?"}
        </AlertDialogTitle>
        <AlertDialogDescription>
          {all
            ? "Remove the meetings and standalone transcripts you can access in this browser."
            : `Remove “${title}” and its saved content from this browser.`}{" "}
          Recording files stay in Recordings. You have seven seconds to undo.
        </AlertDialogDescription>
        <DeviceOnlyNotice
          nonPersistent={
            model.storage.protection === "off" || model.storage.protection === "refused"
          }
        />
        {error && <p role="alert">{error}</p>}
        <div className="hw-actions">
          <Action ref={cancel} disabled={busy} onClick={onClose}>
            Cancel
          </Action>
          <Action
            variant="destructive"
            data-testid="km-history-delete-confirm"
            disabled={busy || model.status !== "ready" || model.migrationPending}
            onClick={() => void submit()}
          >
            {busy ? "Deleting…" : "Delete"}
          </Action>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
const protectionText = {
  granted: "Protected from automatic clearing.",
  off: "Off. The browser may clear history when space runs low.",
  refused: "Protection was declined by the browser. Your saved history is still available.",
  unknown: "Checking browser protection.",
  unsupported: "This browser does not offer storage protection.",
  error: "The browser’s protection status could not be read.",
};
export function StorageDrawer({
  model,
  onClose,
  onDelete,
}: {
  model: HistoryWorkspaceModel;
  onClose(): void;
  onDelete(): void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const store = model.storage;
  const request = async () => {
    setBusy(true);
    try {
      await model.requestPersistence();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Storage protection could not be requested.");
    } finally {
      setBusy(false);
    }
  };
  const meetings = model.entries.filter((e) => e.key.startsWith("meeting:")).length;
  const standalone = model.entries.length - meetings;
  return (
    <WorkspaceSheet title="Saved on this device" onClose={onClose} side>
      <p>History lives in this browser. Recordings have a separate local library.</p>
      {model.migrationPending && (
        <p role="status">
          Migration is paused. Finish active meetings, close other meeting tabs and reopen History.
          Standalone transcripts are still available from the original store.
        </p>
      )}
      <section className="hw-storage-usage">
        <small>Saved History data · estimate</small>
        <h2>{bytes(store.historyBytes)}</h2>
        {model.status === "blocked" ? (
          <p>Local storage is unavailable. Saved meetings and transcripts can’t be counted.</p>
        ) : model.legacyOnly ? (
          <p>{standalone} original transcripts available. The meeting count is unavailable.</p>
        ) : (
          <p>
            {meetings} meetings{standalone > 0 && ` · ${standalone} standalone transcripts`} ·{" "}
            {model.entries.filter((e) => e.transcripts.length > 0).length} with transcripts
          </p>
        )}
        {store.originUsage !== null && (
          <p>
            All site data uses {bytes(store.originUsage)}
            {store.originQuota === null ? "" : ` of an estimated ${bytes(store.originQuota)}`}.
          </p>
        )}
      </section>
      {store.originUsage === null && <p>Origin-wide storage usage is unavailable.</p>}
      <h3>What’s kept, and where</h3>
      <DeviceOnlyNotice
        nonPersistent={store.protection === "off" || store.protection === "refused"}
      />
      <p>
        Explicitly saved transcripts stay with your local History. Deleting History keeps
        independent recording files in Recordings.
      </p>
      <h3>Keep history when space runs low</h3>
      <p aria-live="polite">
        {model.status === "blocked"
          ? "Storage protection is unavailable while local storage is blocked."
          : protectionText[store.protection]}
      </p>
      {store.protection !== "granted" &&
        store.protection !== "unsupported" &&
        model.status === "ready" && (
          <Action disabled={busy || store.protection === "unknown"} onClick={() => void request()}>
            {busy ? "Requesting…" : "Protect from automatic clearing"}
          </Action>
        )}
      {error && <p role="alert">{error}</p>}
      <section className="hw-danger">
        <h3>Delete all history</h3>
        <p>
          Remove accessible meetings, transcripts and chat from this browser. Undo is available for
          seven seconds.
        </p>
        <Action
          disabled={!model.entries.length || model.status !== "ready" || model.migrationPending}
          variant="destructive"
          icon="trash"
          onClick={onDelete}
        >
          Delete all history
        </Action>
      </section>
    </WorkspaceSheet>
  );
}

export function OriginalTranscriptConfirmation({
  entryKey,
  title,
  model,
  onCancel,
  onDone,
}: {
  entryKey: GroupKey;
  title: string;
  model: HistoryWorkspaceModel;
  onCancel(): void;
  onDone(): void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    setError("");
    try {
      await model.removeFromLegacy(entryKey);
      onDone();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "The original transcript could not be deleted.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <AlertDialogContent
        className="hw-dialog hw-sheet"
        initialFocus={cancel}
        finalFocus={opener ? () => opener : true}
        onKeyDown={cycleConfirmation}
      >
        <AlertDialogTitle>Delete original transcript?</AlertDialogTitle>
        <AlertDialogDescription>
          “{title}” is still managed by the older local store. Deleting the original takes effect
          immediately and cannot be undone. To use History’s seven-second Undo, wait until migration
          finishes.
        </AlertDialogDescription>
        {error && <p role="alert">{error}</p>}
        <div className="hw-actions">
          <Action ref={cancel} disabled={busy} onClick={onCancel}>
            Cancel
          </Action>
          <Action variant="destructive" disabled={busy} onClick={() => void remove()}>
            {busy ? "Deleting…" : "Delete original transcript"}
          </Action>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
