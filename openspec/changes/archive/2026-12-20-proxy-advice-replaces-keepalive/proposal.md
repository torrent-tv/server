# Proposal: the proxy tells the page its advice; the page's 30 s progress request goes

Issue: torrent-tv/meta#539 (the paired proxy change is `openspec/changes/forecast-state` in `torrent-tv/proxy`, which
holds the design: "The 30 s progress request of the page and its replacement" and "The two repositories and the order").
Code anchors are `torrent-tv/server` `origin/main` bf8d405.

## Why

Owner decision, 2026-12-20, verbatim: «дорогого расчета в процессе быть НЕ ДОЛЖНО. лишних зарпосов в процессе быть
НЕ ДОЛЖНО.» and «Это все в скоупе текущей задачи». A viewer who plays or has paused sends a progress request every
30 s: `#keepSessionsAlive` (`public/domain/torrent-session.js:477-576`, `SESSION_KEEPALIVE_MS = 30_000` at `:16`).

What it is for, read in the code:

1. Presence: not any more. The method's own comment says the proxy takes presence from the connection since
   2026-09-05 (`torrent-session.js:462-469`), and the proxy disposes a session only after confirmed absence plus
   30 minutes (proxy `services/server/OutputLifecycle.js:134-146`). The comment at `:13-16` («well below the
   proxy's ten-minute session timeout») is outdated.
2. The reading: the answer is dispatched as `SESSION_EVENTS.PROGRESS` (`:526`); its one listener,
   `loading.js:821-824`, calls `#noteEffectiveQuality` (`loading.js:6378`), which reads four fields: `servingVerdict`,
   `minimumBufferSeconds`, `requestedHeight`, `requestedUrgent`.
3. Session end: a `404` deletes the session and dispatches `SESSION_EVENTS.GONE` (`:548-559`), which makes
   `loading.js:820` rebuild the session. The proxy disposes a live viewer's outputs when an encoder fails.

## What changes

- The proxy sends two messages on the data channel when the facts change: `viewing-advice` (the four fields) and
  `session-gone` (proxy contract: `docs/browser-proxy-contract.md`, section "Viewing advice and session end").
- `public/domain/webrtc-proxy.js` receives them (`onViewingAdvice`, `onSessionGone`, beside `onChaptersChanged`,
  `:306-315`, `:989-1011`); `loading.js` assigns them (next to `:4152-4153`): the advice goes to
  `#noteEffectiveQuality`, the end to what the `404` branch does now.
- Removed with it: `#keepSessionsAlive`, `SESSION_KEEPALIVE_MS`, `keepAliveTimer` (`:77`, `:599`), `#pingFailing` and
  its warnings, the `404` branch, `SESSION_EVENTS.PROGRESS` and its comment (`public/shared/events.js:153-165`), the
  outdated comment at `:13-16`. No fallback for a proxy that does not send the messages (`../AGENTS.md`, "Product
  rules": no compatibility for earlier contracts).
- The page holds no knowledge of the proxy's room (what it may keep pieces in, minus what other viewers' starts require) and does no handling of it
  (owner, 2026-12-20, verbatim: «тогда надо будет это подчистить там где осталось. информация о свободном месте и его обработка это задача
  прокси»). The one trace on `origin/main` bf8d405 is the wait text for the reason `cushion-exceeds-storage` (`public/domain/waiting-text.js:280-281`,
  asserted by `test/waiting-text.test.js:74`; the changelog line `CHANGELOG.md:529` is history). The line is dropped and no line for a storage or a
  speed reason replaces it: the proxy no longer sends the reason (it refuses, below). `routes/health/get.js` `disk` is the server's own cache disk and
  stays. A search of `origin/main` for `cushion-exceeds`, `storage-exceeds`, `storageBytes`, `hold enough`, `free disk` finds nothing else in code, docs,
  tests or fixtures (`cushion` elsewhere is the browser's buffer).
- The page moves the viewer when the proxy refuses a wait on the progress path (owner, 2026-12-20, by the coordinator: a proxy that cannot hold what a start
  without stops needs refuses with the existing `no-capacity`; any new wait, whether start, seek hold, stall wait or reconnect, whose stock does not
  fit is refused, and the page finds another proxy and continues from the same place, with no visible retry). Today the page handles `no-capacity`
  only on the opening request (`torrent-session.js:1152`, now `:979` on branch `ttv-539-impl`; `loading.js:5434-5446`) and drops it on the progress path:
  `fetchTranscodeProgress` reads every `409` as a superseded generation and returns `null` (`torrent-session.js:1553-1566`, now `:1379-1389`). The change is only
  the trigger: a `NoCapacityError` from the progress path starts the page's recovery ladder, Level 2 (`loading.js:4842-4848`: re-select and replay the file
  with a server-side seek to the captured position), with the refusing proxy excluded as the opening's refusal excludes it. No new request, no poll
  (design, "The refusal on the progress path"). The server's choice of a proxy by room and the rest are meta#544.

## Out of scope

- The page's other progress requests, which stay (start wait, seek hold, the buffering poll while a stall is shown, the
  playlist wait, the reconnect probes): each needs the forecast or asks that the session exists.
- The net report every 1.5 s (`public/domain/net-report.js:31`): it carries the viewer's phase to the proxy.
- The application state machine (`public/domain/app-state.js`): no state or transition changes.

## Order

This change merges after the add-on release that carries the proxy change, as `../AGENTS.md`, "Process" rule 3 says: a
page without the keepalive against a proxy that does not push would never learn the quality request. The old page
against the new proxy is unaffected: it ignores messages of an unknown type with no `requestId`
(`webrtc-proxy.js:1040`) and its keepalive is answered by the cheap fields. The room part has the same order: the old page reads the refusal's `409` as a superseded generation, drops it and waits as before (the overlay as it was); the proxy that sends the refusal is installed before the page that moves on it.
