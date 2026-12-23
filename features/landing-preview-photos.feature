@release @value-critical
Feature: Photographic meeting preview
  As a visitor preparing to start or join Know Meet
  I want a realistic illustration of a four-person browser meeting
  So I can recognize the experience without starting a call

  Scenario: Four photos in their assigned positions
    Given the home page is loaded
    Then Avery is top-left, Marcus top-right, Jordan bottom-left and Priya bottom-right

  Scenario: Names and active speaker remain visible
    Given the preview photographs have loaded
    Then each lower-left name remains legible
    And Avery alone has the top-right speaking badge

  Scenario: Photo unavailable
    Given the home page is loaded with a failed photo request
    Then that person's initials are shown in the unchanged tile

  Scenario: Responsive layout preserves meeting entry
    Given the home page at a supported mobile, tablet or desktop viewport in either theme
    Then its grid retains the original aspect and composition without horizontal overflow
    And start and join controls remain available

  Scenario: First-party asset loading
    Given the built web site is loaded
    Then all four photos decode from its own origin
    And no requests go to the image generation service
