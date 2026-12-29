# proxy-answer-checks Specification

## Purpose

What the page and the server check in a proxy's playlists, fragments and stated waits before hls.js acts on them, and what the
viewer sees when an answer is refused.

## Requirements

### Requirement: A playlist holds only what the proxy writes

The page SHALL check every playlist text before hls.js reads it, in one place, and SHALL refuse a text that holds an HLS tag other than
those the proxy writes, an `EXTINF` or `EXT-X-TARGETDURATION` longer than a browser timer can hold (2147483 s), or a line whose form the
proxy does not write: an address that is not one to three plain names, an `EXTINF` without a number, or an attribute list of `EXT-X-MAP`,
`EXT-X-MEDIA` or `EXT-X-STREAM-INF` other than the proxy's own: its attributes, in its order, with values of its forms;
the address of `EXT-X-MAP` is `init.mp4`. A playlist with a soundtrack
and a variant that names no group SHALL be refused too, and so SHALL a text with a character at which hls.js ends a line and the check does
not: a `\r` without `\n`, U+2028 or U+2029. The check's work SHALL be in proportion to the text.

#### Scenario: The proxy's own playlists (AC2)
- **GIVEN** a media playlist with or without an init segment, one that is still growing, and a master playlist with soundtracks
- **WHEN** hls.js loads them
- **THEN** each reaches hls.js unchanged

#### Scenario: A track title with a number sign (AC2)
- **GIVEN** a master playlist with a soundtrack named `Cut #EXTENDED`
- **THEN** it is accepted

#### Scenario: A tag the proxy does not write (AC1)
- **GIVEN** a playlist with `EXT-X-SKIP`, at the start or in the middle of a line
- **WHEN** hls.js loads it
- **THEN** hls.js does not receive the text

#### Scenario: A duration no timer holds (AC1)
- **GIVEN** a playlist that states a target duration of 2147484 s
- **THEN** it is refused, and one of 2147483 s is accepted

#### Scenario: An address or a group the proxy does not write (AC1)
- **GIVEN** a playlist with an address that holds `..`, with a soundtrack of a group other than `aud` or of none,
  with a soundtrack and a variant that names no group,
  or with an `EXT-X-MAP` that names another file than `init.mp4`
- **THEN** it is refused

#### Scenario: A line that hls.js ends elsewhere (AC1)
- **GIVEN** a playlist with a `\r` that no `\n` follows, with U+2028 or with U+2029, in a comment, a tag's text or a soundtrack's name
- **THEN** it is refused, and one whose lines end with `\r\n` is accepted

#### Scenario: A tag in the middle of a line (AC1)
- **GIVEN** a playlist with a tag the proxy writes inside a comment, an address or a title
- **THEN** it is refused, and the reason names the tag

#### Scenario: A line the proxy does not write (AC1)
- **GIVEN** a playlist with a line of spaces, or with an `EXT-X-MEDIA` that has no `=`
- **THEN** it is refused, and the reason has at most 32 characters of the line

#### Scenario: A short piece (AC2)
- **GIVEN** a growing playlist whose last `EXTINF` is 0.001 s
- **THEN** it is accepted

### Requirement: The samples a fragment states fit in the fragment

The page SHALL check the box headers of every fragment before hls.js reads it. It SHALL refuse a fragment in which a `trun` or `sidx` lists more
entries than its box has room for, a `trun` with samples has no size of them in the fragment, the samples together state more bytes than
the fragment has, or a `tfhd` states a base offset past the end of the fragment. The check's work SHALL be in proportion to the boxes and listed samples that are there, not to a stated count.

#### Scenario: Valid fragments (AC2)
- **GIVEN** fragments with sizes listed per sample, with one size for all, with several runs, and with no samples
- **THEN** each reaches hls.js unchanged

#### Scenario: More samples than the box lists (AC1)
- **GIVEN** a `trun` that states 100,000,000 samples and lists one
- **THEN** the fragment is refused, with no more reads than for a `trun` that states two

#### Scenario: More bytes than the fragment (AC1)
- **GIVEN** a sample that states 4,000,000,000 bytes in a fragment of 116
- **THEN** the fragment is refused

#### Scenario: A base past the fragment (AC1)
- **GIVEN** a `tfhd` that states a base offset one byte longer than the fragment, or of 2^55
- **THEN** the fragment is refused, and one that states a base equal to the fragment's length is accepted

#### Scenario: Other bodies (AC2)
- **GIVEN** an init segment or an MPEG-TS piece
- **THEN** it reaches hls.js unchanged

### Requirement: A caption unit is read no further than its video sample

The hls.js file the server serves SHALL read a caption unit of a video sample at most to the end of that sample, whatever length the unit
states, so that the bytes read for captions are at most those of the fragment. The server SHALL NOT start with an hls.js file in which it
cannot make this change.

#### Scenario: Units that state more than their sample (AC1)
- **GIVEN** a fragment of 16,000 samples, each with a caption unit that states 2,147,483,647 bytes
- **WHEN** hls.js reads it
- **THEN** the bytes it reads for captions are at most the bytes of the fragment

#### Scenario: Valid fragments (AC2)
- **GIVEN** fragments of H.264, with and without a caption unit, and of AV1
- **THEN** hls.js gives the same result as its unchanged file

#### Scenario: Another file of hls.js (AC2)
- **GIVEN** an hls.js file in which an expression to change is missing or found twice
- **THEN** the server's start check fails and names it

### Requirement: hls.js works no longer than the answer is

In the hls.js file the server serves, the work and the memory for a playlist or a fragment SHALL be in proportion to its length, whatever times, durations,
timescales and positions it states. This holds for: bringing a time near the film's position, messages inside a caption unit, the search for the first MPEG-TS
packet, a picture unit continued over several PES, empty MPEG-TS packets, walking a hole in the buffer, naming variants that
differ only in address, and finding whether a caption of the picture (CEA-608) was already shown. The silence filled into one piece SHALL be less than 10 s together. The server SHALL NOT start with an hls.js file in
which it cannot make one of these changes. The page SHALL turn off hls.js's lists of ID3 and event cues, which it does not use, and
SHALL leave its captions of the picture on.

#### Scenario: A stated time far from the film's position (AC1)
- **GIVEN** a fragment with a `tfdt` of 2^63, an event with a timescale of 0, or a film position of 1e12 s
- **WHEN** hls.js reads it
- **THEN** it answers, in one step for each time

#### Scenario: A clock that has turned over (AC2)
- **GIVEN** a time 2^33 ticks before or after the film's position
- **THEN** hls.js gives the same result as its unchanged file

#### Scenario: A message that ends with its unit (AC1)
- **GIVEN** a caption unit with a message that ends where the unit ends and holds the bytes of another
- **THEN** hls.js reads one message

#### Scenario: Long MPEG-TS pieces (AC1)
- **GIVEN** a piece without a program table, one whose picture unit goes on over many PES, or one with empty packets
- **THEN** twice the packets cost less than three times the reads and copied bytes, and the result is that of the unchanged file

#### Scenario: Several gaps in the sound of one piece (AC1)
- **GIVEN** an MPEG-TS piece with three gaps of 9.9 s between its AAC frames
- **THEN** only the first is filled, and a piece with one such gap is filled as by the unchanged file

#### Scenario: Captions of the picture (AC2)
- **GIVEN** a film with captions in the picture, read in order, again from inside a caption, or in stretches out of order
- **THEN** the text track of the `video` has the same cues as with the unchanged file

#### Scenario: Many captions (AC1)
- **GIVEN** twice as many captions, apart in time
- **THEN** the time ranges read are less than three times as many, and hls.js does not search the track for each cue

#### Scenario: Pieces of the proxy's ffmpeg (AC2)
- **GIVEN** fMP4 and MPEG-TS pieces as the proxy's ffmpeg writes them
- **THEN** hls.js gives the same result as its unchanged file

### Requirement: A growing playlist is asked for at most twice a second

The page SHALL wait at least 500 ms between two requests for a growing playlist that is answered at once, however short its last piece is.

#### Scenario: A last piece of 0.001 s (AC1)
- **GIVEN** a playlist without `EXT-X-ENDLIST` that grows with every answer and whose last piece is 0.001 s
- **THEN** the next request is at 500 ms and not before

#### Scenario: A last piece of 1.5 s (AC2)
- **GIVEN** the same playlist with a last piece of 1.5 s and a target duration of 4 s
- **THEN** the next request is at 1500 ms

### Requirement: A refused answer ends the playback attempt and is logged

The page SHALL NOT ask again for a refused playlist or fragment. It SHALL show the viewer the existing message for a file or a player that
cannot continue, during the opening too, and SHALL write one log line with the path, the stated number or tag and the real number.

#### Scenario: A refused fragment while the film is being opened (AC3)
- **GIVEN** a film being opened whose first fragment is refused
- **THEN** the opening ends with the message that the player can't continue, and Retry is offered

#### Scenario: A refused fragment during playback (AC3)
- **WHEN** a fragment is refused during playback
- **THEN** the same message is shown, and the log line has the stated and the real number

### Requirement: A stated wait for a playlist is at most the page's own

The page SHALL wait at most 3000 ms before it asks for a playlist again, whatever `Retry-After` states.

#### Scenario: A long stated wait (AC1)
- **GIVEN** answers 202, 503 or 404 with `Retry-After: 9000000000`
- **THEN** the page asks once in the first 3000 ms and again at 3000 ms

#### Scenario: The proxy's stated wait (AC2)
- **GIVEN** an answer with `Retry-After: 1`
- **THEN** the page asks again after 1000 ms
