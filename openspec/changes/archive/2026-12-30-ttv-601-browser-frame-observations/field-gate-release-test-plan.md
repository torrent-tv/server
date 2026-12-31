# Field readiness-release regression (AC-1, AC-2)

## Scope and risk

The real browser readiness observer and opening gate, readiness observations and the action trace identity join are in scope. Release provenance is high risk: the scope for a gate's scheduled/woken records belongs to its original action revision; the release must name the exact readiness response accepted and evaluated, even if the same action has revised. No playback-policy, prediction, subtitle, or proxy behavior changes are in scope. A real network or torrent is not needed.

## Level and command

Integration with the real readiness observer, action trace and ProxyTransport, controlled clock and fake WebRTC process edge: `node --test --test-name-pattern='the opening release names the exact evaluated response after a revision' test/actual-action-evidence.test.js`. Full `npm test` is left to CI, not repeated locally.

## Cases and expected result

The real gate begins under revision 3 and schedules an ask. The same opening action revises to 4 before the fake transport supplies a ready response. The matching request, receipt, evaluation and release must share the complete page/action/revision/consumer/seek/request identity, in temporal order. The earlier scheduling observations retain their earlier revision rather than borrowing the release identity. A second gate is woken and cancelled after two unrelated replacements and retains its exact original viewer/seek/revision. On the released baseline, the request and evaluation share the new revision while the release carries the old one; the exact tuple assertion detects this error.

## Safety

The fake browser/transport and ProxyProcess answer in memory; no real torrent client, worker, remote proxy, browser or Home Assistant access is started.
