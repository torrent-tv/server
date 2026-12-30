# Proposal: The chosen soundtrack is kept among several of one language

Issue: torrent-tv/meta#574, stage 3, acceptance criterion 3.7.

## Why

The page remembers a chosen soundtrack by its language and its releaser (`public/domain/track-memory.js`), so that the next episode opens with it. Every opening looks that choice up
(`#applyRememberedAudioTrack`, `public/components/loading/loading.js`) and takes the first track that matches. When the player cannot switch in place, a choice opens the session again. Of two soundtracks alike in language and releaser the first
then plays, also when the viewer chose the second.

## What changes

The look-up leaves the selected track as it is when that track itself matches the remembered choice. Otherwise it looks the choice up, as before. What is remembered does not change.

## Impact

`public/components/loading/loading.js`. The proxy and the contract do not change.
