## ADDED Requirements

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
- **THEN** that response cannot change the current endpoint or the observed frame, including when the file and generation were reused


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

### Requirement: The displayed point requires supported work up to the canonical frame

The browser SHALL preserve the asymmetric capture age interval and evaluate all required dependencies on its own monotonic clock. Only a complete supported frame forecast SHALL display a number. The page SHALL retain diagnostic reasons, support and intervals independently. No readiness decision SHALL depend on the displayed forecast.

#### Scenario: Asymmetric transport
- **WHEN** the clocks have different origins and transit in each direction can differ
- **THEN** source and progress keep the full range of possible ages, and uncertainty without a supported point remains nonnumeric
- **AND** invalid epochs or impossible marks cannot provide a required time

#### Scenario: All remaining work is supported
- **WHEN** the running page has matching service evidence for the last operation and every prerequisite is satisfied or supported
- **THEN** the waiting overlay displays the full forecast and logs its action, revision and original deadline

#### Scenario: Only delivery is measured
- **WHEN** first required fragments, safe readiness or a gate observation have finite times but required presentation or audio evidence is missing
- **THEN** the endpoint names the missing fact, the estimate stays absent and the readiness and cushion messages remain available
