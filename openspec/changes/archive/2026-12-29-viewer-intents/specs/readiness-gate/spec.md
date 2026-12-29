# readiness-gate Specification delta

## MODIFIED Requirements

### Requirement: A ready moment counts for one subtitle choice

A ready moment SHALL NOT be used for another subtitle choice than the one its answer weighed: not when the current choice is an embedded track and the answer's `subtitles`
does not name its file and track, and not when the current choice needs no read and the answer stated a
pending subtitle. Until an answer weighs the current choice the observation SHALL name `subtitle-choice-not-weighed`.

#### Scenario: Another track was chosen after the last answer (AC4, AC 3.2)
- **GIVEN** a gate with a numeric observation from an answer that names track 1
- **WHEN** the viewer chooses embedded track 2
- **THEN** the observation has no number and names `subtitle-choice-not-weighed`, and an answer that names track 2 makes it
  numeric again with the measured parts kept

#### Scenario: Subtitles off after an answer with a pending subtitle (AC4)
- **GIVEN** an answer whose `subtitles` is pending with a known finish
- **WHEN** the viewer turns subtitles off
- **THEN** the observation names `subtitle-choice-not-weighed` until the next answer

#### Scenario: Subtitles off after an answer without a pending subtitle (AC4)
- **GIVEN** a numeric observation from an answer whose `subtitles` is null or read
- **WHEN** the viewer turns subtitles off
- **THEN** the observation keeps its number

### Requirement: A gate releases only on an answer that knows the current subtitle choice

While the viewer's current choice is an embedded track, neither gate SHALL release on an answer whose `subtitles` does not name that file and track. An answer
that names it SHALL count whether the proxy reads the track or refused it. Turning subtitles off and a subtitle file SHALL NOT hold a gate.

#### Scenario: Another track during a seek (AC4, AC 3.2)
- **GIVEN** a seek gate with a request in flight
- **WHEN** the viewer chooses another embedded track and that request is answered `ready: true` without naming it
- **THEN** the picture stays held with `subtitles-pending`, and a ready answer that names the track releases it
- **AND** while it is held the waiting model is given `ready: false` with the reason `subtitles-pending`

#### Scenario: A track the proxy refuses (AC4, AC 3.2)
- **WHEN** a ready answer names the chosen track with `ready: true` because it cannot be read
- **THEN** the picture is released

#### Scenario: Subtitles off during a seek (AC4)
- **GIVEN** a seek held by a pending subtitle
- **WHEN** the viewer turns subtitles off
- **THEN** the page holds for no subtitle of its own, and a ready answer releases the picture

### Requirement: A gate does not wait for its timer when the subtitle wait has ended on the page

When a gate's last answer was ready and refused only because it did not name the chosen embedded track, and the viewer turns subtitles off or chooses a file, that
answer SHALL release the picture: in the seek gate at once, in the start gate at its next pass.

When a gate's last answer was refused with `subtitles-pending`, by the page or by the proxy, and the viewer has made another choice since that answer was asked for, the gate
SHALL ask again once without waiting for its scheduled ask: the seek gate at once, the start gate at its next pass. The choice is written before that ask, on the same connection.

#### Scenario: The choice was made while the request was in flight (AC2, AC4, AC 3.2)
- **GIVEN** a seek gate that asked at 0 ms, another embedded track chosen at 50 ms and a ready answer at 60 ms that does not name it
- **THEN** the gate asks again at 60 ms, the ask is traced as woken by `subtitle-choice-written`, and a ready answer that names the track releases the picture

#### Scenario: That answer does not name it either (AC2, AC 3.2)
- **WHEN** the answer to the second ask does not name the track
- **THEN** the next ask is the one by the gate's own rule

#### Scenario: Subtitles off, or a file, while the page holds a seek (AC1, AC4)
- **GIVEN** a seek gate whose ready answer at 60 ms the page refused because it did not name the chosen track
- **WHEN** the viewer turns subtitles off, or chooses a file, at 100 ms
- **THEN** the picture is released at 100 ms with no further ask

#### Scenario: Subtitles off while the proxy waits for a track (AC1, AC4, AC 3.2)
- **GIVEN** a gate whose last answer was `ready: false` with the reason `subtitles-pending`
- **WHEN** the viewer turns subtitles off at 200 ms
- **THEN** the seek gate asks at 200 ms and the start gate at its next pass

#### Scenario: The start gate (AC2, AC 3.2)
- **GIVEN** a start gate held by the page for a choice the last answer did not name, with the next ask due in 1400 ms
- **WHEN** the choice was made after that answer was asked for
- **THEN** its next pass asks

#### Scenario: The proxy waits for the subtitle and no choice was made (AC2)
- **GIVEN** an answer `ready: false` with the reason `subtitles-pending`
- **WHEN** no choice was made since it was asked for
- **THEN** the next ask stays the one by the gate's own rule

### Requirement: The proxy is told each subtitle choice once and as it is

The page SHALL write the current choice as the fact `subtitles` of the viewer's store, and a downloaded subtitle file as `{ off: true }`, so that the proxy
drops the embedded track chosen before. Writing the choice that is there already SHALL send nothing. A track that finishes
loading SHALL be shown or not by the choice the viewer has already made, whether or not the text tracks have raised `change`.

#### Scenario: A downloaded file after an embedded track (AC1, AC4)
- **GIVEN** an embedded track the proxy recorded
- **WHEN** the viewer chooses an OpenSubtitles or Jimaku file
- **THEN** the fact is `{ off: true }`, and no gate is held for a subtitle

#### Scenario: A subtitle file beside the video (AC1)
- **WHEN** the viewer chooses a subtitle file of the torrent
- **THEN** the fact is that file's index with `trackIndex: null`

#### Scenario: The menu's choice raises the track event (AC4)
- **GIVEN** the viewer chooses an embedded track in the menu
- **WHEN** the text tracks raise `change` for it
- **THEN** one change is sent

#### Scenario: The chosen track finishes loading before the track event (AC4)
- **GIVEN** the viewer chooses an embedded track in the menu
- **WHEN** that track finishes loading before the text tracks raise `change`
- **THEN** it is shown, and the fact stays that of the choice

#### Scenario: Tracks the language does not tell apart (AC4)
- **GIVEN** two embedded tracks of one language without a title, or a track without a language
- **WHEN** the viewer chooses one of them and the tracks finish loading
- **THEN** only the chosen track is shown, and it is the one in the fact

### Requirement: The running page publishes the current endpoint and its unknown facts

The production browser path SHALL call the completion calculation with current owner-provided action and gate/media/hold/permission/presentation facts, revising or invalidating them when they change. It SHALL expose the resulting endpoint status to the existing observation and waiting consumers, including a named unknown for any missing required fact and a distinct external wait for blocked autoplay or viewer interaction. On completion the observed canonical frame and its timestamp SHALL replace pending status, not pretend that a forecast became exact. A numeric full-frame point SHALL be absent unless all required pending work has valid scoped service/uncertainty support. Unsupported decoder or presentation work, unknown track readiness, invalid time marks, and external waits SHALL leave a full numeric point unavailable. No historical whole-wait or arbitrary correction duration SHALL substitute. A hardcoded absent point without live dependency status or an unused pure helper SHALL NOT satisfy this requirement.

#### Scenario: Continuity is measured but presentation is not (AC4)
- **GIVEN** a real current readiness observation and required media facts whose numerical times are supported, and no scoped model of the remaining decoder/presentation service
- **WHEN** the production consumer processes that observation
- **THEN** the pending full-frame endpoint names the missing decoder/presentation fact and publishes no full numeric point; the readiness forecast retains its existing meaning

#### Scenario: Permission requires the viewer (AC4)
- **GIVEN** the browser refuses autoplay with `NotAllowedError` or the viewer deliberately stops playback
- **THEN** the endpoint reports an external wait, not an estimated viewer reaction time
- **WHEN** permission is granted and advancing audio-ready playback is established
- **THEN** the endpoint records the actual frame mark

#### Scenario: A later action or answer (AC4)
- **GIVEN** a pending endpoint for an action with an earlier numerical readiness observation
- **WHEN** a new target or seek invalidates its predecessor, or fresh current facts identify a new missing prerequisite
- **THEN** the old result cannot label the current endpoint, whose status reflects the new current facts

#### Scenario: The required report of a seek (AC 3.2)
- **GIVEN** a pending seek endpoint that requires the seek's report
- **WHEN** the wait of that seek ends `adopted`, and in a second run the wait of an earlier seek does
- **THEN** the obligation is settled in the first run and not in the second; a reconnect in between writes no new seek

### Requirement: Actual first-frame action evidence preserves causal identity

The opt-in browser wait trace SHALL publish versioned actual-evidence records using the shared contract. The original input is observed before source identity is known; the selected playlist file starts its own wait at the choice, rather than charging the time the viewer spent choosing. The frame action retains its original browser-monotonic mark through revisions and retries. A viewer-authorized Retry after a failed, timed-out or no-frame terminal SHALL explicitly reopen that action at a higher revision and preserve the old terminal; other terminals and late callbacks SHALL NOT reopen it. A distinct seek gesture (even to the same position) supersedes its predecessor; a continuous native seek revision is not a new gesture. A track hold or a verified picture-stopping quality change has an action of its own, not a fabricated wait during continuous playback. Completion SHALL use the original presentation mark of the existing canonical first advancing audio-ready frame and keep any later confirmation separate. Replaced callbacks SHALL NOT settle the current action. Each request SHALL capture its page, action, revision, consumer, the id of the present seek (`seekId`, null while no file is open) and its request identity in one step, before its own asynchronous work; a media request that waits for the answer to a seek SHALL capture them after that wait. An abort SHALL preserve that context; a reissue SHALL preserve page, action, revision, consumer and `seekId` and have a request identity of its own. The page SHALL state the id in the context and in the records `identity` of a request and `clock`, SHALL NOT take it from an address, and SHALL compare it for equality only. The overlay sequence, trace wait and attempt, and pre-file input SHALL be linked by explicit identities. Trace absence SHALL NOT affect playback release or control decisions. On permanent page departure, the browser SHALL end each still-outstanding request observation as cancelled and detach its demand before closing the evidence stream. Later callbacks SHALL NOT settle those observations again or reopen the stream. This retirement SHALL NOT cancel the proxy’s work or alter transport behavior.

#### Scenario: Original and replacement action
- **WHEN** a single-file open is retried or reconnects, or a viewer makes a new seek to an identical target
- **THEN** a retry retains its action origin; a new gesture has its own origin and the previous action ends as superseded
- **AND** the first accepted advancing frame ends only its own action at the actual presentation mark.

#### Scenario: Clock observation of a captured request
- **WHEN** a response supplies the original request and revision and known equal clock epochs with ordered capture brackets
- **THEN** report bounded age using only differences on the same clock; if the identity or interval is missing, mismatched or stale, give an explicit reason instead.

#### Scenario: Requests on both sides of a seek (AC 3.2)
- **GIVEN** a page that sent a request before a file was opened, one under seek `a` and one after seek `b` was written
- **THEN** their contexts have `seekId` null (written, not left out), `a` and `b`, also while `b` is not answered yet

#### Scenario: A media request waits for the answer (AC 3.2)
- **GIVEN** a load that begins while seek `b` is unanswered, with the frame action revised during the wait
- **WHEN** the seek is answered and the request is sent
- **THEN** its context has `b` and the action and revision of that moment

#### Scenario: A media request is sent again on another connection (AC 3.2)
- **GIVEN** a load sent under seek `a` whose connection is replaced
- **WHEN** it is asked again after the page's action and present seek have changed
- **THEN** it has a new request identity, and the action, revision and `seekId` `a` it was first sent with

#### Scenario: A response that names another seek (AC 3.2)
- **WHEN** a response arrives after a seek, or its request scope or its `frameForecast` has another `seekId` than the request was sent with, null included
- **THEN** its `clock` has the `seekId` it was sent with, an explicit reason and no age
- **AND** the reason of a response that arrives after a seek is `stale-revision`
