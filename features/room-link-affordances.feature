@release @value-critical
Feature: Clear interactive and copy-feedback affordances for meeting guests
  As a guest preparing a video meeting
  I want clickable controls to signal interaction and confirmation that the link copied
  So that I can share the correct URL with confidence

  Scenario: Enabled text and icon buttons show a hand
    Given the hosted home screen and lobby are loaded
    When the pointer hovers over an enabled start or copy link button
    Then the effective cursor is pointer

  Scenario: Copying a link succeeds
    Given the lobby for a synthetic code is open
    When the guest clicks Copy join link and the clipboard accepts the write
    Then the clipboard contains the exact lobby URL
    And a visible success toast confirms the copy

  Scenario: Clipboard permission is denied
    Given the lobby clipboard rejects the write
    When the guest clicks Copy join link
    Then a visible corrective toast is shown
    And no success toast appears
