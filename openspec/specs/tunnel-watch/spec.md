# tunnel-watch Specification

## Purpose

TBD - created by archiving change reconnect-unseen-proxy. Update Purpose after archive.

## Requirements

### Requirement: The page asks whether the server sees the proxy it watches through

While the page holds an open connection to a proxy, it SHALL ask `POST /api/proxy-clients/seen`
with that proxy's id on two events only: the tab becomes visible (`visibilitychange` with
`document.visibilityState` `visible`) and the network comes back (`online`). No timer exists. At most
one question is in flight: a newer event aborts the earlier unanswered question through its
`AbortController`, and an aborted question's answer is dropped. The question is a plain `fetch` to the
server; it SHALL NOT go through the proxy transport, the request ledger or the wait trace.

#### Scenario: The server sees the proxy
- **WHEN** the answer is `{ seen: true }`
- **THEN** nothing is sent to the proxy

#### Scenario: The server does not see the proxy
- **WHEN** the answer is `{ seen: false }` for the proxy still in hand
- **THEN** the page sends that proxy one `{ type: "tunnel-unseen" }` on its control channel and waits for no answer

#### Scenario: The question fails
- **WHEN** the request fails or answers anything but a boolean `seen`
- **THEN** nothing is sent to the proxy and the next event asks again

#### Scenario: The proxy changed while the question was out
- **WHEN** the proxy in hand is another connection when the answer arrives
- **THEN** the answer is dropped

#### Scenario: A newer event while a question is out
- **WHEN** the tab becomes visible while the question of an earlier event has no answer
- **THEN** the earlier question is aborted, its answer (if it comes) sends nothing, and one new
  question is asked

#### Scenario: The tab becomes hidden
- **WHEN** `visibilitychange` fires with the tab not visible
- **THEN** no question is asked

#### Scenario: No proxy in hand
- **WHEN** the page holds no open connection to a proxy at an event
- **THEN** no question is asked

#### Scenario: No timer
- **WHEN** a proxy is in hand and no event occurs
- **THEN** no question is asked, however long that lasts

#### Scenario: Started twice, stopped
- **WHEN** `start()` is called twice, then `stop()`
- **THEN** each of the two listeners was registered once, and both are removed

### Requirement: The hint never touches the player

The check SHALL NOT call, read or depend on the playback session, the video element, the
HLS player, the request ledger or the waiting model, and a failure in it SHALL NOT surface to
the viewer or stop playback. The hint is one message on a channel already open; it creates no
pending request and no connection.

#### Scenario: The hint is sent while the film plays
- **WHEN** the page sends `tunnel-unseen`
- **THEN** no request of the playback session is created, cancelled or delayed, and the
  connection's pending requests are unchanged

#### Scenario: The control channel is closed
- **WHEN** the proxy's control channel is not open when the hint would be sent
- **THEN** nothing is sent and nothing is thrown

### Requirement: The page logs what the server says, at its changes

The page SHALL log one line when the server's answer for the proxy in hand changes between
"sees", "does not see" and "could not be asked": the proxy's id (first 8 characters), the
time since the previous state and, for "does not see", that the proxy was told. It SHALL NOT
log a check whose state did not change.

#### Scenario: The proxy goes away and comes back
- **WHEN** the answers are true, false, false, true
- **THEN** two lines are logged: the first false (with "told the proxy") and the return to true
  (with the time since the first false)
