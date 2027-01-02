import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { APP_EVENTS, LOADING_EVENTS, PLAYER_EVENTS, PROXY_EVENTS, TORRENT_EVENTS } from "../public/shared/events.js";
import { bodyFrame, eventFrom, isEvent, proxySource, readFrame } from "./fixtures/contract-events.js";
import { onFact } from "./fixtures/page-facts.js";
import { problemResponse } from "./fixtures/problems.js";
import { ViewingProcess } from "./fixtures/viewing-proxy.js";
import { candidateOf, pageSocketClass } from "./fixtures/page-socket.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 4_000 };
const SINGLE = "d4:infod6:lengthi64e4:name11:fixture.mp412:piece lengthi64e6:pieces20:00000000000000000000ee";
const PACK = "d4:infod5:filesld6:lengthi64e4:pathl11:fixture.mp4eed6:lengthi32e4:pathl10:second.mp4eee4:name12:fixture-pack12:piece lengthi64e6:pieces40:0000000000000000000000000000000000000000ee";
const SEED = "https://seed.invalid/fixture.mp4";
const DIRECT = "https://http-proxy.invalid/fixture.mp4";
const WEBSEED = `d8:url-listl${SEED.length}:${SEED}e${SINGLE.slice(1)}`;
const MAGNET = "magnet:?xt=urn:btih:0000000000000000000000000000000000000000";
const PUBLIC = "candidate:1 1 udp 1 203.0.113.7 4000 typ srflx";
const PRIVATE = "candidate:2 1 udp 1 192.168.10.20 4001 typ host";
const OFFER = "v=0\r\nm=application\r\na=sctp-port:5000\r\n";
const PLAN = { mode: "direct", directUrl: DIRECT, audioCodec: "aac", videoCodec: "h264", container: "mp4",
  durationSeconds: 34, videoWidth: 640, videoHeight: 360, audioTracks: [] };

const files = multi => ({
  name: "fixture",
  files: [
    { fileIndex: 0, name: "fixture.mp4", length: 64, kind: "video" },
    ...(multi ? [{ fileIndex: 1, name: "second.mp4", length: 32, kind: "video" }] : [])
  ],
  items: multi ? [{ fileIndex: 0 }, { fileIndex: 1 }] : [{ fileIndex: 0 }]
});
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const deferred = () => Promise.withResolvers();

function replaceGlobals(t, values) {
  const prior = Object.getOwnPropertyDescriptors(globalThis);
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
  let active = true;
  const restore = () => {
    if (!active) return;
    active = false;
    for (const key of Object.keys(values)) {
      if (prior[key]) Object.defineProperty(globalThis, key, prior[key]);
      else delete globalThis[key];
    }
  };
  t.after(restore);
  return restore;
}

/** The host can run an existing deadline late; it cannot run it early. */
function fakeHost() {
  let now = 0;
  let next = 0;
  const timers = new Map();
  const timerArms = [];
  const arm = (callback, delay = 0, ...args) => {
    const id = ++next;
    timers.set(id, { callback, delay, scheduled: now, due: now + delay, args });
    timerArms.push([now, delay]);
    return id;
  };
  return {
    now: () => now,
    at(value) { assert.ok(value >= now, "fixture clock is monotonic"); now = value; },
    arm,
    timerArms,
    clear: id => timers.delete(id),
    timer(scheduled, delay) {
      return Array.from(timers).find(([, timer]) => timer.scheduled === scheduled && timer.delay === delay)?.[0];
    },
    fire(id) {
      const timer = timers.get(id);
      assert.ok(timer, "the host owns an actual scheduled callback");
      assert.ok(timer.due <= now);
      timers.delete(id);
      timer.callback(...timer.args);
    }
  };
}

class Node extends EventTarget {
  value = "";
  hidden = true;
  open = false;
  showModal() { this.open = true; }
  close() { this.open = false; }
  setCustomValidity(message) { this.validationMessage = message; }
  reportValidity() {}
  requestSubmit() { this.dispatchEvent(new Event("submit", { cancelable: true })); }
}

async function scene(t, { enabled = true, search = "", http = false, autoConnect = false, route = () => "proxy-a",
  request, supports = true, realSink = false, wire = false, expectedFailure = false, holdJson } = {}) {
  const host = fakeHost();
  const requests = [], seen = [], records = [], peers = [], sockets = [], codecs = [], media = [], failures = [], logs = [];
  let permissions = "granted";
  const traceClockReads = [];
  const viewings = new Map();
  let sceneActive = true;
  // Store frames on their way between the page and the fake proxy, one event-loop turn each.
  let inFlight = 0;
  const carry = deliver => {
    inFlight++;
    setImmediate(() => { inFlight--; deliver(); });
  };
  function closeViewings() {
    sceneActive = false;
    for (const viewing of viewings.values()) viewing.close();
  }
  function viewingFor(proxyId) {
    if (!viewings.has(proxyId)) viewings.set(proxyId, new ViewingProcess({ id: proxyId, now: () => Date.now() }));
    return viewings.get(proxyId);
  }
  t.after(closeViewings);
  const waiting = new Set();
  const crashed = deferred();
  void crashed.promise.catch(() => {});
  function output(list, item) {
    list.push(item);
    for (const wait of waiting) {
      if (wait.list !== list || !wait.match(item)) continue;
      waiting.delete(wait);
      wait.resolve(item);
    }
  }
  function next(list, match) {
    const item = list.find(match);
    if (item) return Promise.resolve(item);
    const { promise, resolve } = deferred();
    waiting.add({ list, match, resolve });
    return Promise.race([promise, crashed.promise]);
  }
  // The constructors run below so we can supply the player before the URL
  // event. The modules' one-time auto-boot is not a second page in this test.
  let importing = true;
  class Document extends EventTarget {
    readyState = "loading";
    visibilityState = "visible";
    addEventListener(type, ...parameters) {
      if (!(importing && type === "DOMContentLoaded")) super.addEventListener(type, ...parameters);
    }
  }
  const doc = new Document();
  const action = new Node(), input = new Node();
  const nodes = new Map([["#loading__action", action], ["#torrent__input", input]]);
  doc.querySelector = selector => {
    if (!nodes.has(selector)) nodes.set(selector, new Node());
    return nodes.get(selector);
  };
  doc.createElement = name => ({
    canPlayType(type) { codecs.push([host.now(), name, type]); return supports ? "probably" : ""; }
  });
  const loc = new URL(`https://test.invalid/${search}`);
  const dispatch = (name, detail) => doc.dispatchEvent(new CustomEvent(name, { detail }));
  for (const name of new Set([
    ...Object.values(TORRENT_EVENTS), ...Object.values(LOADING_EVENTS), ...Object.values(PLAYER_EVENTS), PROXY_EVENTS.MEASURED
  ])) {
    doc.addEventListener(name, event => {
      if (name === LOADING_EVENTS.PLAYBACK_FAILED) failures.push(event.detail);
      output(seen, { name, at: host.now(), detail: event.detail });
    });
  }
  for (const fact of ["files", "activeFile"]) {
    onFact(fact, value => { output(seen, { name: fact, at: host.now(), detail: value }); }, doc);
  }
  // The actual app integrates these two input branches through DOM events.
  doc.addEventListener(TORRENT_EVENTS.FILE_DETAILS_READY, event => dispatch(LOADING_EVENTS.PROCESS_PLAYBACK, event.detail));
  doc.addEventListener(TORRENT_EVENTS.MAGNET_READY, event => dispatch(LOADING_EVENTS.PROCESS_MAGNET, event.detail));
  class Video extends EventTarget {
    readyState = 0;
    videoWidth = 0;
    videoHeight = 0;
    paused = true;
    currentTime = 0;
    duration = 34;
    playbackRate = 1;
    error = null;
    buffered = { length: 0 };
    textTracks = [];
    pause() { this.paused = true; }
    async play() { this.paused = false; media.push(["play", this.src]); }
    removeAttribute(name) { if (name === "src") this.src = ""; }
    querySelectorAll() { return []; }
    load() {
      this.error = null;
      this.readyState = 0;
      if (this.src) output(media, ["load", this.src]);
    }
    finish(success) {
      if (success) {
        this.readyState = 2;
        this.videoWidth = 640;
        this.videoHeight = 360;
      } else {
        this.error = { code: 4 };
      }
      this.dispatchEvent(new Event(success ? "loadeddata" : "error"));
    }
  }
  function peerMessage(channel, message) {
    channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
  // For tests that need real dispatch, only the far end of the data channel is
  // faked. Decode the ordinary wire request and wait for its actual last body
  // frame before responding. Headers and raw response body are separate.
  async function replyOnWire(channel, { id, data }, body) {
    const response = await network(data.path + (data.query ? `?${data.query}` : ""),
      { method: data.method, body, headers: data.headers }, channel.peer.proxyId);
    peerMessage(channel, eventFrom(proxySource(channel.peer.proxyId), "http.response",
      { status: response.status, headers: Object.fromEntries(response.headers ?? []) }, { causationid: id }));
    const raw = response.rawBody ? await response.rawBody() : JSON.stringify(await response.json());
    channel.dispatchEvent(new MessageEvent("message", { data: bodyFrame(1, id, raw) }));
  }
  class Channel extends EventTarget {
    readyState = "connecting";
    bufferedAmount = 0;
    sent = [];
    beforeSend = null;
    pendingBodies = new Map();
    constructor(label, peer) { super(); this.label = label; this.peer = peer; }
    reply(request, body) { void replyOnWire(this, request, body).catch(crashed.reject); }
    send(raw) {
      if (typeof raw !== "string") {
        if (!wire) return;
        const frame = readFrame(raw);
        const pending = this.pendingBodies.get(frame.id);
        assert.ok(pending, "a real body frame follows its wire header");
        pending.chunks.push(frame.payload);
        if ((frame.flags & 1) !== 0) {
          this.pendingBodies.delete(frame.id);
          this.reply(pending.request, Buffer.concat(pending.chunks).toString("utf8"));
        }
        return;
      }
      const message = JSON.parse(raw);
      this.beforeSend?.(message);
      this.sent.push(message);
      if (isEvent(message, "viewer.sync") || isEvent(message, "viewing.sync")) {
        const { viewing, viewingEnd } = this;
        if (viewingEnd) carry(() => { if (sceneActive && this.readyState === "open") viewing.receive(viewingEnd, message); });
      }
      if (wire && isEvent(message, "http.request")) {
        if (message.data.bodyBytes === 0) this.reply(message);
        else this.pendingBodies.set(message.id, { request: message, chunks: [] });
      }
      if (wire && isEvent(message, "http.cancel")) this.pendingBodies.delete(message.causationid);
      if (autoConnect && isEvent(message, "link.ping")) {
        queueMicrotask(() => echo(this, message));
      }
    }
    open() {
      this.readyState = "open";
      if (this.label === "proxy-control") {
        this.viewing = viewingFor(this.peer.proxyId);
        this.viewingEnd = {
          send: event => carry(() => {
            if (sceneActive && this.readyState === "open") peerMessage(this, event);
          }),
          close: () => this.close()
        };
      }
      this.dispatchEvent(new Event("open"));
      if (this.viewingEnd) this.viewing.connected(this.viewingEnd);
    }
    close() {
      this.readyState = "closed";
      if (this.viewingEnd) this.viewing.disconnected(this.viewingEnd);
    }
  }
  class Peer extends EventTarget {
    channels = [];
    candidates = [];
    connectionState = "new";
    constructor() { super(); peers.push(this); }
    createDataChannel(label) {
      const channel = new Channel(label, this);
      this.channels.push(channel);
      return channel;
    }
    async createOffer() { return { type: "offer", sdp: OFFER }; }
    async setLocalDescription(description) { this.local = description; }
    async setRemoteDescription(description) { this.remote = description; }
    async addIceCandidate(candidate) { this.candidates.push(candidate); }
    async getStats() { return new Map(); }
    close() { this.connectionState = "closed"; }
  }
  const answered = new Set();
  /** Each socket is of the peer made with it. */
  const Socket = pageSocketClass(sockets, { onOffer: (socket, offer) => {
    const peer = peers[sockets.indexOf(socket)];
    peer.proxyId = offer.proxyId;
    if (!autoConnect || answered.has(offer.id)) return;
    answered.add(offer.id);
    socket.answers("private-answer");
    // The channel opens once the page has applied the answer.
    void settled().then(() => { peer.channels[0].open(); });
  } });
  const echo = (channel, ping = channel.sent.find(message => isEvent(message, "link.ping"))) => {
    assert.ok(ping, "the real selector sent a liveness request");
    peerMessage(channel, eventFrom(proxySource(channel.peer.proxyId), "link.echo", {}, { causationid: ping.id }));
  };
  const page = Object.assign(new EventTarget(), { setTimeout: host.arm, clearTimeout: host.clear,
    setInterval: host.arm, clearInterval: host.clear,
    __ttvClientLogger: { recordWaitTrace: row => records.push(JSON.parse(JSON.stringify(row))) } });
  const history = {
    state: null,
    replaceState(state, _title, url) { this.state = state; loc.href = new URL(url, loc); },
    pushState(state, _title, url) { this.replaceState(state, _title, url); }
  };
  async function network(resource, options = {}, proxy = "") {
    const u = new URL(resource, loc);
    const headers = new Headers(options.headers);
    const legacy = headers.get("x-ttv-actual-context");
    const legacyScope = legacy ? JSON.parse(legacy) : null;
    const generationHeader = headers.get("x-ttv-opening-generation");
    let generation;
    try {
      if (generationHeader !== null) generation = JSON.parse(generationHeader);
    } catch { /* The raw header remains available for an assertion. */ }
    const scope = legacyScope && generation !== undefined && generation !== null ? {
      page: legacyScope.page, action: legacyScope.action, revision: legacyScope.revision,
      consumer: legacyScope.consumer, generation, request: legacyScope.request
    } : null;
    const item = { path: u.pathname + u.search, origin: u.origin, at: host.now(), proxy, method: options.method ?? "GET",
      body: typeof options.body === "string" ? JSON.parse(options.body) : undefined, scope, legacyScope, generationHeader,
      signal: options.signal, targetAddressSpace: options.targetAddressSpace };
    output(requests, item);
    if (u.pathname === "/api/proxy-clients/choose") {
      const candidate = route(item);
      const id = typeof candidate === "string" ? candidate : candidate?.id;
      if (!id) return json({ chosen: null, candidates: [] });
      return json({ chosen: { id, baseUrl: "http://192.168.10.20:9090", sameNetwork: candidate?.sameNetwork ?? false },
        move: candidate?.move ?? false });
    }
    if (u.pathname === "/api/proxy-clients/can-serve") return json({ clients: [] });
    const answer = request?.(item, u);
    if (answer !== undefined) return answer;
    if (u.pathname === "/api/client-logs") return json({});
    if (u.pathname === "/api/sources") return json({ sourceKey: "private-source", playbackMapVersion: 1 });
    if (u.pathname === "/api/transcode-sessions") return deferred().promise;
    if (u.pathname.endsWith("/files")) return json(files(false));
    if (u.pathname === "/api/playback-plan") return json(PLAN);
    if (u.hostname === "seed.invalid" && item.method === "HEAD") {
      return { ok: true, headers: new Headers({ "Accept-Ranges": "bytes" }) };
    }
    return problemResponse(404);
  }
  const restoreGlobals = replaceGlobals(t, { document: doc, window: page, location: loc, history,
    HTMLInputElement: Node, HTMLVideoElement: Video, RTCPeerConnection: Peer, WebSocket: Socket,
    setTimeout: host.arm, clearTimeout: host.clear, setInterval: host.arm, clearInterval: host.clear, fetch: network,
    navigator: { userAgent: "test browser", onLine: true, permissions: { async query(options) {
      seen.push({ name: "permission-query", detail: options, at: host.now() });
      return { state: permissions };
    } } } });
  t.mock.method(performance, "now", host.now);
  // Both ends of the real CRDT need one ordinary wall-clock epoch, independent
  // of the diagnostic-only monotonic clock under test.
  t.mock.method(Date, "now", () => 1_800_000_000_000 + host.now());
  if (!wire) {
    // The older scene cases need synthetic Fetch responses at this boundary;
    // wire cases above exercise the real WebRtcProxy fetch instead.
    t.mock.method(WebRtcProxy.prototype, "fetch", function (path, options) {
      return network(path, options, this.proxyId);
    });
  } else if (holdJson) {
    // Preserve native request dispatch and body transfer; a test may just hold
    // the already-received response's asynchronous JSON read.
    const realFetch = WebRtcProxy.prototype.fetch;
    t.mock.method(WebRtcProxy.prototype, "fetch", function (path, options) {
      const result = realFetch.call(this, path, options);
      return path.startsWith(FILES_PATH + "?") ? result.then(response => {
        holdJson(response);
        return response;
      }) : result;
    });
  }
  if (http) t.mock.method(ProxyTransport, "fromWebRtc", () => ProxyTransport.fromHttp("https://http-proxy.invalid/"));
  for (const level of ["debug", "warn", "error", "info"]) t.mock.method(console, level, (...args) => {
    logs.push(args);
    if (!expectedFailure && args[0] === "[torrent-tv] playback failed:") crashed.reject(args[2]);
  });
  if (realSink) {
    t.mock.method(console, "log", (...args) => logs.push(args));
    delete page.__ttvClientLogger;
    await import("../public/shared/client-logger.js");
    const sink = page.__ttvClientLogger;
    const record = sink.recordWaitTrace.bind(sink);
    sink.recordWaitTrace = row => { records.push(JSON.parse(JSON.stringify(row))); record(row); };
  }
  const saved = { ...waitTrace };
  Object.assign(waitTrace, { enabled, now: () => { traceClockReads.push(host.now()); return host.now(); },
    current: null, sequence: 0, hlsObservers: new Map(),
    manifestParseEnds: new Map() });
  let traceSaved = true;
  const restoreTrace = () => {
    if (traceSaved) Object.assign(waitTrace, saved);
    traceSaved = false;
  };
  t.after(restoreTrace);

  const [{ Loading }, { Torrent }] = await Promise.all([
    import("../public/components/loading/loading.js"), import("../public/components/torrent/torrent.js")
  ]);
  importing = false;
  new Loading();
  new Torrent();
  const video = new Video();
  dispatch(PLAYER_EVENTS.READY, { videoElement: video });
  return {
    ...host, action, peers, sockets, requests, seen, records, codecs, media, failures, logs, echo, video, dispatch,
    traceClockReads, viewings,
    input(data) {
      input.files = [new File([data], "fixture.torrent", { type: "application/x-bittorrent" })];
      input.dispatchEvent(new Event("change"));
    },
    url() { doc.dispatchEvent(new Event("DOMContentLoaded")); },
    request(path, nth = 0) {
      return next(requests, item => item.path.split("?")[0] === path && requests.filter(row => row.path.split("?")[0] === path).indexOf(item) === nth);
    },
    event(name, match = () => true) { return next(seen, item => item.name === name && match(item.detail)); },
    mediaLoad(url, nth = 0) {
      return next(media, pair => pair[0] === "load" && pair[1] === url &&
        media.filter(row => row[0] === "load" && row[1] === url).indexOf(pair) === nth);
    },
    settle: settled,
    /** Until no store frame is on its way, so that what a frame makes the page do has happened. */
    async exchanged() {
      do await this.settle(); while (inFlight > 0);
    },
    reset: () => dispatch(APP_EVENTS.RESET_TO_PICKER),
    flush: () => page.__ttvClientLogger.flushWaitTrace(),
    async dispose() {
      dispatch(APP_EVENTS.RESET_TO_PICKER);
      await new Promise(resolve => setImmediate(resolve));
      closeViewings();
      restoreTrace();
      t.mock.reset();
      restoreGlobals();
    },
    permission(state) { permissions = state; },
    opening(event, row) {
      return records.filter(value => value.version === 2 && value.event === event && (!row || value.row === row));
    }
  };
}

const CUT = (s, kind) => s.opening("opening-cut").filter(row => row.kind === kind);
const OP = (s, row, phase) => s.opening("opening-op", row).filter(value => !phase || value.phase === phase);
const hasReason = (s, row, reason) => s.records.some(value => value.version === 2 &&
  value.event.startsWith("opening-") && value.row === row && value.reason === reason);
const FILES_PATH = "/api/sources/private-source/files";
const STATS_PATH = "/api/sources/private-source/stats";
const PLAN_PATH = "/api/playback-plan";

async function openMedia(s) {
  await s.settle();
  const media = s.peers.at(-1);
  return { peer: media, channel: media.channels[0], socket: s.sockets.at(-1) };
}

/** The media peer gets its answer, with these candidates, and then the control peer its own. */
async function openControl(s, media, ...candidates) {
  media.socket.answers("private-media-answer", candidates.map(candidate => candidateOf(candidate)));
  await s.settle();
  const socket = s.sockets.at(-1);
  assert.notEqual(socket, media.socket);
  assert.equal(socket.offer?.role, "control");
  const peer = s.peers.at(-1);
  socket.answers("private-control-answer");
  await s.settle();
  return { peer, channel: peer.channels[0], socket };
}

async function sourceReady(s, startedAt, bytes = SINGLE) {
  s.at(startedAt);
  s.input(bytes);
  const detail = await s.event(TORRENT_EVENTS.FILE_DETAILS_READY, value => value.startedAt === startedAt);
  assert.equal(detail.detail.startedAt, startedAt);
  return detail.detail;
}

test("an opening during preconnect holds media but waits for the real control channel and ping",
  { ...BOUND }, async t => {
    const s = await scene(t, { request: (_item, u) => u.pathname === FILES_PATH ? deferred().promise : undefined });
    s.at(50);
    const media = await openMedia(s);
    const control = await openControl(s, media, PRIVATE, PUBLIC);
    assert.deepEqual(media.peer.candidates.map(item => item.candidate), [PUBLIC]);
    s.at(80);
    media.channel.open();

    const details = await sourceReady(s, 100);
    assert.equal(details.meta.files.length, 1);
    await s.settle();
    assert.equal(s.sockets.length, 2, "one acquisition, on two signalling sockets, is enough");
    assert.equal(s.requests.some(item => item.path === "/api/sources"), false);
    const before = s.records.slice();
    s.at(140);
    control.channel.open();
    await s.settle();
    assert.equal(s.requests.some(item => item.path === "/api/sources"), false, "both open still requires the live ping");
    s.at(160);
    s.echo(control.channel);
    await s.request(FILES_PATH);

    const attachment = s.opening("opening-link", "A2").find(row => row.phase === "attach" && row.at === 100);
    assert.ok(attachment, "the input joins the already running physical transport acquisition");
    const joined = OP(s, "A2.J").find(row => row.mark === "both-open");
    assert.equal(joined?.at, 140, "the required channels join at the later real open, not the SDP answer");
    assert.equal(OP(s, "A2.2m").find(row => row.mark === "media-open")?.at, 80);
    assert.equal(OP(s, "A2.2c").find(row => row.mark === "control-open")?.at, 140);
    assert.ok(s.opening("opening-link", "A2").some(row => row.op === attachment.op &&
      row.edge === attachment.edge && row.phase === "satisfy" && row.at === 160));
    assert.ok(!before.some(row => row.row === "A2.2c" && (row.state === "completed" ||
      row.event === "opening-work" && (row.unit === "ms" || row.unit === "seconds") && row.remaining !== undefined)),
      "unfinished control has no predicted completion or time");
  });

test("completed preconnect contributes zero unfinished work, not a fictional zero-duration handshake",
  { ...BOUND }, async t => {
    const s = await scene(t, { request: (_item, u) => u.pathname === FILES_PATH ? deferred().promise : undefined });
    s.at(30);
    const media = await openMedia(s);
    const control = await openControl(s, media);
    s.at(60);
    control.channel.open();
    s.at(80);
    media.channel.open();
    await s.settle();
    s.at(90);
    s.echo(control.channel);
    await s.request("/api/link-probe");

    await sourceReady(s, 100);
    await s.request(FILES_PATH);
    assert.equal(s.sockets.length, 2);
    assert.equal(control.channel.sent.filter(value => isEvent(value, "link.ping")).length, 1);
    const retained = s.opening("opening-link", "A2").find(row => row.phase === "retain" && row.at === 100);
    assert.ok(retained, "a completed acquisition needs current retained proof when the real input arrives");
    assert.ok(s.opening("opening-work", "A2").some(row => row.op === retained.op && row.remaining === 0),
      "the usable held transport has zero outstanding work, not unknown");
    assert.equal(OP(s, "A2.J").find(row => row.mark === "both-open")?.at, 80);
    assert.ok(!OP(s, "A2.2m", "start").some(row => row.at >= 100), "reuse does not record freshly performed work");
  });

test("address bytes are decoded once and a real playlist choice creates a second origin",
  { ...BOUND }, async t => {
    const s = await scene(t, { search: `?torrent=${encodeURIComponent(btoa(PACK))}`, autoConnect: true,
      request: (_item, u) => u.pathname === FILES_PATH ? json(files(true)) : u.pathname === PLAN_PATH ? deferred().promise : undefined });
    s.at(100);
    s.url();
    const picked = await s.event(TORRENT_EVENTS.FILE_DETAILS_READY);
    assert.equal(picked.detail.startedAt, 100);
    assert.equal(picked.detail.torrentBytes.length, PACK.length);
    await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
    assert.equal(s.requests.filter(item => item.path === PLAN_PATH).length, 0, "the player must actually choose an episode");
    s.at(700);
    s.dispatch(PLAYER_EVENTS.SELECT_MEDIA_FILE, { fileIndex: 1 });
    const planned = await s.request(PLAN_PATH);
    assert.equal(planned.body.fileIndex, 1);
    assert.equal(s.requests.filter(item => item.path === "/api/sources").length, 1, "same connection reuses its registration");
    const origins = CUT(s, "intent");
    assert.equal(origins.length, 2, "source and explicit episode choice have separate opening intents");
    assert.deepEqual(origins.map(row => row.originAt), [100, 700]);
    assert.notEqual(origins[0].scope.action, origins[1].scope.action);
    assert.notEqual(origins[0].attempt, origins[1].attempt);
    const oldInput = s.records.find(row => row.version === 2 && row.event === "input" && row.originAt === 100)?.input;
    assert.ok(s.records.some(row => row.version === 2 && row.event === "identity" && row.input === oldInput &&
      row.action === planned.scope?.action), "choice remains linked to the earlier source input");
    assert.ok(OP(s, "A0.0").length > 0, "address decode is measured separately from file read and parse");
    assert.ok(s.opening("opening-work", "A0.1").some(row => row.unit === "bytes" && row.done === PACK.length));
    assert.ok(OP(s, "A0.2").length > 0);
    assert.ok(OP(s, "A7", "end").some(row => row.at === 700));
  });

test("URL magnet starts at the visit and pending metadata cannot turn a placeholder into zero files",
  { ...BOUND }, async t => {
    const reply = deferred();
    const s = await scene(t, { search: `?magnet=${encodeURIComponent(MAGNET)}`, autoConnect: true,
      request: (_item, u) => u.pathname === FILES_PATH ? reply.promise : u.pathname === PLAN_PATH ? deferred().promise : undefined });
    s.at(100);
    s.url();
    const delivery = await s.event(TORRENT_EVENTS.MAGNET_READY);
    assert.equal(delivery.detail.startedAt, 100);
    const registration = await s.request("/api/sources");
    assert.deepEqual([registration.body.sourceType, registration.body.source], ["magnet", MAGNET]);
    await s.request(FILES_PATH);
    const pending = CUT(s, "early").at(-1);
    reply.resolve(json(files(false)));
    s.at(250);
    await s.request(PLAN_PATH);
    assert.ok(pending, "there is a production early cut before the magnet's metadata reply");
    assert.equal(pending.originAt, 100);
    assert.ok(s.opening("opening-state", "W4").some(row => row.sequence <= pending.sequence &&
      row.reason === "metadata-pending" && ["unknown", "blocked", "not-released"].includes(row.state)));
    assert.ok(!s.opening("opening-work").some(row => row.sequence <= pending.sequence && row.unit === "files" && row.total === 0));
    assert.ok(!s.opening("opening-work", "W3").some(row => row.sequence <= pending.sequence &&
      [row.total, row.done, row.remaining, row.activeMs].some(Number.isFinite)));
    assert.ok(!OP(s, "A0.2", "start").length, "magnet is not a local torrent parse");
    assert.ok(!CUT(s, "intent").some(row => row.originAt === 250), "auto-selected file is not a later gesture");
  });

test("files pending observes literal timer arm due wake and guarded dispatch",
  { ...BOUND }, async t => {
    const pending = deferred();
    let filesRequests = 0;
    const s = await scene(t, { autoConnect: true, wire: true, request: (_item, u) => {
      if (u.pathname === FILES_PATH) return ++filesRequests === 1 ? pending.promise : json(files(true));
      return undefined;
    } });
    await sourceReady(s, 100, PACK);
    const first = await s.request(FILES_PATH);
    s.at(1000);
    pending.resolve(json({ pending: true }));
    await s.settle();
    const timer = s.timer(1000, 2000);
    assert.ok(timer, "the real pending result arms the existing browser timer");
    s.at(2999);
    await s.settle();
    assert.equal(filesRequests, 1);
    s.at(3200);
    s.fire(timer);
    s.at(3210);
    const second = await s.request(FILES_PATH, 1);
    await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
    assert.deepEqual([first.at, second.at, filesRequests], [100, 3210, 2]);

    const retry = s.opening("opening-retry", "FilesRetry");
    const armed = retry.find(row => row.phase === "arm");
    assert.ok(armed, "pending contents captures the actual existing timer");
    assert.deepEqual([armed.at, armed.scheduledAt, armed.dueAt, armed.delayMs], [1000, 1000, 3000, 2000]);
    const wake = retry.find(row => row.op === armed.op && row.phase === "wake");
    const dispatched = retry.find(row => row.op === armed.op && row.phase === "dispatch");
    assert.equal(wake?.at, 3200);
    assert.equal(dispatched?.at, second.at);
    assert.equal(dispatched?.request, second.scope?.request);
    assert.ok(first.scope?.request && second.scope?.request, "both actual wire requests have identity");
    assert.equal(dispatched.link, first.scope.request, "dispatch points to the exact pending files request");
    assert.notEqual(dispatched.link, second.scope.request, "the retry cannot point back to its own request");
    assert.ok(armed.sequence < wake.sequence && wake.sequence < dispatched.sequence);
    assert.ok(armed.attempt && dispatched.attempt && armed.attempt !== dispatched.attempt);
    assert.equal(first.scope?.page, second.scope?.page);
    assert.equal(first.scope?.action, second.scope?.action, "a retry is not a new viewer action");
    assert.equal(CUT(s, "intent")[0]?.originAt, 100);
  });

test("cancelling while the files timer is armed prevents any later retry dispatch",
  { ...BOUND }, async t => {
    const pending = deferred();
    const s = await scene(t, { autoConnect: true, request: (_item, u) => u.pathname === FILES_PATH ? pending.promise : undefined });
    await sourceReady(s, 100, PACK);
    await s.request(FILES_PATH);
    s.at(1000);
    pending.resolve(json({ pending: true }));
    await s.settle();
    const timer = s.timer(1000, 2000);
    assert.ok(timer);
    s.at(1100);
    s.reset();
    await s.settle();
    const beforeWake = s.records.slice();
    s.at(3200);
    if (s.timer(1000, 2000)) s.fire(timer);
    await s.settle();
    assert.equal(s.requests.filter(item => item.path.startsWith(FILES_PATH + "?")).length, 1);
    assert.equal(s.failures.length, 0);
    assert.ok(beforeWake.some(row => row.event === "opening-retry" && row.row === "FilesRetry" &&
      ["discard", "end"].includes(row.phase) && row.at === 1100),
    "cancellation is recorded at the reset, not after the original deadline");
    assert.ok(!s.opening("opening-retry", "FilesRetry").some(row => row.phase === "dispatch"));
  });

test("a late contents body from a cancelled retry never becomes the replacement's answer",
  { ...BOUND }, async t => {
    let count = 0;
    const lateBody = deferred(), bodyRead = deferred();
    const s = await scene(t, { autoConnect: true, wire: true, request: (_item, u) => {
      if (u.pathname !== FILES_PATH) return undefined;
      count++;
      if (count === 1) return json({ pending: true });
      if (count === 2) return json({ ...files(true), name: "wrong-body" });
      return json(files(true));
    }, holdJson: response => {
      if (count !== 2) return;
      const read = response.json.bind(response);
      response.json = () => { bodyRead.resolve(); return lateBody.promise.then(read); };
    } });
    await sourceReady(s, 100, PACK);
    const first = await s.request(FILES_PATH);
    await s.settle();
    s.at(2200);
    s.fire(s.timer(100, 2000));
    await bodyRead.promise;
    const retry = await s.request(FILES_PATH, 1);
    s.at(2250);
    s.reset();
    await s.settle();
    const cancelled = s.records.slice();
    const replacing = sourceReady(s, 2400, PACK);
    await replacing;
    s.at(2500);
    lateBody.resolve();
    const current = await s.request(FILES_PATH, 2);
    await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
    assert.equal(count, 3);
    const filesReady = s.seen.filter(event => event.name === "files" && event.detail?.video?.length);
    assert.equal(filesReady.length, 1, "only the current contents is acted on");
    assert.equal(s.failures.length, 0, "ordinary cancellation and replacement remain successful");
    const actualSent = s.peers.flatMap(peer => peer.channels).flatMap(channel => channel.sent)
      .filter(message => isEvent(message, "http.request") && message.data.path === FILES_PATH);
    assert.deepEqual(actualSent.map(message => JSON.parse(message.data.headers["x-ttv-actual-context"]).request),
      [first.legacyScope.request, retry.legacyScope.request, current.legacyScope.request],
      "the old retry had genuinely reached native send before the JSON body was held");

    const lifecycle = s.opening("opening-retry", "FilesRetry");
    const arm = lifecycle.find(row => row.phase === "arm");
    assert.ok(arm, "the old actual pending result creates the FilesRetry operation");
    const related = lifecycle.filter(row => row.op === arm.op && row.resource === arm.resource);
    const wake = related.find(row => row.phase === "wake");
    const [dispatch, ...extraDispatch] = lifecycle.filter(row => row.phase === "dispatch");
    assert.equal(wake?.at, 2200);
    assert.ok(dispatch && dispatch.op === arm.op && dispatch.resource === arm.resource);
    assert.equal(dispatch.request, retry.legacyScope.request);
    assert.equal(dispatch.at, retry.at);
    assert.deepEqual(extraDispatch, [], "the historical accepted send remains the only retry dispatch");
    const terminal = related.filter(row => ["end", "discard"].includes(row.phase));
    assert.deepEqual(terminal.map(row => row.at), [2250], "the exact dispatched retry retires once at reset, before its late JSON");
    assert.ok(cancelled.includes(terminal[0]) &&
      (terminal[0].phase === "discard" || ["cancelled", "superseded"].includes(terminal[0].outcome)),
    "the old retry is already cancelled before the replacement is opened");
    assert.ok(wake.sequence < dispatch.sequence && dispatch.sequence < terminal[0].sequence);

    const discarded = s.opening("opening-witness", "A6").find(row => row.phase === "reject" && row.request === retry.scope?.request);
    assert.ok(discarded, "the old body's real observed late receipt is discarded under its captured request");
    assert.equal(discarded.reason, "stale-result");
    assert.equal(discarded.scope.action, first.scope?.action);
    assert.notEqual(discarded.scope.action, current.scope?.action);
    assert.ok(!s.opening("opening-witness", "A6").some(row => row.phase === "adopt" && row.request === retry.scope?.request));
  });

test("dead public ping waits for denied permission to be rechecked before a local attempt",
  { ...BOUND }, async t => {
    const permissionRequest = deferred();
    const s = await scene(t, { route: () => ({ id: "proxy-a", sameNetwork: true }),
      request: (_item, u) => u.pathname === FILES_PATH ? json(files(true)) :
        u.pathname === "/healthz" ? permissionRequest.promise : undefined });
    s.permission("prompt");
    s.at(50);
    const publicLink = await openMedia(s);
    const publicControl = await openControl(s, publicLink, PRIVATE);
    await sourceReady(s, 100, PACK);
    s.at(140);
    publicLink.channel.open();
    publicControl.channel.open();
    await s.settle();
    const timeout = s.timer(140, 5000);
    assert.ok(timeout, "an open but unresponsive public path has a real liveness timeout");
    s.at(5200);
    s.fire(timeout);
    await s.settle();
    assert.equal(s.action.textContent, "Allow");
    assert.equal(s.requests.filter(row => row.path === "/api/proxy-clients/choose").length, 1);
    assert.equal(s.requests.filter(row => row.path === "/api/sources").length, 0);
    s.at(5500);
    s.action.dispatchEvent(new Event("click"));
    const askedPermission = await s.request("/healthz");
    assert.equal(askedPermission.targetAddressSpace, "local");
    s.at(5600);
    s.permission("denied");
    permissionRequest.reject(new TypeError("local network denied"));
    await s.settle();
    assert.equal(s.action.textContent, "Check again");
    assert.equal(s.requests.filter(row => row.path === "/api/proxy-clients/choose").length, 1);
    const waitingForClick = s.opening("opening-retry", "A2.4.5");
    s.at(6000);
    s.permission("granted");
    s.action.dispatchEvent(new Event("click"));
    const localLink = await openMedia(s);
    const localControl = await openControl(s, localLink, PRIVATE);
    assert.deepEqual(publicLink.peer.candidates.map(candidate => candidate.candidate), []);
    assert.deepEqual(localLink.peer.candidates.map(candidate => candidate.candidate), [PRIVATE]);
    s.at(6110);
    localLink.channel.open();
    localControl.channel.open();
    await s.settle();
    s.echo(localControl.channel);
    await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
    assert.deepEqual(s.seen.filter(row => row.name === "permission-query").map(row => row.at), [5200, 5600, 6000]);
    assert.equal(s.requests.filter(row => row.path === "/healthz").length, 1, "denied-to-granted recheck does not cause another external prompt");

    assert.ok(hasReason(s, "A2.4", "liveness-failed"), "the actual dead ping, not a generic selection failure, causes local retry");
    assert.ok(OP(s, "A2.4.2").some(row => row.mark === "prompt-published" && row.at === 5200));
    assert.ok(OP(s, "A2.4.3").some(row => row.mark === "viewer-click" && row.at === 5500));
    assert.ok(OP(s, "A2.4.4").some(row => row.mark === "actual-permission" && row.at === 5600));
    assert.ok(hasReason(s, "A2.4.1", "permission-denied"));
    assert.ok(hasReason(s, "A2.4.1", "permission-granted"));
    const external = s.opening("opening-retry", "A2.4.5");
    const armed = waitingForClick.find(row => row.phase === "arm" && row.reason === "external-choice");
    assert.equal(armed?.at, 5600, "publishing Check again arms the actual indefinite viewer wait");
    assert.ok(!waitingForClick.some(row => row.phase === "wake"), "the wait has not woken before the viewer clicks");
    const wakes = external.filter(row => row.phase === "wake" && row.op === armed.op && row.resource === armed.resource);
    assert.deepEqual(wakes.map(row => row.at), [6000], "the actual click wakes exactly the armed permission wait");
    assert.ok(armed.sequence < wakes[0].sequence);
    assert.ok(external.every(row => row.dueAt === undefined && row.delayMs === undefined), "viewer time has no numeric deadline");
  });

test("a holder recommendation is distinct from the connection actually adopted after reselection",
  { ...BOUND }, async t => {
    let picks = 0;
    const s = await scene(t, {
      route: ({ body }) => body.current ? { id: "proposed-proxy", move: true } : (++picks === 1 ? "proxy-a" : "adopted-proxy"),
      request: (_item, u) => u.pathname === FILES_PATH ? json(files(true)) : undefined });
    const initial = await openMedia(s);
    const initialControl = await openControl(s, initial);
    initial.channel.open();
    initialControl.channel.open();
    await s.settle();
    s.echo(initialControl.channel);
    await s.request("/api/link-probe");
    await sourceReady(s, 100, PACK);
    const next = await openMedia(s);
    assert.notEqual(next.peer, initial.peer);
    assert.equal(next.socket.offer?.proxyId, "adopted-proxy");
    s.at(200);
    const nextControl = await openControl(s, next);
    s.at(300);
    next.channel.open();
    nextControl.channel.open();
    await s.settle();
    assert.ok(nextControl.channel.sent.some(message => isEvent(message, "link.ping")));
    assert.ok(!s.requests.some(row => row.path === "/api/sources"), "no registration until the new transport is alive");
    assert.ok(!OP(s, "A3r", "end").some(row => row.outcome === "success"), "the holder change has not succeeded before adoption");
    s.at(400);
    s.echo(nextControl.channel);
    const registered = await s.request("/api/sources");
    await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
    assert.deepEqual([registered.proxy, registered.at], ["adopted-proxy", 400]);
    assert.equal(picks, 2);
    assert.equal(s.requests.filter(row => row.path === "/api/sources").length, 1);
    const holder = OP(s, "A3", "end").at(-1);
    const replacement = OP(s, "A3r", "end").at(-1);
    assert.ok(holder && replacement, "holder decision and real replacement each have terminal observation");
    assert.notEqual(holder.op, replacement.op);
    assert.ok(holder.sequence < replacement.sequence);
    assert.deepEqual([replacement.outcome, replacement.at], ["success", 400]);
    const { request: _request, ...scope } = registered.scope;
    const acquired = s.opening("opening-link", "A2").find(row => row.phase === "satisfy" && row.at === registered.at);
    assert.ok(acquired, "the actual new acquisition satisfies the waiting opening");
    assert.deepEqual(acquired.scope, scope);
    assert.ok(holder.sequence < acquired.sequence && acquired.sequence < replacement.sequence,
      "holder success follows adoption of the newly selected live transport");
    assert.ok(hasReason(s, "A3r", "holder-changed"));
    assert.ok(!JSON.stringify(s.records.filter(row => row.version === 2)).includes("proposed-proxy"));
  });

test("the early cut precedes first progress and the plan cut follows the admitted body, not its headers",
  { ...BOUND }, async t => {
    const stats = deferred(), plan = deferred(), planHeadersSent = deferred();
    const s = await scene(t, { autoConnect: true, wire: true, request: (_item, u) => {
      if (u.pathname === STATS_PATH) return stats.promise;
      if (u.pathname === PLAN_PATH) return { status: 200, rawBody: async () => {
        planHeadersSent.resolve();
        return JSON.stringify(await plan.promise);
      } };
      return undefined;
    } });
    await sourceReady(s, 100);
    const firstStats = await s.request(STATS_PATH);
    const askedPlan = await s.request(PLAN_PATH);
    await planHeadersSent.promise;
    assert.equal(askedPlan.body.waitForReady, true);
    assert.equal(s.requests.filter(record => record.path === PLAN_PATH).length, 1, "plan uses its existing one POST, not polling");
    assert.equal(s.seen.some(event => event.name === PROXY_EVENTS.MEASURED), false);
    assert.equal(s.codecs.length, 0);
    const before = s.records.slice();
    s.at(300);
    stats.resolve(json({ headerBytes: 32, headerDownloadedBytes: 12, numPeers: 2 }));
    await s.event(PROXY_EVENTS.MEASURED);
    s.at(400);
    plan.resolve(PLAN);
    await s.request("/api/transcode-sessions");
    assert.ok(s.codecs.length > 0, "playback continues to its actual codec queries");

    const early = CUT(s, "early").find(row => before.includes(row));
    assert.ok(early, "an early causal cut exists while the production progress reply is still pending");
    assert.equal(early.originAt, 100);
    assert.equal(before.filter(row => row.event === "opening-cut" && ["first-progress", "plan"].includes(row.kind)).length, 0);
    const firstDispatch = CUT(s, "first-dispatch").find(row => row.scope.action === early.scope.action);
    assert.ok(firstDispatch?.request && firstDispatch.sequence > early.sequence);
    const first = CUT(s, "first-progress").at(-1);
    const accepted = CUT(s, "plan").at(-1);
    assert.equal(first?.at, 300);
    assert.equal(first.request, firstStats.scope?.request);
    assert.equal(accepted?.at, 400);
    assert.equal(accepted.request, askedPlan.scope?.request);
    for (const [cut, request] of [[first, firstStats], [accepted, askedPlan]]) {
      const expected = request.scope;
      const { request: _request, ...scope } = expected;
      assert.deepEqual(cut.scope, scope);
      assert.ok(s.opening("opening-witness").some(row => row.sequence < cut.sequence &&
        ["receipt", "adopt", "accept"].includes(row.phase) && row.request === cut.request &&
        row.scope?.action === cut.scope.action), "the cut has exact current returned evidence");
    }
    assert.ok(early.sequence < first.sequence && first.sequence < accepted.sequence);
    assert.ok(s.opening("opening-state", "A15").some(row => row.sequence <= accepted.sequence &&
      ["unknown", "not-released", "blocked"].includes(row.state)), "the plan cut cannot assume a later codec verdict");
    assert.ok(!OP(s, "A15", "end").some(row => row.sequence <= accepted.sequence));
    assert.ok(!s.opening("opening-work", "W3").some(row => row.activeMs !== undefined), "peer count is not an active-service rate");
  });

const BROWSER_ATOMS = [
  "A0.0", "A0.1", "A0.2", "A1", "A2.1", "A2.2.1", "A2.2.2", "A2.2.3", "A2.2.4", "A2.2.5", "A2.2m", "A2.2c",
  "A2.3", "A2.4.1", "A2.4.2", "A2.4.3", "A2.4.4", "A2.4.5", "A3", "A4", "A6", "A9", "A15"
];
const LOCAL_INPUT_ATOMS = ["A0.1", "A0.2", "A1"];
const HELD_CONNECTION_ATOMS = ["A2.1", "A2.2.1", "A2.2.2", "A2.2.3", "A2.2.4", "A2.2.5", "A2.2m", "A2.2c", "A2.3"];
const UNUSED_LOCAL_BRANCH_ATOMS = ["A0.0", "A2.4.1", "A2.4.2", "A2.4.3", "A2.4.4", "A2.4.5"];

async function pairedCuts(t) {
  const contents = deferred(), stats = deferred(), plan = deferred(), planHeadersSent = deferred();
  const fileList = files(true);
  fileList.files[1].name = "second.720p.mp4";
  const packed = PACK.replace("10:second.mp4", "15:second.720p.mp4");
  const s = await scene(t, { wire: true, request: (_item, u) => {
    if (u.pathname === FILES_PATH) return contents.promise;
    if (u.pathname === STATS_PATH) return stats.promise;
    if (u.pathname === PLAN_PATH) return {
      status: 200, rawBody: async () => {
        planHeadersSent.resolve();
        return JSON.stringify(await plan.promise);
      }
    };
    return undefined;
  } });

  s.at(30);
  const media = await openMedia(s);
  s.at(40);
  s.at(50);
  const control = await openControl(s, media, PRIVATE, PUBLIC);
  assert.deepEqual(media.peer.candidates.map(item => item.candidate), [PUBLIC]);
  const gathering = Object.assign(new Event("icecandidate"), { candidate: null });
  media.peer.dispatchEvent(gathering);
  s.at(60);
  control.channel.open();
  s.at(80);
  media.channel.open();
  await s.settle();
  s.at(90);
  s.echo(control.channel);
  await s.request("/api/link-probe");

  const detail = await sourceReady(s, 100, packed);
  assert.equal(detail.meta.files.length, 2);
  assert.equal(detail.torrentBytes.length, packed.length);
  await s.request(FILES_PATH);
  assert.equal(s.requests.some(item => item.path === STATS_PATH), false);
  assert.ok(!s.seen.some(event => event.name === PROXY_EVENTS.MEASURED));
  const beforeProgress = s.records.slice();

  s.at(180);
  contents.resolve(json(fileList));
  await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
  assert.ok(!s.requests.some(item => item.path === PLAN_PATH));
  s.at(240);
  s.dispatch(PLAYER_EVENTS.SELECT_MEDIA_FILE, { fileIndex: 1 });
  const firstStats = await s.request(STATS_PATH);
  const askedPlan = await s.request(PLAN_PATH);
  await planHeadersSent.promise;
  assert.equal(askedPlan.body.fileIndex, 1);
  assert.equal(askedPlan.body.waitForReady, true);
  assert.equal(s.requests.find(item => item.path === "/api/proxy-clients/can-serve")?.body.mediaInfo.height, 720);
  assert.equal(s.codecs.length, 0);
  assert.equal(CUT(s, "plan").length, 0, "plan headers alone never admit the plan");

  s.at(300);
  stats.resolve(json({ headerBytes: 32, headerDownloadedBytes: 12, numPeers: 2 }));
  await s.event(PROXY_EVENTS.MEASURED);
  s.at(400);
  plan.resolve(PLAN);
  await s.request("/api/transcode-sessions");
  assert.ok(s.codecs.length > 0, "the admitted response does continue to actual codec queries");
  assert.equal(s.sockets.length, 2, "one physical acquisition of media and control suffices");
  assert.equal(control.channel.sent.filter(item => isEvent(item, "link.ping")).length, 1);
  assert.equal(s.requests.filter(item => item.path === "/api/sources").length, 1);
  assert.ok(!s.seen.some(event => event.name === "permission-query"));
  assert.ok(!s.requests.some(item => item.targetAddressSpace === "local"));

  const records = s.records.filter(row => row.version === 2);
  const initial = records.find(row => row.event === "input" && row.phase === "begin" && row.originAt === 100);
  assert.ok(initial, "the accepted local input has its own existing input identity");
  // Check real production marks before importing the shared replay module.
  const early = CUT(s, "early").find(row => beforeProgress.includes(row) && row.originAt === 100);
  assert.ok(early, "production marks the held acquisition at the pre-file early cut before progress can arrive");
  const intent = CUT(s, "intent").find(row => row.originAt === 100);
  assert.ok(intent && initial.sequence <= intent.sequence && intent.sequence <= early.sequence);
  for (const mark of [intent, early]) {
    assert.equal(mark.scope.page, initial.page);
    assert.equal(mark.scope.action, initial.input);
    assert.equal(mark.scope.revision, 0);
    assert.equal(mark.originAt, initial.originAt);
  }
  assert.ok(!beforeProgress.some(row => row.version === 2 && row.event === "action" && row.phase === "begin"),
    "early replay cannot use a frame action that the browser has not created");
  assert.ok(!beforeProgress.some(row => row.event === "opening-cut" && row.kind === "first-progress"));

  const choice = records.find(row => row.event === "input" && row.phase === "begin" &&
    row.kind === "playlist" && row.originAt === 240);
  assert.ok(choice && choice.input !== initial.input);
  const progress = CUT(s, "first-progress").find(row => row.request === firstStats.scope?.request);
  assert.equal(progress?.at, 300);
  const accepted = CUT(s, "plan").find(row => row.request === askedPlan.scope?.request);
  assert.ok(accepted, "production admits a plan only for the actual scoped POST");
  assert.equal(accepted.originAt, 240, "the playlist choice retains its own viewer origin");
  assert.equal(accepted.at, 400);
  const { request: _request, ...planScope } = askedPlan.scope;
  assert.deepEqual(accepted.scope, planScope);
  assert.ok(early.sequence < progress.sequence && progress.sequence < accepted.sequence);
  const frame = records.find(row => row.event === "action" && row.phase === "begin" &&
    row.action === accepted.scope.action && row.page === accepted.scope.page);
  assert.equal(frame?.originAt, choice.originAt);
  for (const input of [initial, choice]) {
    assert.ok(records.some(row => row.sequence < accepted.sequence && row.event === "identity" &&
      row.page === accepted.scope.page && row.action === accepted.scope.action && row.input === input.input),
    "the actual frame links the source input and the distinct accepted choice");
  }
  return { records, initial, intent, early, accepted };
}

function selectorFor(cut, expectedAtomIds = BROWSER_ATOMS) {
  const { page, action, revision } = cut.scope;
  return { page, action, revision, attempt: cut.attempt, kind: cut.kind, sequence: cut.sequence, expectedAtomIds };
}

function assertBrowserCoverage(result, mark, records) {
  assert.deepEqual(result.cut, mark);
  assert.deepEqual(Object.keys(result.rows).sort(), [...BROWSER_ATOMS].sort());
  assert.equal(result.coverage, true, JSON.stringify(result.gaps));
  const prefixBySequence = new Map(records.filter(row =>
    row.incarnation === mark.incarnation && row.sequence <= mark.sequence).map(row => [row.sequence, row]));
  for (const id of BROWSER_ATOMS) {
    const row = result.rows[id];
    assert.ok(row.browserFacts.length, `${mark.kind} ${id} must have scoped browser evidence`);
    const projectedBrowserFacts = [...row.browserFacts, ...row.operations
      .filter(operation => operation.owner === mark.incarnation).flatMap(operation => operation.records)];
    for (const fact of projectedBrowserFacts) {
      assert.equal(fact.producer, "browser");
      assert.deepEqual(fact, prefixBySequence.get(fact.sequence), `${mark.kind} ${id} cannot use hindsight or invented facts`);
    }
  }
}

function sameScope(fact, cut) {
  return fact.scope?.page === cut.scope.page && fact.scope.action === cut.scope.action &&
    fact.scope.revision === cut.scope.revision && fact.scope.consumer === cut.scope.consumer &&
    fact.scope.generation === cut.scope.generation && (!fact.attempt || fact.attempt === cut.attempt);
}

function assertDisposition(row, id, cut, states, reasons) {
  assert.ok(states.includes(row.state) && reasons.includes(row.reason),
    `${cut.kind} ${id} needs a supported branch/blocker, got ${row.state}/${row.reason}`);
  const scoped = row.browserFacts.filter(fact => sameScope(fact, cut));
  assert.ok(scoped.some(fact => fact.event === "opening-state" &&
    (fact.row === id || states.includes("blocked")) && reasons.includes(fact.reason)) ||
    row.browserFacts.some(fact => fact.event === "opening-op" && fact.row === id && fact.mark === "branch-selected" &&
      scoped.some(link => link.event === "opening-link" && link.op === fact.op && link.resource === fact.resource)),
  `${cut.kind} ${id} needs a scoped branch or upstream blocker`);
}

function assertRetained(records, result, mark, id, sourceBeforeSequence) {
  const operations = result.rows[id].operations;
  assert.ok(operations.some(operation => {
    if (operation.owner !== mark.incarnation) return false;
    const samePhysical = fact => fact.incarnation === operation.owner && fact.row === id &&
      fact.op === operation.op && fact.resource === operation.resource;
    const prior = records.find(fact => samePhysical(fact) && fact.event === "opening-op" &&
      fact.sequence < sourceBeforeSequence && (fact.phase === "end" || fact.phase === "milestone"));
    if (!prior || !operation.records.some(fact => fact.sequence === prior.sequence)) return false;
    return result.rows[id].browserFacts.some(fact => fact.row === id && fact.sequence > prior.sequence &&
      fact.resource === operation.resource && sameScope(fact, mark) &&
      (fact.op === operation.op && (fact.event === "opening-link" && ["attach", "retain", "satisfy"].includes(fact.phase) ||
        fact.event === "opening-witness" && fact.phase === "adopt") ||
        (!fact.op || fact.op === operation.op) && fact.event === "opening-state" &&
        ["held", "completed"].includes(fact.state)));
  }), `${mark.kind} ${id} needs actual retained work and a current association to the same physical op/resource`);
}

test("production opening cuts replay all 23 browser-owned rows with original and retained evidence",
  { ...BOUND }, async t => {
    const { records, initial, early, accepted } = await pairedCuts(t);
    const { reconstructOpeningCut } = await import("@torrent-tv/contract/opening-trace-replay.js");
    const earlyView = reconstructOpeningCut(records, selectorFor(early));
    const planView = reconstructOpeningCut(records, selectorFor(accepted));
    const waiting = ["not-released", "blocked", "unknown"];
    const blockedByEarlierWork = ["file-not-chosen", "source-pending", "route-undecided", "dependency-pending", "not-reached",
      "predecessor-pending", "metadata-pending"];
    for (const [result, cut] of [[earlyView, early], [planView, accepted]]) {
      assertBrowserCoverage(result, cut, records);
      for (const id of HELD_CONNECTION_ATOMS) assertRetained(records, result, cut, id, initial.sequence);
      for (const id of UNUSED_LOCAL_BRANCH_ATOMS) {
        assertDisposition(result.rows[id], id, cut, ["inapplicable", "off-path"], ["route-not-used", "not-required"]);
      }
      assertDisposition(result.rows.A15, "A15", cut, waiting, blockedByEarlierWork);
      assert.ok(!result.rows.A15.operations.some(operation =>
        operation.records.some(fact => fact.event === "opening-op" && fact.phase === "end")));
    }
    for (const id of LOCAL_INPUT_ATOMS) {
      assert.ok(earlyView.rows[id].operations.some(operation => operation.records.some(fact =>
        fact.event === "opening-op" && fact.row === id && ["end", "milestone"].includes(fact.phase) &&
        fact.sequence > initial.sequence && fact.sequence <= early.sequence
      )), `early ${id} includes actual local input work`);
      assertRetained(records, planView, accepted, id, early.sequence + 1);
    }
    const hasOperationResult = (row, id) => row.operations.some(operation => operation.records.some(fact =>
      fact.event === "opening-op" && fact.row === id && ["end", "milestone"].includes(fact.phase)
    ));
    for (const id of ["A3", "A4", "A6", "A9"]) {
      if (["A6", "A9"].includes(id) || !hasOperationResult(earlyView.rows[id], id)) {
        assertDisposition(earlyView.rows[id], id, early, waiting, blockedByEarlierWork);
      }
      assert.ok(hasOperationResult(planView.rows[id], id), `plan ${id} includes actually observed work`);
    }
    for (const id of ["A2.2m", "A2.2c"]) {
      assert.ok(!records.some(fact => fact.row === id && fact.event === "opening-op" && fact.phase === "start" &&
        fact.sequence >= initial.sequence && fact.sequence <= accepted.sequence), `using a held channel cannot start ${id} twice`);
    }
    const withoutProxy = reconstructOpeningCut(records, selectorFor(accepted, [...BROWSER_ATOMS, "P3"]));
    assert.deepEqual(withoutProxy.cut, accepted);
    assert.equal(withoutProxy.coverage, false, "an admitted browser reply cannot prove the proxy's plan work");
    assert.ok(withoutProxy.gaps.some(gap => gap.reason === "missing-bracket" && (!gap.row || gap.row === "P3")),
      JSON.stringify(withoutProxy.gaps));
    assert.ok(!withoutProxy.rows.P3.ownerFacts.some(fact => fact.producer === "proxy"));
    for (const id of BROWSER_ATOMS) {
      assert.deepEqual(withoutProxy.rows[id], planView.rows[id], `missing proxy witness cannot change browser row ${id}`);
    }
  });

function withoutEvidence(records, predicate) {
  // Remove only evidence. Close ordinal holes so a gap in stream delivery
  // cannot account for the missing-row/ownership verdict.
  let removed = 0;
  return records.flatMap(fact => {
    if (predicate(fact)) {
      removed += 1;
      return [];
    }
    return [{ ...fact, sequence: fact.sequence - removed }];
  });
}

test("production cut replay reports the applicable candidate row missing from an otherwise continuous prefix",
  { ...BOUND }, async t => {
    const { records, early } = await pairedCuts(t);
    const { reconstructOpeningCut } = await import("@torrent-tv/contract/opening-trace-replay.js");
    const row = "A2.2.4";
    assert.ok(records.some(fact => fact.row === row && fact.event === "opening-op" &&
      fact.mark === "candidate-applied" && fact.sequence < early.sequence));
    const intact = reconstructOpeningCut(records, selectorFor(early));
    assertBrowserCoverage(intact, early, records);
    const reduced = withoutEvidence(records, fact => fact.row === row);
    const marker = reduced.find(fact => fact.event === "opening-cut" && fact.kind === "early" &&
      fact.scope.action === early.scope.action);
    assert.ok(marker && marker.sequence < early.sequence);
    const incomplete = reconstructOpeningCut(reduced, selectorFor(marker));
    assert.deepEqual(incomplete.cut, marker, "removing evidence does not remove the genuine cut");
    assert.equal(incomplete.coverage, false);
    assert.ok(incomplete.gaps.some(gap => gap.row === row), JSON.stringify(incomplete.gaps));
    for (const id of BROWSER_ATOMS.filter(id => id !== row)) {
      assert.equal(incomplete.rows[id].state, intact.rows[id].state, `missing candidate cannot erase ${id}`);
    }
  });

test("production cut replay rejects a provisional marker without its exact accepted input origin",
  { ...BOUND }, async t => {
    const { records, initial, intent, early } = await pairedCuts(t);
    const { reconstructOpeningCut } = await import("@torrent-tv/contract/opening-trace-replay.js");
    assert.deepEqual(reconstructOpeningCut(records, selectorFor(intent)).cut, intent);
    for (const change of [
      { page: "other-page" }, { input: "other-input" }, { originAt: initial.originAt - 1 }
    ]) {
      const changed = records.map(fact => fact === initial ? { ...fact, ...change } : fact);
      const result = reconstructOpeningCut(changed, selectorFor(early));
      assert.ok(!result.cut || !result.coverage, `provisional cut cannot borrow ${Object.keys(change).join()} evidence`);
    }
    const wrongRevision = { ...early, scope: { ...early.scope, revision: 1 } };
    const revised = reconstructOpeningCut(records.map(fact => fact === early ? wrongRevision : fact), selectorFor(wrongRevision));
    assert.ok(!revised.cut || !revised.coverage, "a provisional input cannot authorize a revised frame action");
    const withoutInput = withoutEvidence(records, fact => fact.event === "input" && fact.input === initial.input);
    const marker = withoutInput.find(fact => fact.event === "opening-cut" && fact.kind === "early" &&
      fact.scope.action === early.scope.action);
    assert.ok(marker);
    const fabricated = reconstructOpeningCut(withoutInput, selectorFor(marker));
    assert.ok(!fabricated.cut || !fabricated.coverage, "a lookalike cut alone is not an accepted source input");
  });

test("a late plan body after reset is not an admitted plan or native load",
  { ...BOUND }, async t => {
    const old = deferred(), bodyRead = deferred();
    const s = await scene(t, { autoConnect: true, request: (_item, u) => {
      if (u.pathname === PLAN_PATH) return { ok: true, status: 200, json: () => { bodyRead.resolve(); return old.promise; } };
      return undefined;
    } });
    await sourceReady(s, 100);
    const asked = await s.request(PLAN_PATH);
    await bodyRead.promise;
    s.at(200);
    s.reset();
    s.at(300);
    old.resolve(PLAN);
    await s.settle();
    assert.equal(s.requests.filter(row => row.path === "/api/transcode-sessions").length, 0);
    assert.equal(s.media.length, 0);
    assert.equal(s.codecs.length, 0);

    const rejected = s.opening("opening-witness", "A12").find(row => row.phase === "reject" && row.request === asked.scope?.request);
    assert.ok(rejected, "the current plan producer marks the late body as rejected instead of adopting it");
    assert.equal(rejected.reason, "stale-result");
    assert.equal(rejected.at, 300);
    assert.ok(!CUT(s, "plan").some(cut => cut.request === asked.scope?.request));
  });

async function branch(t, { kind, enabled, success, wire = false }) {
  const waitOutput = deferred();
  const s = await scene(t, { enabled, http: kind === "http", autoConnect: true, wire,
    request: (_item, u) => u.pathname === "/api/transcode-sessions" ? waitOutput.promise : undefined });
  await sourceReady(s, 100, kind === "webseed" ? WEBSEED : SINGLE);
  // A question of the page to a store arms a timer. When it is asked depends on the speed of the run, not on the
  // trace: each exchange ends here before the clock moves and before the timers are read.
  await s.exchanged();
  if (kind !== "webrtc") {
    await s.mediaLoad(kind === "webseed" ? SEED : DIRECT);
    s.at(190);
    s.video.finish(success);
  }
  if (success) await s.event(LOADING_EVENTS.PLAYBACK_READY);
  else await s.request("/api/transcode-sessions");
  await s.exchanged();
  // Distinct page runs have their own pre-existing report namespaces.
  // Alpha-rename those opaque epochs without losing equality relationships.
  const epochs = new Map();
  const product = s.requests.map(({ path, origin, proxy, method, body, at }) => [path, origin, proxy, method,
    body && Object.fromEntries(Object.entries(body).map(([key, value]) => {
      if (!["appendEpoch", "captureEpoch"].includes(key) || typeof value !== "string") return [key, value];
      if (!epochs.has(value)) epochs.set(value, epochs.size);
      return [key, epochs.get(value)];
    })), at]);
  const playback = s.seen.filter(row =>
    [LOADING_EVENTS.FILE_CHOSEN, LOADING_EVENTS.PLAYBACK_READY, "activeFile"].includes(row.name));
  const result = { product, playback, media: [...s.media], records: s.records.slice(),
    traceClockReads: s.traceClockReads.slice(), scopedRequests: s.requests.filter(row => row.scope).length,
    openingHeaders: s.requests.map(row => [row.path, row.origin, row.generationHeader]), timerArms: s.timerArms.slice(), output: s.requests.find(row => row.path === "/api/transcode-sessions"), scope: s.requests.find(row => row.path === PLAN_PATH)?.scope };
  await s.dispose();
  return result;
}

test("HTTP direct success uses actual native readiness without an HLS fallback",
  { ...BOUND }, async t => {
    const on = await branch(t, { kind: "http", enabled: true, success: true });
    assert.deepEqual(on.media, [["load", DIRECT]]);
    assert.equal(on.output, undefined);
    const native = on.records.filter(row => row.event === "opening-op" && row.row === "A17" && row.phase === "end");
    assert.deepEqual(native.map(row => [row.outcome, row.at]), [["success", 190]],
      "native readiness is the successful HTTP branch's terminal observation");
    assert.equal(on.records.filter(row => row.event === "opening-cut" && row.kind === "plan").length, 1);
  });

test("HTTP native failure and HLS fallback keep the same requests, decisions and waits with tracing on",
  { ...BOUND }, async t => {
    const off = await branch(t, { kind: "http", enabled: false, success: false });
    const on = await branch(t, { kind: "http", enabled: true, success: false });
    assert.deepEqual(on.media, off.media);
    assert.deepEqual(on.product, off.product);
    assert.deepEqual(on.playback, off.playback);
    assert.deepEqual(on.media, [["load", DIRECT]]);
    assert.equal(on.output?.body.transcodeAudio, false);
    assert.equal(on.output?.body.transcodeVideo, false);
    const native = on.records.filter(row => row.event === "opening-op" && row.row === "A17" && row.phase === "end");
    assert.deepEqual(native.map(row => [row.outcome, row.at]), [["failed", 190]],
      "native unsupported result is observed as failure rather than success or an assumed Webseed");
    assert.ok(!on.records.some(row => row.event === "opening-cut" && row.kind === "no-plan"));
    assert.ok(!off.records.some(row => row.event?.startsWith("opening-")), "trace-off emits no opening observations");
  });

test("WebRTC does not try the native HTTP media URL after a valid direct recommendation",
  { ...BOUND }, async t => {
    const on = await branch(t, { kind: "webrtc", enabled: true, success: false });
    assert.deepEqual(on.media, []);
    assert.ok(on.output);
    const direct = on.records.filter(row => row.row === "A17" && row.event === "opening-state");
    assert.ok(direct.some(row => ["off-path", "inapplicable"].includes(row.state)),
      "WebRTC's fake URL is explicitly outside the native HTTP path");
    assert.ok(!on.records.some(row => row.row === "A17" && row.event === "opening-op" && row.phase === "start"));
  });

test("Webseed uses its separate native probe and the existing unsupported-media fallback",
  { ...BOUND }, async t => {
    const on = await branch(t, { kind: "webseed", enabled: true, success: false });
    assert.deepEqual(on.media, [["load", SEED], ["play", SEED]]);
    assert.ok(on.product.some(([path, origin, , method]) => path === "/fixture.mp4" && origin === "https://seed.invalid" && method === "HEAD"));
    assert.ok(on.output);
    assert.equal(on.scope, undefined, "this Webseed fallback did not run the HTTP direct plan probe");
    const observed = on.records.filter(row => row.row === "Webseed" && row.event === "opening-op");
    assert.ok(observed.length, "the actual distinct Webseed probe and native failure are observed by their owner");
    assert.ok(observed.some(row => row.phase === "end" && row.outcome === "failed" && row.at === 190));
    assert.ok(!on.records.some(row => row.row === "A17" && row.event === "opening-op" && row.phase === "start"));
    assert.ok(!on.records.some(row => row.event === "opening-cut" && row.kind === "no-plan"),
      "only successful direct playback can prove a no-plan cut");
  });

test("a real capacity refusal changes the attempt and route without changing the viewer's original input",
  BOUND, async t => {
    const s = await scene(t, { autoConnect: true, wire: true,
      route: ({ body }) => body.tried?.length ? "proxy-b" : "proxy-a",
      request: (item, u) => u.pathname === "/api/sources" && item.proxy === "proxy-a"
        ? problemResponse(409, "no-capacity", { reason: "capacity-refused" })
        : u.pathname === FILES_PATH ? json(files(true)) : undefined });
    await sourceReady(s, 100, PACK);
    await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
    const acquisition = s.requests.filter(row => row.path === "/api/proxy-clients/choose" && row.body.waitForConnection);
    assert.deepEqual(acquisition.map(row => row.body.tried ?? []), [[], [{ id: "proxy-a", error: "no-capacity" }]]);
    const [refusal, adoption] = s.requests.filter(row => row.path === "/api/sources");
    assert.deepEqual([refusal.proxy, adoption.proxy], ["proxy-a", "proxy-b"]);
    const { op } = s.opening("opening-witness", "A4").find(row => row.phase === "send" && row.request === refusal.scope?.request);
    assert.deepEqual(s.records.filter(row => row.op === op && row.outcome).map(row => [row.outcome, row.reason]), [["failed", "capacity-refused"]],
      "the refused registration ends with its reason");

    const retried = s.opening("opening-retry", "A16");
    const dispatch = retried.find(row => row.phase === "dispatch");
    assert.ok(dispatch && hasReason(s, "A16", "capacity-refused"), "actual refusal produces a reasoned new dispatch");
    assert.ok(retried.every(row => row.dueAt === undefined), "a refusal/reassignment is not a timer wait");
    const old = retried.find(row => row.attempt && row.attempt !== dispatch.attempt);
    assert.ok(old, "the attempted new route and the refused route are distinct attempts");
    assert.equal(refusal.scope?.action, adoption.scope?.action);
    assert.equal(CUT(s, "intent").filter(row => row.originAt === 100).length, 1);
    assert.ok(!s.opening("opening-witness", "A4").some(row => row.phase === "adopt" && row.request === refusal.scope?.request));
  });

test("the browser binds answers and candidate outcomes to the offer they belong to",
  { ...BOUND }, async t => {
    const s = await scene(t, { request: (_item, u) => u.pathname === FILES_PATH ? json(files(true)) : undefined });
    s.at(50);
    const media = await openMedia(s);
    s.at(100);
    await sourceReady(s, 100, PACK);
    await s.settle();
    s.at(120);
    media.socket.answers("private-media-answer", [candidateOf(PRIVATE), candidateOf(PUBLIC)]);
    await s.settle();
    assert.deepEqual(media.peer.candidates.map(item => item.candidate), [PUBLIC]);
    s.at(130);
    media.socket.answers("private-media-answer", [candidateOf(PRIVATE), candidateOf(PUBLIC), candidateOf(PUBLIC, "1")]);
    await s.settle();
    assert.deepEqual(media.peer.candidates.map(item => item.sdpMid), ["0", "1"]);
    const controlSocket = s.sockets.at(-1);
    const control = s.peers.at(-1);
    const [mediaOffer] = media.socket.offers, [controlOffer] = controlSocket.offers;
    controlSocket.answers("private-crossed-answer", [], mediaOffer.id);
    await s.settle();
    assert.equal(control.remote, undefined);
    s.at(140);
    controlSocket.answers("private-control-answer");
    await s.settle();
    assert.equal(control.remote.sdp, "private-control-answer");
    s.at(160);
    media.channel.open();
    control.channels[0].open();
    await s.settle();
    s.echo(control.channels[0]);
    await s.event(LOADING_EVENTS.FILE_CHOICE_READY);

    const signals = s.opening("opening-witness", "Signal").filter(row => row.phase === "signal-accept");
    assert.deepEqual(signals.map(row => [row.link, row.at]), [[mediaOffer.id, 120], [controlOffer.id, 140]],
      "only the answer to a peer's own offer becomes a witness edge, named by that offer's id");
    assert.notEqual(signals[0].peer, signals[1].peer, "media and control remain separate physical peers");
    for (const packet of [mediaOffer, controlOffer]) {
      assert.equal(packet.openingTrace, true);
      assert.ok(!["page", "scope", "action", "openingTraceId"].some(key => Object.hasOwn(packet, key)));
    }
    assert.deepEqual(OP(s, "A2.2.4").filter(row => ["candidate-filtered", "candidate-applied"].includes(row.mark))
      .map(row => [row.mark, row.at]), [["candidate-filtered", 120], ["candidate-applied", 120], ["candidate-applied", 130]]);
    const serialized = JSON.stringify(s.records.filter(row => row.event?.startsWith("opening-")));
    for (const privateValue of [PUBLIC, PRIVATE, "private-media-answer", "private-control-answer", "private-crossed-answer"]) {
      assert.ok(!serialized.includes(privateValue));
    }
  });

test("the existing client logger delivers the production early cut without raw input or request identity",
  { ...BOUND }, async t => {
    const s = await scene(t, { autoConnect: true, realSink: true,
      request: (_item, u) => u.pathname === FILES_PATH ? deferred().promise : undefined });
    await sourceReady(s, 100);
    await s.request(FILES_PATH);
    const beforeFlush = s.now();
    s.flush();
    // flush enqueues its existing FIFO batches synchronously; fetch is dispatched
    // in microtasks. One event-loop turn observes all of them without advancing
    // the fake clock or waiting for a production timer.
    await s.settle();
    const batches = s.requests.filter(item => item.path.split("?")[0] === "/api/client-logs");
    assert.ok(batches.length > 0 && batches.length <= 128, "the fixture emits a bounded batch prefix");
    assert.equal(s.now(), beforeFlush, "delivery adds no production wait");
    assert.deepEqual(batches.map(batch => batch.body.seq), batches.map((_, index) => index + 1),
      "the existing FIFO batches are inspected in sequence");
    for (const batch of batches) {
      assert.ok(batch.body.lines.length > 0 && batch.body.lines.length <= 50, "existing line cap");
      assert.ok(new TextEncoder().encode(JSON.stringify(batch.body)).length <= 65536, "existing byte cap");
    }
    const trace = batches.flatMap(batch => batch.body.lines).filter(line => line.msg.startsWith("[wait-trace] "))
      .map(line => JSON.parse(line.msg.slice("[wait-trace] ".length)));
    const early = trace.find(row => row.event === "opening-cut" && row.kind === "early" && row.originAt === 100);
    assert.ok(early,
      "the typed production early cut survives the existing browser log validator and forwarding lane");
    const received = trace.filter(row => row.version === 2 && row.incarnation === early.incarnation);
    assert.equal(received[0]?.event, "stream", "the cut's own stream reaches the production log sink");
    assert.equal(received[0]?.phase, "begin");
    assert.ok(received.every((row, index) => index === 0 || received[index - 1].sequence < row.sequence),
      "flattened log receipts preserve the producer's increasing insertion sequence across existing batch boundaries");
    const serialized = JSON.stringify(trace.filter(row => row.event?.startsWith("opening-")));
    for (const value of ["fixture.torrent", "private-source", "private-answer", "192.168.10.20"]) {
      assert.ok(!serialized.includes(value), "no private source, file, signal or address enters typed evidence");
    }
  });

test("successful Webseed native readiness proves a no-plan cut, not an admitted proxy plan",
  { ...BOUND }, async t => {
    const on = await branch(t, { kind: "webseed", enabled: true, success: true });
    assert.deepEqual(on.media, [["load", SEED], ["play", SEED]]);
    assert.equal(on.output, undefined);
    assert.ok(on.product.every(([path]) => path !== PLAN_PATH));
    const cuts = on.records.filter(row => row.event === "opening-cut" && row.kind === "no-plan");
    assert.deepEqual(cuts.map(row => [row.originAt, row.at]), [[100, 190]],
      "the actual successful Webseed branch, not its probe response, proves no-plan");
    const [cut] = cuts;
    const native = on.records.find(row => row.event === "opening-op" && row.row === "Webseed" && row.phase === "end" &&
      row.outcome === "success" && row.at === 190 && row.incarnation === cut.incarnation && row.sequence < cut.sequence);
    assert.ok(native, "actual native readiness ends the local Webseed operation successfully before the cut");
    assert.ok(cut.link && cut.attempt);
    const adopt = on.records.find(row => row.event === "opening-witness" && row.row === "Webseed" && row.phase === "adopt" &&
      row.op === native.op && row.resource === native.resource && row.attempt === cut.attempt && row.link === cut.link &&
      row.at === 190 && row.incarnation === cut.incarnation && row.sequence < cut.sequence);
    assert.ok(adopt, "the exact locally adopted Webseed success, not another operation or attempt, proves no-plan");
    assert.ok(!on.records.some(row => row.event === "opening-cut" && row.kind === "plan"));
  });

for (const cancel of [false, true]) {
  const meaning = cancel ? "cannot dispatch the cancelled replacement" : "dispatches only when the replacement really sends";
  test(`an A16 refusal wakes the same retry that ${meaning}`, BOUND, async t => {
    const refusal = deferred();
    const s = await scene(t, { wire: true,
      route: ({ body }) => body.tried?.length ? "proxy-b" : "proxy-a",
      request: (item, u) => {
        if (u.pathname === "/api/sources" && item.proxy === "proxy-a") return refusal.promise;
        if (u.pathname === FILES_PATH) return json(files(true));
        return undefined;
      } });
    const first = await openMedia(s);
    const firstControl = await openControl(s, first);
    first.channel.open();
    firstControl.channel.open();
    await s.settle();
    s.echo(firstControl.channel);
    await sourceReady(s, 100, PACK);
    const original = await s.request("/api/sources");
    assert.equal(original.proxy, "proxy-a");

    s.at(200);
    refusal.resolve(problemResponse(409, "no-capacity", { reason: "capacity-refused" }));
    const replacement = await openMedia(s);
    assert.notEqual(replacement.peer, first.peer);
    assert.equal(replacement.socket.offer?.proxyId, "proxy-b");
    const replacementControl = await openControl(s, replacement);
    const waiting = s.opening("opening-retry", "A16").slice();
    assert.equal(s.requests.filter(row => row.path === "/api/sources").length, 1);

    if (cancel) {
      s.at(300);
      s.reset();
      await s.settle();
    }
    s.at(500);
    replacement.channel.open();
    replacementControl.channel.open();
    await s.settle();
    let successor;
    if (cancel) {
      assert.equal(s.requests.filter(row => row.path === "/api/sources").length, 1);
      assert.equal(s.seen.filter(event => event.name === LOADING_EVENTS.FILE_CHOICE_READY).length, 0);
    } else {
      s.echo(replacementControl.channel);
      successor = await s.request("/api/sources", 1);
      await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
      assert.deepEqual([successor.proxy, successor.at], ["proxy-b", 500]);
      assert.equal(successor.scope?.action, original.scope?.action);
    }

    const wake = waiting.find(row => row.phase === "wake" && row.reason === "capacity-refused");
    assert.equal(wake?.at, 200, "the validated capacity refusal, not a timer or the eventual connect, wakes the recorded retry");
    assert.ok(wake.op && wake.resource && wake.attempt);
    const events = s.opening("opening-retry", "A16");
    const sameRetry = events.filter(row => row.op === wake.op && row.resource === wake.resource);
    assert.ok(events.every(row => row.dueAt === undefined && row.delayMs === undefined),
      "this actual refusal has no scheduled deadline");
    assert.equal(waiting.some(row => row.phase === "dispatch"), false, "an unopened replacement has dispatched nothing");
    if (cancel) {
      assert.equal(events.some(row => row.phase === "dispatch"), false);
    } else {
      const dispatched = sameRetry.filter(row => row.phase === "dispatch");
      assert.deepEqual(dispatched.map(row => row.at), [500]);
      assert.ok(dispatched[0].sequence > wake.sequence, "dispatch belongs to the retry woken by the real refusal");
      const [old, current] = [original, successor].map(request => s.opening("opening-witness", "A4")
        .find(row => row.phase === "send" && row.request === request.scope?.request));
      assert.ok(old?.attempt && current?.attempt && old.attempt !== current.attempt,
        "actual registration on the successor uses a fresh attempt");
      assert.equal(dispatched[0].attempt, current.attempt, "retry dispatch belongs to the actual successor attempt");
      assert.ok(successor.legacyScope?.request);
      assert.equal(successor.scope?.request, successor.legacyScope.request);
      assert.equal(dispatched[0].request, successor.legacyScope.request,
        "retry dispatch uses the exact successful successor's native request identity");
    }
  });
}

test("actual Webseed no-plan replay proves the exact bypass and rejects a different branch locator",
  { ...BOUND }, async t => {
    const on = await branch(t, { kind: "webseed", enabled: true, success: true, wire: true });
    assert.deepEqual(on.media, [["load", SEED], ["play", SEED]]);
    assert.ok(on.product.some(([path, origin, , method]) => path === "/fixture.mp4" && origin === "https://seed.invalid" && method === "HEAD"));
    assert.ok(on.product.some(([path]) => path === "/api/sources"));
    assert.ok(on.product.some(([path]) => path.startsWith(`${FILES_PATH}?`)));
    assert.ok(on.product.every(([path]) => path !== PLAN_PATH));
    assert.equal(on.output, undefined);

    const cut = on.records.find(row => row.event === "opening-cut" && row.kind === "no-plan");
    assert.ok(cut, "native readiness at the real Webseed branch emitted its no-plan cut");
    assert.deepEqual([cut.originAt, cut.at], [100, 190]);
    assert.ok(cut.link && cut.attempt);
    const adopt = on.records.find(row => row.event === "opening-witness" && row.row === "Webseed" && row.phase === "adopt" &&
      row.incarnation === cut.incarnation && row.link === cut.link && row.attempt === cut.attempt &&
      row.at === cut.at && row.sequence < cut.sequence && sameScope(row, cut));
    assert.ok(adopt?.op && adopt.resource, "the current cut locates the adopted native direct operation");
    const success = on.records.find(row => row.event === "opening-op" && row.row === adopt.row && row.phase === "end" &&
      row.incarnation === adopt.incarnation && row.op === adopt.op && row.resource === adopt.resource &&
      row.outcome === "success" && row.at === cut.at && row.sequence < cut.sequence);
    assert.ok(success, "the adopted native direct operation really succeeded at readiness");
    assert.ok(on.records.some(row => row.event === "opening-op" && row.row === "Webseed" && row.phase === "end" &&
      row.incarnation === cut.incarnation && row.op !== success.op && row.outcome === "success" &&
      row.at < success.at && row.sequence < success.sequence),
    "the earlier successful Webseed HEAD probe retains its separate operation");
    const bypassed = ["A9", "A15", "P2", "P3", "P4", "P4.1", "P5", "X1"];
    const { reconstructOpeningCut } = await import("@torrent-tv/contract/opening-trace-replay.js");
    const selector = selectorFor(cut, bypassed);
    const intact = reconstructOpeningCut(on.records, selector);
    assert.deepEqual(intact.cut, cut);
    assert.equal(intact.coverage, true, JSON.stringify(intact.gaps));
    for (const id of bypassed) {
      assert.ok(["off-path", "inapplicable"].includes(intact.rows[id].state), `${id} is not a pending plan requirement`);
      assert.ok(intact.rows[id].reason, `${id} requires a named bypass reason`);
      assert.ok(intact.rows[id].operations.every(op => op.owner === cut.incarnation), `${id} cannot invent remote work`);
    }

    for (const changed of [
      on.records.map(row => row === cut ? { ...cut, link: "different-direct-locator" } : row),
      on.records.map(row => row === adopt ? { ...adopt, row: "A17" } : row),
      on.records.map(row => row === adopt ? { ...adopt, op: "different-direct-op" } : row)
    ]) {
      const falseProof = reconstructOpeningCut(changed, selector);
      assert.ok(!falseProof.cut || !falseProof.coverage, "a different locator or witness row cannot justify the bypass");
    }
  });

test("an adopted local Webseed operation cannot fabricate a typed prediction owner", { ...BOUND }, async t => {
  const s = await scene(t, { autoConnect: true, wire: true });
  await sourceReady(s, 100, WEBSEED);
  await s.exchanged();
  await s.mediaLoad(SEED);
  s.at(190);
  s.video.finish(true);
  await s.event(LOADING_EVENTS.PLAYBACK_READY);
  await s.exchanged();
  const local = CUT(s, "no-plan").at(-1);
  assert.ok(local, "the real local Webseed route reached its no-plan cut");
  const adopt = s.opening("opening-witness", "Webseed").find(row => row.phase === "adopt" && row.link === local.link && sameScope(row, local));
  assert.ok(adopt && adopt.sequence < local.sequence);
  const exact = row => row?.action === local.scope.action && row?.revision === local.scope.revision;
  assert.ok(!s.records.some(row => row.event === "identity" && row.request && exact(row)),
    "the exact Webseed revision did not send a typed proxy request");
  assert.ok(!s.opening("opening-witness").some(row => row.phase === "send" && exact(row.scope)));
  s.at(200);
  // Synthetic application-event input to real Loading, not a native Player callback.
  s.dispatch(PLAYER_EVENTS.PLAY_PERMISSION, { scope: { id: local.scope.action, revision: local.scope.revision },
    state: "external", reason: "viewer-paused", at: 200 });
  const publication = s.seen.findLast(row => row.name === PLAYER_EVENTS.FRAME_ENDPOINT &&
    row.detail.action.id === local.scope.action && row.detail.action.revision === local.scope.revision)?.detail;
  assert.equal(publication?.state, "external");
  s.at(210);
  s.video.dispatchEvent(new Event("ended"));
  assert.ok(s.records.some(row => row.event === "action" && row.phase === "end" && exact(row) && row.outcome === "no-frame"));
  const cut = s.records.find(row => row.event === "prediction-cut" && row.phase === "begin" && exact(row.scope) &&
    row.forecastRevision === publication.forecastRevision);
  assert.ok(cut, "the changed local endpoint must publish a prediction-cut begin for its exact revision");
  assert.deepEqual(cut.scope, { page: cut.incarnation, action: local.scope.action, revision: local.scope.revision });
  const { replayForecastPredictions } = await import("@torrent-tv/contract/envelope.js");
  const replay = replayForecastPredictions(s.records.filter(row => row.version === 2), { owner: cut.incarnation, cut: cut.cut });
  assert.equal(replay.cuts.length, 1);
  assert.equal(replay.cuts[0].completeness, "complete");
  assert.deepEqual([replay.cuts[0].disposition, replay.cuts[0].frame], ["no-frame", null]);
  assert.ok(!replay.actuals.some(({ key }) => key[0] === "frame"), "the selected cut has no canonical frame execution");
});

function assertFailedBodyRetired(s, request, rows, at) {
  assert.ok(request.scope?.request, "the failed body has its original real request locator");
  for (const row of rows) {
    const exact = record => record.row === row && record.request === request.scope.request &&
      record.scope?.page === request.scope.page && record.scope?.action === request.scope.action &&
      record.scope?.revision === request.scope.revision && record.scope?.consumer === request.scope.consumer &&
      record.scope?.generation === request.scope.generation;
    const witnesses = s.opening("opening-witness", row);
    const associated = [...witnesses.filter(record => ["reject", "send"].includes(record.phase)),
      ...s.opening("opening-link", row).filter(record => record.phase === "attach")]
      .find(record => exact(record) && record.op && record.resource);
    assert.ok(associated?.op && associated.resource, `${row} identifies the exact operation whose body was rejected`);
    const endings = OP(s, row).filter(record => ["end", "discard"].includes(record.phase) &&
      record.op === associated.op && record.resource === associated.resource);
    assert.deepEqual(endings.map(record => record.at), [at],
      `${row} retires the exact pending operation once, at body rejection, not at successful headers`);
    assert.ok(endings[0].outcome === "failed" ||
      endings[0].phase === "discard" && endings[0].reason === "invalid-result",
    `${row} cannot claim transport success as semantic success`);
    assert.equal(witnesses.some(record => exact(record) && record.phase === "adopt"), false);
  }
  assert.equal(CUT(s, "plan").some(cut => cut.request === request.scope.request), false);
  assert.equal(CUT(s, "first-progress").some(cut => cut.request === request.scope.request), false);
}

for (const failure of [
  { path: "/api/sources", label: "registration", rows: ["A4"], body: '{"playbackMapVersion":1}', semantic: true },
  { path: "/api/sources", label: "registration JSON decode", rows: ["A4"], body: "privateRegDecode" },
  { path: PLAN_PATH, label: "plan", rows: ["A12", "PlanWait"], body: "privateMalformedPlan" }
]) {
  test(`a malformed ${failure.label} body retires the exact diagnostic operation before a valid next opening`,
    { ...BOUND }, async t => {
      const bad = deferred(), headers = deferred(), next = deferred();
      let count = 0;
      const s = await scene(t, { autoConnect: true, wire: true, expectedFailure: true, request: (_item, u) => {
        if (u.pathname === failure.path && ++count === 1) {
          return { status: 200, rawBody: () => { headers.resolve(); return bad.promise; } };
        }
        if (u.pathname === "/api/transcode-sessions") return next.promise;
        return undefined;
      } });
      await sourceReady(s, 100);
      const rejected = await s.request(failure.path);
      await headers.promise;
      assert.deepEqual(s.failures, []);
      assert.equal(s.requests.filter(record => record.path === "/api/transcode-sessions").length, 0);
      s.at(300);
      bad.resolve(failure.body);
      await s.event(LOADING_EVENTS.PLAYBACK_FAILED);
      const ordinary = s.logs.find(args => args[0] === "[torrent-tv] playback failed:")?.[2];
      if (failure.semantic) {
        assert.equal(ordinary?.message, "Proxy did not return sourceKey.");
      } else {
        assert.ok(ordinary instanceof SyntaxError, "the real DataChannelResponse JSON parser reports the original syntax error");
        assert.ok(ordinary.message.includes(failure.body), "the normal log still sees the original error");
      }
      assert.equal(s.requests.filter(record => record.path === "/api/transcode-sessions").length, 0);
      const afterFailure = s.records.slice();

      s.at(400);
      s.reset();
      await s.settle();
      await sourceReady(s, 500);
      const recovered = await s.request(failure.path, 1);
      await s.request("/api/transcode-sessions");
      assert.equal(recovered.at, 500);
      assert.equal(s.failures.length, 1, "the next valid opening keeps the ordinary product path");

      assertFailedBodyRetired(s, rejected, failure.rows, 300);
      for (const row of failure.rows) {
        assert.ok(afterFailure.some(record => record.row === row && ["end", "discard"].includes(record.phase) &&
          (record.outcome === "failed" || record.reason === "invalid-result")),
        `${row} must retire before the next opening performs any cleanup`);
      }
      if (!failure.semantic) {
        assert.ok(!JSON.stringify(s.records.filter(row => row.event?.startsWith("opening-"))).includes(failure.body));
      }
      assert.notEqual(recovered.scope?.action, rejected.scope?.action);
    });
}

test("a malformed stats body retires the exact read while the existing next poll still publishes valid stats",
  { ...BOUND }, async t => {
    const body = deferred(), header = deferred(), plan = deferred();
    let polls = 0;
    const s = await scene(t, { autoConnect: true, wire: true, request: (_item, u) => {
      if (u.pathname === PLAN_PATH) return plan.promise;
      if (u.pathname === STATS_PATH) {
        if (++polls === 1) return { status: 200, rawBody: () => { header.resolve(); return body.promise; } };
        return json({ headerBytes: 32, headerDownloadedBytes: 12, numPeers: 2 });
      }
      return undefined;
    } });
    await sourceReady(s, 100);
    const rejected = await s.request(STATS_PATH);
    await s.request(PLAN_PATH);
    await header.promise;
    s.at(300);
    body.resolve("privateMalformedStats");
    await s.settle();
    assert.equal(s.seen.filter(event => event.name === PROXY_EVENTS.MEASURED).length, 0);
    const warning = s.logs.find(([line]) => typeof line === "string" &&
      line.startsWith("[torrent-tv] the source's metadata could not be read:"))?.[0];
    assert.match(warning, /not valid JSON|Unexpected token/, "the ordinary poll reports the original decode failure");
    const scheduled = s.timer(300, 2_000);
    assert.ok(scheduled, "the existing next stats poll is still scheduled from the real failure");
    const afterFailure = s.records.slice();
    s.at(2_300);
    s.fire(scheduled);
    const successor = await s.request(STATS_PATH, 1);
    const measured = await s.event(PROXY_EVENTS.MEASURED);
    assert.deepEqual([successor.at, measured.at, measured.detail.downloadStats.headerDownloadedBytes], [2_300, 2_300, 12]);
    assert.deepEqual(s.failures, []);

    assertFailedBodyRetired(s, rejected, ["A11"], 300);
    assert.ok(afterFailure.some(row => row.row === "A11" && ["end", "discard"].includes(row.phase) &&
      (row.outcome === "failed" || row.reason === "invalid-result")),
    "the read was retired before the next poll could prune or supersede it");
    assert.ok(!JSON.stringify(s.records.filter(row => row.event?.startsWith("opening-"))).includes("privateMalformedStats"));
    assert.notEqual(rejected.scope?.request, successor.scope?.request);
  });

test("trace-off leaves real browser playback and native request decisions alone without trace clock reads",
  { ...BOUND }, async t => {
    const off = await branch(t, { kind: "webseed", enabled: false, success: true, wire: true });
    const on = await branch(t, { kind: "webseed", enabled: true, success: true, wire: true });
    assert.deepEqual(on.product, off.product);
    assert.deepEqual(on.media, off.media);
    assert.deepEqual(on.playback, off.playback);
    assert.deepEqual(on.timerArms, off.timerArms);
    assert.deepEqual(off.media, [["load", SEED], ["play", SEED]]);
    assert.equal(off.scopedRequests, 0);
    assert.ok(off.openingHeaders.every(([, , header]) => header === null));
    const external = on.openingHeaders.filter(([path, origin]) =>
      origin === "https://seed.invalid" || path.startsWith("/api/proxy-clients/"));
    assert.ok(external.some(([, origin]) => origin === "https://seed.invalid") &&
      external.some(([path]) => path.startsWith("/api/proxy-clients/")));
    assert.ok(external.every(([, , header]) => header === null),
      "the real Webseed HEAD and ordinary registry route never carry the proxy-only diagnostic generation");
    assert.deepEqual(off.traceClockReads, [], "the disabled trace never reads its own clock");
    assert.ok(on.scopedRequests > 0 && on.traceClockReads.length > 0, "opt-in really exercises those diagnostics");
    assert.equal(off.records.some(row => row.event?.startsWith("opening-")), false);
    assert.ok(on.records.some(row => row.event === "opening-cut" && row.kind === "no-plan"),
      "the enabled trace exercised real direct playback; otherwise the parity comparison is vacuous");
  });

test("the real viewer store supplies seek identity while the native proxy request carries a separate opening generation",
  { ...BOUND }, async t => {
    const s = await scene(t, { autoConnect: true, wire: true,
      request: (_item, u) => u.pathname === PLAN_PATH ? deferred().promise : undefined });
    await sourceReady(s, 100);
    const registered = await s.request("/api/sources");
    const plan = await s.request(PLAN_PATH);
    for (let turn = 0; turn < 24; turn++) await s.settle();
    const process = s.viewings.get("proxy-a");
    const seek = process.seek; // The actual accepted reader/writer, not the trace header.
    assert.equal(registered.proxy, "proxy-a");
    assert.equal(plan.body.fileIndex, 0);
    assert.equal(plan.body.waitForReady, true);
    assert.equal(seek.positionSeconds, 0);
    assert.ok(seek.id);
    assert.equal(s.requests.some(item => /\/(seek|net-report|viewer)(?:\?|$)/.test(item.path) && item.method === "POST"), false);
    assert.equal(registered.legacyScope?.seekId, null, "before the viewer opens a file the native registration has no seek");
    assert.equal(plan.legacyScope?.seekId, seek.id, "the current plan is associated with the actual seek accepted by the proxy store");

    s.at(200);
    s.reset();
    await s.settle();
    await sourceReady(s, 300);
    const laterRegistered = await s.request("/api/sources", 1);
    const laterPlan = await s.request(PLAN_PATH, 1);
    for (let turn = 0; turn < 24; turn++) await s.settle();
    const laterSeek = s.viewings.get("proxy-a").seek;
    assert.notEqual(laterSeek.id, seek.id, "a genuinely new opening has a different accepted store seek");
    assert.equal(laterRegistered.legacyScope?.seekId, null);
    assert.equal(laterPlan.legacyScope?.seekId, laterSeek.id);
    assert.ok(s.requests.filter(item => item.path.startsWith("/api/proxy-clients/")).every(item => item.generationHeader === null),
      "registry decisions do not carry a proxy-only opening-generation header");

    for (const request of [registered, plan, laterRegistered, laterPlan]) {
      assert.deepEqual(Object.keys(request.legacyScope).sort(),
        ["action", "consumer", "page", "request", "revision", "seekId"]);
      const generation = request.scope?.generation;
      assert.ok(Number.isSafeInteger(generation) && generation >= 0 ||
        typeof generation === "string" && generation.length <= 128 && /^[A-Za-z0-9_-]+$/.test(generation),
      "the existing local opening scope crosses the compatible native request in its own header");
      assert.equal(request.generationHeader, JSON.stringify(generation));
      assert.notEqual(generation, request.legacyScope.seekId);
      assert.equal(request.scope.request, request.legacyScope.request);
    }
    assert.notEqual(registered.scope.request, plan.scope.request);
    assert.notEqual(registered.scope.action, laterRegistered.scope.action);
    assert.notEqual(registered.scope.generation, laterRegistered.scope.generation,
      "new local opening scope must follow actual new playback, not a held constant or a seek alias");
  });

const REMOTE_OPENING_ATOMS = ["W2", "W3", "W4", "W5", "P2", "P3", "P4", "P4.1", "P5", "X1"];
const ALL_OPENING_ATOMS = [...BROWSER_ATOMS, ...REMOTE_OPENING_ATOMS];

async function heldWebseed(t) {
  const contents = deferred();
  const s = await scene(t, { wire: true, request: (_item, u) =>
    u.pathname === FILES_PATH ? contents.promise : undefined });
  // The actual selected connection has observed filtering, gathering, both
  // associations and liveness before the original input.
  s.at(30);
  const media = await openMedia(s);
  s.at(40);
  s.at(50);
  const control = await openControl(s, media, PRIVATE, PUBLIC);
  assert.deepEqual(media.peer.candidates.map(item => item.candidate), [PUBLIC]);
  media.peer.dispatchEvent(Object.assign(new Event("icecandidate"), { candidate: null }));
  s.at(60);
  control.channel.open();
  s.at(80);
  media.channel.open();
  await s.settle();
  s.at(90);
  s.echo(control.channel);
  await s.request("/api/link-probe");

  const detail = await sourceReady(s, 100, WEBSEED);
  assert.equal(detail.meta.files.length, 1);
  assert.equal(detail.torrentBytes.length, WEBSEED.length);
  const registration = await s.request("/api/sources");
  const fileList = await s.request(FILES_PATH);
  assert.equal(registration.proxy, "proxy-a");
  assert.equal(fileList.proxy, registration.proxy);
  assert.deepEqual(control.channel.sent.filter(row => isEvent(row, "http.request") &&
    ["/api/sources", FILES_PATH].includes(row.data.path)).map(row => row.data.path), ["/api/sources", FILES_PATH]);
  const before = s.records.slice();
  assert.equal(s.media.length, 0, "ordinary native playback still waits for the real file-list response");
  s.at(180);
  contents.resolve(json(files(false)));
  await s.mediaLoad(SEED);
  assert.ok(s.seen.some(row => row.name === "files" && row.detail?.video?.length === 1),
    "real returned contents, not a synthetic observer response, are adopted by the page");
  const atLoad = s.records.slice();

  return { s, media, control, registration, fileList, before, atLoad };
}

function successfulOwnerRequest(s, row, request, beforeSequence) {
  const requestId = request.legacyScope?.request;
  assert.ok(requestId, "real native request has an exact legacy locator before the direct route");
  const witnesses = s.opening("opening-witness", row).filter(fact =>
    fact.request === requestId && fact.sequence < beforeSequence);
  const [send, receipt, adopt] = ["send", "receipt", "adopt"].map(phase => witnesses.find(fact => fact.phase === phase));
  assert.ok(send && receipt && adopt, `${row} has its actual original send, returned bytes and semantic adoption`);
  assert.ok(send.sequence < receipt.sequence && receipt.sequence < adopt.sequence);
  for (const fact of [send, receipt, adopt]) {
    assert.equal(fact.op, send.op);
    assert.equal(fact.resource, send.resource);
    assert.equal(fact.attempt, send.attempt);
    assert.deepEqual(fact.scope, send.scope);
  }
  assert.ok(s.opening("opening-op", row).some(fact => fact.op === adopt.op && fact.resource === adopt.resource &&
    fact.phase === "end" && fact.outcome === "success" && fact.sequence < beforeSequence),
  `${row} was really completed in the original scope`);
  return adopt;
}

function currentHold(s, cut, prior, row) {
  const retained = s.opening("opening-link", row).find(fact =>
    fact.phase === "retain" && fact.sequence > prior.sequence && fact.sequence < cut.sequence &&
    fact.op === prior.op && fact.resource === prior.resource && sameScope(fact, cut));
  assert.ok(retained, `${row} must re-associate the exact already accepted object/lifetime to the actual new route revision`);
  assert.notEqual(retained.scope.revision, prior.scope.revision);
  return retained;
}

test("a real revised same-source native Webseed cut retains the selected physical transport and exact accepted contents in all 33 opening rows",
  { ...BOUND }, async t => {
    const { s, media, control, registration, fileList, before, atLoad } = await heldWebseed(t);
    s.at(300);
    s.video.finish(true);
    await s.event(LOADING_EVENTS.PLAYBACK_READY);

    assert.deepEqual(s.media, [["load", SEED], ["play", SEED]]);
    assert.equal(s.requests.filter(item => item.path === "/api/sources").length, 1);
    assert.equal(s.requests.filter(item => item.path.startsWith(FILES_PATH + "?")).length, 1);
    assert.equal(s.requests.filter(item => item.path.split("?")[0] === "/api/link-probe").length, 1);
    assert.equal(s.requests.filter(item => item.path === PLAN_PATH || item.path === "/api/transcode-sessions").length, 0);
    assert.equal(s.seen.filter(item => item.name === TORRENT_EVENTS.FILE_DETAILS_READY).length, 1);
    assert.equal(s.sockets.length, 2);
    assert.equal(media.channel.readyState, "open");
    assert.equal(control.channel.readyState, "open");
    assert.equal(control.channel.sent.filter(item => isEvent(item, "link.ping")).length, 1);
    assert.ok(!s.seen.some(row => row.name === "permission-query"));
    assert.ok(!s.requests.some(row => row.targetAddressSpace === "local"));

    const records = s.records.filter(row => row.version === 2);
    const previous = records.find(row => row.event === "action" && row.phase === "begin" && row.originAt === 100);
    const revision = records.find(row => row.event === "action" && row.phase === "revise" &&
      row.action === previous?.action && row.revision > previous.revision);
    assert.ok(previous && revision && before.includes(previous) && atLoad.includes(revision),
      "the real browser keeps the original action and revises it only after the accepted earlier contents");
    assert.equal(revision.originAt, previous.originAt);
    assert.deepEqual([registration.legacyScope.action, fileList.legacyScope.action], [previous.action, previous.action]);
    assert.deepEqual([registration.legacyScope.revision, fileList.legacyScope.revision], [previous.revision, previous.revision]);

    const cut = CUT(s, "no-plan").at(-1);
    assert.ok(cut, "native readiness creates the current no-plan evidence cut");
    assert.deepEqual([cut.originAt, cut.at, cut.scope.action, cut.scope.revision], [100, 300, revision.action, revision.revision]);
    assert.ok(cut.sequence > revision.sequence);
    const direct = s.opening("opening-witness", "Webseed").find(fact => fact.phase === "adopt" &&
      fact.at === 300 && fact.sequence < cut.sequence && fact.link === cut.link && fact.incarnation === cut.incarnation &&
      fact.attempt === cut.attempt && sameScope(fact, cut));
    assert.ok(direct?.op && direct.resource);
    assert.ok(s.opening("opening-op", "Webseed").some(fact => fact.phase === "end" && fact.outcome === "success" &&
      fact.op === direct.op && fact.resource === direct.resource && fact.sequence < cut.sequence && fact.at === 300));

    const oldRegistration = successfulOwnerRequest(s, "A4", registration, revision.sequence);
    const oldContents = successfulOwnerRequest(s, "A6", fileList, revision.sequence);
    const registrationHold = currentHold(s, cut, oldRegistration, "A4");
    const contentsHold = currentHold(s, cut, oldContents, "A6");
    assert.ok(registrationHold.sequence < cut.sequence && contentsHold.sequence < cut.sequence);

    const { reconstructOpeningCut } = await import("@torrent-tv/contract/opening-trace-replay.js");
    const full = reconstructOpeningCut(records, selectorFor(cut, ALL_OPENING_ATOMS));
    assert.deepEqual(full.cut, cut);
    assert.deepEqual(Object.keys(full.rows).sort(), [...ALL_OPENING_ATOMS].sort());
    assert.equal(full.coverage, true, JSON.stringify(full.gaps));
    assertBrowserCoverage(reconstructOpeningCut(records, selectorFor(cut)), cut, records);
    for (const id of [...LOCAL_INPUT_ATOMS, ...HELD_CONNECTION_ATOMS, "A3", "A4", "A6"]) {
      assertRetained(records, full, cut, id, revision.sequence);
    }
    for (const id of UNUSED_LOCAL_BRANCH_ATOMS) {
      assertDisposition(full.rows[id], id, cut, ["inapplicable", "off-path"], ["route-not-used", "not-required"]);
    }
    for (const id of ["A9", "A15", "P2", "P3", "P4", "P4.1", "P5", "X1"]) {
      assert.ok(["off-path", "inapplicable"].includes(full.rows[id].state), `${id} is not demanded by the direct route`);
      assert.ok(full.rows[id].reason);
      assert.ok(full.rows[id].operations.every(op => op.owner === cut.incarnation));
    }
    assert.equal(full.rows.W4.state, "held", "the retained exact adopted contents make metadata held on this route");
    for (const id of ["W2", "W3", "W5"]) {
      assert.equal(full.rows[id].state, "unknown");
      assert.equal(full.rows[id].reason, "no-snapshot");
      const work = [...full.rows[id].ownerFacts, ...full.rows[id].browserFacts,
        ...full.rows[id].operations.flatMap(op => op.records)].filter(fact => fact.event === "opening-work");
      assert.ok(!work.some(fact => [fact.total, fact.done, fact.remaining, fact.activeMs].some(Number.isFinite)),
        `${id} cannot borrow a worker quantity or rate from an unobserved earlier remote prefix`);
    }

    // Only the actual current retain can authorize earlier work. A foreign
    // scope or different physical lifetime does not preserve that proof.
    const isCurrentContentsHold = fact => fact.event === "opening-link" && fact.row === "A6" &&
      fact.phase === "retain" && fact.op === contentsHold.op && fact.resource === contentsHold.resource &&
      sameScope(fact, cut);
    for (const alter of [
      fact => ({ ...fact, scope: { ...fact.scope, action: "foreign-source-action" } }),
      fact => ({ ...fact, resource: "foreign-file-list-lifetime" }),
      fact => ({ ...fact, scope: oldContents.scope, attempt: oldContents.attempt })
    ]) {
      const changed = records.map(fact => isCurrentContentsHold(fact) ? alter(fact) : fact);
      const wrong = reconstructOpeningCut(changed, selectorFor(cut, ["A6", "W4", "P3"]));
      assert.deepEqual(wrong.cut, cut, "the native success itself remains exactly proved");
      assert.equal(wrong.coverage, false, "crossed file-list proof cannot cover the required current contents");
      assert.notEqual(wrong.rows.W4.state, "held",
        "the dependent worker metadata may not borrow a foreign source/connection/revision effect");
      assert.ok(!["held", "completed"].includes(wrong.rows.A6.state));
      assert.ok(["off-path", "inapplicable"].includes(wrong.rows.P3.state),
        "the independent valid direct bypass is not disguised by the retained-file proof problem");
    }
  });

test("the next native direct source with the same visible name and raw proxy key cannot retain another source or control lifetime",
  { ...BOUND }, async t => {
    const { s, media, control, registration, fileList } = await heldWebseed(t);
    s.at(300);
    s.video.finish(true);
    await s.event(LOADING_EVENTS.PLAYBACK_READY);
    const firstRecords = s.records.slice();

    s.at(400);
    s.reset();
    await s.settle();
    // The old holder dies at the picker, before the next source can use it.
    // Deliver the normal channel close event, not an observer-only invalidation.
    media.channel.close();
    control.channel.close();
    media.channel.dispatchEvent(new Event("close"));
    control.channel.dispatchEvent(new Event("close"));
    await s.settle();
    const distinctBytes = WEBSEED.replace("00000000000000000000", "11111111111111111111");
    assert.notEqual(distinctBytes, WEBSEED);
    await sourceReady(s, 500, distinctBytes);
    const otherMedia = await openMedia(s);
    assert.notEqual(otherMedia.peer, media.peer, "the current source cannot use the physically closed holder");
    const otherControl = await openControl(s, otherMedia);
    assert.notEqual(otherControl.channel, control.channel);
    otherMedia.channel.open();
    otherControl.channel.open();
    await s.settle();
    s.echo(otherControl.channel);
    const secondRegistration = await s.request("/api/sources", 1);
    const secondList = await s.request(FILES_PATH, 1);
    await s.mediaLoad(SEED, 1);
    s.at(600);
    s.video.finish(true);
    for (let turn = 0; turn < 4; turn++) await s.settle();
    assert.equal(s.seen.filter(event => event.name === LOADING_EVENTS.PLAYBACK_READY).length, 2);
    assert.deepEqual(s.media, [["load", SEED], ["play", SEED], ["load", SEED], ["play", SEED]]);
    assert.equal(registration.proxy, secondRegistration.proxy, "the raw proxy name alone cannot identify its new physical channel");
    assert.equal(fileList.path.split("?")[0], secondList.path.split("?")[0], "the proxy may give the same textual source key to a new source");
    assert.notEqual(registration.body.source, secondRegistration.body.source, "the real input bytes, and thus source object, differ");
    assert.notEqual(registration.legacyScope.action, secondRegistration.legacyScope.action);
    assert.deepEqual(otherControl.channel.sent.filter(row => isEvent(row, "http.request") &&
      ["/api/sources", FILES_PATH].includes(row.data.path)).map(row => row.data.path), ["/api/sources", FILES_PATH]);
    assert.equal(s.requests.filter(item => item.path === PLAN_PATH || item.path === "/api/transcode-sessions").length, 0);

    const [first, second] = CUT(s, "no-plan");
    assert.ok(first && second && firstRecords.includes(first), "each genuine native success receives its own current no-plan cut");
    assert.deepEqual([first.originAt, second.originAt, second.scope.action], [100, 500, secondRegistration.legacyScope.action]);
    assert.notEqual(first.scope.action, second.scope.action);
    for (const [row, firstRequest, secondRequest] of [
      ["A4", registration, secondRegistration], ["A6", fileList, secondList]
    ]) {
      const old = successfulOwnerRequest(s, row, firstRequest, first.sequence);
      const current = successfulOwnerRequest(s, row, secondRequest, second.sequence);
      assert.notEqual(old.op, current.op, "the second source has genuine new accepted work");
      currentHold(s, second, current, row);
      assert.ok(!s.opening("opening-link", row).some(fact => fact.phase === "retain" && fact.sequence < second.sequence &&
        fact.op === old.op && fact.resource === old.resource && sameScope(fact, second)),
      `${row} may not retain an earlier foreign source/connection in this new direct revision`);
    }
    const originalControl = s.opening("opening-link", "A2.2c").find(fact =>
      fact.phase === "retain" && fact.sequence < first.sequence && sameScope(fact, first));
    assert.ok(originalControl, "the first operation really used a held control connection");
    assert.ok(!s.opening("opening-link", "A2.2c").some(fact => fact.phase === "retain" && fact.sequence < second.sequence &&
      fact.op === originalControl.op && fact.resource === originalControl.resource && sameScope(fact, second)),
    "the old actual control lifetime cannot be relabelled as held by the second source");
  });

test("a real FilesRetry wake followed by a refused native request send retires that exact retry without dispatch",
  { ...BOUND }, async t => {
    const pending = deferred();
    let received = 0;
    const s = await scene(t, { autoConnect: true, wire: true, expectedFailure: true, request: (_item, u) =>
      u.pathname === FILES_PATH ? ++received === 1 ? pending.promise : json(files(true)) : undefined });
    await sourceReady(s, 100, PACK);
    const first = await s.request(FILES_PATH);
    const control = s.peers.flatMap(peer => peer.channels).find(channel => channel.label === "proxy-control" && channel.readyState === "open");
    assert.ok(control);
    s.at(1000);
    pending.resolve(json({ pending: true }));
    await s.settle();
    const timer = s.timer(1000, 2000);
    assert.ok(timer, "the actual pending response arms the ordinary files retry");
    assert.equal(received, 1);

    const refused = [];
    const error = new Error("fixture native retry request refused");
    control.beforeSend = message => {
      if (isEvent(message, "http.request") && message.data.path === FILES_PATH) {
        refused.push({ message, at: s.now() });
        throw error;
      }
    };
    s.at(3200);
    s.fire(timer);
    s.at(3210);
    await s.event(LOADING_EVENTS.PLAYBACK_FAILED);
    assert.deepEqual(refused.map(row => row.at), [3210], "the actual retry reached the current native control send, which threw");
    const refusedContext = JSON.parse(refused[0].message.data.headers["x-ttv-actual-context"]);
    assert.notEqual(refusedContext.request, first.legacyScope.request);
    assert.equal(refusedContext.action, first.legacyScope.action);
    assert.equal(received, 1, "a thrown native header never reached the fake proxy");
    assert.equal(control.sent.filter(row => isEvent(row, "http.request") && row.data.path === FILES_PATH).length, 1);
    assert.ok(s.logs.some(args => args[0] === "[torrent-tv] playback failed:" && args[2] === error),
      "the ordinary viewer failure retains the actual native send error");
    const failed = s.records.slice();

    control.beforeSend = null;
    s.at(4000);
    s.reset();
    await s.settle();
    await sourceReady(s, 4100, PACK);
    const replacement = await s.request(FILES_PATH, 1);
    await s.event(LOADING_EVENTS.FILE_CHOICE_READY);
    assert.equal(received, 2, "the following ordinary opening still asks and accepts its actual contents");
    assert.equal(s.failures.length, 1);
    assert.notEqual(replacement.legacyScope.action, refusedContext.action);

    const lifecycle = s.opening("opening-retry", "FilesRetry");
    const arm = lifecycle.find(row => row.phase === "arm");
    assert.ok(arm?.op && arm.resource, "the actual initial pending reply has a recorded retry");
    const related = lifecycle.filter(row => row.op === arm.op && row.resource === arm.resource);
    const wake = related.find(row => row.phase === "wake");
    assert.equal(wake?.at, 3200);
    assert.deepEqual(lifecycle.filter(row => row.phase === "dispatch"), [],
      "an unsuccessful native send and its later unrelated replacement cannot dispatch the old retry");
    const terminal = related.filter(row => ["end", "discard"].includes(row.phase));
    assert.deepEqual(terminal.map(row => row.at), [3210], "the exact woken retry retires once at the real native rejection");
    assert.ok(failed.includes(terminal[0]) && (terminal[0].phase === "discard" || terminal[0].outcome === "failed"));
    assert.ok(wake.sequence < terminal[0].sequence);
    assert.ok(!s.opening("opening-witness", "A6").some(row =>
      row.request === refusedContext.request && ["send", "adopt"].includes(row.phase)),
    "ordinary replacement cannot adopt or certify the unsent retry");
  });
