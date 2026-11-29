# conferencing-room-ui Specification

## Purpose
TBD - created by archiving change wc04-share-and-chat-ui. Update Purpose after archive.

## Requirements

### Requirement: Room UI exposes share, chat and audio start

The system SHALL satisfy the following. The meeting room offers share, chat with an explicit audience and an Enable audio prompt, accessible under WCAG 2.2 AA and Flat 2.0.

#### Scenario: Case 1

- **WHEN** a participant opens the chat composer
- **THEN** the audience is shown and defaults to Everyone

#### Scenario: Case 2

- **WHEN** playback is blocked
- **THEN** an Enable audio control is shown and one activation starts remote audio

### Requirement: Keep the meeting stage stable

The room SHALL place Transcript and Chat in one panel. Desktop widths of at least 1024 px SHALL dock it at 400 px initially with pointer and keyboard resize between 320 and 560 px. Widths from 600 through 1023 px SHALL overlay it on the right. Narrower widths SHALL show a roughly 60% bottom sheet with an accessible full-height action.

#### Scenario: MR-4 Keep the meeting stage stable

- **GIVEN** a joined meeting with stable participant tiles, microphone controls and a closed panel
- **WHEN** the user opens Transcript, switches to Chat, resizes where applicable and toggles the active control closed
- **THEN** desktop video narrows by the dock width with stable vertical layout and both overlays preserve the underlying tile geometry
- **AND** closing an overlay via Escape or scrim returns focus to its invoker and switching preserves the draft and reading position
- **AND** the stage returns to its original bounds on close and opening media Settings remains functional

### Requirement: Chat with the intended audience

The Chat tab SHALL preserve existing WC-2 and WC-3 delivery, audience selector, Everyone and directional private labels, unread badges and the existing release selectors. Switching tabs SHALL retain an unsent draft and expose unread messages from the other tab.

#### Scenario: MR-7 Chat with the intended audience

- **GIVEN** three independent participants in one room with a public message, a selected private recipient and an unsent draft
- **WHEN** the sender switches between Transcript and Chat and sends to Everyone and to the selected participant
- **THEN** all three receive the public message, only the sender and recipient see the private conversation, and each private label reflects direction
- **AND** the unread badge tracks incoming messages while Transcript is active and clears on reading, with draft and keyboard navigation preserved
- **AND** the third participant’s actual data deliveries and rendered chat contain no private message and no private unread increment

### Requirement: Use the whole meeting interface across web layouts

The room SHALL use the approved Know Meet tokens and responsive design in light and dark themes at 375, 768, 1024 and 1440 CSS px. It SHALL support keyboard focus, labelled controls, announced state changes, reduced motion and accessible touch controls. Phone browsers SHALL retain the full meeting, chat and consent UI independently of local recognition qualification.

#### Scenario: MR-9 Use the whole meeting interface across web layouts

- **GIVEN** a guest using the meeting panel at each of the four frozen widths in each theme
- **WHEN** the guest opens and closes the panel, navigates tabs, searches, expands the phone sheet and operates consent or its truthful unavailable state
- **THEN** the screenshot set and keyboard and focus records show the intended hierarchy, fill contrast, visible control states, readable video and reachable call actions
- **AND** a real phone browser can join, chat, open the compact sheet and respond to a peer’s consent request while local recognition is unavailable
- **AND** the unsupported requester sees the reason and retains working call controls, and desktop emulation alone cannot establish a real-phone claim
- **AND** the desktop and compact-layout evidence is reported separately from the named physical phone receipt for the actual call, chat, sheet and consent flow
