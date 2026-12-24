## ADDED Requirements

### Requirement: The subtitles key turns the viewer's own track back on

When no subtitle is shown, the subtitles key SHALL turn on the track the viewer chose last in this file, in the menu or in the
browser's own controls; without such a choice the track the file opened with, or would open with while its tracks are loading; and
without one the first in the menu.

#### Scenario: The subtitles key after the opening (AC7)
- **GIVEN** a file that opened with one of several subtitle tracks, in which the viewer has chosen none since
- **WHEN** the viewer presses the subtitles key twice
- **THEN** that track is turned off, then shown again

#### Scenario: The subtitles key after a choice in the browser's own controls (AC7)
- **GIVEN** three embedded tracks, a file that opened with the second, and the third picked by the viewer in the browser's own controls
- **WHEN** the viewer presses the subtitles key twice
- **THEN** the third track is turned off, then shown again
