# Tests: browser request demand and allocation position replay

## Scope and risk

- R5.4: the real WebRTC request ledger in `public/domain/proxy-transport.js`,
  independent browser loader/item owner, and shared delivery replay.
  Incorrect attribution can classify an abandoned or different request as
  released for the item that the viewer is waiting for. High risk; prove exact
  owner coordinates, current state, and absence of proof.
- R5.5: the real allocation continuation in `public/domain/torrent-session.js`,
  the loading/viewer seek owner, and shared delivery replay. High risk; exercise
  the still-in-flight allocation, a newer adopted seek, and invalid cut
  witnesses, using stable simulated browser boundaries.
- Native playback, real network peers, torrent startup, HLS parser and buffer
  internals, remote report adoption, and live seek release (#601) are outside
  this slice. HLS is only the browser loader for R5.4 and allocation consumer
  for R5.5. The independent R5 picture/audio cut suite covers required
  cross-item buffer coverage; these tests do not claim native remote transfer
  or decoded media from a fixture reply.

## Types and levels

- Integration R5.4: `node --test --test-name-pattern='R5 browser replay' test/webrtc-proxy-request-demand.test.js`.
  Browser transport, ledger, loader and shared replay; only native channel
  and peer are faked.
- Integration R5.5: `node --test --test-name-pattern='R5 browser replay' test/delivery-trace-session.test.js`.
  Browser loading, viewing store, allocation, simulated HLS consumer and shared
  replay; only host, native playback and remote peer boundaries are faked.
- A separate unit or live test would not add evidence for the owner-to-replay
  wiring checked here.

## Cases

- R5.4: two simultaneous requests from the same real item owner retain the
  same item but have distinct ledger attempts, opaque requests and native
  wires. The older cancellation, an unrelated refused request and the actual
  current release/terminal must keep their captured scope and occurrence.
  Ledger-only coordinates do not acquire item/player/selection. Before the
  current terminal replay shows the exact release only; after terminal it shows
  its exact disposition. Removing only actual release proof without removing
  loader dispatch yields unknown. End state and causation come from the
  fake native channel boundary and ledger snapshot, not from replay.
- R5.5: hold the actual new session answer, request a different position
  during the wait, and verify its actual adopted seek and first requested
  segment independently. Select the actual emitted cut for the consumed
  position/end on that scope, without requiring a request locator. Missing,
  future-only, wrong-operation and wrong-scope proof cannot certify that cut;
  position/observe without consumption is not enough. Existing live seek tests
  exclude allocation restatements for the separate live-release path.

## Rules and exit

- Both focused commands above use normalized records from the exact staged
  shared contract. The protected R4 candidate must fail R5.4 because replay
  does not join release without item coordinates, and R5.5 because replay
  rejects the emitted position/end cut. Retain the focused controls.
- The harness uses deterministic fake clocks or observable callbacks and Node
  test timeouts as backstops. Check the exact imports before a local run:
  fixture peers and channels do not start torrents. No local full suite here;
  repository exit is `npm test` through the integrated CI pipeline.

### Companion: R5.2 loading consumer

The actual page audio-choice consumer and HLS switched-event listener are
driven by the same fixture player, whose native switched delivery is held.
Select A/0, select an intervening track, change the group to B, then select
B/0. Deliver the original A/0 notification while B/0 is requested but its
own completion is still held. The pending B observation must not succeed
until the actual B notification. Separate same numeric slot/group identities
come from the fixture's native track objects, retaining the notification shape
of the pinned HLS audio stream controller. This high-risk application-flow
boundary is tested in the existing deterministic page integration command
above. Expected R4 red: the old notification erroneously ends current B.
No changes to application playback decisions or native HLS.
