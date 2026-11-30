import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import type {
	RecordingTiming,
	TranscriptCaptureTiming,
} from "../../packages/domain/src/history/recording-timing.ts";
import { attachJson } from "./src/evidence.ts";
import { verifyColdRecordingVideo } from "./src/history-cold-video.ts";
import { catalogSql } from "./src/history-catalog-sql.ts";
import { decode, matches } from "./src/history-live-decode.ts";
import { emitSpeech, type Phrase, source } from "./src/history-live-input.ts";
import {
	literal,
	type Room,
	save,
	settled,
	transcribe,
	unsafe,
	withRoom,
} from "./src/history-live-room.ts";
import { observeRecording, recordingObservations } from "./src/history-recording-observer.ts";
import { leave } from "./src/meeting-flow.ts";
import { recordedFileBytes } from "./src/rc-outcomes-browser.ts";
import { RECORDING } from "./src/wc-test-ids.ts";
import { readTaps } from "./src/wc-taps.ts";
import { blocked } from "./src/release-env.ts";
import {
	answerConsent,
	expectIndicator,
	requestRecording,
	stopRecording,
} from "./src/wc-recording.ts";

async function captureSpeech(room: Room, phrase: Phrase, info: TestInfo) {
	const { a, b, c } = room;
	const initialStarts = (await readTaps(a.page)).recorder.started;
	await requestRecording(a.page);
	for (const p of [b, c]) {
		if ((await readTaps(a.page)).recorder.started > initialStarts)
			await unsafe(
				"encoder began before every guest answered recording consent",
			);
		await answerConsent(p.page, true);
	}
	for (const p of [a, b, c])
		await expectIndicator(
			p.page,
			true,
			p.name + " observes consented recording",
		);
	const receipt = await emitSpeech(a.page, phrase, info);
	await settled(
		a.page,
		phrase === "return" ? /return the amber ledger/i : /^\s*amber ledger\b/i,
	);
	await save(a.page);
	const ended = (await a.page.getByTestId(RECORDING.control).getAttribute("data-state")) === "on"
		? await stopRecording(a.page) : null;
	await attachJson(info, "recording-" + phrase + "-events.json", {
		receipt,
		ended,
	});
	return { receipt, ended };
}

const recorded = (page: Page, id: string) =>
	catalogSql(
		page,
		"SELECT r.id,r.file_name,r.end_reason,r.timing::text FROM recording r JOIN meeting_recording_link l ON r.id=l.recording_id WHERE l.meeting_id=" +
			literal(id) +
			" ORDER BY r.started_at",
	);
async function captureRecording(room: Room, phrase: Phrase, info: TestInfo, occurrence: string) {
	const page = room.a.page;
	const previous = new Set((await recorded(page, occurrence)).map((row) => row[0]));
	const since = await page.evaluate(() => performance.now());
	try {
		const speech = await captureSpeech(room, phrase, info);
		let rows: string[][] = [];
		await expect.poll(async () => {
			rows = (await recorded(page, occurrence)).filter(([id]) => !previous.has(id));
			return rows.length === 1 && Boolean(rows[0]?.[2]);
		}, { timeout: 45_000, message: "A new clip must reach a real terminal index state" }).toBe(true);
		const clipId = rows[0]?.[0];
		if (!clipId) throw blocked("Missing terminal recording identity");
		// The index publishes the terminal row before decoding the supplementary mix.
		// Give the real background writer its original observation window on this open document.
		const deadline = Date.now() + 45_000;
		while (rows[0]?.[2] === "stopped" && Date.now() < deadline) {
			const timing = rows[0][3];
			if (timing && JSON.parse(timing)?.evidence === "decoded-mix-correlation") {
				const { diagnostics } = await recordingObservations(page, since);
				if (diagnostics.some(({ detail }) => detail.clipId === clipId && detail.kind === "timing-index")) break;
			}
			await new Promise((resolve) => setTimeout(resolve, 300));
			rows = (await recorded(page, occurrence)).filter(([id]) => id === clipId);
		}
		const observation = await recordingObservations(page, since);
		const frames = await page.evaluate((start) =>
			window.__historyLive.frames.filter((frame) => frame.at >= start), since);
		return { ...speech, clipId, observation, frames, beforeRequest: since, phrase, openTiming: rows[0]?.[3] };
	} finally {
		const [observed, terminal] = await Promise.allSettled([
			recordingObservations(page, since),
			recorded(page, occurrence).then((rows) => rows.filter(([id]) => !previous.has(id))),
		]);
		await attachJson(info, "recording-" + phrase + "-finalization.json", {
			observation: observed.status === "fulfilled" ? observed.value : String(observed.reason),
			rows: terminal.status === "fulfilled" ? terminal.value : String(terminal.reason),
		});
	}
}

async function decodeColdClip(page: Page, row: string[], phrase: Phrase, info: TestInfo) {
	const [clipId, file, endReason, timing] = row;
	if (!file) throw blocked("Missing cold OPFS file name");
	const bytes = Buffer.from(await recordedFileBytes(page, file));
	const path = info.outputPath(phrase + "-finalized.webm");
	await writeFile(path, bytes);
	const identity = { clipId, endReason, timing, bytes: bytes.length,
		opfsSha256: createHash("sha256").update(bytes).digest("hex") };
	await attachJson(info, phrase + "-cold-opfs.json", identity);
	const decoded = decode(path, source(phrase).reference);
	await attachJson(info, phrase + "-cold-decode.json", { ...identity, decoded });
	return { bytes, decoded };
}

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
	const line = segments.find((r) => words.test(r[0]));
	expect(
		line,
		"a retained real ASR line must carry the spoken marker",
	).toBeDefined();
	if (!line?.[1])
		throw Error("The retained marker lacks transcript timing");
	const segment: TranscriptCaptureTiming = JSON.parse(line[1]);
	const [id, file, reason, timing] = row;
	const { bytes, decoded } = media;
	await attachJson(info, phrase === "return" ? "independent-audio.json" : "amber-independent-audio.json", {
		decoded,
		clip: id,
		reason,
		opfsSha256: createHash("sha256").update(bytes).digest("hex"),
		receipt,
		admission,
		segment,
	});
	if (!timing)
		throw Error(
			"Supported continuous capture produced no recording timing",
		);
	const clip: RecordingTiming = JSON.parse(timing);
	expect(clip.evidence).toBe("decoded-mix-correlation");
	expect(JSON.parse(capture.openTiming ?? "null"), "cold timing equals the committed open-document row").toEqual(clip);
	const events = capture.observation.diagnostics.filter(({ detail }) => detail.clipId === id);
	if (!id) throw blocked("missing the exact cold-decoded clip identity");
	const indexed = events.find(({ detail }) => detail.kind === "indexed")?.detail;
	await verifyColdRecordingVideo(info.outputPath(phrase + "-finalized.webm"), id, indexed, info);
	expect(events.map(({ detail }) => detail)).toEqual(expect.arrayContaining([
		expect.objectContaining({ kind: "timing-alignment", stage: "aligned" }),
		expect.objectContaining({ kind: "timing-index", updated: true }),
	]));
	expect(clip.clipId).toBe(id);
	expect(segment.occurrenceId).toBe(admission.id);
	expect(clip.occurrenceId).toBe(admission.id);
	expect(clip.epochId).toBe(admission.epoch);
	expect(segment.epochId).toBe(admission.epoch);
	expect(clip.admittedMs).toBeGreaterThanOrEqual(
		beforeRequest - admission.originMs - 2,
	);
	expect(clip.cutoffMs).toBeGreaterThan(clip.admittedMs);
	// This build emits an acknowledged 80 ms frame, rather than a whole ASR
	// window. Witness each native interval from one worklet and require exact
	// continuous sample coverage and the original admitted marker energy.
	const worklets = new Set(receipt.map((frame) => frame.node));
	const admitted = [...worklets].map((node) => receipt.filter((frame) =>
		frame.node === node &&
		frame.rate === segment.sampleRate &&
		frame.offset >= segment.sourceStartSample &&
		frame.offset + frame.count <= segment.sourceEndSample,
	)).filter((run) => {
		const first = run[0];
		const last = run.at(-1);
		return first?.offset === segment.sourceStartSample &&
			last !== undefined && last.offset + last.count === segment.sourceEndSample &&
			run.every((frame, index) => {
				const previous = run[index - 1];
				return frame.count > 0 && (!previous || previous.offset + previous.count === frame.offset);
			}) &&
			run.some((frame) => frame.amplitude > 0.009);
	});
	const [frames] = admitted;
	expect(admitted, "one native worklet delivered the entire marked ASR sample window").toHaveLength(1);
	if (!frames) throw blocked("absent contiguous marker sample admission");
	const windowMs =
		(1000 * (segment.sourceEndSample - segment.sourceStartSample)) / segment.sampleRate;
	expect(segment.decoderStartMs).toBeGreaterThanOrEqual(0);
	expect(segment.decoderEndMs).toBeLessThanOrEqual(windowMs);
	expect(segment.decoderResolutionMs).toBe(20);
	expect(segment.startMs).toBeCloseTo(
		segment.chunkStartMs + segment.decoderStartMs,
		3,
	);
	expect(segment.endMs).toBeCloseTo(
		segment.chunkStartMs + segment.decoderEndMs,
		3,
	);
	expect(segment.uncertaintyMs).toBeGreaterThanOrEqual(
		Math.max(...frames.map((frame) => (1000 * frame.quantum) / frame.rate)) +
			segment.decoderResolutionMs,
	);
	const left = segment.startMs - segment.uncertaintyMs,
		right = segment.endMs + segment.uncertaintyMs;
	const span = clip.spans.find(
		(s) => s.meetingStartMs <= left && s.meetingEndMs >= right,
	);
	expect(
		span,
		"finite continuous coverage spans the marked segment",
	).toBeDefined();
	if (!span)
		throw Error("No continuous recording span for the marked segment");
	expect(
		clip.sourceIntervals.some(
			(s) =>
				s.sourceKey === segment.sourceKey &&
				s.startMs <= left &&
				s.endMs >= right,
		),
	).toBe(true);
	for (const endpoint of [
		span.meetingStartMs, span.meetingEndMs, span.mediaStartMs, span.mediaEndMs,
		span.uncertaintyMs, segment.uncertaintyMs,
	]) expect(Number.isFinite(endpoint)).toBe(true);
	expect(span.meetingStartMs).toBeGreaterThanOrEqual(clip.admittedMs);
	expect(span.meetingEndMs).toBeLessThanOrEqual(clip.cutoffMs);
	expect(clip.firstAudioPtsMs).not.toBeNull();
	expect(
		Math.abs(Number(clip.firstAudioPtsMs) - decoded.firstPtsMs),
	).toBeLessThanOrEqual(decoded.resolutionMs);
	expect(clip.witness?.meetingMs.length).toBeGreaterThanOrEqual(2);
	expect(span.uncertaintyMs).toBeGreaterThanOrEqual(
		Math.abs(clip.witness?.residualMs ?? NaN),
	);
	const offset = span.mediaStartMs - span.meetingStartMs;
	const mapping = {
		start: segment.startMs + offset,
		end: segment.endMs + offset,
		error: span.uncertaintyMs + segment.uncertaintyMs,
	};
	const original = source(phrase);
	const startInEpoch =
		speech.before + speech.scheduledDelayMs - admission.originMs;
	const sourceTimes = original.reference.intervals.map(
		([start, end]) => ({
			start: startInEpoch + (1000 * start) / original.rate,
			end: startInEpoch + (1000 * end) / original.rate,
		}),
	);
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
	await attachJson(info, phrase === "return" ? "timing-comparison.json" : "amber-timing-comparison.json", {
		clip,
		segment,
		speech,
		frames,
		mapping,
		decoded,
		sourceTimes,
		residualDefinition:
			"mapped minus independently decoded endpoint, in milliseconds",
		signedStartResidualMs: mapping.start - marker.start,
		signedEndResidualMs: mapping.end - marker.end,
	});
	expect(
		matches(mapping, decoded.observed),
		"mapped retained segment includes the recorded pulse and excludes both guards",
	).toBe(true);
	const details = pane
		.locator("li")
		.filter({ has: page.locator(`a[href$="${id}"]`) });
	await details.locator("summary").click();
	await expect(
		details.getByText(words),
	).toContainText(mapping.start + "–" + mapping.end);
	return { id, file, bytes, decoded, clip, segment, span, mapping };
}

for (const control of [false, true]) {
	test(
		"H-13 " +
			(control
				? "guard, cutoff and unknown anchors reject a timing claim"
				: "settled source samples map into independently decoded clips"),
		{
			tag: [
				control ? "@history-control" : "@history-workspace",
				"@packaged-only",
			],
		},
		async ({ baseURL }, info) => {
			test.setTimeout(900_000);
			await withRoom(baseURL, info, async (room) => {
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
				const decodes = await Promise.allSettled(clips.map((row, index) =>
					decodeColdClip(page, row, index === 0 ? "return" : "amber", info)));
				for (const result of decodes) if (result.status === "rejected") throw result.reason;
				for (const [index, item] of captures.entries()) {
					const row = clips[index];
					expect(row?.[0]).toBe(item.clipId);
					expect(row?.[2], "the independently reopened clip finalized successfully").toBe("stopped");
					expect(item.ended, "normal Stop remained available").not.toBeNull();
					const { encoders, connections, microphones } = item.observation;
					const mixed = microphones.some(({ requested, selected, track }) =>
						typeof requested === "string" && requested === selected && track
						&& item.receipt.tracks.includes(track)
						&& connections.some((c) => c.gain > 0 && c.sourceTracks.includes(track)
							&& encoders.some((e) => e.tracks.some((t) => c.destinationTracks.includes(t)))));
					expect(mixed, "the reacquired synthetic track was connected to this native encoder's mix").toBe(true);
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
					if (result?.status !== "fulfilled") throw blocked("Missing finalized decode for " + item.clipId);
					try {
						comparisons.push(await compareClip(page, pane, segments, clips[index], item, admission, result.value, info));
					} catch (error) {
						comparisonErrors.push(error);
					}
				}
				if (comparisonErrors.length === 1) throw comparisonErrors[0];
				if (comparisonErrors.length) throw new AggregateError(comparisonErrors, "Clip-specific timing comparisons failed");
				const [firstComparison, second] = comparisons;
				if (!firstComparison) throw blocked("Missing first clip comparison");
				const { id, file, bytes, decoded, clip, segment, span, mapping } = firstComparison;
				if (!control) {
					if (!second) throw blocked("Missing second clip comparison");
					expect(second.clip.admittedMs).toBeGreaterThan(clip.cutoffMs);
					await attachJson(info, "second-clip.json", { secondTiming: second.clip, secondDecoded: second.decoded });
					return;
				}
				const shiftedBy = decoded.observed[0].start - mapping.start;
				const shifted = { ...mapping, start: mapping.start + shiftedBy, end: mapping.end + shiftedBy };
				const shiftedAccepted = matches(shifted, decoded.observed);
				await attachJson(info, "timing-shifted-control.json", {
					clipId: id, original: mapping, shifted, shiftedBy, decodedMarkers: decoded.observed, shiftedAccepted,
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
							(variant
								? literal(JSON.stringify(variant)) + "::jsonb"
								: "NULL") +
							" WHERE id=" +
							literal(id) + " RETURNING id,timing::text",
					);
					expect(changed).toHaveLength(1);
					expect(changed[0][0]).toBe(id);
					expect(JSON.parse(changed[0][1] || "null")).toEqual(variant);
					const updated = await coverageUI(page);
					const challenged = updated.locator("li").filter({ has: page.locator(`a[href$="${id}"]`) });
					await expect(challenged.getByRole("link", { name: "Open in Recordings" })).toBeVisible();
					for (const summary of await challenged.locator("summary").all())
						await summary.click();
					const visiblePassage = updated.getByText(/return the amber ledger/i);
					await expect(visiblePassage, label).toHaveCount(0);
					await attachJson(info, "timing-control-" + label.replaceAll(" ", "-") + ".json", {
						clipId: id, label, variant, midpoint: middle, retainedPassageCount: await visiblePassage.count(),
					});
					if (variant === null) {
						await expect(updated).toContainText("Recording timing is unknown");
						await expect(
							updated.getByRole("link", { name: "Open in Recordings" }),
						).toBeVisible();
						const retained = Buffer.from(await recordedFileBytes(page, file));
						expect(
							retained.equals(bytes),
							"unanchored legacy playback keeps identical finalized bytes",
						).toBe(true);
						await updated
							.getByRole("link", { name: "Open in Recordings" })
							.click();
						const player = page.getByTestId(RECORDING.player);
						await expect(player).toBeVisible();
						await page.getByTestId(RECORDING.play).click();
						await expect
							.poll(() =>
								player.evaluate((el) => (el as HTMLVideoElement).currentTime),
							)
							.toBeGreaterThan(0);
					}
				}
			}, observeRecording);
		},
	);
}
