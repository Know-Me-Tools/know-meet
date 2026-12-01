import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "@playwright/test";
import { historyEvidenceOrigin } from "./history-evidence-origin.ts";
import { blocked } from "./release-env.ts";

const revision = "7bae681007f90317684ef0aeafc85ac558cae774";
const prefix = "/__history_fixture__/released/";
const project = fileURLToPath(new URL("../../../", import.meta.url));
export interface LegacyEntry {
  id: string;
  label: string;
  savedAt: string;
  incomplete: boolean;
}
export interface LegacyLine {
  id: number;
  startMs: number;
  endMs: number;
  speaker: string | null;
  text: string;
  gap: boolean;
}
type BlobAsset = { body: Buffer; contentType: string; headers?: Record<string, string> };
async function sources() {
  const root = process.env["HISTORY_RELEASED_SOURCE"];
  if (!root) throw blocked("missing frozen released writer source");
  type Module = "store" | "database" | "worker";
  const expected = JSON.parse(await readFile(path.join(root, "identity.json"), "utf8")) as Record<
    Module | "revision" | "pglite",
    string
  >;
  if (expected.revision !== revision || expected.pglite !== "0.5.16") {
    throw blocked("released writer source revision or package changed");
  }
  async function source(file: Module, sourceRoot: string) {
    const text = await readFile(path.join(sourceRoot, `${file}.ts`), "utf8");
    const hash = createHash("sha256").update(text).digest("hex");
    if (hash !== expected[file]) throw blocked("released writer source digest changed");
    return { hash, js: stripTypeScriptTypes(text, { mode: "strip" }) };
  }
  const [store, database, worker] = await Promise.all([
    source("store", root),
    source("database", root),
    source("worker", root),
  ] as const);
  return { store, database, worker };
}
/** Open an inert page on the test origin so that no candidate code can elect
 * a leader, migrate a schema, or fence the owner before the released writer. */
export async function prepareReleasedOwner(page: Page, owner: string) {
  const pathname = `${prefix}profile-owner`;
  await page.route(
    `**${pathname}`,
    (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Released profile</title>",
      }),
    { times: 1 },
  );
  await page.goto(pathname);
  await page.evaluate(
    ({ owner, origin }) => {
      if (location.origin !== origin) throw Error("Released profile requires the packaged origin");
      localStorage.setItem("km-transcript-local-guest-v1", owner);
    },
    { owner, origin: historyEvidenceOrigin() },
  );
}
/** The TS loader removes types and resolves package/asset imports. All database
 * transactions, checks and leader handoff are the original release's own code. */
export async function installReleasedWriter(context: BrowserContext) {
  const legacyURL = process.env["HISTORY_LEGACY_BASE_URL"];
  if (!legacyURL || !["localhost", "127.0.0.1"].includes(new URL(legacyURL).hostname))
    throw Error("BLOCKED: released loopback package unavailable");
  const origin = historyEvidenceOrigin();
  const { store, database, worker } = await sources();
  const files = new Map<string, BlobAsset>();
  const js = (name: string, text: string) =>
    files.set(name, { body: Buffer.from(text), contentType: "text/javascript" });
  js(
    "store.js",
    store.js
      .replaceAll("../history/history-database", "./database.js")
      .replaceAll("@electric-sql/pglite/worker", "./dist/worker/index.js")
      .replaceAll("./local-transcript-worker.ts", "./worker.js"),
  );
  js("database.js", database.js);
  js(
    "worker.js",
    worker.js
      .replace(
        /import (\w+) from ["']@electric-sql\/pglite\/([^"']+)\?url["'];?/g,
        (_matched: string, name: string, asset: string) =>
          `const ${name} = "${prefix}dist/${asset}";`,
      )
      .replaceAll('"@electric-sql/pglite"', '"./dist/index.js"')
      .replaceAll('"@electric-sql/pglite/worker"', '"./dist/worker/index.js"'),
  );
  const dist = path.resolve(
    process.env["HISTORY_PGLITE_DIST"] ??
      path.join(project, "apps/web/node_modules/@electric-sql/pglite/dist"),
  );
  const version = JSON.parse(await readFile(path.join(dist, "../package.json"), "utf8")).version;
  if (version !== "0.5.16") throw Error("BLOCKED: released PGlite package mismatch");
  await context.route(`**${prefix}**`, async (route) => {
    const file = new URL(route.request().url()).pathname.slice(prefix.length);
    if (file.startsWith("dist/") && !files.has(file)) {
      const loc = path.resolve(dist, file.slice(5));
      if (!loc.startsWith(dist + path.sep)) throw Error("Invalid released asset");
      files.set(file, {
        body: await readFile(loc),
        contentType: file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".wasm")
            ? "application/wasm"
            : "application/octet-stream",
      });
    }
    const asset = files.get(file);
    if (!asset) throw Error(`Unknown released fixture resource ${file}`);
    await route.fulfill(asset);
  });
  async function writerOnPage(page: Page) {
    if (new URL(page.url()).origin !== origin) {
      throw blocked("released writer requires the packaged origin");
    }
    const factory = await page.evaluateHandle(async (prefix) => {
      const module = await import(`${location.origin + prefix}store.js`);
      return module.createLocalTranscriptStore() as {
        save(owner: string, entry: LegacyEntry, lines: LegacyLine[]): Promise<void>;
        remove(owner: string, id: string): Promise<void>;
        list(owner: string): Promise<LegacyEntry[]>;
        readLines(owner: string, id: string): Promise<LegacyLine[]>;
      };
    }, prefix);
    return {
      save: (owner: string, entry: LegacyEntry, lines: LegacyLine[]) =>
        factory.evaluate((w, p) => w.save(p.owner, p.entry, p.lines), { owner, entry, lines }),
      remove: (owner: string, id: string) =>
        factory.evaluate((w, p) => w.remove(p.owner, p.id), { owner, id }),
      list: (owner: string) => factory.evaluate((w, scope) => w.list(scope), owner),
      readLines: (owner: string, id: string) =>
        factory.evaluate((w, p) => w.readLines(p.owner, p.id), { owner, id }),
    };
  }
  const cache = new Map<string, BlobAsset>();
  async function releasedPage(page: Page, cacheOnly = false, pathname = "/history") {
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith(prefix)) return route.fallback();
      if (url.origin !== origin) return route.abort();
      const key = url.pathname + url.search;
      let asset = cache.get(key);
      if (!asset) {
        if (cacheOnly) return route.abort();
        const response = await context.request.get(new URL(key, legacyURL).href);
        if (!response.ok()) return route.fulfill({ status: response.status(), body: "" });
        const headers = response.headers();
        // The response body has already been decoded by APIRequestContext. Keep
        // the release's CSP and origin-isolation policy for old and cached tabs.
        const policy = Object.fromEntries(
          Object.entries(headers).filter(
            ([name]) =>
              name === "content-security-policy" ||
              name.startsWith("cross-origin-") ||
              name === "x-content-type-options",
          ),
        );
        asset = {
          body: await response.body(),
          contentType: headers["content-type"] ?? "application/octet-stream",
          headers: policy,
        };
        cache.set(key, asset);
      }
      return route.fulfill(asset);
    });
    // Mount the pinned original application and call its original writer through a
    // separate test import. The original app itself never receives a fixture API.
    await page.goto(pathname);
    return writerOnPage(page);
  }
  return {
    releasedPage,
    writerOnPage,
    identity: {
      revision,
      pglite: version,
      store: store.hash,
      worker: worker.hash,
      database: database.hash,
    },
  };
}
