# message-contract Specification delta

## MODIFIED Requirements

### Requirement: A page is one sender

Every event of one page load SHALL have the same `source`, `/viewers/<id>`, where `<id>` is the viewer's id that the page also
gives in its requests. That `source` names the viewer to the proxy; the page SHALL send no message `viewer`.

#### Scenario: A reconnect
- **WHEN** the page makes a second `WebRtcProxy`, to the same proxy or another
- **THEN** the events of both, on media and control channels, have the same `source`, and its id is `TorrentSession.consumerId`
