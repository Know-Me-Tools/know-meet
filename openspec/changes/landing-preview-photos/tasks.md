## Implementation
- [x] Optimize all four operator-provided photographs without modifying originals.
- [x] Replace landing tile foregrounds while preserving initials fallback, badges, caption and geometry.
- [x] Add behavior scenarios and browser assertions.

## Verification
- [x] Verify the four viewport sizes in both themes against the pre-change reference. Eight before/after tile rectangles were exactly equal; screenshots inspected.
- [x] Verify image failure, first-party asset loading, and unaffected public entry controls and join routing. Local tests do not create real meetings.
- [x] Run established lint (non-native CI rules), web and release typecheck, 46 unit tests, standard and hosted-mode builds; 14 browser tests on each local bundle.
- [ ] Submit isolated branch to ordinary PR and release workflow; production deploy and live verification remain pending approval/CI.
