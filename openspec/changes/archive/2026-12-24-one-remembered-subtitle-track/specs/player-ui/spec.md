## ADDED Requirements

### Requirement: A file opens with at most one subtitle track

When the choice remembered from the previous file has several counterparts in this one, the page SHALL show one of them only: the
first embedded track, or, without one, the first subtitle file that could be loaded, in the plan's order. It
SHALL report that one to the proxy. When it is an embedded track the start SHALL wait for that one; a subtitle file holds no start.

#### Scenario: Two embedded tracks the language and title do not tell apart (AC6)
- **GIVEN** the viewer chose the first or the second of two embedded tracks of one language without a title
- **WHEN** the next file with the same two tracks opens and both have loaded, in either order, whether the text tracks raise `change`
  before or after the deferred application of the mode
- **THEN** only the first is shown, and it is the only one told to the proxy

#### Scenario: An embedded track and a subtitle file alike (AC6)
- **GIVEN** an embedded track and a subtitle file, both of the remembered language and title
- **THEN** only the embedded track is shown, also when the file has loaded first

#### Scenario: Only a subtitle file is the counterpart (AC6)
- **GIVEN** two subtitle files of the remembered language and title and no such embedded track
- **THEN** only the first file is shown

#### Scenario: The first subtitle file cannot be shown (AC6)
- **GIVEN** an `.idx` or `.sub` file the proxy refuses to convert, or a file whose fetch fails, before an `.srt` file, all of the
  remembered language and title
- **THEN** the `.srt` is shown and told to the proxy, and no file after it is
