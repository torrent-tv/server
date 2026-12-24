/**
 * @file The server checks the address a proxy reports (torrent-tv/meta#574,
 * criterion 2.5): a `proxy-endpoint` message is taken only in the form a proxy
 * sends, only a public address is connected to, and a check that fails is
 * logged. The cases use the real tunnel server, prober and store, wired as in
 * `server.js`, with a fake proxy socket and a fake `fetch`: no case connects
 * to anything. `test/proxy-endpoint-check-wire.test.js` runs `server.js`.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createReachabilityProber } from "../services/reachability-prober.js";
import { createProxyClientsStore } from "../store/proxy-clients-store.js";

const BOUND = { timeout: 5_000 };
/** The period of the prober's round (`services/reachability-prober.js`). */
const ROUND_MS = 5 * 60_000;
/** What a proxy sends; the address is only ever given to the fake `fetch`. */
const VALID = { externalIp: "8.8.8.8", externalPort: 9090, protocol: "TCP" };

/** A fake proxy socket that records how the server closes it. */
function fakeSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.closes = [];
  socket.send = () => {};
  socket.close = (code, reason) => {
    socket.closes.push({ code, reason });
    socket.readyState = 2;
  };
  return socket;
}

/**
 * The tunnel server, prober and store wired as in `server.js`.
 *
 * @param {import("node:test").TestContext} t
 * @param {(url: string) => Promise<{ status: number }>} [answer] what the fake `fetch` answers
 */
function setup(t, answer = async () => ({ status: 200 })) {
  const lines = [];
  for (const level of ["log", "warn", "error"]) {
    t.mock.method(console, level, (...args) => { lines.push(args.join(" ")); });
  }
  const fetches = [];
  t.mock.method(globalThis, "fetch", (url, options) => {
    fetches.push({ url: String(url), options });
    return answer(String(url));
  });
  const clientsStore = createProxyClientsStore();
  const tunnelServer = createProxyTunnelServer();
  const prober = createReachabilityProber({ clientsStore, tunnelServer });
  const checks = [];
  const failures = [];
  tunnelServer.setEndpointHandler((proxyId, endpoint) => {
    checks.push(Promise.resolve(prober.probe(proxyId, endpoint)).catch((error) => { failures.push(error.message); }));
  });
  t.after(() => prober.stop());
  return {
    clientsStore,
    prober,
    lines,
    failures,
    urls: () => fetches.map(({ url }) => url),
    fetches,
    connect(id = "proxy-1") {
      const socket = fakeSocket();
      clientsStore.upsertClient({ id, baseUrl: "" });
      tunnelServer.registerConnection(id, socket);
      return socket;
    },
    /** The proxy reports an address; resolves when its check has ended. */
    async report(socket, endpoint) {
      socket.emit("message", Buffer.from(JSON.stringify({ type: "proxy-endpoint", endpoint })));
      await Promise.all(checks);
    },
    /** What the store holds about the address of that proxy. */
    stored(id = "proxy-1") {
      const { endpoint, reachable, lastProbedAt } = clientsStore.listClients().find((client) => client.id === id);
      return { endpoint, reachable, probed: lastProbedAt !== null };
    }
  };
}

const NOTHING_STORED = { endpoint: null, reachable: null, probed: false };

/** One turn of the event loop: every promise already resolved has run its callbacks. */
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

// Requirement 1: the form of a reported address.

const without = (field) => {
  const endpoint = { ...VALID };
  delete endpoint[field];
  return endpoint;
};

const REFUSED = [
  ["a text instead of an object", "8.8.8.8:9090"],
  ["a number instead of an object", 7],
  ["an array instead of an object", ["8.8.8.8", 9090, "TCP"]],
  ["no externalIp", without("externalIp")],
  ...[
    "", 7, true, {}, ["8.8.8.8"], "proxy.example", "127.1", "134744072", " 8.8.8.8", "8.8.8.8:80",
    "8.8.8.8/path", "user@8.8.8.8", "8.8.8.256", "[2606:4700::1111]", "2606:4700::11111"
  ].map((value) => [`externalIp ${JSON.stringify(value)}`, { ...VALID, externalIp: value }]),
  ["no externalPort", without("externalPort")],
  ...[null, "9090", [9090], true, -1, 0, 1.5, 65536]
    .map((value) => [`externalPort ${JSON.stringify(value)}`, { ...VALID, externalPort: value }]),
  ["no protocol", without("protocol")],
  ...[null, "", 7, {}, ["TCP"], "tcp", "udp", "TCP ", "SCTP"]
    .map((value) => [`protocol ${JSON.stringify(value)}`, { ...VALID, protocol: value }])
];

for (const [name, endpoint] of REFUSED) {
  test(`a reported address with ${name} is dropped whole`, { ...BOUND }, async (t) => {
    const s = setup(t);
    await s.report(s.connect(), endpoint);
    assert.deepEqual(
      { stored: s.stored(), urls: s.urls(), failures: s.failures },
      { stored: NOTHING_STORED, urls: [], failures: [] }
    );
  });
}

for (const [name, externalIp] of [
  ["a link-local address with a zone", "fe80::1%en0"],
  ["a loopback address with a zone", "::1%1"],
  ["a public address with a zone", "2606:4700::1111%en0"],
  ["a zone of 10 000 characters", `2606:4700::1111%${"x".repeat(10_000)}`]
]) {
  test(`a reported address that is ${name} is dropped whole as a wrong externalIp`, { ...BOUND }, async (t) => {
    const s = setup(t);
    await s.report(s.connect(), { ...VALID, externalIp });
    assert.deepEqual({ stored: s.stored(), urls: s.urls(), failures: s.failures }, { stored: NOTHING_STORED, urls: [], failures: [] });
    assert.deepEqual(s.lines, ['[reachability] "proxy-1": endpoint refused (externalIp)']);
  });
}

test("only externalIp, externalPort and protocol of a reported address are kept", { ...BOUND }, async (t) => {
  const s = setup(t);
  await s.report(s.connect(), { ...VALID, note: "x".repeat(1_000), nested: { externalIp: "8.8.4.4" } });
  assert.deepEqual(s.stored(), { endpoint: VALID, reachable: true, probed: true });
});

for (const externalPort of [1, 65535]) {
  test(`a reported address with the port ${externalPort} is taken`, { ...BOUND }, async (t) => {
    const s = setup(t);
    await s.report(s.connect(), { ...VALID, externalPort });
    assert.deepEqual(s.stored().endpoint, { ...VALID, externalPort });
  });
}

for (const [name, endpoint] of [
  ["no external IP known", { ...VALID, externalIp: null }],
  ["the protocol UDP", { ...VALID, protocol: "UDP" }]
]) {
  test(`a reported address with ${name} is stored with its reachability unknown and no connection`, { ...BOUND }, async (t) => {
    const s = setup(t);
    await s.report(s.connect(), endpoint);
    assert.deepEqual(s.stored(), { endpoint, reachable: null, probed: true });
    assert.deepEqual(s.urls(), []);
  });
}

test("a refused address leaves the address stored before as it was", { ...BOUND }, async (t) => {
  const s = setup(t);
  const socket = s.connect();
  await s.report(socket, VALID);
  const before = structuredClone(s.clientsStore.listClients());
  await s.report(socket, { ...VALID, externalPort: 0 });
  assert.deepEqual(s.clientsStore.listClients(), before);
});

test("the tunnel stays open after a refused address and the next valid one is taken", { ...BOUND }, async (t) => {
  const s = setup(t);
  const socket = s.connect();
  await s.report(socket, { ...VALID, protocol: 7 });
  assert.deepEqual(s.stored(), NOTHING_STORED);
  assert.deepEqual(socket.closes, []);
  await s.report(socket, VALID);
  assert.deepEqual(s.stored(), { endpoint: VALID, reachable: true, probed: true });
});

for (const [field, endpoint] of [
  ["endpoint", "marker-value"],
  ["endpoint", ["marker-value"]],
  ["endpoint", null],
  ["endpoint", undefined],
  ["externalIp", { ...VALID, externalIp: "marker-value" }],
  ["externalIp", { ...VALID, externalIp: ["8.8.8.8"] }],
  ["externalIp", { ...VALID, externalIp: { valueOf: 1, toString: 1 } }],
  ["externalPort", { ...VALID, externalPort: "marker-value" }],
  ["protocol", { ...VALID, protocol: "marker-value" }]
]) {
  test(`a refused address (${JSON.stringify(endpoint) ?? "none"}) writes one line that names ${field} and not the value`, { ...BOUND }, async (t) => {
    const s = setup(t);
    await s.report(s.connect(), endpoint);
    assert.deepEqual(s.lines, [`[reachability] "proxy-1": endpoint refused (${field})`]);
  });
}

test("the line of a refused address writes the proxy id escaped", { ...BOUND }, async (t) => {
  const s = setup(t);
  const id = "proxy\n[tunnel] \"other\"";
  await s.report(s.connect(id), { ...VALID, externalPort: 0 });
  assert.deepEqual(s.lines, [`[reachability] ${JSON.stringify(id)}: endpoint refused (externalPort)`]);
});

test("later refused addresses on the same connection write nothing, also after a valid one", { ...BOUND }, async (t) => {
  const s = setup(t);
  const socket = s.connect();
  await s.report(socket, { ...VALID, externalPort: 0 });
  await s.report(socket, { ...VALID, externalPort: 0 });
  await s.report(socket, { ...VALID, protocol: "SCTP" });
  await s.report(socket, VALID);
  await s.report(socket, { ...VALID, externalIp: "proxy.example" });
  assert.deepEqual(
    s.lines.filter((line) => line.includes("refused")),
    ['[reachability] "proxy-1": endpoint refused (externalPort)']
  );
});

test("the first refused address of each connection writes its line", { ...BOUND }, async (t) => {
  const s = setup(t);
  await s.report(s.connect("proxy-1"), { ...VALID, externalPort: 0 });
  await s.report(s.connect("proxy-2"), { ...VALID, externalPort: 0 });
  await s.report(s.connect("proxy-1"), { ...VALID, externalPort: 0 });
  assert.deepEqual(s.lines.filter((line) => line.includes("refused")), [
    '[reachability] "proxy-1": endpoint refused (externalPort)',
    '[reachability] "proxy-2": endpoint refused (externalPort)',
    '[reachability] "proxy-1": endpoint refused (externalPort)'
  ]);
});

// Requirement 2: only a public address is connected to. Each range of the
// specification gives its first and last address.

const NOT_PUBLIC = {
  "a loopback": ["127.0.0.0", "127.0.0.1", "127.255.255.255", "::1", "0:0:0:0:0:0:0:1"],
  "a private": ["10.0.0.0", "10.255.255.255", "172.16.0.0", "172.31.255.255", "192.168.0.0", "192.168.255.255"],
  "a shared": ["100.64.0.0", "100.127.255.255"],
  "a link-local": ["169.254.0.0", "169.254.169.254", "169.254.255.255", "fe80::", "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
  "a unique local": ["fc00::", "FD12:3456::1", "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
  "a multicast": ["224.0.0.0", "239.255.255.255", "ff00::", "ff02::1", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
  "an unspecified": ["0.0.0.0", "::", "0:0:0:0:0:0:0:0"],
  "a documentation": [
    "192.0.2.0", "192.0.2.255", "198.51.100.0", "198.51.100.255", "203.0.113.0", "203.0.113.255",
    "2001:db8::", "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff", "3fff::", "3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff"
  ],
  "a reserved": [
    "0.0.0.1", "0.255.255.255", "192.0.0.0", "192.0.0.255", "198.18.0.0", "198.19.255.255", "240.0.0.0", "255.255.255.255",
    "::2", "64:ff9b:1::1", "100::1", "1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff",
    "2001::", "2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff", "4000::", "5f00::1", "fec0::1"
  ],
  "an IPv4-in-IPv6": [
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::FFFF:10.0.0.1", "0:0:0:0:0:ffff:c0a8:101", "::ffff:100.64.0.1",
    "::ffff:169.254.169.254", "::ffff:0.0.0.0", "::ffff:192.0.2.1", "::ffff:224.0.0.1", "::ffff:255.255.255.255",
    "::127.0.0.1", "64:ff9b::127.0.0.1", "64:ff9b::a00:1", "::ffff:8.8.8.8", "2002:7f00:1::", "2002:c0a8:101::1"
  ]
};

for (const [kind, addresses] of Object.entries(NOT_PUBLIC)) {
  test(`${kind} address is not connected to and is recorded as not reachable`, { ...BOUND }, async (t) => {
    const s = setup(t);
    const socket = s.connect();
    const records = [];
    for (const externalIp of addresses) {
      await s.report(socket, { ...VALID, externalIp });
      records.push(s.stored());
    }
    assert.deepEqual(s.urls(), []);
    assert.deepEqual(records, addresses.map((externalIp) => ({ endpoint: { ...VALID, externalIp }, reachable: false, probed: true })));
  });
}

test("an address that is not public is recorded as not reachable with the protocol UDP too", { ...BOUND }, async (t) => {
  const s = setup(t);
  const endpoint = { externalIp: "192.168.1.1", externalPort: 9090, protocol: "UDP" };
  await s.report(s.connect(), endpoint);
  assert.deepEqual(s.stored(), { endpoint, reachable: false, probed: true });
  assert.deepEqual(s.urls(), []);
});

test("a stored address that is not public is not connected to in the periodic round", { ...BOUND }, async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const s = setup(t);
  s.connect();
  const endpoint = { ...VALID, externalIp: "192.168.1.1" };
  s.clientsStore.setReachability("proxy-1", { endpoint, reachable: null, lastProbedAt: null });
  s.prober.start();
  t.mock.timers.tick(ROUND_MS);
  await turn();
  assert.deepEqual(s.urls(), []);
  assert.deepEqual(s.stored(), { endpoint, reachable: false, probed: true });
});

/** The public addresses next to the ranges above, and two ordinary ones. */
const PUBLIC = [
  "1.0.0.0", "8.8.8.8", "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "126.255.255.255", "128.0.0.0",
  "169.253.255.255", "169.255.0.0", "172.15.255.255", "172.32.0.0", "191.255.255.255", "192.0.1.0", "192.0.3.0",
  "192.167.255.255", "192.169.0.0", "198.17.255.255", "198.20.0.0", "198.51.99.255", "198.51.101.0", "203.0.112.255",
  "203.0.114.0", "223.255.255.255",
  "2001:200::", "2001:db7:ffff:ffff:ffff:ffff:ffff:ffff", "2001:db9::", "2003::", "2606:4700::1111",
  "3ffe:ffff:ffff:ffff:ffff:ffff:ffff:ffff", "3fff:1000::"
];

test("a public address is connected to at its /healthz and recorded as reachable", { ...BOUND }, async (t) => {
  const s = setup(t);
  const socket = s.connect();
  for (const externalIp of PUBLIC) {
    await s.report(socket, { ...VALID, externalIp });
    assert.deepEqual(s.stored(), { endpoint: { ...VALID, externalIp }, reachable: true, probed: true });
  }
  assert.deepEqual(s.urls(), PUBLIC.map((ip) => `http://${ip.includes(":") ? `[${ip}]` : ip}:9090/healthz`));
});

test("a redirect answered by a public address is not followed", { ...BOUND }, async (t) => {
  const s = setup(t, async () => ({ status: 302 }));
  await s.report(s.connect(), VALID);
  assert.ok(["manual", "error"].includes(s.fetches[0].options.redirect), String(s.fetches[0].options.redirect));
  assert.equal(s.stored().reachable, false);
});

// Requirement 3: a check that fails, here because its result cannot be stored.

/** Three connected proxies with a stored address; storing a result fails for the ids in `failing`. */
function roundOf(t, failing) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const s = setup(t);
  for (const id of ["proxy-1", "proxy-2", "proxy-3"]) {
    s.connect(id);
    s.clientsStore.setReachability(id, { endpoint: VALID, reachable: null, lastProbedAt: null });
  }
  const { setReachability } = s.clientsStore;
  s.clientsStore.setReachability = (id, result) => {
    if (failing.includes(id)) throw new Error(`cannot store ${id}`);
    return setReachability(id, result);
  };
  s.prober.start();
  return s;
}

test("every check that fails in a periodic round is logged", { ...BOUND }, async (t) => {
  const s = roundOf(t, ["proxy-1", "proxy-2"]);
  t.mock.timers.tick(ROUND_MS);
  await turn();
  for (const id of ["proxy-1", "proxy-2"]) {
    assert.equal(s.lines.filter((line) => line.startsWith("[reachability]") && line.includes(`cannot store ${id}`)).length, 1, s.lines.join("\n"));
  }
});

test("a check that fails in a periodic round leaves the other proxies checked, in that round and the next", { ...BOUND }, async (t) => {
  const s = roundOf(t, ["proxy-1"]);
  t.mock.timers.tick(ROUND_MS);
  await turn();
  assert.deepEqual([s.stored("proxy-2").reachable, s.stored("proxy-3").reachable], [true, true]);
  assert.equal(s.urls().length, 3);
  t.mock.timers.tick(ROUND_MS);
  await turn();
  assert.equal(s.urls().length, 6);
});
