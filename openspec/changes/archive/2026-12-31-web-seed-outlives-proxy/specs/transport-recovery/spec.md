# transport-recovery — delta spec

## ADDED Requirements

### Requirement: A film that plays from its web seed outlives the connection to the proxy

While the element plays a file from an `http:` or `https:` address, playing or paused, the loss of the connection to the proxy SHALL NOT touch it: the picture SHALL NOT stop, the state SHALL stay, and neither the loading screen nor an error SHALL come. No reconnect of the playback SHALL start. This goes before what other requirements say of a loss during playback.

The page SHALL let the dead connection go and start to connect again at once, behind the film and with nothing said on screen. When no proxy comes, the end of that connect SHALL NOT be shown. A file or information that needs a proxy SHALL use the connection that came of it, SHALL join a connect that still runs, and SHALL start a new one when none runs.

A web seed that fails after the loss SHALL end as one that fails with a connection: the player-stopped text with Retry, which opens the film where it was. A film that the proxy serves SHALL be reconnected as before, also when its torrent names a web seed.

#### Scenario: No proxy comes (AC 7)
- **WHEN** a film plays from its web seed, the connection is lost and no proxy comes for 400 s
- **THEN** the film plays on without a stop, its state stays, and no loading screen and no error come

#### Scenario: A proxy comes (AC 7)
- **WHEN** a proxy is there again 30 s after the loss
- **THEN** the page connects to it once, the film plays on, and the same holds for a second loss

#### Scenario: Paused at the loss (AC 7)
- **WHEN** the film is paused when the connection is lost
- **THEN** it stays paused at its place, and plays on from there when the viewer says so

#### Scenario: A file that needs a proxy (AC 7)
- **WHEN** the viewer chooses a file that the browser cannot play from its web seed, while the page connects again, after it has, or after a connect that found no proxy
- **THEN** the file plays over one connection once a proxy is there, and with none the error says that no video source is available right now, with Retry

#### Scenario: The web seed fails after the loss (AC 7)
- **WHEN** the element fails after the loss, and Retry is pressed with a proxy there again
- **THEN** the error says that the player stopped, and the film plays from where it was

#### Scenario: The proxy serves the film (AC 7)
- **WHEN** the connection is lost while the proxy serves a film whose torrent names a web seed
- **THEN** the reconnect runs: the film plays on over the next proxy, and without one the connection-lost screen comes with Retry
