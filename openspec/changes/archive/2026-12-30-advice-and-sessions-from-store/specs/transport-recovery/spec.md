## MODIFIED Requirements

### Requirement: A session id from the proxy is written escaped in the page's session log lines

The session id in the answer to `POST /api/transcode-sessions` is the proxy's and untrusted (AGENTS.md "Security" rules 1
and 5). The page's `transcode-session create` and `transcode-session release` lines, and its `transcode-session gone` line of a
session that left the proxy's store, SHALL write it escaped for a log line: an id holding a line break gives one line.

#### Scenario: A created and a released session with a forged id are each logged on one line (AC-49)
- **GIVEN** the production `TorrentSession` over a fake transport whose session start answers the id `e79b\n[evt] forged`
- **WHEN** the session is created, and then released
- **THEN** the `transcode-session create` line and the `transcode-session release` line are each one line

#### Scenario: A forged id that leaves the proxy's store is logged on one line (AC-49)
- **GIVEN** the page holding an active session whose id, answered by the proxy, is `e79b\n[evt] forged`
- **WHEN** that id leaves `sessions` of the proxy's store
- **THEN** the `transcode-session gone` line is one line
