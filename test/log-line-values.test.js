/**
 * @file Every value from outside stands on one line of the server's log, with
 * a bounded length (torrent-tv/meta#574, criterion 2.6; `log-lines`). The
 * routes and services are the real ones; the sockets, replies and `fetch` are
 * fakes, so no case connects to anything.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import test from "node:test";
import { handleApiClientLogsPost } from "../routes/api/client-logs/post.js";
import { handleApiProxyClientsChoosePost } from "../routes/api/proxy-clients/choose/post.js";
import { handleWsProxyTunnel } from "../routes/ws/proxy-tunnel/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createReachabilityProber } from "../services/reachability-prober.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";
import { eventFrom, proxySource } from "./fixtures/contract-events.js";

const BOUND = { timeout: 5_000 };

function keepLines(t) {
  const lines = [];
  for (const level of ["log", "warn", "error"]) t.mock.method(console, level, (line) => { lines.push(line); });
  return lines;
}

const fakeReply = () => {
  const reply = { raw: new EventEmitter() };
  reply.code = () => reply;
  reply.send = () => reply;
  return reply;
};

// A page's own log lines.

const ENTRY = { ts: "12:34:56.789", level: "warn", msg: "ready" };
const PAGE = { tag: "iPhone/Safari", sessionId: "abcdef01", signalSessionId: "0123abcd", seq: 7 };

/** The lines the server writes for one line of a page. */
async function pageLines(t, page, entry) {
  const lines = keepLines(t);
  await handleApiClientLogsPost({ body: { ...PAGE, ...page, lines: [{ ...ENTRY, ...entry }] } }, fakeReply());
  return lines;
}

const pageLine = ({ tag, sessionId, signalSessionId, ts, level, msg }) =>
  `[client ${tag} ${sessionId} sig=${signalSessionId} batch=7] ${ts} ${level}: ${msg}`;

const CONTROLS = [..."\0\t\n\v\f\r\u001b\u001f\u007f"];

for (const [field, length] of [["tag", 40], ["sessionId", 16], ["signalSessionId", 36], ["ts", 16], ["level", 8], ["msg", 2000]]) {
  test(`a control character in the ${field} of a page's line is written as a space`, { ...BOUND }, async (t) => {
    for (const control of CONTROLS) {
      const lines = await pageLines(t, { [field]: `a${control}b` }, { [field]: `a${control}b` });
      assert.deepEqual(lines, [pageLine({ ...PAGE, ...ENTRY, [field]: "a b" })], JSON.stringify(control));
    }
  });

  test(`the ${field} of a page's line is cut to ${length} characters`, { ...BOUND }, async (t) => {
    const longest = "x".repeat(length);
    for (const value of [longest, `${longest}y`]) {
      assert.deepEqual(await pageLines(t, { [field]: value }, { [field]: value }), [pageLine({ ...PAGE, ...ENTRY, [field]: longest })]);
    }
  });
}

test("quotes, backslashes and letters of any language stay in a page's line as they were sent", { ...BOUND }, async (t) => {
  const msg = String.raw`фильм "Зеркало" C:\films {"a":1} é 映画`;
  assert.deepEqual(await pageLines(t, {}, { msg }), [pageLine({ ...PAGE, ...ENTRY, msg })]);
});

// A proxy a page could not reach.

async function choiceLines(t, tried) {
  const lines = keepLines(t);
  await handleApiProxyClientsChoosePost({ body: { tried }, headers: {}, ip: "127.0.0.1", raw: new EventEmitter() }, fakeReply(), {
    clientsStore: createProxyClientsStore(),
    tunnelServer: createProxyTunnelServer()
  });
  return lines;
}

test("the line of a proxy a page could not reach holds its id and error escaped", { ...BOUND }, async (t) => {
  assert.deepEqual(
    await choiceLines(t, [{ id: 'a\n"b\u001b\\cdef', error: 'no\r\n[tunnel] "answer"' }, { id: "k1-0123456789", error: "ICE failed" }]),
    [
      String.raw`[proxy-choice] a viewer could not connect to proxy "a\n\"b\u001b\\cd": "no\r\n[tunnel] \"answer\""`,
      '[proxy-choice] a viewer could not connect to proxy "k1-01234": "ICE failed"'
    ]
  );
});

test("the line of a proxy a page could not reach holds 300 characters of the error, and none as an empty text", { ...BOUND }, async (t) => {
  const longest = "x".repeat(300);
  assert.deepEqual(
    await choiceLines(t, [{ id: "p", error: longest }, { id: "p", error: `${longest}y` }, { id: "p" }, { id: "p", error: null }]),
    [longest, longest, "", ""].map((error) => `[proxy-choice] a viewer could not connect to proxy "p": "${error}"`)
  );
});

// A choice that narrowed the pool.

const HELD_FILM = "a".repeat(40);

/** The lines written for a choice among connected proxies, each `[id, holds the film, encodeSpeedX]`. */
async function narrowedChoiceLines(t, proxies) {
  keepLines(t);
  const deps = { tunnelServer: createProxyTunnelServer(), clientsStore: createProxyClientsStore() };
  for (const [id, holds, encodeSpeedX = 3] of proxies) {
    const socket = fakeSocket();
    handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id, "x-proxy-base-url": "http://192.168.1.7:9090" } }, { ...deps, serverToken: "" });
    socket.emit("message", Buffer.from(JSON.stringify({
      type: "proxy-state",
      metrics: { cpuLoad: 0.2, memFree: 0.5, encodeSpeedX },
      holds: holds ? [{ infoHash: HELD_FILM, progress: 1, bytes: 1, wholeFiles: [] }] : []
    })));
  }
  const lines = keepLines(t);
  await handleApiProxyClientsChoosePost({ body: { infoHash: HELD_FILM }, headers: {}, ip: "127.0.0.1", raw: new EventEmitter() }, fakeReply(), deps);
  return lines;
}

test("the line of a narrowed choice holds the proxy id escaped and cut, the size of the pool and the reason", { ...BOUND }, async (t) => {
  assert.deepEqual(
    await narrowedChoiceLines(t, [['a\n"b\u001b\\cdef', true], ["second-holder", true], ["without-the-film", false]]),
    [String.raw`[proxy-choice] chose "a\n\"b\u001b\\cd" of 2, narrowed by content`]
  );
});

test("the line of a choice narrowed twice joins the reasons", { ...BOUND }, async (t) => {
  assert.deepEqual(
    await narrowedChoiceLines(t, [["no-room", false, 0.9], ["holder", true], ["without-the-film", false]]),
    ['[proxy-choice] chose "holder" of 1, narrowed by room+content']
  );
});

test("a choice that narrowed nothing, or found no proxy, writes no line", { ...BOUND }, async (t) => {
  assert.deepEqual(await narrowedChoiceLines(t, [["one", true], ["two", true]]), []);
  assert.deepEqual(await narrowedChoiceLines(t, []), []);
});

// A proxy id.

const ID_LENGTH = 200;
const FORGED = 'proxy\n[tunnel] "other"';
const LONGEST = "p".repeat(ID_LENGTH);

/** Each id, and how a line holds it. */
const IDS = [[FORGED, JSON.stringify(FORGED)], [LONGEST, `"${LONGEST}"`], [`${LONGEST}q`, `"${LONGEST}"`]];

function fakeSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.send = () => {};
  socket.close = () => { socket.readyState = 2; };
  return socket;
}

/** The lines written when the proxy `id` reports `endpoint` over its tunnel and the check has ended. */
async function reportLines(t, id, endpoint, clientsStore) {
  const lines = keepLines(t);
  const tunnelServer = createProxyTunnelServer();
  const prober = createReachabilityProber({ clientsStore, tunnelServer });
  let checked = null;
  tunnelServer.setEndpointHandler((proxyId, reported) => { checked = prober.probe(proxyId, reported); });
  const socket = fakeSocket();
  tunnelServer.registerConnection(id, socket);
  socket.emit("message", Buffer.from(JSON.stringify({ type: "proxy-endpoint", endpoint })));
  await checked;
  return lines;
}

for (const [what, endpoint, end] of [
  ["not public", { externalIp: "127.0.0.1", externalPort: 9090, protocol: "TCP" }, "127.0.0.1 is not a public address; reachable=false"],
  ["not to be requested", { externalIp: null, externalPort: 9090, protocol: "TCP" },
    'endpoint not HTTP-probeable ({"externalIp":null,"externalPort":9090,"protocol":"TCP"}); reachable=unknown'],
  ["requested", { externalIp: "8.8.8.8", externalPort: 9090, protocol: "TCP" }, "http://8.8.8.8:9090/healthz → reachable (0ms)"]
]) {
  test(`the line of an address that is ${what} holds the proxy id escaped and cut`, { ...BOUND }, async (t) => {
    t.mock.method(globalThis, "fetch", async () => ({ status: 200 }));
    t.mock.method(Date, "now", () => 1_000_000);
    for (const [id, written] of IDS) {
      assert.deepEqual(await reportLines(t, id, endpoint, createProxyClientsStore()), [`[reachability] ${written}: ${end}`]);
    }
  });
}

test("the line of a check that fails holds the proxy id escaped and cut", { ...BOUND }, async (t) => {
  const clientsStore = { ...createProxyClientsStore(), setReachability() { throw new Error("fake failure"); } };
  for (const [id, written] of IDS) {
    const lines = await reportLines(t, id, { externalIp: null, externalPort: 9090, protocol: "TCP" }, clientsStore);
    assert.deepEqual(lines, [`[reachability] ${written}: check failed ("fake failure")`]);
  }
});

test("each line of a tunnel's life holds the proxy id escaped and cut", { ...BOUND }, (t) => {
  for (const [id, written] of IDS) {
    const lines = keepLines(t);
    const deps = { tunnelServer: createProxyTunnelServer(), clientsStore: createProxyClientsStore(), serverToken: "" };
    const connect = () => {
      const socket = fakeSocket();
      handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id } }, deps);
      return socket;
    };
    connect();
    const socket = connect();
    socket.emit("message", Buffer.from("{}"));
    socket.emit("message", Buffer.from('{"type":"signal"}'));
    socket.emit("message", Buffer.from('{"type":"proxy-endpoint","endpoint":7}'));
    socket.emit("close", 1000, Buffer.from("shutdown"));
    const connected = `[tunnel] Proxy connected: ${written} (legacy, no proof)`;
    assert.deepEqual(lines, [
      connected,
      connected,
      `[tunnel] Proxy ${written} replaced its connection (previous: no proof, new: no proof)`,
      `[contract] dropped type=- reason=type path=/type from=${written}`,
      `[tunnel] ${written}: message dropped ("signal": sessionId)`,
      `[reachability] ${written}: endpoint refused (endpoint)`,
      `[tunnel] Proxy disconnected: ${written} (code 1000, "shutdown")`
    ]);
  }
});

test("the lines of a key that is not proved hold the proxy id escaped and cut", { ...BOUND }, (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const [id, written] of IDS.map(([text]) => [`k1-${text}`, JSON.stringify(`k1-${text}`.slice(0, ID_LENGTH))])) {
    const lines = keepLines(t);
    const deps = { tunnelServer: createProxyTunnelServer(), clientsStore: createProxyClientsStore(), serverToken: "", publicHost: "server.example" };
    const [silent, wrong] = [fakeSocket(), fakeSocket()];
    for (const socket of [silent, wrong]) handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id } }, deps);
    const proof = eventFrom(proxySource(id), "identity.proof", { publicKey: "a", signature: "a" }, { causationid: randomUUID() });
    wrong.emit("message", Buffer.from(JSON.stringify(proof)));
    t.mock.timers.tick(10_000);
    assert.equal(lines.length, 2);
    assert.ok(lines[0].startsWith(`[tunnel] Identity proof failed for ${written}: `), lines[0]);
    assert.ok(lines[1].startsWith(`[tunnel] No identity proof from ${written} within `), lines[1]);
  }
});
