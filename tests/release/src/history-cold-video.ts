import { execFileSync, spawnSync } from "node:child_process";
import { expect, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { blocked } from "./release-env.ts";

const width = 40;
const height = 24;
const pixelDelta = 14;
const distinctFraction = 0.04;
const tailToleranceMs = 200;

interface Interval {
  first: number;
  last: number;
}
interface Finalized {
  captureMs: number;
  progress?: { earlyMs: number; laterCheckpointsMs: number[] };
  assessment: {
    check: string;
    verdict: string;
    coverage?: { audio: Interval; video: Interval; audioExpected: boolean };
  };
}

function independentTrackIntervals(path: string) {
  const probe = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=index,codec_type:packet=stream_index,pts_time:format=duration",
        "-show_packets",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
        path,
      ],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    ),
  ) as {
    format: { duration?: string };
    streams: { index: number; codec_type: string }[];
    packets: { stream_index: number; pts_time?: string }[];
  };
  function interval(type: string): Interval {
    const stream = probe.streams.find((stream) => stream.codec_type === type);
    if (!stream) throw blocked(`independent cold decode missing ${type} stream`);
    const pts = probe.packets
      .filter((p) => p.stream_index === stream.index)
      .map((p) => Number(p.pts_time));
    if (pts.length < 2 || pts.some((value) => !Number.isFinite(value)))
      throw blocked(`independent cold decode missing ${type} timestamps`);
    return { first: Math.min(...pts) * 1000, last: Math.max(...pts) * 1000 };
  }
  return {
    video: interval("video"),
    audio: interval("audio"),
    durationMs: Number(probe.format.duration) * 1000,
  };
}

function decodePrefix(path: string) {
  const decode = execFileSync("ffmpeg", ["-version"], { encoding: "utf8" }).split("\n")[0];
  // Capture each decoded frame's PTS from showinfo, independently of the
  // browser validator's callback availability or normal-stop assessment.
  const args = [
    "-nostdin",
    "-hide_banner",
    "-loglevel",
    "info",
    "-threads",
    "1",
    "-i",
    path,
    "-map",
    "0:v:0",
    "-t",
    "2.100",
    "-vf",
    "trim=duration=2.1,scale=40:24:flags=bilinear,format=rgb24,showinfo",
    "-fps_mode",
    "passthrough",
    "-threads",
    "1",
    "-f",
    "rawvideo",
    "pipe:1",
  ];
  const result = spawnSync("ffmpeg", args, { maxBuffer: 32 * 1024 * 1024, timeout: 30_000 });
  if (result.error || result.status !== 0)
    throw blocked("independent ffmpeg video decode did not complete");
  const size = width * height * 3;
  const pts = Array.from(
    result.stderr.toString().matchAll(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:\s*([\d.eE+-]+)/gu),
    (match) => 1000 * Number(match[1]),
  ).filter((ms) => ms >= 0 && ms < 2100);
  expect(result.stdout.length).toBe(pts.length * size);
  expect(pts.length).toBeGreaterThan(2);
  expect(pts.every((p, i) => i === 0 || p > (pts[i - 1] ?? -Infinity))).toBe(true);
  return {
    decoder: decode,
    frames: pts.map((ms, i) => ({ ms, rgb: result.stdout.subarray(i * size, (i + 1) * size) })),
  };
}

export async function verifyColdRecordingVideo(
  path: string,
  clipId: string,
  indexed: unknown,
  info: TestInfo,
) {
  const receipt = (indexed ?? {}) as Partial<Finalized>;
  const { captureMs, progress, assessment } = receipt;
  const coverage = assessment?.coverage;
  if (
    typeof captureMs !== "number" ||
    !Number.isFinite(captureMs) ||
    captureMs <= 0 ||
    !progress ||
    !Number.isFinite(progress.earlyMs) ||
    !progress.laterCheckpointsMs.length ||
    !coverage?.audio ||
    !coverage.video
  )
    throw blocked(`no captured source checkpoint and finalized coverage witness for ${clipId}`);

  expect(assessment?.verdict).toBe("playable");
  expect(assessment?.check).toBe("complete");
  expect(coverage.audioExpected).toBe(true);
  const track = independentTrackIntervals(path);
  const decoded = decodePrefix(path);
  const { video, audio } = coverage;
  const recordedEnd = Math.min(
    video.last,
    Number.isFinite(track.durationMs) ? track.durationMs : Infinity,
  );
  const checkpoint = (offset: number) =>
    Math.max(0, video.first, Math.min(recordedEnd - 40, recordedEnd - captureMs + offset));
  const initial = checkpoint(progress.earlyMs);
  const later = progress.laterCheckpointsMs.map(checkpoint).filter((time) => time > initial);
  const early = decoded.frames.find(({ ms }) => ms >= initial);
  if (!early || !later.length) throw blocked("invalid independent decoded frame checkpoints");
  const minimum = Math.ceil(width * height * distinctFraction);
  const compared = later.map((time) => {
    const frame = decoded.frames.find(({ ms }) => ms >= time);
    if (!frame || frame.ms <= early.ms) return { time, pts: frame?.ms, changed: 0 };
    let changed = 0;
    for (let i = 0; i < frame.rgb.length; i += 3) {
      const delta = Math.max(
        Math.abs((frame.rgb[i] ?? 0) - (early.rgb[i] ?? 0)),
        Math.abs((frame.rgb[i + 1] ?? 0) - (early.rgb[i + 1] ?? 0)),
        Math.abs((frame.rgb[i + 2] ?? 0) - (early.rgb[i + 2] ?? 0)),
      );
      if (delta >= pixelDelta) changed++;
    }
    return { time, pts: frame.ms, changed };
  });
  await attachJson(info, `${clipId}-independent-frame-progress.json`, {
    clipId,
    decoder: decoded.decoder,
    captureMs,
    track,
    progress,
    coverage,
    initial,
    initialPts: early.ms,
    compared,
    pixelDelta,
    minimum,
    tailToleranceMs,
  });
  for (const tracks of [track, { audio, video }]) {
    expect(Math.abs(tracks.audio.first - tracks.video.first)).toBeLessThanOrEqual(tailToleranceMs);
    expect(Math.abs(tracks.audio.last - tracks.video.last)).toBeLessThanOrEqual(tailToleranceMs);
    expect(tracks.video.last - tracks.video.first + tailToleranceMs).toBeGreaterThanOrEqual(
      captureMs,
    );
    expect(tracks.audio.last - tracks.audio.first + tailToleranceMs).toBeGreaterThanOrEqual(
      captureMs,
    );
  }
  expect(
    compared.some(({ changed }) => changed >= minimum),
    "independently decoded output changes by the original pixel threshold at a genuine checkpoint",
  ).toBe(true);
}
