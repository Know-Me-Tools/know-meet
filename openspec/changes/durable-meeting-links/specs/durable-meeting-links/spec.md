## ADDED Requirements

### Requirement: Enabled button pointer
The web/shared desktop shell SHALL show the pointer for enabled button controls and SHALL NOT represent disabled or busy controls as clickable.

#### Scenario: Interactive controls show hand affordance
- **WHEN** a pointer hovers over enabled text, icon or room control buttons
- **THEN** the effective cursor is pointer and disabled controls remain non-clickable.

### Requirement: Copy meeting links confirms the actual result
The UI SHALL provide visible, accessible success or failure feedback for copying the current meeting link after the clipboard operation completes.

#### Scenario: Copy succeeds
- **WHEN** a guest copies the link from the lobby or the in-room toolbar and the clipboard accepts it
- **THEN** the clipboard contains the current canonical link and a visible success toast confirms it.

#### Scenario: Copy fails
- **WHEN** the clipboard rejects the write
- **THEN** the UI shows corrective feedback and never reports success.

### Requirement: Reusable named rooms (operator approved)
The application SHALL resolve the same explicitly entered canonical name to the same logical room before or after the media room exists, without weakening existing temporary-code validation, creation limits, same-origin guards or token grants.

#### Scenario: Invitation created in advance
- **GIVEN** the organizer has selected a reusable room name and shared its link
- **WHEN** a guest opens this link before any media room exists
- **THEN** the name is admitted through the named-room creation path and the first join creates that exact LiveKit room.

#### Scenario: Re-enter a room after it empties or service restarts
- **GIVEN** a named room previously existed, all guests left, and the admission is expired or absent after restart
- **WHEN** people enter its same name or link
- **THEN** admission is recreated idempotently, participants join the same canonical identity, and the new meeting occurrence remains separate in History.

#### Scenario: Temporary and malformed rooms remain bounded
- **WHEN** a caller requests a token directly for an arbitrary raw room or unissued temporary code, or an invalid name, foreign origin or request over limit is submitted
- **THEN** the existing refusal path returns no token; accepted named tokens retain the incumbent join-only scope and expiry.
