import { test } from "@playwright/test";
import { captionCase } from "./src/mr-consent-captions.ts";
import { permissionsCase } from "./src/mr-consent-protocol.ts";
import { retainCase } from "./src/mr-consent-retention.ts";

test.use({ headless: false });

for (const negative of [false, true]) {
  const kind = negative ? "@mr-control" : "@mr-scenario";
  for (const [id, goal, run] of [
    ["MR-5", "Follow captions while looking at video", captionCase],
    ["MR-6", "Control who can transcribe and save", permissionsCase],
    ["MR-8", "Keep speech and identifiers on the requester’s device", retainCase],
  ] as const) {
    test(
      id + " " + (negative ? "control — " : "scenario — ") + goal,
      { tag: [kind, "@" + id, "@gpu", "@packaged-only"] },
      async ({ browser, baseURL }, info) => {
        test.setTimeout(16 * 60_000);
        await run(browser, baseURL, info, negative);
      },
    );
  }
}
