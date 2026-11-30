// TJ-ARCH-MOB-001 compliant
import type { PGliteWorker } from "@electric-sql/pglite/worker";

const failureType = "know-meet-storage-startup-failed";

/** Runs inside the dedicated worker. An IndexedDB handler can raise a native
 * quota error outside PGlite's initialization promise, leaving tab RPCs pending. */
export async function runStorageWorker(start: () => Promise<void>): Promise<void> {
  let reported = false;
  function fail(reason: unknown) {
    if (reported) return;
    reported = true;
    const error =
      reason instanceof Error || reason instanceof DOMException
        ? reason
        : new Error("Local storage could not start");
    self.postMessage({ type: failureType, name: error.name, message: error.message });
    self.close();
  }
  function quotaFailure(event: Event, reason: unknown) {
    if (
      (reason instanceof DOMException || reason instanceof Error) &&
      reason.name === "QuotaExceededError"
    ) {
      event.preventDefault();
      fail(reason);
    }
  }
  const onError = (event: ErrorEvent) => quotaFailure(event, event.error);
  const onRejection = (event: PromiseRejectionEvent) => quotaFailure(event, event.reason);
  self.addEventListener("error", onError);
  self.addEventListener("unhandledrejection", onRejection);
  try {
    await start();
  } catch (error) {
    fail(error);
  } finally {
    self.removeEventListener("error", onError);
    self.removeEventListener("unhandledrejection", onRejection);
  }
}

/** PGliteWorker.create initializes its tab channels before its elected leader
 * opens IndexedDB. waitReady resolves when that leader acknowledges the tab. */
export async function awaitStorageLeader(
  worker: Worker,
  client: PGliteWorker,
  deadline?: Promise<never>,
) {
  let rejectStartup!: (error: Error) => void;
  const failure = new Promise<never>((_, reject) => {
    rejectStartup = reject;
  });
  const onError = (event: ErrorEvent) =>
    rejectStartup(new Error(event.message || "Local storage worker failed to start"));
  const onMessage = (event: MessageEvent<{ type?: string; name?: string; message?: string }>) => {
    if (event.data?.type !== failureType) return;
    const error = new Error(event.data.message);
    error.name = event.data.name ?? "Error";
    rejectStartup(error);
  };
  worker.addEventListener("error", onError);
  worker.addEventListener("message", onMessage);
  try {
    await Promise.race(
      deadline ? [client.waitReady, failure, deadline] : [client.waitReady, failure],
    );
  } catch (error) {
    // PGlite owns both tab channels and its close lock. A worker termination
    // alone leaves the tab client waiting for a leader that already exited.
    await client.close();
    throw error;
  } finally {
    worker.removeEventListener("error", onError);
    worker.removeEventListener("message", onMessage);
  }
}
