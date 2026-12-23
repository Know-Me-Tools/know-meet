# Unblock Linux web qualification without losing native coverage

## Why
The required Rust check was cancelled twice because GitHub could not assign macOS ARM64 runners. Both cancelled jobs had zero steps and no runner; the Linux application checks passed. The web deployment is Linux, but the required Rust check ran only on macOS.

## What changes
Run all locked Rust workspace clippy and test commands plus the BFF build on Linux x86-64, including Tauri using existing Linux release system dependencies. Keep the exact required check name as a fail-closed result gate. The original macOS Rust and Flutter checks remain on main and native-sensitive pull requests. Unknown paths are conservatively native-sensitive. Preserve existing main-only aggregate builds, Flutter golden host, tag release, image publication and branch protection.

## Impact
Only CI routing and its tests change. No source, toolchain, workflow permission, ruleset or deployment change. Linux must actually pass; native-sensitive changes must also pass the original required Rust verification.
