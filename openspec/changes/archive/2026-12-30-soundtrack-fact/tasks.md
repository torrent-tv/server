# Tasks: The soundtrack is a fact of the page's store (page)

Issue torrent-tv/meta#574, stage 3. AC 3.6. One commit (changeset `patch`); it builds, runs and passes `bash scripts/check.sh all`.
Merged once npm serves the contract with `soundtrack` and the add-on release with that proxy runs. "Design" is `design.md` of this change. No test reaches a torrent: peers, channels, timers and hls.js are fakes.
AC 3.7, the chosen soundtrack among several of one language, is a commit and a change of its own: `chosen-soundtrack-kept`.

- [x] 1. `package.json` and lock: `@torrent-tv/contract`, the exact version read from npm. AC 3.6.
- [x] 2. `public/domain/viewing-store.js`: the getter `soundtrack`. AC 3.6.
- [x] 3. `public/domain/torrent-session.js`: writes the fact as in Design, "The fact and its one owner"; `statedSoundtrack`, `noteSoundtrackStated`, `restateSoundtrack` go; `startAgain` reads the fact;
      `fetchActiveTranscodeProgressVia` takes a signal, and both reads of the progress tell how they ended. AC 3.6.
- [x] 4. `public/components/loading/loading.js`: the three paths as in Design; `#restatementPlace` goes; a progress that ended `done` proves the session on the first and the third, whatever seek it names; the two log lines of each wait; `rotation.cancelled` for every wait of the second connection; the comment of `#rotateTransport`. AC 3.6.
- [x] 5. `docs/layout.md` (the list of facts at `viewing-store.js`), comments that name the restatement of the soundtrack. `git grep -nE "restateSoundtrack|statedSoundtrack|restatementPlace" -- public test` finds nothing.
- [x] 6. This change is archived in the same commit.

## Tests that assert the old behaviour

- `soundtrack-restated.test.js`: the five tests of `restateSoundtrack` go; "a switch in place is what is said next time; an unstated need keeps the last one" is asked of the fact.
- `loading-reconnect-kept-player.test.js`: "a session made again states its soundtrack before the player asks for media", "a session made again whose soundtrack cannot be restated gets a rebuild where the viewer is",
  the runs "leaving while the soundtrack is unanswered ends the reconnect..." and "a session id whose soundtrack cannot be restated that holds a line break..." go or change; "the rebuild step connects anew after an attempt that failed over an open connection" needs another failure.
- `loading-transport-lost-resume.test.js`: "a connection lost while a film plays and its session is still there resumes the player from its buffer".
- `viewer-intents-loading.test.js`: "a seek while the soundtrack is stated again after a reconnect holds...", the same "on a second connection", "a second connection that waits to state the soundtrack is closed when delivery resumes on the first",
  "a seek while the soundtrack is stated for a session made again holds...", "a seek while the start of a session made again is open holds the statement...", and the six "a soundtrack stated again ...".
- `viewer-intents-connection.test.js`: "the connection lost while an attempt states the soundtrack of its new session keeps the player".
- `torrent-session-start-again.test.js`: "a session started again states the soundtrack the page stated last" needs a viewing store.
- Fakes only: `first-advancing-frame-page.test.js:307`, `progress-no-capacity.test.js:346`, `:390`.

## Acceptance

| AC 3.6 | Check |
|---|---|
| With a proxy that never makes the segment at the playhead, loading starts once and the next media request leaves without waiting for any segment | `test/`, three runs over the production ladder: a restarted proxy, a reconnect that finds its session, a second connection. `startLoad()` once on the first two; no `/warm` on any |
| The proxy has the soundtrack before the first media request | the same runs: the proxy's replica has the fact when it answers the seek |
| A seek or a cancellation during each wait | the scenarios of "Nothing is loaded before the answer to the present seek" and "No path back to loading waits for a segment" |
| A progress answer that names an earlier seek proves the session: no source registered, no session started, no second connection closed, none of its figures used | "A reconnect whose progress answer names an earlier seek" and "A second connection whose progress answer names an earlier seek"; the fake proxy names the seek it had when the request came |
| A wait for the proxy or the connection to it before loading is in the log at its start, with what it waits for and the seconds buffered, and at its end | the same runs, and one in which the progress never answers: the start line is there without an end line |
| One owner of the fact | the search of task 5 |
| Field, on the Home Assistant host (the coordinator's) | AC 3.3 again, whole: after the restart of the proxy the picture goes on without a touch of the page |
