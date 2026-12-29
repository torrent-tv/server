# Tasks: a proxy is chosen by the torrent and its free memory

Issue torrent-tv/meta#588, criteria 8 (the page) and 10. Three commits, each with its tests, documents and changeset.
Section and test numbers are those of `design.md`.

## 1. Answers with contact data only

- [x] 1.1 `contactOf`, the three routes, `move` in `chooseProxy`, the log line (tests 1 to 3 and the changed tests).
- [x] 1.2 The page: `move` in `betterProxyIdFor`, `#filmForChoice` (test 4).
- [x] 1.3 `README.md`; the open change `connection-reliability`.

## 2. The page goes on after a refusal at registration

- [ ] 2.1 `registerSourceOnProxy` raises `NoCapacityError` (test 5).
- [ ] 2.2 `otherProxiesFor`, `#moveToAnotherProxy` at registration, `#registerTorrent` and its three callers (tests 6 to 9).
- [ ] 2.3 The words of the tried-proxy line; `docs/layout.md`.

## 3. The choice by memory

- [ ] 3.1 The two metrics, the request's `torrent`, the preference, `move`, the log line (tests 10 to 14).
- [ ] 3.2 The page states the torrent's size (test 15).
- [ ] 3.3 `README.md`; this change archived.

## After the release

- [ ] 4. https://webauth.courses: `choose` and `health` carry contact data only; the pool check of the infra deployment
      passes. With the proxy's `report-free-memory` released: a `.torrent` opened on Home Assistant gives a
      `[proxy-choice]` line with the torrent's and the proxy's numbers, and the film plays.
