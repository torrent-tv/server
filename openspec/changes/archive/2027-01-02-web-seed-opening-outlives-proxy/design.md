## Facts

- At base `553c6e3`, `public/components/loading/loading.js:7014–7084` excludes every opening from the web-seed loss branch and hands it to the proxy reconnect ladder.
- `#playVideoFile` sets `#openingFileIndex` and enters direct playback if the release lists seeds. The element is shared and the active index can still describe the previous file (`loading.js:4660–4799`).
- `TorrentSession.streamFileToVideo` selects the address for the requested file, awaits the web-seed probe, then assigns `src` and awaits `play()` (`public/domain/torrent-session.js:431–455`). The probe and the first-picture wait both use the session's abort signal.
- The direct probe rethrows failure before the unsupported-media branch. That branch handles media the browser cannot decode by joining `#acquireTransport` and using the existing proxy transcode path (`loading.js:4756–4812`).
- `#runPlaybackTask` replaces the current playback attempt, advances its epoch, and aborts session requests. `#connectEarly` quietly joins the same acquisition as a foreground caller (`loading.js:2731–2763,3094–3096`). `#failWith` maps an opening without a connection to the no-source text with Retry and captures the correct file for Retry (`loading.js:3206–3227,4624–4633`).

## Design

Apply the web-seed exception before the automatic reconnect for an opening. Use the same selected-file URL from the existing direct-opening route to identify the candidate. Verify that an attached address belongs to the current direct opening, using the file, the selected URL and the current attempt's attachment. A previous episode's HTTP address or a proxy-bound opening after an unsupported result is insufficient. Scope the direct load and its transition to proxy playback to the current opening. Guard each asynchronous adoption and clear temporary state on completion, failure and cancellation.

For a current, attached direct opening, release the lost connection and call the existing silent acquisition path. Preserve the running first-picture wait, player, requested start position and viewer intent. Emit a log for the decision. For an eligible direct opening before attachment, capture the same source, file and requested position before replacing that opening. Use the existing playback-task replacement and resume entry point so cancellation retires the probe and its stale callbacks. Restart directly and let the background acquisition run independently. A foreground need for a proxy joins a running acquisition and may request local-network permission. If permission would require an action before the foreground needs a proxy, the background attempt stops before asking for it. A control association ending during opening can reach the same loss path through `#onControlEnded`. Release the replaced connection so a surviving media association cannot compete with the background one.

If the seed probe or the direct media load fails after the loss, let the same opening try its existing proxy route, including the normal handling of media the browser cannot decode. Treat cancellation and stale completions as cancellation. Surface no-source with Retry only when a connection cannot be made. Keep the recovered file and position through Retry. Preserve the proxy route in the resume request for both Retry and a subsequent proxy loss during that opening. That route can open the same file even if the seed still fails. A new viewer choice uses normal source selection again. After successful direct playback, the existing media failure handling applies.

The established control flow still goes from opening to advancing or error. Recovery from the proxy remains part of opening. Update the loading component description and `docs/layout.md` to describe the opening exception.

## Scope

This change covers proxy loss during file opening. The running-film and paused-film paths, proxy-dependent reconnect, proxy selection policy, and media message contracts continue according to their existing requirements.

## Verification

Use the whole-page fakes behind `ReadersPage` and `ProxyProcess` in `test/web-seed-outlives-proxy.test.js`. Assert the fixture is still opening at loss so the existing playback recovery cannot satisfy the new test. For a switch, arrange that the previous episode's address is still present. Advance the fixture clock.

- AC 1: Release web-seed readiness after loss and assert the requested file advances without the reconnect screen. Observe through 400 s without a proxy. Cover loss after address attachment and loss while the probe is pending. Show a red check against the original code.
- AC 2: Bring a proxy after 30 s. Assert there is one media and one control association and no reconnect or error screen. Ensure the proxy does not open the file that the seed serves.
- AC 3: Make the seed fail after loss. Exercise arrival of a proxy and its use by the opening, and the no-source text plus working Retry when no proxy answered. Verify Retry opens the requested file over the proxy while the seed still fails.
- AC 4: Run the existing cases for proxy-dependent files and unsupported media in both target files. Keep the existing running-film and paused-film coverage in the targeted run.

Use `node --test test/web-seed-outlives-proxy.test.js test/file-chosen-after-loss.test.js` with the project timeout rule and fakes only. The repository's full pass/fail command is `scripts/check.sh all` through continuous integration. The measurements of 30 s and 400 s come from the issue's acceptance criteria.
