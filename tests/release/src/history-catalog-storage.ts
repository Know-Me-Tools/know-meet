import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, type Page, type TestInfo } from "@playwright/test";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";
import { blocked } from "./release-env.ts";

export async function withStorageProfile<T>(
  baseURL: string | undefined,
  work: (page: Page, reopen: () => Promise<Page>) => Promise<T>,
) {
  if (!baseURL || historyEvidenceOrigin(baseURL) !== historyEvidenceOrigin()) {
    throw blocked("native storage evidence requires the run-owned packaged origin");
  }
  const profile = await mkdtemp(join(tmpdir(), "knowmeet-storage-"));
  try {
    const launch = () => chromium.launchPersistentContext(profile, { baseURL, headless: false });
    let context = await launch();
    try {
      return await work(await context.newPage(), async () => {
        await context.close();
        context = await launch();
        return context.newPage();
      });
    } finally {
      await context.close();
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

export function storageFacts(page: Page) {
  return page.evaluate(async () => ({
    origin: location.origin,
    protected: await navigator.storage.persisted(),
    estimate: await navigator.storage.estimate(),
    permission: (await navigator.permissions.query({ name: "persistent-storage" })).state,
    secure: isSecureContext,
  }));
}

export async function nativeProtection(page: Page, setting: "granted" | "denied", info: TestInfo) {
  const origin = new URL(page.url()).origin;
  // Keep the browser-level override attached until this persistent browser closes.
  const browser = page.context().browser();
  if (!browser) throw Error("BLOCKED: no browser controller for the storage profile");
  const cdp = await browser.newBrowserCDPSession();
  const { targetInfos } = await cdp.send("Target.getTargets");
  const targets = targetInfos.filter(
    (target) => target.type === "page" && target.url === page.url(),
  );
  const [targetInfo] = targets;
  if (!targetInfo || targets.length !== 1)
    throw Error("BLOCKED: could not identify the storage profile page");
  // getBrowserContexts lists explicit contexts. launchPersistentContext owns
  // the default context, which Browser.setPermission addresses by omitting its id.
  const { browserContextIds, defaultBrowserContextId } = await cdp.send(
    "Target.getBrowserContexts",
  );
  const browserContextId = browserContextIds.find((id) => id === targetInfo.browserContextId);
  if (!browserContextId && defaultBrowserContextId && targetInfo.browserContextId)
    expect(targetInfo.browserContextId).toBe(defaultBrowserContextId);
  await cdp.send("Browser.setPermission", {
    permission: { name: "persistent-storage" },
    setting,
    origin,
    embeddedOrigin: origin,
    ...(browserContextId ? { browserContextId } : {}),
  });
  const before = await storageFacts(page);
  await info.attach(`${setting}-native-before`, {
    body: JSON.stringify({
      targetId: targetInfo.targetId,
      contextId: targetInfo.browserContextId,
      ...before,
    }),
    contentType: "application/json",
  });
  expect(before.origin).toBe(origin);
  expect(before.permission).toBe(setting);
  expect(before.secure).toBe(true);
  const request = await page.evaluateHandle(() => {
    const storage = navigator.storage;
    const persist = storage.persist.bind(storage);
    const calls: boolean[] = [];
    Object.defineProperty(storage, "persist", {
      configurable: true,
      value: async () => {
        const answer = await persist();
        calls.push(answer);
        return answer;
      },
    });
    return calls;
  });
  await page
    .getByRole("button", { name: /Saved on this device/ })
    .filter({ visible: true })
    .click();
  const sheet = page.getByRole("dialog", { name: "Saved on this device" });
  // The browser may already recognize its durable grant when the drawer opens.
  const button = sheet.getByRole("button", { name: "Protect from automatic clearing" });
  const requested = await button.isVisible();
  if (requested) {
    await button.click();
    await expect.poll(() => request.evaluate((answers) => answers.length)).toBe(1);
  }
  const calls = await request.evaluate((answers) => [...answers]);
  await request.dispose();
  const after = await storageFacts(page);
  await info.attach(`${setting}-native-after`, {
    body: JSON.stringify({ calls, ...after }),
    contentType: "application/json",
  });
  if (requested) expect(calls).toEqual([setting === "granted"]);
  else expect(before.protected).toBe(true);
  expect(after.permission).toBe(setting);
  expect(after.protected).toBe(setting === "granted");
  return { sheet, after };
}
