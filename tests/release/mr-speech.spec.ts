import { test } from "@playwright/test";
import { controlLatency, measureLatency } from "./src/mr-speech-latency/latency-scenarios.ts";
import { readEarlier, rejectSearch, searchOccurrences } from "./src/mr-speech-reader.ts";
import { withSpeechRoom } from "./src/mr-speech-room.ts";

const positive = ["@mr-scenario", "@packaged-only", "@gpu"];
const negative = ["@mr-control", "@packaged-only", "@gpu"];
test(
  "MR-1 Measure first correct visible speech on each granted source",
  { tag: [...positive, "@MR-1"] },
  async ({ browser, baseURL }, info) => {
    test.setTimeout(780000);
    await withSpeechRoom(browser, baseURL, info, (r) => measureLatency(r, info));
  },
);
test(
  "MR-1 control Silent, withdrawn, hidden and settled sources receive zero credit",
  { tag: [...negative, "@MR-1"] },
  async ({ browser, baseURL }, info) => {
    test.setTimeout(360000);
    await withSpeechRoom(browser, baseURL, info, (r) => controlLatency(r, info));
  },
);
test(
  "MR-2 Read the earlier turn and resume following by either route",
  { tag: [...positive, "@MR-2"] },
  async ({ browser, baseURL }, info) => {
    test.setTimeout(600000);
    await withSpeechRoom(browser, baseURL, info, (r) => readEarlier(r, info));
  },
);
test(
  "MR-2 control Remain at the live tail while the two cues settle",
  { tag: [...negative, "@MR-2"] },
  async ({ browser, baseURL }, info) => {
    test.setTimeout(600000);
    await withSpeechRoom(browser, baseURL, info, (r) => readEarlier(r, info, true));
  },
);
test(
  "MR-3 Navigate each earlier occurrence with its surrounding turns",
  { tag: [...positive, "@MR-3"] },
  async ({ browser, baseURL }, info) => {
    test.setTimeout(1050000);
    await withSpeechRoom(browser, baseURL, info, (r) => searchOccurrences(r, info));
  },
);
test(
  "MR-3 control Exclude partial words, larger words, wrong order and distinguish query failure",
  { tag: [...negative, "@MR-3"] },
  async ({ browser, baseURL }, info) => {
    test.setTimeout(400000);
    await withSpeechRoom(browser, baseURL, info, (r) => rejectSearch(r, info));
  },
);
