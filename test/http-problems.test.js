/**
 * @file Every error answer of the server is a problem of RFC 9457 (torrent-tv/meta#574, AC 6; `http-problems`). `server.js` runs
 * as a child process on 127.0.0.1 and is asked over HTTP; the answers that need a failing source are asked of the real handler
 * on a Fastify app. Nothing leaves this machine and nothing reaches a torrent.
 */

import assert from "node:assert/strict";
import { once } from "node:events";
import { readdir, readFile } from "node:fs/promises";
import { request, STATUS_CODES } from "node:http";
import { createRequire } from "node:module";
import { connect } from "node:net";
import test from "node:test";
import { MetadataUnavailableError } from "../services/metadata/RequestGate.js";
import { CONTAINER_BODY_LIMIT } from "../routes/api/metadata/container/post.js";
import { handleApiMetadataCoverGet } from "../routes/api/metadata/cover/get.js";
import { EPISODES_BODY_LIMIT } from "../routes/api/metadata/episodes/post.js";
import { IDENTIFY_BODY_LIMIT } from "../routes/api/metadata/identify/post.js";
import { handleApiMetadataImageGet } from "../routes/api/metadata/image/get.js";
import { handleApiSubtitlesFilePost } from "../routes/api/subtitles/file/post.js";
import { handleHealthGet } from "../routes/health/get.js";
import { handleHealthzGet } from "../routes/healthz/get.js";
import { answerOf, assertProblem, isProblemType, plainReply, routeApp } from "./fixtures/problem-answers.js";
import { replyError } from "../utils/reply-problem.js";
import { silentPeer, startPeer, startServerProcess } from "./fixtures/server-process.js";

const BOUND = { timeout: 5_000 };
const WIRE_BOUND = { timeout: 60_000 };
const { version } = createRequire(import.meta.url)("../package.json");
const ROOT = new URL("../", import.meta.url);

/** `server.js` serving alone, with nothing outside it named. */
async function startServer(t, { env: extra = {}, ...options } = {}) {
  const env = { ...process.env, SERVER_SLOT: "b", ...extra };
  for (const name of ["SERVER_PEER", "SERVER_CACHE_DIR", "SERVER_CACHE_MIB", "SERVER_CACHE_RESERVE_MIB", "STATIC_VOLUME_DIR", "STATIC_RELEASE",
    "TMDB_READ_TOKEN", "THEPORNDB_API_KEY", "STASHDB_API_KEY", "PROXY_TOKEN"]) if (!(name in extra)) delete env[name];
  const server = await startServerProcess(t, { env, ...options });
  return { ...server,
    /** The answer to a request whose target is `path` as it stands; with `length`, to one that states it and sends no body. */
    async ask(method, path, { body, length, type = "application/json", headers: more = {} } = {}) {
      const headers = { ...more, ...((body ?? length) === undefined ? {} : { "content-type": type }), ...(length === undefined ? {} : { "content-length": length }) };
      const sent = request({ host: "127.0.0.1", port: server.port, method, path, headers });
      t.after(() => sent.destroy());
      if (length === undefined) sent.end(body);
      else sent.flushHeaders();
      const [response] = await once(sent, "response");
      response.setEncoding("utf8");
      let text = "";
      for await (const chunk of response) text += chunk;
      return { status: response.statusCode, type: response.headers["content-type"], headers: response.headers, body: text };
    } };
}

/** A bad request for every route of `server.js` that can refuse one: `[method, path, body, status]`. */
const BAD_REQUESTS = [
  ["POST", "/api/proxy-clients/choose", { infoHash: "not a hash" }, 400],
  ["POST", "/api/proxy-clients/choose", { tried: [{ id: 5 }] }, 400],
  ["POST", "/api/proxy-clients/choose", { torrent: 5 }, 400],
  ["POST", "/api/proxy-clients/seen", {}, 400],
  ["POST", "/api/proxy-clients/can-serve", {}, 400],
  ["POST", "/api/proxy-clients/can-serve", { mediaInfo: { width: 1, height: 1 }, torrent: 5 }, 400],
  ["POST", "/api/proxy-clients/can-serve", { mediaInfo: { width: 1, height: 1 }, current: 5 }, 400],
  ["POST", "/api/client-logs", "{not json", 400],
  ["POST", "/api/metadata/identify", {}, 400],
  ...[{ record: 5 }, { hashIdentity: 5 }, { hashIdentity: true }, { names: [5] }, { kindHint: 5 }, { requireYear: 5 }, { episodeEvidence: 5 },
    { language: 5 }, { subtitleEvidence: 5 }, { category: 5 }, { fingerprint: 5 }, { container: 5 }, { source: 5 }, { durationSeconds: "5" },
    { torrentCreatedAt: "5" }, { episodeNumbers: 5 }, { audioLanguages: 5 }
  ].map((bad) => ["POST", "/api/metadata/identify", { names: ["a"], language: "en-US", ...bad }, 400]),
  ["POST", "/api/metadata/container", {}, 400],
  ["POST", "/api/metadata/container", { source: { infoHash: "0".repeat(40), fileIndex: 0 } }, 400],
  ["POST", "/api/metadata/episodes", {}, 400],
  ["POST", "/api/metadata/episodes", { tmdbId: 1 }, 400],
  ["POST", "/api/metadata/episodes", { tmdbId: 1, season: 1 }, 400],
  ["POST", "/api/metadata/episodes", { tmdbId: 1, season: 1, language: "en-US", files: [5] }, 400],
  ["POST", "/api/metadata/episodes", { tmdbId: 1, season: 1, language: "en-US", files: [] }, 413],
  ["GET", "/api/metadata/image/:size/:file", undefined, 404],
  ["GET", "/api/metadata/cover/:source/:id", undefined, 404],
  ["POST", "/api/subtitles/search", {}, 400],
  ["POST", "/api/subtitles/file", {}, 400]
];
/** The routes that read nothing of a request, so that no request to them is a bad one. */
const READ_NOTHING = ["/api/proxy-clients/health", "/health", "/healthz", "/about", "/env.js", "/vendor/hls.min.js"];
/** The routes of a WebSocket. */
const WEB_SOCKETS = ["/internal/hand-over", "/ws/proxy-tunnel", "/ws/browser-signal"];

const textOf = (body) => (body === undefined || typeof body === "string" ? body : JSON.stringify(body));

test("every route answers a bad request with a problem of its status", WIRE_BOUND, async (t) => {
  const { ask } = await startServer(t);
  for (const [method, path, body, status] of BAD_REQUESTS) {
    const { detail, error } = assertProblem(await ask(method, path.replaceAll(":", "no-"), { body: textOf(body) }), status);
    assert.ok(detail, `${method} ${path} says what is wrong with ${textOf(body)}; error: ${error}`);
  }
});

test("the lists cover every route the server registers", { ...BOUND }, async () => {
  const source = await readFile(new URL("server.js", ROOT), "utf8");
  const registered = [...source.matchAll(/\bapp\.(?:get|post|put|delete|route|all)\(\s*"([^"]+)"(,\s*\{ websocket: true \})?/g)]
    .filter(([, , isSocket]) => !isSocket).map(([, path]) => path);
  assert.ok(registered.length > 10);
  assert.deepEqual([...registered].sort(), [...new Set([...BAD_REQUESTS.map(([, path]) => path), ...READ_NOTHING])].sort());
  assert.deepEqual([...source.matchAll(/\bwebSocketRoute\(\s*"([^"]+)"/g)].map(([, path]) => path).sort(), [...WEB_SOCKETS].sort());
});

test("what no route takes is answered with a problem", WIRE_BOUND, async (t) => {
  const { ask } = await startServer(t);
  for (const [method, path] of [["GET", "/nowhere"], ["POST", "/nowhere"], ["PUT", "/health"], ["GET", "/api/proxy-clients/seen"],
    ["GET", "/vendor/nothing.js"], ["GET", "/vendor/contract/nothing.js"], ["GET", "/internal/hand-over"]]) {
    const problem = assertProblem(await ask(method, path), 404);
    assert.deepEqual([problem.type, problem.title], ["about:blank", STATUS_CODES[404]], `${method} ${path}`);
  }
});

test("the route of a WebSocket asked without an upgrade is answered with a problem 404", WIRE_BOUND, async (t) => {
  // With a peer named, so that the handover route itself answers and not the guard before it.
  const { ask } = await startServer(t, { env: { SERVER_PEER: await silentPeer(t) } });
  for (const path of WEB_SOCKETS) {
    const problem = assertProblem(await ask("GET", path), 404);
    assert.deepEqual([problem.type, problem.title], ["about:blank", STATUS_CODES[404]], path);
  }
});

test("a request the server cannot read is answered with a problem", WIRE_BOUND, async (t) => {
  const { ask } = await startServer(t);
  assertProblem(await ask("GET", "/api/metadata/image/%zz/x"), 400);
  assertProblem(await ask("POST", "/api/proxy-clients/seen", { body: "{not json" }), 400);
  assertProblem(await ask("POST", "/api/proxy-clients/seen", { body: "" }), 400);
  assertProblem(await ask("POST", "/api/proxy-clients/seen", { body: "<id/>", type: "text/xml" }), 415);
});

test("a body larger than its route takes is answered with a problem", WIRE_BOUND, async (t) => {
  const { ask } = await startServer(t);
  for (const [path, limit] of [["/api/subtitles/search", 4096], ["/api/subtitles/file", 8192], ["/api/metadata/identify", IDENTIFY_BODY_LIMIT],
    ["/api/metadata/container", CONTAINER_BODY_LIMIT], ["/api/metadata/episodes", EPISODES_BODY_LIMIT]]) {
    // Only stated: the server answers and closes without reading it, which can break the sending of a body before the answer is read.
    assertProblem(await ask("POST", path, { length: limit + 1 }), 413);
  }
});

test("an error answer to HEAD has the type of a problem and no body", WIRE_BOUND, async (t) => {
  const { ask } = await startServer(t);
  for (const path of ["/api/metadata/image/no/no", "/nowhere"]) {
    const { status, type, body } = await ask("HEAD", path);
    assert.deepEqual([status, isProblemType(type), body], [404, true, ""], `${path}: ${type}`);
  }
});

test("the message of an error thrown in a route is in the log and not in the answer", WIRE_BOUND, async (t) => {
  const { ask, output } = await startServer(t, { preload: [new URL("./fixtures/throwing-route.js", import.meta.url).href] });
  const answer = await ask("GET", "/env.js");
  assert.match(output(), /no such column in \/var\/lib\/internal\.db/);
  assert.doesNotMatch(answer.body, /column|internal\.db/);
  const problem = assertProblem(answer, 500);
  assert.deepEqual([problem.type, problem.title], ["about:blank", STATUS_CODES[500]]);
});

for (const [what, error, status] of [
  ["an error that states a status of an error", { statusCode: 599 }, 599],
  ["an error of Fastify's own that is the server's fault", { statusCode: 500, code: "FST_ERR_REP_INVALID_PAYLOAD_TYPE" }, 500],
  ["an error with a status that is none of an error", { statusCode: 200 }, 500],
  ["an error with a status above the last", { statusCode: 600 }, 500],
  ["an error without a status", {}, 500]
]) {
  test(`${what} is a problem ${status} without its message, which is one line of the log with the route`, BOUND, (t) => {
    const { mock } = t.mock.method(console, "error", () => {});
    const reply = plainReply();
    replyError(Object.assign(new Error("no file /var/lib/a\n[server] forged"), error), { method: "GET", routeOptions: { url: "/env.js" } }, reply);
    assert.deepEqual([reply.statusCode, reply.body.type, reply.body.detail], [status, "about:blank", undefined]);
    assert.equal(mock.callCount(), 1);
    const [line] = mock.calls[0].arguments;
    assert.ok(line.startsWith(`[http] GET /env.js failed with ${status}: Error: no file /var/lib/a`), line);
    assert.doesNotMatch(line, /\n/);
  });
}

test("an instance that stands by answers every page with a problem, and its health as before", WIRE_BOUND, async (t) => {
  const { ask } = await startServer(t, { env: { SERVER_PEER: await startPeer(t, "999.0.0") }, ready: /: standby\n/ });
  for (const path of ["/", "/nowhere", "/api/proxy-clients/health", "/env.js"]) {
    assert.ok(assertProblem(await ask("GET", path), 503).detail, path);
  }
  for (const path of ["/health", "/healthz"]) {
    const { status, body } = await ask("GET", path);
    assert.deepEqual([status, JSON.parse(body).instance], [200, { state: "standby", slot: "b" }], path);
  }
});

test("the health answers keep the members that the deploy checks read", { ...WIRE_BOUND }, async (t) => {
  const { ask } = await startServer(t);
  const [health, healthz] = [await ask("GET", "/health"), await ask("GET", "/healthz")];
  const instance = { state: "serving", slot: "b" };
  assert.deepEqual([health.status, JSON.parse(health.body)], [200, { ok: true, status: "ok", version, disk: null, instance }]);
  assert.deepEqual([healthz.status, JSON.parse(healthz.body)], [200, { ok: true, status: "ok", version, instance }]);
  assert.match(health.type, /^application\/json/);
});

for (const [path, handler] of [["/health", handleHealthGet], ["/healthz", handleHealthzGet]]) {
  test(`${path} of a server that is shutting down is a problem that keeps ok and version`, BOUND, async (t) => {
    const app = routeApp(t);
    app.get(path, async (req, reply) => handler(req, reply, { shutdownState: { isShuttingDown: true }, version: "1.2.3" }));
    const problem = assertProblem(await answerOf(await app.inject(path)), 503);
    assert.deepEqual([problem.ok, problem.version], [false, "1.2.3"]);
  });
}

/**
 * A connection that a closing server does not end: one request on it is answered and the next is sent but for its last line,
 * both in one write, so the server has read of the second what was sent. `finish` sends that line and gives the answer.
 */
async function requestBegun(t, port, method, path) {
  const socket = connect(port, "127.0.0.1");
  t.after(() => socket.destroy());
  socket.setEncoding("utf8");
  socket.write(`HEAD /healthz HTTP/1.1\r\nhost: a\r\n\r\n${method} ${path} HTTP/1.1\r\nhost: a\r\ncontent-length: 0\r\n`);
  await once(socket, "data");
  return { async finish() {
    let text = "";
    socket.on("data", (chunk) => { text += chunk; });
    socket.write("\r\n");
    await once(socket, "close");
    const [head, body] = text.split("\r\n\r\n");
    return { status: Number(head.split(" ")[1]), type: /^content-type: (.*)$/im.exec(head)?.[1], body };
  } };
}

test("a server that is closing answers every route with a problem 503, and ends with code 0", WIRE_BOUND, async (t) => {
  const { port, child, exited } = await startServer(t);
  const routes = [["GET", "/"], ["GET", "/nowhere"], ["GET", "/vendor/contract/problem.js"], ["GET", "/ws/proxy-tunnel"], ["GET", "/ws/browser-signal"],
    ...READ_NOTHING.map((path) => ["GET", path]), ...BAD_REQUESTS.map(([method, path]) => [method, path.replaceAll(":", "no-")])];
  const begun = await Promise.all(routes.map(([method, path]) => requestBegun(t, port, method, path)));
  // The server ends a connection without a request once it refuses new ones; from then on Fastify too counts as closing.
  const idle = connect(port, "127.0.0.1");
  t.after(() => idle.destroy());
  idle.resume();
  idle.write("HEAD /healthz HTTP/1.1\r\nhost: a\r\n\r\n");
  await once(idle, "data");
  child.kill("SIGTERM");
  await once(idle, "close");
  for (const [at, [method, path]] of routes.entries()) {
    const { detail, ok, version: stated } = assertProblem(await begun[at].finish(), 503);
    assert.equal(detail, "This server is shutting down.", `${method} ${path}`);
    assert.deepEqual([ok, stated], path.startsWith("/health") ? [false, version] : [undefined, undefined], `${method} ${path}`);
  }
  assert.deepEqual(await exited, [0, null]);
});

const LENGTH = { "Content-Range": "bytes */5" };
for (const [what, status, error, contentRange] of [
  ["the first status of a refusal", 400, {}],
  ["the last status of a refusal", 499, {}],
  ["a code that is not Fastify's", 403, { code: "EPERM" }],
  ["a code that holds Fastify's prefix further on", 403, { code: "ERR_FST_" }],
  ["the length of a file and another status", 412, { headers: LENGTH }],
  ["the length of a file and 416", 416, { headers: LENGTH }, "bytes */5"],
  ["416 and no length", 416, {}]
]) {
  test(`a refusal of the client's request with ${what} is a problem ${status} without its message, and no line of the log`, BOUND, (t) => {
    const { mock } = t.mock.method(console, "error", () => {});
    const reply = plainReply();
    replyError(Object.assign(new Error("no file /var/lib/a"), { statusCode: status }, error), { method: "GET", routeOptions: { url: "/*" } }, reply);
    assert.deepEqual([reply.statusCode, reply.body.type, reply.body.detail, reply.getHeader("content-range")], [status, "about:blank", undefined, contentRange]);
    assert.equal(mock.callCount(), 0);
  });
}

/** One file of each folder that is served, the page's own first. */
const FILES = ["/index.html", "/vendor/hls.mjs", "/vendor/media-chrome/index.js", "/vendor/contract/problem.js", "/vendor/tinybase/index.js"];

for (const [what, status, headersFor, contentRange] of [
  ["a range outside the file", 416, (length) => ({ range: `bytes=${length}-` }), (length) => `bytes */${length}`],
  ["a condition the file does not meet", 412, () => ({ "if-match": '"another"' }), () => undefined]
]) {
  test(`${what} is answered with a problem ${status} and is no fault in the log`, WIRE_BOUND, async (t) => {
    const { ask, output, child } = await startServer(t, { preload: [new URL("./fixtures/throwing-route.js", import.meta.url).href] });
    for (const path of FILES) {
      const { status: found, headers } = await ask("GET", path);
      assert.equal(found, 200, path);
      const length = Number(headers["content-length"]);
      const answer = await ask("GET", path, { headers: headersFor(length) });
      const { type, detail } = assertProblem(answer, status);
      assert.deepEqual([type, answer.headers["content-range"]], ["about:blank", contentRange(length)], path);
      assert.doesNotMatch(String(detail), /node_modules|\n/, path);
    }
    // A fault of the server comes after them, so its line is the last of the log that these requests could write.
    assertProblem(await ask("GET", "/env.js"), 500);
    while (!output().includes("internal.db")) await once(child.stderr, "data");
    const faults = output().match(/^.*(?:failed with|\bat .*:\d+:\d+).*$/gm);
    assert.equal(faults.length, 1, faults.join("\n"));
    assert.match(faults[0], /^\[http\] GET \/env\.js failed with 500: /);
  });
}

const ORIGIN = { origin: "https://page.example" };
const ASKS_METHOD = { "access-control-request-method": "POST" };

for (const [what, paths] of [
  ["an unknown address", ["/nowhere", "/vendor/contract/nothing.js"]],
  // It names no methods, as the answer to another method the address does not take: RFC 9110, 9.3.7 obliges no server to more.
  ["a known address", ["/", "/index.html", "/health", "/env.js", "/api/proxy-clients/choose", "/ws/browser-signal", "/vendor/contract/problem.js"]]
]) {
  test(`OPTIONS that is no preflight is answered on ${what} as any other method no route has`, WIRE_BOUND, async (t) => {
    const { ask } = await startServer(t);
    for (const path of paths) {
      const other = assertProblem(await ask("PUT", path), 404);
      for (const headers of [{}, ORIGIN, ASKS_METHOD]) {
        assert.deepEqual(assertProblem(await ask("OPTIONS", path, { headers }), 404), other, `${path} with ${JSON.stringify(headers)}`);
      }
    }
  });
}

test("a preflight is answered 204 with the origin and the methods, on a known address and an unknown one", WIRE_BOUND, async (t) => {
  const { ask } = await startServer(t);
  for (const path of ["/api/proxy-clients/choose", "/index.html", "/nowhere"]) {
    const { status, headers, body } = await ask("OPTIONS", path, { headers: { ...ORIGIN, ...ASKS_METHOD, "access-control-request-headers": "content-type" } });
    assert.deepEqual([status, body, headers["access-control-allow-origin"], headers["access-control-allow-methods"], headers["access-control-allow-headers"]],
      [204, "", ORIGIN.origin, "GET, POST, OPTIONS", "content-type"], path);
  }
});

/** A source of images or covers that cannot be reached. */
const unavailable = { fetch: async () => { throw new MetadataUnavailableError("the image source answered 500"); } };

for (const [what, handler, deps, url] of [
  ["an image", handleApiMetadataImageGet, { images: unavailable }, "/w500/poster1234.jpg"],
  ["a cover", handleApiMetadataCoverGet, { covers: unavailable }, "/stashdb/1"]
]) {
  test(`${what} whose source fails is a problem that says why and is not kept`, BOUND, async (t) => {
    const app = routeApp(t);
    app.get(handler === handleApiMetadataImageGet ? "/:size/:file" : "/:source/:id", async (req, reply) => handler(req, reply, deps));
    const response = await app.inject(url);
    assert.equal(response.headers["cache-control"], "no-store");
    assert.equal(assertProblem(await answerOf(response), 502).detail, "the image source answered 500");
  });
}

for (const [result, status] of [["expired", 410], ["unavailable", 503]]) {
  test(`a subtitle that is ${result} is a problem ${status}`, BOUND, async (t) => {
    const app = routeApp(t);
    app.post("/file", async (req, reply) => handleApiSubtitlesFilePost(req, reply, { subtitles: { file: async () => ({ status: result }) } }));
    const response = await app.inject({ method: "POST", url: "/file", payload: { token: "t" } });
    assert.match(assertProblem(await answerOf(response), status).detail, /^This subtitle is unavailable/);
    assert.equal(response.headers["cache-control"], "no-store");
  });
}

test("an error status is set nowhere but in the one function", BOUND, async () => {
  const files = ["server.js"];
  for (const folder of ["routes", "services"]) {
    for (const file of await readdir(new URL(folder, ROOT), { recursive: true })) if (file.endsWith(".js")) files.push(`${folder}/${file}`);
  }
  const found = [];
  for (const file of files) {
    (await readFile(new URL(file, ROOT), "utf8")).split("\n").forEach((line, at) => {
      if (/\.(code|status)\([45][0-9]{2}\)/.test(line)) found.push(`${file}:${at + 1}`);
    });
  }
  assert.deepEqual(found, []);
});
