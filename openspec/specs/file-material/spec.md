# file-material Specification

## Purpose

How the page reads what the proxy has found in the open file, its chapters, from the proxy's stores.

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
