/**
 * @file Two server instances hand over without a moment in which neither
 * accepts pages, and the new one serves only once the proxies have moved.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { WebSocketServer } from "ws";

import { InstanceState, compareVersions, createInstanceRole, decideOnPeer } from "../services/instance-role.js";

async function waitFor(until, what, limit = 10_000) {
  const deadline = Date.now() + limit;
  while (!until()) {
    if (Date.now() > deadline) {
      throw new Error(`${what} never happened`);
    }
    await new Promise((resolve) => { setTimeout(resolve, 2); });
  }
}

test("versions compare by number, not by text", () => {
  assert.ok(compareVersions("0.40.0", "0.39.12") > 0);
  assert.ok(compareVersions("0.9.0", "0.10.0") < 0);
  assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
});

test("a starting instance decides from what its peer says", () => {
  const self = { version: "0.40.0", slot: "b" };
  assert.equal(decideOnPeer(self, null), "serve");
  assert.equal(decideOnPeer(self, { state: "serving", version: "0.39.0", slot: "a" }), "take-over");
  assert.equal(decideOnPeer(self, { state: "serving", version: "0.40.0", slot: "a" }), "take-over");
  // The previous version restarting never replaces the current one.
  assert.equal(decideOnPeer(self, { state: "serving", version: "0.41.0", slot: "a" }), "standby");
  assert.equal(decideOnPeer(self, { state: "standby", version: "0.41.0", slot: "a" }), "serve");
  // Two starting together: the newer serves, then the slot that sorts first.
  assert.equal(decideOnPeer(self, { state: "starting", version: "0.39.0", slot: "a" }), "serve");
  assert.equal(decideOnPeer(self, { state: "starting", version: "0.40.0", slot: "a" }), "standby");
  assert.equal(decideOnPeer({ version: "0.40.0", slot: "a" }, { state: "starting", version: "0.40.0", slot: "b" }), "serve");
  assert.equal(decideOnPeer(self, { state: "handing-over", version: "0.39.0", slot: "a" }), "standby");
});

/**
 * The parts of the tunnel server and the signal hub a role uses, with proxies
 * that are plain records. A proxy that follows moves "moves" when the server
 * says that it leaves: it connects to `whereMovesGo`, as nginx would send it there.
 * `said` holds what the role told every proxy, in order.
 */
function fakeServer() {
  const proxies = new Map();
  let handler = () => {};
  let whereMovesGo = null;
  const said = [];
  const tunnelServer = {
    connectedProxies: () => [...proxies.values()].map(({ proxyId, followsMoves }) => ({ proxyId, followsMoves })),
    leave: () => {
      said.push("leaving");
      for (const { proxyId, followsMoves } of proxies.values()) {
        if (followsMoves) queueMicrotask(() => whereMovesGo?.connect(proxyId, true));
      }
    },
    stay: () => { said.push("staying"); },
    closeAll: () => {
      for (const proxyId of [...proxies.keys()]) {
        proxies.delete(proxyId);
        handler(proxyId, false);
      }
    },
    setConnectionHandler: (h) => { handler = h; }
  };
  const browsers = { latest: null, closed: 0 };
  const signalHub = {
    latestOpenedAt: () => browsers.latest,
    closeAll: () => { browsers.closed += 1; browsers.latest = null; }
  };
  return {
    tunnelServer,
    signalHub,
    browsers,
    proxies,
    said,
    connect(proxyId, followsMoves) {
      proxies.set(proxyId, { proxyId, followsMoves });
      handler(proxyId, true);
    },
    disconnect(proxyId) {
      proxies.delete(proxyId);
      handler(proxyId, false);
    },
    movesGoTo(other) { whereMovesGo = other; }
  };
}

/** Serve one role's `/internal/hand-over` on a port of its own. */
async function listenFor(role) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => { server.on("listening", resolve); });
  server.on("connection", (socket) => role.acceptPeer(socket));
  return { url: `ws://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => { for (const c of server.clients) c.terminate(); server.close(() => resolve()); }) };
}

test("a release hands over: proxies move first, pages never go unanswered", async (t) => {
  const events = [];
  const old = fakeServer();
  const oldRole = createInstanceRole({
    slot: "a", version: "0.39.0", peerUrl: null, tunnelServer: old.tunnelServer, signalHub: old.signalHub,
    connectDeadlineMs: 50,
    onServe: () => { events.push("old serves"); },
    onLeave: () => { events.push("old leaves"); },
    log: () => {}
  });
  old.tunnelServer.setConnectionHandler((id, c) => oldRole.onProxyConnection(id, c));
  await oldRole.start();
  assert.equal(oldRole.describe().state, InstanceState.SERVING);
  old.connect("follower-1", true);
  old.connect("follower-2", true);
  old.connect("old-proxy", false);
  old.browsers.latest = Date.now();
  const listening = await listenFor(oldRole);
  t.after(() => listening.close());

  const fresh = fakeServer();
  const newRole = createInstanceRole({
    slot: "b", version: "0.40.0", peerUrl: listening.url, tunnelServer: fresh.tunnelServer, signalHub: fresh.signalHub,
    connectDeadlineMs: 50,
    onServe: () => { events.push("new serves"); },
    onLeave: () => { events.push("new leaves"); },
    log: () => {}
  });
  fresh.tunnelServer.setConnectionHandler((id, c) => newRole.onProxyConnection(id, c));
  old.movesGoTo(fresh);

  // Sample, on every tick, whether some instance accepts pages.
  let gap = false;
  let sampling = true;
  t.after(() => { sampling = false; });
  const sample = () => {
    if (!oldRole.acceptsPages() && !newRole.acceptsPages()) gap = true;
    if (sampling) setImmediate(sample);
  };
  sample();

  await newRole.start();
  await waitFor(() => newRole.describe().state === InstanceState.SERVING, "the new instance serving");
  await waitFor(() => oldRole.describe().state === InstanceState.STANDBY, "the old instance standing by");
  sampling = false;

  assert.equal(gap, false, "a moment came when no instance accepted pages");
  // The new instance had every proxy that follows moves before it served.
  assert.deepEqual([...fresh.proxies.keys()].sort(), ["follower-1", "follower-2"]);
  // One cache writer at a time: the old let go before the new opened.
  assert.deepEqual(events, ["old serves", "old leaves", "new serves"]);
  // The old instance closed its tunnels and browsers after draining.
  assert.equal(old.proxies.size, 0);
  assert.equal(old.browsers.closed, 1);
  assert.equal(oldRole.acceptsTunnels(), false);
});

test("a proxy that leaves during the handover is not waited for", async (t) => {
  const old = fakeServer();
  const oldRole = createInstanceRole({
    slot: "a", version: "0.39.0", peerUrl: null, tunnelServer: old.tunnelServer, signalHub: old.signalHub,
    connectDeadlineMs: 0, log: () => {}
  });
  old.tunnelServer.setConnectionHandler((id, c) => oldRole.onProxyConnection(id, c));
  await oldRole.start();
  old.connect("stays", true);
  old.connect("goes", true);
  const listening = await listenFor(oldRole);
  t.after(() => listening.close());

  const fresh = fakeServer();
  // Only "stays" arrives; "goes" disconnects from the old instance instead.
  old.tunnelServer.leave = () => {
    queueMicrotask(() => {
      fresh.connect("stays", true);
      old.disconnect("goes");
    });
  };
  const newRole = createInstanceRole({
    slot: "b", version: "0.39.0", peerUrl: listening.url, tunnelServer: fresh.tunnelServer, signalHub: fresh.signalHub,
    connectDeadlineMs: 0, log: () => {}
  });
  fresh.tunnelServer.setConnectionHandler((id, c) => newRole.onProxyConnection(id, c));
  await newRole.start();
  await waitFor(() => newRole.describe().state === InstanceState.SERVING, "the new instance serving");
  await waitFor(() => oldRole.describe().state === InstanceState.STANDBY, "the old instance standing by");
});

test("the old instance serves again when the new one goes away mid-handover", async (t) => {
  const old = fakeServer();
  const events = [];
  const oldRole = createInstanceRole({
    slot: "a", version: "0.39.0", peerUrl: null, tunnelServer: old.tunnelServer, signalHub: old.signalHub,
    connectDeadlineMs: 0, log: () => {},
    onServe: () => { events.push("serves"); }
  });
  old.tunnelServer.setConnectionHandler((id, c) => oldRole.onProxyConnection(id, c));
  await oldRole.start();
  // A proxy that never arrives keeps the handover open.
  old.connect("slow", true);
  const listening = await listenFor(oldRole);
  t.after(() => listening.close());

  const fresh = fakeServer();
  const newRole = createInstanceRole({
    slot: "b", version: "0.40.0", peerUrl: listening.url, tunnelServer: fresh.tunnelServer, signalHub: fresh.signalHub,
    connectDeadlineMs: 0, log: () => {}
  });
  await newRole.start();
  await waitFor(() => oldRole.describe().state === InstanceState.HANDING_OVER, "the handover starting");
  assert.equal(oldRole.acceptsPages(), true);
  assert.equal(oldRole.acceptsTunnels(), false);
  await listening.close();
  await waitFor(() => oldRole.describe().state === InstanceState.SERVING, "the old instance serving again");
  assert.equal(oldRole.acceptsTunnels(), true);
  assert.deepEqual(events, ["serves", "serves"]);
});

test("every proxy is told once that the server leaves, that it stays when the new instance goes away, and that it leaves again", { timeout: 5_000 }, async (t) => {
  const { server, connect, state } = await servingInstance(t, ["proxy-1", "proxy-2"]);
  server.said.length = 0;
  const first = connect();
  first.receive(TAKE_OVER);
  assert.deepEqual(server.said, ["leaving"]);
  first.emit("close");
  await turn();
  assert.equal(state(), InstanceState.SERVING);
  assert.deepEqual(server.said, ["leaving", "staying"]);
  connect().receive(TAKE_OVER);
  assert.equal(state(), InstanceState.HANDING_OVER);
  assert.deepEqual(server.said, ["leaving", "staying", "leaving"]);
});

test("a proxy that registers for the first time during the handover is not waited for", { timeout: 5_000 }, async (t) => {
  const { server, connect } = await servingInstance(t, ["proxy-1"]);
  server.said.length = 0;
  const peer = connect();
  peer.receive(TAKE_OVER);
  server.connect("proxy-2", true);
  peer.receive({ type: "arrived", proxyId: "proxy-1" });
  await turn();
  assert.deepEqual(server.said, ["leaving"]);
  assert.deepEqual(peer.sent, [{ type: "serve" }]);
});

test("an older instance starting beside a newer one stands by", async (t) => {
  const current = fakeServer();
  const currentRole = createInstanceRole({
    slot: "b", version: "0.40.0", peerUrl: null, tunnelServer: current.tunnelServer, signalHub: current.signalHub,
    connectDeadlineMs: 0, log: () => {}
  });
  await currentRole.start();
  const listening = await listenFor(currentRole);
  t.after(() => listening.close());
  const previous = fakeServer();
  const previousRole = createInstanceRole({
    slot: "a", version: "0.39.0", peerUrl: listening.url, tunnelServer: previous.tunnelServer, signalHub: previous.signalHub,
    connectDeadlineMs: 0, log: () => {}
  });
  await previousRole.start();
  await waitFor(() => previousRole.describe().state === InstanceState.STANDBY, "the older instance standing by");
  assert.equal(currentRole.describe().state, InstanceState.SERVING);
  assert.equal(previousRole.acceptsPages(), false);
});

// The messages of a handover (torrent-tv/meta#574, criterion 2.6; `server-handover`).

const BOUND = { timeout: 5_000 };
const SLOT_LENGTH = 64;

/** A fake `ws` socket. `receive` gives it a text or a message; what the server throws is kept in `thrown`. */
function fakeSocket() {
  const socket = new EventEmitter();
  Object.assign(socket, { readyState: 1, sent: [], closed: false, thrown: [] });
  socket.send = (data) => { socket.sent.push(JSON.parse(data)); };
  socket.close = () => {
    socket.closed = true;
    socket.readyState = 2;
  };
  socket.receive = (message) => {
    try {
      socket.emit("message", Buffer.from(typeof message === "string" ? message : JSON.stringify(message)));
    } catch (error) {
      socket.thrown.push(error.message);
    }
  };
  return socket;
}

/** One turn of the event loop: every promise already resolved has run its callbacks. */
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

const keepLines = (t) => {
  const lines = [];
  t.mock.method(console, "log", (line) => { lines.push(line); });
  return lines;
};

/** An instance that serves in slot b, holding the tunnels of `followers`, and its peer's connection. */
async function servingInstance(t, followers = []) {
  const lines = keepLines(t);
  const server = fakeServer();
  const role = createInstanceRole({
    slot: "b", version: "0.40.0", peerUrl: null, tunnelServer: server.tunnelServer, signalHub: server.signalHub, connectDeadlineMs: 0
  });
  await role.start();
  for (const id of followers) server.connect(id, true);
  const connect = () => {
    const socket = fakeSocket();
    role.acceptPeer(socket);
    return socket;
  };
  lines.length = 0;
  return { role, server, lines, connect, state: () => role.describe().state };
}

/** An instance that starts in slot b, connected to its peer. */
async function startingInstance(t) {
  const lines = keepLines(t);
  const server = fakeServer();
  const socket = fakeSocket();
  const role = createInstanceRole({
    slot: "b", version: "0.40.0", peerUrl: "ws://peer", tunnelServer: server.tunnelServer, signalHub: server.signalHub,
    connectDeadlineMs: 0, connectPeer: () => socket
  });
  await role.start();
  socket.emit("open");
  return { lines, socket, state: () => role.describe().state };
}

const STATE = { type: "state", state: "serving", slot: "a", version: "0.39.0" };
const TAKE_OVER = { type: "take-over", slot: "a" };
const dropped = (reason) => `[instance b] peer: message dropped (${reason})`;
const drops = (lines) => lines.filter((line) => line.includes("dropped"));

const WRONG_TEXTS = [null, true, 7, { toString: 1 }, ["a"]];
const WRONG_STATES = [undefined, ...WRONG_TEXTS, "", "SERVING", "constructor"];

/** Messages both instances drop, with the reason their line names. */
const NO_MESSAGES = [
  ["", "no type"], ["not json", "no type"], ["null", "no type"], ["7", "no type"], ["[]", "no type"], ["{}", "no type"],
  ['{"type":7}', "no type"], ['{"type":{"toString":1}}', "no type"],
  ['{"type":"unknown"}', '"unknown": unknown type'], ['{"type":"constructor"}', '"constructor": unknown type']
];

test("the instance asked drops a text that is no message of a handover, and hands over", { ...BOUND }, async (t) => {
  for (const [text, reason] of NO_MESSAGES) {
    const { lines, connect, state } = await servingInstance(t, ["proxy-1"]);
    const peer = connect();
    for (const message of [text, { type: "hello" }, text, TAKE_OVER, text, { type: "arrived", proxyId: "proxy-1" }]) peer.receive(message);
    await turn();
    assert.deepEqual({ thrown: peer.thrown, closed: peer.closed }, { thrown: [], closed: false }, text);
    assert.deepEqual(peer.sent.map(({ type }) => type), ["state", "serve"], text);
    peer.receive({ type: "serving" });
    assert.equal(state(), InstanceState.DRAINING, text);
    assert.deepEqual(drops(lines), [dropped(reason)]);
  }
});

test("a take-over with a wrong slot has no effect, and the next one is taken", { ...BOUND }, async (t) => {
  for (const slot of WRONG_TEXTS) {
    const { lines, connect, state } = await servingInstance(t, ["proxy-1"]);
    const peer = connect();
    peer.receive({ type: "take-over", slot });
    assert.equal(state(), InstanceState.SERVING, JSON.stringify(slot));
    assert.deepEqual(lines, [dropped('"take-over": slot')]);
    peer.receive(TAKE_OVER);
    assert.equal(state(), InstanceState.HANDING_OVER);
  }
});

test("a take-over without a slot is taken", { ...BOUND }, async (t) => {
  const { lines, connect, state } = await servingInstance(t, ["proxy-1"]);
  connect().receive({ type: "take-over" });
  assert.equal(state(), InstanceState.HANDING_OVER);
  assert.deepEqual(lines, ["[instance b] handing over to slot ?; asking 1 proxy(ies) to move"]);
});

test("an arrived with a wrong proxyId counts for no proxy, and the next one is taken", { ...BOUND }, async (t) => {
  for (const proxyId of [undefined, ...WRONG_TEXTS]) {
    // The proxy waited for has the id a conversion of the wrong value to a text would give.
    const id = proxyId?.toString === 1 ? "proxy-1" : String(proxyId);
    const { lines, connect } = await servingInstance(t, [id]);
    const peer = connect();
    peer.receive(TAKE_OVER);
    peer.receive({ type: "arrived", proxyId });
    await turn();
    assert.deepEqual({ sent: peer.sent, thrown: peer.thrown }, { sent: [], thrown: [] }, JSON.stringify(proxyId));
    assert.deepEqual(drops(lines), [dropped('"arrived": proxyId')]);
    peer.receive({ type: "arrived", proxyId: id });
    await turn();
    assert.deepEqual(peer.sent, [{ type: "serve" }]);
  }
});

test("the instance asked says serve only when every proxy it waits for has arrived", { ...BOUND }, async (t) => {
  const { connect } = await servingInstance(t, ["proxy-1", "proxy-2"]);
  const peer = connect();
  for (const message of [TAKE_OVER, { type: "arrived", proxyId: "proxy-1" }]) peer.receive(message);
  await turn();
  assert.deepEqual(peer.sent, []);
  peer.receive({ type: "arrived", proxyId: "proxy-2" });
  await turn();
  assert.deepEqual(peer.sent, [{ type: "serve" }]);
});

test("the first message dropped on each connection of the peer writes a line", { ...BOUND }, async (t) => {
  const { lines, connect } = await servingInstance(t);
  const first = connect();
  first.receive({ type: "take-over", slot: 7 });
  first.receive("{}");
  connect().receive("{}");
  assert.deepEqual(lines, [dropped('"take-over": slot'), dropped("no type")]);
});

test("the starting instance drops a text that is no message of a handover, and takes over", { ...BOUND }, async (t) => {
  for (const [text, reason] of NO_MESSAGES) {
    const { lines, socket, state } = await startingInstance(t);
    for (const message of [text, STATE, text, { type: "serve" }]) socket.receive(message);
    await turn();
    assert.deepEqual(socket.thrown, [], text);
    assert.deepEqual(socket.sent.map(({ type }) => type), ["hello", "take-over", "serving"], text);
    assert.equal(state(), InstanceState.SERVING, text);
    assert.deepEqual(drops(lines), [dropped(reason)]);
  }
});

for (const [field, values] of [["state", WRONG_STATES], ["slot", [undefined, ...WRONG_TEXTS]], ["version", [undefined, ...WRONG_TEXTS]]]) {
  test(`a state with a wrong ${field} decides nothing, and the next one is taken`, { ...BOUND }, async (t) => {
    for (const value of values) {
      const { lines, socket, state } = await startingInstance(t);
      socket.receive({ ...STATE, [field]: value });
      await turn();
      const said = JSON.stringify(value);
      assert.deepEqual({ state: state(), closed: socket.closed }, { state: InstanceState.STARTING, closed: false }, said);
      assert.deepEqual(lines, [dropped(`"state": ${field}`)], said);
      socket.receive(STATE);
      assert.equal(state(), InstanceState.TAKING_OVER);
    }
  });
}

test("each state an instance can be in is taken from the peer", { ...BOUND }, async (t) => {
  for (const peerState of Object.values(InstanceState)) {
    const { lines, socket, state } = await startingInstance(t);
    socket.receive({ ...STATE, state: peerState });
    await turn();
    assert.notEqual(state(), InstanceState.STARTING, peerState);
    assert.deepEqual(drops(lines), []);
  }
});

test("a refused with a wrong state does not end the handover, and the next one does", { ...BOUND }, async (t) => {
  for (const value of WRONG_STATES) {
    const { lines, socket, state } = await startingInstance(t);
    socket.receive(STATE);
    socket.receive({ type: "refused", state: value });
    await turn();
    assert.equal(state(), InstanceState.TAKING_OVER, JSON.stringify(value));
    assert.deepEqual(drops(lines), [dropped('"refused": state')]);
    socket.receive({ type: "refused", state: "standby" });
    await turn();
    assert.equal(state(), InstanceState.SERVING);
  }
});

test("an instance whose peer goes away after a state that was dropped serves", { ...BOUND }, async (t) => {
  const { socket, state } = await startingInstance(t);
  socket.receive({ ...STATE, state: null });
  socket.emit("close");
  await turn();
  assert.equal(state(), InstanceState.SERVING);
});

test("an instance whose peer goes away without having said its state serves", { ...BOUND }, async (t) => {
  for (const message of [{ type: "serve" }, { type: "refused", state: "standby" }]) {
    const { socket, state } = await startingInstance(t);
    socket.receive(message);
    await turn();
    assert.equal(state(), InstanceState.STARTING);
    socket.emit("close");
    await turn();
    assert.equal(state(), InstanceState.SERVING, message.type);
  }
});

test("what the peer says of itself stands on one line, escaped and cut", { ...BOUND }, async (t) => {
  const long = `a\n"b" ${"x".repeat(1_000)}`;
  const written = JSON.stringify(long.slice(0, SLOT_LENGTH));
  const starting = await startingInstance(t);
  starting.socket.receive({ ...STATE, slot: long, version: long });
  await turn();
  const serving = await servingInstance(t, ["proxy-1"]);
  serving.connect().receive({ type: "take-over", slot: long });
  for (const [lines, count] of [[starting.lines, 2], [serving.lines, 1]]) {
    assert.equal(lines.length, 1);
    assert.equal(lines[0].split(written).length - 1, count, lines[0]);
    assert.doesNotMatch(lines[0], /\n|x{65}/);
  }
});

// A new instance that has no place for a proxy (torrent-tv/meta#574, AC 5.1).

const ONE_SERVE = [{ type: "serve" }];

test("a full from the instance taking over ends the wait for the proxies once, and one from another connection does nothing", { ...BOUND }, async (t) => {
  const { connect, state, lines } = await servingInstance(t, ["proxy-1"]);
  const peer = connect();
  peer.receive(TAKE_OVER);
  const silent = connect();
  const refused = connect();
  refused.receive(TAKE_OVER);
  for (const stranger of [silent, refused]) stranger.receive({ type: "full" });
  await turn();
  assert.deepEqual([peer.sent, silent.sent, refused.sent.map(({ type }) => type)], [[], [], ["refused"]]);
  peer.receive({ type: "full" });
  await turn();
  assert.deepEqual(peer.sent, ONE_SERVE);
  peer.receive({ type: "full" });
  await turn();
  assert.deepEqual(peer.sent, ONE_SERVE);
  assert.equal(state(), InstanceState.HANDING_OVER);
  assert.deepEqual(drops(lines), []);
});

test("a full while the instance does not hand over changes nothing and is not kept", { ...BOUND }, async (t) => {
  const { connect, state, lines } = await servingInstance(t, ["proxy-1"]);
  const gone = connect();
  gone.receive({ type: "full" });
  await turn();
  assert.deepEqual([gone.sent, state()], [[], InstanceState.SERVING]);
  gone.receive(TAKE_OVER);
  await turn();
  assert.deepEqual(gone.sent, [], "the earlier full is not kept");
  gone.emit("close");
  await turn();
  gone.receive({ type: "full" });
  await turn();
  assert.deepEqual([gone.sent, state()], [[], InstanceState.SERVING]);

  const peer = connect();
  peer.receive(TAKE_OVER);
  await turn();
  assert.deepEqual(peer.sent, []);
  peer.receive({ type: "full" });
  await turn();
  assert.deepEqual(peer.sent, ONE_SERVE);
  peer.receive({ type: "serving" });
  peer.receive({ type: "full" });
  await turn();
  assert.deepEqual([peer.sent, state()], [ONE_SERVE, InstanceState.DRAINING]);
  assert.deepEqual(drops(lines), []);
});
