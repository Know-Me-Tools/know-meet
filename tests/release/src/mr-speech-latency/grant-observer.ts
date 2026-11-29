import type { Page } from "@playwright/test";
import { consentSends } from "../mr-speech-media.ts";
import type { SpeechRoom } from "../mr-speech-room.ts";
import { readTaps } from "../wc-taps.ts";

interface GrantIdentity {
  requestId: string;
  roomEpoch: string;
  revision: number;
}
interface GrantStatus extends GrantIdentity {
  at: number | null;
  status: "running" | "ended";
}

function grantPackets(entries: readonly { text: string; t?: number }[]) {
  return entries.flatMap(({ text, t }) => {
    const encoded = text
      .match(/\{[^{}]{1,640}\}/g)
      ?.find((value) => value.includes('"purpose":"speech-to-text-on-requesters-device"'));
    if (!encoded) return [];
    try {
      const { kind, requestId, roomEpoch, revision, status, response } = JSON.parse(
        encoded,
      ) as Record<string, unknown>;
      if (
        typeof requestId !== "string" ||
        typeof roomEpoch !== "string" ||
        typeof revision !== "number"
      )
        return [];
      const at = typeof t === "number" && Number.isFinite(t) ? t : null;
      return [{ at, kind, requestId, roomEpoch, revision, status, response }];
    } catch {
      return [];
    }
  });
}

export async function grantStatuses(peer: Page): Promise<GrantStatus[]> {
  return grantPackets((await readTaps(peer)).wire).flatMap<GrantStatus>(
    ({ kind, status, ...event }) =>
      kind === "status" && (status === "running" || status === "ended")
        ? [{ ...event, status }]
        : [],
  );
}

export function sameGrant(a: GrantIdentity, b: GrantIdentity) {
  return a.requestId === b.requestId && a.roomEpoch === b.roomEpoch && a.revision === b.revision;
}

export async function sentGrantPackets(page: Page) {
  return grantPackets((await consentSends(page)).map(({ at: t, text }) => ({ t, text })));
}

export async function activeGrant({ a, b, c, consentRequestedAt }: SpeechRoom) {
  const [requester, devon, linden] = await Promise.all([
    sentGrantPackets(a),
    sentGrantPackets(b),
    sentGrantPackets(c),
  ]);
  const [receivedB, receivedC] = await Promise.all([grantStatuses(b), grantStatuses(c)]);
  const started = requester.findLast((p) => p.kind === "status" && p.status === "running");
  if (!started || started.at === null) return null;
  const startedAt = started.at;
  const request = requester.find((p) => p.kind === "request" && sameGrant(p, started));
  if (!request || request.at === null || request.at < consentRequestedAt) return null;
  const requestedAt = request.at;
  if (
    requester.some(
      (p) =>
        p.kind === "status" &&
        p.status === "ended" &&
        p.at !== null &&
        p.at >= startedAt &&
        sameGrant(p, started),
    )
  )
    return null;
  const approved = [devon, linden].map((packets) =>
    packets.findLast(
      (p) => p.kind === "response" && p.at !== null && p.at >= requestedAt && sameGrant(p, started),
    ),
  );
  if (!approved.every((p) => p?.response === "allow" && p.at !== null && p.at <= startedAt))
    return null;
  const received = [receivedB.at(-1), receivedC.at(-1)];
  if (
    !received.every(
      (p) => p?.status === "running" && p.at !== null && p.at >= startedAt && sameGrant(p, started),
    )
  )
    return null;
  return { request, approved, started, received };
}
