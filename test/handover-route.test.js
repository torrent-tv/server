/**
 * @file A request is admitted by the route it matches, however its path is
 * written (torrent-tv/meta#574, criterion 2.6; `server-handover`). The cases
 * run `server.js` as a child process on 127.0.0.1; its peer instance is a
 * WebSocket server of the test that says what the case needs.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { eventFrom, isEvent, proxySource } from "./fixtures/contract-events.js";
import { silentPeer, startServerProcess } from "./fixtures/server-process.js";

const WIRE_BOUND = { timeout: 60_000 };

/** The ways to write a path that the router accepts for its route, the plain one first. */
const waysToWrite = (path) => {
  const encoded = (index) => `${path.slice(0, index)}%${path.charCodeAt(index).toString(16)}${path.slice(index + 1)}`;
  const last = path.length - 1;
  const every = path.replace(/[^/]/g, (letter) => `%${letter.charCodeAt(0).toString(16).toUpperCase()}`);
  return [
    path, `${path}?a=1`, `${path}#a`,
    encoded(1), encoded(last), every, `${encoded(1)}?a=1`, `${encoded(1)}#a`,
    `http://127.0.0.1${path}`, `HTTPS://other.example${path}`, `http://127.0.0.1${encoded(1)}`
  ];
};

/** Paths the router does not accept for the route of `path`. */
const otherPaths = (path) => [
  `/${path}`, `${path}/`, `/.${path}`, `/x/..${path}`,
  path.replace(/[a-z]/, (letter) => letter.toUpperCase()),
  path.replace(/[a-z]/, (letter) => `%25${letter.charCodeAt(0).toString(16)}`),
  `/%2F${path.slice(1)}`, ...(path.lastIndexOf("/") > 0 ? [path.replace(/(?<=.)\//, "%2F")] : [])
];

/** Start `server.js`; resolves when its output matches `ready`. */
async function startServer(t, ready, peer) {
  const env = { ...process.env, SERVER_SLOT: "b", SERVER_CACHE_DIR: "", TMDB_READ_TOKEN: "" };
  delete env.SERVER_PEER;
  if (peer) env.SERVER_PEER = peer;
  const { port } = await startServerProcess(t, { env, ready });
  return {
    /** The status of a GET whose request target is `target` as it stands. */
    async get(target) {
      const sent = request({ host: "127.0.0.1", port, path: target });
      sent.end();
      const [response] = await once(sent, "response");
      response.resume();
      await once(response, "end");
      return response.statusCode;
    },
    /**
     * Open a WebSocket at `target` as it stands and say `messages`: the status,
     * and the type of the first answer, which the store that every tunnel gets
     * is not. The socket then ends, unless `stay`.
     */
    ask(target, messages, headers = {}, { stay = false } = {}) {
      return new Promise((resolve) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/`, {
          headers,
          finishRequest: (upgrade) => {
            upgrade.path = target;
            upgrade.end();
          }
        });
        t.after(() => socket.terminate());
        const end = (status, answer) => {
          resolve({ status, answer });
          if (!stay) socket.terminate();
        };
        socket.on("error", () => {});
        socket.on("open", () => { for (const message of [messages].flat()) socket.send(JSON.stringify(message)); });
        socket.on("message", (data) => {
          const message = JSON.parse(String(data));
          if (!isEvent(message, "server.sync")) end(101, message.type);
        });
        socket.on("unexpected-response", (_request, response) => end(response.statusCode, null));
        socket.on("close", () => end(101, null));
      });
    }
  };
}

/** A peer that serves the version `version` and answers nothing after its state. */
async function startPeer(t, version) {
  const peer = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  t.after(() => {
    for (const client of peer.clients) client.terminate();
    peer.close();
  });
  peer.on("connection", (socket) => {
    socket.on("message", (data) => {
      if (JSON.parse(String(data)).type === "hello") {
        socket.send(JSON.stringify({ type: "state", state: "serving", slot: "a", version }));
      }
    });
  });
  await once(peer, "listening");
  return `127.0.0.1:${peer.address().port}`;
}

const SERVES = /\] serving v/;
const HANDOVER = "/internal/hand-over";
const TUNNEL = "/ws/proxy-tunnel";
const hello = { type: "hello", slot: "a", version: "0.0.1" };
const PROXY = { "x-proxy-id": "proxy-1" };
const ping = eventFrom(proxySource("proxy-1"), "link.ping", {});

/** What each target of a list is answered with, by target. */
async function answers(targets, ask) {
  const all = {};
  for (const target of targets) all[target] = await ask(target);
  return all;
}

const each = (targets, answer) => Object.fromEntries(targets.map((target) => [target, answer]));

for (const header of ["x-forwarded-for", "x-real-ip"]) {
  test(`a handover request with ${header} is answered 404 however its path is written`, { ...WIRE_BOUND }, async (t) => {
    const server = await startServer(t, SERVES, await silentPeer(t));
    const targets = waysToWrite(HANDOVER);
    assert.deepEqual(
      await answers(targets, (target) => server.ask(target, hello, { [header]: "203.0.113.9" })),
      each(targets, { status: 404, answer: null })
    );
  });
}

test("an instance without a peer answers a handover request 404 however its path is written", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t, SERVES);
  const targets = waysToWrite(HANDOVER);
  assert.deepEqual(await answers(targets, (target) => server.ask(target, hello)), each(targets, { status: 404, answer: null }));
});

test("the peer that connects directly is answered with the instance's state", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t, SERVES, await silentPeer(t));
  const targets = waysToWrite(HANDOVER);
  assert.deepEqual(await answers(targets, (target) => server.ask(target, hello)), each(targets, { status: 101, answer: "state" }));
});

test("a path the router does not accept for the handover does not reach it", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t, SERVES, await silentPeer(t));
  for (const target of otherPaths(HANDOVER)) {
    assert.equal((await server.ask(target, hello)).answer, null, target);
  }
});

test("an instance that stands by answers health 200 however its path is written, and no other path", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t, /: standby\n/, await startPeer(t, "999.0.0"));
  const health = [...waysToWrite("/health"), ...waysToWrite("/healthz")];
  assert.deepEqual(await answers(health, server.get), each(health, 200));
  const others = [...otherPaths("/health"), ...otherPaths("/healthz"), "/", "/api/proxy-clients/health"];
  assert.deepEqual(await answers(others, server.get), each(others, 503));
});

test("an instance taking over accepts a proxy's tunnel however its path is written, and no page", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t, /: take-over\n/, await startPeer(t, "0.0.1"));
  const targets = waysToWrite(TUNNEL);
  assert.deepEqual(
    await answers(targets, (target) => server.ask(target, ping, PROXY)),
    each(targets, { status: 101, answer: "courses.webauth.link.probe" })
  );
  assert.equal(await server.get("/"), 503);
});

test("an instance handing over answers a proxy's tunnel 503 however its path is written, and takes pages", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t, SERVES, await silentPeer(t));
  // No proxy has to move, so the instance says `serve` at once and hands over until it is told `serving`.
  assert.equal((await server.ask(HANDOVER, { type: "take-over", slot: "a" }, {}, { stay: true })).answer, "serve");
  const targets = waysToWrite(TUNNEL);
  assert.deepEqual(
    await answers(targets, (target) => server.ask(target, ping, PROXY)),
    each(targets, { status: 503, answer: null })
  );
  assert.equal(await server.get("/"), 200);
});

test("a text that is no message leaves the instance and the handover working", { ...WIRE_BOUND }, async (t) => {
  const server = await startServer(t, SERVES, await silentPeer(t));
  assert.deepEqual(await server.ask(HANDOVER, [null, hello]), { status: 101, answer: "state" });
  assert.equal(await server.get("/healthz"), 200);
});
