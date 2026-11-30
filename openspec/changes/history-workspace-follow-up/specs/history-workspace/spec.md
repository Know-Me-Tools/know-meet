# History workspace

## Purpose

Guests can find and reread material that their own browser retained for a meeting, understand its provenance, and control its lifetime.

The signed History seed carries H-1 through H-11 from the design brief. D5 defers H-6 because the released receive path supplies no file metadata. A fixture-only file card cannot certify H-6. The following IDs make the approved extensions to the seed explicit.

| ID | Design or decision origin |
| --- | --- |
| H-12 | D1 existing catalog, D2 standalone owner-bound legacy entries and D3 recoverable migration and old-writer fencing |
| H-13 | D4 prospective timing provenance and measured evidence for new captures |
| H-14 | Seed transcript reader, find, export and phone Share in implementation prompt §§8–9, subject to D2 owner visibility |
| H-15 | Seed Overview and Rename in §9, D1 local override and D5 truthful conditional producer states |

## ADDED Requirements

### Requirement: Occurrences and authorized local saves

The workspace SHALL list each observed meeting occurrence once and link explicitly retained transcripts by occurrence ID. Each transcript and segment SHALL have stable owner-scoped identity, source order and revision. Recording links SHALL support multiple clips. Ephemeral speech and private agent conversations SHALL stay outside History.

#### Scenario: H-1 Reopen one occurrence with its saved transcript and chat

- **GIVEN** a guest attends two occurrences with the same room code, receives chat in each, explicitly saves permitted words twice in the first and uses ephemeral transcription in the second
- **WHEN** the guest ends the meetings, reopens the browser and opens History
- **THEN** each occurrence has one distinct row, the first opens its latest retained words and its own chat, and the second opens only its own chat
- **AND** a search for the ephemeral marker or words removed by the re-save returns zero results. Opening the latest version preserves identity for unchanged segments.
- **AND** after a full browser restart, an independent owner-authorized observer reopens both durable PGlite stores and the derived index/preview data. It finds the actually saved positive in the authoritative catalog and its index, and finds zero copies of the independently witnessed ephemeral marker in source, destination or derived rows. A hidden UI result alone cannot establish absence.

#### Scenario: H-2 Reach the words in two actions

- **GIVEN** the guest is on the History list and the target occurrence has a retained transcript
- **WHEN** they open its row and select Transcript
- **THEN** the words are readable within those two actions. A chat-only row defaults to Chat, and a row with neither source opens Overview.

### Requirement: Browse and filter local history

The workspace SHALL paginate authorized entries in sets of 50, group them by local day, expose transcript/chat/recording filter chips and distinguish loading, empty and filtered-empty states.

#### Scenario: H-2 Sort, filter and page the list without losing the reading target

- **GIVEN** a fixed local time and timezone with 51 authorized rows spanning Today, Yesterday, Past 7 days and Earlier, including a row just before and another just after local midnight
- **WHEN** the list finishes loading
- **THEN** day boundaries match the fixture calendar, each entry belongs to one bucket and 50 distinct rows appear newest first. “Show 50 more” adds only the 51st row and preserves selection and scroll.
- **AND** Transcript, Chat and Recording chips select meetings with those saved sources. Selecting criteria that yield no rows shows “No meetings match these filters”; Clear filters restores the rows. A meeting ending in a second tab appears in the correct bucket.
- **AND** an independently controlled short read finishing before 300 ms exposes no skeleton. A pending read beyond 300 ms exposes the busy state and skeleton, then clears both when its result appears. A truly empty catalog offers the empty History state.

### Requirement: Search across authorized sources

History SHALL search local titles, observed people, available summaries, retained transcript segments and received or sent chat, group hits by occurrence and support Relevance and Newest. Results SHALL expose source, available speaker, timestamp, audience where applicable, and highlighted escaped text. Every hit SHALL resolve to its authorized current source or show that it became unavailable.

#### Scenario: H-3 Open a specific hit across meetings

- **GIVEN** a distinctive word occurs twice in one speaker's transcript in A and once in B's chat, and A currently filters out that speaker
- **WHEN** the guest searches that word and expands all matches
- **THEN** both meetings appear with the correct counts, highlighted snippets and source labels. Newest sorts descending by meeting start or standalone save time, then ascending by stable typed group identity for equal instants. A reference pair deliberately places the higher-relevance result earlier in time. Switching between Relevance and Newest reverses that pair, and ties retain the same order after reload.
- **AND** selecting the second A hit resets the speaker filter, opens Transcript, scrolls and focuses that exact line with its match highlighted. B's hit opens the matching Chat message.
- **AND** distinct title-only and observed-participant-only queries open their matching group with Title and People labels. Query a distinctive summary term only when an approved real producer supplies it, then open its attributed summary. With no producer, no invented summary or summary hit appears.
- **AND** a never-used word and a word private to two other browsers each yield zero groups or snippets. Clearing search returns to the prior workspace.

### Requirement: Transcript completeness follows observed evidence

History SHALL independently retain source gaps and the producer's incomplete flag, merge successive adjacent or overlapping known gap intervals and count the union once. It SHALL distinguish complete, incomplete, known cleared, never transcribed and unavailable or unknown according to available evidence.

#### Scenario: H-4 Distinguish bounded gaps, incomplete capture and lost evidence

- **GIVEN** reported gaps cover [10,20), [18,25), [25,28) and [40,43) seconds
- **WHEN** the guest opens Transcript
- **THEN** the reader shows two filled gap markers of 18 s and 3 s and explains 21 s of known missing time. Possible causes are described without attributing a particular failure.
- **AND** a transcript explicitly incomplete with no timed gap remains incomplete with unknown missing duration. A prior-retention marker can support a cleared state when the data is absent. Surviving chat alone supports no eviction claim.

### Requirement: Directional chat visibility follows delivery

History SHALL present read-only chat in received or sent order with sender, time and textual audience. Details, indexes, snippets, counts and exports SHALL enforce the same visibility as the retained sources. Received markup and URLs SHALL render as wrapped literal text.

#### Scenario: H-5 Verify both private endpoints and a third browser

- **GIVEN** A, B and C join using separate browser profiles, A sends an Everyone marker and sends B a distinct private marker containing a URL
- **WHEN** all three reopen History and search both markers
- **THEN** all see the Everyone message. A sees “Private to B”, B sees “Private from A”, and C receives no private payload or private history hit, count or preview.
- **AND** the URL is plain text and transcript exports omit chat. A retained marker under another guest owner in the same storage scope yields zero previews or hits for the current owner. If a private agent conversation producer is present, its distinctive text stays outside History.

### Requirement: Confirmed deletion supports a persistent seven-second undo window

Single and bulk deletion SHALL transactionally hide the selected occurrences and their dependent local content from every reader and migration job. Undo before seven seconds SHALL restore the same source identities. At and after the deadline recovery SHALL finish purge. Underlying recording files and their independent library entries SHALL keep their own lifetime.

#### Scenario: H-7 Undo, expiry, failure and cross-tab consistency

- **GIVEN** a meeting has chat, a transcript, searchable passages and a linked playable recording, and a second tab is open
- **WHEN** the guest opens Delete, cancels by Escape, then reopens and confirms
- **THEN** cancellation preserves everything. Confirmation hides the entry, search hits and links in both tabs, moves focus to the next row or heading and announces “Meeting deleted from this browser.”
- **AND** Undo before seven seconds, including after reload within the window, restores the same sources and identifiers. A second deletion left to expire stays absent after reopening and import recovery. The recording remains in Recordings.
- **AND** Delete all repeats the same restoration and expiry checks, announces “History deleted from this browser.” and scopes deletion to accessible content. Both single deletion of a standalone imported transcript and bulk deletion of mixed meetings and standalone entries cover owned rows, indexes and duplicates. Undo before the deadline restores the original standalone route and hit; expiry survives reload and cannot resurrect through migration. A different owner can still reopen their own untouched source. A failed delete retains the entry and shows the error inside the open confirmation.

### Requirement: Storage claims reflect the browser and data scope

History SHALL keep the approved device-only notice reachable before deletion, distinguish History sizes from origin-wide usage and report the actual browser persistence result. Blocked or unavailable storage SHALL have a distinct accessible state.

#### Scenario: H-8 Report protection, capacity and unavailability truthfully

- **GIVEN** separate browser profiles have a grant, a refusal, unavailable persistence support and blocked storage
- **WHEN** the guest opens Saved on this device and requests protection where available
- **THEN** granted and refused answers produce distinct feedback, unavailable support never reports a grant, and blocked storage offers neither save nor delete
- **AND** a refusal alone does not mark content lost. Reopen the same profile and inspect retained words, then reopen an independent fresh profile and verify the marker is absent. Unknown sizes are labeled, and origin estimates are identified by scope.

### Requirement: The adaptive workspace preserves reading state

The responsive web and shared desktop screen SHALL follow the approved History prototypes with DESIGN.md breakpoints and token motion, preserving the open meetings, active section, query, find state, filters and source position across size changes.

#### Scenario: H-9 Read the same passage across widths and themes

- **GIVEN** two meetings and search results are open with an active transcript match
- **WHEN** the guest changes viewport across 375, 768, 1024 and 1440 px in dark and light themes
- **THEN** 375 shows full-screen list/results with bottom navigation and a full-screen meeting without it, with phone sheets and a pinned section strip. At 768 the Meetings button opens a slide-over beside the rail. At 1024 and 1440 the workspace has a collapsible 320 px sidebar, a 72 px labeled-on-focus rail and open-meeting tabs.
- **AND** returning to expanded restores the same tabs, query, section and match. Compare all eight screenshots to the corresponding design reference and capture the phone sheets and medium list. Reduced motion suppresses slides, highlight flash and skeleton shimmer.

### Requirement: Keyboard, semantics and focus support every core action

The workspace SHALL preserve the screen root km-screen-history, read order, named controls, tab/panel relationships and modal focus management. Focus and selection SHALL use token fills or elevation with the required contrast, and text and accessible names SHALL convey state independently of color.

#### Scenario: H-10 Use History entirely from the keyboard

- **GIVEN** keyboard focus starts outside a collapsed or closed meeting list
- **WHEN** the guest presses Cmd/Ctrl+K, searches, clears with Escape, then uses Up, Down, Home, End and Enter in the list
- **THEN** search is focused, the list has one tab stop and opening a row focuses its meeting heading. Left/Right change sections, transcript find supports Enter and Shift+Enter, Cmd/Ctrl+backslash toggles the desktop sidebar and Alt+W closes the active workspace tab.
- **AND** Delete on the focused row opens confirmation with Cancel initially focused. Escape closes the topmost dialog or sheet and returns focus to its opener. The pointer, swipe and keyboard paths lead to the same confirmation.
- **AND** focus-state fill contrast is at least 3:1, control boundary fill contrast at least 3:1, normal text contrast at least 4.5:1, and targets at least 44 px on phone and 24 px elsewhere. Contrast evidence covers both themes.

### Requirement: Device-local navigation and operations

The workspace SHALL use client-side hash navigation for local meeting IDs, sections and recording links. Opening, searching, renaming and deleting SHALL keep identifiers, source text and queries on this device, including diagnostic traffic.

#### Scenario: H-11 Observe the full local workflow

- **GIVEN** distinct synthetic markers identify the occurrence, title, rename, search, transcript and chat, and a captured benign application request confirms the observer is active
- **WHEN** the guest opens the existing meeting hash, opens a section hash, searches, renames and deletes while traffic observation covers outbound URLs, headers, bodies and active message transports
- **THEN** none of these markers occur in outbound traffic. Reloading a valid hash resolves locally, an invalid or missing meeting shows its local not-found state, and recording navigation uses /recordings#recording:<id>.

### Requirement: Recoverable owner-scoped migration with a proven writer fence

The catalog SHALL import only legitimately readable retained legacy entries as standalone records and preserve their content, provenance and original owner. Final promotion SHALL require durable reopened parity, source reconciliation and enforceable exclusion of old writers. No partially verified destination SHALL replace the authoritative source.

#### Scenario: H-12 Preserve identity, reconcile repeats and postpone unsafe promotion

- **GIVEN** a legacy profile holds entries with original IDs, labels and save times, ordered lines, null speakers, timings, gap and incomplete flags, including one whose save time uniquely falls inside a meeting and one with overlapping possible meetings
- **WHEN** the current owner imports, interrupts before and after destination commit, restarts, and repeats after source update and deletion
- **THEN** independently reopened rows match the final accessible source keyset and fields exactly. Imported entries remain standalone, preserve meaningful labels or display “Transcript from [date and time]”, contain no fabricated attendance or clip and appear only once. The list groups each standalone entry under its own owner-scoped transcript identity, with no synthetic meeting occurrence. A hash-addressable standalone reader opens the exact segment from a search hit and resolves it again after a full reload. Rotating the owner then reusing the same fragment and query reveals neither the entry nor its text, count or metadata. Changed and deleted entries never leave stale hits.
- **AND** a quota interruption preserves legacy reads, saves and deletes and exposes pending progress. Rotating or losing the guest key hides the other owner's counts, titles, previews, detail and hits. Cleanup never drops inaccessible owners' data.
- **AND** an old tab in a meeting can finish. A suspended writer that wakes and a cached old build reopened after promotion must be fenced. If either can still write, keep the source authoritative and report promotion blocked. Once promotion succeeds, crash recovery cleans verified old copies and never falls back to a stale source.

### Requirement: Prospective timing evidence

For newly captured content the system SHALL record the relation between accepted audio, settled segment and finalized media using clock epochs, half-open intervals, evidence origin and measured uncertainty. Each clip SHALL describe verified coverage and uncovered or unknown intervals. Existing unanchored media SHALL retain ordinary playback.

#### Scenario: H-13 Measure a known marker against real finalized media

- **GIVEN** a known spoken/audio marker crosses the real input path in an authorized meeting with a delayed recording start
- **WHEN** the utterance settles, recording stops and the finalized file is decoded
- **THEN** evidence traces the accepted samples and monotonic meeting interval to the retained segment and independently observed marker in the playable media, recording meeting and media intervals, epoch, uncertainty and observed alignment error
- **AND** for verified continuous 1:1 coverage from 10:00 at media origin zero, meeting 12:22–12:32 corresponds to media 02:22–02:32. Measured encoder lead-in changes the mapping by its evidenced offset.
- **AND** separated or overlapping clips retain distinct IDs and spans. A source cutoff, interrupted finalization, clock reset or old playable clip without anchors yields bounded coverage or unknown mapping as appropriate. A speech-recognition gap alone never establishes a recording gap. Playback or equal durations alone cannot pass this scenario.

### Requirement: The reader supports finding and taking away retained words

The reader SHALL group timestamped speaker turns, show only observed identities or roles and allow find, speaker filtering, copy and local export in TXT, Markdown and SRT. Phone Share SHALL expose native sharing when supported and a usable local copy or save alternative.

#### Scenario: H-14 Use the reader, exports and phone sharing

- **GIVEN** two known speakers, one unattributed line, repeated matches, a gap, literal markup and a private chat-only marker
- **WHEN** the guest filters to a speaker, finds a repeated word and steps forward and back, then clears find, selects everyone and exports each format
- **THEN** visible matches have highlighted safe text, the current count and focus advance correctly, and clearing restores the reader. Unknown speakers remain unattributed and documented gaps stay distinct.
- **AND** copied and exported words follow the authorized transcript in source order. TXT and Markdown are readable, and SRT has ordered numbered cues with valid time ranges for timed words. No private chat-only marker, invented speaker or fabricated subtitle timing appears.
- **AND** the phone bottom find bar and Share sheet reach the same words. Native share is explicit, cancellation preserves the reader and unavailable sharing leaves copy and save available.

### Requirement: Evidence-based meeting overview and local titles

The overview and details SHALL reflect the actual saved sources, participant observations, recording availability and provenance of notes, summaries and local action ticks. Rename SHALL be a local occurrence override that can be cleared.

#### Scenario: H-15 Rename and distinguish sourced overview from missing producers

- **GIVEN** a guest meeting with received chat, known participants, linked recordings and no note-taker output
- **WHEN** the guest opens Overview, Recording and Details
- **THEN** saved-source links open matching sections, chat count agrees with readable messages, available clips link to the local library, and missing or unknown clips have distinct truthful states. Details shows known code, start, duration, size and transcript state, labeling unknown values.
- **AND** absent notes, summary, assigned actions, roles or word shares never appear as generated facts. Guest and hosted empty states reflect actual authoring and recording eligibility. Where a real retained producer exists, its source and author are identified, a local action tick survives reload, a valid time link targets its exact source, and any displayed word share includes a percentage and a defensible denominator.
- **AND** an inline rename or phone rename sheet saves on Enter and updates the row, tab, heading, search and subsequent export. A fresh room update cannot overwrite it. Escape cancels and saving an empty override restores the original title.

### Requirement: Open saved sources directly from the History landing

The History landing SHALL show one owner-scoped recent timeline of meetings and standalone retained transcripts, with labeled local search, saved-source filters, and direct actions for accessible sources. Saved on this device SHALL provide storage details and bulk deletion with the existing confirmation and Undo.

#### Scenario: H-16 Find a saved passage from the landing after restart

- **GIVEN** a desktop requester records consent for local save and explicitly saves a settled phrase, another profile owns different data, and the same browser has a readable standalone legacy transcript and a separately approved available recording
- **WHEN** the requester restarts the browser, opens History, browses and searches the saved phrase and selects a matching occurrence
- **THEN** the exact retained source and occurrence open with a highlighted match. A known transcript opens with one activation from its visible row action. An accessible recording opens its local detail or clip chooser, with explicit Play. Clearing or Back restores the prior query, filter, focus and position. A result beyond the first browse page remains reachable.
- **AND** an independent cold inspection finds the saved phrase and its stable owner/source IDs. An unrelated owner sees no hit, count, snippet or metadata. Capture-only and provisional text stay absent from retained rows and durable search. A standalone legacy transcript is never attached by timestamp. A receiving phone uses only its own browser-local History, and a partially readable catalog describes the available scope instead of claiming global no matches.

### Requirement: The tablet list is positioned and navigable while open

The tablet meeting list SHALL open within the content viewport beside the rail, with its rows, focus controls and dismiss actions reachable after the transition.

#### Scenario: H-9 Measure the open list at the rail

- **GIVEN** two meetings and one exact transcript hit remain open across a width change
- **WHEN** the guest opens the medium list at 768 px in each theme and the transition has settled
- **THEN** the list sits entirely within the content viewport beside the live rail without horizontal overflow or clipping. Its first and last rows can be reached. Escape and scrim close it and return focus. The original four-width, both-theme, reduced-motion and exact reading-state checks still pass.

### Requirement: Deferred promotion preserves supported legacy operations under native quota

When available storage cannot support promotion, the original store SHALL remain authoritative. Legacy operations within actual source capacity SHALL remain usable, and browser refusal SHALL be disclosed without acknowledging persistence.

#### Scenario: H-12 Distinguish available legacy headroom from physical refusal

- **GIVEN** the released legacy writer and new catalog both use the same disposable browser origin and owner while a native storage fault prevents destination promotion
- **WHEN** the source still has verified room for ordinary operations
- **THEN** the pending state is visible and the real released UI reads an original row, acknowledges only durably committed save/update and delete, and leaves source authority intact. Independent cold reopen corroborates acknowledged state, updated and removed hits, exact source identity, and other-owner retention.
- **AND** when the browser refuses a source write too, it is reported as failed, with a readable original retained where possible, no unsafe promotion or false success, and exact cold recovery when capacity returns. An inability to exercise the headroom case keeps the requirement blocked. The separate Undo and durable promotion controls remain mandatory.
