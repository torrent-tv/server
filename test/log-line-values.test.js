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
import { TunnelProxy, stateOf, tunnelSocket } from "./fixtures/tunnel-proxy.js";
import { settled } from "./fixtures/turns.js";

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
      String.raw`[proxy-choice] a viewer could not use proxy "a\n\"b\u001b\\cd": "no\r\n[tunnel] \"answer\""`,
      '[proxy-choice] a viewer could not use proxy "k1-01234": "ICE failed"'
    ]
  );
});

test("the line of a proxy a page could not reach holds 300 characters of the error, and none as an empty text", { ...BOUND }, async (t) => {
  const longest = "x".repeat(300);
  assert.deepEqual(
    await choiceLines(t, [{ id: "p", error: longest }, { id: "p", error: `${longest}y` }, { id: "p" }, { id: "p", error: null }]),
    [longest, longest, "", ""].map((error) => `[proxy-choice] a viewer could not use proxy "p": "${error}"`)
  );
});

/** Gives a fake tunnel the stores of a proxy that has written its state. */
function saysOf(socket, id, state) {
  const proxy = new TunnelProxy({ id });
  proxy.write({ state });
  proxy.joins(socket);
}

// A choice that narrowed the pool.

const HELD_FILM = "a".repeat(40);

/** The lines written for a choice among connected proxies, each `[id, holds the film, encodeSpeedX]`. */
async function narrowedChoiceLines(t, proxies) {
  keepLines(t);
  const deps = { tunnelServer: createProxyTunnelServer(), clientsStore: createProxyClientsStore() };
  for (const [id, holds, encodeSpeedX = 3] of proxies) {
    const socket = tunnelSocket();
    handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id, "x-proxy-base-url": "http://192.168.1.7:9090" } }, { ...deps, serverToken: "" });
    saysOf(socket, id, stateOf({ encodeSpeedX, holds: holds ? [{ infoHash: HELD_FILM, progress: 1, bytes: 1, wholeFiles: [] }] : [] }));
  }
  await settled();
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

// A choice with a stated torrent.

const STATED = { bodyBytes: 925_204, values: 2_355 };

/** The lines written for a choice with a stated torrent among connected proxies, each `[id, metrics]`. */
async function torrentChoiceLines(t, proxies) {
  keepLines(t);
  const deps = { tunnelServer: createProxyTunnelServer(), clientsStore: createProxyClientsStore() };
  for (const [id, metrics] of proxies) {
    const socket = tunnelSocket();
    handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id, "x-proxy-base-url": "http://192.168.1.7:9090" } }, { ...deps, serverToken: "" });
    saysOf(socket, id, stateOf(metrics));
  }
  await settled();
  const lines = keepLines(t);
  await handleApiProxyClientsChoosePost({ body: { torrent: STATED }, headers: {}, ip: "127.0.0.1", raw: new EventEmitter() }, fakeReply(), deps);
  return lines;
}

test("the line of a choice with a torrent holds its size and what the proxy takes, in KiB and values", { ...BOUND }, async (t) => {
  assert.deepEqual(await torrentChoiceLines(t, [["one", { takesBodyBytes: 8_107_791, takesValues: 99_668 }]]),
    ['[proxy-choice] chose "one" of 1; torrent 904 KiB, 2355 value(s); it takes 7917 KiB, 99668 value(s)']);
});

test("the line of a choice with a torrent says that a proxy did not state what it takes", { ...BOUND }, async (t) => {
  assert.deepEqual(await torrentChoiceLines(t, [["old", {}]]),
    ['[proxy-choice] chose "old" of 1; torrent 904 KiB, 2355 value(s); it takes not stated KiB, not stated value(s)']);
});

test("the line of a choice narrowed by memory names the reason before the numbers", { ...BOUND }, async (t) => {
  assert.deepEqual(await torrentChoiceLines(t, [["short", { takesBodyBytes: 1, takesValues: 1 }], ["enough", { takesBodyBytes: 8_107_791, takesValues: 99_668 }]]),
    ['[proxy-choice] chose "enough" of 1, narrowed by memory; torrent 904 KiB, 2355 value(s); it takes 7917 KiB, 99668 value(s)']);
});

test("a choice with a torrent that found no proxy writes no line", { ...BOUND }, async (t) => {
  assert.deepEqual(await torrentChoiceLines(t, []), []);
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

/** The lines about addresses written when the proxy `id` writes `endpoint` in its store and the check has ended. */
async function reportLines(t, id, endpoint, clientsStore) {
  const lines = keepLines(t);
  const tunnelServer = createProxyTunnelServer();
  const prober = createReachabilityProber({ clientsStore, tunnelServer });
  let checked = null;
  tunnelServer.setEndpointHandler((proxyId, reported) => { checked = prober.probe(proxyId, reported); });
  const socket = tunnelSocket();
  tunnelServer.registerConnection(id, socket);
  const proxy = new TunnelProxy({ id });
  proxy.write({ endpoint });
  proxy.joins(socket);
  await settled();
  await checked;
  return lines.filter((line) => line.startsWith("[reachability]"));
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

test("each line of a tunnel's life holds the proxy id escaped and cut", { ...BOUND }, async (t) => {
  for (const [id, written] of IDS) {
    const lines = keepLines(t);
    const deps = { tunnelServer: createProxyTunnelServer(), clientsStore: createProxyClientsStore(), serverToken: "" };
    const connect = () => {
      const socket = tunnelSocket();
      handleWsProxyTunnel(socket, { headers: { "x-proxy-id": id } }, deps);
      return socket;
    };
    connect();
    const socket = connect();
    socket.emit("message", Buffer.from("{}"));
    socket.emit("message", Buffer.from('{"type":"can-serve-response"}'));
    const proxy = new TunnelProxy({ id });
    proxy.write({ endpoint: { externalIp: "no-address", externalPort: 9090, protocol: "TCP" } });
    proxy.joins(socket);
    await settled();
    socket.emit("close", 1000, Buffer.from("shutdown"));
    const connected = `[tunnel] Proxy connected: ${written} (legacy, no proof)`;
    assert.deepEqual(lines.filter((line) => /[\n\r]/.test(line)), [], "every line is one line");
    assert.deepEqual(lines.filter((line) => !line.startsWith("[sync]")), [
      connected,
      connected,
      `[tunnel] Proxy ${written} replaced its connection (previous: no proof, new: no proof)`,
      `[contract] dropped type=- reason=type path=/type from=${written}`,
      `[contract] dropped type=can-serve-response reason=type path=/type from=${written}`,
      `[reachability] ${written}: endpoint refused (externalIp)`,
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

const TRACE_OWNER = "browser-fallback";
const validActualTrace = { version: 2, producer: "browser", incarnation: TRACE_OWNER, sequence: 2, at: 10,
  event: "action", phase: "begin", page: TRACE_OWNER, action: "frame-1", revision: 0, originAt: 10 };
const asTraceLine = value => `[wait-trace] ${JSON.stringify(value)}`;

test("actual evidence preserves a valid browser trace whole at the fallback server route", BOUND, async t => {
  const msg = asTraceLine(validActualTrace);
  const lines = await pageLines(t, {}, { msg });
  assert.deepEqual(lines, [pageLine({ ...PAGE, ...ENTRY, msg })]);
});

for (const [description, trace, forbidden] of [
  ["a foreign producer", asTraceLine({ ...validActualTrace, producer: "proxy", action: "foreign-action" }), "foreign-action"],
  ["a mismatched page", asTraceLine({ ...validActualTrace, page: "wrong-page", action: "mismatched-action" }), "mismatched-action"],
  ["an unapproved private identity", asTraceLine({ ...validActualTrace, action: "https://private-test-token@10.0.0.2/private-film.mkv" }), "private-test-token"],
  ["malformed trace JSON", '[wait-trace] {"version":2,"secret":"malformed-test-token"', "malformed-test-token"],
  ["an unknown trace property", asTraceLine({ ...validActualTrace, secret: "unknown-property-token" }), "unknown-property-token"]
]) {
  test(`actual evidence rejects ${description} at the fallback server route without logging the raw value`, BOUND, async t => {
    const lines = await pageLines(t, {}, { msg: trace });
    assert.ok(!lines.some(line => line.includes(forbidden)), "invalid trace payload must never be echoed to the server log");
    assert.ok(lines.some(line => /(?:loss|invalid|dropped|reject)/i.test(line)), "discarding malformed actual evidence is visible");
  });
}

test("actual evidence reports an oversized fallback trace as loss rather than clipping private content",
  BOUND, async t => {
    const msg = asTraceLine({ ...validActualTrace, action: `private-oversize-token-${"x".repeat(2200)}` });
    const lines = await pageLines(t, {}, { msg });
    assert.ok(!lines.some(line => line.includes("private-oversize-token")));
    assert.ok(lines.some(line => /loss.*size/i.test(line)), "the real receiver marks its size limit instead of writing clipped JSON");
  });

test("legacy wait trace lines remain readable at the fallback server route", BOUND, async t => {
  const msg = asTraceLine({ version: 1, event: "action", wait: "legacy", phase: "begin", process: "A0" });
  assert.deepEqual(await pageLines(t, {}, { msg }), [pageLine({ ...PAGE, ...ENTRY, msg })]);
});

const validClockTrace = { version: 2, producer: "browser", incarnation: TRACE_OWNER, sequence: 3, at: 200,
  event: "clock", page: TRACE_OWNER, action: "frame-1", revision: 0, seekId: "seek-a", request: "request-1", epoch: "7", owner: "proxy",
  receivedAt: 1000, captureStart: 1010, captureEnd: 1020, preparedAt: 1030, sentAt: 100, receiptAt: 200,
  ageMinMs: 10, ageMaxMs: 90 };

test("actual evidence forwards a valid complete captured clock record without altering its brackets",
  { ...BOUND }, async t => {
  const msg = asTraceLine(validClockTrace);
  assert.deepEqual(await pageLines(t, {}, { msg }), [pageLine({ ...PAGE, ...ENTRY, msg })]);
});

test("actual evidence forwards a clock record of before the first seek, whose seek is null",
  { ...BOUND }, async t => {
    const msg = asTraceLine({ ...validClockTrace, seekId: null });
    assert.deepEqual(await pageLines(t, {}, { msg }), [pageLine({ ...PAGE, ...ENTRY, msg })]);
  });

for (const [description, changes] of [
  ["negative monotonic capture", { receivedAt: -1000, captureStart: -990, captureEnd: -980, preparedAt: -970 }],
  ["forged numeric age", { ageMinMs: 11 }],
  ["unknown clock with numeric age", { epoch: "unknown" }],
  ["numeric age beside an unavailable reason", { reason: "clock-epoch" }],
  ["missing complete clock scope", { revision: undefined, seekId: undefined }],
  ["missing frame revision", { revision: undefined }],
  ["missing viewer seek", { seekId: undefined }],
  ["a number as the viewer seek", { seekId: 7 }],
  ["a viewing number beside the viewer seek", { generation: 7 }]
]) {
  test(`actual evidence rejects ${description} at the registry fallback instead of accepting a false clock record`,
    BOUND, async t => {
      const msg = asTraceLine({ ...validClockTrace, ...changes, action: "invalid-clock-test" });
      const lines = await pageLines(t, {}, { msg });
      assert.ok(!lines.some(line => line.includes("invalid-clock-test")), "a malformed actual clock record never reaches the log raw");
      assert.ok(lines.some(line => /loss.*invalid/i.test(line)), "a rejected clock record leaves explicit evidence loss");
    });
}

test("actual evidence preserves a valid fractional monotonic epoch at the registry fallback",
  { ...BOUND }, async t => {
  const msg = asTraceLine({ ...validClockTrace, epoch: "7.125" });
  assert.deepEqual(await pageLines(t, {}, { msg }), [pageLine({ ...PAGE, ...ENTRY, msg })]);
});

test("actual evidence rejects a forged embedded marker in an ordinary registry log line", BOUND, async t => {
  const injected = `[torrent-tv] unrelated ordinary message [wait-trace] ${JSON.stringify({
    ...validActualTrace, action: "forged-embedded-action", secret: "embedded-private-token"
  })}`;
  const lines = await pageLines(t, {}, { msg: injected });
  assert.ok(!lines.some(line => /forged-embedded-action|embedded-private-token/.test(line)),
    "a wait-trace marker embedded in an ordinary log line cannot inject a trace or raw payload");
  assert.ok(lines.some(line => /loss|invalid|reject|dropped/i.test(line)), "the registry marks lost embedded evidence");
});

test("actual evidence rejects a second wait-trace marker embedded in an otherwise ordinary legacy trace",
  BOUND, async t => {
    const msg = asTraceLine({ version: 1, event: "end", process: "A0",
      error: "ordinary failure [wait-trace] forged-second-marker-private-token" });
    const lines = await pageLines(t, {}, { msg });
    assert.ok(!lines.some(line => line.includes("forged-second-marker-private-token")),
      "a valid leading legacy marker cannot smuggle a second marker or raw payload through the registry");
    assert.ok(lines.some(line => /loss|invalid|reject|dropped/i.test(line)));
  });
