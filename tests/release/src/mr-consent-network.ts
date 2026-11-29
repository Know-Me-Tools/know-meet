import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { seen } from "./mr-consent-observer.ts";
import { blocked } from "./release-env.ts";
import { sendChat, wireHas } from "./wc-chat.ts";
import { findLeaks } from "./wc-network.ts";
import type { Participant } from "./wc-room.ts";
import { AUDIENCE_EVERYONE } from "./wc-test-ids.ts";

/** An isolated loopback server lets the actual browser send a benign websocket frame without altering SFU signalling. */
export async function calibrateTransport(host: Participant) {
  const http = "mr-http-" + randomUUID(),
    ws = "mr-socket-" + randomUUID();
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(req.url === "/probe" ? "<title>Run-owned network calibration</title>" : "");
  });
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (req.url !== "/socket" || typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\n\r\n",
    );
    socket.once("data", () => socket.end());
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const port = (server.address() as AddressInfo).port;
    await host.page.goto("http://127.0.0.1:" + port + "/probe");
    await host.page.evaluate(
      async ({ http, ws }) => {
        await fetch("/marker?receipt=" + http);
        const sock = new WebSocket("ws://" + location.host + "/socket");
        await new Promise<void>((resolve, reject) => {
          sock.onopen = () => sock.send(ws);
          sock.onclose = () => resolve();
          sock.onerror = () => reject(new Error("BLOCKED: calibration websocket failed"));
        });
      },
      { http, ws },
    );
    const observed = await host.net.collect();
    if (
      !findLeaks(observed, [http]).some((l) => l.place === "url") ||
      !observed.frames.some((x) => x.direction === "sent" && x.payload.includes(Buffer.from(ws)))
    )
      throw blocked("HTTP or WS benign marker was not observed on this browser/page");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
export async function assertRetentionChannels(
  host: Participant,
  peer: Participant,
  needles: string[],
) {
  const rtc = "mr-rtc-" + randomUUID();
  await sendChat(host.page, rtc, AUDIENCE_EVERYONE);
  await expect.poll(() => wireHas(peer.page, rtc)).toBe(true);
  const media = await seen(host.page);
  if (!media.packets.some((p) => p.includes(rtc)) || media.unknownBodies !== 0)
    throw blocked("RTC data detector did not read every payload or missed its positive marker");
  const snap = await host.net.collect();
  const protectedForms = [
    ...new Set(
      needles.flatMap((x) => [
        x,
        x.toLowerCase(),
        encodeURIComponent(x),
        Buffer.from(x).toString("base64"),
      ]),
    ),
  ];
  const leaks = findLeaks(
    { ...snap, frames: snap.frames.filter((f) => f.direction === "sent") },
    protectedForms,
  );
  const rtcHits = protectedForms.filter((marker) => media.packets.some((p) => p.includes(marker)));
  if (leaks.length || rtcHits.length) {
    const root = process.env["MR_B4_EVIDENCE"];
    if (root) {
      writeFileSync(
        join(root, "retention-egress-finding.json"),
        JSON.stringify({
          httpOrSocket: leaks.map((l) => l.place),
          matchingRtcMarkers: rtcHits.length,
        }),
      );
      writeFileSync(join(root, "unsafe-stop"), "");
    }
  }
  expect(
    leaks.map((l) => l.place),
    "protected marker in HTTP or signalling",
  ).toEqual([]);
  expect(rtcHits, "protected marker on outgoing room data").toEqual([]);
  return {
    httpRequests: snap.requests.length,
    outboundWebSocket: snap.frames.filter((f) => f.direction === "sent").length,
    outboundRtc: media.packets.length,
    markers: needles.length,
  };
}
