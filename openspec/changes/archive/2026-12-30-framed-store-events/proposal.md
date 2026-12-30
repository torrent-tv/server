# Proposal: The page joins the frames of a long store event (server)

Issue: torrent-tv/meta#574, stage 4, AC 4.1. The proxy is its change `framed-store-events`.

## Why

A track of 3 000 lines of 60 characters is one event of 531 313 bytes (measured), above the 262 144 bytes of a message. The proxy sends it in frames, and the page takes a frame only for the body of an answer.

What the viewer gets: every line of a long track, also after a reconnect.

## What changes

A new class joins the frames of one event at a time for each connection, bounded in bytes. The page takes `material.sync` events, joined or in one message. They are read by nobody until `chapters-from-store`.

## Impact

New `public/domain/framed-events.js`; `public/domain/{webrtc-proxy,viewing-store}.js`; `README.md`, `docs/layout.md`. No new dependency, request or timer.
