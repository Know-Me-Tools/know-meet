// TJ-ARCH-MOB-001 compliant
import {
  createCapabilityCatalog,
  createNoteDraftStore,
  createNoteFeed,
  createThemeStore,
} from "@know-meet/application";
import { registerHistoryEntities } from "../infrastructure/entities/register-history-entities";
import { registerNoteEntities } from "../infrastructure/entities/register-note-entities";
import { registerRecordingEntities } from "../infrastructure/entities/register-recording-entities";
import { createStaticCapabilitySource } from "../infrastructure/http/http-capability-source";
import { loadPlatformAdapters } from "../infrastructure/platform/platform-adapters";
import { createLocalStorageSession } from "../infrastructure/session/local-session";
import { createSignedOutSession } from "../infrastructure/session/signed-out-session";
import {
  createDocumentThemeApplier,
  createLocalStorageThemePreference,
  createMediaQuerySystemTheme,
  subscribeToStoredTheme,
} from "../infrastructure/theme/theme-adapters";
import type { AppServices } from "./app-services";
import { HOSTED_BUILD } from "./build-mode";
import { composeMeeting } from "./compose-meeting";
import { createWidthClassStore } from "./frame/width-class-store";
import { composeHistory } from "./history/compose-history";
import { composeRecordings } from "./recordings/compose-recordings";

/**
 * The only place adapters meet use cases. Theme is resolved and applied first,
 * before the platform adapters load, so the saved `km-meet-theme` wins before
 * React renders. Entity transports register here; nothing fetches until a
 * screen subscribes.
 */
export async function composeApp(view: Window): Promise<AppServices> {
  const theme = createThemeStore({
    preference: createLocalStorageThemePreference(view),
    system: createMediaQuerySystemTheme(view),
    applier: createDocumentThemeApplier(view.document.documentElement),
  });
  // Lives as long as the page; another tab's choice applies here (theme-behaviour.md).
  subscribeToStoredTheme(view, (next) => {
    if (next !== theme.getState().theme) theme.getState().setTheme(next);
  });
  const layout = createWidthClassStore(view);
  const platform = await loadPlatformAdapters();
  const feed = createNoteFeed(platform.notes);
  const capabilities = createCapabilityCatalog([
    createStaticCapabilitySource(),
    platform.hostCapabilities,
  ]);
  registerNoteEntities(feed, capabilities);
  // Local history opens its database on first use, not here: composing it costs nothing.
  const session = HOSTED_BUILD ? createSignedOutSession() : createLocalStorageSession(view);
  const history = composeHistory(() => session.current() === null);
  registerHistoryEntities(history.repository);
  // Recordings open their files and index on first use too (wc10).
  const recordings = composeRecordings(history);
  registerRecordingEntities(recordings.library);
  return {
    theme,
    notes: {
      createNote: (title) => feed.create(title),
      draftStore: createNoteDraftStore(),
    },
    // The hosted build has no sign-in: km-auth is never read, so it changes nothing visible.
    session,
    layout,
    meeting: composeMeeting(history, recordings, () => session.current() === null),
    history,
    recordings,
  };
}
