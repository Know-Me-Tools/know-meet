import type { RecordingSourceInterval } from "@know-meet/domain";

/** Local browser evidence for sources actually connected to the consent-filtered mix. */
export function observeSourceAdmissions(originMs: number) {
  const opened = new Map<string, number>();
  const intervals: RecordingSourceInterval[] = [];
  const set = (sourceKey: string, audible: boolean) => {
    const since = opened.get(sourceKey);
    if (audible === (since !== undefined)) return;
    const time = performance.now() - originMs;
    if (audible) opened.set(sourceKey, time);
    else if (since !== undefined) {
      opened.delete(sourceKey);
      if (time > since) intervals.push({ sourceKey, startMs: since, endMs: time });
    }
  };
  return {
    set,
    finish: () => {
      for (const key of opened.keys()) set(key, false);
      return intervals;
    },
  };
}
