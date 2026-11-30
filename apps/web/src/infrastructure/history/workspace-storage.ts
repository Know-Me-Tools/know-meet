// TJ-ARCH-MOB-001 compliant
export type StorageProtection = "granted" | "off" | "refused" | "unsupported" | "unknown" | "error";

export async function readWorkspaceStorage(previous: StorageProtection) {
  const storage = navigator.storage;
  let protection: StorageProtection;
  if (!storage?.persisted || !storage.persist) protection = "unsupported";
  else {
    try {
      protection = (await storage.persisted())
        ? "granted"
        : previous === "refused"
          ? "refused"
          : "off";
    } catch {
      protection = "error";
    }
  }
  const capacity = await storage?.estimate?.().catch(() => undefined);
  return {
    originUsage: capacity?.usage ?? null,
    originQuota: capacity?.quota ?? null,
    protection,
  };
}

export async function protectWorkspaceStorage(): Promise<StorageProtection> {
  if (!navigator.storage?.persist) return "unsupported";
  try {
    return (await navigator.storage.persist()) ? "granted" : "refused";
  } catch {
    return "error";
  }
}
