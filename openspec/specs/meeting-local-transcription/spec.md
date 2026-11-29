# meeting-local-transcription Specification

## Purpose
TBD - created by archiving change local-01-consent-and-timed-search. Update Purpose after archive.

## Requirements

### Requirement: KMT-R1 Explicit local model readiness and KMT-R2 requester-only consent

The system SHALL distinguish opting into a disclosed model download from each meeting’s exact grant of transcription and text retention. It SHALL only capture affirmatively authorized sources; late, replaced, unknown or withdrawn sources SHALL be excluded or paused safely. Only the requester SHALL see or retain the transcript. The established local recorder remains separate.

#### Scenario: KMT-1 Operator opts in and the room controls audio intake

- **WHEN** a fresh Chromium profile joins a fictional meeting, opts into the displayed local model and requests transcription, one participant joins late and another withdraws
- **THEN** an independent browser/worker witness finds no model request before opt-in, no unauthorized audio reaches transcription, and no other participant can see or save the private transcript

### Requirement: KMT-R3 Find settled meeting-relative speech

The requester SHALL be able to find already-settled authorized speech by terms and navigate to its meeting-relative time while the call continues. The system SHALL distinguish provisional and settled speech, mark missing/degraded coverage and SHALL NOT move the feature to a cloud provider.

#### Scenario: KMT-2 Catch a missed detail without interrupting

- **WHEN** a scripted fictional participant speaks a known commitment and local capacity is checked while the meeting continues
- **THEN** the requester can find the exact settled quote and observe its timestamp; an independently witnessed capacity failure preserves the call, presents a truthful gap or unavailable state and sends no captured or derived content to a processing service

### Requirement: KMT-R4 Retention and deletion stay in the chosen profile

Consented retained text and derived local search data SHALL reopen only in the requester’s browser profile. Delete SHALL remove the transcript and its derived local data without deleting an independently authorized recording. An incomplete write SHALL NOT be reported as saved.

#### Scenario: KMT-3 Reopen and delete a local transcript without affecting the recording

- **WHEN** the requester leaves a fictional meeting with approved transcript retention and a separately managed recording, then reopens and deletes the transcript
- **THEN** the same profile sees retained text before deletion, another profile does not see it, incomplete saves are honest, and transcript/search artifacts are gone after deletion while the separate recording remains

### Requirement: Hear a word while it is being spoken

The qualified desktop browser SHALL paint the first correct provisional whole word of at least 10 of 20 warmed, consented English utterances within 1,000 ms of admitted acoustic onset and at least 19 of 20 within 2,000 ms. The denominator includes every utterance. It SHALL settle text in its speaker turn, display one timestamp per turn, and identify unknown speakers and coverage gaps honestly.

#### Scenario: MR-1 Hear a word while it is being spoken

- **GIVEN** the open Transcript tab in a live guest room with a prepared local English model, current grants and 20 fixed utterances spanning local and remote tracks
- **WHEN** the authorized participants speak at varied offsets from capture boundaries
- **THEN** the independent paint and admitted-audio witnesses associate each word with this utterance, track and current grant and report all 20 times, errors and misses
- **AND** a sample is eligible when the upper bound of the admitted-onset-to-paint latency interval meets the deadline, and the first correct visible provisional word qualifies for at least 10/20 utterances within 1,000 ms and at least 19/20 within 2,000 ms
- **AND** the user sees a provisional word become settled in the same turn without earlier lines moving
- **AND** an old line, a final-only word or a hidden update cannot score and a withdrawn track supplies no new words

### Requirement: Read earlier turns and return to live

The transcript SHALL follow live speech until the reader scrolls away or searches. It SHALL count distinct newly settled lines while the reader is away and resume following on Jump to live or manual return to the bottom.

#### Scenario: MR-2 Read earlier turns and return to live

- **GIVEN** a live Transcript reader who can see the latest turn
- **WHEN** the reader scrolls up and two further lines settle while one provisional line revises
- **THEN** the reading position stays anchored and Jump to live reports two new lines
- **AND** choosing Jump to live shows the latest line and a subsequent manual return to the bottom also resumes following
- **AND** a reader who stayed at the tail sees no jump prompt and revisions never increment the count

### Requirement: Find each mention in its conversation

Search SHALL find case-insensitive whole words and contiguous phrases in meeting-scoped settled text, in chronological order with one hit per occurrence. It SHALL keep surrounding turns, reveal hits outside the mounted window, show current and total counts, support previous and next and distinguish empty results from a search failure.

#### Scenario: MR-3 Find each mention in its conversation

- **GIVEN** a transcript with exactly two occurrences of “residency” in one earlier settled line outside the mounted window and with surrounding turns
- **WHEN** the reader enters “residency”, presses Enter and Shift+Enter, then clears with Escape
- **THEN** both individual ranges highlight in context, the count advances from 1 of 2 to 2 of 2 and back, and clearing returns to live
- **AND** an exact multiword phrase matches in order and search pauses live following
- **AND** an absent word gives No matches, provisional-only words and reversed phrases produce no hits, and a failed search reports unavailable

### Requirement: Follow captions while looking at video

The room SHALL provide a separate Captions control and high-contrast two-line overlay with source attribution and distinct provisional text. A compact qualified requester SHALL begin with its caption display preference on. Display preference SHALL never authorize recognition, download or capture.

#### Scenario: MR-5 Follow captions while looking at video

- **GIVEN** a qualified requester with capture consent in a live meeting with three distinguishable labelled lines
- **WHEN** the participant turns captions on and alternates between open Transcript and the closed panel
- **THEN** only the latest two lines and the correct speaker labels appear over video in each state
- **AND** a compact qualified requester begins with the caption preference on and can turn it off
- **AND** turning captions off removes the overlay while the call continues, and an unsupported physical phone cannot start recognition or display invented words
- **AND** separate receipts record the qualified desktop caption result, compact-width preference and the physical phone capability result with independent platform dispositions

### Requirement: Control who can transcribe and save

The room SHALL show the requester’s off, downloading, ready, waiting, live, paused, unavailable and recoverable failure states in the panel, including actual download size, progress, cancel, pause/resume and retry as applicable. It SHALL support separate grants for capture and retention. Peers SHALL be able to allow or decline with the panel closed and withdraw via a named top-bar chip and confirmation. Success SHALL follow acknowledgement.

#### Scenario: MR-6 Control who can transcribe and save

- **GIVEN** a requester without prepared assets, an undecided peer whose panel is closed and a peer using an unsupported recognition profile
- **WHEN** the requester opts into the disclosed download and asks everyone to transcribe, and the peers grant consent
- **THEN** progress and cancellation are visible, the waiting list names outstanding grants, and live begins only after all required current grants
- **AND** the peer can cancel withdrawal or confirm it from the chip, and confirmed withdrawal stops admission of that source and clears stale hypotheses before success is shown
- **AND** no pre-grant, excluded late or replaced track enters recognition, decline prevents capture and a subsequent request needs fresh grants

### Requirement: Keep speech and identifiers on the requester’s device

Partial text SHALL remain transient. Searchable unsaved settled text SHALL remain session-local. Only separately authorized, explicitly saved settled lines and their stable meeting-relative identifiers and timing SHALL survive a cold reopen of the originating browser. Derived transcript text and local identifiers SHALL remain off all network and room-data channels.

#### Scenario: MR-8 Keep speech and identifiers on the requester’s device

- **GIVEN** an isolated requester profile, a second profile and independent channel observers with distinct synthetic text and local identifiers
- **WHEN** the requester transcribes, searches, saves authorized settled lines, leaves and reopens History in the same browser and in the second profile
- **THEN** the original profile reopens the authorized text with stable IDs and bounds and the second profile cannot find it
- **AND** independent observers see no text or local IDs in network requests, WebSocket or LiveKit data, and detect each channel’s harmless positive control
- **AND** a capture-only meeting cannot save, provisional and unsaved text leave no durable copy, and an interrupted save never reports success
