import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { blocked } from "./release-env.ts";

export interface Cue {
  key: string;
  text: string;
  sha: string;
  folder: string;
}
export const latencyCues = [
  {
    key: "01",
    text: "Green folders belong on the shelf.",
    sha: "458d919525a48f0bda71f2af9a93901a7ead8d49e02fcd048a1ea3eb71bcf264",
    folder: "latency-corpus",
  },
  {
    key: "02",
    text: "Please send the notes today.",
    sha: "afaf35f4ab380e8ee34dd28a3a62e9ac11d12ee731af599f11a5bfeefa5fcc9a",
    folder: "latency-corpus",
  },
  {
    key: "03",
    text: "Rain fell near the station.",
    sha: "1a9e7099375645325f9ef4a9f57a267ac4735f6a40973904175371ae1d988d7a",
    folder: "latency-corpus",
  },
  {
    key: "04",
    text: "Blue chairs face the window.",
    sha: "c94be93f14859c843e71e5dbf7267dd9cd23306cb68489cc5d0b67f8c9321df0",
    folder: "latency-corpus",
  },
  {
    key: "05",
    text: "Bring the map to lunch.",
    sha: "e3683db5ea85621fcd608c90202afd0a3e3330ea39c1f0be7f360b72c62b7bb4",
    folder: "latency-corpus",
  },
  {
    key: "06",
    text: "Five people joined the call.",
    sha: "36c2ac5c9928f63b07831a7c816866008ca02dcc38b790ccf24eea5dc4f9e748",
    folder: "latency-corpus",
  },
  {
    key: "07",
    text: "Lunch starts at noon today.",
    sha: "ed825528d56f179914efa24fcb82068bbf5b482fc8fb85adc03ee35f2c25b3d8",
    folder: "latency-corpus",
  },
  {
    key: "08",
    text: "Read the last line aloud.",
    sha: "fe49a451b6dd42b8014086baa96be8527d8c0e8af894f545dff7ce5ccc4d3647",
    folder: "latency-corpus",
  },
  {
    key: "09",
    text: "Keep the lights on tonight.",
    sha: "01e272a1f327bce2b6c06b8cfb177912af3a916f736b881260946c0dcd765dee",
    folder: "latency-corpus",
  },
  {
    key: "10",
    text: "Move the table to the wall.",
    sha: "a7d4be9f54c563c7d6ec2a9b31a510c230266ba3b27eac963a88242f14987087",
    folder: "latency-corpus",
  },
  {
    key: "11",
    text: "Check our list before lunch.",
    sha: "d507c125165839b4e7c3bfc0782cb07634d483e03c7deb64e959bd8139838d41",
    folder: "latency-corpus",
  },
  {
    key: "12",
    text: "Water the plants on Friday.",
    sha: "b57fb355285b5ae94d4b40a18419424ef78a571d445451f7c6b8a7cc64fde911",
    folder: "latency-corpus",
  },
  {
    key: "13",
    text: "Open the door for Sam.",
    sha: "1d8195c2a27a20984b721b543066dcd81a9e9ccfc35a409b47e17b8486701a4c",
    folder: "latency-corpus",
  },
  {
    key: "14",
    text: "Close the window before leaving.",
    sha: "6c0a4371eab20a7f15cf11b5559909320d70d4fd3186056846c6fd61c064a286",
    folder: "latency-corpus",
  },
  {
    key: "15",
    text: "Take the short path home.",
    sha: "fc0ce07270395766dcb84c81ba7fa6770ecf9da9be3807c4a05dd24de7146acc",
    folder: "latency-corpus",
  },
  {
    key: "16",
    text: "Tell us where to meet.",
    sha: "46bd39e1470300e85108ca873cc4d63459f695894ff7648178e7d8fc086b56b4",
    folder: "latency-corpus",
  },
  {
    key: "17",
    text: "Snow covered the road overnight.",
    sha: "67c1c67a27d5541afde12968154afec1d87a6c662c331d6857df2461df54663e",
    folder: "latency-corpus",
  },
  {
    key: "18",
    text: "Wait beside the front gate.",
    sha: "c38eb868cc3f7d5e499f5d230ef4e037206ab92180ae655a62937ccffd5b7a20",
    folder: "latency-corpus",
  },
  {
    key: "19",
    text: "Print two copies before noon.",
    sha: "71b92b90be40a21a36c8b1346b29a2a0b3e61b0db729980ee5cd8717ae059100",
    folder: "latency-corpus",
  },
  {
    key: "20",
    text: "Meet the team at ten.",
    sha: "216942c11979a7213dc8f3996e4b7b40e71ffb08f61dc534e5cd7bff18e83079",
    folder: "latency-corpus",
  },
] as const satisfies readonly Cue[];
export const readerCues = {
  prior: {
    key: "prior",
    text: "Please open the agenda.",
    sha: "956914e08066263a65e8fb76e7ffddaa39264d6710dabd3d2ac95fe7e3db94f5",
    folder: "reader-corpus",
  },
  residency: {
    key: "residency",
    text: "Residency matters. Residency matters.",
    sha: "3a8107dcdaaa3f2ce0686f4329cb857728b05d48bd92f61038bb482a2451a339",
    folder: "reader-corpus",
  },
  next: {
    key: "next",
    text: "We agreed to meet on Friday.",
    sha: "a7d9459e3713041318207a9e02ef6c8218b335299530db44cf37510e849d4fdb",
    folder: "reader-corpus",
  },
  larger: {
    key: "larger",
    text: "The cupboards are full.",
    sha: "7872071fd50ab4b81108ae9e6a76ceef2dbb837c489fcbd96cf3fed5587c450c",
    folder: "reader-corpus",
  },
  later: {
    key: "later",
    text: "Discuss the travel budget.",
    sha: "dacc1a82d21e3604c82ceeb1be52afce94f4f2dcd7e54a9f30b12221c0f26195",
    folder: "reader-corpus",
  },
  final: {
    key: "final",
    text: "Send the final invoice.",
    sha: "7d9ca495507cb81af8ac9f3c4538981fa281ed2a58b8d54038b1b9dd2f475cb2",
    folder: "reader-corpus",
  },
} satisfies Record<string, Cue>;
export function loadCue(cue: Cue) {
  const filename = join(
    homedir(),
    ".local/share/knowmeet-takeover/web-meeting-refactor",
    cue.folder,
    `${cue.key}.wav`,
  );
  const bytes = readFileSync(filename);
  if (createHash("sha256").update(bytes).digest("hex") !== cue.sha)
    throw blocked("synthetic WAV digest changed");
  let offset = 12;
  let format = false;
  while (offset + 8 <= bytes.length) {
    const chunk = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const from = offset + 8;
    if (chunk === "fmt ")
      format =
        bytes.readUInt16LE(from) === 1 &&
        bytes.readUInt16LE(from + 2) === 1 &&
        bytes.readUInt32LE(from + 4) === 16000 &&
        bytes.readUInt16LE(from + 14) === 16;
    if (chunk === "data" && format && from + size <= bytes.length) {
      const envelope: number[] = [];
      for (let frame = 0; frame + 320 <= size; frame += 320) {
        let power = 0;
        for (let i = 0; i < 160; i++)
          power += (bytes.readInt16LE(from + frame + 2 * i) / 32768) ** 2;
        envelope.push(Math.sqrt(power / 160));
      }
      const threshold = 10 ** (-45 / 20);
      const onset = envelope.findIndex(
        (v, i) => v > threshold && (envelope[i + 1] ?? 0) > threshold,
      );
      if (onset < 0) throw blocked("WAV has no two adjacent 10 ms onset bins");
      return {
        data: bytes.toString("base64"),
        envelope,
        onset,
        duration: size / 32,
      };
    }
    offset = from + size + (size % 2);
  }
  throw blocked("unsupported speech corpus encoding");
}
