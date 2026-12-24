## ADDED Requirements

### Requirement: Only the subtitle track in use is showing

Of the subtitle tracks of a file only the one the file opened with, or the one the viewer chose, SHALL be `showing` and checked in the
menu, whatever tracks are added later. The browser may turn on a track whose mode has never changed while another one is `showing`.

#### Scenario: Offers of a provider come while a track is shown (AC9)
- **GIVEN** a file that opened with an embedded track
- **WHEN** a provider offers several subtitles, at once or one after another
- **THEN** only the embedded track is `showing` and checked in the menu, and every offer is in the menu

#### Scenario: Subtitle files load while a track is shown (AC9)
- **GIVEN** a file that opened with an embedded track, and several subtitle files in the torrent
- **WHEN** the files load one after another
- **THEN** only the embedded track is `showing` and checked in the menu

#### Scenario: An offer is chosen (AC9)
- **GIVEN** offers of a provider and an embedded track that is shown
- **WHEN** the viewer chooses an offer and its text loads
- **THEN** its text is shown, and it is the only track `showing` and checked

#### Scenario: The text of a chosen offer does not load (AC9)
- **GIVEN** the same, and the text cannot be loaded
- **THEN** the embedded track stays the only one `showing`, the offer stays in the menu, and choosing it again loads its text

#### Scenario: An offer is chosen again (AC9)
- **GIVEN** an embedded track that is shown, and an offer whose load failed, took too long, or was stopped by another choice or by
  choosing the same offer again
- **WHEN** the viewer chooses the offer again, and while its text loads
- **THEN** only the embedded track is `showing` and checked; once the text is there only the offer is, and after a second failure
  only the embedded track still is

#### Scenario: An offer turned on in the browser's own controls while its text loads (AC9)
- **GIVEN** an offer whose text is loading, turned on by the viewer in the browser's own controls, which turn the embedded track off
- **WHEN** the load fails
- **THEN** no track is `showing`, "Off" is checked, and the offer is in the menu until a search without it ends

#### Scenario: Another choice in the browser's own controls while an offer loads (AC9)
- **GIVEN** an offer chosen in the menu whose text is being downloaded, or loaded by the browser
- **WHEN** the viewer turns on another track, or turns subtitles off, in the browser's own controls
- **THEN** that choice stands when the offer's text arrives, in the menu, for the proxy and for the next file, and the offer has no
  track in the `video`

#### Scenario: The same offer chosen again after it was turned on in the browser's own controls (AC9)
- **GIVEN** an offer whose text is loading, turned on by the viewer in the browser's own controls
- **WHEN** the viewer chooses it again in the menu
- **THEN** its text loads, and it is then the only track `showing`; if it does not load, no track is

## MODIFIED Requirements

### Requirement: Subtitle selection menu

The player SHALL provide a captions menu listing every subtitle a file has: the embedded tracks, the subtitle files of the torrent that
could be loaded, and the offers of the providers, each with its label and language, plus an "Off" state. An offer is listed before its
text is loaded, and has no track in the `video` until then.

#### Scenario: Torrent with external subtitles
- **WHEN** a video with matched external subtitle files starts playing
- **THEN** the captions menu lists each track (label including language and
  release group) and selecting one renders its cues

#### Scenario: Subtitles off
- **WHEN** the user selects "Off" in the captions menu
- **THEN** no subtitle cues are rendered

### Requirement: A file opens with at most one subtitle track

When the choice remembered from the previous file has several counterparts in this one, the page SHALL show one of them only: the
first embedded track, or, without one, the first subtitle file that could be loaded, in the plan's order. It
SHALL report that one to the proxy. When it is an embedded track the start SHALL wait for that one; a subtitle file holds no start.

#### Scenario: Two embedded tracks the language and title do not tell apart (AC6)
- **GIVEN** the viewer chose the first or the second of two embedded tracks of one language without a title
- **WHEN** the next file with the same two tracks opens and both have loaded, in either order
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
