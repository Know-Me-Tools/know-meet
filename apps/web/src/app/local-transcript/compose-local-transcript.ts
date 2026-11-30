import type { MeetingCaptureClock, SavedTranscriptLine } from "@know-meet/domain";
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
import type { HistoryServices } from "../history/history-services";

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

export function composeLocalTranscript(
  canUseGuestStorage: () => boolean,
  history: HistoryServices,
  getClock: () => MeetingCaptureClock | null,
) {
  const profile = REVIEWED_SPEECH_PROFILE;
  const listeners = new Set<() => void>();
  const store = createLocalTranscriptStore();
  // The current hosted product has guest profiles, not authenticated account
  // identities. Never bind storage to a display name or mock sign-in metadata.
  function guestOwner(create: boolean): string | null {
    if (!canUseGuestStorage())
      throw new Error("Transcript storage is not available for this session");
    return history.owner(create);
  }
  const readableOwner = (owner: string) => {
    if (guestOwner(false) !== owner) throw new Error("Transcript scope changed");
  };
  let view = empty;
  let sequence = 0;
  const previewIds = new Map<string, number>();
  const retainedIds = new Set<number>();
  const excludedIds = new Set<number>();
  let draftVersion = 0;
  let savedVersion: number | null = null;
  type SaveGrant = { readonly owner: string; readonly epochId: string };
  let grant: SaveGrant | null = null;
  let requestedGrant: SaveGrant | null = null;
  let transcriptId: string | null = null;
  let saveAttempt: string | null = null;
  let activeRetention: "ephemeral" | "may-save-locally" = "ephemeral";
  let latestRequest: symbol | null = null;
  let controller: ReturnType<typeof composeBrowserLocalSpeech> | null = null;
  let release: (() => void) | null = null;
  let preparation: AbortController | null = null;
  let observedPort: LiveKitLocalSpeechRoomPort | null = null;
  let attempted = false;
  let observation: {
    epoch: string;
    transportEpoch: string;
    owner: string;
    occurrence: string;
  } | null = null;

  const draftStatus = () =>
    savedVersion === null ? "unsaved" : savedVersion === draftVersion ? "saved" : "changed";

  function resetDraft() {
    draftVersion = 0;
    savedVersion = null;
    retainedIds.clear();
    excludedIds.clear();
  }

  function startObservation(clock: MeetingCaptureClock | null) {
    observation = null;
    if (!clock || attempted) return;
    const transportEpoch = observedPort?.snapshot()?.roster.roomEpoch;
    if (!transportEpoch) return;
    try {
      const owner = guestOwner(true);
      if (owner)
        observation = {
          epoch: clock.epochId,
          transportEpoch,
          owner,
          occurrence: clock.occurrenceId,
        };
    } catch {
      /* Without local owner evidence, leave observation unknown. */
    }
  }

  function neverObserved(id: string) {
    const witness = observation;
    observation = null;
    if (
      !witness ||
      attempted ||
      witness.occurrence !== id ||
      getClock()?.epochId !== witness.epoch ||
      observedPort?.snapshot()?.roster.roomEpoch !== witness.transportEpoch
    )
      return null;
    try {
      return guestOwner(false) === witness.owner ? witness.owner : null;
    } catch {
      return null;
    }
  }

  const set = (patch: Partial<LocalTranscriptView>) => {
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  };
  const append = (line: LocalTranscriptLine, keep: boolean, settledPreview?: number) => {
    if (keep) retainedIds.add(line.id);
    const old = view.lines;
    const evicted = old.length === MAX_LINES ? old[0] : undefined;
    const removed = evicted ? retainedIds.delete(evicted.id) : false;
    const wasExcluded = evicted ? excludedIds.delete(evicted.id) : false;
    if (keep || (removed && !wasExcluded)) draftVersion++;
    const lines = [...old.slice(1 - MAX_LINES), line];
    const canKeep =
      (keep && !line.gap) ||
      (view.canKeep &&
        (old.length < MAX_LINES || lines.some((item) => !item.gap && retainedIds.has(item.id))));
    set({
      lines,
      provisionalLines:
        settledPreview === undefined
          ? view.provisionalLines
          : view.provisionalLines.filter((item) => item.id !== settledPreview),
      omittedLines: view.omittedLines || old.length === MAX_LINES,
      canKeep,
      saveStatus:
        view.saveStatus === "saving" || view.saveStatus === "unconfirmed"
          ? view.saveStatus
          : draftStatus(),
    });
  };

  const attach = (port: LiveKitLocalSpeechRoomPort | null) => {
    observation = null;
    attempted = false;
    observedPort = port;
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
    grant = null;
    requestedGrant = null;
    resetDraft();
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
        ...(segment.timing ? { timing: segment.timing } : {}),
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
      getClock,
      meetingTimeMs: () => performance.now() - (getClock()?.originMs ?? roomOpenedAt),
      stateChanged: (state) => {
        if (state === "waiting-for-consent") {
          const continuing =
            grant !== null &&
            requestedGrant !== null &&
            grant.owner === requestedGrant.owner &&
            grant.epochId === requestedGrant.epochId;
          grant = requestedGrant;
          previewIds.clear();
          if (!continuing) {
            transcriptId = grant ? crypto.randomUUID() : null;
            resetDraft();
          }
          set({
            state,
            captionStartId: sequence + 1,
            provisionalLines: [],
            ...(continuing ? {} : { canKeep: false, saveStatus: "unsaved" }),
          });
        } else if (state !== "capturing" && state !== "waiting-for-audio") {
          previewIds.clear();
          set({ state, provisionalLines: [] });
        } else set({ state });
      },
      peersChanged: (peers) => {
        if (peers.length) attempted = true;
        set({ peers });
      },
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
            grant?.epochId === getClock()?.epochId &&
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
            activeRetention === "may-save-locally" &&
              grant?.epochId === getClock()?.epochId &&
              transcriptId !== null,
          ),
        unavailable: () => set({ state: "unavailable" }),
      },
    });
    release = port.subscribe((room) => {
      if (observation && room?.roster.roomEpoch !== observation.transportEpoch) observation = null;
      set({
        roomReady: room !== null,
        roomSupportsConsent: room?.roster.canAskEveryone === true,
      });
    });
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
      let nextGrant: SaveGrant | null = null;
      if (retention === "may-save-locally") {
        const clock = getClock();
        try {
          const owner = guestOwner(true);
          if (!owner || !clock) return false;
          nextGrant = { owner, epochId: clock.epochId };
        } catch {
          return false;
        }
      }
      attempted = true;
      const attempt = Symbol();
      latestRequest = attempt;
      const prior = activeRetention;
      requestedGrant = nextGrant;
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
    includedInSave(lineId) {
      return retainedIds.has(lineId) ? !excludedIds.has(lineId) : null;
    },
    selectForSave(lineId, included) {
      if (
        activeRetention !== "may-save-locally" ||
        !grant ||
        grant.epochId !== getClock()?.epochId ||
        !retainedIds.has(lineId) ||
        !view.lines.some((line) => line.id === lineId && !line.gap) ||
        included === !excludedIds.has(lineId)
      )
        return;
      try {
        readableOwner(grant.owner);
      } catch {
        return;
      }
      if (included) excludedIds.delete(lineId);
      else excludedIds.add(lineId);
      draftVersion++;
      set({ saveStatus: view.saveStatus === "saving" ? "saving" : draftStatus() });
    },
    async save() {
      const id = transcriptId;
      const clock = getClock();
      if (
        id === null ||
        saveAttempt !== null ||
        !view.canKeep ||
        activeRetention !== "may-save-locally" ||
        !grant ||
        !clock ||
        clock.epochId !== grant.epochId
      )
        return;
      const { owner } = grant;
      const savingVersion = draftVersion;
      const snapshot = view.lines;
      const lines: SavedTranscriptLine[] = snapshot
        .filter((line) => retainedIds.has(line.id) && !excludedIds.has(line.id))
        .map(({ id, startMs, endMs, text, gap, speaker, timing }) => ({
          id,
          startMs,
          endMs,
          text,
          gap,
          speaker,
          ...(timing ? { timing } : {}),
        }));
      if (!lines.some((line) => !line.gap)) return;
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
        readableOwner(owner);
        await history.transcripts.save(
          owner,
          {
            id,
            label: "Meeting transcript",
            savedAt: new Date().toISOString(),
            incomplete,
            occurrenceId: clock.occurrenceId,
            epochId: clock.epochId,
            revision: 1,
            provenance: "local-save",
          },
          lines,
        );
        readableOwner(owner);
        if (transcriptId === id) {
          savedVersion = savingVersion;
          set({ saveStatus: draftStatus() });
        }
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
        const result = (await history.transcripts.list(owner)).entries;
        readableOwner(owner);
        return result;
      },
      async open(id) {
        const owner = guestOwner(false);
        if (owner === null) return [];
        const result = await history.transcripts.lines(owner, id);
        readableOwner(owner);
        return result;
      },
      async search(id, query) {
        const owner = guestOwner(false);
        if (owner === null) return [];
        const result = await history.transcripts.search(owner, id, query);
        readableOwner(owner);
        return result;
      },
      async remove(id) {
        const owner = guestOwner(false);
        if (owner === null) throw new Error("Local transcript is not present");
        await history.transcripts.remove(owner, id);
        readableOwner(owner);
      },
    },
  };
  return { services, attach, startObservation, neverObserved };
}
