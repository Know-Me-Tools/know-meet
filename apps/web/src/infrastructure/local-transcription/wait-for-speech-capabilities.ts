import type { LiveKitLocalSpeechRoomPort } from "@know-meet/realtime";

type SpeechRoom = NonNullable<ReturnType<LiveKitLocalSpeechRoomPort["snapshot"]>>;
const CAPABILITY_REPLY_MS = 5_000;

function sameParticipantsAndTracks(original: SpeechRoom, next: SpeechRoom): boolean {
  const participants = original.roster.participantSessionIds;
  return (
    original.localSessionId === next.localSessionId &&
    original.roster.roomEpoch === next.roster.roomEpoch &&
    participants.length === next.roster.participantSessionIds.length &&
    participants.every((sid) => next.roster.participantSessionIds.includes(sid)) &&
    original.audio.length === next.audio.length &&
    original.audio.every((source) =>
      next.audio.some(
        (current) =>
          source.participantSessionId === current.participantSessionId &&
          source.trackInstanceId === current.trackInstanceId &&
          source.track === current.track,
      ),
    )
  );
}

/** A capability reply permits a consent prompt. It never grants capture. */
export async function waitForSpeechCapabilities(
  port: LiveKitLocalSpeechRoomPort,
  original: SpeechRoom,
  signal: AbortSignal,
): Promise<SpeechRoom | null> {
  if (signal.aborted) return null;
  let unsubscribe: (() => void) | undefined;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(CAPABILITY_REPLY_MS)]);
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<SpeechRoom | null>((resolve) => {
      onAbort = () => resolve(null);
      deadline.addEventListener("abort", onAbort, { once: true });
      unsubscribe = port.subscribe((room) => {
        // Capability refresh also emits a transient null before its fresh snapshot.
        if (!room) return;
        if (!sameParticipantsAndTracks(original, room)) resolve(null);
        else if (room.roster.canAskEveryone) resolve(room);
      });
      void port.checkCapability().catch(() => resolve(null));
    });
  } finally {
    if (onAbort) deadline.removeEventListener("abort", onAbort);
    unsubscribe?.();
  }
}
