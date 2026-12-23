// The headless PR lane never treats unknown source changes as web-only.
// Native release and actual native/unknown changes retain macOS verification.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const WEB_ONLY_PREFIXES = [
  "apps/web/",
  "docs/",
  "features/",
  "openspec/",
  "tests/release/",
] as const;

// The CI routing implementation itself is qualified on Linux; other workflows,
// shared code, pins, lockfiles and native paths default to native qualification.
const WEB_ONLY_FILES = new Set([
  ".github/workflows/ci.yml",
  "tooling/repo-rules/src/native-ci-scope.ts",
  "tooling/repo-rules/test/native-ci-scope.test.ts",
]);

export function requiresNativeChecks(paths: readonly string[]): boolean {
  return (
    paths.length === 0 ||
    paths.some(
      (path) =>
        !WEB_ONLY_FILES.has(path) && !WEB_ONLY_PREFIXES.some((prefix) => path.startsWith(prefix)),
    )
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [output, event, base, head] = process.argv.slice(2);
  if (!output) throw new Error("GITHUB_OUTPUT is required");
  let native = true;
  if (event === "pull_request") {
    if (!base || !head) throw new Error("Missing pull request comparison SHA");
    const paths = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, head], {
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
    native = requiresNativeChecks(paths);
  }
  appendFileSync(output, `native=${String(native)}\n`);
}
