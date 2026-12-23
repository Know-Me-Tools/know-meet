/** A service-issued temporary code or explicit canonical reusable room identifier. */
export type RoomCode = string & { readonly __brand: "RoomCode" };

const CODE_PATTERN = /^km-[a-z0-9]{3}-[a-z0-9]{3}$/;
const NAMED_PREFIX = "km-room-";
export const NAMED_ROOM_MAX_LENGTH = 48;
const NAMED_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Accepts an issued-code shape or canonical named identifier, not arbitrary raw names. */
export function parseRoomCode(value: unknown): RoomCode | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/[^a-zA-Z0-9-]/.test(trimmed)) return null;
  const candidate = trimmed.toLowerCase();
  return CODE_PATTERN.test(candidate) || isNamedRoomCode(candidate)
    ? (candidate as RoomCode)
    : null;
}

/** Namespace disjoint from generated temporary codes. */
export function isNamedRoomCode(value: string): boolean {
  if (!value.startsWith(NAMED_PREFIX)) return false;
  const slug = value.slice(NAMED_PREFIX.length);
  return (
    slug.length <= NAMED_ROOM_MAX_LENGTH &&
    !/[^a-z0-9-]/.test(slug) &&
    NAMED_SLUG_PATTERN.test(slug)
  );
}

/** Called only by the explicit named-room form; spaces become hyphens. */
export function parseNamedRoomName(value: string): RoomCode | null {
  const trimmed = value.trim();
  if (/[^a-zA-Z0-9 -]/.test(trimmed)) return null;
  const normalized = trimmed.toLowerCase().replace(/ +/g, "-");
  const candidate = normalized.startsWith(NAMED_PREFIX)
    ? normalized
    : `${NAMED_PREFIX}${normalized}`;
  return isNamedRoomCode(candidate) ? (candidate as RoomCode) : null;
}
