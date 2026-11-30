import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  chromium,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { attachJson } from "./evidence.ts";
import { isVerifiedPhonePackageOrigin } from "./mr-phone-origin.ts";
import { blocked } from "./release-env.ts";

interface PhoneCase {
  scenario: "H-16" | "MR-5" | "MR-9";
  control: boolean;
}

type PhoneStep =
  | "package navigation"
  | "meeting join"
  | "meeting UI"
  | "keyboard and chat"
  | "consent"
  | "History"
  | "UI evidence";

interface Handset {
  page: Page;
  context: BrowserContext;
  model: string;
  os: string;
  browser: string;
  baseURL: string;
  mark: (step: PhoneStep) => void;
}

interface PhoneTransport {
  serial: string;
  transportId: string;
  loopbackCdp: string;
  port: string;
  origin: string;
  model: string;
  baseURL: string;
}

function phoneTransport(desktopOrigin: string | undefined): PhoneTransport {
  const serial = process.env["MR_ANDROID_SERIAL"];
  const transportId = process.env["MR_ANDROID_USB_TRANSPORT_ID"];
  const loopbackCdp = process.env["MR_PHONE_CDP"];
  const baseURL = process.env["MR_PHONE_PACKAGE_URL"];
  const evidence = process.env["MR_B4_EVIDENCE"];
  if (
    !serial ||
    !transportId ||
    !/^[1-9]\d*$/.test(transportId) ||
    !loopbackCdp ||
    !baseURL ||
    !desktopOrigin ||
    !evidence
  ) {
    throw blocked(
      "the run-owned handset transport, secure package origin or loopback CDP is missing",
    );
  }
  const endpoint = URL.parse(loopbackCdp);
  const app = URL.parse(baseURL);
  if (
    endpoint?.protocol !== "http:" ||
    endpoint.hostname !== "127.0.0.1" ||
    !endpoint.port ||
    endpoint.href !== `${endpoint.origin}/` ||
    !app ||
    URL.parse(desktopOrigin)?.href !== app.href ||
    !isVerifiedPhonePackageOrigin(app)
  ) {
    throw blocked("unverified loopback CDP or same-run handset package receipt");
  }
  let proof: unknown;
  try {
    proof = JSON.parse(readFileSync(join(evidence, "setup", "handset-transport.json"), "utf8"));
  } catch {
    throw blocked("the same-run handset USB transport receipt is missing or unreadable");
  }
  const receipt =
    proof !== null && typeof proof === "object" ? (proof as Record<string, unknown>) : undefined;
  const model = receipt?.["model"];
  if (
    !receipt ||
    typeof model !== "string" ||
    !model ||
    receipt["usb"] !== true ||
    receipt["serial"] !== serial ||
    receipt["transportId"] !== transportId ||
    receipt["loopbackCdp"] !== loopbackCdp ||
    receipt["origin"] !== app.origin
  ) {
    throw blocked("the same-run handset USB transport receipt does not match the case binding");
  }
  return {
    serial,
    transportId,
    loopbackCdp,
    port: endpoint.port,
    origin: app.origin,
    model,
    baseURL,
  };
}

function adb(action: string, ...args: string[]): string {
  try {
    return execFileSync("adb", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 5000,
    }).trim();
  } catch {
    throw blocked(`ADB could not ${action} for the bound handset`);
  }
}

function adbRows(output: string): string[][] {
  return output.split(/\r?\n/).map((line) => line.trim().split(/\s+/));
}

function checkUsbTransport(transport: PhoneTransport): void {
  const { serial, transportId, port } = transport;
  const rows = adbRows(adb("read the USB registry", "devices", "-l")).filter(
    ([device]) => device === serial,
  );
  const [row] = rows;
  if (rows.length !== 1 || row?.[1] !== "device")
    throw blocked("the named handset is absent or unavailable in the ADB registry");
  if (
    !row.some((field) => /^usb:\S+$/.test(field)) ||
    row.filter((field) => field.startsWith("transport_id:")).join(" ") !==
      `transport_id:${transportId}`
  ) {
    throw blocked("the named handset changed transport or is no longer attached by USB");
  }
  if (adb("verify the USB transport", "-t", transportId, "get-state") !== "device")
    throw blocked("the admitted handset USB transport became unavailable");

  const forwards = adbRows(adb("read the CDP forward registry", "forward", "--list")).filter(
    ([, local]) => local === `tcp:${port}`,
  );
  const [forward] = forwards;
  if (
    forwards.length !== 1 ||
    forward?.length !== 3 ||
    forward[0] !== serial ||
    forward[2] !== "localabstract:chrome_devtools_remote"
  ) {
    throw blocked("the exact loopback CDP forward no longer belongs to the admitted handset");
  }
}

/** Use the handset attested by the packet in a fresh context for this leg only. */
export async function withPhysicalPhone(
  info: TestInfo,
  desktopOrigin: string | undefined,
  phoneCase: PhoneCase,
  use: (device: Handset) => Promise<void>,
): Promise<void> {
  let transport: PhoneTransport | undefined;
  let transportChecked = false;
  let remote: Browser | undefined;
  let context: BrowserContext | undefined;
  let stage = "verify handset";
  let closing = false;
  let browserLoss: Error | undefined;
  let failure: { error: unknown } | undefined;
  const events: { event: string; stage: string; atMs: number; detail?: string }[] = [];
  const record = (event: string, detail?: string) => {
    events.push({ event, stage, atMs: Date.now(), ...(detail === undefined ? {} : { detail }) });
  };
  const lost = (event: string) => {
    if (closing) return;
    record(event);
    browserLoss ??= new Error(`Handset ${event} during ${stage}`);
  };
  const mark = (next: PhoneStep) => {
    if (browserLoss) throw browserLoss;
    stage = next;
    record("checkpoint");
  };

  try {
    transport = phoneTransport(desktopOrigin);
    checkUsbTransport(transport);
    transportChecked = true;
    record("USB and CDP forward verified");
    const { baseURL, loopbackCdp, model, transportId } = transport;
    const prop = (name: string) =>
      adb("read Android device properties", "-t", transportId, "shell", "getprop", name);
    if (prop("ro.kernel.qemu") === "1" || prop("ro.product.model") !== model)
      throw blocked("the admitted transport does not match the physical handset model");
    const os = "Android " + prop("ro.build.version.release");
    stage = "connect CDP";
    remote = await chromium.connectOverCDP(loopbackCdp);
    remote.on("disconnected", () => lost("CDP disconnected"));
    record("CDP connected");
    stage = "create disposable context";
    const options: BrowserContextOptions = {
      baseURL,
      viewport: null,
      hasTouch: true,
      ignoreHTTPSErrors: false,
      permissions: ["camera", "microphone"],
    };
    // Playwright Test fills absent keys from Desktop Chrome. Own undefined keys
    // prevent that inheritance and are omitted by the CDP context protocol.
    Object.assign(options, {
      deviceScaleFactor: undefined,
      isMobile: undefined,
      screen: undefined,
      userAgent: undefined,
    });
    context = await remote.newContext(options);
    context.on("close", () => lost("context closed"));
    record("context created");
    stage = "open handset page";
    const page = await context.newPage();
    page.on("close", () => lost("page closed"));
    page.on("crash", () => lost("page crashed"));
    record("page opened");
    await attachJson(info, "handset.json", {
      model,
      os,
      browser: remote.version(),
    });
    stage = "prepare meeting fixture";
    await use({ page, context, model, os, browser: remote.version(), baseURL, mark });
    if (browserLoss) throw browserLoss;
    record("UI witness completed");
  } catch (error) {
    failure = { error };
    const detail =
      error instanceof Error
        ? error.message.startsWith("BLOCKED:")
          ? error.message
          : error.name
        : undefined;
    record("case stopped", detail);
  }

  if (transportChecked && transport) {
    try {
      checkUsbTransport(transport);
      record("USB and CDP forward still verified");
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "BLOCKED: handset transport unavailable";
      record("USB or CDP forward lost", detail);
      // Transport loss invalidates the witness and should not hide an earlier app assertion.
      if (!failure || browserLoss)
        failure = { error: new Error(detail, { cause: failure?.error ?? browserLoss }) };
    }
  }
  if (!failure && browserLoss) failure = { error: browserLoss };

  closing = true;
  stage = "close owned browser handles";
  for (const [name, handle] of [
    ["context", context],
    ["CDP", remote],
  ] as const) {
    if (!handle) continue;
    try {
      await handle.close();
      record(`${name} cleanup finished`);
    } catch (error) {
      record(`${name} cleanup failed`, error instanceof Error ? error.name : undefined);
      failure ??= { error };
    }
  }

  try {
    await attachJson(info, "handset-transport.json", {
      ...phoneCase,
      model: transport?.model,
      transportId: transport?.transportId,
      loopbackCdp: transport?.loopbackCdp,
      origin: transport?.origin,
      events,
    });
  } catch (error) {
    failure ??= { error };
  }
  if (failure) throw failure.error;
}
