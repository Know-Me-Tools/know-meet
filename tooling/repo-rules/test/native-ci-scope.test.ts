import assert from "node:assert/strict";
import { test } from "node:test";
import { requiresNativeChecks } from "../src/native-ci-scope.ts";

test("web preview UI, image, behavior and OpenSpec changes select the Linux PR lane", () => {
  assert.equal(
    requiresNativeChecks([
      "apps/web/public/images/meeting-preview/avery.webp",
      "apps/web/src/presentation/home/mini-room.tsx",
      "tests/release/landing-preview-photos.spec.ts",
      "features/landing-preview-photos.feature",
      "openspec/changes/landing-preview-photos/tasks.md",
      ".github/workflows/ci.yml",
      "tooling/repo-rules/src/native-ci-scope.ts",
      "tooling/repo-rules/test/native-ci-scope.test.ts",
    ]),
    false,
  );
});

test("native and shared source, lockfiles, pins, other workflows and unknown paths retain native checks", () => {
  for (const path of [
    "apps/desktop/src-tauri/src/main.rs",
    "apps/mobile/lib/main.dart",
    "crates/gen-ui-ffi/src/lib.rs",
    "crates/gen-ui-notes/src/lib.rs",
    "services/bff/src/main.rs",
    "services/livekit/src/main.rs",
    "packages/ui/src/components/button.tsx",
    "Cargo.toml",
    "Cargo.lock",
    "rust-toolchain.toml",
    "tooling/versions.toml",
    "pnpm-lock.yaml",
    ".github/workflows/release.yml",
    "unexpected-file",
  ]) {
    assert.equal(requiresNativeChecks(["apps/web/public/example.webp", path]), true, path);
  }
});

test("empty or unknown changes cannot skip native checks", () => {
  assert.equal(requiresNativeChecks([]), true);
  assert.equal(requiresNativeChecks(["apps/web-backup/file"]), true);
});
