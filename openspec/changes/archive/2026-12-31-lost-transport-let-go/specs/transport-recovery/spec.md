# transport-recovery — delta spec

## ADDED Requirements

### Requirement: Playback that stops lets a lost connection's transport go

When the page stops playback, it SHALL let the transport go, also when no connection is in hand, unless the connection is open and kept for the next file. The next file or release asked for SHALL be opened over a new connection, and a proxy that is there again SHALL serve it without a Retry first.

#### Scenario: A file is chosen after no proxy was reachable (AC 7)
- **WHEN** a film's connection was lost, no proxy was reachable until the connection-lost screen came, a proxy is there again, and the viewer goes back to the list and chooses a file
- **THEN** a new connection is made and the file plays

#### Scenario: Back from the connection-lost screen (AC 7)
- **WHEN** the same screen is left by the browser's Back to another file of the release, with a proxy there again
- **THEN** a new connection is made and that file plays

#### Scenario: The film is left while the reconnect runs (AC 7)
- **WHEN** a film's connection was lost, and before the reconnect gives up the viewer goes back to the list while another file is being opened, or to the picker, and then opens a file or another release with a proxy there again
- **THEN** a new connection is made and it plays

#### Scenario: An open connection is kept (AC 7)
- **WHEN** a film is left for the picker or the list with its connection open, and another file or release is opened
- **THEN** it is opened over the same connection

#### Scenario: Still no proxy (AC 7)
- **WHEN** a file is chosen while no proxy is reachable yet, that fails, and one is chosen again once a proxy is there
- **THEN** the second choice makes a new connection and the file plays

### Requirement: An opening that gets no connection says so and offers Retry

When an opening ends because no connection to a proxy could be made, the page SHALL say that no video source is available right now and SHALL offer Retry. It SHALL NOT say that the video cannot be played, nor that a connection was lost, also when one opened and ended before the page could use it. A connection lost while a film plays or is being opened SHALL keep its own text. This holds for a first opening, for a file chosen after a lost connection and for Retry itself. An error of the connect that offers Retry with its own text, as for a full server or full proxies, SHALL keep that text. Retry SHALL open what was asked for, at its place. A proxy that connects to the server while the opening waits for one SHALL be taken then, not at the end of the wait. The page SHALL wait for the viewer to allow the local network only when a local address of a proxy was met.

#### Scenario: No proxy comes (AC 7)
- **WHEN** a release is opened by its magnet or with a file, a file is chosen after a lost connection, or Retry is pressed, and no proxy comes until the opening ends
- **THEN** the error screen says that no video source is available right now and offers Retry

#### Scenario: No proxy comes and the local network is denied (AC 7)
- **WHEN** the browser has denied the page the local network, and no proxy comes until the opening ends
- **THEN** the opening ends as without that permission, with the same text and Retry, and a proxy that comes before is taken

#### Scenario: The connection ends at its first ping (AC 7)
- **WHEN** the only proxy's connection opens and ends before it has answered the page's ping, at a first opening
- **THEN** the error screen says that no video source is available right now and offers Retry

#### Scenario: Retry once a proxy is there (AC 7)
- **WHEN** Retry is pressed on that screen, also after another Retry that ended the same way, and a proxy is there
- **THEN** the file plays from its place, or the list is shown when no file was asked for

#### Scenario: A proxy comes during the wait (AC 7)
- **WHEN** a proxy connects to the server while an opening waits for one
- **THEN** the opening goes on over it at once
