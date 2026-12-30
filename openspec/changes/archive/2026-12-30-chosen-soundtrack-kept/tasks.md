# Tasks: The chosen soundtrack is kept among several of one language

Issue torrent-tv/meta#574, AC 3.7. One commit of its own (changeset `patch`), apart from `soundtrack-fact`; it builds, runs and passes `bash scripts/check.sh all`. No test reaches a torrent.

- [x] 1. `public/components/loading/loading.js`, `#applyRememberedAudioTrack`: return when the selected track matches the remembered choice (`sameTrackIdentity` of `track-memory.js`). AC 3.7.
- [x] 2. This change is archived in the same commit.

## Acceptance

| AC 3.7 | Check |
|---|---|
| Two soundtracks of one language, the second chosen, the session opened again: the second plays | `test/soundtrack-fact.test.js`, "of two soundtracks of one language the chosen one stays in a session opened again, and the next episode looks the choice up" |
| A remembered choice that the selected track does not match is looked up in the next episode | the same test, its second half |
