import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";

/** Receiver is confined to loopback. Only synthetic control traffic enters here. */
export async function controlCollector(marker: string) {
  const received = new Set<string>();
  const sockets = new Set<Socket>();
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      const path = req.url ?? "";
      if (path.includes(marker)) received.add("url");
      if (req.headers["x-history-fixture"] === marker) received.add("header");
      if (req.headers.referer?.includes(marker)) received.add("referrer");
      if (body === marker) received.add(path.split("?")[0] ?? "");
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Cache-Control": "no-store",
      });
      res.end("<title>Synthetic History observer control</title>");
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        accept +
        "\r\n\r\n",
    );
    let bytes = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length < 6) return;
      const n = (bytes[1] ?? 0) & 127;
      if (n >= 126 || bytes.length < 6 + n || (bytes[0] ?? 0) !== 129) return;
      const payload = Buffer.alloc(n);
      for (let i = 0; i < n; i++) payload[i] = (bytes[6 + i] ?? 0) ^ (bytes[2 + (i % 4)] ?? 0);
      if (payload.toString() === marker) {
        received.add("socket");
        socket.write(Buffer.from([129, 2, 111, 107]));
      }
    });
  });
  await new Promise<void>((yes, no) => {
    server.once("error", no);
    server.listen(0, "127.0.0.1", yes);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
