import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@know-meet/ui/components/alert-dialog";
import { Button } from "@know-meet/ui/components/button";
import { useState, useSyncExternalStore } from "react";
import type {
  LocalTranscriptPeer,
  LocalTranscriptServices,
} from "../../../guest-meeting/local-transcript-services";
import "./transcript.css";

type Answer = "allow" | "decline" | "withdraw";

function usePeerAnswer(services: LocalTranscriptServices) {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  function remove(keys: ReadonlySet<string>, key: string) {
    const next = new Set(keys);
    next.delete(key);
    return next;
  }
  async function send(key: string, answer: Answer) {
    setPending((keys) => new Set(keys).add(key));
    setFailed((keys) => remove(keys, key));
    try {
      if (!(await services.answer(key, answer))) setFailed((keys) => new Set(keys).add(key));
    } catch {
      setFailed((keys) => new Set(keys).add(key));
    } finally {
      setPending((keys) => remove(keys, key));
    }
  }
  return { send, failed, pending };
}

export function PeerTranscriptRequests({
  services,
}: {
  readonly services: LocalTranscriptServices;
}) {
  const view = useSyncExternalStore(services.subscribe, services.getSnapshot, services.getSnapshot);
  const { send, failed, pending } = usePeerAnswer(services);
  return (
    <>
      {view.peers
        .filter((peer) => peer.state === "pending")
        .map((peer) => (
          <section className="km-peer-request" key={peer.key} aria-label="Transcription request">
            <p role="status">
              <strong>{peer.displayName}</strong> wants to transcribe your speech on their device.
              {peer.retention === "ephemeral"
                ? " The text will be discarded when they leave."
                : " They are also asking to save a copy in that browser."}{" "}
              You can withdraw permission at any time. Recording has separate controls.
            </p>
            <div>
              <Button
                variant="action"
                disabled={pending.has(peer.key)}
                onClick={() => void send(peer.key, "decline")}
              >
                Decline
              </Button>
              <Button disabled={pending.has(peer.key)} onClick={() => void send(peer.key, "allow")}>
                Allow local transcription
              </Button>
            </div>
            {failed.has(peer.key) ? (
              <p role="alert">Could not send your response. Please try again.</p>
            ) : null}
          </section>
        ))}
      {view.withdrawalAcknowledged ? (
        <p role="status" className="km-peer-request">
          Permission withdrawn. {view.withdrawalAcknowledged} has stopped transcribing your speech.
        </p>
      ) : null}
    </>
  );
}

function WithdrawalChip({
  peer,
  busy,
  failed,
  send,
}: {
  readonly peer: LocalTranscriptPeer;
  readonly busy: boolean;
  readonly failed: boolean;
  readonly send: () => void;
}) {
  const [open, setOpen] = useState(false);
  const waiting = peer.state === "withdrawing";
  const label = waiting
    ? `Waiting for ${peer.displayName} to confirm the stop`
    : peer.state === "running"
      ? `${peer.displayName} is transcribing`
      : `${peer.displayName} has your permission`;
  return (
    <div className="km-transcript-chip">
      <span role="status">{label}</span>
      {waiting ? (
        <Button size="sm" variant="action" disabled={busy} onClick={send}>
          Retry withdrawal
        </Button>
      ) : (
        <AlertDialog open={open} onOpenChange={setOpen}>
          <AlertDialogTrigger
            render={<Button size="sm" variant="action" />}
            disabled={busy}
            aria-label={`Withdraw permission from ${peer.displayName}`}
          >
            Withdraw
          </AlertDialogTrigger>
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>Withdraw permission?</AlertDialogTitle>
              <AlertDialogDescription>
                {peer.displayName} will stop transcribing your speech.{" "}
                {peer.retention === "ephemeral"
                  ? "Earlier text can remain visible until they leave the meeting."
                  : "Your permission to save applied to text already captured. A previously saved copy can remain in their browser."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setOpen(false);
                  send();
                }}
              >
                Withdraw permission
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {failed ? <span role="alert">Could not send withdrawal. Try again.</span> : null}
    </div>
  );
}

export function PeerTranscriptChips({ services }: { readonly services: LocalTranscriptServices }) {
  const view = useSyncExternalStore(services.subscribe, services.getSnapshot, services.getSnapshot);
  const { send, failed, pending } = usePeerAnswer(services);
  return (
    <>
      {view.peers
        .filter((peer) => peer.state !== "pending")
        .map((peer) => (
          <WithdrawalChip
            key={peer.key}
            peer={peer}
            busy={pending.has(peer.key)}
            failed={failed.has(peer.key)}
            send={() => void send(peer.key, "withdraw")}
          />
        ))}
    </>
  );
}
