# Design: replaced-hold-reads-nothing (torrent-tv/meta#239, field check of 2026-12-22, round 5)

Code anchors are server `origin/main` a35b42c; re-locate by name.

## 1. Facts

1. `public/components/loading/loading.js` `#readProgressInTurn(reader)`: `previous = this.#waitProgressRead`; `askedAt =
   performance.now()`; `ahead = previous.ended === false ? previous : null`; a new promise `read` is stored in
   `#waitProgressRead` with `{ reader, askedAt, ended: false }`; if `ahead !== null` it logs `[progress] <reader> read waits
   for the read in flight, asked <n> ms ago by <ahead.reader>`; `await previous`; if `ahead !== null` it logs `[progress]
   <reader> read got its turn after <n> ms`; then `requestedAt = performance.now()` and `return { progress: await
   this.#session.fetchActiveTranscodeProgress(), requestedAt }`; its `finally` sets `read.ended = true` and resolves `read`.
2. `#holdSeekUntilReady(seq, epoch, reportedAt)`: `current = () => epoch === this.#playbackEpoch && this.#holds.holdsSeek(seq)`;
   `while (current())`, each pass reads `waitTrace.run("S2.1.read-proxy-readiness", () => this.#readProgressInTurn("seek
   hold"))`; after the read's `try`/`catch`, `if (!current()) break;`; then `unread`, the verdict, the stats read and the rest;
   `break` leaves the loop for step S2.7, `this.#holds.releaseSeek(seq)`, and `#seekHoldLoops -= 1` in its `finally`.
3. `#holds.beginSeek()` (`public/domain/picture-holds.js`) takes the hold from every earlier seek (`holdsSeek(earlier)` is false
   from then), and `#moveToPosition` calls it in the same synchronous step as the `seek intent` log line, before
   `#seekPosition.move`. The later seek's loop starts only after its `move` returns (the `/seek` answer).
4. The poll (`#showBuffering`, `poll`) calls `this.#readProgressInTurn("poll")` and returns without reading while a seek hold
   loop runs (`#seekHoldLoops > 0`) or a read holds or waits for the turn (`#waitProgressRead.ended === false`).
5. Field check 5, client log (`logs/meta239-ha-field-20261222T1627Z/`): line 410 (33.824) seek 1's loop waits behind the poll's
   read; line 412 (34.134/34.135) seek 2's `seek intent`; line 416 (34.423) `seek hold read got its turn after 599 ms`; the
   read's answer, line 423 (34.810, `waitMs=387`); line 419 (34.426) seek 2's loop waits, `asked 602 ms ago by seek hold`
   (34.426 less 602 ms is 33.824, the ask of seek 1's loop); line 424 (34.810) `got its turn after 384 ms`; line 425 (35.098) its
   answer. Seek 1's loop made no stats read after its last read (the `current()` check of fact 2).

## 2. Root cause

Why did seek 2's loop wait 384 ms for a read nobody used? Seek 1's loop got its turn after its hold was taken and sent the
request: `#readProgressInTurn` decides to read when the read is asked for, not when it gets its turn. Why does that matter?
The turn is the one place where the read's reason can have gone: the wait for it lasted 599 ms in the field, longer than the
time between two seeks 0.4 s apart. Root cause: the read's right to be sent is checked at the ask, but the read is sent at the
turn.

## 3. Decisions

### 3.1 `#readProgressInTurn` asks `stillWanted` at its turn

```js
async #readProgressInTurn(reader, stillWanted = () => true) {
  ...
  try {
    if (ahead !== null) { /* as today: the waits line */ }
    await previous;
    const waitedMs = Math.round(performance.now() - askedAt);
    if (!stillWanted()) {                                         // NEW: no request for a read nobody wants any more
      console.debug(`[progress] ${reader} read dropped at its turn after ${waitedMs} ms: its seek is no longer held`);
      return { progress: null, requestedAt: -Infinity, superseded: true };
    }
    if (ahead !== null) { console.debug(`[progress] ${reader} read got its turn after ${waitedMs} ms`); }
    const requestedAt = performance.now();
    return { progress: await this.#session.fetchActiveTranscodeProgress(), requestedAt };
  } finally { /* as today: ended, resolve */ }
}
```

The check is after `await previous`, also when the read found the turn free (the `await` yields, and the hold may change in that
turn). A dropped read logs `dropped` instead of `got its turn`; one that never waited logs only `dropped`. The turn is freed in
the existing `finally`, so the next read, the later loop's, finds it free. The default `() => true` is what the poll uses: the
poll's read is never dropped by this change.

### 3.2 The hold loop passes `current` and ends on `superseded`

```js
({ progress, requestedAt, superseded } = await waitTrace.run("S2.1.read-proxy-readiness", () =>
  this.#readProgressInTurn("seek hold", current), { process: "S2.1" }));
if (superseded) break;
```

the destructuring and the `if` stand inside the existing `try` of the read, so the existing `if (!current()) break;` after the
`catch` stays as it is. `break` goes to S2.7
(`releaseSeek(seq)` of a seq that no longer holds, as on today's `if (!current()) break;`), and the `finally` frees
`#seekHoldLoops`. A read already sent when the hold is taken ends with its answer and the loop's existing `current()` check
ends the loop as before ("Two seeks" scenario of `one-progress-reader-per-wait`); with this change the dropped read occurs only
for a read that was still waiting.

### 3.3 Effect on the field case

Seek 1's loop gets its turn at 34.423, finds `current()` false (hold taken at 34.135), logs `dropped ... after 599 ms`, sends
nothing and ends. Seek 2's loop, asking at 34.426, finds the turn free and sends at once instead of waiting 384 ms.

## 4. Order and pairing

Third server commit of round 5. Independent of the other two (they change `seek-position.js` and `hls-player.js`; this changes
`#readProgressInTurn` and `#holdSeekUntilReady` in `loading.js`; the call of `#seekPosition.move` that `demand-stated-with-seek`
changes is a different place of the same file, so the commits merge in order without conflict). The harnesses that cut
`#readProgressInTurn` out of the page (`test/progress-no-capacity.test.js`, `test/readiness-gate-callers.test.js`,
`test/seek-hold-progress-reader.test.js`) keep working: the new parameter has a default. No docs change (`docs/layout.md` names
no progress read).

## 5. Log (what shows in the field whether it worked)

`[progress] seek hold read dropped at its turn after <n> ms: its seek is no longer held`. Reading: in a window with two seek
intents inside the first seek's hold, every `[progress] seek hold read got its turn after <n> ms` line has an ask time (line
time less `<n>`) after the last `seek intent` line before it, and each read asked before that `seek intent` and still waiting
has a `dropped` line instead (field check 5: `got its turn after 599 ms` at 34.423, asked 33.824, before the `seek intent` of
34.134).

## 6. Assumptions (each with the measurement that settles it)

- A1. `current()` is false for the replaced loop at its turn in the field case: the hold was taken at 34.135 and the turn came at
  34.423 (fact 5, code fact 3). Settled by the unit check (production `#holdSeekUntilReady` and poll with a fake session) and the
  field reading above.
- A2. No loop other than the seek hold passes a `stillWanted` (the poll's default is true). Read: the two callers are the poll
  and the seek hold (fact 4; `grep "#readProgressInTurn("` in `loading.js` gives those two and the definition). Settled by the
  unit check's count of dropped reads per reader (0 for the poll).
- A3. A dropped read that hands the turn on does not leave the later loop's read waiting for anything else: the later read's
  `previous` is the dropped read's `read` promise, resolved in the `finally` (fact 1). Settled by the unit check: the next
  request after the drop is the later loop's, sent once the dropped read's `finally` has run.
