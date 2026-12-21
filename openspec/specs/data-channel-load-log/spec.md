# data-channel-load-log Specification

## Purpose

TBD - created by archiving change stats-load-log. Update Purpose after archive.

## Requirements

### Requirement: Every source stats request over the data channel is logged when it completes

For every completed data-channel request whose path is `/api/sources/<key>/stats`, with or without a query, the page
SHALL write one console line `[dc-load] <path> requestId=<id> bytes=<n> waitMs=<n> transferMs=<n>`, whatever the
body size, with the path as it was requested (query included). Other paths SHALL be logged as before.

#### Scenario: A stats request writes a line (AC-13)
- **GIVEN** a connected `WebRtcProxy` with fake peers and channels, and a captured `console.debug`
- **WHEN** the page fetches `/api/sources/torrent%3Aabc/stats?fileIndex=0` and the proxy answers it with a 2-byte
  body
- **THEN** one debug line begins `[dc-load] /api/sources/torrent%3Aabc/stats?fileIndex=0 requestId=<that request's id>`

#### Scenario: A stats request with the metadata-wait query writes a line (AC-13)
- **GIVEN** the same setup
- **WHEN** the page fetches `/api/sources/torrent%3Aabc/stats?fileIndex=0&consumer=viewer&generation=1` and it is
  answered
- **THEN** one debug line begins with that full path

#### Scenario: Other small requests and near paths write none (AC-13)
- **GIVEN** the same setup
- **WHEN** the page fetches `/api/viewers/viewer/forecast`, `/api/sources/torrent%3Aabc/stats/extra` and
  `/api/sources/torrent%3Aabc/statsx`, each answered with a 2-byte body
- **THEN** no `[dc-load]` line is written for them

#### Scenario: The lines that existed are unchanged (AC-13)
- **GIVEN** the same setup
- **WHEN** the page fetches `/api/transcode-sessions/session-1/progress` and `/transcode/output/seg0.m4s`, each
  answered
- **THEN** each writes its `[dc-load]` line as before
