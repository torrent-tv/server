# Server review-closure test plan: transport, reports and page owners

## Scope and risk

This plan checks the browser portions of RC1, RC2 (missing selected owner),
RC5, RC8 and RC10 in the [review amendment](https://github.com/torrent-tv/meta/issues/600#issuecomment-8229826454).
The playback gate (`public/components/loading/loading.js` and
`public/domain/media-ready.js`), request send/response and semantic validation
(`webrtc-proxy.js`, `proxy-transport.js`, `webrtc-hls-loader.js`), report capture
and actual replica send (`net-report.js`, `viewing-store.js`), request ledger
(`request-demand.js`), and their delivery observer are high risk: a false
completion hides unfinished work, and observer exceptions must not affect the
viewer. The pinned HLS clock, buffers, parse and append, shared replay,
canonical specification synchronization, HA, packaging and release are
separate review slices; this plan adds no cases in those owners.

## Levels and commands

The Node test runner drives the production page modules against the existing
in-process viewer, fake media element, peer, control channel and proxy replica.
The readiness gate is exercised at the actual caller; physical send, response
completion and cancellation are exercised at the fake native channel. Demand
is read from the production ledger and report adoption from the replica reader.

From the server worktree, after checking imports for possible torrent startup:

```sh
node --require ../proxy/test/no-torrent/support/refuse-torrent.cjs --test \
  --test-name-pattern 'review closure:' \
  test/delivery-trace-session.test.js test/media-ready.test.js \
  test/webrtc-proxy-request-demand.test.js
```

The repository exit command is `npm test` (lint and full Node suite), supplied by
CI after integration rather than a local complete run for this slice.

## Cases and owner checks

- RC1 / AC-5: set readiness metadata on the actual media element while giving
  it nonzero dimensions. The hidden-player gate can finish at metadata but
  cannot attest dimensions. A media error delivered while the same player is
  current records an actual failure and not a stale/superseded disposition.
- RC2 / AC-1: request a different actual soundtrack while withholding the
  native selected-owner value. The attempted choice remains observable with an
  explicit unknown reason, but there is no fabricated selected ID or success.
  Existing applied-choice tests provide the positive owner control.
- RC5 / AC-2: drive actual fake-RTC body FIN with valid media and no matching
  response header on the request lane. Physical receipt and the valid loader
  callback still occur, but neither accepted bytes nor an accepted cut is
  present. Deliver a real matching header and compare the positive case on a
  distinct attempt; one native admission proves the accepted cut and bytes.
  Observe an ordinary native frame before abort and another afterwards with no
  FINAL. Compare exact wire/scope/native association/lane to the actual request
  and distinguish the matching partial and late physical receipts from usable
  bytes and accepted cuts. No remote ID is inferred.
- RC8 / AC-2 and AC-5: take distinct real captures A/B while the same link is
  backpressured, then let the synchronizer transmit and compare capture clocks,
  captured facts and IDs with the actual control envelope and decoded replica.
  Only unsent A is coalesced. Vary actual report size to make the writer reject
  the full and accept the reduced value; the transmitted value must omit the
  large lists even though the full capture contained them. For Demand, drive
  concurrent attempts to the same path, then a real HTTP-status completion
  and a native cancel. Take ledger snapshots before and after those transitions
  to compare actual release and terminal records by exact request and attempt.
- RC10 / AC-5: a diagnostic fault at a real asynchronous metadata settlement
  must not throw through the listener, leave the preparation pending or alter
  the gate's ordinary success. On the real RTC path compare a successful send
  with a throwing observer, a genuinely failed native send, and cancellation
  after a successful dispatch. Judge by native sent frames, returned result,
  actual error and cancel, not by a trace assertion alone.

## Rules and exit

Use the existing fake monotonic clock, queued deliveries and explicit events;
no local proxy, real sockets, torrent, arbitrary sleeps, site or browser.
Observations with a potentially blocking promise have a runner timeout
backstop. The focused command on the reviewed product must show the new
TODO failures at the stated owner distinctions: incorrect accepted cut,
invented selection, absent capture/coalescing or request-ledger ownership,
unearned dimensions/current-error classification, or a changed product
outcome on an observer fault. Positive controls check that the real owner
path executed. Under the prior test-only base, an absent producer is not
specific regression evidence. Unmark only the added TODO options separately.
