import { expect, type Page, test } from "@playwright/test";
import { historySql, ledger, seedHistory } from "./src/history-catalog-fixture";
import { tabletDrawer } from "./src/history-tablet-drawer.ts";
import { measured, populateDesign, reference, selectReference } from "./src/history-ui-design";
import { chooseTheme, openOne, reader, row, rows, search, section } from "./src/history-ui-reader";

const widths = [375, 768, 1024, 1440];
type Rect = { x: number; y: number; w: number; h: number };
async function samples(
  canvasPage: Page,
  a: Buffer,
  b: Buffer,
  regions: Record<string, { a: Rect; b: Rect }>,
) {
  return canvasPage.evaluate(
    async ({ a, b, regions }) => {
      async function read(data: string) {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw Error("PNG observer unavailable");
        ctx.drawImage(img, 0, 0);
        return {
          w: canvas.width,
          h: canvas.height,
          pixels: ctx.getImageData(0, 0, canvas.width, canvas.height).data,
        };
      }
      const [left, right] = await Promise.all([read(a), read(b)]);
      function average(img: typeof left, r: Rect, ix: number, iy: number) {
        const xl = Math.max(0, Math.floor(r.x + (r.w * ix) / 12)),
          xr = Math.min(img.w, Math.ceil(r.x + (r.w * (ix + 1)) / 12));
        const yt = Math.max(0, Math.floor(r.y + (r.h * iy) / 4)),
          yb = Math.min(img.h, Math.ceil(r.y + (r.h * (iy + 1)) / 4));
        const channels = [0, 1, 2] as const;
        const color: [number, number, number] = [0, 0, 0];
        let n = 0;
        for (let y = yt; y < yb; y++)
          for (let x = xl; x < xr; x++) {
            for (const channel of channels) {
              const sample = img.pixels[(y * img.w + x) * 4 + channel];
              if (sample === undefined) throw Error("Sample fell outside the captured pixels");
              color[channel] += sample;
            }
            n++;
          }
        return n ? ([color[0] / n, color[1] / n, color[2] / n] as const) : null;
      }
      return Object.fromEntries(
        Object.entries(regions).map(([part, r]) => {
          let n = 0,
            difference = 0;
          for (let x = 0; x < 12; x++)
            for (let y = 0; y < 4; y++) {
              const l = average(left, r.a, x, y),
                v = average(right, r.b, x, y);
              if (!l || !v) continue;
              for (const channel of [0, 1, 2] as const)
                difference += Math.abs(l[channel] - v[channel]) / 255;
              n += 3;
            }
          return [part, n ? difference / n : null];
        }),
      );
    },
    { a: a.toString("base64"), b: b.toString("base64"), regions },
  );
}
test("H-9 eight populated prototype comparisons, layout states and passage continuity @history-workspace", async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedHistory(page);
  const ref = await reference(browser),
    canvas = await ref.context.newPage();
  try {
    const design = await populateDesign(page, ref.page);
    await row(page, design.partner).click();
    await section(page, "Transcript").click();
    const observations: unknown[] = [],
      differences: string[] = [];
    await info.attach("prototype-file-sha256", {
      contentType: "application/json",
      body: JSON.stringify(ref.hashes),
    });
    for (const theme of ["light", "dark"] as const) {
      await chooseTheme(page, theme);
      for (const width of widths) {
        const cell = `${theme}-${width}`;
        try {
          await page.setViewportSize({ width, height: 900 });
          await expect(page.locator(".hw-root")).toHaveAttribute(
            "data-width",
            width === 375 ? "bar" : width === 768 ? "rail" : "inline",
          );
          if (width >= 1024)
            await expect
              .poll(async () => (await page.locator(".hw-sidebar").boundingBox())?.width)
              .toBe(320);
          await selectReference(ref.page, width, theme);
          for (const surface of [page, ref.page]) {
            await surface.evaluate(async () => {
              await new Promise<void>((done) =>
                requestAnimationFrame(() => requestAnimationFrame(() => done())),
              );
              const transitions = document
                .getAnimations()
                .filter((animation) => animation instanceof CSSTransition);
              await Promise.allSettled(transitions.map((animation) => animation.finished));
            });
          }
          await page.evaluate(() => document.fonts.ready.then(() => {}));
          const ours = await measured(page, {
            heading: ".hw-entry-heading",
            tabs: ".hw-sections",
            line: ".hw-turn p",
          });
          const other = await measured(ref.page, {
            heading: width === 375 ? "#mt" : "#mv-title",
            tabs: width === 375 ? ".m-tabs" : ".mv-tabs",
            line: width === 375 ? ".line p.s" : ".tx-line p.s",
          });
          const [actual, expected] = await Promise.all([page.screenshot(), ref.page.screenshot()]);
          await info.attach(`${cell}-packaged`, { contentType: "image/png", body: actual });
          await info.attach(`${cell}-prototype`, { contentType: "image/png", body: expected });
          const parts = ["heading", "tabs", "line"] as const;
          const regions = Object.fromEntries(
            parts.map((part) => {
              const a = ours.parts[part];
              const b = other.parts[part];
              if (!a || !b) throw Error(`Missing comparison region: ${part}`);
              return [part, { a, b }];
            }),
          );
          const pixels = await samples(canvas, actual, expected, regions);
          const reasons: string[] = [];
          if (ours.theme !== theme || other.theme !== theme) reasons.push("theme did not match");
          if (ours.overflow > 1) reasons.push("document overflows horizontally");
          const readText = await reader(page).locator(".hw-turn p").allTextContents();
          const refText = await ref.page
            .locator(width === 375 ? ".line p.s" : ".tx-line p.s")
            .allTextContents();
          if (
            JSON.stringify(readText) !== JSON.stringify(design.lines) ||
            JSON.stringify(refText) !== JSON.stringify(design.lines)
          )
            reasons.push("source text or reading order differs");
          for (const part of parts) {
            const a = ours.parts[part];
            const b = other.parts[part];
            if (!a || !b) throw Error(`Missing comparison region: ${part}`);
            if (a.clipped) reasons.push(`${part} clipped`);
            if (
              part !== "tabs" &&
              (a.text !== b.text ||
                a.family !== b.family ||
                a.weight !== b.weight ||
                Math.abs(a.px - b.px) > 1 ||
                a.color !== b.color ||
                a.background !== b.background)
            )
              reasons.push(`${part} type, colors or content differ`);
            if (Math.abs(a.x - b.x) > 16 || Math.abs(a.y - b.y) > 24 || Math.abs(a.h - b.h) > 12)
              reasons.push(`${part} layout or wrapping differs`);
            const pixelDifference = pixels[part];
            if (pixelDifference == null || pixelDifference > 0.1)
              reasons.push(`${part} aligned screenshot region differs or is outside viewport`);
          }
          if (width >= 1024) {
            const sidebar = await page.locator(".hw-sidebar").boundingBox();
            if (!sidebar || Math.abs(sidebar.width - 320) > 1)
              reasons.push("expanded sidebar differs from 320px");
          }
          observations.push({ cell, ours, other, pixels, reasons });
          differences.push(...reasons.map((r) => `${cell} ${r}`));
        } catch (e) {
          const reason = e instanceof Error ? e.message : String(e);
          observations.push({ cell, error: reason });
          differences.push(`${cell} could not compare: ${reason}`);
        }
      }
    }
    await info.attach("eight-cell-comparison", {
      body: JSON.stringify({
        observations,
        disposition:
          "Unresolved differences fail fidelity. The transcript comparison uses retained words and observed people. Prototype recording/server and agent-authoring claims have no manufactured counterpart.",
      }),
      contentType: "application/json",
    });
    await page.setViewportSize({ width: 375, height: 900 });
    await reader(page).getByRole("button", { name: "Share", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Share transcript" })).toBeVisible();
    await info.attach("phone-share-sheet", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Back to History", exact: true }).click();
    await expect(
      page.getByRole("grid", { name: "Meetings and standalone transcripts" }),
    ).toBeVisible();
    const phoneNav = page.getByTestId("km-nav-history");
    await expect(phoneNav).toBeInViewport();
    expect((await phoneNav.boundingBox())?.y).toBeGreaterThan(450);
    await info.attach("phone-list-and-bottom-nav", {
      body: await page.screenshot(),
      contentType: "image/png",
    });
    await row(page, design.partner).click();
    await section(page, "Transcript").click();
    await expect(phoneNav).not.toBeVisible();
    const geometry = await browser.newContext({ ...(baseURL ? { baseURL } : {}) });
    try {
      const layout = await geometry.newPage();
      await layout.setViewportSize({ width: 1440, height: 900 });
      await seedHistory(layout, { volume: true });
      await row(layout, ledger.two).click();
      await openOne(layout);
      await search(layout, "amber");
      await layout.getByRole("button", { name: /Transcript.*return the amber ledger/i }).click();
      await tabletDrawer(layout, info);
    } finally {
      await geometry.close();
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("button", { name: "Close meeting list" })).toBeVisible();
    await page.keyboard.press("Control+Backslash");
    await expect(page.locator(".hw-root")).toHaveAttribute("data-collapsed", "true");
    await expect
      .poll(async () => (await page.locator(".hw-sidebar").boundingBox())?.width)
      .toBe(72);
    await info.attach("expanded-collapsed-rail", {
      body: await page.screenshot(),
      contentType: "image/png",
    });

    expect(differences, "paired signed-design discrepancies").toEqual([]);
  } finally {
    await ref.context.close();
  }
});

test("H-9 reduced-motion round trip retains the non-default passage and restores filtered list @history-control", async ({
  page,
}, info) => {
  test.setTimeout(140_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await seedHistory(page);
  await row(page, ledger.two).click();
  await openOne(page);
  await page.locator(".hw-chips").getByRole("button", { name: "Transcript" }).click();
  await search(page, "amber");
  await page.getByRole("button", { name: /Transcript.*return the amber ledger/i }).click();
  const anchor = page.url();
  const states = [];
  for (const width of [...widths, 1024, 375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page).toHaveURL(anchor);
    await expect(section(page, "Transcript")).toHaveAttribute("aria-selected", "true");
    await expect(reader(page).locator("mark[data-current]")).toHaveText("amber");
    await expect(reader(page).locator(".hw-turn").nth(1).locator("mark")).toHaveAttribute(
      "data-current",
      "true",
    );
    await expect(reader(page).locator(".hw-find")).toContainText("2/2");
    const animations = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".hw-root,.hw-root *"))
        .filter((e) => e.getClientRects().length)
        .flatMap((e) => {
          const style = getComputedStyle(e);
          const millis = (s: string) =>
            s.split(",").map((v) => parseFloat(v) * (v.trim().endsWith("ms") ? 1 : 1000));
          return (style.animationName !== "none" &&
            millis(style.animationDuration).some((v) => v > 1)) ||
            millis(style.transitionDuration).some((v) => v > 1)
            ? [e.className]
            : [];
        }),
    );
    states.push({ width, animations, url: page.url() });
    expect.soft(animations).toEqual([]);
  }
  await info.attach("reduced-motion-and-passage", {
    body: JSON.stringify(states),
    contentType: "application/json",
  });
  await expect(page.getByRole("tab", { name: "Meeting Two" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Partner onboarding review" })).toBeVisible();
  await expect(
    page.locator(".hw-chips").getByRole("button", { name: "Transcript" }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByPlaceholder("Words, people, titles")).toHaveValue("amber");
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Escape");
  await historySql(page, `DELETE FROM meeting_recording_link WHERE meeting_id='${ledger.one}'`);
  await page.reload();
  await expect(row(page, ledger.one)).toBeVisible();
  await page.locator(".hw-chips").getByRole("button", { name: "Recording" }).click();
  await expect(
    page.getByRole("heading", { name: "No meetings match these filters" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows(page)).toHaveCount(3);
});
