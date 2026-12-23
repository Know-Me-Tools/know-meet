import {
  DEFAULT_DEVICE_CHOICE,
  type DeviceChoice,
  err,
  isInRoom,
  isNamedRoomCode,
  isTrackMuted,
  meetingErrors,
  ok,
  type ParticipantIdentity,
  parseDisplayName,
  parseRoomCode,
  type Result,
  type RoomCode,
  type TrackKind,
} from "@know-meet/domain";
import type {
  ConnectError,
  CreateMeetingError,
  MediaError,
  RealtimeRoom,
  TokenIssuer,
  TokenRequestError,
} from "./ports.ts";

export interface MeetingPorts {
  readonly issuer: TokenIssuer;
  readonly room: RealtimeRoom;
}

export interface JoinRequest {
  /** The code as typed or as carried by a link; parsed here. */
  readonly code: string;
  /** The name as typed in the lobby; trimmed and checked here. */
  readonly displayName: string;
  /** The lobby's on/off choices, applied after connecting. */
  readonly microphoneEnabled: boolean;
  readonly cameraEnabled: boolean;
  /**
   * The microphone and camera picked in the lobby (WC-5), handed to the room before any
   * device opens. Omitted means the system defaults.
   */
  readonly devices?: DeviceChoice;
}

export interface JoinedMeeting {
  readonly code: RoomCode;
  readonly identity: ParticipantIdentity;
  /** Devices the browser refused. The guest stays in the meeting without them (lobby L4). */
  readonly deniedDevices: readonly TrackKind[];
}

export type JoinError = TokenRequestError | ConnectError;

/** Start, join, leave and mute, expressed only against the two ports. */
export interface MeetingUseCases {
  /** Asks the token service for a new room code. Connects nothing. */
  start(signal?: AbortSignal, namedRoom?: RoomCode): Promise<Result<RoomCode, CreateMeetingError>>;
  /**
   * Checks the code and name, asks for a token, connects with the chosen devices, then turns
   * on the ones the guest left on.
   * A code that cannot exist, or that the issuer refuses, ends here and never connects.
   */
  join(request: JoinRequest, signal?: AbortSignal): Promise<Result<JoinedMeeting, JoinError>>;
  leave(): Promise<void>;
  setMuted(kind: TrackKind, muted: boolean): Promise<Result<void, MediaError>>;
  toggleMuted(kind: TrackKind): Promise<Result<void, MediaError>>;
}

const DEVICE_KINDS: readonly TrackKind[] = ["microphone", "camera"];

export function createMeetingUseCases(ports: MeetingPorts): MeetingUseCases {
  return {
    start: (signal, namedRoom) => ports.issuer.createMeeting(signal, namedRoom),
    join: (request, signal) => joinMeeting(ports, request, signal),
    leave: () => ports.room.disconnect(),
    setMuted: (kind, muted) => setMuted(ports.room, kind, muted),
    toggleMuted: (kind) => toggleMuted(ports.room, kind),
  };
}

async function joinMeeting(
  ports: MeetingPorts,
  request: JoinRequest,
  signal: AbortSignal | undefined,
): Promise<Result<JoinedMeeting, JoinError>> {
  const code = parseRoomCode(request.code);
  if (code === null) return err(meetingErrors.notFound());
  const displayName = parseDisplayName(request.displayName);
  if (displayName === null) return err(meetingErrors.invalidRequest());
  let credentials = await ports.issuer.requestToken({ code, displayName }, signal);
  // Only an explicitly named room may be re-admitted. Existing random-code refusals,
  // other errors, and permissions never trigger room creation.
  if (!credentials.ok && credentials.error.code === "meeting-not-found" && isNamedRoomCode(code)) {
    const created = await ports.issuer.createMeeting(signal, code);
    if (!created.ok) return created;
    if (created.value !== code) return err(meetingErrors.connectionLost());
    credentials = await ports.issuer.requestToken({ code, displayName }, signal);
  }
  if (!credentials.ok) return credentials;
  const devices = request.devices ?? DEFAULT_DEVICE_CHOICE;
  const connected = await ports.room.connect(credentials.value, { devices });
  if (!connected.ok) return connected;
  const deniedDevices = await applyDeviceChoices(ports.room, request);
  return ok({ code, identity: credentials.value.identity, deniedDevices });
}

/** Enables the chosen devices one at a time, so the browser shows one prompt at a time. */
async function applyDeviceChoices(
  room: RealtimeRoom,
  request: JoinRequest,
): Promise<readonly TrackKind[]> {
  const denied: TrackKind[] = [];
  for (const kind of DEVICE_KINDS) {
    const wanted = kind === "microphone" ? request.microphoneEnabled : request.cameraEnabled;
    if (!wanted) continue;
    const result = await room.setMediaEnabled(kind, true);
    if (!result.ok && result.error.code === "permission-denied") denied.push(kind);
  }
  return denied;
}

async function setMuted(
  room: RealtimeRoom,
  kind: TrackKind,
  muted: boolean,
): Promise<Result<void, MediaError>> {
  if (!isInRoom(room.getSnapshot().connection)) return err(meetingErrors.connectionLost());
  return room.setMediaEnabled(kind, !muted);
}

async function toggleMuted(room: RealtimeRoom, kind: TrackKind): Promise<Result<void, MediaError>> {
  const local = room.getSnapshot().local;
  if (local === null) return err(meetingErrors.connectionLost());
  return setMuted(room, kind, !isTrackMuted(local, kind));
}
