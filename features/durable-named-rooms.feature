@release @value-critical
Feature: Reusable public room names
  As a meeting organizer
  I want to share a stable name before anyone starts a meeting
  So that every guest can return to that logical room even after a prior meeting ends

  Scenario: A cold invitation and independently entered name converge
    Given a new reusable room name has no admission or media room yet
    When a guest opens its URL and joins, and another independently enters the name in the named-room form
    Then both see the same canonical room and each other
    And the in-room copy action confirms the identical invitation URL
    When everyone leaves and one guest opens the invitation again
    Then that guest joins the same named room

  Scenario: Named admission survives expiry or restart by recreation
    Given a named admission has expired or the token service has restarted
    When the same name is admitted through the existing bounded create endpoint
    Then the canonical name is unchanged and the token grants only that room
    And temporary unissued codes and arbitrary raw paths are still refused
