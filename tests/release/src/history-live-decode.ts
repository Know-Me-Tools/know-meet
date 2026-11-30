import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { expect } from "@playwright/test";
import type { PhraseSource } from "./history-live-input.ts";

export interface Range {
  start: number;
  end: number;
}
export interface Interval extends Range {
  error: number;
}
const rate = 16_000;
const windowSamples = 320;

function energy(samples: Buffer, offset: number, hz: number) {
  const radians = (2 * Math.PI * hz) / rate;
  const coeff = 2 * Math.cos(radians);
  let a = 0,
    b = 0;
  for (let i = 0; i < windowSamples; i++) {
    const next = samples.readInt16LE((offset + i) * 2) / 32768 + coeff * a - b;
    b = a;
    a = next;
  }
  return (2 * Math.sqrt(Math.max(0, a * a + b * b - coeff * a * b))) / windowSamples;
}

export function decode(path: string, reference: PhraseSource) {
  const args = [
    "-v",
    "error",
    "-select_streams",
    "a:0",
    "-show_frames",
    "-show_entries",
    "frame=best_effort_timestamp_time,nb_samples",
    "-of",
    "json",
    path,
  ];
  const probe = JSON.parse(execFileSync("ffprobe", args, { encoding: "utf8" })) as {
    frames: { best_effort_timestamp_time: string; nb_samples: number }[];
  };
  expect(probe.frames.length).toBeGreaterThan(2);
  const times = probe.frames.map((f) => Number(f.best_effort_timestamp_time) * 1000);
  expect(times.every((t, i) => Number.isFinite(t) && (i === 0 || t > times[i - 1]))).toBe(true);
  const decoder = execFileSync("ffmpeg", ["-version"], {
    encoding: "utf8",
  }).split("\n")[0];
  const samples = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
      "-copyts",
      "-i",
      path,
      "-map",
      "0:a:0",
      "-af",
      "aresample=16000:async=1:first_pts=0",
      "-ac",
      "1",
      "-f",
      "s16le",
      "-",
    ],
    { maxBuffer: 80 * 1024 * 1024 },
  );
  const observed = reference.intervals.map(([left, right, hz], i) => {
    const windows: { t: number; amplitude: number }[] = [];
    for (let offset = 0; offset + windowSamples <= samples.length / 2; offset += windowSamples) {
      const a = energy(samples, offset, hz);
      const neighbors = Math.max(
        energy(samples, offset, hz - 89),
        energy(samples, offset, hz + 89),
      );
      if (a > 0.009 && a > 2.5 * neighbors)
        windows.push({ t: (offset / rate) * 1000, amplitude: a });
    }
    expect(windows.length, `decoded fixture tone ${hz} must be measurable`).toBeGreaterThan(2);
    // Select the one coherent, sustained tone; human speech can have a few isolated bins.
    const runs: (typeof windows)[] = [];
    for (const item of windows) {
      const run = runs.at(-1);
      if (!run?.length || item.t - run[run.length - 1].t > (i === 1 ? 150 : 40)) runs.push([item]);
      else run.push(item);
    }
    const expectedDuration = ((right - left) * 1000) / rate;
    const matching = runs.filter((run) => {
      const d = run[run.length - 1].t + 20 - run[0].t;
      return Math.abs(d - expectedDuration) <= Math.max(80, expectedDuration * 0.15);
    });
    expect(matching, `one distinguishable decoded signature for ${hz}`).toHaveLength(1);
    const run = matching[0];
    if (i === 1) {
      // The marker alternates strong and weak 100-ms pulses. Require actual modulation.
      const peak = Math.max(...run.map((w) => w.amplitude));
      const bins = run.filter((w) => w.amplitude > 0.58 * peak).map((w) => w.t);
      expect(bins.filter((t, k) => k && t - bins[k - 1] > 60).length).toBeGreaterThanOrEqual(2);
    }
    return { start: run[0].t, end: run[run.length - 1].t + 20, hz };
  });
  expect(observed[0].end).toBeLessThan(observed[1].start);
  expect(observed[1].end).toBeLessThan(observed[2].start);
  return {
    observed,
    decoder,
    resolutionMs: (windowSamples / rate) * 1000,
    firstPtsMs: times[0],
    lastPtsMs: times.at(-1),
    frames: times.length,
    pcmHash: createHash("sha256").update(samples).digest("hex"),
  };
}
export function matches(candidate: Interval, observed: readonly Range[]) {
  if (
    ![candidate.start, candidate.end, candidate.error].every(Number.isFinite) ||
    candidate.end <= candidate.start ||
    candidate.error < 0
  )
    return false;
  const expanded = {
    start: candidate.start - candidate.error,
    end: candidate.end + candidate.error,
  };
  const overlap = (r: Range) => expanded.start < r.end && expanded.end > r.start;
  return overlap(observed[1]) && !overlap(observed[0]) && !overlap(observed[2]);
}
