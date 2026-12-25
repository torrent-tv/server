# Proposal: a request is admitted by the route it matches, and the messages of a handover are checked

Issue: torrent-tv/meta#574, criterion 2.6, part 1. Spec: `server-handover` (new). Code: `f7ac197`.

## Why

Before a route handles a request, the server decides whether this instance takes it: health is always answered, the handover is
for the peer instance alone, a proxy tunnel and a page are taken in different states of a handover. The router reads a path in
its own way (it decodes percent-encoding and takes the absolute form of a request target), so that decision is made on what the
router matched, and one route has one answer.

The messages of a handover are external input like those of the other WebSockets, and their fields are checked where they enter
(AGENTS.md "Security" rule 1; `websocket-messages` does it for the tunnel and the page's socket).

## What changes

- The `onRequest` hook in `server.js` decides on the matched route for the handover, `/health`, `/healthz` and
  `/ws/proxy-tunnel`.
- `services/instance-role.js` checks each message of the peer, in both directions, before its use. A wrong one is dropped with
  one log line for each connection and the handover goes on.
- What the peer says of itself is written in the log escaped and cut.

## Out of scope

- The order of a handover and its states.
- The size of a message, which `websocket-messages` limits on this route too.
