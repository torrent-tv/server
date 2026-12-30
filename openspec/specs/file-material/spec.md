# file-material Specification

## Purpose

How the page reads what the proxy has found in the open file, its chapters and subtitle lines, from the proxy's stores.

## Requirements

### Requirement: The page reads the stores its proxy names

For each store that `material` of a synchronized `viewing.sync` replica of the open file names, the page SHALL keep one replica and read it over every connection that names it. It SHALL ignore an event of a store that is not named. A refused store SHALL cost only its own content.

#### Scenario: The connection is lost and made again (AC 4.1)
- **WHEN** the control connection ends and another one names the same store
- **THEN** what was shown stays, and only what changed is transferred

#### Scenario: A store is refused (AC 4.1)
- **WHEN** a record of a track's store does not match the contract
- **THEN** what that store held goes, if it was the one shown, and stays if the refused one was to take its place; no connection is closed, and seeks, chapters and the other tracks go on

#### Scenario: Another file (AC 4.1)
- **WHEN** the viewer opens another file and an event of the first file's store arrives late
- **THEN** it changes nothing

### Requirement: Another file has nothing of the one before

When the viewer chooses another file, the page SHALL close the stores of the one before at once, also while no proxy is reached. The same file resumed or opened again SHALL keep what is shown.

#### Scenario: Another file while no proxy is reached (AC 4.1)
- **GIVEN** chapters on the timeline and a lost connection
- **WHEN** the viewer chooses another file
- **THEN** the timeline and the panel have no chapters of the file before, and no click there asks for a seek

#### Scenario: The same file again (AC 4.1)
- **WHEN** the viewer chooses the file that is on, or resumes it with Retry
- **THEN** the chapters stay until another store takes their place

### Requirement: The wait for a store is in the log

The page SHALL write `[material] waits store=<id> chapters|track=<n>` when a named store begins to be waited for, and `[material] wait store=<id> chapters|track=<n> ended=synchronized|connection-lost|file-closed|unnamed|refused ms=<n>` when the wait ends, with no timer. A store once synchronized or refused SHALL NOT be waited for again.

#### Scenario: A store arrives (AC 4.1)
- **WHEN** a store is named and synchronized 1 500 ms later
- **THEN** there is one line when it was named and one with `ended=synchronized ms=1500`

### Requirement: What is shown stays until another store takes its place

While the file is open, a store that is named no longer SHALL stay shown until another store named for the same chapters or the same track takes its place. Only closing the file or a refusal of that store SHALL end it otherwise.

#### Scenario: Old names, none, new names (AC 4.1)
- **GIVEN** chapters and the lines of a track on screen
- **WHEN** `material` becomes `{ "tracks": {} }`
- **THEN** both stay on screen
- **WHEN** `material` then names other stores for them
- **THEN** each is replaced by the rule for its kind, and nothing was empty in between

### Requirement: The chapters come from the store

The page SHALL show the sections of the chapters store that are not withdrawn, in the order of their keys, and SHALL send no request for chapters. When another store takes its place for the same file, the page SHALL show the one before until the new one has a `state` that is neither `pending` nor `error`. Only a shown store that is neither `pending` nor `error` SHALL be kept against a new one that is.

#### Scenario: The chapters change while the page is away (AC 4.1)
- **WHEN** the proxy adds a chapter while the control connection is lost
- **THEN** it is on the timeline after the reconnect, and no request to `/chapters` was made

#### Scenario: A restarted proxy whose clock is behind (AC 4.1)
- **GIVEN** chapters on the timeline
- **WHEN** a restarted proxy whose clock is 10 minutes behind names a new store that is `pending`, and then `available`
- **THEN** the timeline keeps the old ones until then, and has only the new ones afterwards

#### Scenario: The new store has an error (AC 4.1)
- **GIVEN** chapters on the timeline
- **WHEN** another store for the same file is named and its `state` is `error`
- **THEN** the old ones stay

#### Scenario: The shown store has nothing to keep (AC 4.1)
- **GIVEN** a shown chapters store whose `state` is `error`
- **WHEN** another store for the same file is synchronized and its `state` is `pending`
- **THEN** the page shows `pending`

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
