# Tasks: request-demand-report (torrent-tv/meta#259, parent #185)

Branch `feat/ttv-259-browser-demand`, worktree `server-ttv-259`. Paired proxy
change `browser-demand-schedule` (its `design.md` §3 is the wire contract).
Order: the proxy change merges and is released first (add-on); this one merges
after (root `AGENTS.md`, "Process" 3). No check starts a browser or a torrent;
tests use fakes.

## Pass/fail command

See `design.md` §4: lint and the listed `node --test` files only. `npm test`
(the whole suite) runs in CI.

## Acceptance criteria

| id | criterion | check |
|---|---|---|
| S-AC-1 | The ledger and transport record every request with `id`, `attempt`, release age, received bytes, channel and outcome (completed, cancelled, failed, replaced); the report carries them at the `appendSnapshotAt` moment. | spec scenarios of "The net report carries the page's request demand" in `request-demand.test.js`, `proxy-transport-request-demand.test.js`, `webrtc-proxy-request-demand.test.js`, `net-report-request-demand.test.js` |
| S-AC-2 | `inFlightStreamsOf` reports each stream's state, `sn`, release age and `forwardLimitSeconds`; an unlisted state is `OTHER`. | `hls-request-streams.test.js` |
| S-AC-3 | Requests are unchanged; existing net-report and loader tests pass; changeset; `npm run lint` clean; docs/layout row. | pass/fail command; CI; review |

## Tasks

1. [ ] Test writer (fresh): test plan of `design.md` §4; tests for S-AC-1 and
   S-AC-2 marked `todo`, failing for their reason; mutation test; commit
   `test(net-report): check request demand report S-AC-1 S-AC-2 #ttv-259`.
2. [ ] Implementer (fresh, worktree from the test commit): `request-demand.js`,
   the `ProxyTransport`, `WebRtcProxy`, `net-report.js`, `hls-player.js`,
   `torrent-session.js`, `loading.js` wiring, `docs/layout.md`, changeset; S-AC-3.
3. [ ] Reviewer approves (single reviewer; the report is sent to the proxy, which
   treats it as untrusted — the page limits sizes, `MAX_ENTRIES`, path length).
4. [ ] CI green; merge by rebase after the add-on with the paired proxy is released.
