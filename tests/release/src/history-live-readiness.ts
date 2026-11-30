import { expect, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { DATA_STATE, ROOM } from "./test-ids.ts";
import type { Participant } from "./wc-room.ts";

async function readMicrophones({ name, page }: Participant) {
  return page.evaluate(
    ({ name, ids, state }) => {
      const trackState = (track: MediaStreamTrack) => ({
        id: track.id,
        readyState: track.readyState,
        enabled: track.enabled,
        muted: track.muted,
      });
      const remote = Array.from(
        document.querySelectorAll(`[data-testid="${ids.remoteTile}"]`),
        (tile) => {
          const audio = tile.querySelector(`audio[data-testid="${ids.remoteAudio}"]`);
          const stream = audio instanceof HTMLAudioElement ? audio.srcObject : null;
          return {
            label: tile.getAttribute("aria-label") ?? "",
            identity: tile.getAttribute("data-participant-identity"),
            audioElement: audio !== null,
            mediaStream: stream instanceof MediaStream,
            tracks: stream instanceof MediaStream ? stream.getAudioTracks().map(trackState) : [],
          };
        },
      ).sort((a, b) => a.label.localeCompare(b.label));
      const input = window.__historyLive;
      return {
        name,
        micOn:
          document.querySelector(`[data-testid="${ids.muteMic}"]`)?.getAttribute(state) === "on",
        source: input?.microphoneState() ?? null,
        requests: input?.microphones ?? [],
        remote,
      };
    },
    { name, ids: ROOM, state: DATA_STATE },
  );
}

export async function recordHistoryMicrophoneFailure(
  participants: readonly Participant[],
  info: TestInfo,
  error: unknown,
) {
  const samples = await Promise.all(
    participants.map(async (participant) => {
      try {
        return await readMicrophones(participant);
      } catch (readError) {
        return { name: participant.name, readError: String(readError) };
      }
    }),
  );
  await attachJson(info, "admitted-microphones-failed.json", { samples, failure: String(error) });
}

/** Read actual admitted peer tracks and the untouched, silent input clock before consent. */
export async function waitForHistoryMicrophones(
  participants: readonly Participant[],
  info: TestInfo,
  label: string,
) {
  const live = (track: { readyState: string; enabled: boolean; muted: boolean }) =>
    track.readyState === "live" && track.enabled && !track.muted;
  let clients: Awaited<ReturnType<typeof readMicrophones>>[] = [];
  let previous = "";
  let stableSince = 0;
  let stableMs = 0;
  let firstClocks: (number | null | undefined)[] = [];
  let failure: string | undefined;
  try {
    await expect
      .poll(
        async () => {
          clients = await Promise.all(participants.map(readMicrophones));
          const ready = clients.every(
            ({ name, micOn, source, remote }) =>
              micOn &&
              source?.context === "running" &&
              !source.startError &&
              source.tracks.some(live) &&
              remote.length === participants.length - 1 &&
              new Set(remote.map((peer) => peer.identity)).size === remote.length &&
              participants
                .filter((peer) => peer.name !== name)
                .every((peer) =>
                  remote.some(
                    (seen) =>
                      seen.label.split(",", 1)[0] === peer.name &&
                      Boolean(seen.identity) &&
                      seen.tracks.length === 1 &&
                      seen.tracks.every(live),
                  ),
                ),
          );
          const signature = ready
            ? JSON.stringify(
                clients.map(({ remote, source }) => ({
                  remote,
                  local: source?.tracks
                    .filter(live)
                    .map((track) => track.id)
                    .sort(),
                })),
              )
            : "";
          const now = Date.now();
          if (!ready || signature !== previous) {
            previous = signature;
            stableSince = now;
            firstClocks = clients.map(({ source }) => source?.clock);
          }
          stableMs = ready ? now - stableSince : 0;
          return (
            stableMs >= 800 &&
            clients.every(({ source }, index) => {
              const first = firstClocks[index];
              return (
                typeof first === "number" &&
                typeof source?.clock === "number" &&
                source.clock > first
              );
            })
          );
        },
        {
          timeout: 25_000,
          message: "BLOCKED: History needs running sources and stable subscribed microphones",
        },
      )
      .toBe(true);
  } catch (error) {
    failure = String(error);
    throw error;
  } finally {
    await attachJson(info, `${label}.json`, { clients, firstClocks, stableMs, failure });
  }
}
