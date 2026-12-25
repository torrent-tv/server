# page-responsiveness Specification

## Purpose

What an opened torrent, a proxy or a metadata answer states is worked on by the page's main thread. That work takes
time in proportion to the size of the input, so that a large input does not stop the viewer's tab, playback included.

## Requirements

### Requirement: The page's work on stated text and lists is proportional to its size

For what an opened torrent, a proxy or a metadata answer states, the page SHALL take time proportional to the size of the
input in the places below, n log n where it sorts, and SHALL NOT limit that size. A timed test of a place measures it at `n`
and `16n`, takes the least of several runs and passes below a ratio of 64.

#### Scenario: File names (AC1)
- **GIVEN** video names of `[` characters with no `]`, a long run of separators, or many bracketed parts
- **WHEN** the lists of a torrent's files are made at `n` and `16n`
- **THEN** the ratio of the times is below 64

#### Scenario: A track title (AC1)
- **GIVEN** a title with a language token and a long run of separators that does not end it
- **WHEN** its language information is read at `n` and `16n`
- **THEN** the ratio of the times is below 64

#### Scenario: A request path (AC1)
- **GIVEN** a path that repeats `/transcode/`
- **WHEN** the wait trace reads its process at `n` and `16n`
- **THEN** the ratio of the times is below 64

#### Scenario: Playlist folders and episode titles (AC1)
- **GIVEN** many files of one folder, and many titled episodes of one season
- **WHEN** the playlist rows and the episode evidence are made at `n` and `16n`
- **THEN** each ratio of the times is below 64

#### Scenario: Chapters (AC1)
- **GIVEN** sections with as many parent ids, one long parent chain, one long cycle, and many sections of one id
- **WHEN** the intervals and the current section are worked out at `n` and `16n`
- **THEN** each ratio of the times is below 64

#### Scenario: Subtitle tracks (AC1)
- **GIVEN** many tracks of one language: alike, each of its own team, and each of its own source
- **WHEN** the subtitle menu is made at `n` and `16n`
- **THEN** each ratio of the times is below 64

#### Scenario: Audio tracks (AC1)
- **GIVEN** many audio tracks of one language with equal labels
- **WHEN** the audio menu is made at `n` and `16n`
- **THEN** the ratio of the times is below 64

#### Scenario: Embedded subtitle tracks (AC1)
- **GIVEN** a plan with many embedded subtitle tracks
- **WHEN** they are added for the opened file
- **THEN** the subtitle menu is published once for them

#### Scenario: Turning subtitles on (AC1)
- **GIVEN** many tracks, none of which the file opens with
- **WHEN** the viewer toggles subtitles at `n` and `16n`
- **THEN** the ratio of the times is below 64

#### Scenario: Many requests (AC1)
- **GIVEN** many requests opened and closed
- **WHEN** the request ledger records them at `n` and `16n`
- **THEN** the ratio of the times is below 64

#### Scenario: Chapter panel (AC1)
- **GIVEN** one chain of nested chapters
- **WHEN** the panel is drawn at `n` and `16n` levels
- **THEN** the ids of its lists are distinct and their total length at `16n` is below 64 times that at `n`

#### Scenario: Seasons (AC1)
- **GIVEN** many files, each of its own season of the work
- **WHEN** their seasons are asked for at `n` and `16n`
- **THEN** the ratio of the times is below 64

#### Scenario: Long lists (AC1)
- **GIVEN** 200,000 subtitle tracks, files of one folder, proxy operations or provider offers
- **WHEN** the menu, the playlist, the waiting text or the offers are made
- **THEN** none of them throws

### Requirement: The results of those places are unchanged

Names, languages, request processes, playlist rows, episode evidence, chapter intervals, the current chapter, the subtitle
and audio menus, the track turned on, the request ledger and the season requests SHALL be what they were for the same
input, except as the next requirement states.

#### Scenario: Nested brackets (AC2)
- **GIVEN** the videos `[G [x]] Show 01.mkv` and `[G [x]] Show 02.mkv`
- **THEN** they are shown as `] Show 01` and `] Show 02`

#### Scenario: A shared part behind an open bracket (AC2)
- **GIVEN** the videos `x [1080p] 1.mkv` and `[y[1080p] 2.mkv`
- **THEN** they are shown as `x 1` and `[y 2`

#### Scenario: A cycle of chapter parents (AC2)
- **GIVEN** sections whose parents form a cycle, with a section hanging below it
- **WHEN** they cover the current position
- **THEN** the chapter named current is the one named before the change

#### Scenario: Equal labels (AC2)
- **GIVEN** subtitle tracks that no field tells apart
- **THEN** their menu rows keep equal labels, in the order of the input

#### Scenario: Generated input (AC2)
- **GIVEN** input generated from a fixed seed, with brackets never nested in file names
- **THEN** each place returns what the earlier function returned

### Requirement: A shared part is read from the name as it stands

A bracketed part that every video's name holds SHALL be cut where it stands in the name. Text joined by a cut SHALL NOT be
read again as another part.

#### Scenario: A part spelled only after a cut (AC2)
- **GIVEN** the videos `[z] [a b] 1.mkv` and `[a[z]b] 2 [a b] [z].mkv`
- **THEN** they are shown as `1` and `[a b] 2`
