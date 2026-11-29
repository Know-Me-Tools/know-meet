# Meeting panel and live transcript

## Why

Participants currently lose reading context when they search, and opening Transcript pushes video down. A guest who missed a word should be able to find both mentions, read what came before them, and return to live speech while staying in the call.

## What Changes

- Place Transcript and Chat in one control-bar-operated panel. Dock it on desktop, overlay it on tablet, and present an expandable sheet on phones.
- Show genuine speaker-attributed provisional words, settle them in place, and give readers follow, occurrence search, and two-line captions.
- Put local model setup and Save inside Transcript. Keep a separate peer consent prompt and withdrawal chip reachable with the panel closed.
- Deliver the web and mobile-web layouts together. Qualify desktop local recognition against the approved beta latency fixture. Enable phone recognition only after qualifying the specific physical profile.

## Capabilities

### Modified Capabilities

- `meeting-local-transcription` gains streaming, follow, contextual search, captions, local retention and visible consent behavior.
- `conferencing-room-ui` gains a shared responsive reading surface and preserves chat delivery and controls across its layouts.

## Impact

The changes affect the React web room, the same-origin speech worklet and worker, browser-local PGlite transcript access, and shared UI primitives. The browser remains the transcription boundary. The phase excludes native apps, History redesign, embeddings, graph search, Ask and recording replay.
