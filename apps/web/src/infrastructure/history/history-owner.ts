export const GUEST_OWNER_KEY = "km-transcript-local-guest-v1";
const LOCAL_PROFILE_KEY = "km-history-device-profile-v1";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export function validTranscriptKey(key: string): string {
  if (!UUID.test(key)) throw new Error("Invalid local transcript scope");
  return key;
}

/** Demo profile meetings stay local. Only the guest key can authorize guest transcripts. */
export function currentHistoryOwner(guest: boolean, create: boolean): string | null {
  const key = guest ? GUEST_OWNER_KEY : LOCAL_PROFILE_KEY;
  let id = localStorage.getItem(key);
  if (id === null && create) {
    localStorage.setItem(key, crypto.randomUUID());
    id = localStorage.getItem(key);
  }
  if (!id || !UUID.test(id)) return null;
  return guest ? id : `device-${id}`;
}
