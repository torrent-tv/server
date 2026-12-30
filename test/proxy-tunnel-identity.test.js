/**
 * @file A proxy tunnel with a `k1-` id is registered only after a valid proof
 * of its Ed25519 key (torrent-tv/meta#475). The proofs here are made with
 * `node:crypto` from the wire contract alone: the proof text is
 * `torrent-tv proxy tunnel v1\n<nonce>\n<host>`, the id is `k1-` plus the hex
 * SHA-256 of the 32-byte raw public key. The proxy socket is a fake.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import test, { mock } from "node:test";
import Fastify from "fastify";
import { handleApiProxyClientsChoosePost } from "../routes/api/proxy-clients/choose/post.js";
import { handleApiProxyClientsHealthGet } from "../routes/api/proxy-clients/health/get.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { eventFrom, eventsOf, proxySource } from "./fixtures/contract-events.js";
import { TunnelProxy } from "./fixtures/tunnel-proxy.js";
import { later, settled } from "./fixtures/turns.js";

const HOST = "webauth.courses";
const PROOF_TIMEOUT_MS = 10_000;
const BOUND = { timeout: 5_000 };

/** A new Ed25519 identity: its id, its raw public key and a signer of the proof's data. */
function makeIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  assert.equal(raw.length, 32);
  return {
    id: `k1-${createHash("sha256").update(raw).digest("hex")}`,
    publicKey: raw.toString("base64url"),
    proof(nonce, host = HOST) {
      const text = `torrent-tv proxy tunnel v1\n${nonce}\n${host}`;
      return {
        publicKey: raw.toString("base64url"),
        signature: sign(null, Buffer.from(text), privateKey).toString("base64url")
      };
    }
  };
}

/** A fake proxy socket: records what the server sends and how it closes. */
function fakeSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.sent = [];
  socket.closes = [];
  socket.send = (data) => { socket.sent.push(JSON.parse(data)); };
  socket.close = (code, reason) => {
    socket.closes.push({ code, reason });
    socket.readyState = 3;
    socket.emit("close", code, Buffer.from(reason ?? ""));
  };
  socket.receive = (message) => { socket.emit("message", Buffer.from(JSON.stringify(message)), false); };
  return socket;
}

/** A tunnel server, a client store and a way to open a tunnel as a proxy would. */
function setup(t, options = {}) {
  const publicHost = "publicHost" in options ? options.publicHost : HOST;
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const logs = [];
  for (const level of ["log", "warn"]) {
    t.mock.method(console, level, (...args) => { logs.push({ level, line: args.join(" ") }); });
  }
  const tunnelServer = createProxyTunnelServer();
  const clientsStore = createProxyClientsStore();
  // An older proxy sends `x-proxy-name`; `name: null` is a proxy that sends none.
  const connect = ({ id, host = HOST, name = "Living room" }) => {
    const socket = fakeSocket();
    socket.proxyId = id;
    const headers = { ...(host === null ? {} : { host }), "x-proxy-id": id, ...(name === null ? {} : { "x-proxy-name": name }), "x-proxy-base-url": "http://192.168.1.5:3000" };
    handleWsProxyTunnel(socket, { headers }, { tunnelServer, clientsStore, serverToken: "", publicHost });
    return socket;
  };
  const listed = async () => {
    const reply = { send(body) { reply.body = body; return reply; } };
    await handleApiProxyClientsHealthGet({ headers: {} }, reply, { clientsStore, tunnelServer });
    return reply.body.clients.map((client) => client.id);
  };
  return { tunnelServer, clientsStore, connect, listed, logs };
}

/** The challenge the server sent. */
function challengeOf(socket) {
  const [challenge] = eventsOf(socket.sent, "identity.challenge");
  assert.ok(challenge, "the server sent no identity.challenge");
  return challenge;
}

/** The nonce the server sent as its challenge. */
function nonceOf(socket) {
  const { nonce } = challengeOf(socket).data;
  assert.equal(typeof nonce, "string");
  assert.equal(Buffer.from(nonce, "base64url").length, 32);
  assert.match(nonce, /^[A-Za-z0-9_-]+$/);
  return nonce;
}

/** Answer the challenge of this connection, as the proxy it is of, with the data of a proof. */
function prove(socket, data) {
  socket.receive(eventFrom(proxySource(socket.proxyId), "identity.proof", data, { causationid: challengeOf(socket).id }));
}

/** What a proxy says of itself. */
const STATE = { metrics: { cpuLoad: 0.25, memFree: 0.5 }, holds: [] };

/** How many events of its stores the server sent on this tunnel. */
const storeEvents = (socket) => eventsOf(socket.sent, "server.sync").length + eventsOf(socket.sent, "proxy.sync").length;

/** Gives the tunnel the stores of a proxy that has said its state; with `unasked` it sends its own before the server's. */
async function joins(socket, { unasked = false } = {}) {
  const proxy = new TunnelProxy({ id: socket.proxyId });
  proxy.write({ state: STATE });
  const connection = proxy.opened((text) => { socket.receive(JSON.parse(text)); }, () => {});
  const { send } = socket;
  socket.send = (data) => {
    send(data);
    later(() => { proxy.receive(connection, JSON.parse(data)); });
  };
  if (unasked) proxy.attaches(connection);
  for (const message of [...socket.sent]) later(() => { proxy.receive(connection, message); });
  await settled();
  return proxy;
}

test("a k1 proxy that has not proved its key is not listed, and no store reaches it or is taken from it", BOUND, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  nonceOf(socket);
  await joins(socket, { unasked: true });
  assert.deepEqual(await listed(), []);
  assert.equal(tunnelServer.isConnected(identity.id), false);
  assert.equal(storeEvents(socket), 0);
  assert.equal(tunnelServer.stateOf(identity.id), null);
});

test("a k1 proxy that sent a valid proof is listed and the stores flow both ways", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  prove(socket, identity.proof(nonceOf(socket)));
  assert.deepEqual(await listed(), [identity.id]);
  assert.equal(tunnelServer.isConnected(identity.id), true);
  assert.deepEqual(socket.closes, []);
  const proxy = await joins(socket);
  assert.deepEqual(proxy.first, { leaving: false });
  assert.deepEqual(tunnelServer.stateOf(identity.id)?.metrics, STATE.metrics);
});

test("the base URL of a k1 proxy is stored only after its proof, and the record has no name", BOUND, (t) => {
  const { clientsStore, connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, name: "Living room" });
  assert.deepEqual(clientsStore.listClients(), []);
  prove(socket, identity.proof(nonceOf(socket)));
  const [record] = clientsStore.listClients();
  assert.equal(record.id, identity.id);
  assert.equal("name" in record, false);
  assert.equal(record.baseUrl, "http://192.168.1.5:3000");
});

test("a k1 proxy that sends no name is stored only after its proof, then listed", BOUND, async (t) => {
  const { clientsStore, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, name: null });
  assert.deepEqual(clientsStore.listClients(), []);
  assert.deepEqual(await listed(), []);
  prove(socket, identity.proof(nonceOf(socket)));
  assert.deepEqual(clientsStore.listClients().map(({ id, baseUrl }) => ({ id, baseUrl })), [{ id: identity.id, baseUrl: "http://192.168.1.5:3000" }]);
  assert.deepEqual(await listed(), [identity.id]);
});

test("a k1 proxy that sends no name can be chosen after its proof and not before", BOUND, async (t) => {
  const { clientsStore, tunnelServer, connect } = setup(t);
  const app = Fastify();
  t.after(() => app.close());
  app.post("/choose", async (req, reply) => handleApiProxyClientsChoosePost(req, reply, { clientsStore, tunnelServer }));
  const chosen = async () => (await app.inject({ method: "POST", url: "/choose", payload: {} })).json().chosen;
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, name: null });
  assert.equal(await chosen(), null);
  prove(socket, identity.proof(nonceOf(socket)));
  assert.equal((await chosen())?.id, identity.id);
});

test("a k1 proxy that sends no name and a wrong proof is not stored", BOUND, async (t) => {
  const { clientsStore, connect, listed } = setup(t);
  const identity = makeIdentity();
  const other = makeIdentity();
  const socket = connect({ id: identity.id, name: null });
  prove(socket, other.proof(nonceOf(socket)));
  assert.deepEqual(clientsStore.listClients(), []);
  assert.deepEqual(await listed(), []);
});

test("a proof made with another key for the id of a verified proxy closes the newcomer with 1008 and leaves the first connection open", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const real = makeIdentity();
  const attacker = makeIdentity();
  const first = connect({ id: real.id });
  prove(first, real.proof(nonceOf(first)));
  const second = connect({ id: real.id });
  prove(second, attacker.proof(nonceOf(second)));
  assert.deepEqual(second.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(first.closes, []);
  assert.equal(first.readyState, 1);
  assert.equal(tunnelServer.isConnected(real.id), true);
  assert.deepEqual(await listed(), [real.id]);
  await joins(second, { unasked: true });
  assert.equal(storeEvents(second), 0);
  assert.equal(tunnelServer.stateOf(real.id), null, "nothing the newcomer says is taken");
  await joins(first);
  assert.deepEqual(tunnelServer.stateOf(real.id)?.metrics, STATE.metrics);
});

test("a proof made by the key of the id for the id of another proxy is refused", BOUND, async (t) => {
  const { connect, listed } = setup(t);
  const real = makeIdentity();
  const attacker = makeIdentity();
  const socket = connect({ id: real.id });
  // A valid signature by its own key, over the right nonce and host, but the key is not the one of the id.
  prove(socket, { ...attacker.proof(nonceOf(socket)), publicKey: attacker.publicKey });
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(await listed(), []);
});

test("a connection verified through the route cannot be replaced by an unverified one", BOUND, (t) => {
  const { tunnelServer, connect } = setup(t);
  const identity = makeIdentity();
  const verified = connect({ id: identity.id });
  prove(verified, identity.proof(nonceOf(verified)));
  const intruder = fakeSocket();
  tunnelServer.registerConnection(identity.id, intruder);
  assert.deepEqual(intruder.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(verified.closes, []);
  assert.equal(tunnelServer.isConnected(identity.id), true);
});

test("a valid proof of the same key replaces the earlier connection of that proxy as replaced", BOUND, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const identity = makeIdentity();
  const first = connect({ id: identity.id });
  prove(first, identity.proof(nonceOf(first)));
  const second = connect({ id: identity.id });
  prove(second, identity.proof(nonceOf(second)));
  assert.deepEqual(first.closes, [{ code: 1000, reason: "replaced" }]);
  assert.deepEqual(second.closes, []);
  assert.equal(tunnelServer.isConnected(identity.id), true);
  assert.deepEqual(await listed(), [identity.id]);
});

test("a signature over another host is refused with 1008 and nothing is registered", BOUND, async (t) => {
  const { tunnelServer, clientsStore, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, host: HOST });
  prove(socket, identity.proof(nonceOf(socket), "evil.example"));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.equal(tunnelServer.isConnected(identity.id), false);
  assert.deepEqual(clientsStore.listClients(), []);
  assert.deepEqual(await listed(), []);
});

test("a signature over another nonce is refused with 1008 and nothing is registered", BOUND, async (t) => {
  const { tunnelServer, clientsStore, connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  nonceOf(socket);
  prove(socket, identity.proof(Buffer.alloc(32, 7).toString("base64url")));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.equal(tunnelServer.isConnected(identity.id), false);
  assert.deepEqual(clientsStore.listClients(), []);
});

test("a proof made for the nonce of another connection is refused", BOUND, (t) => {
  const { clientsStore, connect } = setup(t);
  const identity = makeIdentity();
  const other = connect({ id: identity.id });
  const socket = connect({ id: identity.id });
  assert.notEqual(nonceOf(other), nonceOf(socket));
  prove(socket, identity.proof(nonceOf(other)));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(clientsStore.listClients(), []);
});

test("a proof signed over the request's own Host is refused when it is not the configured host, and the verified connection stays", BOUND, async (t) => {
  const { tunnelServer, clientsStore, connect, listed } = setup(t, { publicHost: "webauth.courses" });
  const victim = makeIdentity();
  const verified = connect({ id: victim.id, host: "webauth.courses" });
  prove(verified, victim.proof(nonceOf(verified), "webauth.courses"));
  // The attacker reaches the server as evil.example, relays the challenge to the victim, who signs over the host it connected to.
  const attack = connect({ id: victim.id, host: "evil.example" });
  prove(attack, victim.proof(nonceOf(attack), "evil.example"));
  assert.deepEqual(attack.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(verified.closes, []);
  assert.equal(tunnelServer.isConnected(victim.id), true);
  assert.deepEqual(await listed(), [victim.id]);
  assert.equal(clientsStore.listClients().length, 1);
});

test("the configured host is compared in lower case: a proof over the lower-case host is accepted for a mixed-case setting, whatever the request's Host", BOUND, async (t) => {
  const { connect, listed } = setup(t, { publicHost: "WebAuth.Courses:8443" });
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, host: "other.example" });
  prove(socket, identity.proof(nonceOf(socket), "webauth.courses:8443"));
  assert.deepEqual(socket.closes, []);
  assert.deepEqual(await listed(), [identity.id]);
});

test("a proof over the host without its port is refused when the configured host has a port", BOUND, (t) => {
  const { connect } = setup(t, { publicHost: "webauth.courses:8443" });
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, host: "webauth.courses" });
  prove(socket, identity.proof(nonceOf(socket), "webauth.courses"));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
});

test("a request with no Host header passes a proof signed over the configured host", BOUND, async (t) => {
  const { connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, host: null });
  prove(socket, identity.proof(nonceOf(socket)));
  assert.deepEqual(socket.closes, []);
  assert.deepEqual(await listed(), [identity.id]);
});

for (const publicHost of ["", undefined]) {
  test(`a valid k1 proof is refused with 1008 when the configured host is ${publicHost === undefined ? "absent" : "empty"}, and the refusal is logged with the variable name`, BOUND, async (t) => {
    const { tunnelServer, clientsStore, connect, listed, logs } = setup(t, { publicHost });
    const identity = makeIdentity();
    const socket = connect({ id: identity.id });
    prove(socket, identity.proof(nonceOf(socket)));
    assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
    assert.equal(tunnelServer.isConnected(identity.id), false);
    assert.deepEqual(clientsStore.listClients(), []);
    assert.deepEqual(await listed(), []);
    assert.equal(logs.filter((entry) => entry.level === "warn" && entry.line.includes("SERVER_PUBLIC_HOST")).length, 1);
  });

  test(`a legacy id is still accepted when the configured host is ${publicHost === undefined ? "absent" : "empty"}`, BOUND, async (t) => {
    const { tunnelServer, connect, listed } = setup(t, { publicHost });
    const socket = connect({ id: "5b0c8f0e-6c60-4f2e-9d3a-0f6f3f0a7d11" });
    assert.deepEqual(await listed(), ["5b0c8f0e-6c60-4f2e-9d3a-0f6f3f0a7d11"]);
    assert.equal(tunnelServer.isConnected("5b0c8f0e-6c60-4f2e-9d3a-0f6f3f0a7d11"), true);
    assert.deepEqual(socket.closes, []);
  });
}

test("a socket that closes before its proof logs no connected and no disconnected line for its id", BOUND, (t) => {
  const { connect, logs } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  nonceOf(socket);
  socket.close(1001, "going away");
  assert.deepEqual(logs.filter((entry) => /Proxy (dis)?connected/.test(entry.line)), []);
});

test("a refused proof logs no connected and no disconnected line for its id", BOUND, (t) => {
  const { connect, logs } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  prove(socket, identity.proof(nonceOf(socket), "evil.example"));
  assert.deepEqual(logs.filter((entry) => /Proxy (dis)?connected/.test(entry.line)), []);
});

test("a verified connection logs connected after its proof and disconnected when it closes", BOUND, (t) => {
  const { connect, logs } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  prove(socket, identity.proof(nonceOf(socket)));
  socket.close(1001, "going away");
  const lines = logs.map((entry) => entry.line).filter((line) => /Proxy (dis)?connected/.test(line));
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Proxy connected/);
  assert.match(lines[1], /Proxy disconnected/);
});

test("a value from the request is written to the log line with JSON.stringify", BOUND, (t) => {
  const { connect, logs } = setup(t);
  const id = "legacy\n[tunnel] Proxy connected: forged";
  const socket = connect({ id });
  socket.close(1001, "going away");
  const lines = logs.map((entry) => entry.line).filter((line) => line.includes("legacy"));
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.equal(line.includes("\n"), false);
    assert.ok(line.includes(JSON.stringify(id)));
  }
});

for (const [label, mutate] of [
  ["a proof with a public key that is not 32 bytes", (proof) => ({ ...proof, publicKey: Buffer.alloc(31, 1).toString("base64url") })],
  ["a proof with a signature of another length", (proof) => ({ ...proof, signature: Buffer.alloc(10, 1).toString("base64url") })]
]) {
  test(`${label} is refused with 1008`, BOUND, (t) => {
    const { connect } = setup(t);
    const identity = makeIdentity();
    const socket = connect({ id: identity.id });
    prove(socket, mutate(identity.proof(nonceOf(socket))));
    assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  });
}

for (const [label, mutate] of [
  ["no signature", ({ publicKey }) => ({ publicKey })],
  ["a signature that is not a string", (proof) => ({ ...proof, signature: 5 })]
]) {
  test(`a proof with ${label} is no proof: it is dropped, and the connection ends at 10 seconds`, BOUND, (t) => {
    const { clientsStore, connect } = setup(t);
    const identity = makeIdentity();
    const socket = connect({ id: identity.id });
    mock.timers.tick(PROOF_TIMEOUT_MS / 2);
    prove(socket, mutate(identity.proof(nonceOf(socket))));
    mock.timers.tick(PROOF_TIMEOUT_MS / 2 - 1);
    assert.deepEqual(socket.closes, []);
    mock.timers.tick(1);
    assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof required" }]);
    assert.deepEqual(clientsStore.listClients(), []);
  });
}

test("an event of a store sent before the proof is neither stored nor answered and the connection stays open, and a valid proof after it registers the proxy", BOUND, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  const nonce = nonceOf(socket);
  socket.receive(eventFrom(proxySource(identity.id), "proxy.sync", ["~a", 2, [0, 1]], { subject: randomUUID() }));
  assert.deepEqual(socket.closes, []);
  assert.equal(socket.sent.length, 1, "the challenge");
  assert.equal(socket.readyState, 1);
  assert.equal(tunnelServer.stateOf(identity.id), null);
  assert.deepEqual(await listed(), []);
  prove(socket, identity.proof(nonce));
  assert.deepEqual(socket.closes, []);
  assert.deepEqual(await listed(), [identity.id]);
  assert.equal(tunnelServer.stateOf(identity.id), null);
});

test("a k1 connection that sends no proof is closed with 1008 identity proof required at 10 seconds and not before", BOUND, async (t) => {
  const { tunnelServer, clientsStore, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  nonceOf(socket);
  mock.timers.tick(PROOF_TIMEOUT_MS - 1);
  assert.deepEqual(socket.closes, []);
  mock.timers.tick(1);
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof required" }]);
  assert.equal(tunnelServer.isConnected(identity.id), false);
  assert.deepEqual(clientsStore.listClients(), []);
  assert.deepEqual(await listed(), []);
});

test("a valid proof stops the 10 second timer", BOUND, (t) => {
  const { connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  prove(socket, identity.proof(nonceOf(socket)));
  mock.timers.tick(PROOF_TIMEOUT_MS * 3);
  assert.deepEqual(socket.closes, []);
  assert.equal(socket.readyState, 1);
});

test("a k1 connection that closes before its proof is not closed again at 10 seconds", BOUND, (t) => {
  const { connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  nonceOf(socket);
  socket.close(1001, "going away");
  mock.timers.tick(PROOF_TIMEOUT_MS * 3);
  assert.deepEqual(socket.closes, [{ code: 1001, reason: "going away" }]);
});

test("a legacy id with no proof is accepted at once and stays open after 10 seconds", { ...BOUND }, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const legacyId = "5b0c8f0e-6c60-4f2e-9d3a-0f6f3f0a7d11";
  const socket = connect({ id: legacyId });
  assert.deepEqual(await listed(), [legacyId]);
  assert.equal(tunnelServer.isConnected(legacyId), true);
  mock.timers.tick(PROOF_TIMEOUT_MS * 3);
  assert.deepEqual(socket.closes, []);
  assert.deepEqual((await joins(socket)).first, { leaving: false });
});

test("a k1 id with no proof never replaces a verified connection", BOUND, (t) => {
  const { tunnelServer, connect } = setup(t);
  const identity = makeIdentity();
  const verified = connect({ id: identity.id });
  prove(verified, identity.proof(nonceOf(verified)));
  const silent = connect({ id: identity.id });
  mock.timers.tick(PROOF_TIMEOUT_MS);
  assert.deepEqual(silent.closes, [{ code: 1008, reason: "identity proof required" }]);
  assert.deepEqual(verified.closes, []);
  assert.equal(tunnelServer.isConnected(identity.id), true);
});

test("registerConnection keeps a verified connection and closes an unverified newcomer with 1008", { ...BOUND }, async (t) => {
  const tunnelServer = createProxyTunnelServer();
  const changes = [];
  tunnelServer.setConnectionHandler((proxyId, connected) => { changes.push([proxyId, connected]); });
  const first = fakeSocket();
  const second = fakeSocket();
  tunnelServer.registerConnection("k1-abc", first, { verified: true });
  tunnelServer.registerConnection("k1-abc", second, { verified: false });
  assert.deepEqual(second.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(first.closes, []);
  assert.equal(tunnelServer.isConnected("k1-abc"), true);
  assert.deepEqual(changes, [["k1-abc", true]]);
  // The refused newcomer closing does not take the verified connection's place away.
  assert.deepEqual(tunnelServer.connectedProxies(), [{ proxyId: "k1-abc", followsMoves: false }]);
  await settled();
  assert.ok(storeEvents(first) > 0);
  assert.equal(second.sent.length, 0);
});

test("registerConnection with no verified option is unverified and cannot replace a verified connection", BOUND, () => {
  const tunnelServer = createProxyTunnelServer();
  const first = fakeSocket();
  const second = fakeSocket();
  tunnelServer.registerConnection("k1-abc", first, { verified: true });
  tunnelServer.registerConnection("k1-abc", second);
  assert.deepEqual(second.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(first.closes, []);
});

test("registerConnection lets a verified connection replace a verified one", BOUND, () => {
  const tunnelServer = createProxyTunnelServer();
  const first = fakeSocket();
  const second = fakeSocket();
  tunnelServer.registerConnection("k1-abc", first, { verified: true });
  tunnelServer.registerConnection("k1-abc", second, { verified: true });
  assert.deepEqual(first.closes, [{ code: 1000, reason: "replaced" }]);
  assert.deepEqual(second.closes, []);
  assert.equal(tunnelServer.isConnected("k1-abc"), true);
});

test("registerConnection lets a verified connection replace an unverified one and an unverified one replace an unverified one", BOUND, () => {
  const tunnelServer = createProxyTunnelServer();
  const legacy = fakeSocket();
  const legacyAgain = fakeSocket();
  const verified = fakeSocket();
  tunnelServer.registerConnection("proxy-1", legacy);
  tunnelServer.registerConnection("proxy-1", legacyAgain);
  assert.deepEqual(legacy.closes, [{ code: 1000, reason: "replaced" }]);
  tunnelServer.registerConnection("proxy-1", verified, { verified: true });
  assert.deepEqual(legacyAgain.closes, [{ code: 1000, reason: "replaced" }]);
  assert.deepEqual(verified.closes, []);
});

test("registerConnection lets an unverified connection take the id of a verified connection that has already closed", BOUND, () => {
  const tunnelServer = createProxyTunnelServer();
  const first = fakeSocket();
  const second = fakeSocket();
  tunnelServer.registerConnection("k1-abc", first, { verified: true });
  first.close(1006, "gone");
  tunnelServer.registerConnection("k1-abc", second);
  assert.deepEqual(second.closes, []);
  assert.equal(tunnelServer.isConnected("k1-abc"), true);
});

/** Every log line of both levels, as the tests capture them. */
function captureLogs(t) {
  const lines = [];
  for (const level of ["log", "warn"]) {
    t.mock.method(console, level, (...args) => { lines.push(args.join(" ")); });
  }
  return lines;
}

const REPLACED = (id, previous, next) => `[tunnel] Proxy ${JSON.stringify(id)} replaced its connection (previous: ${previous}, new: ${next})`;

for (const [previousVerified, newVerified, previous, next] of [
  [true, true, "key proved", "key proved"],
  [false, true, "no proof", "key proved"],
  [false, false, "no proof", "no proof"]
]) {
  test(`registerConnection logs one replaced line when ${previous} is replaced by ${next}`, BOUND, (t) => {
    const lines = captureLogs(t);
    const tunnelServer = createProxyTunnelServer();
    tunnelServer.registerConnection("k1-abc", fakeSocket(), { verified: previousVerified });
    tunnelServer.registerConnection("k1-abc", fakeSocket(), { verified: newVerified });
    assert.deepEqual(lines.filter((line) => line.includes("replaced")), [REPLACED("k1-abc", previous, next)]);
  });
}

test("registerConnection writes the id of the replaced line with JSON.stringify", BOUND, (t) => {
  const lines = captureLogs(t);
  const tunnelServer = createProxyTunnelServer();
  const id = 'k1-"x\nforged line';
  tunnelServer.registerConnection(id, fakeSocket(), { verified: true });
  tunnelServer.registerConnection(id, fakeSocket(), { verified: true });
  assert.deepEqual(lines.filter((line) => line.includes("replaced")), [REPLACED(id, "key proved", "key proved")]);
  assert.equal(lines.some((line) => line.includes("\n")), false);
});

test("registerConnection logs no replaced line for a first connection, a closed previous one or a refused unverified newcomer", BOUND, (t) => {
  const lines = captureLogs(t);
  const tunnelServer = createProxyTunnelServer();
  const first = fakeSocket();
  tunnelServer.registerConnection("k1-abc", first, { verified: true });
  tunnelServer.registerConnection("k1-abc", fakeSocket(), { verified: false });
  first.close(1000, "gone");
  tunnelServer.registerConnection("k1-abc", fakeSocket(), { verified: true });
  const closedUnregistered = fakeSocket();
  closedUnregistered.readyState = 3;
  tunnelServer.registerConnection("k1-other", closedUnregistered, { verified: true });
  tunnelServer.registerConnection("k1-other", fakeSocket(), { verified: true });
  assert.deepEqual(lines.filter((line) => line.includes("replaced")), []);
});

test("a valid proof of the same key logs the replaced line once through the route", BOUND, (t) => {
  const { connect, logs } = setup(t);
  const identity = makeIdentity();
  const first = connect({ id: identity.id });
  prove(first, identity.proof(nonceOf(first)));
  const second = connect({ id: identity.id });
  prove(second, identity.proof(nonceOf(second)));
  assert.deepEqual(logs.map((entry) => entry.line).filter((line) => line.includes("replaced its connection")), [REPLACED(identity.id, "key proved", "key proved")]);
});

test("a proof from an unverified newcomer against a verified connection logs no replaced line through the route", BOUND, (t) => {
  const { connect, logs } = setup(t);
  const real = makeIdentity();
  const attacker = makeIdentity();
  const first = connect({ id: real.id });
  prove(first, real.proof(nonceOf(first)));
  const second = connect({ id: real.id });
  prove(second, attacker.proof(nonceOf(second)));
  assert.deepEqual(logs.filter((entry) => entry.line.includes("replaced")), []);
});

for (const value of [
  "webauth.courses/path",
  "user:pw@webauth.courses",
  "https://webauth.courses",
  "web auth.courses",
  "web\tauth.courses",
  "web\nauth.courses",
  "webauth.courses\nforged line",
  "webauth.courses?x=1",
  "webauth.courses#top",
  "webauth.courses\\path",
  "["
]) {
  test(`SERVER_PUBLIC_HOST ${JSON.stringify(value)} is reported as invalid, quoted, and every k1 proof is refused`, BOUND, async (t) => {
    const { tunnelServer, clientsStore, connect, listed, logs } = setup(t, { publicHost: value });
    const identity = makeIdentity();
    const socket = connect({ id: identity.id });
    // Signed over the host part, so only the value's validity can refuse it.
    prove(socket, identity.proof(nonceOf(socket), HOST));
    assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
    assert.equal(tunnelServer.isConnected(identity.id), false);
    assert.deepEqual(clientsStore.listClients(), []);
    assert.deepEqual(await listed(), []);
    const warnings = logs.filter((entry) => entry.level === "warn" && entry.line.includes("SERVER_PUBLIC_HOST"));
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].line.includes(`SERVER_PUBLIC_HOST is invalid: ${JSON.stringify(value)}`), warnings[0].line);
    assert.equal(warnings[0].line.includes("not set"), false);
    assert.equal(warnings[0].line.includes("\n"), false);
  });
}

test("a legacy id is still accepted when SERVER_PUBLIC_HOST is invalid", BOUND, async (t) => {
  const { tunnelServer, connect, listed } = setup(t, { publicHost: "webauth.courses/path" });
  const legacyId = "5b0c8f0e-6c60-4f2e-9d3a-0f6f3f0a7d11";
  const socket = connect({ id: legacyId });
  assert.deepEqual(await listed(), [legacyId]);
  assert.equal(tunnelServer.isConnected(legacyId), true);
  assert.deepEqual(socket.closes, []);
});

test("an unset SERVER_PUBLIC_HOST is still reported as not set, not as invalid", BOUND, (t) => {
  const { connect, logs } = setup(t, { publicHost: "   " });
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  prove(socket, identity.proof(nonceOf(socket)));
  const warnings = logs.filter((entry) => entry.level === "warn" && entry.line.includes("SERVER_PUBLIC_HOST"));
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].line.includes("SERVER_PUBLIC_HOST is not set"), warnings[0].line);
  assert.equal(warnings[0].line.includes("invalid"), false);
});

test("a SERVER_PUBLIC_HOST with surrounding whitespace is a valid host", BOUND, async (t) => {
  const { connect, listed } = setup(t, { publicHost: "  webauth.courses \n" });
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  prove(socket, identity.proof(nonceOf(socket)));
  assert.deepEqual(socket.closes, []);
  assert.deepEqual(await listed(), [identity.id]);
});
