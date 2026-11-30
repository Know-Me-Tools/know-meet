// TJ-ARCH-MOB-001 compliant
import { useEffect, useRef } from "react";
import type { GroupKey, HistoryWorkspaceModel } from "../application/workspace-model";
import { parseFragment } from "../application/workspace-navigation";

type Options = {
  readonly model: HistoryWorkspaceModel;
  readonly storageKey: string;
  setNotice(notice: string): void;
  go(fragment: string): void;
  open(key: GroupKey): void;
};

export function useWorkspaceUndo({ model, storageKey, setNotice, go, open }: Options) {
  const pending = model.pendingUndo;
  const undoTarget = useRef<GroupKey | null>(null);
  const undoRoute = useRef("");
  const receiptKey = storageKey + ":undo";
  useEffect(() => {
    if (model.status !== "ready") return;
    try {
      if (!pending) {
        sessionStorage.removeItem(receiptKey);
        return;
      }
      const route = undoRoute.current;
      if (route) sessionStorage.setItem(receiptKey, JSON.stringify({ receipt: pending.id, route }));
    } catch {
      /* Undo itself is backed by the catalog. Navigation recall is optional. */
    }
  }, [pending, model.status, receiptKey]);
  async function undo() {
    if (!pending) return;
    const original = pending.key ?? undoTarget.current;
    try {
      let previous = undoRoute.current;
      try {
        const stored: unknown = JSON.parse(sessionStorage.getItem(receiptKey) ?? "null");
        if (
          !previous &&
          typeof stored === "object" &&
          stored !== null &&
          "receipt" in stored &&
          stored.receipt === pending.id &&
          "route" in stored &&
          typeof stored.route === "string"
        )
          previous = stored.route;
      } catch {
        /* Reopen the restored group even when the old section is unknown. */
      }
      await model.undo(pending.id);
      setNotice("History restored.");
      undoRoute.current = "";
      const parsed = parseFragment(previous);
      if (parsed.key && (parsed.key === original || pending.all)) go(previous);
      else if (original) open(original);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Undo is unavailable.");
    }
  }
  function rememberDeletion(key: GroupKey | null, fragment: string) {
    undoTarget.current = key;
    undoRoute.current = fragment;
  }
  return { pending, rememberDeletion, undo };
}
