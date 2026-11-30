// TJ-ARCH-MOB-001 compliant
import { Link } from "@tanstack/react-router";
import type { WorkspaceEntry } from "../application/workspace-model";
export function Recordings({ entry }: { entry: WorkspaceEntry }) {
  return (
    <div className="hw-page">
      <h3>Recordings</h3>
      {!entry.clips.length ? (
        <p>
          No recording was linked to this entry. Recordings made in this browser are listed in your
          local Recordings library.
        </p>
      ) : (
        <ul className="hw-clip-list">
          {entry.clips.map((c) => (
            <li key={c.id}>
              <strong>{c.title}</strong>
              <p>
                {
                  {
                    available: "Available on this device",
                    missing: "Recording file is missing from this device",
                    pending: "Recording has not finished saving",
                    unknown: "File availability is unknown",
                  }[c.status]
                }
              </p>
              <small>
                {c.coverage === "known" && Boolean(c.spans?.length)
                  ? "Recording timing available"
                  : "Recording timing is unknown"}
              </small>
              {c.spans && c.spans.length > 0 && (
                <details>
                  <summary>Timing evidence</summary>
                  <ul>
                    {c.spans.map((span) => (
                      <li key={span.meetingStartMs + "-" + span.mediaStartMs}>
                        Meeting {span.meetingStartMs}–{span.meetingEndMs} ms · Media{" "}
                        {span.mediaStartMs}–{span.mediaEndMs} ms · Estimated uncertainty ±
                        {span.uncertaintyMs} ms
                      </li>
                    ))}
                  </ul>
                  {entry.transcripts.flatMap((t) =>
                    t.lines.flatMap((line) => {
                      const spans =
                        line.recordingIntervals?.filter((interval) => interval.clipId === c.id) ??
                        [];
                      return spans.length
                        ? [
                            <p key={line.id}>
                              {line.text} ·{" "}
                              {spans
                                .map(
                                  (span) =>
                                    `${span.startMs}–${span.endMs} ms (±${span.uncertaintyMs} ms)`,
                                )
                                .join(", ")}
                            </p>,
                          ]
                        : [];
                    }),
                  )}
                </details>
              )}
              {c.status === "available" && (
                <Link to="/recordings" hash={"recording:" + c.id} preload={false}>
                  Open in Recordings
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
