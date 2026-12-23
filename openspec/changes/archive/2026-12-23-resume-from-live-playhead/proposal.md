# Proposal: a reconnect rebuild resumes from the live playhead

Issue: torrent-tv/meta#247, "How it is solved" item 11 step 1, AC-39 and AC-40. Plan: issuecomment-7990037960. Code:
`origin/main` 70bd78e.

## Why

AC-36 run 1 on the Home Assistant host: an add-on restart lost the transport at 9 s. The kept player played on from its
buffer to 43 s while the two same-proxy attempts timed out, and the rebuild at attempt 3 started the film from 9 s
(`starting from 9s (field=9 url=9)`, page log :379). The position has one owner, the media element, and the rebuild read
two copies that both froze at the loss:

- `#onTransportLost` reads `video.currentTime` into `resume.positionSeconds` once, at the loss
  (`public/components/loading/loading.js:5254-5271`), and `#resumePlayback` copies it into `#pendingCurrentTime` (:5680).
- `#reflectStateInUrl` passes `opening: this.#isProcessing || this.#openingFileIndex !== null` (:3295), and
  `playbackStateToRecord` keeps the address unchanged while `opening` (`public/domain/url-state.js:347-348`). The ladder
  holds `#isProcessing` for its whole run, so the address stops following the playhead at the loss.

## What changes

- `public/components/loading/loading.js`:
  - `#livePlayhead(resume)`: for a resume that is not an opening, the element's `currentTime` when the element is an
    `HTMLVideoElement` with `readyState > 0` and a finite `currentTime`; otherwise `resume.positionSeconds`.
  - `#resumePlayback(resume)` sets `#pendingCurrentTime` from `#livePlayhead(resume)` (same `> 1` rule) and logs
    `rebuild resumes at <t>s (captured <c>s at the loss, element <live|holds nothing>)`, `<t>` and `<c>` with one decimal.
  - While a reconnect keeps the player (not an opening), `#reflectStateInUrl` lets the address follow the element; once
    the rebuild's file-switch flow starts, and during an opening, the address keeps its value as today.
  - Docstrings of `#resumePlayback` and of the ladder (`#autoReconnect`), and of `playbackStateToRecord`
    (`url-state.js:346`), stop saying the rebuild seeks to the captured position.
- Spec `transport-recovery`: two requirements added.
- A changeset (`fix`).

## Out of scope

- Keeping the player's buffer when the proxy no longer holds the session: change `keep-buffer-through-session-loss`.
- The proxy's stores and start-up measurements (proxy changes `keep-stores-over-restart`, `restore-startup-measurements`).
- The ladder's attempt counts and timeouts.
