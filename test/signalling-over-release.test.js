/**
 * @file A page that is connecting while the server is replaced, or is killed, connects within its attempt (torrent-tv/meta#574,
 * stage 5, `signalling-stores`, "An attempt survives its socket"). The servers are two `server.js` processes; in front of them
 * stands a port that gives a connection to the one that serves, as nginx does. The page is its real signalling session over a
 * real `WebSocket` with a fake peer, the proxy its stores over `ws`. Everything is on 127.0.0.1, and there is no torrent.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import { connect, createServer } from "node:net";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { SignallingSession } from "../public/domain/transport/signalling-session.js";
import { silentPeer } from "./fixtures/server-process.js";
import { startSignalling, until } from "./fixtures/signalling-wire.js";
import { TunnelProxy } from "./fixtures/tunnel-proxy.js";

/** Above what two servers take to start on a loaded machine; it only turns a hang into a failure. */
const BOUND = { timeout: 180_000 };
const LIMIT_MS = 60_000;
const PROXY = "proxy-1";
/** The page's wait before another socket is checked by `signalling-session`; here it passes this many times faster. */
const FASTER = 40;

/** The port the page connects to. `target` is the port of the server that gets the next connection; null refuses it. */
async function front(t) {
  const sockets = new Set();
  const server = createServer((client) => {
    if (server.target === null) {
      client.destroy();
      return;
    }
    const upstream = connect(server.target, "127.0.0.1");
    for (const [one, other] of [[client, upstream], [upstream, client]]) {
      sockets.add(one);
      one.on("error", () => {});
      one.on("close", () => { other.destroy(); });
      one.pipe(other);
    }
  });
  server.target = null;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  return server;
}

/** The page: its session as the owner of a peer opens it, and what became of it. */
function connectingPage(t, port) {
  const page = { peers: 0, sockets: 0, remotes: [], failures: [] };
  t.mock.method(console, "debug", () => {});
  const before = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { protocol: "http:", host: `127.0.0.1:${port}` } });
  const { WebSocket } = globalThis;
  globalThis.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args);
      page.sockets += 1;
    }
  };
  const session = new SignallingSession({
    proxyId: PROXY, role: "media", createReader, createWriter, log: () => {}, now: Date.now,
    setTimer: (act, ms) => setTimeout(act, ms / FASTER), clearTimer: clearTimeout,
    acceptCandidate: () => true,
    onFail: (error) => { page.failures.push(error.message); },
    createPeer: () => {
      page.peers += 1;
      return Object.assign(new EventTarget(), {
        createOffer: async () => ({ type: "offer", sdp: "v=0 offer" }),
        setLocalDescription: async () => {},
        setRemoteDescription: async ({ sdp }) => { page.remotes.push(sdp); },
        addIceCandidate: async () => {}
      });
    }
  });
  t.after(() => {
    session.close();
    globalThis.WebSocket = WebSocket;
    if (before) Object.defineProperty(globalThis, "location", before);
    else delete globalThis.location;
  });
  session.open();
  return page;
}

/** What the proxy writes when it has an offer: the same answer to every server. */
function answers(proxy) {
  proxy.write({ answers: Object.fromEntries(Object.keys(proxy.facts.offers)
    .map((offerId) => [offerId, { offerId, description: { type: "answer", sdp: "the-answer" }, candidates: [] }])) });
}

const hasOffer = (proxy) => Object.keys(proxy.facts.offers ?? {}).length === 1;

/** The slot `a` serves, a proxy is connected to it, and it has the offer of a page that waits for the answer. */
async function connectingOverSlotA(t, onLeaving = () => {}) {
  const a = await startSignalling(t, { env: { SERVER_SLOT: "a", SERVER_PEER: await silentPeer(t) } });
  const proxy = new TunnelProxy({ id: PROXY, onChange: (facts) => { if (facts.includes("leaving") && proxy.facts.leaving) onLeaving(); } });
  await a.tunnel(proxy);
  const port = await front(t);
  port.target = a.port;
  const page = connectingPage(t, port.address().port);
  await until(() => hasOffer(proxy), "the page's offer at the proxy", a.output);
  return { a, proxy, port, page };
}

test("a page that is connecting while the server hands over gets its answer over the old server, with one peer", { ...BOUND }, async (t) => {
  const moved = Promise.withResolvers();
  const { a, proxy, port, page } = await connectingOverSlotA(t, () => { moved.resolve(); });
  const b = await startSignalling(t, { env: { SERVER_SLOT: "b", SERVER_PEER: `127.0.0.1:${a.port}` }, ready: /^\[server\] Token validation/m });
  await moved.promise;
  await b.tunnel(new TunnelProxy({ id: PROXY }));
  await until(() => b.lines("[instance b] serving").length > 0, "the new server serving", () => `${a.output()}\n${b.output()}`, LIMIT_MS);
  port.target = b.port;
  answers(proxy);
  await until(() => page.remotes.length > 0, "the answer at the page", () => `${page.failures}\n${a.output()}`);
  assert.deepEqual(page, { peers: 1, sockets: 1, remotes: ["the-answer"], failures: [] });
});

test("a page whose server is killed before the answer connects over the next one, with the same peer", { ...BOUND }, async (t) => {
  const { a, port, page } = await connectingOverSlotA(t);
  port.target = null;
  a.child.kill("SIGKILL");
  await a.exited;
  const b = await startSignalling(t, { env: { SERVER_SLOT: "b", SERVER_PEER: await silentPeer(t) } });
  port.target = b.port;
  const proxy = new TunnelProxy({ id: PROXY });
  await b.tunnel(proxy);
  await until(() => hasOffer(proxy), "the page's offer at the proxy over the next server", () => `${page.failures}\n${b.output()}`);
  answers(proxy);
  await until(() => page.remotes.length > 0, "the answer at the page", () => `${page.failures}\n${b.output()}`);
  assert.ok(page.sockets >= 2);
  assert.deepEqual({ ...page, sockets: 2 }, { peers: 1, sockets: 2, remotes: ["the-answer"], failures: [] });
});
