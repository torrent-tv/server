## ADDED Requirements

### Requirement: Playback presentation belongs to the current source

On source retirement the player SHALL cease to present the outgoing source's
time, duration and subtitle cues. The replacement SHALL publish its own time
and subtitles. A callback or asynchronous result from the retired source SHALL
leave the replacement presentation unchanged.

#### Scenario: Close a subtitled torrent and open an unsubtitled one in the same page

- **GIVEN** a playing torrent with a visible elapsed time, duration and selected sidecar cues
- **WHEN** the viewer closes it and opens a different torrent without subtitles in the same page
- **THEN** the outgoing time, duration and cues cease to be visible at retirement
- **AND** after the replacement's first advancing audio-ready frame the time is from the replacement and no subtitles are shown

#### Scenario: A retired source's update finishes while the replacement plays

- **GIVEN** a replacement source is playing and a previous-source update is pending
- **WHEN** the previous-source update completes
- **THEN** no previous-source time, subtitle track, menu entry or cue returns
- **AND** time and available subtitles from the replacement can still be presented
