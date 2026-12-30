# Browser delivery and buffer evidence design

## Decision · 30 December 2026

Extend the opt-in wait/actual trace using [the shared delivery observation dictionary](https://github.com/torrent-tv/meta/issues/600#issuecomment-8228281918) as the shared
contract and the browser rows in [the delivery owner map and acceptance plan](https://github.com/torrent-tv/meta/issues/600#issuecomment-8228281351). Keep the shared trace writer,
captured request scope and action origin. Add child diagnostic intents for
in-place sound and quality changes without making them fabricated frame waits.
Allocation observes current viewing-store adoption and the latest position
consumed before HLS loading, not the previous seek POST loop. Refer to the
existing live seek effect that #601 owns.

Observe gate, immutable load/attempt, wire receipt, body validation and
accepted hls callback separately. Master/level/audio selection and waveform
requirements each have their actual owner. Empty pending audio inventory does
not prove absent audio. A muxed body has one wire identity even if hls.js
spawns track-specific output buffers. At a seek, only retained ranges on the
same identified, currently valid player/track buffer can bypass new append.

Public hls.js events/stamps often provide enclosing bounds, not execution.
hls.js is pinned to 1.7.5. The matching MAIN timing notification is neither a
demux dispatch nor a proof that the waiting audio took that anchor; the narrow
owner hook is the WAITING_INIT_PTS consuming branch. Append queue, current
buffer incarnation, native executor entry, operation outcome and range sample
are separate. A remux init can carry numeric media sequence and updateend can
follow failure. Where public evidence cannot prove a real owner edge, use the
existing pinned-source opt-in transformation approach with exact match and
runtime unavailable marker if unsupported. Do not change product hooks,
callbacks, event order or variable values. Existing append-service and
fragment-service estimates and #264 product observations remain as-is.

Use scoped aliases for mutable HLS and SourceBuffer objects and bounded exact
attempt handles. Use actual transport attributions for bytes; long tasks are
contention only. Abort/replace callback bookkeeping must not change product
async control flow. Pin exact published contract for browser vendor artifact
and add focused fakes plus docs/actual-action-evidence.md.
