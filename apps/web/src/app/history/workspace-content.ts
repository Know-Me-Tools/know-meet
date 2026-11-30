// TJ-ARCH-MOB-001 compliant
import {
  mapRecordingInterval,
  meetingDurationMs,
  type RecordingTiming,
  type SavedTranscript,
  type SavedTranscriptLine,
} from "@know-meet/domain";
import { purgeExpired } from "../../infrastructure/history/workspace-deletions";
import { workspaceRows } from "../../infrastructure/history/workspace-rows";
import {
  readWorkspaceStorage,
  type StorageProtection,
} from "../../infrastructure/history/workspace-storage";
import type {
  GroupKey,
  HistoryWorkspaceModel,
  ReaderTranscript,
  WorkspaceEntry,
} from "../../presentation/local-history/application/workspace-model";
import type { AppServices } from "../app-services";

function toReader(
  entry: SavedTranscript,
  source: readonly SavedTranscriptLine[],
  clips: readonly RecordingTiming[] = [],
): ReaderTranscript {
  const gaps: { startMs: number; endMs: number }[] = [];
  for (const line of source.filter((line) => line.gap).sort((a, b) => a.startMs - b.startMs)) {
    if (
      !Number.isFinite(line.startMs) ||
      !Number.isFinite(line.endMs) ||
      line.endMs <= line.startMs
    )
      continue;
    const last = gaps[gaps.length - 1];
    if (last && line.startMs <= last.endMs) last.endMs = Math.max(last.endMs, line.endMs);
    else gaps.push({ startMs: line.startMs, endMs: line.endMs });
  }
  return {
    id: entry.id,
    label: entry.label,
    incomplete: entry.incomplete || source.some((line) => line.gap),
    lines: source
      .filter((line) => !line.gap)
      .map((line) => ({
        id: `${entry.id}/${line.id}`,
        recordingIntervals: clips.flatMap((clip) => {
          const range = mapRecordingInterval(clip, line.timing);
          return range ? [{ clipId: clip.clipId, ...range }] : [];
        }),
        text: line.text,
        speaker: line.speaker,
        startMs: Number.isFinite(line.startMs) ? line.startMs : null,
        endMs: Number.isFinite(line.endMs) ? line.endMs : null,
      })),
    gaps,
  };
}

function standalone(
  item: SavedTranscript,
  transcript: ReaderTranscript,
  bytes: number | null,
): WorkspaceEntry {
  const at = Date.parse(item.savedAt);
  const label = item.label.trim();
  const defaultLabel = !label || label === "Meeting transcript";
  return {
    key: `transcript:${item.id}`,
    title: defaultLabel ? `Transcript from ${new Date(at).toLocaleString()}` : label,
    at,
    code: null,
    durationMs: null,
    people: [],
    guest: null,
    transcripts: [transcript],
    speechState: "unknown",
    chat: [],
    clips: [],
    bytes,
  };
}

type LoadedWorkspace = Pick<
  HistoryWorkspaceModel,
  "entries" | "storage" | "pendingUndo" | "migrationPending" | "legacyOnly"
>;

export async function readWorkspace(
  services: AppServices,
  owner: string,
  protection: StorageProtection,
  assertCurrent: () => void,
): Promise<LoadedWorkspace> {
  const { history, recordings } = services;
  const db = await history.openDatabase();
  assertCurrent();
  const [snapshot, browser] = await Promise.all([
    workspaceRows(db, owner),
    readWorkspaceStorage(protection),
  ]);
  assertCurrent();
  let rows = snapshot;
  let originalEntries: readonly SavedTranscript[] = [];
  const deviceProfile = owner.startsWith("device-");
  if (!deviceProfile && !rows.clean) {
    // Only the migration adapter can choose and advance a pending source.
    const catalog = await history.transcripts.list(owner);
    assertCurrent();
    originalEntries = catalog.entries;
    rows = await workspaceRows(db, owner);
    assertCurrent();
  }
  const migrationPending = !deviceProfile && !rows.clean;
  if (!migrationPending && rows.expired) {
    await purgeExpired(db, owner, assertCurrent);
    assertCurrent();
    rows = await workspaceRows(db, owner);
    assertCurrent();
  }
  const entries = new Map<GroupKey, WorkspaceEntry>();
  const sizes = migrationPending ? null : rows.sizes;
  const bytes = (key: GroupKey) => sizes?.get(key) ?? null;
  assertCurrent();
  const hasClips = rows.meetings.some((meeting) => meeting.recordingIds.length > 0);
  const files = hasClips ? await recordings.library.list() : null;
  const clipsById = new Map(files?.ok ? files.value.map((clip) => [clip.id, clip]) : []);
  const timings = new Map<string, RecordingTiming[]>();
  for (const meeting of rows.meetings) {
    const key: GroupKey = `meeting:${meeting.id}`;
    entries.set(key, {
      key,
      title: meeting.title ?? `Meeting ${meeting.roomCode}`,
      at: meeting.joinedAt,
      code: meeting.roomCode,
      durationMs: meetingDurationMs(meeting),
      people: meeting.participants.map((person) => person.name || person.identity),
      guest: meeting.guest,
      transcripts: [],
      speechState: meeting.hadTranscript
        ? "cleared"
        : meeting.transcriptObservation === "never-local"
          ? "never"
          : "unknown",
      bytes: bytes(key),
      chat: (rows.chat.get(meeting.id) ?? []).map((msg) => ({
        id: msg.id,
        text: msg.text,
        sender: msg.fromName || msg.from,
        at: msg.sentAt,
        sent: msg.direction === "sent",
        audience:
          msg.audience.kind === "everyone"
            ? "Everyone"
            : msg.direction === "received"
              ? `Private from ${msg.fromName || msg.from}`
              : `Private to ${msg.audience.toName || msg.audience.to}`,
      })),
      clips: meeting.recordingIds.map((id) => {
        const file = clipsById.get(id);
        const measured =
          file?.timing?.occurrenceId === meeting.id &&
          file.timing.clipId === id &&
          file.timing.evidence === "decoded-mix-correlation" &&
          file.timing.spans.length > 0
            ? file.timing
            : null;
        if (measured) {
          const group = timings.get(meeting.id);
          if (group) group.push(measured);
          else timings.set(meeting.id, [measured]);
        }
        const date = file
          ? new Date(file.startedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
          : null;
        return {
          id,
          title: date ? `Recording at ${date}` : "Recording",
          status: !file
            ? files?.ok
              ? "missing"
              : "unknown"
            : file.state === "missing"
              ? "missing"
              : file.state === "recording"
                ? "pending"
                : file.state === "unusable"
                  ? "unknown"
                  : "available",
          coverage: measured ? "known" : "unknown",
          spans: measured?.spans ?? [],
        };
      }),
    });
  }
  // The catalog uses most-recent-save order. Retain that order when a meeting has several sources.
  const transcripts = deviceProfile ? [] : migrationPending ? originalEntries : rows.transcripts;
  for (const item of transcripts) {
    assertCurrent();
    const key: GroupKey =
      item.occurrenceId === null ? `transcript:${item.id}` : `meeting:${item.occurrenceId}`;
    const meeting = entries.get(key);
    if (rows.hidden.has(key) || (item.occurrenceId !== null && !meeting)) continue;
    const transcript = toReader(
      item,
      await history.transcripts.lines(owner, item.id),
      item.occurrenceId ? timings.get(item.occurrenceId) : undefined,
    );
    if (meeting) {
      entries.set(key, { ...meeting, transcripts: [...meeting.transcripts, transcript] });
    } else {
      entries.set(key, standalone(item, transcript, bytes(key)));
    }
  }
  assertCurrent();
  return {
    entries: [...entries.values()].sort(
      (a, b) => b.at - a.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    ),
    migrationPending,
    legacyOnly: false,
    storage: {
      ...browser,
      historyBytes: sizes
        ? Array.from(sizes.values()).reduce((total, size) => total + size, 0)
        : null,
    },
    pendingUndo: rows.undo
      ? {
          id: rows.undo.id,
          expiresAt: rows.undo.expiresAt,
          all: rows.undo.all,
          key: rows.undo.group ? `${rows.undo.group.kind}:${rows.undo.group.id}` : null,
        }
      : null,
  };
}

/** An upgrade can run out of quota while the existing source remains readable. The
 * transcript adapter refuses a retired source even if the destination cannot open. */
export async function readLegacyWorkspace(
  services: AppServices,
  owner: string,
  protection: StorageProtection,
  check: () => void,
): Promise<LoadedWorkspace | null> {
  check();
  const catalog = await services.history.transcripts.list(owner);
  check();
  if (catalog.authority !== "legacy") return null;
  const entries: WorkspaceEntry[] = [];
  for (const item of catalog.entries) {
    check();
    if (item.occurrenceId !== null) continue;
    const lines = await services.history.transcripts.lines(owner, item.id);
    check();
    entries.push(standalone(item, toReader(item, lines), null));
  }
  const browser = await readWorkspaceStorage(protection);
  check();
  return {
    entries,
    migrationPending: true,
    legacyOnly: true,
    pendingUndo: null,
    storage: { ...browser, historyBytes: null },
  };
}
