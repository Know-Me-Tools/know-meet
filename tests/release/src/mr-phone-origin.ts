import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";

const TRUSTED_LAN_ORIGIN = "https://b5-lan.know-me.tools:29785";

/** The disposable browser origin is loopback unless this packet has a private phone bridge. */
export function isMeetingEvidenceOrigin(url: string | undefined): url is string {
  if (!url) return false;
  const origin = new URL(url);
  if (origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash)
    return false;
  if (origin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(origin.hostname))
    return true;
  return (
    isPhysicalMeetingOrigin(url) &&
    origin.origin === new URL(process.env["MR_PHONE_PACKAGE_URL"] ?? "about:blank").origin
  );
}

export function isPhysicalMeetingOrigin(url: string): boolean {
  const parsed = new URL(url);
  if (parsed.origin === TRUSTED_LAN_ORIGIN) return isVerifiedPhonePackageOrigin(parsed);
  return isPrivatePhysicalMeetingOrigin(parsed);
}

function isPrivateIpv4(address: string): boolean {
  return isIPv4(address) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address);
}

function isPrivatePhysicalMeetingOrigin(url: URL): boolean {
  const { protocol, hostname, username, password, pathname, search, hash } = url;
  return (
    protocol === "https:" &&
    !username &&
    !password &&
    pathname === "/" &&
    !search &&
    !hash &&
    (hostname.endsWith(".local") ||
      isPrivateIpv4(hostname) ||
      hostname === "127.0.0.1" ||
      hostname === "localhost")
  );
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function sameSha256(upstream: unknown, handset: unknown): boolean {
  return typeof upstream === "string" && /^[a-f0-9]{64}$/.test(upstream) && upstream === handset;
}

/** The running packet's handset proved normal TLS and read complete packaged bytes. */
export function isVerifiedPhonePackageOrigin(url: URL): boolean {
  const evidence = process.env["MR_B4_EVIDENCE"];
  const { href, origin } = url;
  const trustedLan = origin === TRUSTED_LAN_ORIGIN;
  if (!evidence || href !== `${origin}/` || (!trustedLan && !isPrivatePhysicalMeetingOrigin(url)))
    return false;

  try {
    const envOrigins = ["KM_RELEASE_BASE_URL", "KM_SITE_ORIGIN", "MR_PHONE_PACKAGE_URL"];
    if (
      !envOrigins.every((key) => {
        const configured = process.env[key];
        return configured !== undefined && new URL(configured).href === href;
      })
    )
      return false;

    const raw = readFileSync(join(evidence, "phone-package-receipt.json"), "utf8");
    const receipt = record(JSON.parse(raw));
    if (
      receipt?.["origin"] !== origin ||
      receipt["secure"] !== true ||
      receipt["normalTls"] !== true ||
      receipt["matchesPackagedEntry"] !== true ||
      !sameSha256(receipt["upstreamEntrySha256"], receipt["phoneEntrySha256"])
    )
      return false;

    if (trustedLan) {
      const lanIp = process.env["MR_PHONE_LAN_IPV4"];
      const chainSha256 = process.env["MR_PHONE_CERTIFICATE_CHAIN_SHA256"];
      if (
        lanIp === undefined ||
        !isPrivateIpv4(lanIp) ||
        receipt["lanIp"] !== lanIp ||
        !sameSha256(chainSha256, receipt["certificateChainSha256"])
      )
        return false;
    }

    const assets = receipt["assetChecks"];
    if (!Array.isArray(assets) || assets.length === 0) return false;
    const paths = new Set<string>();
    return assets.every((value: unknown) => {
      const asset = record(value);
      const path = asset?.["path"];
      if (typeof path !== "string" || !path.startsWith("/") || paths.has(path)) return false;
      const assetUrl = new URL(path, origin);
      if (assetUrl.origin !== origin || assetUrl.pathname !== path || path === "/") return false;
      paths.add(path);
      return sameSha256(asset?.["upstreamSha256"], asset?.["phoneSha256"]);
    });
  } catch {
    return false;
  }
}
