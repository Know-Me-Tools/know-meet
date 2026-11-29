import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { clock, type Render } from "./mr-speech-media.ts";
import { blocked } from "./release-env.ts";

export const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

interface Frame {
  at: number;
  received: number;
  image: Buffer;
  viewport: { width: number; height: number };
  pixels: { width: number; height: number };
}

type TimedFrame = Frame & { upper: number };
type Box = NonNullable<Render["box"]>;

function jpegSize(bytes: Buffer): Frame["pixels"] | null {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  for (let offset = 2; offset + 4 <= bytes.length; ) {
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset++];
    if (marker === undefined || marker === 0xd9 || marker === 0xda || offset + 2 > bytes.length)
      return null;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return null;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 8) return null;
      return { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  return null;
}
async function clockBounds(page: Page) {
  const before = Date.now();
  const browser = await clock(page);
  const after = Date.now();
  return { before, browser, after, low: browser - after - 2, high: browser - before + 2 };
}

// Chromium stamps frames at compositor swap. Instances record before any cue
// starts; neither the DOM observer nor OCR determines the frame timestamp.
export async function startFrames(page: Page) {
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const startClock = await clockBounds(page);
  const cdp = await page.context().newCDPSession(page);
  const frames: Frame[] = [];
  const pending = new Set<Promise<void>>();
  let badClock = 0;
  let badGeometry = 0;
  let failedAck = false;
  let collecting = true;
  cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    if (!collecting) return;
    const ack = cdp.send("Page.screencastFrameAck", { sessionId }).then(
      () => {},
      () => {
        failedAck = true;
      },
    );
    pending.add(ack);
    void ack.then(() => pending.delete(ack));
    const received = Date.now();
    const at = (metadata.timestamp ?? 0) * 1000;
    if (at > received + 50 || at < received - 2000) {
      badClock++;
      return;
    }
    const image = Buffer.from(data, "base64");
    const pixels = jpegSize(image);
    if (
      !pixels?.width ||
      !pixels.height ||
      metadata.pageScaleFactor !== 1 ||
      metadata.offsetTop !== 0 ||
      Math.abs(metadata.deviceWidth - viewport.width) > 1 ||
      Math.abs(metadata.deviceHeight - viewport.height) > 1 ||
      Math.abs((pixels.width * viewport.height) / viewport.width - pixels.height) > 2
    ) {
      badGeometry++;
      return;
    }
    frames.push({ at, received, image, viewport, pixels });
  });
  try {
    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 95,
      everyNthFrame: 1,
      maxWidth: viewport.width,
      maxHeight: viewport.height,
    });
  } catch (error) {
    await cdp.detach();
    throw blocked("Chromium compositor frames unavailable: " + String(error));
  }
  return async () => {
    // Close the evidence window so late frames cannot start acknowledgments during teardown.
    collecting = false;
    try {
      await Promise.all(pending);
      await cdp.send("Page.stopScreencast");
    } finally {
      await cdp.detach();
    }
    const endClock = await clockBounds(page);
    const low = Math.min(startClock.low, endClock.low);
    const high = Math.max(startClock.high, endClock.high);
    const stableClock =
      Math.max(startClock.low, endClock.low) <= Math.min(startClock.high, endClock.high);
    return {
      frames: stableClock
        ? frames
            .map((frame) => ({ ...frame, at: frame.at + low, upper: frame.at + high }))
            .sort((a, b) => a.at - b.at)
        : [],
      summary: {
        captured: frames.length,
        badClock,
        badGeometry,
        failedAck,
        stableClock,
        startClock,
        endClock,
        viewport,
        frameSizes: [...new Set(frames.map(({ pixels }) => `${pixels.width}×${pixels.height}`))],
        frameCommits: frames.map(({ at, received }) => ({ at, received })),
      },
    };
  };
}

function pixelBox(frame: Frame, box: Box) {
  const xScale = frame.pixels.width / frame.viewport.width;
  const yScale = frame.pixels.height / frame.viewport.height;
  const x = Math.floor(box.x * xScale);
  const y = Math.floor(box.y * yScale);
  const width = Math.ceil((box.x + box.width) * xScale) - x;
  const height = Math.ceil((box.y + box.height) * yScale) - y;
  if (
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > frame.pixels.width ||
    y + height > frame.pixels.height
  )
    return null;
  return { x, y, width, height };
}

function readWord(bytes: Buffer, { x, y, width, height }: Box) {
  const image = execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-threads",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "mjpeg",
      "-i",
      "pipe:0",
      "-vf",
      `crop=${width}:${height}:${x}:${y}:exact=1,scale=iw*3:ih*3`,
      "-frames:v",
      "1",
      "-threads",
      "1",
      "-f",
      "image2pipe",
      "-vcodec",
      "png",
      "pipe:1",
    ],
    {
      input: bytes,
      timeout: 4000,
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const ocr = execFileSync("tesseract", ["stdin", "stdout", "--psm", "6", "-l", "eng"], {
    input: image,
    encoding: "utf8",
    timeout: 4000,
    stdio: ["pipe", "pipe", "ignore"],
  });
  return { image, ocr };
}

interface PaintCandidate {
  id: string;
  frameAt: number;
  upper: number;
  cssBounds: Box;
  pixelBounds: Box;
  viewport: Frame["viewport"];
  imageSize: Frame["pixels"];
  path: string;
}

type PaintAttempt = PaintCandidate & { observed: string };
type PaintResult =
  | (PaintCandidate & { credited: true; ocr: string; attempts: PaintAttempt[] })
  | { credited: false; attempts: PaintAttempt[] };

export async function collectPaintCandidates(
  frames: TimedFrame[],
  renders: Render[],
  expected: string,
  info: TestInfo,
  key: string,
) {
  const candidates = renders.filter(
    (row) => row.partial && row.visible && row.box && words(row.word)[0] === expected,
  );
  const staged: PaintCandidate[] = [];
  const output = info.outputPath("compositor-candidates", key);
  for (const frame of frames) {
    // Retain only a frame captured while the same row was still provisional
    // and at the observed on-screen coordinates.
    const current = renders.findLast((row) => row.at <= frame.at);
    const candidate = candidates.findLast((row) => row.at === current?.at);
    if (!candidate?.box) continue;
    if (
      renders.some(
        (newer) =>
          newer.at > frame.at &&
          newer.at <= frame.upper &&
          newer.id === candidate.id &&
          (!newer.partial ||
            !newer.visible ||
            newer.word !== candidate.word ||
            newer.box?.y !== candidate.box?.y ||
            newer.box?.x !== candidate.box?.x),
      )
    )
      continue;
    const bounds = pixelBox(frame, candidate.box);
    if (!bounds) continue;
    if (staged.length === 0) await mkdir(output, { recursive: true });
    const path = join(output, `${staged.length}.jpeg`);
    await writeFile(path, frame.image);
    staged.push({
      id: candidate.id,
      frameAt: frame.at,
      upper: frame.upper,
      path,
      cssBounds: candidate.box,
      pixelBounds: bounds,
      viewport: frame.viewport,
      imageSize: frame.pixels,
    });
  }
  return staged;
}

export async function paintedWord(
  candidates: PaintCandidate[],
  expected: string,
  info: TestInfo,
  key: string,
): Promise<PaintResult> {
  const attempts: PaintAttempt[] = [];
  for (const candidate of candidates) {
    const { image, ocr } = readWord(await readFile(candidate.path), candidate.pixelBounds);
    attempts.push({ ...candidate, observed: ocr });
    if (words(ocr)[0] !== expected) {
      if (attempts.length <= 2) {
        await info.attach("uncredited-frame-" + key + "-" + attempts.length + ".png", {
          body: image,
          contentType: "image/png",
        });
      }
      continue;
    }
    await info.attach("first-word-" + key + ".png", { body: image, contentType: "image/png" });
    return {
      ...candidate,
      ocr,
      credited: true,
      attempts,
    };
  }
  return { credited: false, attempts };
}

export async function capturePaintCalibration(page: Page) {
  const button = page.getByRole("button", { name: "Pause", exact: true });
  const before = await button.boundingBox();
  const stop = await startFrames(page);
  await page.waitForTimeout(350);
  const { frames, summary } = await stop();
  const after = await button.boundingBox();
  const frame = frames[0];
  const stable =
    before &&
    after &&
    (["x", "y", "width", "height"] as const).every(
      (part) => Math.abs(before[part] - after[part]) <= 1,
    );
  const bounds = stable && before && frame ? pixelBox(frame, before) : null;
  return { frame, bounds, cssBounds: before, summary };
}

export async function verifyPaintCalibration(
  sample: Awaited<ReturnType<typeof capturePaintCalibration>>,
  info: TestInfo,
) {
  const { frame, bounds, cssBounds, summary } = sample;
  if (!frame || !bounds || !summary.stableClock || summary.failedAck) return false;
  const { image, ocr } = readWord(frame.image, bounds);
  await info.attach("mr-1-viewport-calibration.png", { body: image, contentType: "image/png" });
  await info.attach("mr-1-viewport-calibration.json", {
    body: JSON.stringify({ cssBounds, pixelBounds: bounds, imageSize: frame.pixels, ocr, summary }),
    contentType: "application/json",
  });
  const observed = words(ocr);
  return observed.includes("pause");
}
