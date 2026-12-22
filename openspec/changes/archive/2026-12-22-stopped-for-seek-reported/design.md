# Design: stopped-for-seek-reported (torrent-tv/meta#239, AC-33)

Code anchors are server `origin/main` 430e692.

## 1. Facts

1. `public/domain/seek-position.js`: `move(position, { stopLoad, reportSeek, startLoad })` sets the target, takes a new
   revision, calls `stopLoad()`, sets the restating revision once `stopLoad()` has returned, awaits `reportSeek(position)` (on a throw of a current revision it rethrows), and calls
   `startLoad(position)` only if the revision is still current. `reset(position)` also takes a new revision. `loading.js:619`
   calls it with `stopLoad` = `#hlsPlayer.stopLoad()`, `reportSeek` = `#session.reportSeek`, `startLoad` =
   `#hlsPlayer.seekTo`.
2. `public/domain/torrent-session.js:323-331` (`reportSeek`): raises `#viewGeneration` before the first await, so the
   generation of every later report is the new one.
3. `public/domain/request-demand.js:184-210` (`inFlightStreamsOf(hls, now)`): reads `hls.inFlightFragments.main` and
   `.audio` into `{ state, sn, releasedAgeMs }`; `public/domain/hls-player.js:833-835` (`requestStreams(now)`) calls it
   for the report's `getRequestStreams` (wired at `loading.js:5574`, read at `net-report.js:379`).
   `STOPPED` is one of the wire states (`WIRE_STATES`).
4. Reports come about every 1.5 s, so more than one report can fall in a seek's wait.

## 2. Decisions

1. `SeekPosition` keeps the revision of the move that is between its `stopLoad()` and its end (`#restatingRevision`);
   `get restating()` is true when that revision is the current one. The move sets it only after `stopLoad()` returns, so a throwing `stopLoad` leaves it false. The move clears it when its `startLoad()` has run, when
   its `reportSeek` throws, and `reset()` clears it by taking a new revision. A later `move` takes the current revision, so
   the earlier move's end cannot clear the later one's window.
2. `inFlightStreamsOf(hls, now, stoppedFor = null)` adds `stoppedFor` to a stream entry whose state is `STOPPED` when
   `stoppedFor` is given. `requestStreams(now, stoppedFor)` passes it on. `loading.js` wires
   `getRequestStreams: now => this.#hlsPlayer.requestStreams(now, this.#seekPosition.restating ? "seek-restatement" : null)`.
   `request-demand.js` exports `STOPPED_FOR_SEEK` (`"seek-restatement"`); the committed wiring test reads the literal in `loading.js`; `stoppedFor` is limited to the closed set
   `STOPPED_FOR` (as `state` is by `WIRE_STATES`), which holds only it. Any other value is dropped; the proxy refuses any other.
3. No new request, timer or log line: the field shows it in the proxy's `playback readiness` stream fact
   (proxy design 2.4) and in the report itself, which the page's net report logs as before.

Principle: one owner for one fact: the page alone knows why it stopped loading.

## 3. Cost

Cost to build: three small functions and one wiring line. To maintain: the value is a single name shared with the proxy
(`docs/browser-proxy-contract.md` of the proxy lists it). Undo: one commit.

## 4. Docs

`docs/layout.md`: the rows of `domain/seek-position.js` (if listed) and `domain/request-demand.js` say the report's stream
entries carry `stoppedFor` during a seek's restatement.
