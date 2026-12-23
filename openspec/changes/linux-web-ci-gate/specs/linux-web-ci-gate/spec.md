## ADDED Requirements

### Requirement: Required Rust qualification runs on Linux x86-64
The existing required check SHALL report success only after the locked full Rust workspace lint, test and BFF build succeed on the Linux x86-64 lane.

#### Scenario: Web-only PR
- **WHEN** a PR changes only web surfaces or their documentation, release tests or CI lane routing
- **THEN** Linux verifies the full workspace, native PR jobs are not scheduled, and the required check passes only if Linux and repository rules pass.

#### Scenario: Native-sensitive or unknown changes
- **WHEN** a PR changes native apps, shared Rust, shared libraries, pins, lockfiles, native release workflows or unknown paths
- **THEN** the original macOS Rust checks and Flutter golden checks run, and the existing required Rust gate requires both Linux and native Rust success.

#### Scenario: Main and native releases
- **WHEN** a change is merged into main or a native release is built
- **THEN** existing macOS checks, golden host, aggregate native build and native tag release workflow remain intact.

#### Scenario: Failed or missing evidence
- **WHEN** required Linux, repository rules, or applicable native Rust verification fails, is cancelled or has an unknown result
- **THEN** the required check fails rather than treating absent evidence as success.
