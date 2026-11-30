import type { LocalTranscriptLine } from "@know-meet/domain";
import { createLiveTranscriptSearch } from "./live-transcript-search";
import { openTranscriptDatabase } from "./transcript-database";

function openLiveSearch() {
  const lifetime = new AbortController();
  const connection = openTranscriptDatabase("memory");
  const index = connection.then(({ db }) => createLiveTranscriptSearch(db, lifetime));
  return { connection, index, lifetime };
}

export function createLocalTranscriptStore() {
  let liveSearch: ReturnType<typeof openLiveSearch> | null = null;
  const resetLiveSearch = () => {
    const prior = liveSearch;
    liveSearch = null;
    if (prior === null) return;
    prior.lifetime.abort();
    void prior.connection.then((connection) => connection.close()).catch(() => undefined);
  };

  return {
    resetLiveSearch,
    async searchLive(lines: readonly LocalTranscriptLine[], query: string) {
      if (!lines.length || !query.trim()) return [];
      liveSearch ??= openLiveSearch();
      const attempt = liveSearch;
      try {
        const search = await attempt.index;
        if (liveSearch !== attempt) return [];
        const hits = await search(lines, query);
        return liveSearch === attempt ? hits : [];
      } catch (error) {
        if (liveSearch === attempt) resetLiveSearch();
        throw error;
      }
    },
  };
}
