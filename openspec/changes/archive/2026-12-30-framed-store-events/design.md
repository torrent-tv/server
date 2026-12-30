# Design: The page joins the frames of a long store event (server)

Lines are those of `3ca15c60`. The form of a frame: the proxy's change `framed-store-events`.

## `public/domain/framed-events.js`

`createFramedEvents({ onText, onDropped })`, one for each data channel; `take(id, bytes, isLast)`. It keeps `{ id, chunks, bytes }` of one unfinished event, and the id of one that is being skipped.

| Frame | What happens |
|---|---|
| of the unfinished event, or the first when there is none | kept; with the last one the bytes are joined, decoded as UTF-8 (`TextDecoder` with `fatal`), and given to `onText`; bytes that are no UTF-8 are dropped with `reason=json` |
| of another id while one is unfinished | dropped, `onDropped({ reason: "frame", type: "", path: "" })` once for the id; the unfinished one goes on |
| without bytes and not the last of its event | a bad frame: `onDropped` with `reason: "frame"`; the event goes with it, unfinished or not yet begun, and its further frames are ignored up to its last |
| that takes the sum above `MAX_FRAMED_EVENT_BYTES` (4 194 304, contract) | the event is given up: its chunks are let go of at once, `onDropped` with `reason: "size"`, and its further frames are ignored up to its last |

The sum is checked before a chunk is kept, so the page never holds more than the bound for each channel. An event cannot stay unfinished for ever in memory beyond it: it ends with its last frame or with the channel, when the object is let go of.

## `webrtc-proxy.js`

- `#onResponseBinaryChunk` (l.1394): a flag above 3 is refused (`frame`) in the place of one above 1. With bit 1 (`FRAME_EVENT`) the frame goes to the `framed` of its channel, and never to `#pending`. Bit 1 on the media channel is refused with `frame`: the store
  events are the control channel's only (l.1326). It gets the `label` for that.
- `onText` calls `#dispatchChannelMessage`'s reading with `types: ["material.sync"], framed: true`: the part from `read` on becomes `#dispatchText(raw, label, options)`.
- `PROXY_EVENTS` gains `material.sync`; the branch of l.1326 takes it as well, so `early` keeps it in order with the others.
- The object is made and let go of with `#controlDrops` (l.965-1000).

## `viewing-store.js`

`receive` (l.352) handed every type but `viewer.sync` to the reader of `viewing.sync`. It takes `viewing.sync` only: given a `material.sync`, that reader would take it for a new store of the proxy and lose the answer to the seek, the advice and the sessions. A
`material.sync` is ignored there until `chapters-from-store` reads it. No line is written: the page's only line of a type it does not read is `[contract] dropped`, for a message that is not of the contract.

## Situations

| Situation | What happens |
|---|---|
| The connection is lost between two frames | the part is let go of with the channel; the store asks again on the next one |
| `seekAnswer` between two frames | a text message, handled at once |
| A restarted proxy | another connection, another object |

## The wait and its line

The lines of the track wait for the last frame or the end of the channel. `[sync] first store= type=material.sync ms= bytes= rows=` of `replica.js` says how long the first took; the proxy's `[sync] framed` is the other side.
