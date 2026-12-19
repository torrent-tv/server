/**
 * @file `POST /api/proxy-clients/seen` states whether the tunnel server holds an
 * open tunnel for a proxy id (torrent-tv/meta#541). The real handler is
 * registered on a Fastify app as `server.js` registers its routes, over the
 * real tunnel server; proxy sockets are fakes, requests go through `inject()`.
 * No network, no torrent.
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import Fastify from "fastify";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";

const BOUND = { timeout: 5_000 };
const ROUTE = "/api/proxy-clients/seen";

/** A fake tunnel socket: `readyState` 1 is open, 2 closing, 3 closed. */
function fakeSocket() {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.send = () => {};
  socket.close = () => {};
  return socket;
}

/**
 * The route wired from the handler module, which is loaded here so that a
 * missing module fails this test and not the whole file. The handler gets only
 * the tunnel server: the answer must not depend on any store record.
 */
async function appWith(t) {
  const { handleApiProxyClientsSeenPost } = await import("../routes/api/proxy-clients/seen/post.js");
  const tunnelServer = createProxyTunnelServer();
  const app = Fastify();
  app.post(ROUTE, async (req, reply) => handleApiProxyClientsSeenPost(req, reply, { tunnelServer }));
  t.after(() => app.close());
  const connect = (id) => {
    const socket = fakeSocket();
    tunnelServer.registerConnection(id, socket);
    return socket;
  };
  const ask = (payload) => app.inject({ method: "POST", url: ROUTE, payload });
  return { app, tunnelServer, connect, ask };
}

test("a proxy with an open tunnel is seen, and the answer is exactly one key", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  connect("proxy-open");
  const response = await ask({ id: "proxy-open" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '{"seen":true}');
});

test("an id that never registered is not seen", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  connect("proxy-open");
  const response = await ask({ id: "never-registered" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '{"seen":false}');
});

test("a proxy whose tunnel closed is not seen", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  const socket = connect("proxy-gone");
  assert.deepEqual((await ask({ id: "proxy-gone" })).json(), { seen: true });
  socket.readyState = 3;
  socket.emit("close", 1006, Buffer.from(""));
  const response = await ask({ id: "proxy-gone" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '{"seen":false}');
});

test("a proxy whose tunnel is closing is not seen", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  const socket = connect("proxy-closing");
  socket.readyState = 2;
  const response = await ask({ id: "proxy-closing" });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '{"seen":false}');
});

test("an id of one character is answered", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  connect("x");
  assert.equal((await ask({ id: "x" })).body, '{"seen":true}');
  assert.equal((await ask({ id: "y" })).body, '{"seen":false}');
});

test("an id of exactly 200 characters is answered", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  const longest = "k".repeat(200);
  connect(longest);
  const seen = await ask({ id: longest });
  assert.equal(seen.statusCode, 200);
  assert.equal(seen.body, '{"seen":true}');
  const unknown = await ask({ id: "u".repeat(200) });
  assert.equal(unknown.statusCode, 200);
  assert.equal(unknown.body, '{"seen":false}');
});

test("an id of 201 characters is refused with 400", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  connect("k".repeat(201));
  assert.equal((await ask({ id: "k".repeat(201) })).statusCode, 400);
});

test("an empty id is refused with 400", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  connect("");
  assert.equal((await ask({ id: "" })).statusCode, 400);
});

const BAD_BODIES = [
  ["a missing body", undefined],
  ["a null body", "null"],
  ["an array body", "[]"],
  ["a number body", "5"],
  ["a body with no id", "{}"],
  ["a number for id", '{"id":5}'],
  ["an object for id", '{"id":{}}'],
  ["an array for id", '{"id":["a"]}'],
  ["a null id", '{"id":null}'],
  ["a body that is not JSON", "{not json"]
];
for (const [name, payload] of BAD_BODIES) {
  test(`${name} is refused with 400 and nothing changes`, { ...BOUND, todo: "AC-11" }, async (t) => {
    const { app, tunnelServer, connect } = await appWith(t);
    connect("proxy-open");
    const before = tunnelServer.connectedProxies();
    const response = await app.inject({
      method: "POST",
      url: ROUTE,
      ...(payload === undefined ? {} : { headers: { "content-type": "application/json" }, payload })
    });
    assert.equal(response.statusCode, 400);
    assert.deepEqual(tunnelServer.connectedProxies(), before);
    assert.deepEqual(tunnelServer.departed(), []);
  });
}

test("fields of the body other than id are ignored", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { connect, ask } = await appWith(t);
  connect("proxy-open");
  const response = await ask({ id: "proxy-open", name: "Kitchen", baseUrl: "http://192.168.1.9:3000", seen: false });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body, '{"seen":true}');
});

test("a thousand distinct ids leave the tunnel server holding what it held", { ...BOUND, todo: "AC-11" }, async (t) => {
  const { tunnelServer, connect, ask } = await appWith(t);
  connect("proxy-open");
  const closing = connect("proxy-closing");
  closing.readyState = 3;
  closing.emit("close", 1006, Buffer.from(""));
  const connected = tunnelServer.connectedProxies();
  const departed = tunnelServer.departed();
  for (let index = 0; index < 1000; index += 1) {
    assert.deepEqual((await ask({ id: `stranger-${index}` })).json(), { seen: false });
  }
  assert.deepEqual(tunnelServer.connectedProxies(), connected);
  assert.deepEqual(tunnelServer.departed(), departed);
});
