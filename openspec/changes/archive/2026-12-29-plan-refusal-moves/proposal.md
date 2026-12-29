# Proposal: the page acts on a playback plan that says the proxy cannot serve the file

Issue: torrent-tv/meta#574, acceptance criterion 3.4 (found while its page part was tested).

## Why

The proxy answers `POST /api/playback-plan` with `cannotServe` when it can keep up with the file at no quality, and
with `mediaInfoForOffer`, the description other proxies judge the file by. `prepareProxyPlaybackPlan`
(`public/domain/torrent-session.js`) returns a new object without the two. So `loading.js` never sees the refusal, the
description it asks the pool with is always null, and no refusal moves the viewer to a proxy that can serve the file.

## What changes

`prepareProxyPlaybackPlan` returns both. What the page does with them was written in `loading.js` and never ran. Three of its faults are corrected with it (review of
2026-12-29): the resolution in a file name brings back the proxy that refused, without end; a second proxy that cannot be connected ends in an error without Retry; the answer of the pool
acts after the viewer has left.
