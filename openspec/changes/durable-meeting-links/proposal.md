## Why

People cannot rely on an invite sent before a KnowMeet room exists because current temporary codes are random and expire. Some copy actions succeed silently, and enabled controls need a consistent pointer affordance. Make future and repeated meetings easy to enter without changing existing temporary meeting semantics or release practices.

## What Changes

- Ensure all enabled button controls in the hosted web/shared Tauri UI have pointer affordance; disabled/inert controls remain visibly non-clickable.
- Confirm actual clipboard writes of room links from lobby and room controls with the existing branded toast and accessible feedback. Failure gives corrective feedback, not success.
- Operator-approved: explicit reusable named-room mode, clearly labeled as guest-accessible by name, alongside generated temporary codes. Canonical room name is stable and server-admitted idempotently with existing limits. Direct-link and re-entry recreate an expired admission before the existing narrow token is requested. No always-running empty media room.
- Preserve guest permissions, random-code negative controls, same-origin guards, rate/capacity bounds, recording consent and per-meeting History.

## Impact

Affected packages: shared UI/CSS, Web presentation, domain/application meeting ports, token service and existing release BDD; Tauri shares React. No new dependencies or alteration to established build/release infrastructure. Production via existing CI/image/digest/Argo path. No rollout until approved scope and green evidence.
