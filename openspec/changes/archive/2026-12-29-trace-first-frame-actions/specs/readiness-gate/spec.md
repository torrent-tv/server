## ADDED Requirements

### Requirement: Actual first-frame action evidence preserves causal identity

The opt-in browser wait trace SHALL publish versioned actual-evidence records using the shared contract. The original input is observed before source identity is known; the selected playlist file starts its own wait at the choice, rather than charging the time the viewer spent choosing. The frame action retains its original browser-monotonic mark through revisions and retries. A viewer-authorized Retry after a failed, timed-out or no-frame terminal SHALL explicitly reopen that action at a higher revision and preserve the old terminal; other terminals and late callbacks SHALL NOT reopen it. A distinct seek gesture (even to the same position) supersedes its predecessor; a continuous native seek revision is not a new gesture. A track hold or a verified picture-stopping quality change has an action of its own, not a fabricated wait during continuous playback. Completion SHALL use the original presentation mark of the existing canonical first advancing audio-ready frame and keep any later confirmation separate. Replaced callbacks SHALL NOT settle the current action. Each request SHALL capture its page, action, revision, consumer, viewing generation and request identity before asynchronous work and preserve that context on abort or reissue. The overlay sequence, trace wait and attempt, and pre-file input SHALL be linked by explicit identities. Trace absence SHALL NOT affect playback release or control decisions. On permanent page departure, the browser SHALL end each still-outstanding request observation as cancelled and detach its demand before closing the evidence stream. Later callbacks SHALL NOT settle those observations again or reopen the stream. This retirement SHALL NOT cancel the proxy’s work or alter transport behavior.

#### Scenario: Original and replacement action
- **WHEN** a single-file open is retried or reconnects, or a viewer makes a new seek to an identical target
- **THEN** a retry retains its action origin; a new gesture has its own origin and the previous action ends as superseded
- **AND** the first accepted advancing frame ends only its own action at the actual presentation mark.

#### Scenario: Clock observation of a captured request
- **WHEN** a response supplies the original request and revision and known equal clock epochs with ordered capture brackets
- **THEN** report bounded age using only differences on the same clock; if the identity or interval is missing, mismatched or stale, give an explicit reason instead.
