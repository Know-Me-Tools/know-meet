## 2. UI implementation
- [x] 2.1 Implement enabled-pointer and clipboard feedback
  - Evidence: targeted baseline (87 passed); current hosted lobby copy success/failure tests fail specifically at missing visible toast, not clipboard write. Candidate source uses the existing design kit and preserves the random-room path. KBD implementation boundary passed; integrated candidate verification is not yet performed.

## 3. Named meeting implementation
- [ ] 3.1 Implement operator-approved reusable named-room access
  - Operator approved explicitly guest-accessible named rooms; no separate credential. Preserve scoped admission and never interpret an arbitrary raw room name as a signed room identifier. Preserve random codes, same-origin, rate and capacity, narrow grants, and occurrence-specific History; add cold/expired/restart, concurrent and negative scenarios.

## 4. Verification and release
- [ ] 4.1 Verify all requirements and deploy through existing workflow
  - Complete scoped implementation; run existing tests/typecheck/build, browser BDD including both copy outcomes and disabled controls, independent review, normal PR checks, production image/digest rollout and public disposable-room verification. Record reflection and acceptance separately; no change to release infrastructure.
