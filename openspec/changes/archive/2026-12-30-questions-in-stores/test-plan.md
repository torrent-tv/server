# Test plan: the server asks a proxy in the store (server)

Issue torrent-tv/meta#574, stage 5, the third of the five changes. AC numbers are those of the issue.

## Scope and risk

In scope: `services/proxy-stores.js` (`ask`), `services/proxy-tunnel-server.js`, `routes/api/proxy-clients/can-serve/post.js`.
Out of scope: how a proxy finds its verdict (the proxy repository), what the page does with the answer (it does not change).

| Risk | Depth |
|---|---|
| a question that never ends keeps a place, or the stores grow with each question | highest: each of the three ends, each once and against the others; 10 000 questions |
| a page floods a proxy | the bound at 32 and 33, one proxy and two |
| what a page sends reaches a proxy unchecked | the eight fields, a field more, a size of another type, a text that is too long |
| an old message still has an effect | each old form, before and after the proof |

## Types and levels

Runner: `node --test test/<name>.test.js`; each test has a `timeout`.

| Level | Files | AC |
|---|---|---|
| unit, the route, the tunnel server and the client store over a fake socket; the proxy's stores are the contract's (`fixtures/tunnel-proxy.js`) | `proxy-questions`, `proxy-answers-contact`, `proxy-registry-without-name` | 5.1 |
| the same without the route | `proxy-tunnel-contract`, `websocket-messages`, `log-line-values` | 5.5 |
| unit, the page's change of the proxy over the server's route | `registration-moves-on` | 5.1 |
| integration, `server.js` as a child process | `proxy-tunnel-replaced`, `websocket-messages` | 5.1, 5.5 |
| search, by the implementer (`tasks.md` 1.5) | none | 5.5 |

The questions are asked as the page asks them, by `POST /api/proxy-clients/can-serve`. The route takes `tunnelServer` as today; `registration-moves-on`, which has a fake of it, gives it `ask(proxyId, mediaInfo)` with the result that `design.md` names.

## Case coverage

- Positive: a verdict with heights by copy, by encoding; a question before, during and after a renewal of the tunnel; the same on a real socket.
- Negative: a verdict without a height, null, for another proxy's question, too late; a description without numbers for its size; a question above 4 000 bytes; every old form of an answer.
- Boundary: 32 and 33 open questions; 1 999 and 2 000 ms; one byte in both stores after 10 000 questions.
- Sequence: a question after the bound was reached and left; a proxy that comes back after its last tunnel closed.

Deliberate gaps:

- A question of exactly 4 000 bytes cannot be made: the contract takes no text above 256 characters in its fields. The test is one of a text of 4 000.
- Which optional fields are absent and which are null is not compared: the contract takes both.
- A pool in which one proxy is at its bound and another refuses its question for its size: `design.md` says nothing of its status.

### Existing tests

| File | What happens |
|---|---|
| `proxy-tunnel-contract`, `log-line-values` | the old answer to a question is dropped as any other old form, also before the proof; "is handled in it without a line" is removed |
| `proxy-tunnel-replaced` | the six tests of an answer on one of two tunnels are removed with their requirement; `proxy-questions` has the renewal, and the wire test asks through the store |
| `websocket-messages` | the table of fields and its tests are removed with their requirement; the tests of texts that are no message stay |
| `proxy-answers-contact`, `proxy-registry-without-name` | the proxy answers in its store |
| `registration-moves-on` | the fake tunnel server has `ask`; the file it describes has a width, without which the route answers 400 |

`proxy-choice`, `source-registration-contract` and `fixtures/viewing-proxy.js` need no change: none of them asks a question or uses an old form.

## Rules and exit

- Every test with a mark was seen red on the commit before: no question in the store, no line, no 400.
- No test waits a chosen time: the 2 000 ms pass on a fake clock, and messages of fakes arrive in turns of the event loop.
- Exit: `npm test` passes without a `todo` of this change, and the search of `tasks.md` 1.5 finds what it says.
