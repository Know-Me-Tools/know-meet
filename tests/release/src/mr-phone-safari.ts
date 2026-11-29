import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type TestInfo } from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { isPhysicalMeetingOrigin } from "./mr-phone-origin.ts";
import { blocked } from "./release-env.ts";
import { expectMessage, sendChat } from "./wc-chat.ts";
import type { Participant } from "./wc-room.ts";
import { AUDIENCE_EVERYONE, CHAT } from "./wc-test-ids.ts";

interface PhoneFlow {
  readonly code: string;
  readonly scenario: "MR-5" | "MR-9";
  readonly decline: boolean;
  readonly requester: Participant;
  readonly baseURL: string | undefined;
  readonly requestAndObserveConsent: () => Promise<void>;
}

export function hasSafariWitness(): boolean {
  return !!process.env["MR_IOS_DEVICE"];
}

/** Live peer and chat observations are required independently of the handset recording. */
export async function observeSafariPhone(info: TestInfo, flow: PhoneFlow) {
  const id = process.env["MR_IOS_DEVICE"];
  const rawOrigin = process.env["MR_PHONE_PACKAGE_URL"];
  if (
    !id ||
    !rawOrigin ||
    !flow.baseURL ||
    !isPhysicalMeetingOrigin(rawOrigin) ||
    new URL(flow.baseURL).origin !== new URL(rawOrigin).origin
  ) {
    throw blocked("an attached iPhone and identical trusted HTTPS origins are required");
  }
  const inventory = execFileSync("xcrun", ["xctrace", "list", "devices"], {
    timeout: 15_000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const online = inventory.match(/^== Devices ==\s*$([\s\S]*?)(?=^==|$(?![\s\S]))/m)?.[1];
  if (!online?.split("\n").some((line) => line.trim().endsWith("(" + id + ")")))
    throw blocked("the selected iPhone is absent from the attached device inventory");
  const challenge = randomUUID();
  const phoneName = "Phone " + challenge.slice(0, 8);
  const sent = challenge + "-phone";
  const reply = challenge + "-desktop";
  const action = flow.decline ? "Decline" : "Allow local transcription";
  const requiredObservations = [
    "captions unavailable",
    "sheet expansion",
    "software keyboard",
    "private reply",
    "consent with panel closed",
    "resulting permission state",
  ];
  const folder = info.outputPath("safari-witness");
  mkdirSync(folder, { recursive: true });
  const instruction = {
    scenario: flow.scenario,
    challenge,
    url: rawOrigin,
    code: flow.code,
    phoneName,
    sent,
    reply,
    action,
    requiredObservations,
    steps: [
      "Start a screen recording on the attached iPhone and open the run-owned URL in Safari.",
      "Join as the phone guest above. Enable the microphone and join the synthetic meeting.",
      "Open Transcript and show the unavailable captions status, then expand the meeting sheet.",
      "Open Chat, type the phone message with the software keyboard visible, and send it to Everyone.",
      "Show the private desktop reply on the phone, then close the panel and answer the transcription request as directed.",
      "Show the resulting state and end the recording. Copy it as safari.mov or safari.mp4 here.",
      "Write completed.json with the challenge, handset model, os and Safari browser version.",
      "The independent observer writes reviewed.json, with challenge, recordingSha256, observer and frameSeconds for the named observations.",
    ],
  };
  writeFileSync(join(folder, "instructions.json"), JSON.stringify(instruction, null, 2), {
    flag: "wx",
  });
  process.stdout.write(
    `Physical Safari evidence instructions: ${join(folder, "instructions.json")}\n`,
  );
  try {
    await flow.requester.page.getByTestId(CHAT.toggle).click();
    await flow.requester.page.getByText(sent, { exact: true }).waitFor({ timeout: 240_000 });
  } catch {
    throw blocked("the named phone did not deliver the current run's chat challenge");
  }
  await expectMessage(flow.requester.page, sent, AUDIENCE_EVERYONE, "Safari phone");
  await sendChat(flow.requester.page, reply, { privateTo: phoneName });
  await flow.requestAndObserveConsent();
  const completion = join(folder, "completed.json");
  const recording = ["safari.mov", "safari.mp4"].map((n) => join(folder, n));
  const readyFile = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  try {
    await expect
      .poll(() => readyFile(completion) > 0 && recording.some((p) => readyFile(p) > 0), {
        timeout: 150_000,
        message: "handset evidence transfer",
      })
      .toBe(true);
  } catch {
    throw blocked("the physical Safari screen recording or receipt was not transferred");
  }
  const reported = JSON.parse(readFileSync(completion, "utf8")) as Record<string, unknown>;
  if (
    reported["challenge"] !== challenge ||
    typeof reported["model"] !== "string" ||
    typeof reported["os"] !== "string" ||
    typeof reported["browser"] !== "string" ||
    !/Safari/i.test(reported["browser"])
  ) {
    throw blocked("the Safari recording receipt lacks current-run or device identity evidence");
  }
  const video = recording.find((p) => readyFile(p) > 0);
  if (!video) throw blocked("the physical recording disappeared before attachment");
  const recordingSha256 = createHash("sha256").update(readFileSync(video)).digest("hex");
  await info.attach("physical-safari-recording", {
    path: video,
    contentType: video.endsWith(".mov") ? "video/quicktime" : "video/mp4",
  });
  await attachJson(info, "physical-safari-device.json", {
    model: reported["model"],
    os: reported["os"],
    browser: reported["browser"],
    challenge,
    desktopObservedPublicChat: true,
    desktopObservedConsent: action,
    recordingSha256,
  });
  const reviewPath = join(folder, "reviewed.json");
  try {
    await expect.poll(() => readyFile(reviewPath), { timeout: 90_000 }).toBeGreaterThan(0);
  } catch {
    throw blocked("live Safari peer observed; independent handset recording review is missing");
  }
  const review = JSON.parse(readFileSync(reviewPath, "utf8")) as {
    challenge?: unknown;
    recordingSha256?: unknown;
    observer?: unknown;
    frameSeconds?: Record<string, number>;
  };
  if (
    review.challenge !== challenge ||
    review.recordingSha256 !== recordingSha256 ||
    typeof review.observer !== "string" ||
    !review.observer.trim() ||
    !requiredObservations.every((name) => {
      const frame = review.frameSeconds?.[name];
      return typeof frame === "number" && Number.isFinite(frame) && frame >= 0;
    })
  ) {
    throw blocked("Safari review is missing clip identity or required observed frames");
  }
  await attachJson(info, "physical-safari-review.json", review);
}
