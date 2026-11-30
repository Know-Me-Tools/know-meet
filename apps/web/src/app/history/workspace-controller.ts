// TJ-ARCH-MOB-001 compliant
import {
  hideGroups,
  type LocalGroup,
  purgeExpired,
  renameMeeting,
  restoreGroups,
} from "../../infrastructure/history/workspace-deletions";
import {
  protectWorkspaceStorage,
  type StorageProtection,
} from "../../infrastructure/history/workspace-storage";
import type {
  GroupKey,
  HistoryWorkspaceModel,
} from "../../presentation/local-history/application/workspace-model";
import type { AppServices } from "../app-services";
import { readLegacyWorkspace, readWorkspace } from "./workspace-content";

function groupOf(key: GroupKey): LocalGroup {
  const colon = key.indexOf(":");
  return { kind: key.startsWith("meeting:") ? "meeting" : "transcript", id: key.slice(colon + 1) };
}

/** Stable local preference namespace. Neither the guest credential nor profile labels enter the UI. */
async function localTabNamespace(owner: string) {
  const input = new TextEncoder().encode(`know-meet/history-tabs/v1/${owner}`);
  const hash = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function createWorkspaceController(services: AppServices) {
  const { history } = services;
  const listeners = new Set<() => void>();
  let generation = 0;
  let lastNotice: Promise<void> | null = null;
  let scopeRevision = 0;
  let namespace: Promise<string> | null = null;
  let owner: string | null = null;
  let protection: StorageProtection = "unknown";
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

  function currentOwner(create = false) {
    try {
      return history.owner(create);
    } catch {
      return null;
    }
  }

  function checkOwner(expected: string | null): asserts expected is string {
    if (!expected || expected !== currentOwner())
      throw new Error("Your local history profile changed. Reopen History.");
  }

  function announce() {
    for (const listener of listeners) listener();
  }

  function blank(scope: string | null): HistoryWorkspaceModel {
    async function change(action: (actor: string) => Promise<void>) {
      checkOwner(scope);
      await action(scope);
      const previous = lastNotice;
      history.notify();
      // The repository announces changes synchronously in the writing tab.
      await (lastNotice !== previous ? lastNotice : reload());
    }

    async function hide(key: GroupKey | null) {
      await change(async (actor) => {
        if (!(await history.transcripts.ready(actor)))
          throw new Error("Finish the local history upgrade before deleting.");
        const db = await history.openDatabase();
        const guard = () => checkOwner(actor);
        const expires = await hideGroups(db, actor, key === null ? null : groupOf(key), guard);
        // Purge even when the user navigates away. A closed tab recovers on the next open.
        setTimeout(
          () => {
            if (actor !== currentOwner()) return;
            void purgeExpired(db, actor, guard)
              .then(() => history.notify())
              .catch(() => {
                // The durable deadline also fences Undo. Recovery retries the transaction on open.
              });
          },
          Math.max(0, expires - Date.now()) + 1,
        );
      });
    }

    return {
      ownerGeneration: scopeRevision,
      ownerKey: `loading-${scopeRevision}`,
      entries: [],
      status: "loading",
      error: null,
      migrationPending: false,
      legacyOnly: false,
      storage: { historyBytes: null, originUsage: null, originQuota: null, protection: "unknown" },
      pendingUndo: null,
      reload: () => {
        void reload();
      },
      rename: async (key, title) =>
        change(async (actor) => {
          const group = groupOf(key);
          if (group.kind !== "meeting") throw new Error("Only meetings can be renamed.");
          await renameMeeting(await history.openDatabase(), actor, group.id, title, () =>
            checkOwner(actor),
          );
        }),
      removeFromLegacy: async (key) =>
        change(async (actor) => {
          const group = groupOf(key);
          if (group.kind !== "transcript")
            throw new Error("Choose an original standalone transcript.");
          await history.transcripts.removeFromLegacy(actor, group.id);
        }),
      deleteGroup: async (key) => hide(key),
      deleteAll: async () => hide(null),
      undo: async (receipt) =>
        change(async (actor) => {
          await restoreGroups(await history.openDatabase(), actor, receipt, () =>
            checkOwner(actor),
          );
        }),
      requestPersistence: async () => {
        checkOwner(scope);
        const answer = await protectWorkspaceStorage();
        checkOwner(scope);
        protection = answer;
        await reload();
        if (answer === "error")
          throw new Error("The browser could not confirm storage protection.");
      },
    };
  }

  let model = blank(null);

  function switchScope(next: string | null) {
    if (owner === next) return;
    owner = next;
    generation++;
    scopeRevision++;
    namespace = null;
    protection = "unknown";
    clearTimeout(deadlineTimer);
    model = blank(next);
  }

  function snapshot() {
    // A render caused by session rotation must never reuse the prior owner's search projection.
    switchScope(currentOwner());
    return model;
  }

  async function reload() {
    const scope = currentOwner(true);
    switchScope(scope);
    const ticket = ++generation;
    const active = () => generation === ticket && scope === currentOwner();
    announce();
    try {
      if (!scope) {
        if (active()) model = { ...blank(scope), status: "blocked" };
        return;
      }
      namespace ??= localTabNamespace(scope);
      const ownerKey = await namespace;
      const check = () => {
        checkOwner(scope);
        if (generation !== ticket) throw new Error("History was updated.");
      };
      const blocked = (await history.repository.status()) === "blocked";
      const readOriginal = () => readLegacyWorkspace(services, scope, protection, check);
      const value = blocked
        ? await readOriginal().catch(() => null)
        : await readWorkspace(services, scope, protection, check).catch(async (error: unknown) => {
            check();
            const original = await readOriginal();
            if (original === null) throw error;
            return original;
          });
      if (!active()) return;
      if (!value) {
        model = { ...blank(scope), status: "blocked" };
        return;
      }
      model = { ...model, ...value, ownerKey, status: "ready", error: null };
      clearTimeout(deadlineTimer);
      if (value.pendingUndo) {
        deadlineTimer = setTimeout(
          () => {
            void reload();
          },
          Math.max(0, value.pendingUndo.expiresAt - Date.now()) + 1,
        );
      }
    } catch {
      if (active())
        model = {
          ...blank(scope),
          status: "error",
          error: "History could not be read. Try reopening it.",
        };
    } finally {
      if (active()) announce();
    }
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    const refresh = () => {
      void reload();
    };
    const onStorage = (event: StorageEvent) => {
      if (
        !event.key ||
        event.key === "km-auth" ||
        event.key === "km-history-device-profile-v1" ||
        event.key === "km-transcript-local-guest-v1"
      )
        refresh();
    };
    const cleanups = [
      history.repository.subscribe((change) => {
        if (change.kind === "cleared" || change.kind === "meeting-deleted") {
          // Drop old snippets immediately, including when another tab issued the delete.
          // Keep the UI instance while the authoritative snapshot is being re-read.
          model = { ...model, status: "loading", entries: [], pendingUndo: null };
        }
        lastNotice = reload();
      }),
      services.recordings.library.subscribe(refresh),
      services.session.subscribe(refresh),
    ];
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    refresh();
    return () => {
      for (const clean of cleanups) clean();
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("focus", refresh);
      listeners.delete(listener);
      clearTimeout(deadlineTimer);
      generation++;
    };
  }
  return { snapshot, subscribe };
}
