import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { bodyFrame, eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";
import { candidateOf, pageSocketClass } from "./fixtures/page-socket.js";
import { settled } from "./fixtures/turns.js";

const PROXY = proxySource("fake-proxy");

const flush = () => new Promise(resolve => setImmediate(resolve));
// The same promise, whose rejection a failed assertion before its await does not leave unhandled.
const held = promise => { promise.catch(() => {}); return promise; };

function setup(t, options) {
  const debugLines = [];
  t.mock.method(console, "debug", (...values) => debugLines.push(values.join(" ")));
  const peers = [];
  const sockets = [];
  class Channel extends EventTarget {
    readyState = "connecting";
    sent = [];
    bufferedAmount = 0;
    constructor(label) { super(); this.label = label; }
    send(raw) {
      if (this.readyState !== "open") throw new Error("Fake channel is closed");
      this.sent.push(typeof raw === "string" ? JSON.parse(raw) : raw);
    }
    open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
    receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
    close() {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      this.dispatchEvent(new Event("close"));
    }
    receiveFrame(flags, requestId, payload) {
      this.dispatchEvent(new MessageEvent("message", { data: bodyFrame(flags, requestId, payload) }));
    }
    answer(requestId) {
      this.receive(eventFrom(PROXY, "http.response", { status: 200, headers: {} }, { causationid: requestId }));
      this.receiveFrame(1, requestId, "ok");
    }
    get requests() { return eventsOf(this.sent, "http.request"); }
    get lastRequest() {
      const request = this.requests.at(-1);
      assert.ok(request, `no http.request was sent on ${this.label}`);
      return request;
    }
  }
  class Peer extends EventTarget {
    channels = [];
    candidates = [];
    connectionState = "new";
    iceConnectionState = "new";
    closed = 0;
    constructor() { super(); peers.push(this); }
    createDataChannel(label) { const channel = new Channel(label); this.channels.push(channel); return channel; }
    async createOffer() { return { type: "offer", sdp: "a=sctp-init:test\r\nother\r\n" }; }
    async setLocalDescription(description) { this.local = description; }
    async setRemoteDescription(description) { this.remote = description; }
    async addIceCandidate(candidate) { this.candidates.push(candidate); }
    async getStats() { return new Map(); }
    close() {
      if (this.closed) return;
      this.closed++;
      this.connectionState = "closed";
      for (const channel of this.channels) channel.close();
      this.dispatchEvent(new Event("connectionstatechange"));
    }
    connected() { this.connectionState = "connected"; this.dispatchEvent(new Event("connectionstatechange")); }
  }
  const globals = { RTCPeerConnection: Peer, WebSocket: pageSocketClass(sockets),
    location: { protocol: "https:", host: "test.invalid" }, window: globalThis };
  const previousGlobals = {};
  for (const [key, value] of Object.entries(globals)) {
    previousGlobals[key] = globalThis[key];
    globalThis[key] = value;
  }
  const proxy = new WebRtcProxy("fake-proxy", null, true, options);
  t.after(() => {
    proxy.close();
    for (const [key, value] of Object.entries(previousGlobals)) globalThis[key] = value;
  });
  return { proxy, peers, sockets, debugLines };
}

/** `controlFirst` runs with the control channel open and the media channel not yet. */
async function connect(t, { controlFirst = null, beforeControlOpens = null, ...options } = {}) {
  const state = setup(t, options);
  const ready = state.proxy.connect();
  await settled();
  state.sockets[0].answers("media-answer");
  await settled();
  state.peers[0].connected();
  const media = state.peers[0].channels.find(channel => channel.label === "proxy");
  if (!controlFirst) media.open();
  const control = state.peers[1].channels[0];
  state.sockets[1].answers("control-answer", [candidateOf("candidate:test 1 udp 1 203.0.113.1 1000 typ host")]);
  await settled();
  assert.equal(state.peers[1].remote.sdp, "control-answer");
  assert.equal(state.peers[1].candidates.length, 1);
  assert.deepEqual(state.peers[0].candidates, [], "control candidates never reach the media peer");
  await beforeControlOpens?.(media);
  control.open();
  if (controlFirst) {
    controlFirst(control);
    media.open();
  }
  await ready;
  return { ...state, media, control };
}

test("control answers arrive while media is outstanding, using the same proxy and distinct peers", async t => {
  const { proxy, media, control, peers, sockets, debugLines } = await connect(t);
  assert.equal(peers.length, 2);
  const offers = sockets.flatMap(socket => socket.offers);
  assert.ok(offers.every(offer => offer.proxyId === "fake-proxy" && !offer.description.sdp.includes("sctp-init")));
  assert.deepEqual(offers.map(({ role }) => role), ["media", "control"]);
  assert.notEqual(offers[0].id, offers[1].id);
  const film = held(proxy.fetch("/transcode/output/seg0.m4s"));
  const forecast = held(proxy.fetch("/api/viewers/viewer/forecast"));
  await flush();
  assert.equal(media.lastRequest.data.path, "/transcode/output/seg0.m4s");
  assert.equal(control.lastRequest.data.path, "/api/viewers/viewer/forecast");
  control.answer(control.lastRequest.id);
  assert.equal(await (await forecast).text(), "ok");
  media.answer(media.lastRequest.id);
  assert.equal(await (await film).text(), "ok");
  assert.ok(debugLines.some(line => line.includes(`[dc-load] /transcode/output/seg0.m4s requestId=${media.lastRequest.id}`)));
  assert.equal(media.lastRequest.source, control.lastRequest.source, "both name one viewer");
  const progress = held(proxy.fetch("/api/transcode-sessions/session-1/progress"));
  await flush();
  const progressRequest = [...media.requests, ...control.requests].find(request =>
    request.data.path === "/api/transcode-sessions/session-1/progress");
  assert.ok(progressRequest);
  (media.sent.includes(progressRequest) ? media : control).answer(progressRequest.id);
  assert.equal(await (await progress).text(), "ok");
  assert.ok(debugLines.some(line => line.includes(`[dc-load] /api/transcode-sessions/session-1/progress requestId=${progressRequest.id}`)),
    debugLines.join("\n"));
});

test("control loss rejects its requests, preserves media and reconnects without replaying actions", async t => {
  const { proxy, peers, sockets, media, control } = await connect(t);
  const calls = [];
  proxy.onControlEnded = error => calls.push(["control ended", error.message]);
  proxy.onConnectionLost = () => calls.push(["lost"]);
  const film = proxy.fetch("/stream").then(() => "answered", error => error);
  const plan = proxy.fetch("/api/playback-plan", { method: "POST" });
  const refused = assert.rejects(plan, { code: "CONTROL_ENDED", message: /Control data channel closed/ });
  await flush();
  const oldId = sockets[1].offers[0].id;
  control.close();
  await refused;
  await flush();
  assert.deepEqual(calls, [["control ended", "Control data channel closed."]]);
  assert.equal(peers[0].closed, 0);
  assert.equal(peers.length, 3);
  assert.equal(media.readyState, "open");
  const replacement = peers[2].channels[0];
  await settled();
  assert.equal(sockets[2].offer?.role, "control");
  assert.notEqual(sockets[2].offer.id, oldId);
  sockets[2].answers("late", [candidateOf("candidate:late")], oldId);
  await settled();
  assert.deepEqual([peers[2].remote, peers[2].candidates], [undefined, []]);
  replacement.open();
  await flush();
  assert.deepEqual(replacement.requests, []);
  const next = held(proxy.fetch("/healthz"));
  await flush();
  replacement.answer(replacement.lastRequest.id);
  await next;
  media.answer(media.lastRequest.id);
  assert.equal(await film, "answered");
});

test("a request that waits for a control connection fails as a loss when the media connection ends", async t => {
  const { proxy, media, control } = await connect(t);
  t.mock.method(console, "warn", () => {});
  control.close();
  await flush();
  const refused = assert.rejects(proxy.fetch("/healthz"), { code: "TRANSPORT_LOST" });
  media.close();
  await refused;
});

for (const [name, ask] of [["a request", proxy => proxy.fetch("/healthz")], ["a ping", proxy => proxy.ping()]]) {
  test(`${name} over a media channel that is closing fails with the code of a lost connection`, { timeout: 5_000 }, async t => {
    const { proxy, media, control } = await connect(t);
    media.readyState = "closing";
    await assert.rejects(ask(proxy), { code: "TRANSPORT_LOST" });
    assert.deepEqual(control.requests, []);
  });

  test(`${name} whose media channel is closing when its wait for a control connection ends fails with that code too`, { timeout: 5_000 },
    async t => {
      const { proxy, peers, media, control } = await connect(t);
      t.mock.method(console, "warn", () => {});
      control.close();
      await flush();
      const refused = held(assert.rejects(ask(proxy), { code: "TRANSPORT_LOST" }));
      media.readyState = "closing";
      const replacement = peers[2].channels[0];
      replacement.open();
      await refused;
      assert.deepEqual(replacement.requests, []);
    });
}

const REFUSALS = [
  ["ended by the server", socket => { socket.drops(1008, "attempt over"); }, undefined],
  ["refused by a proxy without a place", socket => { socket.drops(1013, "proxy full"); }, "PROXY_FULL"],
  ["refused by a full server", socket => { socket.drops(1013, "server full"); }, "SERVER_FULL"],
  ["answered by two processes of the proxy", async socket => {
    socket.answers("the answer of the process before");
    await settled();
    socket.answers("the answer of the process after");
  }, undefined]
];

for (const [how, refuse, code] of REFUSALS) {
  test(`a first control connection ${how} fails the connect with its own code`, { timeout: 5_000 }, async t => {
    t.mock.method(console, "warn", () => {});
    const { proxy, peers, sockets } = setup(t);
    const failed = held(proxy.connect().then(() => assert.fail("the page connected"), error => error));
    await settled();
    sockets[0].answers("media-answer");
    await settled();
    peers[0].connected();
    peers[0].channels.find(channel => channel.label === "proxy").open();
    await refuse(sockets[1]);
    assert.equal((await failed).code, code);
  });

  test(`a request that waits for a rebuilt control connection ${how} fails with the code of a lost connection`, { timeout: 5_000 }, async t => {
    t.mock.method(console, "warn", () => {});
    const { proxy, sockets, media, control } = await connect(t);
    control.close();
    await settled();
    const refused = held(assert.rejects(proxy.fetch("/healthz"), { code: "TRANSPORT_LOST" }));
    await refuse(sockets[2]);
    await refused;
    assert.equal(media.readyState, "open");
  });
}

for (const [how, end] of [
  ["closes", peer => { peer.channels[0].close(); }],
  ["fails on its channel", peer => { peer.channels[0].dispatchEvent(new Event("error")); }],
  ["loses its peer", peer => {
    peer.connectionState = "failed";
    peer.dispatchEvent(new Event("connectionstatechange"));
  }],
  ["closes with its peer", peer => {
    peer.connectionState = "closed";
    peer.dispatchEvent(new Event("connectionstatechange"));
  }],
  ["runs out of time", (_peer, t) => { t.mock.timers.tick(30_000); }]
]) {
  test(`a request that waits for a rebuilt control connection that ${how} fails with the code of a lost connection`, { timeout: 5_000 },
    async t => {
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
      t.mock.method(console, "warn", () => {});
      const { proxy, peers, media, control } = await connect(t);
      control.close();
      await flush();
      const refused = held(assert.rejects(proxy.fetch("/healthz"), { code: "TRANSPORT_LOST" }));
      await flush();
      end(peers[2], t);
      await refused;
      assert.equal(media.readyState, "open");
    });
}

/** What the browser may refuse while a control connection is made: `(error, spared)`, the first `spared` of them it makes. */
const MAKING = [
  ["the peer connection", (error, spared) => {
    const Peer = globalThis.RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Peer {
      constructor() {
        if (spared-- <= 0) throw error;
        super();
      }
    };
  }],
  ["the channel", error => {
    const Peer = globalThis.RTCPeerConnection;
    globalThis.RTCPeerConnection = class extends Peer {
      createDataChannel(label, options) {
        if (label === "proxy-control") throw error;
        return super.createDataChannel(label, options);
      }
    };
  }],
  ["the signalling", (error, spared) => {
    const Socket = globalThis.WebSocket;
    globalThis.WebSocket = class extends Socket {
      constructor(url) {
        if (spared-- <= 0) throw error;
        super(url);
      }
    };
  }]
];

for (const [what, refuse] of MAKING) {
  test(`${what} of a rebuilt control connection cannot be made: a request fails with the code of a lost connection, and attempts go on`,
    { timeout: 5_000 }, async t => {
      let now = 0;
      t.mock.method(performance, "now", () => now);
      t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
      const { mock: said } = t.mock.method(console, "warn", () => {});
      const { proxy, peers, media, control } = await connect(t);
      const makes = { RTCPeerConnection: globalThis.RTCPeerConnection, WebSocket: globalThis.WebSocket };
      refuse(new Error("the browser makes no more of them"), 0);
      control.close();
      await flush();
      await assert.rejects(proxy.fetch("/healthz"), { code: "TRANSPORT_LOST", message: "the browser makes no more of them" });
      assert.ok(said.calls.some(({ arguments: [line] }) => /^\[ice-control\] .*the browser makes no more of them$/.test(line)), "the reason is in the console");
      assert.equal(media.readyState, "open");
      assert.ok(peers.slice(1).every(peer => peer.closed > 0), "a peer of a failed attempt is left open");
      Object.assign(globalThis, makes);
      const { length } = peers;
      now += 2_000;
      t.mock.timers.tick(2_000);
      assert.equal(peers.length, length + 1, "the next attempt starts 2 s after the last one");
    });

  test(`${what} of the first control connection cannot be made: the connect fails with that error`, { timeout: 5_000 }, async t => {
    t.mock.method(console, "warn", () => {});
    const { proxy, sockets } = setup(t);
    const error = new Error("the browser makes no more of them");
    // The media connection is made first, and the control one after its answer.
    refuse(error, 1);
    const failed = proxy.connect().then(() => assert.fail("the page connected"), reason => reason);
    await settled();
    sockets[0].answers("media-answer");
    assert.equal(await failed, error);
  });
}

test("a control request after a rebuilt association closed at once starts the next one, whose end is no loss", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(console, "warn", () => {});
  const pass = async ms => { now += ms; t.mock.timers.tick(ms); await flush(); };
  const { proxy, peers, control } = await connect(t);
  let losses = 0;
  proxy.onConnectionLost = () => { losses++; };
  await pass(10_000);
  control.close();
  const opensAndCloses = () => { const [channel] = peers.at(-1).channels; channel.open(); channel.close(); };
  opensAndCloses();
  await pass(500);
  assert.equal(peers.length, 3, "nothing is built before 2 s are over");
  const refused = held(assert.rejects(proxy.fetch("/healthz"), Error));
  await flush();
  assert.equal(peers.length, 4, "the request starts the next one");
  opensAndCloses();
  await refused;
  await pass(1_999);
  assert.equal(peers.length, 4, "the 2 s count from the attempt of the request");
  await pass(1);
  assert.equal(peers.length, 5);
  assert.equal(losses, 0);
});

test("a server that is full when the control connection is built again is one failed attempt of it, and the film's connection stays", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.method(console, "warn", () => {});
  const { proxy, peers, sockets, media, control } = await connect(t);
  const calls = [];
  proxy.onConnectionLost = () => { calls.push("lost"); };
  now += 10_000;
  t.mock.timers.tick(10_000);
  control.close();
  await settled();
  assert.equal(sockets[2]?.offer?.role, "control");
  sockets[2].drops(1013, "server full");
  await settled();
  assert.deepEqual([calls, proxy.isOpen, media.readyState, peers[0].closed], [[], true, "open", 0]);
  now += 2_000;
  t.mock.timers.tick(2_000);
  await settled();
  assert.equal(sockets[3]?.offer?.role, "control", "the next attempt is made after 2 s");
  sockets[3].answers("control-answer");
  await settled();
  peers[3].channels[0].open();
  const next = held(proxy.fetch("/healthz"));
  await flush();
  peers[3].channels[0].answer(peers[3].channels[0].lastRequest.id);
  assert.equal(await (await next).text(), "ok");
});

/** The viewer's store as the connection uses it, which notes what it is told. */
function notingViewing() {
  const told = [];
  return { told, present: null,
    connected: connection => { told.push(["connected", connection]); },
    disconnected: (connection, { whole }) => { told.push(["disconnected", connection, whole]); },
    receive: (connection, event) => { told.push(["received", connection, event.id]); } };
}

test("what the proxy says of its store before the media channel is open is given to the viewer's store behind the connection", async t => {
  const viewing = notingViewing();
  const event = eventFrom(PROXY, "viewing.sync", [null, 2, ""], { subject: randomUUID() });
  const { proxy } = await connect(t, { viewing, controlFirst: control => {
    control.receive(event);
    assert.deepEqual(viewing.told, [], "the store has no connection yet");
  } });
  assert.deepEqual(viewing.told, [["connected", proxy.viewingConnection], ["received", proxy.viewingConnection, event.id]]);
});

test("a message of the store that cannot be sent ends the control channel, and another one is built", async t => {
  t.mock.method(console, "warn", () => {});
  const viewing = notingViewing();
  const { proxy, peers, control } = await connect(t, { viewing });
  const { viewingConnection } = proxy;
  control.send = () => { throw new Error("send refused"); };
  assert.doesNotThrow(() => { viewingConnection.send({ type: "viewer.sync", subject: randomUUID(), data: [null, 2, ""] }); });
  await flush();
  assert.equal(control.readyState, "closed");
  assert.deepEqual(viewing.told.at(-1), ["disconnected", viewingConnection, false]);
  assert.equal(peers.length, 3);
});

test("a link sample measured without a control channel is no failure to send", async t => {
  const { proxy, media, control, debugLines } = await connect(t);
  t.mock.method(console, "warn", () => {});
  control.close();
  const before = [media.sent.length, control.sent.length];
  proxy.sendLinkSample({ clockEpoch: 0, startedAt: 0, completedAt: 100, mbps: 8, medianMbps: 8 });
  assert.deepEqual([media.sent.length, control.sent.length], before);
  assert.deepEqual(debugLines.filter(line => line.includes("link sample")), []);
});

test("large request bodies and their cancellation stay on the media association", async t => {
  const { proxy, media, control } = await connect(t);
  const abort = new AbortController();
  const request = proxy.fetch("/api/sources", { method: "POST", body: "x".repeat(140_000), signal: abort.signal });
  const refused = assert.rejects(request, { name: "AbortError" });
  await flush();
  const start = media.requests[0];
  assert.ok(start);
  assert.deepEqual(control.requests, []);
  abort.abort();
  await refused;
  assert.deepEqual(eventsOf(media.sent, "http.cancel").map(cancel => cancel.causationid), [start.id]);
});

test("speed samples, subtitle files and covers use media while subtitle selection uses control", async t => {
  const { proxy, media, control } = await connect(t);
  for (const path of ["/api/link-probe?bytes=2097152", "/api/delivery-sink?bytes=8388608",
    "/api/subtitles?sourceKey=file&fileIndex=0", "/api/sources/file/files/0/cover", "/media?fileIndex=0"]) {
    const response = held(proxy.fetch(path));
    const request = media.lastRequest;
    assert.equal(request.data.path, new URL(path, "http://test").pathname);
    media.answer(request.id);
    await response;
  }
  const selected = held(proxy.fetch("/api/subtitles", { method: "POST", body: "{}" }));
  await flush();
  assert.equal(control.lastRequest.data.path, "/api/subtitles");
  control.answer(control.lastRequest.id);
  await selected;
});

test("initial connection waits for control and cancellation closes both peers", async t => {
  const { proxy, peers, sockets } = setup(t);
  let isOver = false;
  const ready = proxy.connect();
  const refused = assert.rejects(ready, { name: "AbortError" }).then(() => { isOver = true; });
  await settled();
  sockets[0].answers("media-answer");
  await settled();
  peers[0].channels[0].open();
  await flush();
  assert.equal(isOver, false);
  proxy.close();
  await refused;
  assert.deepEqual(peers.map(peer => peer.closed), [1, 1]);
});

test("cancelling control preparation sends no request and does not interrupt media", async t => {
  const { proxy, peers, control } = await connect(t);
  control.close();
  await flush();
  const abort = new AbortController();
  const request = proxy.fetch("/healthz", { signal: abort.signal });
  abort.abort();
  await assert.rejects(request, { name: "AbortError" });
  peers[2].channels[0].open();
  assert.deepEqual(peers[2].channels[0].requests, []);
  assert.equal(peers[0].closed, 0);
});

test("lost signalling does not stop playback and control recovery makes an offer of its own over a new socket", async t => {
  const { proxy, peers, sockets, media, control } = await connect(t);
  sockets[0].drops(1006);
  sockets[1].drops(1012, "server restart");
  await settled();
  assert.equal(sockets.length, 2, "a connected page opens no socket again");
  assert.equal(control.readyState, "open");
  assert.equal(media.readyState, "open");
  control.close();
  await flush();
  assert.equal(sockets.length, 3);
  await settled();
  assert.equal(sockets[2].offer?.proxyId, "fake-proxy");
  peers[2].channels[0].open();
  const response = held(proxy.fetch("/healthz"));
  await flush();
  peers[2].channels[0].answer(peers[2].channels[0].lastRequest.id);
  await response;
  assert.equal(peers[0].closed, 0);
});

test("control probes cannot conceal stopped media delivery", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { proxy, media, control } = await connect(t);
  let stalled = 0;
  proxy.onDeliveryStalled = () => { stalled++; };
  media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 1 }));
  now = 500;
  t.mock.timers.tick(500);
  media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 2 }));
  const request = proxy.fetch("/stream");
  const refused = assert.rejects(request, { name: "AbortError" });
  for (let seq = 1; seq <= 8; seq++) {
    now += 500;
    t.mock.timers.tick(500);
    control.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq }));
    await flush();
  }
  assert.equal(stalled, 1);
  proxy.close();
  await refused;
});

test("silent control is replaced without losing a media connection that still delivers", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { proxy, peers, media, control } = await connect(t);
  control.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 1 }));
  now = 500;
  t.mock.timers.tick(500);
  control.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 2 }));
  const request = proxy.fetch("/healthz");
  const refused = held(assert.rejects(request, /Control delivery lost/));
  await flush();
  now = 2500;
  media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 1 }));
  t.mock.timers.tick(2000);
  await flush();
  now = 61_000;
  media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 2 }));
  t.mock.timers.tick(58_500);
  await flush();
  assert.equal(peers.length, 3, "the silent control connection is built again");
  assert.equal(peers[0].closed, 0);
  await refused;
});

test("probe reports contain only the counters and probes of their own association", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { peers, media, control } = await connect(t);
  for (const [index, label, bytes] of [[0, "proxy", 120], [1, "proxy-control", 20]]) {
    t.mock.method(peers[index], "getStats", async () => new Map([
      ["transport", { type: "transport", bytesReceived: bytes }],
      ["channel", { type: "data-channel", label, messagesReceived: 2, bytesReceived: bytes }]
    ]));
  }
  media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 11 }));
  control.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 22 }));
  t.mock.timers.tick(5000);
  await flush();
  t.mock.timers.tick(500);
  const report = channel => {
    const sent = eventsOf(channel.sent, "link.report").at(-1);
    assert.ok(sent, `no link.report was sent on ${channel.label}`);
    return sent.data;
  };
  assert.deepEqual(report(media).seen, { proxy: 11 });
  assert.deepEqual(report(control).seen, { "proxy-control": 22 });
  assert.deepEqual(Object.keys(report(media).report.channels), ["proxy"]);
  assert.deepEqual(Object.keys(report(control).report.channels), ["proxy-control"]);
  assert.equal(report(media).report.transportBytesReceived, 120);
  assert.equal(report(control).report.transportBytesReceived, 20);
});

async function answerRequest(proxy, media, control, path) {
  const pending = held(proxy.fetch(path));
  await flush();
  const { pathname, search } = new URL(path, "http://proxy");
  const request = [...media.requests, ...control.requests].find(({ data }) =>
    data.path === pathname && data.query === search.slice(1));
  assert.ok(request, `no request was sent for ${path}`);
  (media.sent.includes(request) ? media : control).answer(request.id);
  assert.equal(await (await pending).text(), "ok");
  return request;
}

const loadLines = debugLines => debugLines.filter(line => line.startsWith("[dc-load]"));

test("a source stats request writes a data channel load line with its path and request id", async t => {
  const { proxy, media, control, debugLines } = await connect(t);
  const path = "/api/sources/torrent%3Aabc/stats?fileIndex=0";
  const request = await answerRequest(proxy, media, control, path);
  const lines = loadLines(debugLines).filter(line => line.includes("/stats"));
  assert.equal(lines.length, 1, debugLines.join("\n"));
  assert.ok(lines[0].startsWith(`[dc-load] ${path} requestId=${request.id}`), lines[0]);
});

test("a source stats request with the metadata-wait query writes a line with the full path", async t => {
  const { proxy, media, control, debugLines } = await connect(t);
  const path = "/api/sources/torrent%3Aabc/stats?fileIndex=0&consumer=viewer";
  await answerRequest(proxy, media, control, path);
  const lines = loadLines(debugLines).filter(line => line.includes("/stats"));
  assert.equal(lines.length, 1, debugLines.join("\n"));
  assert.ok(lines[0].startsWith(`[dc-load] ${path} `), lines[0]);
});

test("a source stats request without a query writes a line with its path", async t => {
  const { proxy, media, control, debugLines } = await connect(t);
  const path = "/api/sources/torrent%3Aabc/stats";
  await answerRequest(proxy, media, control, path);
  const lines = loadLines(debugLines).filter(line => line.includes("/stats"));
  assert.equal(lines.length, 1, debugLines.join("\n"));
  assert.ok(lines[0].startsWith(`[dc-load] ${path} `), lines[0]);
});

test("small requests of other paths and near stats paths write no data channel load line", async t => {
  const { proxy, media, control, debugLines } = await connect(t);
  for (const path of ["/api/viewers/viewer/forecast", "/api/sources/torrent%3Aabc/stats/extra", "/api/sources/torrent%3Aabc/statsx",
    "/api/sources/torrent%3Aabc/nested/stats", "/api/viewers/viewer/stats", "/api/sources//stats"]) {
    await answerRequest(proxy, media, control, path);
  }
  assert.deepEqual(loadLines(debugLines), [], debugLines.join("\n"));
});

test("progress and media requests still write their data channel load lines", async t => {
  const { proxy, media, control, debugLines } = await connect(t);
  const progress = await answerRequest(proxy, media, control, "/api/transcode-sessions/session-1/progress");
  const segment = await answerRequest(proxy, media, control, "/transcode/output/seg0.m4s");
  const lines = loadLines(debugLines);
  assert.ok(lines.some(line => line.startsWith(`[dc-load] /api/transcode-sessions/session-1/progress requestId=${progress.id}`)), lines.join("\n"));
  assert.ok(lines.some(line => line.startsWith(`[dc-load] /transcode/output/seg0.m4s requestId=${segment.id}`)), lines.join("\n"));
});

/** Mocked clock and timers; `pass` moves both. */
function clocked(t) {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(console, "warn", () => {});
  return { pass: async ms => { now += ms; t.mock.timers.tick(ms); await flush(); } };
}

/** A rebuilt association that opened while no seek waited, and ended 500 ms later with one waiting: the next is held. */
async function holding(t) {
  const { pass } = clocked(t);
  const viewing = notingViewing();
  const state = await connect(t, { viewing });
  const losses = [];
  state.proxy.onConnectionLost = () => { losses.push("lost"); };
  await pass(10_000);
  state.control.close();
  await flush();
  state.peers.at(-1).channels[0].open();
  viewing.present = { id: "seek-1", state: "waiting" };
  await pass(500);
  state.peers.at(-1).channels[0].close();
  await flush();
  assert.equal(state.peers.length, 3, "the next attempt is held for the rest of the 2 s");
  return { ...state, pass, losses };
}

test("a control request made while a seek waits and an attempt is held starts none, and is sent when it starts", async t => {
  const { proxy, peers, pass, losses } = await holding(t);
  const answered = held(proxy.fetch("/healthz"));
  await flush();
  assert.equal(peers.length, 3, "no attempt starts before its time");
  await pass(1_500);
  assert.equal(peers.length, 4);
  const [channel] = peers.at(-1).channels;
  channel.open();
  await flush();
  channel.answer(channel.lastRequest.id);
  assert.equal(await (await answered).text(), "ok");
  assert.deepEqual(losses, []);
});

test("a control request held for the next attempt fails at once when the connection is lost", async t => {
  const { proxy, media } = await holding(t);
  let code = null;
  proxy.fetch("/healthz").catch(error => { code = error.code; });
  await flush();
  media.close();
  await flush();
  assert.equal(code, "TRANSPORT_LOST");
});

test("an association built again while a seek waited is built again once the seek is answered", async t => {
  const { pass } = clocked(t);
  const viewing = notingViewing();
  viewing.present = { id: "seek-1", state: "waiting" };
  const { proxy, peers, control } = await connect(t, { viewing });
  let losses = 0;
  proxy.onConnectionLost = () => { losses++; };
  await pass(10_000);
  control.close();
  await flush();
  peers.at(-1).channels[0].open();
  viewing.present.state = "answered";
  await pass(10_000);
  peers.at(-1).channels[0].close();
  await flush();
  assert.equal(losses, 0);
  assert.equal(peers.length, 4);
});

test("the first control association is not the one rebuild of a seek that waits while it opens", async t => {
  const viewing = notingViewing();
  viewing.present = { id: "seek-1", state: "waiting" };
  t.mock.method(console, "warn", () => {});
  const { proxy, peers, control } = await connect(t, { viewing, controlFirst: () => {} });
  let losses = 0;
  proxy.onConnectionLost = () => { losses++; };
  control.close();
  await flush();
  assert.equal(losses, 0);
  assert.equal(peers.length, 3);
});

test("after a request's own attempt fails to open the next one is 2 s after it, not after the one before", async t => {
  const { pass } = clocked(t);
  const { proxy, peers, control } = await connect(t);
  await pass(10_000);
  control.close();
  const failsToOpen = () => { peers.at(-1).channels[0].close(); };
  await flush();
  failsToOpen();
  await pass(500);
  const refused = held(assert.rejects(proxy.fetch("/healthz"), Error));
  await flush();
  assert.equal(peers.length, 4);
  failsToOpen();
  await refused;
  await pass(1_999);
  assert.equal(peers.length, 4, "the attempt that was held before the request is dropped");
  await pass(1);
  assert.equal(peers.length, 5);
});

test("a control connection that opens late is judged from its opening", async t => {
  const { pass } = clocked(t);
  const { proxy, peers, media } = await connect(t, { beforeControlOpens: async channel => {
    await pass(5_000);
    channel.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 1 }));
  } });
  let losses = 0;
  proxy.onConnectionLost = () => { losses++; };
  await pass(40_000);
  media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 2 }));
  await pass(17_000);
  assert.equal(peers.length, 2, "62 s after it was built and 57 s after it opened");
  assert.equal(losses, 0);
});
