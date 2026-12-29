import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { stopNetReporter } from "../public/domain/net-report.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { describeFailure } from "../public/domain/viewer-failure.js";
import { lastProxyRefusal } from "../public/domain/proxy-refusal.js";
import { LOADING_EVENTS } from "../public/shared/events.js";
import { bodyFrame, eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

// The end of either association of a proxy connection during loading reaches its recovery, and a reported loss closes the
// whole connection (torrent-tv/meta#247, AC-16). Home Assistant, 2026-12-23: the control association of a connection died
// while a file opened; the opening's plan request was rejected as an ordinary failure and the page never reconnected.
// Parts (a) and (b) run the production `WebRtcProxy` over fake peers, channels and sockets, as
// test/webrtc-control-connection.test.js does. Part (c) wires that proxy's callbacks to the production page methods, cut out
// of loading.js as test/loading-transport-lost.test.js does, with the reconnect ladder and the source flow faked.
// No browser, network or torrent is involved: every peer, channel and socket is a fake.
const PROXY = proxySource("fake-proxy");
const flush = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// The fakes of one test: every peer, channel and socket the production proxies create. `world.connection` collects what the
// connection being built (and its later control rebuilds) creates, so a test can name a connection's peers.
function installFakes(t) {
  const world = { peers: [], sockets: [], lines: [], proxies: [], connection: null };
  for (const level of ["debug", "log", "info", "warn"]) {
    t.mock.method(console, level, (...values) => world.lines.push(values.join(" ")));
  }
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
    fail() { this.dispatchEvent(new Event("error")); }
    close() {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      this.dispatchEvent(new Event("close"));
    }
    receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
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
    connectionState = "new";
    iceConnectionState = "new";
    closed = 0;
    constructor() {
      super();
      world.peers.push(this);
      world.connection?.peers.push(this);
    }
    createDataChannel(label) { const channel = new Channel(label); this.channels.push(channel); return channel; }
    async createOffer() { return { type: "offer", sdp: "a=sctp-init:test\r\nother\r\n" }; }
    async setLocalDescription(description) { this.local = description; }
    async setRemoteDescription(description) { this.remote = description; }
    async addIceCandidate() {}
    async getStats() { return new Map(); }
    close() {
      if (this.closed) return;
      this.closed++;
      this.connectionState = "closed";
      for (const channel of this.channels) channel.close();
      this.dispatchEvent(new Event("connectionstatechange"));
    }
    become(state) { this.connectionState = state; this.dispatchEvent(new Event("connectionstatechange")); }
  }
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor() {
      super();
      world.sockets.push(this);
      world.connection?.sockets.push(this);
    }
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
  t.after(() => {
    for (const proxy of world.proxies) proxy.close();
    for (const [key, value] of Object.entries(previousGlobals)) globalThis[key] = value;
  });
  return world;
}

// One connection with a separate control association. `controlOpens: false` leaves its control channel to open;
// `mediaOpens: false` leaves the media channel to open, after the control channel did.
async function connect(world, { controlOpens = true, mediaOpens = true } = {}) {
  const connection = { peers: [], sockets: [] };
  world.connection = connection;
  const proxy = new WebRtcProxy("fake-proxy");
  world.proxies.push(proxy);
  const ready = proxy.connect();
  const { peers, sockets } = connection;
  sockets[0].receive({ type: "session", sessionId: "session" });
  await flush();
  sockets[0].receive({ type: "answer", sdp: "media-answer", separateControl: 2 });
  await flush();
  sockets[1].receive({ type: "session", sessionId: "control-session" });
  await flush();
  peers[0].become("connected");
  const media = peers[0].channels.find(channel => channel.label === "proxy");
  if (mediaOpens) media.open();
  const control = peers[1].channels[0];
  const connectionId = sockets[1].sent.find(message => message.type === "offer" && message.connectionId).connectionId;
  sockets[1].receive({ type: "answer", sdp: "control-answer", connectionId });
  await flush();
  if (controlOpens) {
    control.open();
    if (mediaOpens) await ready; else await flush();
  }
  return { proxy, ready, media, control, peers, sockets };
}

const CONTROL_ENDS = [
  ["an error event on the control channel", ({ control }) => control.fail(), "Control data channel failed."],
  ["a close of the control channel", ({ control }) => control.close(), "Control data channel closed."],
  ["the control peer failing", ({ peers }) => peers[1].become("failed"), "Control peer connection failed."]
];

// ---- Part (a): a control association that ends, the media association open. -----------------------------------------

// The page's plan request waits on the control channel, a film request on the media channel. `events` lists, in order, the
// callbacks of the connection and the rejections of the two requests.
async function openingScene(t, options) {
  const world = installFakes(t);
  const scene = await connect(world, options);
  const events = [];
  const ended = [];
  scene.proxy.onControlEnded = error => { events.push("control ended"); ended.push(error); };
  scene.proxy.onConnectionLost = () => events.push("lost");
  const plan = scene.proxy.fetch("/api/playback-plan", { method: "POST", body: "{}" });
  const planOutcome = plan.then(() => "answered", error => { events.push("plan rejected"); return error; });
  const stream = scene.proxy.fetch("/stream");
  const streamOutcome = stream.then(() => "answered", error => { events.push("stream rejected"); return error; });
  await flush();
  assert.equal(scene.control.lastRequest.data.path, "/api/playback-plan", "the plan request waits on the control channel");
  assert.equal(scene.media.lastRequest.data.path, "/stream", "the film request waits on the media channel");
  return { ...scene, world, events, ended, planOutcome, streamOutcome, lines: world.lines };
}

const linesOf = (scene, prefix) => scene.lines.filter(line => line.startsWith(prefix));

for (const [name, end, message] of CONTROL_ENDS) {
  test(`${name} reports the control end once, before the waiting plan request's rejection is handled`, async t => {
    const scene = await openingScene(t);
    end(scene);
    await scene.planOutcome;
    await flush();
    assert.deepEqual(scene.events, ["control ended", "plan rejected"]);
  });

  test(`${name} reports the error of the end`, async t => {
    const scene = await openingScene(t);
    end(scene);
    await scene.planOutcome;
    assert.equal(scene.ended.length, 1);
    assert.ok(scene.ended[0] instanceof Error);
    assert.equal(scene.ended[0].message, message);
  });

  test(`${name} rejects the waiting plan request with the code CONTROL_ENDED and the message of the end`, async t => {
    const scene = await openingScene(t);
    end(scene);
    const error = await scene.planOutcome;
    assert.equal(error.code, "CONTROL_ENDED");
    assert.equal(error.message, message);
  });

  test(`${name} reports no lost connection`, async t => {
    const scene = await openingScene(t);
    end(scene);
    await scene.planOutcome;
    await flush();
    assert.equal(scene.events.includes("lost"), false);
    assert.deepEqual(linesOf(scene, "[dc] connection lost"), []);
  });

  test(`${name} is logged as the end of the control association beside the open media association`, async t => {
    const scene = await openingScene(t);
    end(scene);
    await scene.planOutcome;
    assert.deepEqual(linesOf(scene, "[dc] control association ended"),
      [`[dc] control association ended: ${message}; rebuilding it beside the open media association`]);
  });

  test(`${name} is followed by a new control peer that answers a later control request`, async t => {
    const scene = await openingScene(t);
    end(scene);
    await scene.planOutcome;
    await flush();
    assert.equal(scene.peers.length, 3);
    const replacement = scene.peers[2].channels[0];
    replacement.open();
    await flush();
    assert.equal(replacement.requests.some(request => request.data.path === "/api/playback-plan"), false, "the plan request was sent again");
    const next = scene.proxy.fetch("/healthz");
    await flush();
    replacement.answer(replacement.lastRequest.id);
    assert.equal(await (await next).text(), "ok");
  });

  test(`${name} leaves the waiting film request pending on the media channel, which answers it`, async t => {
    const scene = await openingScene(t);
    end(scene);
    await scene.planOutcome;
    await flush();
    assert.equal(scene.events.includes("stream rejected"), false);
    assert.equal(scene.media.readyState, "open");
    assert.equal(scene.peers[0].closed, 0);
    scene.media.answer(scene.media.lastRequest.id);
    assert.equal(await scene.streamOutcome, "answered");
  });
}

test("each control association that ended after it opened is reported once", async t => {
  const scene = await openingScene(t);
  scene.control.close();
  await scene.planOutcome;
  await flush();
  scene.peers[2].channels[0].open();
  await flush();
  scene.peers[2].channels[0].close();
  await flush();
  assert.deepEqual(scene.events.filter(event => event !== "plan rejected"), ["control ended", "control ended"]);
});

test("a rebuilt control association that ends before it opened is not reported as an end", async t => {
  const scene = await openingScene(t);
  scene.control.close();
  await scene.planOutcome;
  await flush();
  scene.peers[2].channels[0].close();
  await flush();
  assert.deepEqual(scene.events.filter(event => event !== "plan rejected"), ["control ended"]);
});

test("a control end whose callback throws still rejects the waiting request and rebuilds the control association", async t => {
    const scene = await openingScene(t);
    scene.proxy.onControlEnded = () => { throw new Error("the page's handler failed"); };
    scene.control.close();
    const error = await scene.planOutcome;
    await flush();
    assert.equal(error.code, "CONTROL_ENDED");
    assert.equal(scene.peers.length, 3);
  });

test("a control end while the media association is not open is the loss of the connection, reported once before the rejection", async t => {
    const scene = await openingScene(t);
    scene.media.readyState = "closing";
    scene.control.close();
    await scene.planOutcome;
    await flush();
    assert.deepEqual(scene.events.filter(event => event !== "stream rejected"), ["lost", "plan rejected"]);
  });

test("a control end while the media association is not open rejects the waiting request as a lost transport", async t => {
  const scene = await openingScene(t);
  scene.media.readyState = "closing";
  scene.control.close();
  assert.equal((await scene.planOutcome).code, "TRANSPORT_LOST");
});

test("a control end while the media association is not open is logged as the loss with the end's message", async t => {
  const scene = await openingScene(t);
  scene.media.readyState = "closing";
  scene.control.close();
  await scene.planOutcome;
  assert.deepEqual(linesOf(scene, "[dc] connection lost"),
    ["[dc] connection lost: control association ended: Control data channel closed."]);
});

test("a control association that ends before the connection is established is the connect's own failure, reported nowhere else", async t => {
  const world = installFakes(t);
  const scene = await connect(world, { controlOpens: false });
  const events = [];
  scene.proxy.onControlEnded = () => events.push("control ended");
  scene.proxy.onConnectionLost = () => events.push("lost");
  const refused = assert.rejects(scene.ready, /Control data channel closed/);
  scene.peers[1].channels[0].close();
  await refused;
  assert.deepEqual(events, []);
});

test("a control association that opened and ended before the media association opened is the connect's own business, reported nowhere else",
  async t => {
    const world = installFakes(t);
    const scene = await connect(world, { mediaOpens: false });
    const events = [];
    scene.proxy.onControlEnded = () => events.push("control ended");
    scene.proxy.onConnectionLost = () => events.push("lost");
    const cancelled = assert.rejects(scene.ready, { name: "AbortError" });
    scene.peers[1].channels[0].close();
    await flush();
    scene.media.open();
    await flush();
    assert.deepEqual(events, []);
    assert.deepEqual(world.lines.filter(line => line.startsWith("[dc] control association ended") || line.startsWith("[dc] connection lost")), []);
    scene.proxy.close();
    await cancelled;
  });

test("closing a connected proxy deliberately calls neither callback and writes no loss line", async t => {
  const scene = await openingScene(t);
  scene.proxy.close();
  await flush();
  assert.deepEqual(scene.events.filter(event => event === "control ended" || event === "lost"), []);
  assert.deepEqual(linesOf(scene, "[dc] connection lost"), []);
  assert.deepEqual(linesOf(scene, "[dc] control association ended"), []);
});

// ---- Part (b): the media association ends after a control end; a reported loss closes the whole connection. ---------------

// The connection of part (a) after its control end: the control association rebuilt beside the open media association.
async function afterControlEnd(t) {
  const scene = await openingScene(t);
  scene.control.close();
  await scene.planOutcome;
  await flush();
  scene.events.length = 0;
  assert.equal(scene.peers.length, 3, "the rebuilt control peer");
  return scene;
}

// `whenChannelStaysOpen` marks the tests that already pass when the media channel itself closes: the channel is then closed,
// whichever way the connection is torn down.
const MEDIA_ENDS = [
  ["a close of the media channel", ({ media }) => media.close(), "media channel closed", {}],
  ["the media peer failing while its channel reads open", ({ peers }) => peers[0].become("failed"), "media peer failed", {}]
];

for (const [name, end, reason, whenChannelStaysOpen] of MEDIA_ENDS) {
  test(`${name} after a control end reports the loss once, before the film request's rejection is handled`, async t => {
    const scene = await afterControlEnd(t);
    end(scene);
    await scene.streamOutcome;
    await flush();
    assert.deepEqual(scene.events, ["lost", "stream rejected"]);
  });

  test(`${name} after a control end rejects the waiting film request as a lost transport`, async t => {
    const scene = await afterControlEnd(t);
    end(scene);
    assert.equal((await scene.streamOutcome).code, "TRANSPORT_LOST");
  });

  test(`${name} after a control end is logged as the end of the media association`, async t => {
    const scene = await afterControlEnd(t);
    end(scene);
    await scene.streamOutcome;
    assert.deepEqual(linesOf(scene, "[dc] connection lost"), [`[dc] connection lost: ${reason}`]);
  });

  test(`${name} after a control end closes every channel and peer before the loss is reported`, async t => {
    const scene = await afterControlEnd(t);
    let seen = null;
    scene.proxy.onConnectionLost = () => {
      seen = { isOpen: scene.proxy.isOpen, peersClosed: scene.peers.map(peer => peer.closed > 0) };
    };
    end(scene);
    await scene.streamOutcome;
    assert.deepEqual(seen, { isOpen: false, peersClosed: [true, true, true] });
  });

  test(`${name} after a control end leaves the proxy closed`, whenChannelStaysOpen, async t => {
    const scene = await afterControlEnd(t);
    end(scene);
    await scene.streamOutcome;
    assert.equal(scene.proxy.isOpen, false);
  });

  test(`${name} after a control end closes the media, control and rebuilt control peers`, async t => {
    const scene = await afterControlEnd(t);
    end(scene);
    await scene.streamOutcome;
    await flush();
    assert.deepEqual(scene.peers.map(peer => peer.closed > 0), [true, true, true]);
  });

  test(`${name} after a control end makes a later request reject with "Data channel is not open."`, whenChannelStaysOpen,
    async t => {
      const scene = await afterControlEnd(t);
      end(scene);
      await scene.streamOutcome;
      await assert.rejects(scene.proxy.fetch("/api/sources"), { name: "Error", message: "Data channel is not open." });
    });

  test(`${name} after a control end makes a ping reject with "Data channel is not open."`, whenChannelStaysOpen, async t => {
    const scene = await afterControlEnd(t);
    end(scene);
    await scene.streamOutcome;
    await assert.rejects(scene.proxy.ping(), { name: "Error", message: "Data channel is not open." });
  });
}

test("stopped media delivery is logged as the end of the media association, with the verdict's reason", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const world = installFakes(t);
  const scene = await connect(world);
  scene.proxy.onConnectionLost = () => {};
  scene.media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 1 }));
  now = 500;
  t.mock.timers.tick(500);
  scene.media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 2 }));
  const refused = assert.rejects(scene.proxy.fetch("/stream"), { code: "TRANSPORT_LOST" });
  refused.catch(() => {}); // a failed assertion below must not leave this rejection unhandled
  for (let step = 0; step < 130; step++) {
    now += 500;
    t.mock.timers.tick(500);
    await flush();
  }
  assert.equal(world.lines.filter(line => line.startsWith("[dc] connection lost: media delivery lost: ")).length, 1,
    world.lines.join("\n"));
  await refused;
});

test("a reported loss stops the delivery check the connection armed", async t => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const armed = t.mock.method(globalThis, "setTimeout");
  const cleared = t.mock.method(globalThis, "clearTimeout");
  const world = installFakes(t);
  const scene = await connect(world);
  scene.proxy.onConnectionLost = () => {};
  scene.media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 1 }));
  now = 500;
  t.mock.timers.tick(500);
  scene.media.receive(eventFrom(PROXY, "link.probe", { sentAt: Date.now(), seq: 2 }));
  const refused = assert.rejects(scene.proxy.fetch("/stream"), { code: "TRANSPORT_LOST" });
  await flush();
  assert.ok(armed.mock.callCount() > 0, "the delivery check was armed");
  const handles = armed.mock.calls.map(call => call.result);
  scene.media.close();
  await refused;
  const clearedHandles = cleared.mock.calls.map(call => call.arguments[0]);
  assert.deepEqual(handles.filter(handle => !clearedHandles.includes(handle)), [], "a timer of the lost connection is still armed");
});

test("a control end whose callback throws logs the failure of the callback", async t => {
  const scene = await openingScene(t);
  scene.proxy.onControlEnded = () => { throw new Error("the page's handler failed"); };
  scene.control.close();
  await scene.planOutcome;
  await flush();
  assert.equal(linesOf(scene, "[webrtc-proxy] onControlEnded handler failed:").length, 1);
});

// ---- Part (c): the page. ---------------------------------------------------------------------------------------------
// The production methods run without a browser, transport or player, cut out of the page whole; the boundaries (the
// reconnect ladder, the source flow, the session, the connections' peers) are fakes.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

// A method of the page, or a class field that holds an arrow function; null when the page has neither.
function textOf(name) {
  const method = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  if (method) return source.slice(method.index, source.indexOf("\n  }\n", method.index) + 4);
  const field = new RegExp(`^  ${name} = (async )?(\\([^)]*\\)|\\w+) =>`, "m").exec(source);
  if (!field) return null;
  const firstLineEnd = source.indexOf("\n", field.index);
  if (source[firstLineEnd - 1] === ";") return source.slice(field.index, firstLineEnd + 1);
  return source.slice(field.index, source.indexOf("\n  };\n", field.index) + 6);
}

class HTMLVideoElement { constructor(currentTime) { this.paused = true; this.error = null; this.currentTime = currentTime; } }

const CONNECTION_LOST = /connectionLost: "([^"]+)"/.exec(source)?.[1];
const RECONNECT_MAX_CYCLES = Number(/^const RECONNECT_MAX_CYCLES = (\d+);/m.exec(source)?.[1]);
assert.ok(CONNECTION_LOST && Number.isInteger(RECONNECT_MAX_CYCLES), "the page's connection-lost text and cycle limit");

// Cut out of the page, whole. `#onControlEnded` is the page's handler for the connection's `onControlEnded`.
const ROOTS = ["#onTransportLost", "#runPlaybackTask", "#beginPlaybackAttempt", "#failWith", "#failPlayback", "#onRetryPlayback",
  "#onProcessPlayback", "#onProcessMagnet", "#isAbortError"];
const hasControlEnded = textOf("#onControlEnded") !== null;
if (hasControlEnded) ROOTS.push("#onControlEnded");
const WIRING = `proxy.onConnectionLost = () => this.#onTransportLost(proxy);
      ${hasControlEnded ? "proxy.onControlEnded = () => this.#onControlEnded(proxy);" : ""}`;
const HARNESS = `
    #playbackEpoch = 0;
    #cancelRequested = false;
    #playbackTasks = new PlaybackTasks();
    #isProcessing = false;
    #proxy = null;
    #transport = { isHttp: false };
    #rotation = null;
    #stableTimer = null;
    #resumeState = null;
    #reconnectCycles = 0;
    #sourceFlowCycles = 0;
    #sourceFlow = null;
    #sourceFlowRunning = false;
    #session = env.session;
    #activeFileIndex = env.activeFileIndex;
    #openingFileIndex = null;
    #videoElement = env.video;
    #seekPosition = new SeekPosition();
    #browserBufferLimitSeconds = null;
    #anotherProxyMayServe = true;
    #hasPlayedOnce = false;
    #qualityPreparation = null;
    #audioPreparation = null;
    #refusedProxiesForThisOpen = new Set();
    #waitingModel = { reset() {} };
    #hlsPlayer = { clear() {} };
    #subtitlePlayback = { clear() {} };
    #logEvt(line) { env.logged.push(line); }
    #abandonTransportAcquisition() { env.abandoned += 1; }
    #connectEarly() { env.connectedEarly += 1; }
    // The reconnect ladder is a fake edge: it records its call and runs the attempt the scene gives it. Its allowance is the
    // page's own: each call counts one cycle in \`#reconnectCycles\` and past \`RECONNECT_MAX_CYCLES\` the connection-lost screen
    // comes up (the first lines of the page's \`#autoReconnect\`).
    async #autoReconnect(resume) {
      env.reconnects.push(resume);
      this.#reconnectCycles += 1;
      if (this.#reconnectCycles > RECONNECT_MAX_CYCLES) { this.#dispatchConnectionLost(); return; }
      await env.attempt?.(this);
    }
    #resumePlayback() {}
    // The source flows the page starts for a torrent file and for a magnet link: each holds \`#isProcessing\` and refuses to
    // start while another flow holds it, as the page's do. Their body is the scene's.
    async #processPlayback(payload) { await this.#sourceBody("torrent file", [payload]); }
    async #processMagnetPlayback(magnetUri, currentTime = null, fileIndex = null, startedAt = null) {
      await this.#sourceBody("magnet", [magnetUri, currentTime, fileIndex, startedAt]);
    }
    async #sourceBody(kind, args) {
      if (this.#isProcessing) throw new Error("already processing");
      this.#isProcessing = true;
      env.sourceStarts.push({ kind, args });
      try { await env.sourceBody(this); } finally { this.#isProcessing = false; }
    }
    // The page's way of wiring a connection it adopts (\`proxy.onConnectionLost\` and \`proxy.onControlEnded\`).
    wire(proxy) {
      ${WIRING}
    }
    adopt(proxy) { this.#proxy = proxy; this.wire(proxy); }
    // A file being opened as the page opens one: a playback task that holds \`#isProcessing\` and waits for the proxy's answer.
    openFile(fileIndex, startSeconds, request) {
      return this.#runPlaybackTask(async () => {
        this.#isProcessing = true;
        try {
          this.#openingFileIndex = fileIndex;
          this.#seekPosition.reset(startSeconds);
          await request();
        } finally { this.#isProcessing = false; }
      });
    }
    // A source flow with no file chosen, started by the page's own handlers of the two events that start one.
    startPlayback(payload) { this.#onProcessPlayback(new CustomEvent("process-playback", { detail: payload })); }
    startMagnet(detail) { this.#onProcessMagnet(new CustomEvent("process-magnet", { detail })); }
    retry() { this.#onRetryPlayback(); }
    isAbort(error) { return this.#isAbortError(error); }
    get cancelRequested() { return this.#cancelRequested; }
    lose(proxy) { this.#onTransportLost(proxy); }`;

const declared = new Set([...HARNESS.matchAll(/^\s*(?:async\s+)?(#\w+)\s*(?:=|;|\()/gm)].map(match => match[1]));
// The page's own helpers that the cut-out methods call are cut out too; a name the page does not define as a method is
// declared as an empty field.
const cut = new Map();
const pending = [...ROOTS];
const fields = new Set();
while (pending.length) {
  const name = pending.pop();
  if (cut.has(name) || (declared.has(name) && !ROOTS.includes(name))) continue;
  const text = textOf(name);
  assert.ok(text, name);
  cut.set(name, text);
  for (const [, reference] of text.matchAll(/this\.(#\w+)/g)) {
    if (cut.has(reference) || declared.has(reference)) continue;
    if (textOf(reference)) pending.push(reference); else fields.add(reference);
  }
}
const CLASS = `return class {${HARNESS}
    ${[...fields].filter(name => !declared.has(name)).map(name => `${name};`).join("\n    ")}
    ${[...cut.values()].join("\n")}
  }`;
const create = new Function("env", "PlaybackTasks", "SeekPosition", "HTMLVideoElement", "describeFailure", "lastProxyRefusal",
  "LOADING_EVENTS", "Loading", "RECONNECT_MAX_CYCLES", "document", "CustomEvent", "waitTrace", CLASS);

const FILES = { files: [{ index: 1, isVideo: true }, { index: 2, isVideo: true }, { index: 3, isVideo: true }] };
// A magnet source whose file list has not arrived: a source is open, no file is chosen.
const NO_FILE_YET = { files: [] };
const MAGNET = { magnetUri: "magnet:?xt=urn:btih:0123456789abcdef", currentTime: 12, fileIndex: 4, startedAt: 1000 };
const MAGNET_ARGUMENTS = [MAGNET.magnetUri, MAGNET.currentTime, MAGNET.fileIndex, MAGNET.startedAt];

// The page over fakes. `current` is the session's source; `activeFileIndex` the file playing (-1 with none) and
// `videoSeconds` the element's position.
async function page(t, { activeFileIndex = -1, videoSeconds = 0, current = FILES } = {}) {
  const world = installFakes(t);
  t.mock.method(console, "error", () => {});
  const env = {
    logged: [], reconnects: [], events: [], abandoned: 0, connectedEarly: 0, runs: [], sourceStarts: [], busy: 0, parked: null,
    attempt: null, sourceBody: null, activeFileIndex, video: new HTMLVideoElement(videoSeconds),
    session: { current, abortPendingRequests() { env.parked?.reject(new DOMException("The wait was cancelled.", "AbortError")); } }
  };
  const Component = create(env, PlaybackTasks, SeekPosition, HTMLVideoElement, describeFailure, lastProxyRefusal, LOADING_EVENTS,
    { MESSAGES: new Proxy({}, { get: (_, key) => String(key) }) },
    RECONNECT_MAX_CYCLES, { dispatchEvent(event) { env.events.push(event); } },
    class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    { current: null, event() {}, finish() {}, actual: { input() {}, finishInput() {}, finish() {}, source() {}, manualRetry() {} } });
  const component = new Component();
  const failures = () => env.events.filter(event => event.type === LOADING_EVENTS.PLAYBACK_FAILED);
  // The source flow's body: it connects, adopts the connection and either waits for a control request or parks in its wait
  // between file list requests. `busy` counts the runs that are still connecting.
  const useSourceFlow = ({ parked }) => {
    env.sourceBody = async self => {
      env.busy += 1;
      let waiting;
      try {
        const connection = await connect(world);
        self.adopt(connection.proxy);
        env.runs.push(connection);
        waiting = parked
          ? new Promise((resolve, reject) => { env.parked = { resolve, reject }; })
          : connection.proxy.fetch("/api/sources", { method: "POST", body: "{}" });
        await flush();
      } finally { env.busy -= 1; }
      await waiting;
    };
  };
  // Everything the page does in answer to what the test just did has been done: the replaced task ended, the next one started
  // and the source flow it runs is connected and waiting. Whatever the page does here is promise work and the fake
  // connection's own steps; nothing waits for a clock.
  const settled = async () => {
    await flush();
    while (env.busy > 0) await flush();
  };
  return { world, env, component, failures, useSourceFlow, settled, connect: () => connect(world) };
}

// File 3 is being opened from 754 s, awaiting its plan request on the control channel.
async function openingOfFile3(t) {
  const scene = await page(t);
  const connection = await scene.connect();
  scene.component.adopt(connection.proxy);
  const opening = scene.component.openFile(3, 754, () => connection.proxy.fetch("/api/playback-plan", { method: "POST", body: "{}" }));
  await flush();
  assert.equal(connection.control.lastRequest.data.path, "/api/playback-plan", "the opening waits for its plan request");
  return { ...scene, connection, opening };
}

test("the page hands a connection's loss to its transport-loss handler", () => {
  assert.match(source, /proxy\.onConnectionLost = \(\) => this\.#onTransportLost\(proxy\);/);
});

test("the page hands a connection's control end to its control-end handler", () => {
  assert.match(source, /proxy\.onControlEnded = \(\) => this\.#onControlEnded\(proxy\);/);
});

test("the control end of a connection the page no longer uses starts no reconnect and leaves the opening going on", async t => {
  const scene = await openingOfFile3(t);
  let ended = false;
  void scene.opening.then(() => { ended = true; });
  const earlier = await scene.connect();
  scene.component.wire(earlier.proxy);
  earlier.control.fail();
  await flush();
  assert.deepEqual(scene.env.reconnects, []);
  assert.equal(ended, false, "the opening went on");
  assert.deepEqual(scene.env.logged.filter(line => line.startsWith("control association ended")), []);
});

// c.2: no loading flow, the media association carries on.
const NO_LOADING_FLOW = [
  ["a file playing at 321.5 s", { activeFileIndex: 2, videoSeconds: 321.5 }],
  ["the file choice", { activeFileIndex: -1 }]
];

for (const [name, options] of NO_LOADING_FLOW) {
  test(`a control error while ${name} neither reconnects nor closes the connection nor fails playback`, async t => {
    const scene = await page(t, options);
    const connection = await scene.connect();
    scene.component.adopt(connection.proxy);
    connection.control.fail();
    await flush();
    assert.deepEqual(scene.env.reconnects, []);
    assert.deepEqual(scene.failures(), []);
    assert.equal(connection.peers[0].closed, 0, "the media peer was closed");
    assert.equal(connection.media.readyState, "open");
    assert.equal(scene.env.abandoned + scene.env.connectedEarly, 0, "the page treated it as a lost transport");
  });

  test(`a control error while ${name} is logged as a control end that playback survives`, async t => {
    const scene = await page(t, options);
    const connection = await scene.connect();
    scene.component.adopt(connection.proxy);
    connection.control.fail();
    await flush();
    assert.ok(scene.env.logged.includes("control association ended; playback goes on over the media association"),
      scene.env.logged.join(" | ") || "nothing was logged");
  });
}

// c.3: a source flow with no file chosen, whichever way it waits and whichever association ends.
const SOURCE_FLOW_LOSSES = [
  ["a control error while the source flow awaits a control request", ({ control }) => control.fail(), { parked: false },
    {}],
  ["a control error while the source flow is parked in its wait between file list requests", ({ control }) => control.fail(),
    { parked: true }, {}],
  ["a close of the media channel while the source flow is parked in its wait between file list requests",
    ({ media }) => media.close(), { parked: true }, {}]
];

for (const [name, end, flow, failureMarks] of SOURCE_FLOW_LOSSES) {
  const sourceFlowScene = async t => {
    const scene = await page(t, { current: NO_FILE_YET });
    scene.useSourceFlow(flow);
    scene.component.startMagnet(MAGNET);
    await scene.settled();
    assert.equal(scene.env.runs.length, 1, "the source flow is waiting");
    return scene;
  };

  test(`${name} runs the source flow again, once`, async t => {
    const scene = await sourceFlowScene(t);
    end(scene.env.runs[0]);
    await scene.settled();
    await flush();
    assert.equal(scene.env.runs.length, 2);
    assert.deepEqual(scene.env.reconnects, []);
  });

  test(`${name} closes the old connection's peers`, async t => {
    const scene = await sourceFlowScene(t);
    const [old] = scene.env.runs;
    end(old);
    await scene.settled();
    assert.deepEqual(old.peers.map(peer => peer.closed > 0), old.peers.map(() => true));
  });

  test(`${name} is logged as a loss before a file was chosen`, async t => {
    const scene = await sourceFlowScene(t);
    end(scene.env.runs[0]);
    await scene.settled();
    assert.ok(scene.env.logged.includes("transport lost before a file was chosen — reading the torrent again (cycle 1)"),
      scene.env.logged.join(" | ") || "nothing was logged");
  });

  test(`${name} dispatches no playback failure`, failureMarks, async t => {
    const scene = await sourceFlowScene(t);
    end(scene.env.runs[0]);
    await scene.settled();
    await flush();
    assert.deepEqual(scene.failures(), []);
  });
}

test("a loss of a magnet link's source flow reads that magnet link again with the arguments it started with", async t => {
  const scene = await page(t, { current: NO_FILE_YET });
  scene.useSourceFlow({ parked: false });
  scene.component.startMagnet(MAGNET);
  await scene.settled();
  scene.env.runs[0].control.fail();
  await scene.settled();
  assert.deepEqual(scene.env.sourceStarts, [{ kind: "magnet", args: MAGNET_ARGUMENTS }, { kind: "magnet", args: MAGNET_ARGUMENTS }]);
});

test("a loss of a torrent file's source flow reads that torrent file again with the payload it started with", async t => {
  const scene = await page(t, { current: NO_FILE_YET });
  scene.useSourceFlow({ parked: false });
  const payload = { file: "film.torrent", torrentBytes: new Uint8Array([1, 2, 3]), meta: { name: "film" } };
  scene.component.startPlayback(payload);
  await scene.settled();
  scene.env.runs[0].control.fail();
  await scene.settled();
  assert.deepEqual(scene.env.sourceStarts.map(start => start.kind), ["torrent file", "torrent file"]);
  assert.equal(scene.env.sourceStarts[1].args[0], payload);
});

test("a loss after a second magnet link replaced the first reads the second one again", async t => {
  const scene = await page(t, { current: NO_FILE_YET });
  scene.useSourceFlow({ parked: true });
  const second = { ...MAGNET, magnetUri: "magnet:?xt=urn:btih:fedcba9876543210" };
  scene.component.startMagnet(MAGNET);
  await scene.settled();
  scene.component.startMagnet(second);
  await scene.settled();
  scene.env.runs[1].control.fail();
  await scene.settled();
  assert.deepEqual(scene.env.sourceStarts.map(start => start.args[0]), [MAGNET.magnetUri, second.magnetUri, second.magnetUri]);
});

test("a loss after a second torrent file replaced the first reads the second one again", async t => {
  const scene = await page(t, { current: NO_FILE_YET });
  scene.useSourceFlow({ parked: true });
  const first = { file: "first.torrent", torrentBytes: new Uint8Array([1]), meta: {} };
  const second = { file: "second.torrent", torrentBytes: new Uint8Array([2]), meta: {} };
  scene.component.startPlayback(first);
  await scene.settled();
  scene.component.startPlayback(second);
  await scene.settled();
  scene.env.runs[1].control.fail();
  await scene.settled();
  assert.deepEqual(scene.env.sourceStarts.map(start => start.args[0]), [first, second, second]);
});

// c.4: past the cycle limit the connection-lost screen comes up, and Retry reads the torrent again.
// The source flow loses its connection `RECONNECT_MAX_CYCLES` times, each time reading the torrent again, and once more.
async function exhaustedSourceFlow(t) {
  const scene = await page(t, { current: NO_FILE_YET });
  scene.useSourceFlow({ parked: false });
  scene.component.startMagnet(MAGNET);
  await scene.settled();
  for (let cycle = 1; cycle <= RECONNECT_MAX_CYCLES; cycle++) {
    scene.env.runs.at(-1).control.fail();
    await scene.settled();
    assert.equal(scene.env.runs.length, cycle + 1, `the source flow read the torrent again at cycle ${cycle}`);
  }
  scene.env.runs.at(-1).control.fail();
  await scene.settled();
  await flush();
  return scene;
}

test("a loss of the source flow past the cycle limit runs the source flow no more", async t => {
  const scene = await exhaustedSourceFlow(t);
  assert.equal(scene.env.runs.length, RECONNECT_MAX_CYCLES + 1);
  assert.deepEqual(scene.env.reconnects, []);
});

test("Retry after the cycle limit runs the source flow again, once", async t => {
  const scene = await exhaustedSourceFlow(t);
  scene.component.retry();
  await scene.settled();
  await flush();
  assert.equal(scene.env.runs.length, RECONNECT_MAX_CYCLES + 2);
  assert.deepEqual(scene.env.sourceStarts.at(-1), { kind: "magnet", args: MAGNET_ARGUMENTS });
});

// The loss of one source-flow connection, and the flow's reading of the torrent again over the next one.
async function loseSourceFlowOnce(scene) {
  scene.env.runs.at(-1).control.fail();
  await scene.settled();
  await flush();
}

test("a playback loss after a source flow restarted the limit's times and then ended without error still runs the reconnect ladder",
  async t => {
    const scene = await page(t, { activeFileIndex: 2, videoSeconds: 321.5, current: NO_FILE_YET });
    scene.useSourceFlow({ parked: true });
    scene.component.startMagnet(MAGNET);
    await scene.settled();
    for (let cycle = 1; cycle <= RECONNECT_MAX_CYCLES; cycle++) await loseSourceFlowOnce(scene);
    scene.env.parked.resolve();
    await scene.settled();
    await flush();
    scene.env.runs.at(-1).media.close();
    await scene.settled();
    await flush();
    assert.equal(scene.env.reconnects.length, 1, "the ladder was not run");
    assert.deepEqual(scene.failures(), [], "the connection-lost screen came up");
  });

test("a new source started by the viewer after a flow that used its restarts gets the limit's restarts again",
  async t => {
    const scene = await page(t, { current: NO_FILE_YET });
    scene.useSourceFlow({ parked: true });
    scene.component.startMagnet(MAGNET);
    await scene.settled();
    for (let cycle = 1; cycle <= RECONNECT_MAX_CYCLES; cycle++) await loseSourceFlowOnce(scene);
    const second = { ...MAGNET, magnetUri: "magnet:?xt=urn:btih:fedcba9876543210" };
    scene.component.startMagnet(second);
    await scene.settled();
    for (let cycle = 1; cycle <= RECONNECT_MAX_CYCLES; cycle++) await loseSourceFlowOnce(scene);
    assert.deepEqual(scene.failures(), [], "the connection-lost screen came up");
    assert.equal(scene.env.runs.length, 2 * RECONNECT_MAX_CYCLES + 2);
  });

test("a torrent file started by the viewer after a flow that used its restarts gets the limit's restarts again",
  async t => {
    const scene = await page(t, { current: NO_FILE_YET });
    scene.useSourceFlow({ parked: true });
    scene.component.startPlayback({ file: "first.torrent", torrentBytes: new Uint8Array([1]), meta: {} });
    await scene.settled();
    for (let cycle = 1; cycle <= RECONNECT_MAX_CYCLES; cycle++) await loseSourceFlowOnce(scene);
    scene.component.startPlayback({ file: "second.torrent", torrentBytes: new Uint8Array([2]), meta: {} });
    await scene.settled();
    for (let cycle = 1; cycle <= RECONNECT_MAX_CYCLES; cycle++) await loseSourceFlowOnce(scene);
    assert.deepEqual(scene.failures(), [], "the connection-lost screen came up");
    assert.equal(scene.env.runs.length, 2 * RECONNECT_MAX_CYCLES + 2);
  });

// c.5: a playback reconnect in progress is not a loading flow of its own: the end of its new connection's control
// association fails that attempt and starts nothing.
async function playbackReconnect(t) {
  const scene = await page(t, { activeFileIndex: 2, videoSeconds: 321.5 });
  // The source flow that opened this film has ended; the page keeps it for Retry.
  scene.env.sourceBody = async () => {};
  scene.component.startMagnet(MAGNET);
  await scene.settled();
  assert.equal(scene.env.sourceStarts.length, 1);
  const attempt = { connection: null, error: null };
  const waiting = deferred();
  scene.env.attempt = async self => {
    attempt.connection = await scene.connect();
    self.adopt(attempt.connection.proxy);
    const request = attempt.connection.proxy.fetch("/api/playback-plan", { method: "POST", body: "{}" });
    await flush();
    waiting.resolve();
    try { await request; } catch (error) { attempt.error = error; }
  };
  const lost = await scene.connect();
  scene.component.adopt(lost.proxy);
  lost.media.close();
  await waiting.promise;
  assert.equal(scene.env.reconnects.length, 1, "the playback reconnect started");
  return { ...scene, attempt };
}

test("a control error on the connection of a playback reconnect starts no second reconnect and no source flow", async t => {
  const scene = await playbackReconnect(t);
  scene.attempt.connection.control.fail();
  await flush();
  assert.equal(scene.env.reconnects.length, 1);
  assert.equal(scene.env.sourceStarts.length, 1, "a source flow started");
});

test("a loss of the connection of a playback reconnect starts no second reconnect and no source flow", async t => {
  const scene = await playbackReconnect(t);
  scene.attempt.connection.media.close();
  await flush();
  assert.equal(scene.env.reconnects.length, 1);
  assert.equal(scene.env.sourceStarts.length, 1, "a source flow started");
});

test("a control error on the connection of a playback reconnect rejects the attempt's request with CONTROL_ENDED", async t => {
  const scene = await playbackReconnect(t);
  scene.attempt.connection.control.fail();
  await flush();
  assert.equal(scene.attempt.error?.code, "CONTROL_ENDED");
});

test("a control error on the connection of a playback reconnect fails the attempt and does not abandon it", async t => {
  const scene = await playbackReconnect(t);
  scene.attempt.connection.control.fail();
  await flush();
  assert.ok(scene.attempt.error, "the attempt's request did not settle");
  assert.equal(scene.component.isAbort(scene.attempt.error) || scene.component.cancelRequested, false);
});

test("a control error while the source flow awaits a control request is logged as a control end during loading", async t => {
  const scene = await page(t, { current: NO_FILE_YET });
  scene.useSourceFlow({ parked: false });
  scene.component.startMagnet(MAGNET);
  await scene.settled();
  scene.env.runs[0].control.fail();
  await scene.settled();
  assert.ok(scene.env.logged.includes("control association ended during loading"), scene.env.logged.join(" | "));
});

// ---- Part (d): the whole page, where a loss reaches the reconnects and the film goes on. --------------------------------
// `ViewingPage` runs the production page and everything below it over fakes of the browser and of the proxy.

/** A whole page whose reporter ends with its test: the interval is the module's, and the next test has another clock. */
async function wholePage(t, proxy) {
  const viewer = await ViewingPage.load(t, proxy);
  t.after(stopNetReporter);
  return viewer;
}
const failuresOf = (viewer) => viewer.shown.filter(({ kind }) => kind === "failure" || kind === "error screen");
const plays = (viewer) => viewer.state === "ADVANCING" && viewer.video.readyState >= 2;
const SOURCE = /^POST \/api\/sources$/;

const PAGE_ENDS = [
  ["an error event on the control channel", ({ network }) => { network.open("control").at(-1).dispatchEvent(new Event("error")); }, true],
  ["a close of the control channel", ({ network }) => { network.loseControl(); }, true],
  ["the control peer failing", ({ network }) => {
    const control = network.open("control").at(-1);
    const peer = network.peers.find(({ channels }) => channels.includes(control));
    peer.connectionState = "failed";
    peer.dispatchEvent(new Event("connectionstatechange"));
  }, true],
  ["a close of the media channel", ({ network }) => { network.open("media").at(-1).close(); }, false]
];

for (const [name, end, isControlEnd] of PAGE_ENDS) {
  test(`${name} while file 3 opens from 754 s runs one reconnect, which opens that file from there without a failure`, async t => {
    const proxy = new ProxyProcess();
    proxy.hold(/^POST \/api\/playback-plan$/);
    const viewer = await wholePage(t, proxy);
    await viewer.open({ fileIndex: 3, currentTime: 754 });
    await viewer.until(() => proxy.held.length === 1, "the opening waits for its plan");
    const next = new ProxyProcess();
    viewer.network.process = next;
    end(viewer);
    await viewer.until(() => plays(viewer), "the film plays");
    assert.equal(viewer.linesOf(/reconnect attempt/).length, 1);
    assert.equal(viewer.linesOf(/transport lost during loading — reconnecting \(file 3, from \d+s\)/).length, 1);
    assert.equal(viewer.linesOf(/control association ended during loading/).length, isControlEnd ? 1 : 0);
    assert.deepEqual(next.sessionStarts.map(({ body }) => JSON.parse(body).fileIndex), [3]);
    assert.equal(next.segments[0], Math.floor(754 / 4));
    assert.deepEqual(failuresOf(viewer), []);
  });
}

/** The source flow waits for the proxy to take the source; each process after the first is one the page has reached again. */
async function readingTheTorrent(t) {
  const proxy = new ProxyProcess();
  proxy.hold(SOURCE);
  const viewer = await wholePage(t, proxy);
  await viewer.open({ fileIndex: 3, currentTime: 754 });
  await viewer.until(() => proxy.held.length === 1, "the source flow waits for the proxy");
  return viewer;
}
/** The media channel closes and the source flow reads the torrent again over a new connection, where it waits as before. */
async function loseReading(viewer) {
  const next = new ProxyProcess();
  next.hold(SOURCE);
  viewer.network.process = next;
  viewer.network.open("media").at(-1).close();
  await viewer.pass(1_000);
  return next;
}

test("a close of the media channel while the source flow awaits a control request reads the torrent again over a new connection", async t => {
  const viewer = await readingTheTorrent(t);
  const [...old] = viewer.network.peers;
  const next = await loseReading(viewer);
  assert.equal(next.asked(SOURCE).length, 1);
  assert.deepEqual(old.map(({ closed }) => closed), old.map(() => 1), "the old connection's peers are closed");
  assert.equal(viewer.linesOf(/transport lost before a file was chosen — reading the torrent again \(cycle 1\)/).length, 1);
  assert.deepEqual(viewer.linesOf(/reconnect attempt/), []);
  assert.deepEqual(failuresOf(viewer), []);
  next.release();
  await viewer.until(() => plays(viewer), "the film plays");
  assert.equal(JSON.parse(next.sessionStarts[0].body).fileIndex, 3);
});

test("losses of the source flow past the cycle limit bring up one connection-lost screen, and Retry gives the allowance again", async t => {
  const viewer = await readingTheTorrent(t);
  for (let cycle = 1; cycle <= RECONNECT_MAX_CYCLES; cycle++) {
    assert.equal((await loseReading(viewer)).asked(SOURCE).length, 1, `the torrent is read again at cycle ${cycle}`);
  }
  assert.deepEqual(failuresOf(viewer), []);
  const unreached = await loseReading(viewer);
  assert.deepEqual(viewer.shown.filter(({ kind }) => kind === "failure"), [{ kind: "failure", description: CONNECTION_LOST, canRetry: true }]);
  assert.deepEqual(unreached.asked(SOURCE), [], "the torrent is read no more");
  assert.equal(viewer.isRetryOffered, true);
  await viewer.retry();
  await viewer.pass(1_000);
  assert.equal(unreached.asked(SOURCE).length, 1, "Retry reads the torrent again");
  assert.equal((await loseReading(viewer)).asked(SOURCE).length, 1, "and so does a loss after it");
  assert.equal(viewer.shown.filter(({ kind }) => kind === "failure").length, 1, "a second connection-lost screen came up");
});

test("Retry after the reconnects used their allowance resumes the film, reads no torrent, and gives them the allowance again", async t => {
  const viewer = await wholePage(t, new ProxyProcess());
  await viewer.play({ fileIndex: 2, currentTime: 321.5 });
  const reached = () => {
    const process = new ProxyProcess();
    process.sessions.add(process.sessionId);
    return process;
  };
  for (let cycle = 1; cycle <= RECONNECT_MAX_CYCLES; cycle++) {
    await viewer.lose(reached());
    await viewer.until(() => viewer.linesOf(/seamless resume/).length === cycle, `cycle ${cycle} resumes`);
  }
  const next = reached();
  await viewer.lose(next);
  await viewer.until(() => viewer.isRetryOffered, "the reconnects give up");
  assert.equal(viewer.errors.at(-1), CONNECTION_LOST);
  await viewer.retry();
  await viewer.until(() => plays(viewer), "the film plays after Retry");
  assert.deepEqual(next.asked(/\/files$/), [], "the torrent is not read again");
  assert.deepEqual(next.sessionStarts.map(({ body }) => JSON.parse(body).fileIndex), [2]);
  assert.ok(viewer.video.currentTime >= 321.5);
  const known = failuresOf(viewer).length;
  await viewer.lose(reached());
  await viewer.until(() => viewer.linesOf(/seamless resume/).length === RECONNECT_MAX_CYCLES + 1, "a later loss is recovered");
  assert.equal(failuresOf(viewer).length, known);
});
