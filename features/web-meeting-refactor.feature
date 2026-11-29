Feature: Read and chat in a live web meeting
  Participants can catch up on speech without interrupting the call.

  @MR-1
  Scenario: MR-1 Hear a word while it is being spoken
    Given the open Transcript tab in a live guest room with a prepared local English model, current grants and 20 fixed utterances spanning local and remote tracks
    When the authorized participants speak at varied offsets from capture boundaries
    Then the independent paint and admitted-audio witnesses associate each word with this utterance, track and current grant and report all 20 times, errors and misses
    And a sample is eligible when the upper bound of the admitted-onset-to-paint latency interval meets the deadline, and the first correct visible provisional word qualifies for at least 10/20 utterances within 1,000 ms and at least 19/20 within 2,000 ms
    And the user sees a provisional word become settled in the same turn without earlier lines moving
    But an old line, a final-only word or a hidden update cannot score and a withdrawn track supplies no new words

  @MR-2
  Scenario: MR-2 Read earlier turns and return to live
    Given a live Transcript reader who can see the latest turn
    When the reader scrolls up and two further lines settle while one provisional line revises
    Then the reading position stays anchored and Jump to live reports two new lines
    And choosing Jump to live shows the latest line and a subsequent manual return to the bottom also resumes following
    But a reader who stayed at the tail sees no jump prompt and revisions never increment the count

  @MR-3
  Scenario: MR-3 Find each mention in its conversation
    Given a transcript with exactly two occurrences of “residency” in one earlier settled line outside the mounted window and with surrounding turns
    When the reader enters “residency”, presses Enter and Shift+Enter, then clears with Escape
    Then both individual ranges highlight in context, the count advances from 1 of 2 to 2 of 2 and back, and clearing returns to live
    And an exact multiword phrase matches in order and search pauses live following
    But an absent word gives No matches, provisional-only words and reversed phrases produce no hits, and a failed search reports unavailable

  @MR-4
  Scenario: MR-4 Keep the meeting stage stable
    Given a joined meeting with stable participant tiles, microphone controls and a closed panel
    When the user opens Transcript, switches to Chat, resizes where applicable and toggles the active control closed
    Then desktop video narrows by the dock width with stable vertical layout and both overlays preserve the underlying tile geometry
    And closing an overlay via Escape or scrim returns focus to its invoker and switching preserves the draft and reading position
    But the stage returns to its original bounds on close and opening media Settings remains functional

  @MR-5
  Scenario: MR-5 Follow captions while looking at video
    Given a qualified requester with capture consent in a live meeting with three distinguishable labelled lines
    When the participant turns captions on and alternates between open Transcript and the closed panel
    Then only the latest two lines and the correct speaker labels appear over video in each state
    And a compact qualified requester begins with the caption preference on and can turn it off
    But turning captions off removes the overlay while the call continues, and an unsupported physical phone cannot start recognition or display invented words
    And separate receipts record the qualified desktop caption result, compact-width preference and the physical phone capability result with independent platform dispositions

  @MR-6
  Scenario: MR-6 Control who can transcribe and save
    Given a requester without prepared assets, an undecided peer whose panel is closed and a peer using an unsupported recognition profile
    When the requester opts into the disclosed download and asks everyone to transcribe, and the peers grant consent
    Then progress and cancellation are visible, the waiting list names outstanding grants, and live begins only after all required current grants
    And the peer can cancel withdrawal or confirm it from the chip, and confirmed withdrawal stops admission of that source and clears stale hypotheses before success is shown
    But no pre-grant, excluded late or replaced track enters recognition, decline prevents capture and a subsequent request needs fresh grants

  @MR-7
  Scenario: MR-7 Chat with the intended audience
    Given three independent participants in one room with a public message, a selected private recipient and an unsent draft
    When the sender switches between Transcript and Chat and sends to Everyone and to the selected participant
    Then all three receive the public message, only the sender and recipient see the private conversation, and each private label reflects direction
    And the unread badge tracks incoming messages while Transcript is active and clears on reading, with draft and keyboard navigation preserved
    But the third participant’s actual data deliveries and rendered chat contain no private message and no private unread increment

  @MR-8
  Scenario: MR-8 Keep speech and identifiers on the requester’s device
    Given an isolated requester profile, a second profile and independent channel observers with distinct synthetic text and local identifiers
    When the requester transcribes, searches, saves authorized settled lines, leaves and reopens History in the same browser and in the second profile
    Then the original profile reopens the authorized text with stable IDs and bounds and the second profile cannot find it
    And independent observers see no text or local IDs in network requests, WebSocket or LiveKit data, and detect each channel’s harmless positive control
    But a capture-only meeting cannot save, provisional and unsaved text leave no durable copy, and an interrupted save never reports success

  @MR-9
  Scenario: MR-9 Use the whole meeting interface across web layouts
    Given a guest using the meeting panel at each of the four frozen widths in each theme
    When the guest opens and closes the panel, navigates tabs, searches, expands the phone sheet and operates consent or its truthful unavailable state
    Then the screenshot set and keyboard and focus records show the intended hierarchy, fill contrast, visible control states, readable video and reachable call actions
    And a real phone browser can join, chat, open the compact sheet and respond to a peer’s consent request while local recognition is unavailable
    But the unsupported requester sees the reason and retains working call controls, and desktop emulation alone cannot establish a real-phone claim
    And the desktop and compact-layout evidence is reported separately from the named physical phone receipt for the actual call, chat, sheet and consent flow
