import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { bodyFrame, eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";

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
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() { super(); sockets.push(this); }
    send(raw) { this.sent.push(JSON.parse(raw)); }
    receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }
  const globals = { RTCPeerConnection: Peer, WebSocket: Socket,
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
  state.sockets[0].receive({ type: "session", sessionId: "session" });
  await flush();
  state.sockets[0].receive({ type: "answer", sdp: "media-answer", separateControl: 2 });
  await flush();
  state.sockets[1].receive({ type: "session", sessionId: "control-session" });
  await flush();
  state.peers[0].connected();
  const media = state.peers[0].channels.find(channel => channel.label === "proxy");
  if (!controlFirst) media.open();
  const control = state.peers[1].channels[0];
  const connectionId = state.sockets[1].sent.find(message => message.type === "offer" && message.connectionId).connectionId;
  state.sockets[1].receive({ type: "candidate", connectionId, candidate: "candidate:test 1 udp 1 203.0.113.1 1000 typ host", mid: "0" });
  await flush();
  assert.deepEqual(state.peers[1].candidates, [], "control candidates wait for their own answer");
  state.sockets[1].receive({ type: "answer", sdp: "control-answer", connectionId });
  await flush();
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
  const offers = sockets.flatMap(socket => socket.sent).filter(message => message.type === "offer");
  assert.ok(offers.every(offer => offer.proxyId === "fake-proxy" && !offer.sdp.includes("sctp-init")));
  assert.equal(offers[0].connectionId, undefined);
  assert.ok(offers[1].connectionId);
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
  const oldId = sockets[1].sent.find(message => message.connectionId)?.connectionId;
  control.close();
  await refused;
  await flush();
  assert.deepEqual(calls, [["control ended", "Control data channel closed."]]);
  assert.equal(peers[0].closed, 0);
  assert.equal(peers.length, 3);
  assert.equal(media.readyState, "open");
  const replacement = peers[2].channels[0];
  sockets[2].receive({ type: "session", sessionId: "replacement-control-session" });
  sockets[2].receive({ type: "candidate", connectionId: oldId, candidate: "late", mid: "0" });
  await flush();
  assert.deepEqual(peers[2].candidates, []);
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
  let settled = false;
  const ready = proxy.connect();
  const refused = assert.rejects(ready, { name: "AbortError" }).then(() => { settled = true; });
  sockets[0].receive({ type: "session", sessionId: "session" });
  await flush();
  sockets[0].receive({ type: "answer", sdp: "media-answer", separateControl: 2 });
  await flush();
  peers[0].channels[0].open();
  await flush();
  assert.equal(settled, false);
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

test("lost signalling does not stop playback and control recovery gets a fresh signalling session", async t => {
  const { proxy, peers, sockets, media, control } = await connect(t);
  sockets[0].close();
  sockets[1].close();
  assert.equal(control.readyState, "open");
  assert.equal(media.readyState, "open");
  control.close();
  await flush();
  assert.equal(sockets.length, 3);
  sockets[2].receive({ type: "session", sessionId: "after-server-release" });
  await flush();
  assert.equal(sockets[2].sent.find(message => message.type === "offer").proxyId, "fake-proxy");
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

test("a subtitle push reaches the page with the cues it takes back and the detected language", async t => {
  const { proxy, media } = await connect(t);
  const events = [];
  proxy.onSubtitleCues = event => events.push(event);
  media.receive({ type: "subtitle-cues", fileIndex: 3, trackIndex: 0, cursor: 7, language: "",
    cues: [{ seq: 7, startSeconds: 1, endSeconds: 3, text: "One" }], withdrawn: [5],
    detectedLanguage: { code: "en", name: "English" } });
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].withdrawn, [5]);
  assert.deepEqual(events[0].detectedLanguage, { code: "en", name: "English" });
  assert.equal(events[0].cursor, 7);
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
