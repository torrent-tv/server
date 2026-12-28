## ADDED Requirements

### Requirement: Copy the current playback link

When a shareable source is available, the player SHALL expose a native button
that copies the current video link at the playback position at activation.
It SHALL preserve the existing share URL format and not change playback state.
The button SHALL have no share menu and no copied-specific appearance or timer;
normal hover and keyboard focus styling remain.

#### Scenario: Copy at the current position (AC1)
- **WHEN** the viewer activates the share button by mouse, touch or keyboard
- **THEN** the current base link, including the source, selected file and work
  query parameters when present, is written to the clipboard once, with
  `currentTime` set to the current whole playback second when positive
- **AND** a later activation at a different position uses that new position
- **AND** the playback state is unchanged

#### Scenario: Copy from the beginning (AC1)
- **WHEN** the position is zero, below one second or unavailable
- **THEN** the base link is copied without the `currentTime` query parameter,
  representing the existing start-of-playback behaviour

#### Scenario: A direct control without copied feedback (AC2)
- **WHEN** the viewer activates the share button and the clipboard write succeeds
- **THEN** no share menu opens, the accessible button name remains stable, and
  there is no red/copied feedback or feedback timer, on any activation

#### Scenario: Share source changes or is unavailable (AC3)
- **WHEN** a source reset occurs or no shareable source is available
- **THEN** the share button is hidden and activation cannot copy a stale link
- **AND** a replacement shareable source can be copied with its own position

#### Scenario: Clipboard rejects a write (AC3)
- **WHEN** the clipboard operation rejects
- **THEN** the failure is logged and the player remains usable, with no copied
  appearance or unhandled rejection
