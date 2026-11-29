import { useMemo, useSyncExternalStore } from "react";
import type { LocalTranscriptServices } from "../../../guest-meeting/local-transcript-services";
import { chronological, speakerLabel } from "./transcript-rows";
import "./transcript.css";

export function MeetingCaptions({ services }: { readonly services: LocalTranscriptServices }) {
  const view = useSyncExternalStore(services.subscribe, services.getSnapshot, services.getSnapshot);
  const latestFinals = useMemo(() => {
    if (view.state !== "capturing") return [];
    return view.lines
      .filter((line) => !line.gap && line.id >= view.captionStartId)
      .sort(chronological)
      .slice(-2);
  }, [view.lines, view.state, view.captionStartId]);
  if (!view.localCaptureSupported || view.state !== "capturing") return null;
  const partialIds = new Set(view.provisionalLines.map((line) => line.id));
  const latest = [...latestFinals, ...view.provisionalLines].sort(chronological).slice(-2);
  if (latest.length === 0) return null;
  return (
    <section aria-label="Captions" className="km-meeting-captions">
      {latest.map((line) => (
        <p key={line.id} data-provisional={partialIds.has(line.id) || undefined}>
          <strong>{speakerLabel(line)}</strong> {line.text}
        </p>
      ))}
    </section>
  );
}
