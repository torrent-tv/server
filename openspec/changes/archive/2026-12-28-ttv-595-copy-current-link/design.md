# Design

## Evidence at the base (`81c6f2a4`)

- `public/index.html:143–193`: a native button advertises a menu; the menu has
  two choices. `public/components/player/player.js:494–545` toggles the popover
  and copies from the menu click, not the button click.
- `player.js:548–579` already reads `video.currentTime`, floors to whole
  seconds, omits zero/unavailable time, and appends `currentTime`. The copied
  class and reset timer produce the red feedback (`player.css:239–242`).
- `public/components/loading/loading.js:3815–3840,5292–5298` owns the base
  share URL, preserving source and, when available, file and work identity;
  it publishes `PLAYER:SET_SHARE_LINK`. `Player` owns the media element and
  receives the base URL. `public/domain/url-state.js:112–151` defines zero or
  missing time as the start of playback and uses whole seconds.
- `player.js:749–757,786–793,825–831` wires and resets the obsolete menu and
  copied state; the source reset also clears the URL and hides the button.
  `test/player-reset.test.js:81,87` specifically exercises popover reset.

## Decision

Retain the native share button with a stable accessible name describing its
current-time copy action. As the existing button click is a user activation,
read the current time synchronously there and invoke `navigator.clipboard.writeText`
exactly once without any intermediate menu. Keep the existing missing-source
and time guards, whole-second rounding, URL query conventions and failure
warning; log successful copy without including the URL or magnet. Every click
reads the current media position anew. No playback intent is emitted.
Keep activation keys on the native button: media-chrome 4.19.5
(`src/js/media-controller.ts`, `#keyDownHandler`, `keyboardShortcutHandler`)
otherwise prevents Space’s default action and handles it as a playback toggle.

Remove menu markup/ARIA, positioning and CSS, DOM reference, event listener,
choice branch, copied class, timer and source epoch used only by the feedback.
Do not replace them with another transient success state. Retain the shared
button styling and normal hover and keyboard focus affordances. Reset still
clears the share URL and hides the button. No state machine transition is added.

This removes the menu rather than making its toggle reliable: one action instead
of two, less DOM and no timer. No new module or event is needed; the URL and
media element retain their current owners. The change is reversible as one patch.
