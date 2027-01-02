## Implementation

- [x] Scope the direct opening to the selected file and playback attempt. Continue an attached web-seed opening, or start a fresh direct opening before attachment. Reuse the background connection path (AC 1 and AC 2).
- [x] Route seed failure during the recovered opening through the existing proxy route. Keep its file and position for no-source Retry (AC 3).
- [x] Preserve existing reconnect for proxy-dependent and unsupported media cases (AC 4).
- [x] Add targeted fixture coverage and update the loading description and layout documentation.
- [x] Sync the transport-recovery requirement, archive the change, and add the changeset to the same atomic commit as the implementation.

## Test plan

1. **Scope and risk.** The page-level tests exercise the high-risk opening,
   seed selection and transport recovery paths in
   `public/components/loading/loading.js` and `public/domain/torrent-session.js`.
   They extend `test/web-seed-outlives-proxy.test.js` and observe the loading
   action through `test/fixtures/viewing-page.js`. The existing
   `test/file-chosen-after-loss.test.js` checks
   proxy-dependent opening. The loading component description, layout and
   OpenSpec are documentation and are verified during review. Server
   signalling, proxy selection and real media decoding are outside the change.

2. **Type and command.** Run the browser modules together with the existing
   `ReadersPage` and `ProxyProcess` fakes. This integration level checks all
   acceptance criteria and uses no socket, torrent client or real media.
   Run `node --test --test-concurrency=1 test/web-seed-outlives-proxy.test.js test/file-chosen-after-loss.test.js`.

3. **Cases.**
   - AC 1: Hold the first picture after the address is attached, lose the
     connection, and then release that picture. Require playback from the
     original address and requested position without a new media load. Advance
     the fake clock through the 400 s in the issue and check the screen history.
     For a switch, hold the new file's probe with the previous address still
     attached. Lose the connection, answer the new probe and require the new
     file to play. Deliver a successful response to the retired probe once
     playback is advancing. Require the current media, time and state to
     remain in place with no media reload.
   - AC 2: Hold the picture until a proxy comes at the issue's 30 s boundary.
     Require one offer and live association per channel, no proxy file opening
     and no reconnect or error screen. Then release the picture. With the
     proxy on the same network and its public connection failing the liveness
     ping, require no permission status or action during the direct opening.
     Fail the seed and require the existing foreground permission action.
   - AC 3: Fail the attached media after loss with a decode error and a
     retryable network error in separate cases. Bring a proxy and require it
     to open the selected file at the requested position in each case. In a separate
     case fail the restarted probe, wait for the existing no-source text and
     Retry, and then answer Retry through a proxy while the seed still fails.
     Exercise the same result with a full proxy pool and a full signalling
     server. During proxy playback startup, hold source registration or
     transcode startup on the replacement proxy and lose it as well. Require
     the next proxy to open the same file at the requested position without
     another seed probe.
   - AC 4: Keep the existing opening, running and paused cases for web seeds,
     unsupported addresses and proxy-dependent files. File sizes and codec
     limits are not varied because these tests exercise source and connection
     state, independent of media format parsing.

4. **Rules and exit.** The fixtures advance a mocked clock, and each scenario
   inherits the test file's runner timeout. The old code reconnects in the
   foreground after either opening loss, so it delays playback, touches the
   screen or fails with the lost-connection text. The tests must show these
   failures before their markers are removed. At `ebd1c231` the local-network
   status is published prematurely, full-capacity responses show the busy
   text, and a second loss retries the failed seed. A successful retired
   probe reply checks that cancellation prevents a media reload. Run
   `scripts/check.sh all` in
   continuous integration for the full check.
