## MODIFIED Requirements

### Requirement: One revisioned deadline follows the viewer action

The page SHALL use the first advancing audio-ready frame as the endpoint through file selection, source statistics and active playback. A deadline SHALL belong to the current action and attempt. The waiting overlay SHALL count down a supported point against its original browser mark. A repeated or out-of-order result SHALL NOT renew, clear or restore a newer deadline. A newer loss of required evidence SHALL clear the old number immediately. The observation of the frame or cancellation SHALL end the corresponding revision.

#### Scenario: A duplicate arrives after time has passed
- **WHEN** a supported result is repeated after the browser clock advances
- **THEN** the remaining duration decreases by the elapsed browser time and has the original deadline
- **AND** the expiry of a still-unconfirmed prediction leaves the time unavailable

#### Scenario: An unavailable result supersedes a point
- **WHEN** the current action loses a required service after displaying a number and an older valid response then arrives
- **THEN** the display stays nonnumeric until a newer complete result arrives

#### Scenario: A late source or old attempt answers
- **WHEN** a source read returns after active playback took over, or a request returns after reconnect, cancellation or a replacement seek
- **THEN** that response cannot change the current endpoint or the observed frame, including when the same file is read again


#### Scenario: Permission to play precedes frame presentation
- **WHEN** the gate releases playback, the current action enters ADVANCING, and a complete supported frame-tail point remains pending
- **THEN** the element may play immediately and the overlay visibly counts down that point, without the waiting spinner
- **AND** observation, cancellation, invalidation or expiry clears the advancing overlay, and a stale or terminal answer cannot restore it
- **AND** a numeric estimate is logged as rendered only when it is visible to the viewer; states that do not show the player cannot render one


#### Scenario: Prepared native seeks never leave ADVANCING
- **WHEN** a prepared native seek obtains a supported pending frame-tail point without entering a waiting state
- **THEN** the overlay starts its own one-shot refresh and counts down the original deadline even with no further media or app-state events
- **AND** duplicates cannot reset or multiply that refresh, replacement actions use their own deadlines, and expiry or a terminal result stops refreshing
- **AND** the playback element receives no extra play request from presenting the estimate
