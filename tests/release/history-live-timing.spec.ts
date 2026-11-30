import { createHash } from "node:crypto";
import { expect, type Locator, type Page, type TestInfo, test } from "@playwright/test";
import type {
  RecordingTiming,
  TranscriptCaptureTiming,
} from "../../packages/domain/src/history/recording-timing.ts";
import { attachJson } from "./src/evidence.ts";
import { catalogSql } from "./src/history-catalog-sql.ts";
import { verifyColdRecordingVideo } from "./src/history-cold-video.ts";
import { matches } from "./src/history-live-decode.ts";
import { source } from "./src/history-live-input.ts";
import { literal, type Room, transcribe, withRoom } from "./src/history-live-room.ts";
import { observeRecording } from "./src/history-recording-observer.ts";
import { captureRecording, decodeColdClip, recorded } from "./src/history-timing-capture.ts";
import { leave } from "./src/meeting-flow.ts";
import { recordedFileBytes } from "./src/rc-outcomes-browser.ts";
import { blocked } from "./src/release-env.ts";
import { RECORDING } from "./src/wc-test-ids.ts";

async function coverageUI(page: Page) {
  await page.goto("/history");
  await page.getByTestId("km-history-entry-open").first().click();
  await page.getByRole("tab", { name: "Recording", exact: true }).click();
  const pane = page.getByRole("tabpanel", { name: "Recording" });
  return pane;
}
async function compareClip(
  page: Page,
  pane: Locator,
  segments: string[][],
  row: string[],
  capture: Awaited<ReturnType<typeof captureRecording>>,
  admission: Awaited<ReturnType<Room["proof"]>>,
  media: Awaited<ReturnType<typeof decodeColdClip>>,
  info: TestInfo,
) {
  const { phrase, receipt: speech, frames: receipt, beforeRequest } = capture;
  const words = phrase === "return" ? /return the amber ledger/i : /^\s*amber ledger\b/i;
  const line = segments.find(([text]) => text !== undefined && words.test(text));
  expect(line, "a retained real ASR line must carry the spoken marker").toBeDefined();
  if (!line?.[1]) throw Error("The retained marker lacks transcript timing");
  const segment: TranscriptCaptureTiming = JSON.parse(line[1]);
  const [id, file, reason, timing] = row;
  const { bytes, decoded } = media;
  await attachJson(
    info,
    phrase === "return" ? "independent-audio.json" : "amber-independent-audio.json",
    {
      decoded,
      clip: id,
      reason,
      opfsSha256: createHash("sha256").update(bytes).digest("hex"),
      receipt,
      admission,
      segment,
    },
  );
  if (!timing) throw Error("Supported continuous capture produced no recording timing");
  const clip: RecordingTiming = JSON.parse(timing);
  expect(clip.evidence).toBe("decoded-mix-correlation");
  expect(
    JSON.parse(capture.openTiming ?? "null"),
    "cold timing equals the committed open-document row",
  ).toEqual(clip);
  const events = capture.observation.diagnostics.filter(({ detail }) => detail.clipId === id);
  if (!id) throw blocked("missing the exact cold-decoded clip identity");
  if (!file) throw blocked("missing the file name for the cold-decoded clip");
  const indexed = events.find(({ detail }) => detail.kind === "indexed")?.detail;
  await verifyColdRecordingVideo(info.outputPath(`${phrase}-finalized.webm`), id, indexed, info);
  expect(events.map(({ detail }) => detail)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: "timing-alignment", stage: "aligned" }),
      expect.objectContaining({ kind: "timing-index", updated: true }),
    ]),
  );
  expect(clip.clipId).toBe(id);
  expect(segment.occurrenceId).toBe(admission.id);
  expect(clip.occurrenceId).toBe(admission.id);
  expect(clip.epochId).toBe(admission.epoch);
  expect(segment.epochId).toBe(admission.epoch);
  expect(clip.admittedMs).toBeGreaterThanOrEqual(beforeRequest - admission.originMs - 2);
  expect(clip.cutoffMs).toBeGreaterThan(clip.admittedMs);
  // This build emits an acknowledged 80 ms frame, rather than a whole ASR
  // window. Witness each native interval from one worklet and require exact
  // continuous sample coverage and the original admitted marker energy.
  const worklets = new Set(receipt.map((frame) => frame.node));
  const admitted = [...worklets]
    .map((node) =>
      receipt.filter(
        (frame) =>
          frame.node === node &&
          frame.rate === segment.sampleRate &&
          frame.offset >= segment.sourceStartSample &&
          frame.offset + frame.count <= segment.sourceEndSample,
      ),
    )
    .filter((run) => {
      const first = run[0];
      const last = run.at(-1);
      return (
        first?.offset === segment.sourceStartSample &&
        last !== undefined &&
        last.offset + last.count === segment.sourceEndSample &&
        run.every((frame, index) => {
          const previous = run[index - 1];
          return (
            frame.count > 0 && (!previous || previous.offset + previous.count === frame.offset)
          );
        }) &&
        run.some((frame) => frame.amplitude > 0.009)
      );
    });
  const [frames] = admitted;
  expect(admitted, "one native worklet delivered the entire marked ASR sample window").toHaveLength(
    1,
  );
  if (!frames) throw blocked("absent contiguous marker sample admission");
  const windowMs =
    (1000 * (segment.sourceEndSample - segment.sourceStartSample)) / segment.sampleRate;
  expect(segment.decoderStartMs).toBeGreaterThanOrEqual(0);
  expect(segment.decoderEndMs).toBeLessThanOrEqual(windowMs);
  expect(segment.decoderResolutionMs).toBe(20);
  expect(segment.startMs).toBeCloseTo(segment.chunkStartMs + segment.decoderStartMs, 3);
  expect(segment.endMs).toBeCloseTo(segment.chunkStartMs + segment.decoderEndMs, 3);
  expect(segment.uncertaintyMs).toBeGreaterThanOrEqual(
    Math.max(...frames.map((frame) => (1000 * frame.quantum) / frame.rate)) +
      segment.decoderResolutionMs,
  );
  const left = segment.startMs - segment.uncertaintyMs,
    right = segment.endMs + segment.uncertaintyMs;
  const span = clip.spans.find((s) => s.meetingStartMs <= left && s.meetingEndMs >= right);
  expect(span, "finite continuous coverage spans the marked segment").toBeDefined();
  if (!span) throw Error("No continuous recording span for the marked segment");
  expect(
    clip.sourceIntervals.some(
      (s) => s.sourceKey === segment.sourceKey && s.startMs <= left && s.endMs >= right,
    ),
  ).toBe(true);
  for (const endpoint of [
    span.meetingStartMs,
    span.meetingEndMs,
    span.mediaStartMs,
    span.mediaEndMs,
    span.uncertaintyMs,
    segment.uncertaintyMs,
  ])
    expect(Number.isFinite(endpoint)).toBe(true);
  expect(span.meetingStartMs).toBeGreaterThanOrEqual(clip.admittedMs);
  expect(span.meetingEndMs).toBeLessThanOrEqual(clip.cutoffMs);
  expect(clip.firstAudioPtsMs).not.toBeNull();
  expect(Math.abs(Number(clip.firstAudioPtsMs) - decoded.firstPtsMs)).toBeLessThanOrEqual(
    decoded.resolutionMs,
  );
  expect(clip.witness?.meetingMs.length).toBeGreaterThanOrEqual(2);
  expect(span.uncertaintyMs).toBeGreaterThanOrEqual(Math.abs(clip.witness?.residualMs ?? NaN));
  const offset = span.mediaStartMs - span.meetingStartMs;
  const mapping = {
    start: segment.startMs + offset,
    end: segment.endMs + offset,
    error: span.uncertaintyMs + segment.uncertaintyMs,
  };
  const original = source(phrase);
  const startInEpoch = speech.before + speech.scheduledDelayMs - admission.originMs;
  const sourceTimes = original.reference.intervals.map(([start, end]) => ({
    start: startInEpoch + (1000 * start) / original.rate,
    end: startInEpoch + (1000 * end) / original.rate,
  }));
  expect(
    matches(
      {
        start: segment.startMs,
        end: segment.endMs,
        error: segment.uncertaintyMs,
      },
      sourceTimes,
    ),
    "accepted speech corresponds to the marked source in the same admission epoch",
  ).toBe(true);
  const marker = decoded.observed[1];
  await attachJson(
    info,
    phrase === "return" ? "timing-comparison.json" : "amber-timing-comparison.json",
    {
      clip,
      segment,
      speech,
      frames,
      mapping,
      decoded,
      sourceTimes,
      residualDefinition: "mapped minus independently decoded endpoint, in milliseconds",
      signedStartResidualMs: mapping.start - marker.start,
      signedEndResidualMs: mapping.end - marker.end,
    },
  );
  expect(
    matches(mapping, decoded.observed),
    "mapped retained segment includes the recorded pulse and excludes both guards",
  ).toBe(true);
  const details = pane.locator("li").filter({ has: page.locator(`a[href$="${id}"]`) });
  await details.locator("summary").click();
  await expect(details.getByText(words)).toContainText(`${mapping.start}–${mapping.end}`);
  return { id, file, bytes, decoded, clip, segment, span, mapping };
}

for (const control of [false, true]) {
  test(
    "H-13 " +
      (control
        ? "guard, cutoff and unknown anchors reject a timing claim"
        : "settled source samples map into independently decoded clips"),
    {
      tag: [control ? "@history-control" : "@history-workspace", "@packaged-only"],
    },
    async ({ baseURL }, info) => {
      test.setTimeout(900_000);
      await withRoom(
        baseURL,
        info,
        async (room) => {
          const { a, b, c } = room;
          const admission = await room.proof(a, "timing");
          await transcribe(room, true, info);
          // Independently witness elapsed meeting time before requesting the first recording.
          const beforeRequest = await a.page.evaluate(() => performance.now());
          expect(beforeRequest - admission.originMs).toBeGreaterThan(1000);
          const first = await captureRecording(room, "return", info, admission.id);
          const captures = [first];
          if (!control) captures.push(await captureRecording(room, "amber", info, admission.id));
          for (const p of [a, b, c]) await leave(p.page);
          const { page } = await room.cold(a.name);
          const pane = await coverageUI(page);
          const clips = await recorded(page, admission.id);
          expect(clips).toHaveLength(control ? 1 : 2);
          expect(new Set(clips.map((r) => r[0])).size).toBe(clips.length);
          const decodes = await Promise.allSettled(
            clips.map((row, index) =>
              decodeColdClip(page, row, index === 0 ? "return" : "amber", info),
            ),
          );
          for (const result of decodes) if (result.status === "rejected") throw result.reason;
          for (const [index, item] of captures.entries()) {
            const row = clips[index];
            expect(row?.[0]).toBe(item.clipId);
            expect(row?.[2], "the independently reopened clip finalized successfully").toBe(
              "stopped",
            );
            expect(item.ended, "normal Stop remained available").not.toBeNull();
            const { encoders, connections, microphones } = item.observation;
            const mixed = microphones.some(
              ({ requested, selected, track }) =>
                typeof requested === "string" &&
                requested === selected &&
                track &&
                item.receipt.tracks.includes(track) &&
                connections.some(
                  (c) =>
                    c.gain > 0 &&
                    c.sourceTracks.includes(track) &&
                    encoders.some((e) => e.tracks.some((t) => c.destinationTracks.includes(t))),
                ),
            );
            expect(
              mixed,
              "the reacquired synthetic track was connected to this native encoder's mix",
            ).toBe(true);
          }
          const segments = await catalogSql(
            page,
            "SELECT s.text,s.timing::text FROM history_segment s JOIN history_transcript t ON (s.owner,s.entry_id)=(t.owner,t.id) WHERE t.occurrence_id=" +
              literal(admission.id) +
              " AND NOT s.gap ORDER BY s.id",
          );
          const comparisons: Awaited<ReturnType<typeof compareClip>>[] = [];
          const comparisonErrors: unknown[] = [];
          for (const [index, item] of captures.entries()) {
            const result = decodes[index];
            const row = clips[index];
            if (!row || result?.status !== "fulfilled")
              throw blocked(`Missing finalized decode for ${item.clipId}`);
            try {
              comparisons.push(
                await compareClip(page, pane, segments, row, item, admission, result.value, info),
              );
            } catch (error) {
              comparisonErrors.push(error);
            }
          }
          if (comparisonErrors.length === 1) throw comparisonErrors[0];
          if (comparisonErrors.length)
            throw new AggregateError(comparisonErrors, "Clip-specific timing comparisons failed");
          const [firstComparison, second] = comparisons;
          if (!firstComparison) throw blocked("Missing first clip comparison");
          const { id, file, bytes, decoded, clip, segment, span, mapping } = firstComparison;
          if (!control) {
            if (!second) throw blocked("Missing second clip comparison");
            expect(second.clip.admittedMs).toBeGreaterThan(clip.cutoffMs);
            await attachJson(info, "second-clip.json", {
              secondTiming: second.clip,
              secondDecoded: second.decoded,
            });
            return;
          }
          const shiftedBy = decoded.observed[0].start - mapping.start;
          const shifted = {
            ...mapping,
            start: mapping.start + shiftedBy,
            end: mapping.end + shiftedBy,
          };
          const shiftedAccepted = matches(shifted, decoded.observed);
          await attachJson(info, "timing-shifted-control.json", {
            clipId: id,
            original: mapping,
            shifted,
            shiftedBy,
            decodedMarkers: decoded.observed,
            shiftedAccepted,
          });
          expect(shiftedAccepted).toBe(false);
          // Controlled copies of the actual clip metadata challenge the packaged reader.
          // The independent decoded bytes, input interval, and original receipt stay fixed.
          const middle = (segment.startMs + segment.endMs) / 2;
          const variants: [string, RecordingTiming | null][] = [
            [
              "source cutoff",
              {
                ...clip,
                sourceIntervals: clip.sourceIntervals.map((s) => ({
                  ...s,
                  endMs: middle,
                })),
              },
            ],
            [
              "coverage discontinuity",
              {
                ...clip,
                spans: [
                  { ...span, meetingEndMs: middle },
                  { ...span, meetingStartMs: middle + 1 },
                ],
              },
            ],
            ["epoch reset", { ...clip, epochId: "other-clock-epoch" }],
            [
              "unverified finalization",
              { ...clip, evidence: "unknown", spans: [], firstAudioPtsMs: null },
            ],
            ["legacy playable file", null],
          ];
          for (const [label, variant] of variants) {
            const changed = await catalogSql(
              page,
              "UPDATE recording SET timing=" +
                (variant ? `${literal(JSON.stringify(variant))}::jsonb` : "NULL") +
                " WHERE id=" +
                literal(id) +
                " RETURNING id,timing::text",
            );
            expect(changed).toHaveLength(1);
            const [updatedRow] = changed;
            if (!updatedRow) throw Error("Timing control did not update the selected clip");
            expect(updatedRow[0]).toBe(id);
            expect(JSON.parse(updatedRow[1] || "null")).toEqual(variant);
            const updated = await coverageUI(page);
            const challenged = updated
              .locator("li")
              .filter({ has: page.locator(`a[href$="${id}"]`) });
            await expect(
              challenged.getByRole("link", { name: "Open in Recordings" }),
            ).toBeVisible();
            for (const summary of await challenged.locator("summary").all()) await summary.click();
            const visiblePassage = updated.getByText(/return the amber ledger/i);
            await expect(visiblePassage, label).toHaveCount(0);
            await attachJson(info, `timing-control-${label.replaceAll(" ", "-")}.json`, {
              clipId: id,
              label,
              variant,
              midpoint: middle,
              retainedPassageCount: await visiblePassage.count(),
            });
            if (variant === null) {
              await expect(updated).toContainText("Recording timing is unknown");
              await expect(updated.getByRole("link", { name: "Open in Recordings" })).toBeVisible();
              const retained = Buffer.from(await recordedFileBytes(page, file));
              expect(
                retained.equals(bytes),
                "unanchored legacy playback keeps identical finalized bytes",
              ).toBe(true);
              await updated.getByRole("link", { name: "Open in Recordings" }).click();
              const player = page.getByTestId(RECORDING.player);
              await expect(player).toBeVisible();
              await page.getByTestId(RECORDING.play).click();
              await expect
                .poll(() => player.evaluate((el) => (el as HTMLVideoElement).currentTime))
                .toBeGreaterThan(0);
            }
          }
        },
        observeRecording,
      );
    },
  );
}
