# Browser owners and capture marks

`loading.js` owns the frame action revision, seek report decisions and the
browser readiness verdict. `picture-holds.js` observes each owner's change
before signalling the state machine. `player.js` observes the call and
settlement of play. `first-advancing-frame.js` records callback evidence,
candidate and decoder baseline from the same observation that decides the
canonical frame. `SubtitlePlayback.js` records the selected track and actual
cue installation. `waiting.js` records the text it places in the live overlay.

```mermaid
flowchart TD
  I["Viewer intent with target and ranges"]
  D["Debounce and seek report when required"]
  A["Readiness request and observed answer"]
  V["Page verdict including any subtitle veto"]
  H["Release of required holds"]
  P["Permission, playing and decoder evidence"]
  F["Candidate frame callback"]
  C["Advancing confirmation"]
  W["Display update or clear"]
  I --> D --> A --> V --> H --> P --> F --> C
  I -->|"Prepared target without hold"| F
  V --> W
  C -->|"Compare canonical time with render"| W
```

The version 2 actual trace writer supplies the page, action revision, sequence
and monotonic clock. The progress transport assigns the request identifier
before dispatch and retains that exact identity for the response and each
evaluation. Each gate records its read schedule and wakes. A released gate
states the request that supported it when one is known. Its release can
precede or follow other owners' independent observations. A late response
keeps the identity from dispatch.

The frame observer applies the existing audio and movement rules. Captured
ranges are bounded by the contract's interval limit and carry the full counts
and coverage at the sample position. Two callback marks distinguish canonical
presentation and confirmation. A paused-target callback cannot stand in for
advancing presentation. Display observation records describe DOM visibility,
with paint observation explicitly false. The logged frame time and every
previous render time remain available for comparison even when an estimate
was replaced before confirmation. Track selection identifiers belong to each
producer. The browser increments its selection serial when a different
choice replaces the previous choice, so turning a track off and selecting
it again gives the next installation a different serial. Duplicate writes
of the current choice preserve the serial. Cues can already be installed
when the track is selected again, in which case there is no new installation.

The proxy aliases the object that owns its selection. The request identity
joins a browser readiness evaluation to the proxy response and its stated
selection. Action, seek and track narrow the candidates for joining cue
publication to browser installation. When the same track is selected again
within that scope, those fields alone cannot identify which proxy selection
supplied an installation. The existing cue store has no shared selection
identifier. Such an installation-to-publication join remains unknown.
