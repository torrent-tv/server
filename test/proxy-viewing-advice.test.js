import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { SESSION_EVENTS } from "../public/shared/events.js";

// The proxy tells the page its advice by message instead of the page asking
// every half minute (torrent-tv/meta#539). Three things are checked: the
// connection hands `viewing-advice` and `session-gone` to the page, the page
// acts on them for the sessions it holds, and a held session sends no request
// to `/progress` on a timer.

const flush = () => new Promise(resolve => setImmediate(resolve));

/** A connection to a fake proxy: the real `WebRtcProxy` over fake sockets and channels. */
async function connect(t) {
  t.mock.method(console, "debug", () => {});
  const peers = [];
  const sockets = [];
  class Channel extends EventTarget {
    readyState = "connecting";
    sent = [];
    bufferedAmount = 0;
    constructor(label) { super(); this.label = label; }
    send(raw) { this.sent.push(typeof raw === "string" ? JSON.parse(raw) : raw); }
    open() { this.readyState = "open"; this.dispatchEvent(new Event("open")); }
    receive(message) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })); }
    close() {
      if (this.readyState === "closed") return;
      this.readyState = "closed";
      this.dispatchEvent(new Event("close"));
    }
  }
  class Peer extends EventTarget {
    channels = [];
    connectionState = "new";
    iceConnectionState = "new";
    constructor() { super(); peers.push(this); }
    createDataChannel(label) { const channel = new Channel(label); this.channels.push(channel); return channel; }
    async createOffer() { return { type: "offer", sdp: "sdp" }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    async addIceCandidate() {}
    async getStats() { return new Map(); }
    close() {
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
    close() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
  }
  const globals = { RTCPeerConnection: Peer, WebSocket: Socket,
    location: { protocol: "https:", host: "test.invalid" }, window: globalThis };
  const previousGlobals = {};
  for (const [key, value] of Object.entries(globals)) {
    previousGlobals[key] = globalThis[key];
    globalThis[key] = value;
  }
  const proxy = new WebRtcProxy("fake-proxy");
  t.after(() => {
    proxy.close();
    for (const [key, value] of Object.entries(previousGlobals)) globalThis[key] = value;
  });
  const ready = proxy.connect();
  sockets[0].receive({ type: "session", sessionId: "session" });
  await flush();
  sockets[0].receive({ type: "answer", sdp: "media-answer", separateControl: 2 });
  await flush();
  sockets[1].receive({ type: "session", sessionId: "control-session" });
  await flush();
  peers[0].connected();
  const media = peers[0].channels.find(channel => channel.label === "proxy");
  media.open();
  const control = peers[1].channels[0];
  const connectionId = sockets[1].sent.find(message => message.type === "offer" && message.connectionId).connectionId;
  sockets[1].receive({ type: "answer", sdp: "control-answer", connectionId });
  await flush();
  control.open();
  await ready;
  return { proxy, media, control };
}

const advice = (sessionId, fields = {}) => ({
  type: "viewing-advice",
  sessionId,
  requestedHeight: 0,
  requestedUrgent: false,
  minimumBufferSeconds: 0,
  servingVerdict: { verdict: "carrying" },
  ...fields
});

// The page. `loading.js` assigns the proxy's callbacks in `#adoptProxy`; the
// statements it assigns run here, in a class holding the page members they
// name, over a real `TorrentSession` and a real `WebRtcProxy`.
const loadingSource = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8")
  .replaceAll("\r\n", "\n");

function memberSource(name) {
  const at = new RegExp(`^  (?:async )?${name}\\b`, "m").exec(loadingSource);
  assert.ok(at, `public/components/loading/loading.js has no member ${name}`);
  if (loadingSource[at.index + at[0].length] === "(") {
    return loadingSource.slice(at.index, loadingSource.indexOf("\n  }\n", at.index) + 4);
  }
  return statementFrom(loadingSource, at.index);
}

/** The text from `start` to the end of the first complete statement, or null. */
function statementFrom(text, start) {
  for (let end = text.indexOf(";", start); end >= 0; end = text.indexOf(";", end + 1)) {
    const candidate = text.slice(start, end + 1);
    try {
      new Function(candidate.replaceAll("#", "$"));
      return candidate;
    } catch {
      // not complete yet: the `;` was inside the statement
    }
  }
  return null;
}

function adoptedStatement(callback) {
  const body = memberSource("#adoptProxy");
  const at = body.indexOf(`proxy.${callback} =`);
  assert.ok(at >= 0, `#adoptProxy does not assign proxy.${callback}`);
  const statement = statementFrom(body, at);
  assert.ok(statement, `#adoptProxy: proxy.${callback} is not assigned by one complete statement`);
  return statement;
}

// Members the page statements may use that are replaced by recorders.
const REPLACED = new Set(["#session", "#minimumBufferSeconds", "#noteServingVerdict", "#followQualityRequest"]);

function membersUsedBy(statements) {
  const found = new Map([["#noteEffectiveQuality", null], ["#logEvt", null]]);
  const queue = [...statements];
  for (const name of found.keys()) queue.push(memberSource(name));
  while (queue.length > 0) {
    for (const [, name] of queue.shift().matchAll(/this\.(#\w+)/g)) {
      if (REPLACED.has(name) || found.has(name)) continue;
      found.set(name, null);
      queue.push(memberSource(name));
    }
  }
  return [...found.keys()].map(memberSource).join("\n");
}

/**
 * The page holding the given sessions, with the proxy's callbacks assigned as
 * `#adoptProxy` assigns them. Records what reached the quality-following code
 * and the `SESSION_EVENTS.GONE` events.
 */
function pageHolding(t, heldIds, proxy, callbacks) {
  const document = Object.assign(new EventTarget(), { querySelector: () => null, visibilityState: "visible" });
  const previousDocument = globalThis.document;
  globalThis.document = document;
  t.after(() => { if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument; });
  const session = new TorrentSession(() => {});
  for (const id of heldIds) session.activeTranscodeSessions.set(id, { fetch: async () => { throw new Error("no request expected"); } });
  const page = { session, followed: [], verdicts: [], gone: [] };
  document.addEventListener(SESSION_EVENTS.GONE, event => page.gone.push(event.detail));
  const statements = callbacks.map(adoptedStatement);
  const Page = new Function("document", "CustomEvent", "SESSION_EVENTS", "nowHms", "page", `
    return class {
      #session = page.session;
      #minimumBufferSeconds = null;
      #noteServingVerdict(verdict) { page.verdicts.push(verdict); }
      #followQualityRequest(height, urgent) { page.followed.push({ height, urgent }); }
      ${membersUsedBy(statements)}
      adopt(proxy) { ${statements.join("\n")} }
    };`)(document, CustomEvent, SESSION_EVENTS, () => "00:00:00", page);
  new Page().adopt(proxy);
  return page;
}

for (const [label, channelOf] of [["media", ({ media }) => media], ["control", ({ control }) => control]]) {
  test(`a viewing-advice message on the ${label} channel reaches onViewingAdvice with the four fields`, async t => {
    const connection = await connect(t);
    const received = [];
    connection.proxy.onViewingAdvice = message => received.push(message);
    channelOf(connection).receive(advice("session-1", {
      requestedHeight: 720, requestedUrgent: true, minimumBufferSeconds: 12, servingVerdict: { verdict: "behind" }
    }));
    assert.equal(received.length, 1);
    assert.equal(received[0].sessionId, "session-1");
    assert.equal(received[0].requestedHeight, 720);
    assert.equal(received[0].requestedUrgent, true);
    assert.equal(received[0].minimumBufferSeconds, 12);
    assert.deepEqual(received[0].servingVerdict, { verdict: "behind" });
  });

  test(`a session-gone message on the ${label} channel reaches onSessionGone with the session id`, async t => {
    const connection = await connect(t);
    const received = [];
    connection.proxy.onSessionGone = message => received.push(message);
    channelOf(connection).receive({ type: "session-gone", sessionId: "session-1" });
    assert.equal(received.length, 1);
    assert.equal(received[0].sessionId, "session-1");
  });
}

test("a callback of the proxy's messages that throws is reported by a warning and the next message still arrives", async t => {
  const connection = await connect(t);
  const warnings = [];
  t.mock.method(console, "warn", (...values) => warnings.push(values));
  let calls = 0;
  connection.proxy.onViewingAdvice = () => { calls += 1; if (calls === 1) throw new Error("handler broke"); };
  connection.proxy.onSessionGone = () => { throw new Error("gone handler broke"); };
  const seen = [];
  connection.proxy.onChaptersChanged = message => seen.push(message);
  connection.media.receive(advice("session-1"));
  connection.media.receive({ type: "session-gone", sessionId: "session-1" });
  connection.media.receive(advice("session-1", { requestedHeight: 480 }));
  connection.media.receive({ type: "chapters-changed" });
  assert.equal(calls, 2, "the second advice arrives after the first callback threw");
  assert.equal(warnings.filter(values => values.some(value => value instanceof Error && value.message === "handler broke")).length, 1);
  assert.equal(warnings.filter(values => values.some(value => value instanceof Error && value.message === "gone handler broke")).length, 1);
  assert.equal(seen.length, 1, "the connection keeps delivering other messages");
});

test("the proxy asks for 720 and then drops the ask: the page follows the 720 and then the drop", async t => {
  const connection = await connect(t);
  const page = pageHolding(t, ["session-1"], connection.proxy, ["onViewingAdvice"]);
  connection.media.receive(advice("session-1", { requestedHeight: 720, requestedUrgent: true }));
  assert.deepEqual(page.followed, [{ height: 720, urgent: true }]);
  connection.media.receive(advice("session-1", { requestedHeight: 0 }));
  assert.deepEqual(page.followed, [{ height: 720, urgent: true }, { height: 0, urgent: false }]);
});

test("a viewing-advice message gives the page the serving verdict it carries", async t => {
  const connection = await connect(t);
  const page = pageHolding(t, ["session-1"], connection.proxy, ["onViewingAdvice"]);
  connection.media.receive(advice("session-1", { servingVerdict: { verdict: "behind" } }));
  assert.deepEqual(page.verdicts, [{ verdict: "behind" }]);
});

test("a viewing-advice message for a session the page does not hold changes nothing", async t => {
  const connection = await connect(t);
  const page = pageHolding(t, ["session-1"], connection.proxy, ["onViewingAdvice"]);
  connection.media.receive(advice("session-2", { requestedHeight: 480, requestedUrgent: true, servingVerdict: { verdict: "behind" } }));
  assert.deepEqual(page.followed, []);
  assert.deepEqual(page.verdicts, []);
  assert.deepEqual([...page.session.activeTranscodeSessions.keys()], ["session-1"]);
});

test("a repeated viewing-advice message is logged once and a changed one is logged again", async t => {
  const connection = await connect(t);
  const debugLines = [];
  t.mock.method(console, "debug", (...values) => debugLines.push(values.join(" ")));
  pageHolding(t, ["session-1"], connection.proxy, ["onViewingAdvice"]);
  const logged = () => debugLines.filter(line => line.includes("proxy advice")).length;
  connection.media.receive(advice("session-1", { requestedHeight: 720 }));
  connection.media.receive(advice("session-1", { requestedHeight: 720 }));
  assert.equal(logged(), 1);
  connection.media.receive(advice("session-1", { requestedHeight: 0 }));
  assert.equal(logged(), 2);
});

test("session-gone for a held session forgets it and dispatches GONE once with its id", async t => {
  const connection = await connect(t);
  const page = pageHolding(t, ["gone-session", "other-session"], connection.proxy, ["onSessionGone"]);
  connection.media.receive({ type: "session-gone", sessionId: "gone-session" });
  assert.deepEqual([...page.session.activeTranscodeSessions.keys()], ["other-session"]);
  assert.deepEqual(page.gone, [{ sessionId: "gone-session" }]);
});

test("a repeated session-gone dispatches GONE only once", async t => {
  const connection = await connect(t);
  const page = pageHolding(t, ["gone-session"], connection.proxy, ["onSessionGone"]);
  connection.media.receive({ type: "session-gone", sessionId: "gone-session" });
  connection.media.receive({ type: "session-gone", sessionId: "gone-session" });
  assert.equal(page.gone.length, 1);
});

test("session-gone for a session the page does not hold dispatches nothing and keeps the held one", async t => {
  const connection = await connect(t);
  const page = pageHolding(t, ["held-session"], connection.proxy, ["onSessionGone"]);
  connection.media.receive({ type: "session-gone", sessionId: "unknown-session" });
  assert.deepEqual(page.gone, []);
  assert.deepEqual([...page.session.activeTranscodeSessions.keys()], ["held-session"]);
});

test("session-gone says in the log which session is gone", async t => {
  const connection = await connect(t);
  const debugLines = [];
  t.mock.method(console, "debug", (...values) => debugLines.push(values.join(" ")));
  const page = pageHolding(t, ["abcdef0123456789"], connection.proxy, ["onSessionGone"]);
  connection.media.receive({ type: "session-gone", sessionId: "abcdef0123456789" });
  assert.equal(page.gone.length, 1);
  assert.equal(debugLines.filter(line => /^\[evt\] .*transcode-session gone id="abcdef01"$/.test(line)).length, 1, debugLines.join("\n"));
});

/** A transport that answers a session create and a playlist and records every request. */
function recordingTransport(requests) {
  const answer = body => ({
    ok: true, status: 200, headers: new Headers(),
    json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body))
  });
  return {
    isHttp: false,
    baseUrl: "https://proxy.invalid",
    url: path => `https://proxy.invalid${path}`,
    async fetch(path, options = {}) {
      requests.push({ method: options.method ?? "GET", path });
      if (path === "/api/transcode-sessions") return answer({ sessionId: "held-session", playlistPath: "/transcode/held/index.m3u8" });
      if (path.endsWith("/index.m3u8")) return answer("#EXTM3U\n#EXTINF:2,\nsegment0.m4s\n");
      return answer({});
    }
  };
}

test("a held session sends no request to /progress while the clock runs twenty minutes", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const previousDocument = globalThis.document;
  globalThis.document = Object.assign(new EventTarget(), { querySelector: () => null, visibilityState: "visible" });
  const requests = [];
  // A viewer whose seek is answered: nothing the session asks for waits.
  const viewing = { present: { id: "seek-1", positionSeconds: 0, state: "answered" }, set: () => true, place: () => 0,
    whenAnswered: async () => {}, untilAnswered: async () => {} };
  const session = new TorrentSession(() => {}, { viewing });
  let reports = 0;
  t.after(() => {
    session.releaseActiveTranscodeSessions({ reason: "test" });
    if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
  });
  await session.tryCreateTranscodeSession(recordingTransport(requests), "source", 0, undefined, false, {
    getBufferLimitSeconds: () => 60, getPositionSeconds: () => { reports += 1; return 0; }
  });
  assert.ok(session.activeTranscodeSessions.has("held-session"), "the session is held");
  const progressRequests = () => requests.filter(request => /\/progress(\?|$)/.test(request.path));
  const progressBefore = progressRequests().length;
  const reportsBefore = reports;
  // Ten minutes of playback and ten of pause (AC-S5), in steps of the former period.
  for (let step = 0; step < 40; step += 1) {
    t.mock.timers.tick(30_000);
    await flush();
  }
  // The page's own report reads the position on a timer too: the clock did run.
  assert.ok(reports > reportsBefore, "the page's other timers fired during the run");
  assert.equal(progressRequests().length - progressBefore, 0, JSON.stringify(progressRequests()));
});

// The names of what the page had for the half-minute request, put together so
// that this file does not contain them.
const retired = [
  ["SESSION_KEEP", "ALIVE_MS"], ["keepAlive", "Timer"], ["#keepSessions", "Alive"], ["SESSION_EVENTS", ".PROGRESS"]
].map(parts => parts.join(""));

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "vendor" ? [] : sourceFiles(path);
    return entry.name.endsWith(".js") ? [path] : [];
  });
}

test("the page has no progress event of the half-minute request to listen for", () => {
  assert.equal("PROGRESS" in SESSION_EVENTS, false);
});

test("nothing in the page names the half-minute request or the progress event it fed", () => {
  const named = [];
  for (const file of sourceFiles(fileURLToPath(new URL("../public", import.meta.url)))) {
    const text = readFileSync(file, "utf8");
    for (const name of retired) if (text.includes(name)) named.push(`${file}: ${name}`);
  }
  assert.deepEqual(named, []);
});
