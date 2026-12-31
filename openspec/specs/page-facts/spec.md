# page-facts Specification

## Purpose

What the parts of the page know in common: who holds each fact, how it is read, and the names of the events by which they talk.

## Requirements

### Requirement: Each fact of the page has one holder and one writer

The page SHALL hold the file list, the file that plays, the file chosen, the media information and its state in one store, `public/shared/page-facts.js`. Each fact SHALL have one writer. A component SHALL read a fact there and SHALL keep no copy of it, nor of what is computed from it. The media information and the page's debug object SHALL hold nothing of the file list.

#### Scenario: The search for holders (AC 7)
- **WHEN** `git grep` looks in the page's code for a field that holds one of these facts
- **THEN** it finds the store alone, and one writer of each fact

#### Scenario: A second writer (AC 7)
- **WHEN** another component claims or writes a fact that has a writer
- **THEN** an error is thrown and nothing changes

#### Scenario: A release of many files (AC 7)
- **WHEN** a release of 300 files is open and its information has arrived
- **THEN** its files are in the file list alone

### Requirement: A reader has what holds, whenever it began

A reader SHALL be told at once of a fact that is held when it begins, and then once for each write or step that changes a fact it names, in the order in which the readers began. An equal value SHALL be told to nobody.

#### Scenario: A late reader (AC 7)
- **WHEN** the playlist, the system's controls, the tab's title or the player begins after a film plays
- **THEN** it shows what one that was there from the start shows

#### Scenario: A step of several changes (AC 7)
- **WHEN** a release's list and its information are written in one step
- **THEN** a reader is told once and reads both, and the playlist asks only for the names in view

#### Scenario: A change while readers are told (AC 7)
- **WHEN** a reader writes a fact while the readers are being told
- **THEN** the fact is held at once and every reader ends with it

#### Scenario: A reader that fails (AC 7)
- **WHEN** a reader throws
- **THEN** its error is logged, the others are told and the writer goes on

### Requirement: A source that is closed or replaced leaves nothing

When the viewer leaves a source or opens another, the page SHALL end its list, its files and its information.

#### Scenario: Another release over an open one (AC 7)
- **WHEN** a release whose files have the same numbers is opened over the one that plays
- **THEN** no component names a file of it as the one that plays before it does

#### Scenario: A late answer (AC 7)
- **WHEN** information about a release arrives after the viewer closed it
- **THEN** nothing is shown of it

### Requirement: The page's events are described in the contract

Each `CustomEvent` the page dispatches SHALL be a message of the contract's `asyncapi.json`, with `type` its name and `data` its `detail`.

#### Scenario: An event the contract does not have (AC 7)
- **WHEN** the page's code dispatches an event under a name the contract lacks
- **THEN** a test names it

### Requirement: The playlist tells a request from the file that plays

The playlist SHALL set `aria-current="true"` on the row of the file that plays and on no other; after a failure nothing plays, and no row SHALL have it until a file plays again. It SHALL highlight one row at once when the viewer chooses it, and then the row of the file the page opens or plays. A failure SHALL leave that row highlighted; a new list with no file chosen SHALL leave none.

#### Scenario: A click on another file (AC 7)
- **WHEN** the viewer chooses another file and it does not play yet
- **THEN** its row is highlighted, and `aria-current` stays on the row of the file that plays

#### Scenario: The chosen file fails (AC 7)
- **WHEN** the chosen file fails and the viewer goes back to the list
- **THEN** no row has `aria-current`, its row is still highlighted, and a click on it asks for the file again

#### Scenario: A file plays after a failure (AC 7)
- **WHEN** the viewer chooses the failed file or another one, and it plays
- **THEN** its row has `aria-current` and is highlighted

### Requirement: The registry has the page's events and no other

Each event the page dispatches or listens to SHALL have its name in `public/shared/events.js`. An event of the registry SHALL be dispatched by the page and heard by it or, where the registry's tests say so, by a test.

#### Scenario: An event without a name (AC 7)
- **WHEN** the page's code dispatches or hears an event by a constant the registry lacks
- **THEN** a test names it

#### Scenario: A dead name (AC 7)
- **WHEN** the registry has an event that nobody dispatches or nobody hears
- **THEN** a test names it
