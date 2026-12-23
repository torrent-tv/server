# Proposal: a loading flow recovers from the end of either association of its connection

Issue: torrent-tv/meta#247, "How it is solved" item 7, found by AC-10 on the Home Assistant host. Code anchors are server
`origin/main` b4f57c9.

## Why

A WebRTC connection to a proxy has two SCTP associations: the media one (`#channel`) and a separate control one
(`ControlConnection`). `WebRtcProxy.#fireConnectionLost` reports a loss, once, only for the media association: its channel
`close` (`webrtc-proxy.js:684-686`), its peer `failed` (`:722-725`) and its silence verdict (`:935-938`). The end of the control
association takes another path. `onClosed` of `#openSeparateControl` (`:768-782`) rejects the requests that waited on that
channel with the plain error of the end (`Control data channel closed.`, no `code`) and rebuilds the control association with
`#controlLink.open()` while the media channel is open. Nothing tells the page.

During an opening this leaves the page with a failed plan request and no reconnect. The opening's task awaits
`POST /api/playback-plan` on the control channel; the control association ends; the request rejects as an ordinary failure;
`#runPlaybackTask` calls `#failWith` for the current epoch and the page dispatches `PLAYBACK_FAILED`, which `torrent-tv.js`
answers with `FATAL_FAILURE`. `#onTransportLost`, and the reconnect of an opening it starts (spec `transport-recovery`, change
`reconnect-during-loading`), never runs, because nothing is reported. A request already sent cannot be replayed (a plan
request starts work on the proxy), so the rebuilt control association only helps the requests that come after it.

Two more gaps sit beside it. `#fireConnectionLost` rejects the pending requests and closes the control link but leaves the media
channel and peer as they are, so after a reported loss `isOpen` can still be true and a later request fails with an
`AbortError` from the closed control link instead of `Data channel is not open.`. And `#onTransportLost` returns while a
loading flow runs with no file chosen (`loading.js:5081-5083`): the flow's request fails, the page raises `PLAYBACK_FAILED`,
and the viewer sees a failure for a connection the page could have replaced.

## What changes

- `public/domain/webrtc-proxy.js`:
  - `#teardown()` holds what `close()` does after it rejects the pending requests. `close()` and `#fireConnectionLost(reason)` both
    call it. After a reported loss no channel or peer of the connection is open, `isOpen` is false and a later request rejects
    with `Data channel is not open.`. `#fireConnectionLost` writes `[dc] connection lost: <reason>`.
  - A public callback `onControlEnded`, called once per control association that ended after it opened, on an established
    connection with the media association open, before the requests that end rejects are handled. The control association is
    rebuilt alone, as on `origin/main`; the requests pending on it reject with `code` `CONTROL_ENDED`. With the media
    association closed the same end is a loss of the connection.
- `public/components/loading/loading.js`:
  - `proxy.onControlEnded` is wired to a new `#onControlEnded`, which sends the end of the control association during a
    loading flow (an opening, or a source flow with no file chosen) to `#onTransportLost`, and logs and ignores it otherwise.
  - A source flow with no file chosen is kept (`#sourceFlow`) and marked while it runs (`#sourceFlowRunning`). A loss in
    it closes the connection and runs the flow again over a new connection, at most `RECONNECT_MAX_CYCLES` times; past
    that the connection-lost screen comes up and its Retry runs the flow again.
- A changeset (`fix`).

## Out of scope

- The reconnect ladder itself (`reconnect-during-loading`, `register-source-per-connection`).
- The proxy: nothing changes in its answers.
- The real behaviour of a dying SCTP association: AC-10 on the host.
