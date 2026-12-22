# Design: demand-reported-at-seek-answer (torrent-tv/meta#239, field check of 2026-12-22, round 3)

Code anchors are server `origin/main` 5fb8a0d; re-locate by name.

## 1. Facts

1. `public/domain/seek-position.js` `move(position, { stopLoad, reportSeek, startLoad })`: `stopLoad()`, then
   `#restatingRevision = revision`, then `await reportSeek(position)`; after it, `if (revision !== this.#revision) return`, then
   `startLoad(position)` and, in `finally`, `#restatingRevision = null`. A rejected `reportSeek` clears `restating` and
   rethrows when the revision is current.
2. `public/domain/torrent-session.js:323-331` `reportSeek` raises `#viewGeneration` before it sends anything, then posts
   `/seek` (and awaits the answer).
3. `public/components/loading/loading.js:5575` `getRequestStreams: now => requestStreams(now, this.#seekPosition.restating ?
   "seek-restatement" : null)`; the net reporter builds each report's streams through it.
4. `public/domain/net-report.js:441-443` `reportNow()` calls the active reporter's `send` at once; `sendNow` builds the body
   synchronously (generation through `getGeneration`, streams through `getRequestStreams`) and hands it to the transport.
5. Field: the facts of the proposal (reports 11:44:07.099, 11:44:07.370, 11:44:08.599; windows 11:44:07.371-.456 and
   11:44:07.759-11:44:08.185).

## 2. Decisions

### 2.1 `SeekPosition.move` gains `restated`

```js
async move(position, { stopLoad, reportSeek, restated, startLoad }) {
  ...
  await reportSeek(position);   // as today, including its catch
  if (revision !== this.#revision) return;
  restated?.(position);          // NEW: the answer is in, loading has not resumed
  try { startLoad(position); } finally { this.#restatingRevision = null; }
}
```

`restated` runs inside the `try` that clears `restating`, so a throw in it ends the window: put the call inside the
existing `try { ... } finally`, before `startLoad(position)`. A superseded move (revision changed) and a failed
`reportSeek` never call it.

### 2.2 `loading.js` passes `reportNow`

In the object given to `#seekPosition.move` (`:619-632`) add `restated`, which calls `reportNow()` inside a `try` and logs a throw once (`[torrent-tv][seek] report at the seek answer failed: <message>`), so a failing best-effort report never skips `startLoad` (review round 1 of server PR 68) (`reportNow` is already imported,
`:20`). `reportSeek`'s own callback is unchanged (it keeps `reportedAt`). The report is sent synchronously inside `move`,
before `startLoad` is called, so it is on the control channel before any request of `hls.startLoad`.

### 2.3 Why not call it in the `reportSeek` callback

The diagnosis put `reportNow()` there. In `move` the call sits after the superseded-revision check, so a seek that a
later seek replaced sends no report for its own answer, and a unit test can drive it with function fakes (the `loading.js`
callback cannot be run without the page).

## 3. Order and pairing

First server commit. Independent of the proxy changes of this branch.

## 4. Docs and log

1. `docs/layout.md:33-37`: add that the page sends a net report at the `/seek` answer, before `startLoad`.
2. Log: the proxy's `playback readiness` line already prints stream facts; the field reading of AC-35 (4) is the line after
   each seek: its `demand.streams` entry of the seek-stopped stream carries `"state":"STOPPED","stoppedFor":"seek-restatement"`
   with a finite delay.
