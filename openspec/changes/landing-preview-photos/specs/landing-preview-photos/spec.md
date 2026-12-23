## ADDED Requirements

### Requirement: First-party meeting preview photographs
The public home and shared desktop rendering SHALL show the provided preview photos in the unchanged grid, retaining text labels and active speaker decoration.

#### Scenario: Four photos
- **WHEN** the home page opens
- **THEN** Avery, Marcus, Jordan and Priya appear top-left, top-right, bottom-left and bottom-right respectively using their matching repository-owned WebP files.

#### Scenario: Indicators remain visible
- **WHEN** the photos load
- **THEN** names are visible at the bottom-left and Avery alone has the top-right speaking badge, while photos use a natural centered crop.

#### Scenario: Failed photo
- **WHEN** any photo fails to load
- **THEN** its initials replace it in the unchanged tile with labels retained.

#### Scenario: Responsive composition
- **WHEN** the home page is viewed at 390, 768, 1440 or 1920 CSS pixels in either theme
- **THEN** the grid retains its original geometry, no horizontal overflow occurs and meeting controls remain available.

#### Scenario: Production loading
- **WHEN** the built site is loaded
- **THEN** all four images load from the site's own origin, without references to external generation services or local download paths.
