import { type Browser, type TestInfo, test } from "@playwright/test";
import { chatAudience } from "./src/mr-panel-chat.ts";
import { layoutControl, layoutPositive, widths } from "./src/mr-panel-layout.ts";
import { physicalLayout } from "./src/mr-panel-phone.ts";
import { observeCells, withPanelRoom } from "./src/mr-panel-room.ts";
import { collectVisualStates, visualCell } from "./src/mr-panel-visual.ts";

async function observeDesign(
  browser: Browser,
  baseURL: string | undefined,
  info: TestInfo,
  control: boolean,
) {
  const jobs: { name: string; run(): Promise<void> }[] = [];
  for (const theme of ["dark", "light"] as const) {
    for (const size of widths) {
      const layout = size.width < 600 ? "compact" : "desktop-tablet";
      jobs.push({
        name: layout + "-" + theme + "-" + size.width,
        run: () =>
          withPanelRoom(
            browser,
            baseURL,
            info,
            ([host]) => visualCell(host.page, info, size, theme, control),
            theme,
            control,
          ),
      });
    }
  }
  if (!control)
    jobs.push({
      name: "desktop-live-design-states",
      run: () => collectVisualStates(browser, baseURL, info),
    });
  jobs.push({
    name: "physical-mobile-web",
    run: () => physicalLayout(browser, baseURL, info, control),
  });
  await observeCells(info, jobs);
}

for (const leg of ["scenario", "control"] as const) {
  const control = leg === "control";
  const tags = (id: string) => ({
    tag: ["@gpu", "@packaged-only", "@mr-" + leg, "@" + id],
  });
  test(
    "MR-4 " + leg + " · keep the meeting stage stable",
    tags("MR-4"),
    async ({ browser, baseURL }, info) => {
      test.setTimeout(6 * 60_000);
      await withPanelRoom(browser, baseURL, info, (guests, code) =>
        control ? layoutControl(guests, info) : layoutPositive(guests, info, code),
      );
    },
  );
  test(
    "MR-7 " + leg + " · chat with the intended audience",
    tags("MR-7"),
    async ({ browser, baseURL }, info) => {
      test.setTimeout(6 * 60_000);
      await withPanelRoom(browser, baseURL, info, (guests) => chatAudience(guests, info, control));
    },
  );
  test(
    "MR-9 " + leg + " · use the whole meeting interface across web layouts",
    tags("MR-9"),
    async ({ browser, baseURL }, info) => {
      test.setTimeout(30 * 60_000);
      await observeDesign(browser, baseURL, info, control);
    },
  );
}
