import assert from "node:assert/strict";
import test from "node:test";
import { SignallingSession } from "../public/domain/transport/signalling-session.js";
import { CONNECT_TIMEOUT_MS } from "../public/domain/connect-deadline.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";

// The page's side of holding an offer until its proxy connects (torrent-tv/meta#247, AC-55). The server keeps no signal for
// a proxy without a tunnel and says `proxy-offline`, then `proxy-connected`; the page sends again its offer, as it sent it,
// and every candidate it sent, in order, within the same attempt, until the answer is applied. Only fakes: a WebSocket
// and an RTCPeerConnection that record what they are given. No network, no real peer, no torrent.
const flush = () => new Promise(resolve => setImmediate(resolve));
const SDP = "v=0\r\na=sctp-init:abc\r\nm=application\r\n";
const SENT_SDP = "v=0\r\nm=application\r\n";
const PUBLIC = "candidate:1 1 udp 1 203.0.113.7 4000 typ srflx";
const SECOND = "candidate:2 1 udp 1 203.0.113.8 4001 typ srflx";

/** A clock for `performance.now`, which the page measures its waits with, moved by the returned function. */
function clock(t) {
  let now = 1_700_000_000_000;
  t.mock.method(performance, "now", () => now);
  return ms => { now += ms; };
}

/** Installs fake browser globals for one test; returns the fakes it created and the `console.debug` lines. */
function browser(t) {
  const peers = [];
  const sockets = [];
  const lines = [];
  class Channel extends EventTarget {
    readyState = "connecting";
    constructor(label) { super(); this.label = label; }
    send() {}
    close() { this.readyState = "closed"; }
  }
  class Peer extends EventTarget {
    channels = [];
    candidates = [];
    connectionState = "new";
    constructor() { super(); peers.push(this); }
    createDataChannel(label) { const channel = new Channel(label); this.channels.push(channel); return channel; }
    async createOffer() { return { type: "offer", sdp: SDP }; }
    async setLocalDescription(description) { this.local = description; }
    async setRemoteDescription(description) { this.remote = description; }
    async addIceCandidate(candidate) { this.candidates.push(candidate); }
    async getStats() { return new Map(); }
    close() { this.connectionState = "closed"; }
  }
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(url) { super(); this.url = url; sockets.push(this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
    close() { if (this.readyState !== 3) { this.readyState = 3; this.dispatchEvent(new Event("close")); } }
  }
  t.mock.method(console, "debug", (...parts) => { lines.push(parts.map(String).join(" ")); });
  const globals = { RTCPeerConnection: Peer, WebSocket: Socket,
    location: { protocol: "https:", host: "test.invalid" }, window: globalThis };
  const previous = {};
  for (const [key, value] of Object.entries(globals)) { previous[key] = globalThis[key]; globalThis[key] = value; }
  t.after(() => { for (const [key, value] of Object.entries(previous)) globalThis[key] = value; });
  return { peers, sockets, lines, Peer };
}

/** A SignallingSession over the fakes, up to the sent offer unless `until` is "open"; every hook recorded. */
async function started(t, { extra = {}, peer, until = "offer" } = {}) {
  const fakes = browser(t);
  const calls = { failures: [], tunnel: [], createPeer: 0 };
  const sessionObject = new SignallingSession({
    proxyId: "fake-proxy",
    createPeer: () => { calls.createPeer += 1; return peer ? peer() : new fakes.Peer(); },
    acceptCandidate: () => true,
    onFail: error => calls.failures.push(error),
    onProxyTunnel: state => calls.tunnel.push(state),
    ...extra
  });
  sessionObject.open();
  t.after(() => sessionObject.close());
  const socket = fakes.sockets[0];
  if (until === "offer") {
    socket.receive({ type: "session", sessionId: "s1" });
    await flush();
  }
  return { ...fakes, session: sessionObject, calls, socket };
}

const candidateMessage = (candidate, extra = {}) =>
  ({ type: "candidate", candidate, mid: "0", proxyId: "fake-proxy", ...extra });
const offerMessage = (extra = {}) => ({ type: "offer", sdp: SENT_SDP, proxyId: "fake-proxy", ...extra });

// ---- proxy-offline ----

test("proxy-offline is passed to onProxyTunnel with whether the server waits for the proxy", async t => {
  const { socket, calls } = await started(t);
  socket.receive({ type: "proxy-offline", waiting: true });
  socket.receive({ type: "proxy-offline", waiting: false });
  await flush();
  assert.deepEqual(calls.tunnel, [{ state: "offline", waiting: true }, { state: "offline", waiting: false }]);
});

test("proxy-offline is read only when its connectionId is the session's", async t => {
  const { socket, calls } = await started(t, { extra: { connectionId: "control-1" } });
  socket.receive({ type: "proxy-offline", waiting: true, connectionId: "control-2" });
  socket.receive({ type: "proxy-offline", waiting: true });
  await flush();
  assert.deepEqual(calls.tunnel, [], "another connection's message is not read");
  socket.receive({ type: "proxy-offline", waiting: true, connectionId: "control-1" });
  await flush();
  assert.deepEqual(calls.tunnel, [{ state: "offline", waiting: true }]);
});

test("proxy-offline and proxy-connected that arrive before the session are not read", async t => {
  const { socket, calls } = await started(t, { until: "open" });
  socket.receive({ type: "proxy-offline", waiting: true });
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(calls.tunnel, []);
  assert.deepEqual(socket.sent, []);
});

// ---- proxy-connected ----

test("proxy-connected sends the offer as it was sent, then every candidate sent, in order, on the same socket",
  async t => {
    const { socket, session, calls, sockets, peers } = await started(t);
    session.sendCandidate({ candidate: PUBLIC, sdpMid: "0" });
    session.sendCandidate({ candidate: SECOND, sdpMid: null });
    const before = socket.sent.length;
    assert.deepEqual(socket.sent, [offerMessage(), candidateMessage(PUBLIC), candidateMessage(SECOND)]);
    socket.receive({ type: "proxy-offline", waiting: true });
    socket.receive({ type: "proxy-connected" });
    await flush();
    assert.deepEqual(socket.sent.slice(before), [offerMessage(), candidateMessage(PUBLIC), candidateMessage(SECOND)]);
    assert.equal(socket.sent[before].sdp.includes("sctp-init"), false, "the offer is the copy that was sent");
    assert.equal(sockets.length, 1, "no new socket: the same attempt");
    assert.equal(peers.length, 1, "no new peer connection: the same attempt");
    assert.equal(calls.createPeer, 1);
    assert.deepEqual(calls.failures, []);
  });

test("proxy-connected resends a candidate the page sent while the proxy had no tunnel", async t => {
  const { socket, session } = await started(t);
  socket.receive({ type: "proxy-offline", waiting: true });
  session.sendCandidate({ candidate: PUBLIC, sdpMid: "0" });
  await flush();
  const before = socket.sent.length;
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(socket.sent.slice(before), [offerMessage(), candidateMessage(PUBLIC)]);
});

test("proxy-connected with no candidate sent resends the offer alone and reports 1 message", async t => {
  const { socket, calls } = await started(t);
  socket.receive({ type: "proxy-offline", waiting: true });
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(socket.sent, [offerMessage(), offerMessage()]);
  assert.deepEqual(calls.tunnel.at(-1), { state: "connected", resent: 1, waitedMs: 0 });
});

test("proxy-connected is passed to onProxyTunnel with the messages sent again and the performance.now milliseconds since proxy-offline",
  async t => {
    const advance = clock(t);
    const { socket, session, calls } = await started(t);
    session.sendCandidate({ candidate: PUBLIC, sdpMid: "0" });
    session.sendCandidate({ candidate: SECOND, sdpMid: "0" });
    socket.receive({ type: "proxy-offline", waiting: true });
    await flush();
    advance(2_500);
    socket.receive({ type: "proxy-connected" });
    await flush();
    assert.deepEqual(calls.tunnel, [
      { state: "offline", waiting: true },
      { state: "connected", resent: 3, waitedMs: 2_500 }
    ]);
  });

test("proxy-connected with no proxy-offline before it sends again and reports waitedMs null", async t => {
  const { socket, session, calls } = await started(t);
  session.sendCandidate({ candidate: PUBLIC, sdpMid: "0" });
  const before = socket.sent.length;
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(socket.sent.slice(before), [offerMessage(), candidateMessage(PUBLIC)]);
  assert.deepEqual(calls.tunnel, [{ state: "connected", resent: 2, waitedMs: null }]);
});

test("proxy-connected on a socket that is not open sends nothing and fails nothing", async t => {
  const { socket, calls } = await started(t);
  const before = socket.sent.length;
  socket.readyState = 3;
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.equal(socket.sent.length, before);
  assert.deepEqual(calls.failures, [], "the attempt ends on its own timeout");
});

test("the messages sent again carry the connectionId, and proxy-connected is read only with it", async t => {
  const { socket, session } = await started(t, { extra: { connectionId: "control-1" } });
  session.sendCandidate({ candidate: PUBLIC, sdpMid: "0" });
  const before = socket.sent.length;
  socket.receive({ type: "proxy-connected", connectionId: "control-2" });
  await flush();
  assert.equal(socket.sent.length, before, "another connection's proxy-connected sends nothing");
  socket.receive({ type: "proxy-connected", connectionId: "control-1" });
  await flush();
  assert.deepEqual(socket.sent.slice(before), [
    offerMessage({ connectionId: "control-1" }),
    candidateMessage(PUBLIC, { connectionId: "control-1" })
  ]);
});

test("proxy-connected sends again only until the answer is applied", async t => {
  const { socket, session, calls, peers } = await started(t);
  session.sendCandidate({ candidate: PUBLIC, sdpMid: "0" });
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.equal(socket.sent.length, 4, "before the answer: the offer and the candidate are sent again");
  socket.receive({ type: "answer", sdp: "the-answer" });
  await flush();
  assert.deepEqual(peers[0].remote, { type: "answer", sdp: "the-answer" });
  const before = socket.sent.length;
  const reported = calls.tunnel.length;
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.equal(socket.sent.length, before, "after the answer: nothing is sent");
  assert.equal(calls.tunnel.length, reported, "and nothing is reported");
});

test("proxy-connected while the offer is still being created sends nothing, and the offer is sent once", async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { socket } = await started(t, {
    peer: () => ({ createOffer: () => gate, setLocalDescription: async () => {} })
  });
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(socket.sent, []);
  release({ type: "offer", sdp: SDP });
  await flush();
  assert.deepEqual(socket.sent, [offerMessage()]);
});

test("proxy-connected after the session is closed sends nothing", async t => {
  const { socket, session, calls } = await started(t);
  const before = socket.sent.length;
  session.close();
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.equal(socket.sent.length, before);
  assert.deepEqual(calls.failures, []);
});

// ---- the media peer's log lines ----

/** The media peer up to its sent offer, with two local candidates sent. */
async function mediaPeerAfterOffer(t, proxyId) {
  const fakes = browser(t);
  const proxy = new WebRtcProxy(proxyId, null, true);
  const ready = proxy.connect();
  ready.catch(() => {});
  t.after(() => proxy.close());
  const socket = fakes.sockets[0];
  socket.receive({ type: "session", sessionId: "media-session" });
  await flush();
  for (const candidate of [PUBLIC, SECOND]) {
    const event = new Event("icecandidate");
    event.candidate = { candidate, sdpMid: null };
    fakes.peers[0].dispatchEvent(event);
  }
  return { ...fakes, proxy, ready, socket };
}

test("the media peer logs that the proxy has no tunnel yet, with whether the server waits", async t => {
  const { socket, lines } = await mediaPeerAfterOffer(t, "abcdef0123456789");
  socket.receive({ type: "proxy-offline", waiting: true });
  socket.receive({ type: "proxy-offline", waiting: false });
  await flush();
  assert.deepEqual(lines.filter(line => line.includes("has no tunnel yet")), [
    '[signal] proxy "abcdef01" has no tunnel yet (waiting: true)',
    '[signal] proxy "abcdef01" has no tunnel yet (waiting: false)'
  ]);
});

test("the media peer sends its offer and candidates again within the same attempt",
  async t => {
    const { socket, ready, sockets, peers } = await mediaPeerAfterOffer(t, "abcdef0123456789");
    let settled = false;
    ready.then(() => { settled = true; }, () => { settled = true; });
    socket.receive({ type: "proxy-offline", waiting: true });
    await flush();
    socket.receive({ type: "proxy-connected" });
    await flush();
    const signals = socket.sent.map(message => message.type);
    assert.deepEqual(signals, ["offer", "candidate", "candidate", "offer", "candidate", "candidate"]);
    assert.deepEqual(socket.sent.slice(3), socket.sent.slice(0, 3));
    assert.equal(settled, false, "the connect is still in its attempt");
    assert.equal(sockets.length, 1);
    assert.equal(peers.length, 1);
  });

test("the media peer's line for the messages sent again names the count and the wait", async t => {
  const advance = clock(t);
  const { socket, lines } = await mediaPeerAfterOffer(t, "abcdef0123456789");
  socket.receive({ type: "proxy-offline", waiting: true });
  await flush();
  advance(2_500);
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(lines.filter(line => line.includes("sent again")), [
    '[signal] proxy "abcdef01" connected, offer and 2 candidate(s) sent again 2500 ms after it had no tunnel'
  ]);
});

test("the media peer writes a proxy id holding a line break on one line in both lines", async t => {
  const forged = "ab\n[evt] forged line, and more after it";
  const { socket, lines } = await mediaPeerAfterOffer(t, forged);
  socket.receive({ type: "proxy-offline", waiting: true });
  socket.receive({ type: "proxy-connected" });
  await flush();
  const written = lines.filter(line => line.includes("has no tunnel yet") || line.includes("sent again"));
  assert.equal(written.length, 2);
  for (const line of written) {
    assert.equal(line.includes("\n"), false, line);
    assert.ok(line.includes(JSON.stringify(forged.slice(0, 8))), line);
  }
  assert.equal(lines.some(line => line.startsWith("[evt]")), false, "no line reads as another source's");
});

test("the media peer, told proxy-connected on a socket that is not open, sends nothing, logs it and lets the attempt end on its timeout",
  { timeout: 5_000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { socket, ready, lines } = await mediaPeerAfterOffer(t, "abcdef0123456789");
    let settled = false;
    ready.then(() => { settled = true; }, () => { settled = true; });
    const before = socket.sent.length;
    socket.readyState = 3;
    socket.receive({ type: "proxy-connected" });
    await flush();
    assert.equal(socket.sent.length, before);
    assert.deepEqual(lines.filter(line => line.includes("signalling socket is closed")), [
      '[signal] proxy "abcdef01" connected but the signalling socket is closed; the attempt ends when the socket closes'
    ]);
    assert.equal(settled, false, "the attempt is not ended by the message");
    t.mock.timers.tick(CONNECT_TIMEOUT_MS);
    await assert.rejects(ready, /timed out/);
  });

test("the media peer writes the closed-socket line on one line for a proxy id holding a line break",
  { timeout: 5_000 }, async t => {
    const forged = "ab\n[evt] forged line, and more after it";
    const { socket, lines } = await mediaPeerAfterOffer(t, forged);
    socket.readyState = 3;
    socket.receive({ type: "proxy-connected" });
    await flush();
    const written = lines.filter(line => line.includes("signalling socket is closed"));
    assert.equal(written.length, 1);
    assert.equal(written[0].includes("\n"), false, written[0]);
    assert.ok(written[0].includes(JSON.stringify(forged.slice(0, 8))), written[0]);
    assert.equal(lines.some(line => line.startsWith("[evt]")), false, "no line reads as another source's");
  });

// ---- the waiting record and the reports of a resend ----

test("proxy-offline reports waiting false unless the server said exactly true", async t => {
  const { socket, calls } = await started(t);
  socket.receive({ type: "proxy-offline", waiting: "yes" });
  await flush();
  assert.deepEqual(calls.tunnel, [{ state: "offline", waiting: false }]);
});

test("proxy-connected on a socket that is not open reports exactly the socket-closed state", async t => {
  const { socket, calls } = await started(t);
  socket.readyState = 3;
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(calls.tunnel, [{ state: "socket-closed" }]);
});

test("a second proxy-connected after one proxy-offline reports no wait", async t => {
  const advance = clock(t);
  const { socket, calls } = await started(t);
  socket.receive({ type: "proxy-offline", waiting: true });
  await flush();
  advance(1_000);
  socket.receive({ type: "proxy-connected" });
  await flush();
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(calls.tunnel.slice(1), [
    { state: "connected", resent: 1, waitedMs: 1_000 },
    { state: "connected", resent: 1, waitedMs: null }
  ]);
});

test("the media peer's line for a resend with no earlier proxy-offline says so", async t => {
  const { socket, lines } = await mediaPeerAfterOffer(t, "abcdef0123456789");
  socket.receive({ type: "proxy-connected" });
  await flush();
  assert.deepEqual(lines.filter(line => line.includes("sent again")), [
    '[signal] proxy "abcdef01" connected, offer and 2 candidate(s) sent again (no report before that it had no tunnel)'
  ]);
});
