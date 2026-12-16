/**
 * @file A proxy tunnel with a `k1-` id is registered only after a valid proof
 * of its Ed25519 key (torrent-tv/meta#475). The proofs here are made with
 * `node:crypto` from the wire contract alone: the proof text is
 * `torrent-tv proxy tunnel v1\n<nonce>\n<host>`, the id is `k1-` plus the hex
 * SHA-256 of the 32-byte raw public key. The proxy socket is a fake.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import test, { mock } from "node:test";
import { handleApiProxyClientsGet } from "../routes/api/proxy-clients/get.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";

const HOST = "webauth.courses";
const PROOF_TIMEOUT_MS = 10_000;
const BOUND = { timeout: 5_000 };

/** A new Ed25519 identity: its id, its raw public key and a signer. */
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
        type: "identity-proof",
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
function setup(t) {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const tunnelServer = createProxyTunnelServer();
  const clientsStore = createProxyClientsStore();
  const signals = [];
  tunnelServer.setSignalHandler((sessionId, signal) => { signals.push({ sessionId, signal }); });
  const connect = ({ id, host = HOST, name = "Living room" }) => {
    const socket = fakeSocket();
    const headers = { ...(host === null ? {} : { host }), "x-proxy-id": id, "x-proxy-name": name, "x-proxy-base-url": "http://192.168.1.5:3000" };
    handleWsProxyTunnel(socket, { headers }, { tunnelServer, clientsStore, serverToken: "" });
    return socket;
  };
  const listed = async () => {
    const reply = { send(body) { reply.body = body; return reply; } };
    await handleApiProxyClientsGet({}, reply, { clientsStore, tunnelServer });
    return reply.body.clients.map((client) => client.id);
  };
  return { tunnelServer, clientsStore, signals, connect, listed };
}

/** The nonce the server sent as its challenge. */
function nonceOf(socket) {
  const challenge = socket.sent.find((message) => message.type === "identity-challenge");
  assert.ok(challenge, "the server sent no identity-challenge");
  assert.equal(typeof challenge.nonce, "string");
  assert.equal(Buffer.from(challenge.nonce, "base64url").length, 32);
  assert.match(challenge.nonce, /^[A-Za-z0-9_-]+$/);
  return challenge.nonce;
}

const proofSignal = { sessionId: "s1", signal: { type: "answer", sdp: "v=0" } };

test("a k1 proxy that has not proved its key is not listed and no signal reaches it or comes from it", { todo: "AC-2", ...BOUND }, async (t) => {
  const { tunnelServer, signals, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  nonceOf(socket);
  assert.deepEqual(await listed(), []);
  assert.equal(tunnelServer.isConnected(identity.id), false);
  tunnelServer.sendSignal(identity.id, "s1", { type: "offer", sdp: "v=0" });
  socket.receive({ type: "signal", ...proofSignal });
  assert.equal(socket.sent.some((message) => message.type === "signal"), false);
  assert.deepEqual(signals, []);
});

test("a k1 proxy that sent a valid proof is listed and signals flow both ways", { todo: "AC-2", ...BOUND }, async (t) => {
  const { tunnelServer, signals, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  socket.receive(identity.proof(nonceOf(socket)));
  assert.deepEqual(await listed(), [identity.id]);
  assert.equal(tunnelServer.isConnected(identity.id), true);
  assert.deepEqual(socket.closes, []);
  tunnelServer.sendSignal(identity.id, "s1", { type: "offer", sdp: "v=0" });
  assert.deepEqual(socket.sent.filter((message) => message.type === "signal"), [{ type: "signal", sessionId: "s1", signal: { type: "offer", sdp: "v=0" } }]);
  socket.receive({ type: "signal", ...proofSignal });
  assert.deepEqual(signals, [proofSignal]);
});

test("the name and base URL of a k1 proxy are stored only after its proof", { todo: "AC-2", ...BOUND }, (t) => {
  const { clientsStore, connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, name: "Living room" });
  assert.deepEqual(clientsStore.listClients(), []);
  socket.receive(identity.proof(nonceOf(socket)));
  const [record] = clientsStore.listClients();
  assert.equal(record.id, identity.id);
  assert.equal(record.name, "Living room");
  assert.equal(record.baseUrl, "http://192.168.1.5:3000");
});

test("a proof made with another key for the id of a verified proxy closes the newcomer with 1008 and leaves the first connection open", { todo: "AC-3", ...BOUND }, async (t) => {
  const { tunnelServer, signals, connect, listed } = setup(t);
  const real = makeIdentity();
  const attacker = makeIdentity();
  const first = connect({ id: real.id });
  first.receive(real.proof(nonceOf(first)));
  const second = connect({ id: real.id });
  second.receive(attacker.proof(nonceOf(second)));
  assert.deepEqual(second.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(first.closes, []);
  assert.equal(first.readyState, 1);
  assert.equal(tunnelServer.isConnected(real.id), true);
  assert.deepEqual(await listed(), [real.id]);
  tunnelServer.sendSignal(real.id, "s1", { type: "offer", sdp: "v=0" });
  assert.equal(first.sent.filter((message) => message.type === "signal").length, 1);
  assert.equal(second.sent.filter((message) => message.type === "signal").length, 0);
  second.receive({ type: "signal", ...proofSignal });
  assert.deepEqual(signals, []);
});

test("a proof made by the key of the id for the id of another proxy is refused", { todo: "AC-3", ...BOUND }, async (t) => {
  const { connect, listed } = setup(t);
  const real = makeIdentity();
  const attacker = makeIdentity();
  const socket = connect({ id: real.id });
  // A valid signature by its own key, over the right nonce and host, but the key is not the one of the id.
  socket.receive({ ...attacker.proof(nonceOf(socket)), publicKey: attacker.publicKey });
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(await listed(), []);
});

test("a connection verified through the route cannot be replaced by an unverified one", { todo: "AC-3", ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  const identity = makeIdentity();
  const verified = connect({ id: identity.id });
  verified.receive(identity.proof(nonceOf(verified)));
  const intruder = fakeSocket();
  tunnelServer.registerConnection(identity.id, intruder);
  assert.deepEqual(intruder.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.deepEqual(verified.closes, []);
  assert.equal(tunnelServer.isConnected(identity.id), true);
});

test("a valid proof of the same key replaces the earlier connection of that proxy as replaced", { todo: "AC-3", ...BOUND }, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const identity = makeIdentity();
  const first = connect({ id: identity.id });
  first.receive(identity.proof(nonceOf(first)));
  const second = connect({ id: identity.id });
  second.receive(identity.proof(nonceOf(second)));
  assert.deepEqual(first.closes, [{ code: 1000, reason: "replaced" }]);
  assert.deepEqual(second.closes, []);
  assert.equal(tunnelServer.isConnected(identity.id), true);
  assert.deepEqual(await listed(), [identity.id]);
});

test("a signature over another host is refused with 1008 and nothing is registered", { todo: "AC-4", ...BOUND }, async (t) => {
  const { tunnelServer, clientsStore, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, host: HOST });
  socket.receive(identity.proof(nonceOf(socket), "evil.example"));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.equal(tunnelServer.isConnected(identity.id), false);
  assert.deepEqual(clientsStore.listClients(), []);
  assert.deepEqual(await listed(), []);
});

test("a signature over another nonce is refused with 1008 and nothing is registered", { todo: "AC-4", ...BOUND }, async (t) => {
  const { tunnelServer, clientsStore, connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  nonceOf(socket);
  socket.receive(identity.proof(Buffer.alloc(32, 7).toString("base64url")));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  assert.equal(tunnelServer.isConnected(identity.id), false);
  assert.deepEqual(clientsStore.listClients(), []);
});

test("a proof made for the nonce of another connection is refused", { todo: "AC-4", ...BOUND }, (t) => {
  const { connect } = setup(t);
  const identity = makeIdentity();
  const other = connect({ id: identity.id });
  const socket = connect({ id: identity.id });
  assert.notEqual(nonceOf(other), nonceOf(socket));
  socket.receive(identity.proof(nonceOf(other)));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
});

test("the Host header is read in lower case: a proof over the lower-case host is accepted for a mixed-case header", { todo: "AC-4", ...BOUND }, async (t) => {
  const { connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, host: "WebAuth.Courses:8443" });
  socket.receive(identity.proof(nonceOf(socket), "webauth.courses:8443"));
  assert.deepEqual(socket.closes, []);
  assert.deepEqual(await listed(), [identity.id]);
});

test("a proof over the host without its port is refused when the Host header carries a port", { todo: "AC-4", ...BOUND }, (t) => {
  const { connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, host: "webauth.courses:8443" });
  socket.receive(identity.proof(nonceOf(socket), "webauth.courses"));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
});

test("a request with no Host header cannot pass a proof", { todo: "AC-4", ...BOUND }, (t) => {
  const { connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id, host: null });
  socket.receive(identity.proof(nonceOf(socket), ""));
  assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
});

for (const [label, mutate] of [
  ["a proof with no signature", (proof) => ({ type: proof.type, publicKey: proof.publicKey })],
  ["a proof with a public key that is not 32 bytes", (proof) => ({ ...proof, publicKey: Buffer.alloc(31, 1).toString("base64url") })],
  ["a proof with a signature that is not a string", (proof) => ({ ...proof, signature: 5 })],
  ["a proof with a signature of another length", (proof) => ({ ...proof, signature: Buffer.alloc(10, 1).toString("base64url") })]
]) {
  test(`${label} is refused with 1008`, { todo: "AC-4", ...BOUND }, (t) => {
    const { connect } = setup(t);
    const identity = makeIdentity();
    const socket = connect({ id: identity.id });
    socket.receive(mutate(identity.proof(nonceOf(socket))));
    assert.deepEqual(socket.closes, [{ code: 1008, reason: "identity proof failed" }]);
  });
}

test("a proxy-state sent before the proof is neither stored nor relayed and the connection stays open, and a valid proof after it registers the proxy", { todo: "AC-2", ...BOUND }, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  const nonce = nonceOf(socket);
  socket.receive({ type: "proxy-state", metrics: { cpuLoad: 0.5 }, holds: [] });
  assert.deepEqual(socket.closes, []);
  assert.equal(socket.readyState, 1);
  assert.equal(tunnelServer.stateOf(identity.id), null);
  assert.deepEqual(await listed(), []);
  socket.receive(identity.proof(nonce));
  assert.deepEqual(socket.closes, []);
  assert.deepEqual(await listed(), [identity.id]);
  assert.equal(tunnelServer.stateOf(identity.id), null);
});

test("a k1 connection that sends no proof is closed with 1008 identity proof required at 10 seconds and not before", { todo: "AC-5", ...BOUND }, async (t) => {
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

test("a valid proof stops the 10 second timer", { todo: "AC-5", ...BOUND }, (t) => {
  const { connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  socket.receive(identity.proof(nonceOf(socket)));
  mock.timers.tick(PROOF_TIMEOUT_MS * 3);
  assert.deepEqual(socket.closes, []);
  assert.equal(socket.readyState, 1);
});

test("a k1 connection that closes before its proof is not closed again at 10 seconds", { todo: "AC-5", ...BOUND }, (t) => {
  const { connect } = setup(t);
  const identity = makeIdentity();
  const socket = connect({ id: identity.id });
  nonceOf(socket);
  socket.close(1001, "going away");
  mock.timers.tick(PROOF_TIMEOUT_MS * 3);
  assert.deepEqual(socket.closes, [{ code: 1001, reason: "going away" }]);
});

test("a legacy id with no proof is accepted at once and stays open after 10 seconds", BOUND, async (t) => {
  const { tunnelServer, connect, listed } = setup(t);
  const legacyId = "5b0c8f0e-6c60-4f2e-9d3a-0f6f3f0a7d11";
  const socket = connect({ id: legacyId });
  assert.deepEqual(await listed(), [legacyId]);
  assert.equal(tunnelServer.isConnected(legacyId), true);
  mock.timers.tick(PROOF_TIMEOUT_MS * 3);
  assert.deepEqual(socket.closes, []);
  tunnelServer.sendSignal(legacyId, "s1", { type: "offer", sdp: "v=0" });
  assert.equal(socket.sent.filter((message) => message.type === "signal").length, 1);
});

test("a k1 id with no proof never replaces a verified connection", { todo: "AC-5", ...BOUND }, (t) => {
  const { tunnelServer, connect } = setup(t);
  const identity = makeIdentity();
  const verified = connect({ id: identity.id });
  verified.receive(identity.proof(nonceOf(verified)));
  const silent = connect({ id: identity.id });
  mock.timers.tick(PROOF_TIMEOUT_MS);
  assert.deepEqual(silent.closes, [{ code: 1008, reason: "identity proof required" }]);
  assert.deepEqual(verified.closes, []);
  assert.equal(tunnelServer.isConnected(identity.id), true);
});

test("registerConnection keeps a verified connection and closes an unverified newcomer with 1008", { todo: "AC-5", ...BOUND }, (t) => {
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
  tunnelServer.sendSignal("k1-abc", "s1", { type: "offer", sdp: "v=0" });
  assert.equal(first.sent.length, 1);
  assert.equal(second.sent.length, 0);
});

test("registerConnection with no verified option is unverified and cannot replace a verified connection", { todo: "AC-5", ...BOUND }, () => {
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
