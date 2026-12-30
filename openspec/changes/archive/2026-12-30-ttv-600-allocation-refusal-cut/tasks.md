# Test plan: terminal allocation evidence (AC5)

## Scope and risk

`public/domain/torrent-session.js`, the existing guarded browser delivery recorder
and `test/delivery-trace.test.js` cover the trace-only terminal witness at the
actual transcode allocation request and response. This boundary is high risk
for confusing a pending retry with a terminal action, or joining a stale
request to the current action. The shared contract's reconstruction and
hostile input controls are checked in its own repository. Media parsing,
buffer, forecast, browser retry policy and proxy capacity policy are outside
this correction. Existing successful allocation evidence remains a regression
control, not a new test-only path.

## Levels and commands

AC5 producer integration: `node --test test/delivery-trace.test.js`. A real
browser TorrentSession and ProxyTransport run with a fake fetch edge, steady
viewer identity and manually advanced timers. This does not run a proxy, open
a torrent or use a network. AC5 field: after both exact published revisions
are deployed, the approved HA-only protocol must still capture the matched
trace-off and trace-on open and off-buffer seek, and replay the current tape.

## Case coverage

- Terminal responses: actual 409 no-capacity/output-unavailable keep their
  specialized rejections; a final 503 named terminal despite generally
  retryable status, and plain nonretryable 500, keep the generic rejection.
  All have exactly one terminal locator after the exact current B1 refusal,
  with its request, owner, operation, scope and original action time. Trace-off
  preserves errors and absence of diagnostic calls/output; one failed request
  must not fall through to a playlist or claim readiness.
- Nonterminal responses: retryable 503 exits this attempt but offers an outer
  retry, so no terminal cut. A 500 warming response arms a real callback in
  the mocked host, with no terminal cut before wake; a subsequent refusal must
  name only the new physical attempt, not its earlier warmup. The existing
  successful warmup-retry case must still have a successful allocation cut.
- Scope and timing: start the canonical action at a distinct time before the
  request, and measure dispatch, refusal and cut with a held fake reply. The
  cut must belong to the recorded current revision and generation. Unrelated
  failures such as native network loss and malformed accepted payloads are
  outside the observed allocation-response correction.

## Rules and exit

Diagnostic assertions follow real request and rejection assertions. New
positive cases are `todo: AC-5` and red on the missing terminal locator, not
on a fixture, syntax, import failure or timeout. Check retryable refusals and
unchanged successful cuts in the same deterministic command. The complete
pass/fail command `npm test` (lint plus all tests) runs in CI. No rerun of
unchanged failures and no live test on this Mac.
