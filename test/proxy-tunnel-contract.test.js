/**
 * @file What a proxy says over its tunnel is read by the contract: each kind in
 * its one form, and a message that is not of it changes nothing, closes nothing
 * and leaves one line (torrent-tv/meta#574). The tunnel route, the tunnel
 * server and the store are real, wired as `server.js` wires them; the proxy
 * socket is a fake. The messages are written from the contract's table of
 * types, not with its own `write`; the state comes from the proxy's store.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import test from "node:test";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";
import { TunnelProxy, stateOf, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 5_000 };
const HOST = "webauth.courses";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = "legacy-1";
const PROXY = proxySource(ID);
const MAX_MESSAGE_BYTES = 262_144;
/** Lines about dropped messages for one connection. */
const MAX_DROP_LINES = 20;
const STATE = stateOf({ cpuLoad: 0.5 });

/** A fake proxy socket whose close ends it at once. */
function fakeSocket() {
  const socket = tunnelSocket();
  const { close } = socket;
  socket.close = (code, reason) => {
    close(code, reason);
    socket.ends(code, reason);
  };
  return socket;
}

/** The server's side of the tunnel on a clock the test moves, and every line it writes. */
function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const lines = [];
  const warnings = [];
  for (const level of ["debug", "log", "info", "warn", "error"]) {
    t.mock.method(console, level, (...args) => {
      lines.push(args.join(" "));
      if (level === "warn") warnings.push(args.join(" "));
    });
  }
  const makeServer = () => {
    const tunnelServer = createProxyTunnelServer();
    const clientsStore = createProxyClientsStore();
    const signals = [];
    const endpoints = [];
    tunnelServer.setSignalHandler((sessionId, signal) => { signals.push({ sessionId, signal }); });
    tunnelServer.setEndpointHandler((proxyId, endpoint) => { endpoints.push({ proxyId, endpoint }); });
    const connect = (id = ID) => {
      const socket = fakeSocket();
      handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id, "x-proxy-base-url": "http://192.168.1.5:3000" } },
        { tunnelServer, clientsStore, serverToken: "", publicHost: HOST });
      return socket;
    };
    return { tunnelServer, clientsStore, signals, endpoints, connect };
  };
  return { ...makeServer(), makeServer, lines, contractLines: () => warnings.filter((line) => line.startsWith("[contract]")) };
}

/** Gives this socket the stores of a proxy that has said its state. */
async function saysItsState(socket, id = ID) {
  const proxy = new TunnelProxy({ id });
  proxy.write({ state: STATE });
  proxy.joins(socket);
  await settled();
  return proxy;
}

/** A connected proxy that has said its state and has a measured round trip of 40 ms. */
async function measured(t) {
  const world = setup(t);
  const socket = world.connect();
  await saysItsState(socket);
  assert.ok(world.tunnelServer.stateOf(ID), "the state in the proxy's store is on the server");
  socket.receive(eventFrom(PROXY, "link.echo", { sentAt: Date.now() - 40 }, { causationid: randomUUID() }));
  return { ...world, socket };
}

/** A new Ed25519 identity and the data of its proof. */
function makeIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const id = `k1-${createHash("sha256").update(raw).digest("hex")}`;
  const proofFor = (socket) => {
    const [challenge] = eventsOf(socket.sent, "identity.challenge");
    assert.ok(challenge, "the server sent no identity.challenge");
    const text = `torrent-tv proxy tunnel v1\n${challenge.data.nonce}\n${HOST}`;
    return eventFrom(proxySource(id), "identity.proof", {
      publicKey: raw.toString("base64url"),
      signature: sign(null, Buffer.from(text), privateKey).toString("base64url")
    }, { causationid: challenge.id });
  };
  return { id, proofFor };
}

/** Exactly the attributes of an event of the server, with this type and no other. */
function assertServerEvent(event, type) {
  assert.deepEqual(Object.keys(event).sort(), ["data", "id", "source", "specversion", "type"]);
  assert.equal(event.specversion, "1.0");
  assert.equal(event.type, `courses.webauth.${type}`);
  assert.match(event.id, UUID);
  assert.match(event.source, /^\/servers\/[^/]+$/);
}

const echo = (data, about = {}, source = PROXY) => eventFrom(source, "link.echo", data, { causationid: randomUUID(), ...about });

// Every message carries what would change the round trip, the state or an answer if it were used.
const BAD_MESSAGES = [
  ["broken JSON", () => '{"specversion":"1.0",', "type=- reason=json path=-"],
  ["JSON that is no object", () => "[]", "type=- reason=json path=-"],
  ["the JSON value null", () => "null", "type=- reason=json path=-"],
  ["a message longer than the limit", () => JSON.stringify(eventFrom(PROXY, "link.ping", {})).padEnd(MAX_MESSAGE_BYTES + 1), "type=- reason=size path=-"],
  ["an event of an unknown type", () => eventFrom(PROXY, "link.unknown", {}), "type=courses.webauth.link.unknown reason=type path=/type"],
  ["an event only the server sends", () => eventFrom(PROXY, "link.probe", { sentAt: 1 }), "type=courses.webauth.link.probe reason=type path=/type"],
  ["an identity.proof on a tunnel that asks for none", () => eventFrom(PROXY, "identity.proof", { publicKey: "a", signature: "a" }, { causationid: randomUUID() }),
    "type=courses.webauth.identity.proof reason=type path=/type"],
  ["the old keepalive", () => ({ type: "ping" }), "type=ping reason=type path=/type"],
  ["the old echo", () => ({ type: "rtt-echo", sentAt: Date.now() - 7 }), "type=rtt-echo reason=type path=/type"],
  ["the old state", () => ({ type: "proxy-state", metrics: { cpuLoad: 0.9 }, holds: [] }), "type=proxy-state reason=type path=/type"],
  ["the old address", () => ({ type: "proxy-endpoint", endpoint: { externalIp: null, externalPort: 9090, protocol: "TCP" } }),
    "type=proxy-endpoint reason=type path=/type"],
  ["a kind still in today's form, sent as an event", () => eventFrom(PROXY, "can-serve-response", { requestId: "r", offer: null }),
    "type=courses.webauth.can-serve-response reason=type path=/type"],
  ["a kind still in today's form with a specversion", () => ({ specversion: "1.0", type: "can-serve-response", requestId: "r", offer: null }),
    "type=can-serve-response reason=type path=/type"],
  ["a proxy.sync of another proxy", () => eventFrom("/proxies/legacy-2", "proxy.sync", ["~a", 2, [0, 1]], { subject: randomUUID() }),
    "type=proxy.sync reason=source path=/source"],
  ["a proxy.sync of no store", () => eventFrom(PROXY, "proxy.sync", ["~a", 2, [0, 1]]), "type=proxy.sync reason=schema path=/subject"],
  ["a link.ping of another proxy", () => eventFrom("/proxies/legacy-2", "link.ping", {}), "type=link.ping reason=source path=/source"],
  ["a link.echo of another proxy", () => echo({ sentAt: Date.now() - 7 }, {}, "/proxies/legacy-2"), "type=link.echo reason=source path=/source"],
  ["a link.echo of a viewer with the proxy's id", () => echo({ sentAt: Date.now() - 7 }, {}, `/viewers/${ID}`), "type=link.echo reason=source path=/source"],
  ["a link.ping with a field it does not have", () => eventFrom(PROXY, "link.ping", { extra: 1 }), "type=link.ping reason=schema path=/data/extra"],
  ["a link.ping that answers something", () => eventFrom(PROXY, "link.ping", {}, { causationid: randomUUID() }), "type=link.ping reason=schema path=/causationid"],
  ["a link.ping whose id is no UUID", () => eventFrom(PROXY, "link.ping", {}, { id: "1" }), "type=link.ping reason=schema path=/id"],
  ["a link.ping of another specversion", () => eventFrom(PROXY, "link.ping", {}, { specversion: "0.3" }), "type=link.ping reason=schema path=/specversion"],
  ["a link.echo whose sentAt is a text", () => echo({ sentAt: String(Date.now() - 7) }), "type=link.echo reason=schema path=/data/sentAt"],
  ["a link.echo that answers nothing", () => eventFrom(PROXY, "link.echo", { sentAt: Date.now() - 7 }), "type=link.echo reason=schema path=/causationid"]
];

for (const [name, make, refusal] of BAD_MESSAGES) {
  test(`${name} on a tunnel leaves one line and changes nothing, and the next message is handled`, { ...BOUND }, async (t) => {
    const { tunnelServer, signals, endpoints, socket, lines, contractLines } = await measured(t);
    const before = tunnelServer.stateOf(ID);
    const sentBefore = socket.sent.length;
    const linesBefore = lines.length;
    const message = make();
    socket.receiveText(typeof message === "string" ? message : JSON.stringify(message));
    assert.deepEqual(lines.slice(linesBefore), [`[contract] dropped ${refusal} from="${ID}"`]);
    assert.equal(contractLines().length, 1, "the line is a warning");
    assert.deepEqual(tunnelServer.stateOf(ID), before);
    assert.equal(socket.sent.length, sentBefore, "nothing is answered");
    assert.deepEqual([signals, endpoints, socket.closes], [[], [], []]);

    socket.receive(eventFrom(PROXY, "link.ping", {}));
    assert.equal(eventsOf(socket.sent.slice(sentBefore), "link.probe").length, 1, "the next link.ping is answered");
    socket.receive(echo({ sentAt: Date.now() - 25 }));
    assert.equal(tunnelServer.stateOf(ID).rttMs, 25, "the next link.echo is measured");
  });
}

test("a link.ping is answered by one link.probe of the server with the time it was sent", BOUND, (t) => {
  const { connect } = setup(t);
  const socket = connect();
  socket.receive(eventFrom(PROXY, "link.ping", {}));
  const probes = eventsOf(socket.sent, "link.probe");
  assert.equal(probes.length, 1);
  assertServerEvent(probes[0], "link.probe");
  assert.deepEqual(probes[0].data, { sentAt: 1_000_000 });
});

test("a link.echo sets the round trip, and one without sentAt keeps it and leaves no line", { ...BOUND }, async (t) => {
  const { tunnelServer, socket, contractLines } = await measured(t);
  assert.equal(tunnelServer.stateOf(ID).rttMs, 40);
  socket.receive(echo({}));
  assert.equal(tunnelServer.stateOf(ID).rttMs, 40);
  assert.deepEqual(contractLines(), []);
});

test("a link.echo of a time to come is not measured", { ...BOUND }, async (t) => {
  const { tunnelServer, socket } = await measured(t);
  socket.receive(echo({ sentAt: Date.now() + 1 }));
  assert.equal(tunnelServer.stateOf(ID).rttMs, 40);
});

test("a link.echo on a connection that was replaced does not change the round trip of the one in its place", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, socket: replaced } = await measured(t);
  const socket = connect();
  await saysItsState(socket);
  socket.receive(echo({ sentAt: Date.now() - 25 }));
  replaced.receive(echo({ sentAt: Date.now() - 7 }));
  assert.equal(tunnelServer.stateOf(ID).rttMs, 25);
});

test("the kinds still in today's form are handled in it without a line", BOUND, async (t) => {
  const { tunnelServer, signals, connect, contractLines } = setup(t);
  const socket = connect();
  const signal = { type: "answer", sdp: "v=0" };
  socket.receive({ type: "signal", sessionId: "s1", signal });
  const answer = tunnelServer.requestCanServe(ID, {});
  const offer = { copy: [720], transcode: [] };
  socket.receive({ type: "can-serve-response", requestId: socket.sent.find(({ type }) => type === "can-serve-request").requestId, offer });
  assert.deepEqual((await answer).offer, offer);
  assert.deepEqual(signals, [{ sessionId: "s1", signal }]);
  assert.deepEqual(contractLines(), []);
});

test("a proxy whose id has characters a URL escapes is known by its escaped id only", BOUND, (t) => {
  const { connect, contractLines } = setup(t);
  const id = 'living room/é "1"';
  const socket = connect(id);
  socket.receive(eventFrom("/proxies/living%20room%2F%C3%A9%20%221%22", "link.ping", {}));
  assert.equal(eventsOf(socket.sent, "link.probe").length, 1);
  assert.deepEqual(contractLines(), []);
  socket.receive(eventFrom(`/proxies/${id}`, "link.ping", {}));
  assert.equal(eventsOf(socket.sent, "link.probe").length, 1);
  assert.deepEqual(contractLines(), [`[contract] dropped type=link.ping reason=source path=/source from=${JSON.stringify(id)}`]);
});

// The line break as `JSON.stringify` writes it, as in the other lines of the tunnel; what that leaves as it is, by its code.
for (const [name, character, escaped] of [
  ["a line break", "\n", "\\n"],
  ["U+0085", "\u0085", "\\u0085"],
  ["U+007F", "\u007f", "\\u007f"],
  ["U+2028", "\u2028", "\\u2028"],
  ["U+2029", "\u2029", "\\u2029"],
  ["U+202E, which turns the direction of the text,", "\u202e", "\\u202e"]
]) {
  test(`${name} in a proxy's id and in its message is an escape in the one line about it`, BOUND, (t) => {
    const { connect, contractLines } = setup(t);
    connect(`a${character}[tunnel] b`).receive({ type: `x${character}y` });
    const code = `\\u${character.codePointAt(0).toString(16).padStart(4, "0")}`;
    assert.deepEqual(contractLines().map((line) => line.toLowerCase()),
      [`[contract] dropped type=x${code}y reason=type path=/type from="a${escaped}[tunnel] b"`]);
  });
}

for (const [name, open] of [
  ["a registered proxy", ({ connect }) => connect()],
  ["a proxy before its proof", ({ connect }) => connect(makeIdentity().id)]
]) {
  test(`the lines about ${name} are bounded for each connection, and its end says how many more there were`, BOUND, (t) => {
    const world = setup(t);
    const socket = open(world);
    for (let sent = 0; sent < MAX_DROP_LINES + 5; sent += 1) socket.receiveText("{");
    assert.equal(world.contractLines().length, MAX_DROP_LINES);
    socket.close(1001, "going away");
    assert.equal(world.contractLines().length, MAX_DROP_LINES + 1);
    assert.match(world.contractLines().at(-1), /^\[contract\] dropped more=5 from="/);
    open(world).receiveText("{");
    assert.equal(world.contractLines().length, MAX_DROP_LINES + 2, "the next connection has its own lines");
  });
}

test("the lines before and after the proof are counted together for one connection", BOUND, (t) => {
  const { tunnelServer, connect, contractLines } = setup(t);
  const identity = makeIdentity();
  const socket = connect(identity.id);
  const proof = identity.proofFor(socket);
  for (let sent = 0; sent < 15; sent += 1) socket.receiveText("{");
  assert.equal(contractLines().length, 15);
  socket.receive(proof);
  assert.equal(tunnelServer.isConnected(identity.id), true);
  for (let sent = 0; sent < 15; sent += 1) socket.receiveText("{");
  assert.equal(contractLines().length, MAX_DROP_LINES);
  socket.close(1001, "going away");
  assert.deepEqual(contractLines().slice(MAX_DROP_LINES), [`[contract] dropped more=10 from="${identity.id}"`]);
});

test("a connection registered without the route has its own bounded lines", BOUND, (t) => {
  const { tunnelServer, contractLines } = setup(t);
  const socket = fakeSocket();
  tunnelServer.registerConnection(ID, socket);
  for (let sent = 0; sent < MAX_DROP_LINES + 1; sent += 1) socket.receiveText("{");
  assert.equal(contractLines().length, MAX_DROP_LINES);
  socket.close(1001, "going away");
  assert.deepEqual(contractLines().slice(MAX_DROP_LINES), [`[contract] dropped more=1 from="${ID}"`]);
});

test("a proof signed for this connection registers the proxy whatever message it says it answers", BOUND, (t) => {
  const { tunnelServer, connect, contractLines } = setup(t);
  const identity = makeIdentity();
  const socket = connect(identity.id);
  socket.receive({ ...identity.proofFor(socket), causationid: randomUUID() });
  assert.equal(tunnelServer.isConnected(identity.id), true);
  assert.deepEqual(socket.closes, []);
  assert.deepEqual(contractLines(), []);
});

test("the challenge and the probes of every connection have one sender, and another server process has another", BOUND, (t) => {
  const { connect, makeServer } = setup(t);
  const identity = makeIdentity();
  const proved = connect(identity.id);
  const [challenge] = eventsOf(proved.sent, "identity.challenge");
  assert.ok(challenge, "the server sent no identity.challenge");
  assertServerEvent(challenge, "identity.challenge");
  assert.deepEqual(Object.keys(challenge.data), ["nonce"]);
  proved.receive(identity.proofFor(proved));
  proved.receive(eventFrom(proxySource(identity.id), "link.ping", {}));
  const legacy = connect();
  legacy.receive(eventFrom(PROXY, "link.ping", {}));
  const other = makeServer().connect();
  other.receive(eventFrom(PROXY, "link.ping", {}));
  const sourceOfProbe = (socket) => eventsOf(socket.sent, "link.probe")[0]?.source;
  assert.equal(sourceOfProbe(proved), challenge.source);
  assert.equal(sourceOfProbe(legacy), challenge.source);
  assert.ok(sourceOfProbe(other));
  assert.notEqual(sourceOfProbe(other), challenge.source);
});

test("the kinds still in today's form are discarded without a line before the proof, and the proof registers the proxy", BOUND, (t) => {
  const { tunnelServer, signals, endpoints, connect, contractLines } = setup(t);
  const identity = makeIdentity();
  const socket = connect(identity.id);
  socket.receive({ type: "signal", sessionId: "s1", signal: { type: "answer", sdp: "v=0" } });
  socket.receive({ type: "can-serve-response", requestId: "r1", offer: null });
  assert.deepEqual(contractLines(), []);
  assert.equal(tunnelServer.isConnected(identity.id), false);
  socket.receive(identity.proofFor(socket));
  assert.equal(tunnelServer.isConnected(identity.id), true);
  assert.deepEqual([signals, endpoints, socket.closes], [[], [], []]);
});

test("a proxy.sync before the proof is dropped with one line and nothing of it is kept, and the proof registers the proxy", BOUND, async (t) => {
  const { tunnelServer, connect, contractLines } = setup(t);
  const identity = makeIdentity();
  const socket = connect(identity.id);
  const proxy = new TunnelProxy({ id: identity.id });
  // It writes its store without waiting for the server's, as no proxy does.
  const connection = proxy.opened((text) => { socket.receiveText(text); }, () => {});
  proxy.attaches(connection);
  proxy.write({ state: STATE });
  await settled();
  const sent = contractLines();
  assert.ok(sent.length > 0);
  for (const line of sent) assert.equal(line, `[contract] dropped type=courses.webauth.proxy.sync reason=type path=/type from="${identity.id}"`);
  proxy.closed(connection);
  assert.deepEqual([tunnelServer.isConnected(identity.id), socket.closes], [false, []]);
  socket.receive(identity.proofFor(socket));
  await settled();
  assert.equal(tunnelServer.isConnected(identity.id), true);
  assert.equal(tunnelServer.stateOf(identity.id), null);
});

const without = (event, field) => ({ ...event, data: Object.fromEntries(Object.entries(event.data).filter(([name]) => name !== field)) });
const BAD_BEFORE_PROOF = [
  ["broken JSON", () => "{", "type=- reason=json path=-"],
  ["an event of an unknown type", (proof) => ({ ...proof, type: "courses.webauth.identity.unknown" }), "type=courses.webauth.identity.unknown reason=type path=/type"],
  ["a link.ping", (proof) => eventFrom(proof.source, "link.ping", {}), "type=courses.webauth.link.ping reason=type path=/type"],
  ["the proof in the old form", (proof) => ({ type: "identity-proof", ...proof.data }), "type=identity-proof reason=type path=/type"],
  ["the proof under the name of another proxy", (proof) => ({ ...proof, source: PROXY }), "type=identity.proof reason=source path=/source"],
  ["a proof without a signature", (proof) => without(proof, "signature"), "type=identity.proof reason=schema path=/data/signature"],
  ["a proof with an empty public key", (proof) => ({ ...proof, data: { ...proof.data, publicKey: "" } }), "type=identity.proof reason=schema path=/data/publicKey"],
  ["a proof that answers nothing", ({ causationid: _, ...proof }) => proof, "type=identity.proof reason=schema path=/causationid"]
];

for (const [name, make, refusal] of BAD_BEFORE_PROOF) {
  test(`${name} before the proof leaves one line and the connection open, and the proof after it registers the proxy`, BOUND, (t) => {
    const { tunnelServer, clientsStore, connect, contractLines } = setup(t);
    const identity = makeIdentity();
    const socket = connect(identity.id);
    const proof = identity.proofFor(socket);
    const sentBefore = socket.sent.length;
    const message = make(proof);
    socket.receiveText(typeof message === "string" ? message : JSON.stringify(message));
    assert.deepEqual(contractLines(), [`[contract] dropped ${refusal} from="${identity.id}"`]);
    assert.deepEqual(socket.closes, []);
    assert.equal(socket.sent.length, sentBefore);
    assert.deepEqual(clientsStore.listClients(), []);
    socket.receive(proof);
    assert.equal(tunnelServer.isConnected(identity.id), true);
    assert.deepEqual(socket.closes, []);
  });
}
