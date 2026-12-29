/**
 * @file The hls.js file as `server.js` serves it and as its start check takes it (torrent-tv/meta#588). `server.js` runs
 * as its own process on 127.0.0.1.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { PAST_THEIR_SAMPLE } from "./fixtures/caption-fragments.js";
import { hlsWorker } from "./fixtures/hls-worker.js";
import { initSegment } from "./fixtures/mp4-fragment.js";
import { startServerProcess } from "./fixtures/server-process.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const env = { ...process.env, SERVER_PEER: "", SERVER_CACHE_DIR: "", PROXY_TOKEN: "", STATIC_VOLUME_DIR: "", STATIC_RELEASE: "" };
// A server process started on a cold machine has taken over 20 s to listen (test/server-handover.test.js).
const START = { timeout: 120_000 };
const BOUND = { timeout: 30_000 };

let port;
const stops = [];
before(async () => { ({ port } = await startServerProcess({ after: stop => { stops.push(stop); } }, { env })); }, START);
after(async () => { for (const stop of stops) await stop(); });

/** As a browser asks: `fetch` of Node would add `cache-control: no-cache` to a request with an `if-none-match` of its own. */
async function get(file, headers = {}) {
  const [response] = await once(http.get({ host: "127.0.0.1", port, path: `/vendor/${file}`, headers }), "response");
  return { status: response.statusCode, headers: response.headers, body: await text(response) };
}

test("the served hls.min.js reads no caption unit past its sample", { ...BOUND }, async () => {
  const read = hlsWorker((await get("hls.min.js")).body);
  for (const [run, build] of Object.entries(PAST_THEIR_SAMPLE)) {
    const fragment = build(100);
    const { captionBytes } = read(initSegment(), fragment);
    assert.ok(captionBytes <= fragment.length, `${captionBytes} bytes read of ${fragment.length}, ${run}`);
  }
});

test("hls.min.js is served as a script the browser keeps and asks about by its ETag", BOUND, async () => {
  const response = await get("hls.min.js");
  assert.equal(response.status, 200);
  assert.match(response.headers["content-type"], /^(?:text|application)\/javascript; charset=utf-8$/i);
  assert.equal(response.headers["cache-control"], "public, max-age=0");
  const tag = response.headers.etag;
  assert.match(tag, /^(?:W\/)?"[^"]+"$/);
  // A tag that did not follow the text would keep an earlier text in the browser.
  assert.ok(tag.includes(createHash("sha256").update(response.body).digest("base64url")), tag);
  // nginx compresses the answer on its way and makes its ETag a weak one, which is what the browser sends back.
  for (const known of [tag, `W/${tag.replace(/^W\//, "")}`, `"another", ${tag}`, "*"]) {
    const again = await get("hls.min.js", { "if-none-match": known });
    assert.equal(again.status, 304, known);
    assert.equal(again.body, "");
    // The browser takes the headers of a 304 for the file it keeps.
    assert.equal(again.headers["content-type"], undefined);
  }
  for (const other of ['"another"', tag.replace(/.{4}"$/, 'W/$&')]) {
    assert.equal((await get("hls.min.js", { "if-none-match": other })).status, 200, other);
  }
});

test("hls.min.js has the content type of the static files beside it", BOUND, async () => {
  assert.equal((await get("hls.min.js")).headers["content-type"], (await get("hls.js")).headers["content-type"]);
});

test("the other files of hls.js are served as they are", BOUND, async () => {
  const response = await get("hls.min.js.map");
  assert.equal(response.status, 200);
  assert.equal(response.body, readFileSync(path.join(root, "node_modules/hls.js/dist/hls.min.js.map"), "utf8"));
});

test("the server's start check fails on an hls.js file it cannot change, and names what is missing", { ...START }, async t => {
  // The server's own files over another file of hls.js: every folder and package is a link but that one.
  const directory = mkdtempSync(path.join(tmpdir(), "ttv-588-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const file of ["server.js", "package.json"]) copyFileSync(path.join(root, file), path.join(directory, file));
  for (const folder of ["public", "routes", "services", "store", "utils"]) symlinkSync(path.join(root, folder), path.join(directory, folder));
  const packages = path.join(root, "node_modules");
  mkdirSync(path.join(directory, "node_modules"));
  for (const name of readdirSync(packages)) {
    if (name !== "hls.js") symlinkSync(path.join(packages, name), path.join(directory, "node_modules", name));
  }
  const dist = path.join(directory, "node_modules/hls.js/dist");
  cpSync(path.join(packages, "hls.js/package.json"), path.join(directory, "node_modules/hls.js/package.json"));
  mkdirSync(dist);
  const missing = "e.subarray(Ae,Ae+Ie)";
  writeFileSync(path.join(dist, "hls.min.js"), readFileSync(path.join(packages, "hls.js/dist/hls.min.js"), "utf8").replace(missing, "e"));

  const child = spawn(process.execPath, [path.join(directory, "server.js"), "--check"], { env, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => { child.kill("SIGKILL"); });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const [code] = await once(child, "close");
  assert.notEqual(code, 0, output);
  assert.ok(output.includes(missing), output);
});
