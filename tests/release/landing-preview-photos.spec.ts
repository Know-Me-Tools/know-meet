import { expect, test } from "@playwright/test";

const names = ["avery", "marcus", "jordan", "priya"] as const;
const figure = 'figure[aria-labelledby="mini-cap"]';
const tile = (name: string) => `[data-testid="mini-room-${name}"]`;
const sizes = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];

test("four photos in assigned positions and names and active speaker remain visible", async ({
  page,
}) => {
  await page.goto("/");
  const boxes = [];
  for (const name of names) {
    const panel = page.locator(tile(name));
    const image = panel.locator("img");
    await expect(image).toHaveAttribute("src", `/images/meeting-preview/${name}.webp`);
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(800);
    await expect(image).toHaveCSS("object-fit", "cover");
    await expect(image).toHaveAttribute("alt", "");
    const label = panel.getByText(name, { exact: false });
    await expect(label).toBeVisible();
    const box = await panel.boundingBox();
    const labelBox = await label.boundingBox();
    expect(box).not.toBeNull();
    expect(labelBox).not.toBeNull();
    if (box && labelBox) {
      expect(labelBox.x - box.x).toBeLessThan(15);
      expect(box.y + box.height - labelBox.y - labelBox.height).toBeLessThan(15);
    }
    boxes.push(box);
    await expect(panel.locator('[data-slot="speak-badge"]')).toHaveCount(name === "avery" ? 1 : 0);
  }
  const [a, m, j, p] = boxes;
  expect(a).not.toBeNull();
  if (a && m && j && p) {
    expect(a.x).toEqual(j.x);
    expect(m.x).toEqual(p.x);
    expect(a.y).toEqual(m.y);
    expect(j.y).toEqual(p.y);
    expect(m.x).toBeGreaterThan(a.x);
    expect(j.y).toBeGreaterThan(a.y);
  }
  await expect(page.locator(figure)).toHaveAccessibleName(/four people on video/);
});

test("failed photo displays initials without resizing the tile", async ({ page }) => {
  await page.goto("/");
  const panel = page.locator(tile("avery"));
  const before = await panel.boundingBox();
  await page.route("**/images/meeting-preview/avery.webp", (route) => route.abort());
  await page.reload();
  await expect(panel.getByText("A", { exact: true })).toBeVisible();
  expect(await panel.boundingBox()).toEqual(before);
  await expect(panel.getByText("Avery")).toBeVisible();
  await expect(panel.locator('[data-slot="speak-badge"]')).toBeVisible();
  await expect(page.locator(tile("marcus")).locator("img")).toBeVisible();
});

for (const viewport of sizes) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`responsive ${viewport.width}x${viewport.height} ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ colorScheme });
      await page.goto("/");
      const panels = page.locator(`${figure} [data-testid^="mini-room-"]`);
      await expect(panels).toHaveCount(4);
      for (const panel of await panels.all()) {
        const box = await panel.boundingBox();
        expect(box).not.toBeNull();
        if (box) expect(Math.abs(box.width / box.height - 4 / 3)).toBeLessThan(0.01);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width,
      );
      await expect(page.getByTestId("km-home-start-meeting")).toBeVisible();
      await expect(page.getByRole("button", { name: /join/i }).first()).toBeVisible();
    });
  }
}

test("all four images decode from the first-party origin", async ({ page, baseURL }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto("/");
  for (const name of names) {
    const image = page.locator(tile(name)).locator("img");
    await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(800);
    const response = await page.request.get(`/images/meeting-preview/${name}.webp`);
    expect(response.ok()).toBe(true);
    expect(response.headers()["content-type"]).toContain("image/webp");
    expect(requests).toContain(new URL(`/images/meeting-preview/${name}.webp`, baseURL).href);
  }
  expect(
    requests.every(
      (url) =>
        !url.includes("fal.media") && !url.includes("fal.ai") && !url.includes("/Downloads/"),
    ),
  ).toBe(true);
});
