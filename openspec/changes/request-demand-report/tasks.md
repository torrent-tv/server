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
| S-AC-4 | The report says what it cut, per list: `cut: { open, closed }` replaces `truncated`; a `closed` list over `MAX_ENTRIES` keeps the entries closed most recently and is counted in `cut.closed`; `MAX_ENTRIES` is unchanged. | spec scenarios "The cap", "A closed list over the cap is counted, not hidden", "Exactly the cap is whole", "Many live keys are numbered apart", "A long session is not a cut" in `request-demand.test.js`, `proxy-transport-request-demand.test.js`, `net-report-request-demand.test.js` |
| S-AC-5 | The cut is said once on its edge in the page's console; identical requests in flight together are separate records. | spec scenarios "The cut is said on its edge", "Identical requests in flight together" in `request-demand.test.js` |
| S-AC-3 | Requests are unchanged; existing net-report and loader tests pass; changeset; `npm run lint` clean; docs/layout row. | pass/fail command; CI; review |

## Tasks

1. [ ] Test writer (fresh): test plan of `design.md` §4; tests for S-AC-1,
   S-AC-2, S-AC-4 and S-AC-5 marked `todo`, failing for their reason; mutation test; commit
   `test(net-report): check request demand report S-AC-1 S-AC-2 #ttv-259`.
2. [ ] Implementer (fresh, worktree from the test commit): `request-demand.js`,
   the `ProxyTransport`, `WebRtcProxy`, `net-report.js`, `hls-player.js`,
   `torrent-session.js`, `loading.js` wiring, `docs/layout.md`, changeset; S-AC-3.
3. [ ] Reviewer approves (single reviewer; the report is sent to the proxy, which
   treats it as untrusted — the page limits sizes, `MAX_ENTRIES`, path length).
4. [ ] CI green; merge by rebase after the add-on with the paired proxy is released.

## Field amendment, 2026-12-19 (design §7)

The change was released (server 0.67.8, 0.67.9); the field check of 2026-12-19
found the cut rule below and the proxy's reading of it (proxy change
`browser-demand-schedule`, design §14). Work, in this order:

1. [ ] Test writer (fresh): the S-AC-4 and S-AC-5 rows of `design.md` §4; migrate
   the existing assertions on `truncated` in `request-demand.test.js` (the
   "more than MAX_ENTRIES closed requests within the window sets truncated" test
   asserts the rule this amendment removes), `proxy-transport-request-demand.test.js`
   and `net-report-request-demand.test.js`; mark the new tests `todo`; mutation test
   on the new and changed tests; commit
   `test(net-report): check the request demand cut S-AC-4 S-AC-5 #ttv-259`.
2. [ ] Implementer (fresh, from the test commit): `public/domain/request-demand.js`
   (`snapshot` returns `cut`, closed kept by most recent close, the edge lines),
   `docs/layout.md` only if its sentence changes, a `patch` changeset.
3. [ ] Reviewer; CI; merge by rebase **before** the proxy amendment (proxy
   `design.md` §14 reads `cut`; design §7 D1 item 5 says why).
