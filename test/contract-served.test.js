/**
 * @file The page gets the contract and TinyBase as plain modules: the import
 * map of the page that is served names them, and each address it leads to is
 * answered with a script. And a WebSocket message has one limit on every route
 * (torrent-tv/meta#574). `server.js` runs as its own process on 127.0.0.1 and
 * is asked what a browser asks it.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";
import { WebSocket } from "ws";
import { eventFrom, isEvent, proxySource } from "./fixtures/contract-events.js";
import { silentPeer, startServerProcess } from "./fixtures/server-process.js";

const MAX_MESSAGE_BYTES = 262_144;
// A server process started on a cold machine has taken over 20 s to listen (test/server-handover.test.js).
const START = { timeout: 120_000 };
const BOUND = { timeout: 30_000 };
const IMPORT_MAP = {
  "@torrent-tv/contract/": "/vendor/contract/",
  "tinybase/min/mergeable-store": "/vendor/tinybase/mergeable-store/index.js",
  "tinybase/min/middleware": "/vendor/tinybase/middleware/index.js",
  "tinybase/min/store": "/vendor/tinybase/store/index.js",
  "tinybase/min/synchronizers": "/vendor/tinybase/synchronizers/index.js"
};

let port;
const stops = [];

before(async () => {
  const whole = { after: (stop) => { stops.push(stop); } };
  // The peer does not answer, so this instance serves; with a peer named, the handover route is open to it.
  const peer = await silentPeer(whole);
  ({ port } = await startServerProcess(whole, {
    env: { ...process.env, SERVER_SLOT: "a", SERVER_PEER: peer, SERVER_CACHE_DIR: "", PROXY_TOKEN: "", STATIC_VOLUME_DIR: "", STATIC_RELEASE: "" }
  }));
}, START);

after(async () => { for (const stop of stops) await stop(); });

const address = (path) => new URL(path, `http://127.0.0.1:${port}/`).href;

/** The page as served, and the text of its import map. */
async function servedPage() {
  const response = await fetch(address("/"));
  assert.equal(response.status, 200);
  const html = await response.text();
  const maps = [...html.matchAll(/<script\b[^>]*\btype="importmap"[^>]*>([\s\S]*?)<\/script>/g)];
  assert.equal(maps.length, 1, "the page has one import map");
  return { response, html, mapAt: maps[0].index, imports: JSON.parse(maps[0][1]).imports };
}

/** The address a module's import leads to, as a browser finds it: through the map, or beside the file. */
function resolveImport(specifier, importer, imports) {
  if (/^(?:\.{0,2}\/|https?:)/.test(specifier)) return new URL(specifier, importer).href;
  if (Object.hasOwn(imports, specifier)) return address(imports[specifier]);
  const prefix = Object.keys(imports).filter((key) => key.endsWith("/") && specifier.startsWith(key)).sort((a, b) => b.length - a.length)[0];
  assert.ok(prefix, `${importer} imports ${specifier}, which the import map does not name`);
  return address(imports[prefix] + specifier.slice(prefix.length));
}

/** What a module imports: `import … from`, `export … from`, `import "…"` and `import("…")` with a literal, outside comments. */
function importsOf(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return [
    ...code.matchAll(/(?:^|[;}\n])\s*(?:import|export)\s*(?:[\w$*{][^"'`;()=]*?\bfrom\s*|[{*][^"'`;()=]*?\}?\s*from\s*)?["']([^"'\n]+)["']/g),
    ...code.matchAll(/\bimport\(\s*["']([^"'\n]+)["']\s*\)/g)
  ].map((match) => match[1]);
}

/** Load these modules and everything they import, as a browser does, and return every address asked for. */
async function loadModules(entries, imports) {
  const asked = new Set(entries);
  for (const url of asked) {
    assert.equal(new URL(url).origin, new URL(address("/")).origin, `${url} is not of this server`);
    const response = await fetch(url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers.get("content-type") ?? "", /^(?:text|application)\/javascript\b/, url);
    for (const specifier of importsOf(await response.text())) asked.add(resolveImport(specifier, url, imports));
  }
  return [...asked].map((url) => new URL(url).pathname);
}

test("the served page maps the contract and TinyBase to /vendor/ before its first module script, and its policy lets the map run", BOUND, async () => {
  const { response, html, mapAt, imports } = await servedPage();
  assert.deepEqual(imports, IMPORT_MAP);
  const firstModule = html.search(/<script\b[^>]*\btype="module"|<link\b[^>]*\brel="modulepreload"/);
  assert.ok(firstModule > mapAt, "a module script stands before the import map");
  const scriptPolicy = /script-src ([^;]*)/.exec(response.headers.get("content-security-policy") ?? "")?.[1] ?? "";
  assert.ok(scriptPolicy.includes("'unsafe-inline'") && !/'(?:nonce|sha\d+)-/.test(scriptPolicy), scriptPolicy);
});

for (const [name, path] of [
  ["envelope.js of the contract", "/vendor/contract/envelope.js"],
  ["validators.js of the contract", "/vendor/contract/validators.js"],
  ["replica.js of the contract", "/vendor/contract/replica.js"],
  ...Object.entries(IMPORT_MAP).filter(([name]) => !name.endsWith("/"))
]) {
  test(`${name} is served as a script at ${path}, and so is everything it imports`, BOUND, async () => {
    const asked = await loadModules([address(path)], IMPORT_MAP);
    if (path.endsWith("/replica.js")) {
      for (const module of Object.values(IMPORT_MAP).filter((target) => target.endsWith(".js"))) assert.ok(asked.includes(module), module);
    }
  });
}

for (const [name, path] of Object.entries(IMPORT_MAP).filter(([key]) => !key.endsWith("/"))) {
  test(`${path} is the file of the package that ${name} names`, BOUND, async () => {
    const response = await fetch(address(path));
    assert.equal(await response.text(), await readFile(new URL(import.meta.resolve(name)), "utf8"));
  });
}

test("the page's own modules find every import and load exactly the expected contract modules",
  { ...BOUND }, async () => {
  const { html, imports } = await servedPage();
  const entries = [...html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g)].map((match) => address(match[1]));
  assert.ok(entries.length > 0, "the page has no module script");
  const asked = await loadModules(entries, imports);
  assert.ok(asked.includes("/domain/webrtc-proxy.js"), "the search did not reach the page's transport");
  assert.deepEqual(asked.filter((path) => path.startsWith("/vendor/contract/")).sort(),
    ["/vendor/contract/actual-trace.js", "/vendor/contract/bounds.js", "/vendor/contract/delivery-trace-replay.js",
      "/vendor/contract/delivery-trace.js", "/vendor/contract/envelope.js", "/vendor/contract/forecast-prediction-attribution.js",
      "/vendor/contract/forecast-prediction-binding.js", "/vendor/contract/forecast-prediction-frame.js",
      "/vendor/contract/forecast-prediction-index.js", "/vendor/contract/forecast-prediction-record.js",
      "/vendor/contract/forecast-prediction-replay.js", "/vendor/contract/opening-trace-replay.js",
      "/vendor/contract/problem.js", "/vendor/contract/replica.js", "/vendor/contract/validators.js"]);
});

test("the page is given the store of TinyBase by the import map, where the contract asks for it", { timeout: 30_000 }, async () => {
  const { html, imports } = await servedPage();
  assert.equal(imports["tinybase/min/store"], "/vendor/tinybase/store/index.js");
  const entries = [...html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g)].map((match) => address(match[1]));
  const asked = await loadModules(entries, imports);
  assert.ok(asked.includes("/shared/page-facts.js") && asked.includes("/vendor/tinybase/store/index.js"));
});

test("the trace and opening replay modules are served from the pinned contract package", BOUND, async () => {
  for (const module of ["actual-trace.js", "opening-trace-replay.js"]) {
    const path = `/vendor/contract/${module}`;
    const asked = await loadModules([address(path)], IMPORT_MAP);
    assert.ok(asked.includes(path), path);
    const response = await fetch(address(path));
    assert.equal(await response.text(),
      await readFile(new URL(import.meta.resolve(`@torrent-tv/contract/${module}`)), "utf8"), path);
  }
});

/**
 * Send one message on a new WebSocket of the server and tell what came of it: the messages received, and the close code
 * when the connection closed. A ping follows the message, so once its pong is here the message has been read; the answer to it may
 * come before the pong or after it.
 */
async function send(t, path, headers, text, isAnswer) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
  t.after(() => socket.terminate());
  const received = [];
  let isRead = false;
  const { promise, resolve } = Promise.withResolvers();
  const look = () => { if (isRead && received.some(isAnswer)) resolve({ received, code: null }); };
  socket.on("message", (data) => {
    received.push(JSON.parse(String(data)));
    look();
  });
  socket.on("pong", () => {
    isRead = true;
    look();
  });
  socket.on("error", () => {}); // a write on a connection the server has closed; its close follows
  socket.on("close", (code) => { resolve({ received, code }); });
  await once(socket, "open");
  socket.send(text);
  socket.ping();
  return promise;
}

// Each message is one its route answers, filled up with the spaces JSON allows after a value.
const ROUTES = [
  ["the proxy's tunnel", "/ws/proxy-tunnel", { "x-proxy-id": "proxy-1" },
    () => eventFrom(proxySource("proxy-1"), "link.ping", {}), (message) => isEvent(message, "link.probe")],
  ["the page's signalling", "/ws/browser-signal", {},
    // The hashes of an empty store, which the server's reader answers with a question of its own.
    () => eventFrom(`/viewers/${randomUUID()}`, "connecting.sync", ["~a", 2, [0, 0]], { subject: randomUUID() }),
    (message) => isEvent(message, "connecting.sync")],
  ["the handover between two servers", "/internal/hand-over", {},
    () => ({ type: "hello", slot: "b", version: "0.0.1" }), (message) => message.type === "state"]
];

for (const [name, path, headers, make, isAnswer] of ROUTES) {
  test(`${name} reads a message of 262 144 bytes`, { ...BOUND }, async (t) => {
    const { received, code } = await send(t, path, headers, JSON.stringify(make()).padEnd(MAX_MESSAGE_BYTES), isAnswer);
    assert.equal(code, null, "the connection stays open");
    assert.equal(received.filter(isAnswer).length, 1);
  });

  test(`${name} is closed with 1009 by a message of 262 145 bytes, which is not read`, BOUND, async (t) => {
    const { received, code } = await send(t, path, headers, JSON.stringify(make()).padEnd(MAX_MESSAGE_BYTES + 1), isAnswer);
    assert.equal(code, 1009);
    assert.deepEqual(received.filter(isAnswer), []);
  });
}
