# Design: seek-restore-owns-its-move (torrent-tv/meta#239, field check of 2026-12-22, round 5)

Code anchors are server `origin/main` a35b42c; re-locate by name.

## 1. Facts

1. `public/components/loading/loading.js` `#onMediaSeekRequest` calls `#moveToPosition(event.detail)` at once. `#moveToPosition`
   sets `#seekEventPosition = position` (step S1.1), then calls `#seekPosition.move(position, { stopLoad, reportSeek,
   restated, startLoad })`; `startLoad` is `target => this.#hlsPlayer.seekTo(target, this.#videoElement)`.
2. `#reportSeekIntent(name, videoElement)`, on a native `seeking`: if `#seekEventPosition !== null` it clears it and returns;
   otherwise it asks `this.#hlsPlayer?.wasOwnMove?.(videoElement.currentTime)`; a non-null answer is logged as
   `<reason> (<s>s) — not reported as a seek` and returns; otherwise it starts a timer of `SEEK_REPORT_DEBOUNCE_MS` (300 ms,
   `loading.js` bottom) after which it calls `#moveToPosition(videoElement.currentTime)`. `seeked` and `playing` clear
   `#seekEventPosition`.
3. `public/domain/hls-player.js`: `seekTo(position, videoElement)` runs `hlsInstance.stopLoad()`,
   `restorePosition(videoElement, position)`, `hlsInstance.startLoad(position)`, and returns `false` without an hls.js
   instance. `restorePosition(videoElement, seconds)` returns unless the element is an `HTMLVideoElement`; when
   `readyState >= 1` it runs `apply` at once, else on `loadedmetadata`. `apply` assigns `currentTime = seconds` only when
   `videoElement.currentTime !== seconds`, and then logs `[torrent-tv][hls] position restored to <s>s after recovery`.
4. `ownMove` is a variable of `createHlsPlayer`: `{ from, to, at, withinMs, consume, reason }`. `wasOwnMove(position)` answers
   the `reason` when the move is fresh (`withinMs === null` or younger than `withinMs`) and the position is inside
   `(from - 0.01, to + 0.01)`; with `consume: true` it clears the record, so one move excuses one `seeking`. `clear()` and a
   `playing` event (for a record with `withinMs === null`) clear it too. `rebuildMediaAt` records `ownMove` (`consume:
   false`, `withinMs: null`) and then calls `restorePosition`; the pipeline step records one with `consume: true`,
   `withinMs: 1000` before assigning.
5. Field check 5 (`logs/meta239-ha-field-20261222T1627Z/`, client log, times UTC): click 16:29:33.486, first `seek intent`
   33.497 (line 399), `seeking` 33.505, `/seek` answer 33.822 (407), `position restored ... after recovery` 33.822 (409),
   `seeking` 33.825 (411), second `seek intent` 34.134 (412). Same pattern in the three earlier field checks (diagnosis,
   question 1, fact 5). `page-samples-cdp.jsonl`: of 145 non-integer `ct` values none has more than 6 decimals.

## 2. Root cause

Why did one click send two `/seek` requests? Because the page reported a second `seeking` as a viewer's seek. Why was it not
excused? The first `seeking` consumed `#seekEventPosition`, and the second came from an assignment of `currentTime` that
`seekTo` made on its own account and recorded nowhere (`wasOwnMove` answered `null`). Why did `seekTo` assign? Because the
element's value differs from the requested one. Root cause: a move the player makes (`seekTo`'s `restorePosition`) has no
owner; the page's rule "our own move is not somebody's decision" (comment in `#reportSeekIntent`) covers the rebuild and the
pipeline step but not this call.

Assumption A1 (not needed for the fix): the values differ because the element keeps media time in whole microseconds while
media-chrome's `event.detail` is an unrounded double.

## 3. Decisions

### 3.1 `restorePosition` calls a function before it assigns

```js
function restorePosition(videoElement, seconds, onSeekRestart = null) {
  ...
  const apply = () => {
    pendingRestores.delete(videoElement);
    const was = videoElement.currentTime;
    if (was !== seconds) {
      onSeekRestart?.(seconds);            // NEW: before the assignment, so the record exists when `seeking` fires
      videoElement.currentTime = seconds;
      console.debug(onSeekRestart === null
        ? `[torrent-tv][hls] position restored to ${seconds.toFixed(1)}s after recovery`   // unchanged
        : `[torrent-tv][hls] seek restart: position set to ${seconds}s, the element was at ${was}s`);
    }
  };
  ...
}
```

The record is made inside `apply`, so it is made at the moment of the assignment, also when `apply` waits for
`loadedmetadata`. A restore that finds the element already at `seconds` assigns nothing and records nothing. The rebuild's call
passes no function: its line and its own record stay as they are.

### 3.2 `seekTo` passes the record

```js
seekTo(position, videoElement) {
  if (!hlsInstance || !Number.isFinite(position) || position < 0) return false;
  hlsInstance.stopLoad();
  restorePosition(videoElement, position, seconds => {
    ownMove = { from: seconds, to: seconds, at: Date.now(), withinMs: null, consume: true,
      reason: `restarted loading at the seek target ${seconds.toFixed(1)}s` };
  });
  hlsInstance.startLoad(position);
  return true;
}
```

`from === to === position`: the element holds the assigned value, possibly rounded to its media clock, and has to be inside
the `(from - 0.01, to + 0.01)` test of `wasOwnMove` (assumptions A1 and A2 below; fact 5 shows at most 6 decimals in the
element's values). `consume: true`: one assignment
excuses one `seeking`; a later viewer's seek to the same place is reported. `withinMs: null`, as the rebuild: the delay
between the assignment and the event is the browser's, and a person cannot arrive at the same hundredth of a second in
between (the same argument as `wasOwnMove`'s comment). The record ends at the first of: its `seeking`, a `playing` event (the
listener of `hls-player.js` clears every record with `withinMs === null`), `clear()`. A seek's record replaces a rebuild's
record that is still held: the seek moved the target.

### 3.3 The client line

With the record, the second `seeking` of field check 5 logs `restarted loading at the seek target 3104.5s (3104.5s) — not
reported as a seek` (the existing line of `#reportSeekIntent`), preceded by the restore line of 3.1.

## 4. Order and pairing

First server commit of round 5. Independent of the other two (`demand-stated-with-seek`, `replaced-hold-reads-nothing`); no
proxy change. No `docs/` sentence describes `ownMove` or `restorePosition` (searched `docs/` and `openspec/specs/`), so no
docs change; `docs/layout.md:15` says only what `hls-player.js` is.

## 5. Log (what shows in the field whether it worked)

Per driver seek click, the client log has one `seek intent → <s>s` line, and every `[torrent-tv][hls] seek restart: position
set to <s>s, the element was at <t>s` line is followed, before any later `seek intent` line, by `restarted loading at the
seek target <s>s (<s>s) — not reported as a seek`. The proxy log shows one `[dc] POST .../seek body=<n> bytes` line for the click
(field check 5: two, 16:29:33.605 and 16:29:34.193). The restore line also settles assumption A1 (below).

## 6. Assumptions (each with the measurement that settles it)

- A1. The element's value differs from `event.detail` by microsecond rounding. Settled by the `seek restart:` line on the next
  field check: `<s>` and `<t>` printed unrounded; a difference below 1e-6 s confirms it, anything else is reported with the
  two values.
- A2. The assignment fires exactly one `seeking`, inside `(position - 0.01, position + 0.01)`. Settled by the same field
  reading (one `not reported as a seek` line after each restart line) and by the unit check's fake element, which rounds to
  microseconds and fires one `seeking` per assignment.
- A3. A record whose `seeking` never comes (the assignment is dropped) stays until `playing` or `clear()` and could excuse a
  viewer's seek that lands within 0.01 s of the same target before then. Not measured here; the window runs from the restart to the next
  `playing`, and a viewer must choose the same hundredth of a second. Settled by the field reading: a `restarted loading at
  the seek target` line that follows a `seek intent` line of a later click, with no restart line before it, is the case.
