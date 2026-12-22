# Design: demand-stated-with-seek (torrent-tv/meta#239, field check of 2026-12-22, round 5)

Code anchors are server `origin/main` a35b42c and proxy `origin/main` ec269797; re-locate by name.

## 1. Facts

Server:

1. `public/domain/seek-position.js` `move(position, { stopLoad, reportSeek, restated, startLoad })`: returns for a position
   that is not a finite non-negative number; sets `value`, `revision = ++#revision`, calls `stopLoad()`, sets
   `#restatingRevision = revision`, then `await reportSeek(position)` inside a `try` whose `catch` returns when the revision
   is no longer current, else clears `restating` and rethrows; after it `if (revision !== this.#revision) return`, then in
   `try { restated?.(position); startLoad(position); } finally { #restatingRevision = null; }`.
2. `public/domain/torrent-session.js` `reportSeek(positionSeconds)` (async): `#viewGeneration += 1`, then
   `const sessions = Array.from(this.activeTranscodeSessions.entries())`. When `sessions.length === 0 && this.#sourcePlayback`
   it runs `await transport.fetch(reportPath, { method: "POST", body: {..., seek: true, generation, ...} })`. Then for each
   session in map order it runs `await transport.fetch(<session>/seek, { method: "POST", body: { positionSeconds, consumerId,
   generation } })` (or `fetch(...)` for an HTTP transport). Each `transport.fetch(...)` call is evaluated before its
   `await`, so the first request is handed to the transport before `reportSeek` returns its promise; the next session's
   request waits for the previous session's answer. The map can hold more than one session: a previous file's session
   lingers until it is released or its progress poll gets a 404 (comment at the `activeTranscodeSessions.set` call, where
   `currentTranscodeSession` is the one on screen and is set last).
3. `public/components/loading/loading.js` `#moveToPosition` passes `reportSeek: async target => { const answer = await
   waitTrace.run("B4.position-restatement", () => this.#session.reportSeek(target), ...); reportedAt = performance.now();
   return answer; }` and `restated: () => { try { reportNow(); } catch (error) { console.warn("[torrent-tv][seek] report at
   the seek answer failed: ..."); } }`. `waitTrace.run` calls its work function synchronously (`public/domain/wait-trace.js`),
   so the session's `reportSeek` runs up to its first `await` inside the call of `move`'s `reportSeek`.
4. `public/domain/net-report.js` `reportNow()` calls the active reporter's `send`, which calls `sendNow` synchronously:
   `sendNow` builds the body (generation through `getGeneration`, streams through `getRequestStreams`, which the page wires to
   `requestStreams(now, this.#seekPosition.restating ? "seek-restatement" : null)`) and calls `transport.fetch(path, { method:
   "POST", ... })` before it returns. `restating` is true from `move`'s `#restatingRevision = revision` until the move ends.
   The reporter's path is `/api/transcode-sessions/<id>/net-report`, or the source playback's `reportPath` (the same path
   `reportSeek` posts to in its source branch).
5. `public/domain/webrtc-proxy.js` `fetch` (async): for a request that is not a media request it first runs `await
   this.#controlLink.wait(signal)` (when a control link exists), then `channel.send(...)` of the control channel, whose data
   channel is created `ordered: true` (`public/domain/transport/control-connection.js`). `/seek` and `net-report` both pass a
   `signal`, so both take the same wait.

Proxy (read, not changed):

6. `services/server/ViewerRequests.js` `requestSeek` is synchronous: `viewer.moveTo(positionSeconds)`, then
   `viewer.assignments.statedGeneration(generation)` (`services/viewer/Assignments.js`: raises the viewer's generation and
   records the seek answer time `{ generation, at }`), then `#beginSeekWait`. A progress read takes `generation =
   this.#host.generationOfRequest(consumerId)` and `bufferCaptureValid = capture.validity === "valid" && capture.actionId ===
   session.id && capture.generation === generation`; the report is `viewerReading.requestDemand` only when valid, else
   `{ available: false, reason: "no-report" }`; `services/viewer/request-demand.js` answers
   `unavailable("request-demand-unavailable")` when the report is not available.
7. Field (diagnosis, question 2, facts 1 to 7): the page raised generation 2 and sent its `/seek` at 34.136, built the earlier
   hold loop's progress read of generation 2 at 34.423, and sent its first generation-2 net report at 34.424 (the answer's
   `restated`); the proxy received the read (34.456) before the report (34.614); its forecast for that read found the
   generation-1 capture and answered `request-demand-unavailable` at 34.601. Seek 1: a net report 3 ms after the `/seek`
   (the pause) and a finite forecast (`delaySeconds 84.12`).

## 2. Root cause

Why was the delay null? The forecast for generation 2 read a capture of generation 1, so the demand was replaced by
`no-report` (fact 6). Why? The first generation-2 report was behind the generation-2 read on the ordered channel (fact 7).
Why could a generation-2 read go before any generation-2 report? The page raises the generation when it sends the `/seek` and
states the demand of the new viewing only at the answer (facts 2, 3), and any read built in between carries generation 2.
Root cause: the page opens a new viewing (generation) without stating its demand for it in the same step.

## 3. Decisions

### 3.1 `SeekPosition.move` calls `announced` in the step that starts `reportSeek`

```js
async move(position, { stopLoad, reportSeek, announced, restated, startLoad }) {
  if (!Number.isFinite(position) || position < 0) return;
  this.value = position;
  const revision = ++this.#revision;
  stopLoad();
  this.#restatingRevision = revision;
  const answered = Promise.resolve(reportSeek(position));   // runs to its first await: generation raised, /seek handed over
  answered.catch(() => {});                                  // NEW: never unhandled if `announced` throws before the await
  try {
    announced?.(position);                                   // NEW: the demand of the new viewing, in the same step
    await answered;
  } catch (error) {
    if (revision !== this.#revision) return;
    this.#restatingRevision = null;
    throw error;
  }
  if (revision !== this.#revision) return;
  try { restated?.(position); startLoad(position); } finally { this.#restatingRevision = null; }
}
```

`reportSeek` is called exactly where it is today; only `announced` is new, between the call and the `await`. `announced` runs
with `restating` true, so each stopped stream carries `stoppedFor: "seek-restatement"`. It runs for every move, also one a later
move or a reset supersedes later (the report is a fact of that move's own generation), and also when `reportSeek` then fails.
A throw in `announced` ends the window and rejects the move with that error, as a throw in `restated` does; the page's callback
catches its own error, so the throw is a case of the unit only. A `move` without `announced` is as before. `restated` stays:
the report at the answer carries the state after the proxy has answered (and so with the seek answer's time, which the
proxy's release of a stopped stream reads).

### 3.2 `loading.js` passes `announced`

Beside `restated`, the call of `#seekPosition.move` gets `announced`, which calls `reportNow()` inside a `try`, logs a throw once
as `[torrent-tv][seek] report with the seek failed: <message>` (the form of `restated`'s line), and otherwise logs one line:
`seek announced: net report sent with the /seek to <s>s, generation <g>` with `g = this.#session.viewGeneration` (a public getter
of `TorrentSession`). One local function serves both callbacks so the two do not drift. `reportNow` is already imported.

### 3.3 The order this gives

The page's synchronous step is, in order: `stopLoad`; `reportSeek`'s first part (generation raised, `/seek` handed to the
transport); `announced`'s report (body built with the new generation, handed to the transport). Both calls reach
`webrtc-proxy.js` `fetch`, take the same `await controlLink.wait(signal)` and send on the same ordered control channel (facts
4, 5), so the proxy reads `/seek(N)`, then `net-report(N)`, then any request of N. The proxy handles `/seek` synchronously
(fact 6), so when it handles the report its capture is of the viewer's current generation, and the seek answer's time is known.

Both branches of `reportSeek` hand their request over before the first `await`: the source-playback branch
(`transport.fetch(reportPath, ...)` with `seek: true`) and the first session of the loop.

### 3.4 Docs

`docs/layout.md` (the `domain/request-demand.js` entry, lines 33 to 40): add that the page also sends a net report in the step that sends the
`/seek` (`SeekPosition.move`'s `announced`), before it waits for the answer, so the proxy reads the new generation's demand
before any request of it.

## 4. Order and pairing

Second server commit of round 5. Independent of the other two server commits. No proxy commit: the proxy's handling is as
described in fact 6, and `request-demand-telemetry` of the server already holds the requirement for the report at the answer
(`demand-reported-at-seek-answer`); this change adds a second one beside it.

## 5. Log (what shows in the field whether it worked)

- Client log: `seek intent → <s>s`, then in the same millisecond `[torrent-tv] net-report link=... at=<s>s` (written by the
  reporter's `sendNow`) and `seek announced: net report sent with the /seek to <s>s, generation <g>`. In field check 5 the
  second `seek intent` (34.134) was followed by no net-report line until 34.424.
- Proxy log: after each `[dc] POST .../seek body=<n> bytes` line, a `[dc] POST .../net-report body=<n> bytes` line, before the
  first `[dc] GET .../progress?...generation=<g>` line of the generation that seek raised (field check 5: the progress line
  34.456, the net-report lines 34.614 and 34.617).
- 0 `playback readiness` lines with `delaySeconds: null` after the encode-rate line (AC-35 (1)).
- The count of `request-demand-unavailable` lines whose progress request carries a `generation=` lower than the viewer's current
  one (assumption A3 below).

## 6. Assumptions (each with the measurement that settles it)

- A1. `webrtc-proxy.js` `fetch` hands two control requests made in one synchronous step to the control channel in call order.
  Read in fact 5 (equal awaits, one ordered channel); settled in the field by the proxy-log order of the `/seek` and net-report
  lines, and by the unit check's fake transport for the page side.
- A2. The on-screen session's `/seek` is handed to its transport before the report, on both branches of `reportSeek`
  (diagnosis, open assumption 2). Read in fact 2: true for the source-playback branch and for the first session of the loop;
  false for the on-screen session when an earlier session lingers in the map, because the loop awaits each session's answer in
  turn and the on-screen session is set last. Then the report goes before the on-screen `/seek`, and the proxy
  sees a capture of generation N before it has raised N: no worse than today (the report at the answer stays), but not the fix. Settled by
  the unit check on both branches (one session; source playback) and one with two sessions, and by the field reading: one
  `[dc] POST .../seek body=<n> bytes` line per `seek intent` (a second session would add one). If the second session case occurs, the fix
  there is to send the `/seek` requests of all sessions in the same step; that is a separate change.
- A3. A progress request of the old generation that the proxy received before the `/seek`, but whose forecast starts after
  the `/seek` is handled and before the report is handled, still reads a capture of the old generation (field: 55 ms between
  the receipt of the read, 34.456, and the start of its forecast, `readiness parts ... in all 89ms`, 34.592). Settled by counting,
  in the next field window, the `request-demand-unavailable` lines whose progress request has a `generation=` below the
  viewer's current one: the current one is the number of `[dc] POST .../seek body=<n> bytes` lines received before the readiness line; a
  count of 0 means the case did not occur in that window, a count above 0 is the case, with its lines, and a proxy change is a
  separate issue.
- A4. The report built before the answer, with the `/seek` open, is accepted into the forecast: seek 1's forecast of field check
  5 was finite with such a report (`delaySeconds 84.12`, proxy log 16:29:34.079). Settled by AC-35 (1) on the next field check.
