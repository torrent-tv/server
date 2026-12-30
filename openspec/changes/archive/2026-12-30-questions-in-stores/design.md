# Design: questions (server)

Lines are those of server `4d77ce02`. Forms: the proxy's `questions-in-stores/design.md`.

`services/proxy-stores.js` gets `ask(proxyId, mediaInfo)`, which returns a promise of `{ copy, transcode }` or null, and replaces `requestCanServe`.

1. It copies the eight fields of a question from what the page sent and nothing else. Today the page's object goes to every proxy whole.
2. No open tunnel, 32 questions open for that proxy (`MAX_OPEN`), a question above `MAX_SIGNAL_BYTES`, or a refusal of the writer: it rejects at once. The bound writes `[sync] question refused proxy=<id8> open=<n> limit=32`.
3. It writes `questions` with one entry more. The question ends by the first of three events, and its entry leaves `questions` then: its id is in the replica's `verdicts`; the proxy's last tunnel closes; 2 000 ms have passed, today's bound
   (l.664), whose end is logged as `[sync] question unanswered proxy=<id8> ms=2000`.

The route (`can-serve/post.js:86-102`) treats a rejection as today: that proxy cannot serve. It answers 503 when it asked no proxy and at least one of them was at its bound; when it asked nobody and none was at its bound it
answers as today, with nobody named. A proxy without a tunnel, or a question that is too large or that the writer refuses, is no reason to ask again a moment later. The page takes any status but 2xx as an empty answer
(`public/components/loading/loading.js:5212-5216`). `mediaInfo` without a numeric `width` and `height` is answered 400: no proxy can say anything of it (`QualityOffer.js:311-315`).

`ask` rejects with `isAsked: false` when the proxy was not asked, and with `isFull: true` as well at the bound; the route tells the cases apart by these.

`proxy-tunnel-server.js` loses `TUNNEL_MESSAGES`, `pendingCanServeRequests`, `requestCanServe`, `createMessageHandling` and the branch `legacy` in `readFromProxy` (l.99-101, 494-496). `services/websocket-messages.js` stays for `/internal/hand-over`, which is stage 7. What it does when a handler fails, one line and the message lost, becomes a function of its own there,
`withFailureLogged`, which the tunnel and the page's socket use: an error of a handler must not end the process.

## Situations

| Situation | What happens |
|---|---|
| The tunnel is renewed | the question stays open and the verdict comes over the other tunnel |
| The proxy restarts within the 2 s | its last tunnel closes: the question ends |
| A hand-over | the question stays in the process that asked, whose tunnel is still open |
| The page leaves | the question ends by itself within 2 s; the route answers nobody |

## Decision

A proxy at its bound counts as one that did not answer, because the viewer is served as long as any proxy could be asked.
A question needs no rule of its own in `dropWhenOver`: it ends with the last tunnel, before the pair is looked at.
