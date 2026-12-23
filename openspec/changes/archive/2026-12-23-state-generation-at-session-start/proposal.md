# Proposal: the session start states the viewing's generation

Issue: torrent-tv/meta#247, "How it is solved" item 10 (server part), found by AC-10 run 3 on the Home Assistant host. Code
anchors are server `origin/main` 69caf41. The paired proxy change of the same name makes the proxy require and adopt the
stated generation; it ships after this one (today's proxy ignores the extra field).

## Why

The page owns the request generation (`TorrentSession#viewGeneration`, `public/domain/torrent-session.js:23-39`) and raises
it in `reportSeek`. The proxy keeps a copy per viewer that starts at 0 and only a `/seek` raises it. `POST
/api/transcode-sessions` does not carry the generation, so a page that raised its generation before its first session, or
before a rebuild after a proxy restart or on another proxy of the pool, gets `409` on every progress request. The page drops
that answer with no line (`fetchTranscodeProgress`, `public/domain/torrent-session.js:1401-1407`). A seek with no session
logs `seek announced: net report sent with the /seek ...` although no `/seek` was sent, and the `seek intent` line does not
say which input made the seek.

## What changes

- `public/domain/torrent-session.js`: the `POST /api/transcode-sessions` body carries `generation`, read when the request is
  sent; `reportSeek` resolves to how many proxies it told (sessions plus a source playback); `fetchTranscodeProgress` logs
  `[progress] proxy refused generation <n> of the current viewing (409)` once per generation for a `409` that is not
  `no-capacity` for the current generation.
- `public/components/loading/loading.js`: the announcement line says `/seek sent to <k> proxy session(s), generation <n>`,
  or `no proxy session to tell; generation <n> is stated at the next session start` when `k = 0`; the `seek intent` line
  names its input, `player-seek-request <element>` or `native-seeking-event`.
- A changeset (`fix`).

## Out of scope

- The proxy's adoption of the stated generation at placement and its log lines (proxy change
  `state-generation-at-session-start`).
- AC-36 (end to end on the Home Assistant host, after the add-on release).
