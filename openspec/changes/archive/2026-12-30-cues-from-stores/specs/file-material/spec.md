## ADDED Requirements

### Requirement: The lines of an embedded track are those of its store

The page SHALL show in each embedded text track the lines of the track's store that are not withdrawn, each start and text once, and SHALL change the track only by what differs. It SHALL send no request for the lines of an embedded track and keep no number of
the proxy to ask from. The language read from the text SHALL name a track whose file states none.

#### Scenario: A line changes while the page is away (AC 4.1)
- **GIVEN** a viewer with an embedded track on
- **WHEN** the control connection is lost, the proxy adds a line, changes the end of another and takes a third back, and the connection is made again
- **THEN** the track has exactly the lines of the store, and no request was made

#### Scenario: Lines that arrive before the track element is loaded (AC 4.1)
- **WHEN** the store is synchronized while the element is still loading its empty document
- **THEN** each line is in the track once after that

#### Scenario: Subtitles are off (AC 4.1)
- **GIVEN** no subtitle is chosen and a track states no language
- **WHEN** its store gets lines and `detectedLanguage`
- **THEN** the menu names the language, and the track has its lines when it is turned on

### Requirement: The lines of a restarted proxy replace those before once it has read as much

When another store takes the place of a track's store in the same file, the page SHALL show the lines of both, none twice, until the new store has read at least one cluster and at least as many as the old one. Then it SHALL show the new store's lines only. While both are shown, whether the track is cut and its language SHALL be the new store's. A store named before the new one was synchronized takes over from the last synchronized one by the same rule.

#### Scenario: A restarted proxy whose clock is behind (AC 4.1)
- **GIVEN** a track with the lines of 40 clusters
- **WHEN** a restarted proxy whose clock is 10 minutes behind has read 10 clusters, and later 40
- **THEN** no line is missing or doubled at 10, and at 40 none of the old run is left

#### Scenario: No store is named yet (AC 4.1)
- **WHEN** `material` of the restarted proxy is `{ "tracks": {} }`, and later names a store for the track
- **THEN** the old lines stay from the first to the second

#### Scenario: A line found by the seek's own read (AC 4.1)
- **WHEN** the new store has one line and no cluster yet
- **THEN** that line is shown beside the old ones

### Requirement: The menu marks a cut track

The page SHALL show "incomplete" beside a track whose `track.cut` is true, also when it is the only one.

#### Scenario: A track of 10 001 lines (AC 4.1)
- **WHEN** the proxy keeps 10 000 of them and sets `cut`
- **THEN** these are shown, the menu says "incomplete" for that track, and the next seek is adopted
