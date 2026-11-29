import type { LiveKitLocalSpeechRoomPort } from "@know-meet/realtime";
import { supportsLocalSpeechCapture } from "../../infrastructure/local-transcription/browser-speech-profile";
import { composeBrowserLocalSpeech } from "../../infrastructure/local-transcription/compose-browser-local-speech";
import { createLocalTranscriptStore } from "../../infrastructure/local-transcription/local-transcript-store";
import { REVIEWED_SPEECH_PROFILE } from "../../infrastructure/local-transcription/reviewed-speech-profile";
import type { SettledLocalSpeech } from "../../infrastructure/local-transcription/speech-ingress";
import type {
  LocalTranscriptLine,
  LocalTranscriptServices,
  LocalTranscriptView,
} from "../../presentation/guest-meeting/local-transcript-services";

const MAX_LINES = 4_000;
const empty: LocalTranscriptView = {
  state: "off",
  peers: [],
  roomReady: false,
  roomSupportsConsent: false,
  localCaptureSupported: false,
  lines: [],
  captionStartId: 0,
  provisionalLines: [],
  downloadedBytes: 0,
  consentProgress: [],
  withdrawalAcknowledged: null,
  omittedLines: false,
  canKeep: false,
  saveStatus: "unsaved",
};

export function composeLocalTranscript(canUseGuestStorage: () => boolean) {
  const profile = REVIEWED_SPEECH_PROFILE;
  const listeners = new Set<() => void>();
  const store = createLocalTranscriptStore();
  // The current hosted product has guest profiles, not authenticated account
  // identities. Never bind storage to a display name or mock sign-in metadata.
  const ownerKey = "km-transcript-local-guest-v1";
  function guestOwner(create: boolean): string | null {
    if (!canUseGuestStorage())
      throw new Error("Transcript storage is not available for this session");
    const present = localStorage.getItem(ownerKey);
    if (present !== null) return present;
    if (!create) return null;
    localStorage.setItem(ownerKey, crypto.randomUUID());
    return localStorage.getItem(ownerKey);
  }
  const readableOwner = (owner: string) => {
    if (guestOwner(false) !== owner) throw new Error("Transcript scope changed");
  };
  let view = empty;
  let sequence = 0;
  const previewIds = new Map<string, number>();
  const retainable = new WeakSet<LocalTranscriptLine>();
  let transcriptId: string | null = null;
  let saveAttempt: string | null = null;
  let activeRetention: "ephemeral" | "may-save-locally" = "ephemeral";
  let latestRequest: symbol | null = null;
  let controller: ReturnType<typeof composeBrowserLocalSpeech> | null = null;
  let release: (() => void) | null = null;
  let preparation: AbortController | null = null;

  const set = (patch: Partial<LocalTranscriptView>) => {
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  };
  const append = (line: LocalTranscriptLine, keep: boolean, settledPreview?: number) => {
    if (keep) retainable.add(line);
    const old = view.lines;
    const lines = [...old.slice(1 - MAX_LINES), line];
    const canKeep =
      (keep && !line.gap) ||
      (view.canKeep &&
        (old.length < MAX_LINES || lines.some((item) => !item.gap && retainable.has(item))));
    set({
      lines,
      provisionalLines:
        settledPreview === undefined
          ? view.provisionalLines
          : view.provisionalLines.filter((item) => item.id !== settledPreview),
      omittedLines: view.omittedLines || old.length === MAX_LINES,
      canKeep,
      saveStatus: view.saveStatus === "saving" ? "saving" : "unsaved",
    });
  };

  const attach = (port: LiveKitLocalSpeechRoomPort | null) => {
    preparation?.abort();
    preparation = null;
    release?.();
    release = null;
    controller?.close();
    controller = null;
    latestRequest = null;
    previewIds.clear();
    store.resetLiveSearch();
    transcriptId = null;
    activeRetention = "ephemeral";
    set({ ...empty, state: port ? "checking-device" : "off" });
    if (port === null) return;
    const roomOpenedAt = performance.now();
    const attributed = (segment: SettledLocalSpeech, id: number): LocalTranscriptLine => {
      const snapshot = port.snapshot();
      const source = segment.source;
      const observed = snapshot?.audio.find(
        (item) =>
          item.participantSessionId === source.participantSessionId &&
          item.trackInstanceId === source.trackInstanceId,
      );
      return {
        id,
        startMs: segment.startMs,
        windowStartMs: segment.windowStartMs,
        endMs: segment.endMs,
        text: segment.text,
        gap: false,
        speaker:
          observed && source.participantSessionId === snapshot?.localSessionId
            ? "You"
            : (observed?.displayName ?? null),
        speakerKey: source.participantSessionId,
      };
    };
    controller = composeBrowserLocalSpeech({
      requesterPrincipal: crypto.randomUUID(),
      port,
      meetingTimeMs: () => performance.now() - roomOpenedAt,
      stateChanged: (state) => {
        if (state === "waiting-for-consent") {
          transcriptId ??= crypto.randomUUID();
          previewIds.clear();
          set({ state, captionStartId: sequence + 1, provisionalLines: [] });
        } else if (state !== "capturing" && state !== "waiting-for-audio") {
          previewIds.clear();
          set({ state, provisionalLines: [] });
        } else set({ state });
      },
      peersChanged: (peers) => set({ peers }),
      consentProgressChanged: (consentProgress) => set({ consentProgress }),
      withdrawalAcknowledged: (name) => set({ withdrawalAcknowledged: name }),
      sink: {
        preview: (segment) => {
          const id = previewIds.get(segment.turnId) ?? ++sequence;
          previewIds.set(segment.turnId, id);
          const line = attributed(segment, id);
          const prior = view.provisionalLines.find((item) => item.id === id);
          if (prior?.text === line.text && prior.endMs === line.endMs) return;
          set({
            provisionalLines: [...view.provisionalLines.filter((item) => item.id !== id), line],
          });
        },
        clearPreview: (turnId) => {
          const id = previewIds.get(turnId);
          if (id === undefined) return;
          previewIds.delete(turnId);
          set({ provisionalLines: view.provisionalLines.filter((item) => item.id !== id) });
        },
        settle: (segment) => {
          const previewId = previewIds.get(segment.turnId);
          previewIds.delete(segment.turnId);
          const keep =
            segment.retention === "may-save-locally" &&
            activeRetention === segment.retention &&
            transcriptId !== null;
          append(attributed(segment, previewId ?? ++sequence), keep, previewId);
        },
        gap: (startMs, endMs) =>
          append(
            {
              id: ++sequence,
              startMs,
              endMs,
              text: "Some speech was not captured.",
              gap: true,
              speaker: null,
            },
            activeRetention === "may-save-locally" && transcriptId !== null,
          ),
        unavailable: () => set({ state: "unavailable" }),
      },
    });
    release = port.subscribe((room) =>
      set({
        roomReady: room !== null,
        roomSupportsConsent: room?.roster.canAskEveryone === true,
      }),
    );
    const session = controller;
    void supportsLocalSpeechCapture().then((supported) => {
      if (controller !== session || view.state !== "checking-device") return;
      set({ localCaptureSupported: supported, state: supported ? "off" : "unavailable" });
    });
  };

  const services: LocalTranscriptServices = {
    downloadBytes: profile.downloadBytes,
    getSnapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async prepare() {
      if (!view.localCaptureSupported || controller === null || preparation !== null) return false;
      const attempt = new AbortController();
      preparation = attempt;
      set({ downloadedBytes: 0 });
      try {
        return await controller.prepare({
          ...profile,
          signal: attempt.signal,
          onProgress: (downloadedBytes) => {
            if (preparation === attempt && !attempt.signal.aborted) set({ downloadedBytes });
          },
        });
      } finally {
        if (preparation === attempt) preparation = null;
      }
    },
    cancelPrepare() {
      preparation?.abort();
      controller?.cancelPrepare();
    },
    async request(retention) {
      if (controller === null || view.state !== "ready") return false;
      if (retention === "may-save-locally" && !canUseGuestStorage()) return false;
      const attempt = Symbol();
      latestRequest = attempt;
      const prior = activeRetention;
      activeRetention = retention;
      const started = await controller.request(retention);
      if (!started && latestRequest === attempt && view.state === "ready") activeRetention = prior;
      return started;
    },
    async answer(key, response) {
      set({ withdrawalAcknowledged: null });
      return (await controller?.answer(key, response)) ?? false;
    },
    cancelRequest: () => controller?.cancelRequest(),
    async resume() {
      const session = controller;
      if (!session || view.state !== "paused") return false;
      if (!(await services.prepare()) || controller !== session) return false;
      return services.request(activeRetention);
    },
    pause: () => controller?.pause(),
    canOfferRetention: canUseGuestStorage,
    searchOccurrences: (query) => store.searchLive(view.lines, query),
    async searchLive(query) {
      const hits = await store.searchLive(view.lines, query);
      return [...new Set(hits.map((hit) => hit.lineId))];
    },
    async save() {
      const id = transcriptId;
      if (id === null || saveAttempt !== null || !view.canKeep) return;
      const snapshot = view.lines;
      const lines = snapshot.filter((line) => retainable.has(line));
      const incomplete =
        view.omittedLines ||
        lines.length < snapshot.length ||
        lines.some((line) => line.gap) ||
        view.state === "unavailable" ||
        view.state === "capturing" ||
        view.state === "waiting-for-audio";
      saveAttempt = id;
      set({ saveStatus: "saving" });
      try {
        const owner = guestOwner(true);
        if (owner === null) throw new Error("Browser refused local transcript storage");
        await store.save(
          owner,
          {
            id,
            label: "Meeting transcript",
            savedAt: new Date().toISOString(),
            incomplete,
          },
          lines,
        );
        readableOwner(owner);
        if (transcriptId === id) set({ saveStatus: view.lines === snapshot ? "saved" : "unsaved" });
      } catch {
        if (transcriptId === id) set({ saveStatus: "unconfirmed" });
      } finally {
        if (saveAttempt === id) saveAttempt = null;
      }
    },
    saved: {
      async list() {
        const owner = guestOwner(false);
        if (owner === null) return [];
        const result = await store.list(owner);
        readableOwner(owner);
        return result;
      },
      async open(id) {
        const owner = guestOwner(false);
        if (owner === null) return [];
        const result = await store.readLines(owner, id);
        readableOwner(owner);
        return result;
      },
      async search(id, query) {
        const owner = guestOwner(false);
        if (owner === null) return [];
        const result = await store.searchSaved(owner, id, query);
        readableOwner(owner);
        return result;
      },
      async remove(id) {
        const owner = guestOwner(false);
        if (owner === null) throw new Error("Local transcript is not present");
        await store.remove(owner, id);
        readableOwner(owner);
      },
    },
  };
  return { services, attach };
}
