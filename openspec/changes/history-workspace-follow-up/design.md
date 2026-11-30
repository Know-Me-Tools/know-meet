# History follow-up design

## Composed baseline

Use deployed PR #30 source as the integration base. Bring over the owner-scoped History catalog and recording timing from the frozen History candidate. Resolve the nine same-path divergences by preserving shipped windowing, provisional/settled identity, peer leases, backpressure, explicit Save and live search while adding stable retained occurrence/segment identities and capture epoch data. Keep durable History and the live draft distinct.

## H-9 and the landing

Adapt the shared Base UI Sheet for the medium list (cand-001). Use the edge popup and a rail/header offset independent of centered Dialog positioning. Keep focus return on Escape or scrim, and focus the selected reader when navigation closes the list. Preserve list state across layout changes. On desktop use the existing sidebar and reader, on tablet the rail and slide-over, and on phone the full-width list and explicit Back. Use the established token fills and reduced-motion behavior.

Retain the local History matcher (cand-003). Use one grouped recent list, source filters, direct saved-source actions, exact grouped hit links, owner-generation guards, and in-place storage details. A standalone legacy entry remains visibly standalone. Keep the original row defaults. Exact transcript offsets remain based on the original text. Built-in PostgreSQL full-text ranking remains reference-only (cand-004). Escaped results and the title, people, summary-if-real, transcript and directional-chat scopes remain intact. The separately controlled recording action can open a single available local recording or the Recording tab with a choice of clips.

## H-12 and durable provenance

Reuse PGlite 0.5.16, its explicit durable flush adapter and the source-aware migration (cand-002). Keep the original owner store authoritative until independently reopened parity and a persistent old-writer fence are proven. Preserve both interruption points and reconcile the fence-to-promotion interval. Retirement never reverts to a stale source. A readable legacy source must remain usable when migration cannot grow. Hard-full refusal must be visible, retain authority, and permit recovery. Search refresh after legacy mutation must reflect committed data and expire stale hits. Check the approved two native conditions with the real released client on the same origin and a separate cold observer (cand-005).

Keep H-4 interval arithmetic and honest partial/cleared/never/unknown semantics. Keep H-13 consent, captured input epoch and bounded intervals, exact clip identity and independent finalized media decode. The playback action does not assert alignment or start playback automatically. Keep seven-second Undo tied to the exact transaction and flush, and protect separately managed media.

## Boundary

After all production edits are complete, freeze declarative and executable inputs for one integrated B4. Use the same immutable package and isolated external collaborators throughout. The phase contract and fixture definition carry the detailed scope and false-positive controls. Hosted validation, after separate rollout approval, exercises Save, cold reopen, exact passage search, tablet bounds and Samsung navigation.
