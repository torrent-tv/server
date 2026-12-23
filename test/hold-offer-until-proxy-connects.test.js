/**
 * @file The server side of holding an offer until its proxy connects (torrent-tv/meta#247, AC-55): `sendSignal` and
 * `whenConnected` of the tunnel server, and `handleWsBrowserSignal` over the real signal hub. The server keeps no signal
 * of a browser for a proxy without an open tunnel: it answers `proxy-offline` and, when that proxy's tunnel registers,
 * `proxy-connected`; the page sends again what it had sent. Proxy ids and browser messages are untrusted input
 * (AGENTS.md "Security" rules 1 and 5). Only fakes: browser and proxy sockets that record their sends, and a captured
 * console. No network, no torrent.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { handleWsBrowserSignal } from "../routes/ws/browser-signal/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createSignalHub } from "../services/signal-hub.js";

// A backstop for a regression that never ends a wait; no test waits for it.
const BOUND = { timeout: 5_000 };
const OFFER_MARKER = "v=0 OFFER-SDP-MARKER";
const CANDIDATE_MARKER = "candidate:1 1 udp 1 203.0.113.7 4000 typ srflx CANDIDATE-MARKER";

/** A proxy's socket as the tunnel server sees it; `peerCloses` is the close the proxy sends, with the reason as a Buffer. */
function fakeProxySocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.sent = [];
  socket.send = (raw) => { socket.sent.push(JSON.parse(raw)); };
  socket.close = () => { socket.readyState = 2; };
  socket.peerCloses = (code = 1006, reason = "") => {
    socket.readyState = 3;
    socket.emit("close", code, Buffer.from(reason));
  };
  return socket;
}

/** A browser's signalling socket: `says` is what the browser sends, `sent` what the server sent it. */
function fakeBrowserSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.sent = [];
  socket.send = (raw) => { socket.sent.push(JSON.parse(raw)); };
  socket.close = () => { socket.readyState = 3; socket.emit("close"); };
  socket.says = (message) => socket.emit("message", Buffer.from(JSON.stringify(message)));
  return socket;
}

/** What the server told a browser after its `session` message. */
const toldTo = (browser) => browser.sent.filter((message) => message.type !== "session");

/** A tunnel server, the real signal hub, every console line captured, and helpers to open sockets. */
function world(t) {
  const lines = [];
  const logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    t.mock.method(console, level, (...parts) => {
      const line = parts.map(String).join(" ");
      lines.push(line);
      if (level === "log") logged.push(line);
    });
  }
  const tunnelServer = createProxyTunnelServer();
  const signalHub = createSignalHub();
  return {
    tunnelServer,
    /** Every console line of every level. */
    lines,
    /** The `console.log` lines only. */
    logged,
    /** A proxy opens its tunnel: the socket the server holds for it. */
    connectProxy(id) {
      const socket = fakeProxySocket();
      tunnelServer.registerConnection(id, socket);
      return socket;
    },
    /** A proxy that opened its tunnel and then lost it: the server lists it as departed. */
    departProxy(id) {
      const socket = fakeProxySocket();
      tunnelServer.registerConnection(id, socket);
      socket.peerCloses();
    },
    /** A browser opens the signalling socket; its session id is the first message it gets. */
    openBrowser() {
      const socket = fakeBrowserSocket();
      handleWsBrowserSignal(socket, null, { signalHub, tunnelServer });
      socket.sessionId = socket.sent[0].sessionId;
      return socket;
    }
  };
}

/**
 * Wrap `whenConnected` to count the listeners the route adds, removes and sees called; the tunnel server still keeps
 * them. Without a `whenConnected` nothing is wrapped, and the first question asked fails.
 */
function watchWaiters(tunnelServer) {
  const entries = [];
  const real = tunnelServer.whenConnected?.bind(tunnelServer);
  if (real) {
    tunnelServer.whenConnected = (proxyId, listener) => {
      const entry = { proxyId, removed: false, runs: 0 };
      const remove = real(proxyId, () => { entry.runs += 1; listener(); });
      if (remove === null) return null;
      entries.push(entry);
      return () => { entry.removed = true; remove(); };
    };
  }
  const asked = () => {
    assert.equal(typeof real, "function", "the tunnel server has no whenConnected()");
    return entries;
  };
  return {
    /** Listeners added and not removed. */
    standing: () => asked().filter((entry) => !entry.removed),
    /** How many times any listener ran. */
    runs: () => asked().reduce((sum, entry) => sum + entry.runs, 0)
  };
}

/** `whenConnected` of the tunnel server; the case fails by name when the tunnel server has none. */
function whenConnectedOf(tunnelServer, proxyId, listener) {
  assert.equal(typeof tunnelServer.whenConnected, "function", "the tunnel server has no whenConnected()");
  return tunnelServer.whenConnected(proxyId, listener);
}

/** A clock for `Date.now`, which the server measures its waits with, moved by the returned function. */
function clock(t) {
  let now = 1_700_000_000_000;
  t.mock.method(Date, "now", () => now);
  return (ms) => { now += ms; };
}

const offerOf = (extra = {}) => ({ type: "offer", proxyId: "proxy-a", sdp: OFFER_MARKER, ...extra });
const candidateOf = (extra = {}) => ({ type: "candidate", proxyId: "proxy-a", candidate: CANDIDATE_MARKER, mid: "0", ...extra });

// ---- the tunnel server ----

test("sendSignal returns true and relays the signal when the proxy has an open tunnel", BOUND, (t) => {
  const { tunnelServer, connectProxy } = world(t);
  const proxy = connectProxy("proxy-a");
  const signal = { type: "offer", sdp: OFFER_MARKER };
  assert.equal(tunnelServer.sendSignal("proxy-a", "session-1", signal), true);
  assert.deepEqual(proxy.sent, [{ type: "signal", sessionId: "session-1", signal }]);
});

test("sendSignal returns false and sends nothing when the proxy has no open tunnel", BOUND, (t) => {
  const { tunnelServer, connectProxy, departProxy } = world(t);
  departProxy("proxy-departed");
  const closing = connectProxy("proxy-closing");
  closing.readyState = 2;
  const signal = { type: "offer", sdp: OFFER_MARKER };
  assert.equal(tunnelServer.sendSignal("proxy-never-seen", "session-1", signal), false, "a proxy never seen");
  assert.equal(tunnelServer.sendSignal("proxy-departed", "session-1", signal), false, "a proxy that left");
  assert.equal(tunnelServer.sendSignal("proxy-closing", "session-1", signal), false, "a tunnel that is closing");
  assert.deepEqual(closing.sent, []);
});

test("whenConnected gives an id that is not in departures no waiting record, and a later registration calls nothing",
  BOUND, (t) => {
    const { tunnelServer, connectProxy } = world(t);
    const ran = [];
    const connected = connectProxy("proxy-connected");
    const ids = ["proxy-never-seen", "proxy-connected", "", "a".repeat(10_000), "line\nbreak"];
    for (const id of ids) {
      assert.equal(whenConnectedOf(tunnelServer, id, () => ran.push(id)), null, `id ${JSON.stringify(id.slice(0, 12))}`);
    }
    connected.peerCloses();
    for (const id of ids) connectProxy(id);
    assert.deepEqual(ran, []);
  });

test("whenConnected calls the listeners of a departed proxy once each when its tunnel registers",
  BOUND, (t) => {
    const { tunnelServer, departProxy, connectProxy } = world(t);
    departProxy("proxy-a");
    departProxy("proxy-b");
    const ran = [];
    assert.equal(typeof whenConnectedOf(tunnelServer, "proxy-a", () => ran.push("a1")), "function");
    assert.equal(typeof whenConnectedOf(tunnelServer, "proxy-a", () => ran.push("a2")), "function");
    assert.equal(typeof whenConnectedOf(tunnelServer, "proxy-b", () => ran.push("b1")), "function");
    assert.deepEqual(ran, [], "nothing is called before the proxy registers");
    connectProxy("proxy-a");
    assert.deepEqual(ran, ["a1", "a2"]);
  });

test("a listener is called for one registration only, not for the proxy's next one",
  BOUND, (t) => {
    const { tunnelServer, departProxy, connectProxy } = world(t);
    departProxy("proxy-a");
    let runs = 0;
    whenConnectedOf(tunnelServer, "proxy-a", () => { runs += 1; });
    const first = connectProxy("proxy-a");
    first.peerCloses();
    connectProxy("proxy-a");
    assert.equal(runs, 1);
  });

test("a listener runs once when the proxy replaces its connection right after registering",
  BOUND, (t) => {
    const { tunnelServer, departProxy, connectProxy } = world(t);
    departProxy("proxy-a");
    let runs = 0;
    whenConnectedOf(tunnelServer, "proxy-a", () => { runs += 1; });
    connectProxy("proxy-a");
    connectProxy("proxy-a");
    assert.equal(runs, 1);
  });

test("the function whenConnected returns removes only its own listener", BOUND, (t) => {
  const { tunnelServer, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  const ran = [];
  const removeFirst = whenConnectedOf(tunnelServer, "proxy-a", () => ran.push("first"));
  whenConnectedOf(tunnelServer, "proxy-a", () => ran.push("second"));
  removeFirst();
  removeFirst();
  connectProxy("proxy-a");
  assert.deepEqual(ran, ["second"]);
});

test("the last listener removed leaves nothing for the proxy's registration to call", BOUND, (t) => {
  const { tunnelServer, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  let runs = 0;
  const remove = whenConnectedOf(tunnelServer, "proxy-a", () => { runs += 1; });
  remove();
  connectProxy("proxy-a");
  assert.equal(runs, 0);
});

test("the connection handler is told of the registration before a listener is called", BOUND, (t) => {
  const { tunnelServer, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  const order = [];
  tunnelServer.setConnectionHandler((proxyId, connected) => order.push(`handler ${proxyId} ${connected}`));
  whenConnectedOf(tunnelServer, "proxy-a", () => order.push("listener"));
  connectProxy("proxy-a");
  assert.deepEqual(order, ["handler proxy-a true", "listener"]);
});

test("a registration whose socket is not open calls no listener; the next open one calls it once",
  BOUND, (t) => {
    const { tunnelServer, departProxy, connectProxy } = world(t);
    departProxy("proxy-a");
    let runs = 0;
    whenConnectedOf(tunnelServer, "proxy-a", () => { runs += 1; });
    const dead = fakeProxySocket();
    dead.readyState = 3;
    tunnelServer.registerConnection("proxy-a", dead);
    assert.equal(runs, 0);
    connectProxy("proxy-a");
    assert.equal(runs, 1);
  });

// ---- the route ----

test("an offer for a proxy that left is answered proxy-offline with waiting true", BOUND, (t) => {
  const { openBrowser, departProxy } = world(t);
  departProxy("proxy-a");
  const browser = openBrowser();
  browser.says(offerOf());
  assert.deepEqual(toldTo(browser), [{ type: "proxy-offline", waiting: true }]);
});

test("an offer for a proxy that never had a tunnel is answered proxy-offline with waiting false, and its registration tells the browser nothing",
  BOUND, (t) => {
    const { openBrowser, connectProxy, lines } = world(t);
    const browser = openBrowser();
    browser.says(offerOf());
    assert.deepEqual(toldTo(browser), [{ type: "proxy-offline", waiting: false }]);
    const proxy = connectProxy("proxy-a");
    assert.deepEqual(toldTo(browser), [{ type: "proxy-offline", waiting: false }]);
    assert.deepEqual(proxy.sent, []);
    assert.deepEqual(lines.filter((line) => line.includes("told proxy")), []);
  });

test("a proxy's registration tells the waiting browser proxy-connected once", BOUND, (t) => {
  const { openBrowser, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  const browser = openBrowser();
  browser.says(offerOf());
  connectProxy("proxy-a");
  assert.deepEqual(toldTo(browser), [{ type: "proxy-offline", waiting: true }, { type: "proxy-connected" }]);
});

test("a proxy that replaces its connection after the first registration tells the browser nothing more",
  BOUND, (t) => {
    const { openBrowser, departProxy, connectProxy } = world(t);
    departProxy("proxy-a");
    const browser = openBrowser();
    browser.says(offerOf());
    connectProxy("proxy-a");
    connectProxy("proxy-a");
    assert.deepEqual(toldTo(browser).map((message) => message.type), ["proxy-offline", "proxy-connected"]);
  });

test("proxy-offline and proxy-connected carry the connectionId of the offer when it is a string",
  BOUND, (t) => {
    const { openBrowser, departProxy, connectProxy } = world(t);
    departProxy("proxy-a");
    const browser = openBrowser();
    browser.says(offerOf({ connectionId: "control-1" }));
    connectProxy("proxy-a");
    assert.deepEqual(toldTo(browser), [
      { type: "proxy-offline", waiting: true, connectionId: "control-1" },
      { type: "proxy-connected", connectionId: "control-1" }
    ]);
  });

test("proxy-offline and proxy-connected carry no connectionId when the offer's is not a string",
  BOUND, (t) => {
    const { openBrowser, departProxy, connectProxy } = world(t);
    departProxy("proxy-a");
    const browser = openBrowser();
    browser.says(offerOf({ connectionId: 7 }));
    connectProxy("proxy-a");
    assert.deepEqual(toldTo(browser), [{ type: "proxy-offline", waiting: true }, { type: "proxy-connected" }]);
  });

test("a candidate for a proxy that left gets no reply and starts no wait", BOUND, (t) => {
  const { openBrowser, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  const browser = openBrowser();
  browser.says(candidateOf());
  const proxy = connectProxy("proxy-a");
  assert.deepEqual(toldTo(browser), []);
  assert.deepEqual(proxy.sent, []);
});

test("the server sends the proxy nothing the browser sent while the proxy had no tunnel, and keeps none of it",
  BOUND, (t) => {
    const { openBrowser, departProxy, connectProxy, lines } = world(t);
    departProxy("proxy-a");
    const browser = openBrowser();
    browser.says(offerOf());
    browser.says(candidateOf());
    browser.says(candidateOf({ candidate: `${CANDIDATE_MARKER}-2` }));
    const proxy = connectProxy("proxy-a");
    assert.deepEqual(toldTo(browser).map((message) => message.type), ["proxy-offline", "proxy-connected"]);
    assert.deepEqual(proxy.sent, [], "no signal reached the proxy from the server");
    const everything = JSON.stringify([browser.sent, lines]);
    assert.equal(everything.includes("MARKER"), false, "no signal content is written back or logged");
  });

test("an offer for a proxy with an open tunnel is relayed to it and gets no reply", BOUND, (t) => {
  const { openBrowser, connectProxy } = world(t);
  const proxy = connectProxy("proxy-a");
  const browser = openBrowser();
  const offer = offerOf();
  browser.says(offer);
  assert.deepEqual(proxy.sent, [{ type: "signal", sessionId: browser.sessionId, signal: offer }]);
  assert.deepEqual(toldTo(browser), []);
});

test("a browser socket closed before the proxy registers gets nothing and leaves no listener",
  BOUND, (t) => {
    const { tunnelServer, openBrowser, departProxy, connectProxy, lines } = world(t);
    departProxy("proxy-a");
    const waiters = watchWaiters(tunnelServer);
    const browser = openBrowser();
    browser.says(offerOf());
    assert.deepEqual(toldTo(browser), [{ type: "proxy-offline", waiting: true }]);
    assert.equal(waiters.standing().length, 1);
    browser.close();
    assert.equal(waiters.standing().length, 0, "the listener was removed on close");
    connectProxy("proxy-a");
    assert.equal(waiters.runs(), 0, "no listener ran at the registration");
    assert.deepEqual(toldTo(browser), [{ type: "proxy-offline", waiting: true }]);
    assert.deepEqual(lines.filter((line) => line.includes("told proxy")), []);
  });

test("a second failed offer on one socket leaves one listener and one proxy-connected", BOUND, (t) => {
  const { tunnelServer, openBrowser, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  const waiters = watchWaiters(tunnelServer);
  const browser = openBrowser();
  browser.says(offerOf());
  browser.says(offerOf());
  assert.deepEqual(toldTo(browser), [
    { type: "proxy-offline", waiting: true },
    { type: "proxy-offline", waiting: true }
  ]);
  assert.equal(waiters.standing().length, 1);
  connectProxy("proxy-a");
  assert.equal(waiters.runs(), 1);
  assert.equal(toldTo(browser).filter((message) => message.type === "proxy-connected").length, 1);
});

test("an offer for another proxy that left moves the wait to it", BOUND, (t) => {
  const { tunnelServer, openBrowser, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  departProxy("proxy-b");
  const waiters = watchWaiters(tunnelServer);
  const browser = openBrowser();
  browser.says(offerOf({ proxyId: "proxy-a", connectionId: "one" }));
  browser.says(offerOf({ proxyId: "proxy-b", connectionId: "two" }));
  assert.deepEqual(toldTo(browser).map((message) => message.waiting), [true, true]);
  assert.equal(waiters.standing().length, 1);
  connectProxy("proxy-a");
  assert.deepEqual(toldTo(browser).filter((message) => message.type === "proxy-connected"), [],
    "the proxy of the first offer tells the browser nothing");
  connectProxy("proxy-b");
  assert.deepEqual(toldTo(browser).filter((message) => message.type === "proxy-connected"),
    [{ type: "proxy-connected", connectionId: "two" }]);
});

test("an offer for a proxy that never had a tunnel ends the wait of an earlier offer", BOUND, (t) => {
  const { tunnelServer, openBrowser, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  const waiters = watchWaiters(tunnelServer);
  const browser = openBrowser();
  browser.says(offerOf({ proxyId: "proxy-a" }));
  browser.says(offerOf({ proxyId: "proxy-never-seen" }));
  assert.deepEqual(toldTo(browser).map((message) => message.waiting), [true, false]);
  assert.equal(waiters.standing().length, 0);
  connectProxy("proxy-a");
  assert.deepEqual(toldTo(browser).filter((message) => message.type === "proxy-connected"), []);
});

test("two browsers waiting for the same proxy are each told once", BOUND, (t) => {
  const { openBrowser, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  const first = openBrowser();
  const second = openBrowser();
  first.says(offerOf());
  second.says(offerOf());
  connectProxy("proxy-a");
  for (const browser of [first, second]) {
    assert.deepEqual(toldTo(browser).map((message) => message.type), ["proxy-offline", "proxy-connected"]);
  }
});

// ---- a listener that throws ----

test("a listener that throws does not stop the registration or the proxy's other listeners",
  BOUND, (t) => {
    const { tunnelServer, departProxy, connectProxy } = world(t);
    departProxy("proxy-a");
    const ran = [];
    whenConnectedOf(tunnelServer, "proxy-a", () => { throw new Error("boom"); });
    whenConnectedOf(tunnelServer, "proxy-a", () => ran.push("second"));
    assert.doesNotThrow(() => connectProxy("proxy-a"));
    assert.deepEqual(ran, ["second"]);
    assert.equal(tunnelServer.isConnected("proxy-a"), true);
  });

test("a listener that throws is logged as one line with the proxy id and the message", BOUND, (t) => {
  const { tunnelServer, departProxy, connectProxy, lines } = world(t);
  const forged = "ab\n[evt] forged line, and more after it";
  departProxy(forged);
  whenConnectedOf(tunnelServer, forged, () => { throw new Error("boom"); });
  connectProxy(forged);
  assert.deepEqual(lines.filter((line) => line.includes("waiting listener")),
    [`[signal] waiting listener for proxy ${JSON.stringify(forged.slice(0, 8))} failed: boom`]);
});

// ---- the log line ----

test("the server logs the registration through console.log as one line with both ids and the wait from Date.now in milliseconds",
  BOUND, (t) => {
    const { openBrowser, departProxy, connectProxy, logged } = world(t);
    const advance = clock(t);
    departProxy("abcdef0123456789");
    const browser = openBrowser();
    browser.says(offerOf({ proxyId: "abcdef0123456789" }));
    advance(2_500);
    connectProxy("abcdef0123456789");
    const expected = `[signal] session ${JSON.stringify(browser.sessionId.slice(0, 8))} told proxy "abcdef01" connected 2500 ms after its offer found no tunnel`;
    assert.deepEqual(logged.filter((line) => line.includes("told proxy")), [expected], "through console.log");
  });

test("the server logs an id holding a line break on one line", BOUND, (t) => {
  const { openBrowser, departProxy, connectProxy, lines } = world(t);
  const forged = "ab\n[evt] forged line, and more after it";
  departProxy(forged);
  const browser = openBrowser();
  browser.says(offerOf({ proxyId: forged }));
  connectProxy(forged);
  const told = lines.filter((line) => line.includes("told proxy"));
  assert.equal(told.length, 1);
  assert.equal(told[0].includes("\n"), false, told[0]);
  assert.ok(told[0].includes(JSON.stringify(forged.slice(0, 8))), told[0]);
  assert.equal(lines.some((line) => line.startsWith("[evt]")), false, "no line reads as another source's");
});

test("a remover of an earlier waiting record does not drop the listeners of a later one for the same proxy", BOUND, (t) => {
  const { tunnelServer, departProxy, connectProxy } = world(t);
  departProxy("proxy-a");
  const ran = [];
  const removeFirst = whenConnectedOf(tunnelServer, "proxy-a", () => ran.push("first"));
  connectProxy("proxy-a").peerCloses();
  assert.deepEqual(ran, ["first"]);
  whenConnectedOf(tunnelServer, "proxy-a", () => ran.push("second"));
  removeFirst();
  connectProxy("proxy-a");
  assert.deepEqual(ran, ["first", "second"]);
});
