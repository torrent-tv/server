# server-text-processing Specification

## Purpose

The server is one process that every viewer uses. This capability states what text from outside (subtitle files, release names,
a proxy's base URL, a season's files, titles) may cost it, so that no such text holds the other viewers.

## Requirements

### Requirement: Text from outside is processed in time proportional to its length

The server SHALL convert subtitle text, read the parts of a release name that its own code reads, trim the proxy's base URL, match a
season's files and normalize a title in time that grows in proportion to the input, with the results those operations gave before.
`guessit` and `anitomy` are bounded by the length of a name instead.

#### Scenario: A subtitle line of opening braces (AC1, AC2)
- **GIVEN** an ASS file whose dialogue text is a long run of `{`
- **WHEN** it is converted, and again at 16 times the length
- **THEN** the second takes less than 64 times the first, and the cues are those of before

#### Scenario: A long Format line with many dialogue lines (AC1)
- **WHEN** an ASS file's column list and its number of dialogue lines both grow 16 times
- **THEN** its conversion takes less than 64 times as long

#### Scenario: Release name, header and season files (AC1, AC2)
- **WHEN** each replaced operation of the release name, the proxy's base URL or the season matching gets input 16 times longer
- **THEN** it takes less than 64 times as long and answers as before, bracket groups in the same order

#### Scenario: A run of combining marks (AC5)
- **WHEN** a title of many combining marks is normalized
- **THEN** the time grows in proportion to its length

### Requirement: Release names are read one per turn of the event loop

The server SHALL read at most one release name per turn of the event loop, over all requests, for every name it reads while answering:
the request's names and episode titles, the container's titles and the names of a provider's results.

#### Scenario: A request at its limits (AC3)
- **GIVEN** an identify request with 24 names and 50 episode titles
- **WHEN** it is answered
- **THEN** other work of the event loop runs between any two names

#### Scenario: Two requests at once (AC3)
- **WHEN** two such requests are answered together
- **THEN** no turn of the event loop reads two names

#### Scenario: A large AniList answer (AC3)
- **WHEN** an AniList answer holds many names
- **THEN** other work of the event loop runs between any two of them

### Requirement: A name longer than 300 characters is not read as a release name

The server SHALL read a name longer than 300 characters, the limit of a name in a request, as an empty name. An AniList name of any
length SHALL still be compared whole with the title searched for.

#### Scenario: A long AniList synonym (AC3)
- **GIVEN** an AniList synonym of 301 characters
- **WHEN** the results are matched
- **THEN** it is not read as a release name, and the other names of the result are matched as before
