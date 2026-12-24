# player-ui Specification

## Purpose
TBD - created by archiving change adopt-media-chrome-player. Update Purpose after archive.

## Requirements

### Requirement: Unified player controls
The player SHALL present a media-chrome control bar — play/pause, seek range,
time display, mute/volume, fullscreen — on every playback path (hls.js/MSE and
native HLS). The native `controls` attribute SHALL be removed from the video
element so controls never double up.

#### Scenario: Controls on the MSE path
- **WHEN** playback starts through hls.js with the WebRTC data-channel loader
- **THEN** the media-chrome control bar is shown and native controls are not

#### Scenario: Controls on the native-HLS path
- **WHEN** playback starts via native HLS (Safari without MSE)
- **THEN** the same media-chrome control bar is shown and play/pause/seek
  operate on the video element

### Requirement: Subtitle selection menu
The player SHALL provide a captions menu listing every attached text track
with its label and language, plus an "Off" state. The menu SHALL reflect the
`<track>` elements produced by the existing external-subtitle pipeline without
changes to that pipeline.

#### Scenario: Torrent with external subtitles
- **WHEN** a video with matched external subtitle files starts playing
- **THEN** the captions menu lists each track (label including language and
  release group) and selecting one renders its cues

#### Scenario: Subtitles off
- **WHEN** the user selects "Off" in the captions menu
- **THEN** no subtitle cues are rendered

### Requirement: Close action
The player SHALL show a close button in the top chrome. Closing SHALL stop
playback, release playback resources (pause the video, detach the source) and
return the user to the torrent picker.

#### Scenario: Close during playback
- **WHEN** the user activates close during playback
- **THEN** playback stops and the torrent picker is shown

### Requirement: Playlist integration
The playlist SHALL remain a custom component, SHALL be reachable from the
player control bar for multi-file torrents, and SHALL use the same theme
tokens as the player controls. Selecting another file SHALL switch playback to
that file. While the playlist drawer is open, a click or tap on the player
surface outside the drawer SHALL close it without toggling play/pause.

#### Scenario: Switching files from the playlist
- **WHEN** the user opens the playlist from the control bar and selects a
  different video file
- **THEN** playback of the selected file starts and the subtitle tracks of the
  previous file are cleared

#### Scenario: Click outside the open playlist
- **WHEN** the playlist drawer is open and the user clicks the video area
- **THEN** the drawer closes and the playback state (playing/paused) does not
  change

### Requirement: Light and dark themes
The player UI (controls, menus, playlist, close button) SHALL follow the
system colour scheme via `prefers-color-scheme`, using media-chrome CSS
variables as the single set of design tokens.

#### Scenario: Dark scheme
- **WHEN** the operating system colour scheme is dark
- **THEN** the player controls and playlist render with the dark token set

### Requirement: Settings menu extension points
The player settings menu SHALL support app-defined menu items. Audio-track and
quality items SHALL exist as hidden extension points in this change and SHALL
NOT be visible until their backing features are implemented.

#### Scenario: Extension points in this release
- **WHEN** the settings menu is opened
- **THEN** no audio-track or quality entries are visible

### Requirement: Non-fatal errors stay off-screen
The player UI SHALL NOT surface non-fatal playback errors (e.g. hls.js
`bufferStalledError` during warm-up) on screen; they remain console-only.

#### Scenario: Transient stall during warm-up
- **WHEN** hls.js reports a non-fatal buffering error during playback start
- **THEN** no on-screen status or error element is shown

### Requirement: The position a seek's restart assigns is the player's own move

When `HlsPlayer.seekTo` assigns `currentTime` to restart loading at the seek target, it SHALL record that assignment as
its own move at the target, consumed by the first `seeking` it answers, just before it assigns, so that `wasOwnMove` excuses
that `seeking` and the page does not report it as a viewer's seek. It SHALL record nothing when nothing is assigned, and
its log line SHALL name a seek restart, not a recovery. A `seeking` that no record owns SHALL still be reported.

#### Scenario: One click on the time bar sends one `/seek` (AC-52)
- **GIVEN** the production `createHlsPlayer` with a fake hls.js instance and a fake `HTMLVideoElement` at `readyState` 4 whose
  `currentTime` setter rounds to whole microseconds and fires one `seeking` per assignment; the page's `#moveToPosition` and
  `#reportSeekIntent` cut out of `public/components/loading/loading.js` over a fake session that counts `reportSeek` calls, a
  fake clock and the production `SeekPosition`
- **WHEN** a control request at 3104.4592893 s is handled, the fake session answers, `seekTo` runs, the first `seeking`
  (the control's own assignment) and the second `seeking` (`seekTo`'s) fire, and 400 ms of the fake clock pass
- **THEN** `reportSeek` was called once, the second `seeking` was answered by `wasOwnMove` with `restarted loading at the seek
  target 3104.5s`, and the page logged `restarted loading at the seek target 3104.5s (3104.5s) — not reported as a seek`

#### Scenario: The restart's line names the cause (AC-52)
- **GIVEN** the same player and element, the element at 12.25 s
- **WHEN** `seekTo(3104.4592893, element)` assigns
- **THEN** the log has one line beginning `[torrent-tv][hls] seek restart: position set to 3104.4592893s, the element was at
  12.25s`, and no line `position restored ... after recovery`

#### Scenario: Nothing assigned, nothing recorded (AC-52)
- **GIVEN** the same player and an element whose `currentTime` already equals the target
- **WHEN** `seekTo` runs and a native `seeking` at the target then fires
- **THEN** `wasOwnMove` answers `null` for it and no `seek restart` line was logged

#### Scenario: A restart that waits for metadata records when it assigns (AC-52)
- **GIVEN** the same player and an element at `readyState` 0
- **WHEN** `seekTo` runs, then `loadedmetadata` fires
- **THEN** `wasOwnMove` answers `null` before `loadedmetadata`, the record exists when the assignment is made, and the
  `seeking` that assignment fires is answered once with the seek-restart reason

#### Scenario: A record excuses one `seeking` only (AC-52)
- **GIVEN** the same player after a restart's record was answered once
- **WHEN** a native `seeking` at the same position fires again
- **THEN** `wasOwnMove` answers `null` and the page reports it as a viewer's seek after its debounce

#### Scenario: A viewer's seek away from the target is reported (AC-52)
- **GIVEN** the same player holding the restart's record
- **WHEN** a native `seeking` fires at a position further than 0.01 s from the target
- **THEN** `wasOwnMove` answers `null` and the record is kept

#### Scenario: The rebuild path is unchanged (AC-52)
- **GIVEN** the production player after `recoverMediaError` has put the element back with the rebuild's own record
- **WHEN** the rebuild assigns `currentTime`
- **THEN** the log line is `[torrent-tv][hls] position restored to <s>s after recovery`, and the record is the rebuild's (`consume:
  false`, range up to the start tolerance), not a seek's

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
