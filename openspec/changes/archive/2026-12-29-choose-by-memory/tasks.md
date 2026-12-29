# Tasks: a proxy is chosen by the torrent and its free memory

Issue torrent-tv/meta#588, criteria 8 (the page) and 10. Four commits, each with its tests, documents and changeset.
Section and test numbers are those of `design.md`.

## 1. Answers with contact data only

- [x] 1.1 `contactOf`, the three routes, `move` in `chooseProxy`, the log line (tests 1 to 3 and the changed tests).
- [x] 1.2 The page: `move` in `betterProxyIdFor`, `#filmForChoice` (test 4).
- [x] 1.3 `README.md`; the open change `connection-reliability`.

## 2. The page goes on after a refusal at registration

- [x] 2.1 `registerSourceOnProxy` raises `NoCapacityError` (test 5).
- [x] 2.2 `refused` in `chooseBestProxy`, `#leaveProxy`, `#registerTorrent` and its three callers (tests 6 to 9).
- [x] 2.3 The words of the tried-proxy line; `docs/layout.md`.

## 3. The choice by memory

- [x] 3.1 The two metrics, the request's `torrent`, the preference, `move`, the log line (tests 10 to 14).
- [x] 3.2 The page states the torrent's size (test 15).
- [x] 3.3 `can-serve` leaves out a proxy without the memory (tests 16, 17 and 21).
- [x] 3.4 `README.md`.

## 4. A proxy that refused is not chosen again

- [x] 4.1 The name, the unreachable, the wait (tests 18 to 20, 22, 23).
- [x] 4.2 This change archived.

## After the release

- [ ] 5. https://webauth.courses: `choose` and `health` carry contact data only; the pool check of the infra deployment
      passes. With the proxy's `report-free-memory` released: a `.torrent` opened on Home Assistant gives a
      `[proxy-choice]` line with the torrent's and the proxy's numbers, and the film plays.
