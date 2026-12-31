## ADDED Requirements

### Requirement: A film that plays from its web seed waits for no forecast

While the element plays a file from an `http:` or `https:` address of its own, no proxy prepares or forecasts it. This goes before what other requirements say of a seek and of a play after one. A seek of the viewer SHALL take no hold, by the player's control or the browser's own, with a connection to a proxy, with none, and with one lost during the seek. The film SHALL play on from the new place as soon as the element can play, in the state `ADVANCING`. A seek of a film that the viewer has paused SHALL leave it paused at the new place in `PAUSED`, and the next play SHALL start at once. A later seek SHALL replace an earlier one.

While the element has no data for its place, the state of a film that is not paused SHALL be `STALLED`. The waiting notice SHALL be shown, for a paused film too, and SHALL go when the element has the picture. A start at a place from the address and a Retry SHALL have no wait but the opening. The page SHALL log `no seek hold: the film plays from its web seed` for each seek.

A film that a proxy serves SHALL wait for its forecast as before, also when its torrent names a web seed, and also after another file played from its web seed.

#### Scenario: The place is there (AC 7)
- **WHEN** the viewer moves a film that plays from its web seed to a place the element can play, forward or back, with a connection, with none, or with one that came after a loss
- **THEN** it plays on from there within a second, in `ADVANCING`, and with no waiting notice

#### Scenario: The place comes later (AC 7)
- **WHEN** the web seed gives the data of the new place 5 s after the seek
- **THEN** the state is `STALLED` with the waiting notice until then, and the film plays on from there

#### Scenario: The connection is lost during the seek (AC 7)
- **WHEN** the connection to the proxy is lost while the element waits for the new place
- **THEN** the wait goes on, no error comes, and the film plays on once the element has the data

#### Scenario: Two seeks (AC 7)
- **WHEN** the viewer moves the film twice, at once, 100 ms or 1 s apart, or again while the element waits for the first place
- **THEN** it plays on from the second place

#### Scenario: A seek while paused (AC 7)
- **WHEN** the viewer moves a paused film, and later plays it
- **THEN** it stays paused at the new place in `PAUSED`, and then plays on from there at once

#### Scenario: A start at a place and Retry (AC 7)
- **WHEN** the film is opened at a place from the address, and is opened again by Retry after the element failed
- **THEN** it plays at that place, and where it failed, and the states are `OPENING` and `ADVANCING` alone

#### Scenario: The proxy serves the film (AC 7)
- **WHEN** the viewer moves a film that comes over the proxy, and the forecast is not ready although the element could play
- **THEN** the film stays held in `SWITCHING`, and plays on when the forecast is ready
