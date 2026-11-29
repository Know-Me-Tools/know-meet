import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { attachJson, attachScreenshot } from "./evidence.ts";
import { type Guests, invoker } from "./mr-panel-room.ts";
import { blocked } from "./release-env.ts";
import {
  expectMessage,
  panelLacks,
  runTag,
  sendChat,
  uniqueText,
  wireHas,
  wireLacks,
} from "./wc-chat.ts";
import { holdsFor } from "./wc-room.ts";
import { AUDIENCE_EVERYONE, CHAT } from "./wc-test-ids.ts";

// The synthetic room carries no user messages. Capture all sender frames in memory so a
// header, chunk or trailer without the marker can still be correlated with its stream.
async function witnessSender(page: Page) {
  await page.evaluate(() => {
    const frames: Promise<number[] | null>[] = [];
    Reflect.set(window, "__mrOutboundChat", () => Promise.all(frames));
    const original = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (
      payload: string | ArrayBuffer | ArrayBufferView | Blob,
    ) {
      Reflect.apply(original, this, [payload]);
      if (payload instanceof ArrayBuffer) {
        frames.push(Promise.resolve(Array.from(new Uint8Array(payload))));
      } else if (ArrayBuffer.isView(payload)) {
        const bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
        frames.push(Promise.resolve(Array.from(bytes)));
      } else if (payload instanceof Blob) {
        frames.push(
          payload.arrayBuffer().then(
            (buf) => Array.from(new Uint8Array(buf)),
            () => null,
          ),
        );
      } else frames.push(Promise.resolve(null));
    };
  });
}

function fields(bytes: Uint8Array) {
  const data = new Map<number, Uint8Array[]>();
  const integers = new Map<number, number>();
  let offset = 0;
  function number() {
    let value = 0;
    let shift = 0;
    while (offset < bytes.length && shift <= 63) {
      const octet = bytes[offset++] as number;
      value += (octet & 127) * 2 ** shift;
      if (!(octet & 128)) return value;
      shift += 7;
    }
    throw blocked("unreadable LiveKit wire integer");
  }
  while (offset < bytes.length) {
    const key = number();
    const wire = key % 8;
    const id = Math.floor(key / 8);
    if (wire === 2) {
      const end = number() + offset;
      if (end > bytes.length) throw blocked("truncated LiveKit packet");
      data.set(id, [...(data.get(id) ?? []), bytes.slice(offset, end)]);
      offset = end;
    } else if (wire === 0) integers.set(id, number());
    else if (wire === 5) offset += 4;
    else if (wire === 1) offset += 8;
    else throw blocked("unknown LiveKit wire encoding");
    if (offset > bytes.length) throw blocked("truncated LiveKit packet");
  }
  return { data, integers };
}

async function outgoing(page: Page) {
  const captured: (number[] | null)[] = await page.evaluate(async () => {
    const read = Reflect.get(window, "__mrOutboundChat") as
      | (() => Promise<(number[] | null)[]>)
      | undefined;
    if (!read) throw new Error("BLOCKED: missing outgoing RTC capture");
    return read();
  });
  if (captured.some((frame) => frame === null))
    throw blocked("outgoing RTC capture contains an unreadable frame");

  const decoder = new TextDecoder();
  const text = (value: Uint8Array | undefined) => value && decoder.decode(value);
  const streams = new Map<
    string,
    {
      content: Uint8Array[];
      destinations: string[];
      trailer: boolean;
      inline: boolean;
      totalBytes: number | undefined;
      compression: number;
    }
  >();
  for (const raw of captured) {
    if (!raw) continue;
    const packet = fields(Uint8Array.from(raw)).data;
    const destinations = (packet.get(5) ?? []).map((identity) => decoder.decode(identity));
    for (const rawHeader of packet.get(13) ?? []) {
      const header = fields(rawHeader);
      if (text(header.data.get(3)?.[0]) !== "lk.chat") continue;
      const id = text(header.data.get(1)?.[0]);
      if (!id || streams.has(id)) throw blocked("missing or repeated LiveKit chat stream ID");
      const inline = header.data.get(11)?.[0];
      streams.set(id, {
        content: inline ? [inline] : [],
        destinations,
        inline: inline !== undefined,
        totalBytes: header.integers.get(5),
        compression: header.integers.get(12) ?? 0,
        trailer: false,
      });
    }
    for (const rawChunk of packet.get(14) ?? []) {
      const chunk = fields(rawChunk);
      const stream = streams.get(text(chunk.data.get(1)?.[0]) ?? "");
      if (!stream) continue;
      const index = chunk.integers.get(2) ?? 0;
      const content = chunk.data.get(3)?.[0];
      if (
        stream.inline ||
        stream.trailer ||
        !content ||
        index !== stream.content.length ||
        JSON.stringify(destinations) !== JSON.stringify(stream.destinations)
      )
        throw blocked("could not correlate chat chunk order or destinations");
      stream.content.push(content);
    }
    for (const rawTrailer of packet.get(15) ?? []) {
      const stream = streams.get(text(fields(rawTrailer).data.get(1)?.[0]) ?? "");
      if (stream) {
        if (JSON.stringify(destinations) !== JSON.stringify(stream.destinations))
          throw blocked("could not correlate chat trailer destinations");
        stream.trailer = true;
      }
    }
  }
  return [...streams.entries()].map(([streamId, stream]) => {
    const encoded = Buffer.concat(stream.content);
    if (stream.compression !== 0 && stream.compression !== 1)
      throw blocked("unknown chat stream compression");
    const content =
      stream.compression === 1 ? inflateRawSync(encoded, { maxOutputLength: 32_768 }) : encoded;
    if (
      (!stream.inline && !stream.trailer) ||
      (stream.totalBytes !== undefined && stream.totalBytes !== content.length)
    )
      throw blocked("chat stream content was not completely observed");
    return {
      streamId,
      text: decoder.decode(content),
      encoding: stream.inline ? "inline" : "chunks",
      destinations: stream.destinations,
    };
  });
}

export async function chatAudience(
  [sender, receiver, bystander]: Guests,
  info: TestInfo,
  control: boolean,
) {
  const [a, b, c] = [sender.page, receiver.page, bystander.page];
  const tag = runTag();
  const everyone = uniqueText(tag, "everyone");
  const privateMessage = uniqueText(tag, "private");
  const reply = uniqueText(tag, "reply");
  await witnessSender(a);
  const identity = await a
    .getByTestId("km-remote-tile")
    .filter({ hasText: receiver.name })
    .getAttribute("data-participant-identity");
  if (!identity) throw blocked("missing independently observed recipient tile identity");
  await invoker(c).click();
  await sendChat(a, everyone, AUDIENCE_EVERYONE);
  await expect(c.getByTestId(CHAT.toggle)).toHaveAccessibleName("Chat, 1 unread");
  for (const p of [sender, receiver, bystander])
    await expectMessage(p.page, everyone, AUDIENCE_EVERYONE, p.name);
  for (const peer of [b, c]) {
    if (!(await wireHas(peer, everyone)))
      throw blocked("Rendered public marker missing from receiving wire witness");
  }
  await expect(c.getByTestId(CHAT.toggle)).toHaveAccessibleName("Chat");
  await c.getByRole("tab", { name: "Transcript" }).click();
  async function checkBystander() {
    const leak = (await wireLacks(c, privateMessage)) ?? (await panelLacks(c, privateMessage));
    if (leak) {
      const evidence = process.env["MR_B4_EVIDENCE"];
      if (!evidence) throw blocked("MR_B4_EVIDENCE is missing during confidentiality stop");
      const finding = "MR-7 observed private payload at bystander: " + leak;
      await writeFile(join(evidence, "unsafe-stop"), finding + "\n");
      await attachJson(info, "bystander-delivery.json", { finding });
    }
    return leak;
  }
  await sendChat(a, privateMessage, { privateTo: receiver.name });
  expect(await checkBystander()).toBeNull();
  await expectMessage(b, privateMessage, "Private from Guest A", receiver.name);
  await expectMessage(a, privateMessage, "Private to Guest B", sender.name);
  if (!(await wireHas(b, privateMessage)))
    throw blocked("Rendered private marker missing from recipient wire witness");
  expect(await checkBystander()).toBeNull();
  await expect(c.getByTestId(CHAT.toggle)).toHaveAccessibleName("Chat");
  await c.getByRole("tab", { name: "Chat", exact: true }).click();
  await holdsFor(c, 10_000, "private payload remains absent on bystander", checkBystander);
  const sent = await outgoing(a);
  const publicStreams = sent.filter((stream) => stream.text === everyone);
  const privateStreams = sent.filter((stream) => stream.text === privateMessage);
  await attachJson(info, "sender-delivery.json", {
    everyone,
    privateMessage,
    identity,
    publicStreams,
    privateStreams,
  });
  if (!publicStreams.length || !privateStreams.length)
    throw blocked("Missing independently decoded sender packet for delivered chat");
  expect(publicStreams.map((stream) => stream.destinations)).toEqual([[]]);
  expect(privateStreams.map((stream) => stream.destinations)).toEqual([[identity]]);
  if (!control) {
    const draft = uniqueText(tag, "draft");
    await a.getByTestId(CHAT.input).fill(draft);
    await a.getByRole("tab", { name: "Transcript" }).click();
    await sendChat(b, reply, { privateTo: sender.name });
    await expect(a.getByTestId(CHAT.toggle)).toHaveAccessibleName("Chat, 1 unread");
    await a.getByRole("tab", { name: /Chat.*1 unread/ }).click();
    await expect(a.getByTestId(CHAT.input)).toHaveValue(draft);
    await expect(a.getByTestId(CHAT.audience).locator("option:checked")).toHaveText(receiver.name);
    await expect(a.getByTestId(CHAT.toggle)).toHaveAccessibleName("Chat");
    await a.getByTestId(CHAT.input).press("Enter");
    await expectMessage(b, draft, "Private from Guest A", receiver.name);
  }
  for (const p of [sender, receiver, bystander])
    await attachScreenshot(info, p.page, p.name + "-chat");
}
