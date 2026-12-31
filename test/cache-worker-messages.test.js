/**
 * @file The messages between the server and its cache worker (torrent-tv/meta#574, criteria 2.2 and 7): events of the contract
 * in both directions, checked where they enter. The worker runs as the server starts it, on a directory of its own; for the
 * server's side the worker's place is taken by the test. Waits for the version of `@torrent-tv/contract` that has `cache.*`.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { DiskCache } from "../services/cache/DiskCache.js";
import { SubtitleService } from "../services/subtitles/SubtitleService.js";
import { eventFrom, isEvent } from "./fixtures/contract-events.js";

const BOUND = { timeout: 10_000 };
const MAIN = "/threads/main";
const CACHE = "/threads/cache";
const NOW = 1_000;
const DROPPED = /^\[contract\] dropped type=\S+ reason=(\S+) path=(\S+) from=\S+$/;

/** The contract's own check of a message inside a program: the first error, or null. */
async function errorOf(type, message) {
  const { validateEvent } = await import("@torrent-tv/contract/validators-inside.js");
  return validateEvent(type, message);
}

async function directoryOf(t) {
  const directory = await mkdtemp(join(tmpdir(), "ttv-cache-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

/** The worker as `DiskCache` starts it, and what it says. */
async function startWorker(t) {
  const worker = new Worker(new URL("../services/cache/cache-worker.js", import.meta.url), {
    workerData: { directory: await directoryOf(t), budgetBytes: 1024 ** 2, reserveBytes: 0, maxEntryBytes: 1024 ** 2 },
    stderr: true
  });
  t.after(() => worker.terminate());
  const answers = [];
  let printed = "";
  worker.stderr.setEncoding("utf8").on("data", (text) => { printed += text; });
  const ended = Promise.all([once(worker, "exit"), once(worker.stderr, "end")]);
  worker.on("message", (answer) => { answers.push(answer); });
  const send = (message) => { worker.postMessage(message); };
  /** Sends a request and gives its answer; every message sent before it has been read by then. */
  const ask = async (type, data) => {
    const request = eventFrom(MAIN, type, data);
    send(request);
    for (;;) {
      const answer = answers.find(({ causationid, id }) => causationid === request.id || id === request.id);
      if (answer) return answer;
      await Promise.race([once(worker, "message"), ended.then(() => { throw new Error(`the worker ended: ${printed}`); })]);
    }
  };
  return { send, ask, answers,
    /** Ends the worker and gives the lines it wrote. */
    lines: async () => {
      send(eventFrom(MAIN, "cache.close", {}));
      await ended;
      return printed.split("\n").filter(Boolean);
    } };
}

test("the worker answers each request with one event that names it", BOUND, async (t) => {
  const worker = await startWorker(t);
  const set = { key: "tmdb|1", value: { title: "Film" }, ttlMs: 60_000, now: NOW };
  const answers = [await worker.ask("cache.set", set), await worker.ask("cache.get", { key: "tmdb|1", now: NOW }),
    await worker.ask("cache.get", { key: "tmdb|2", now: NOW }), await worker.ask("cache.set", { ...set, ttlMs: 0 }), await worker.ask("cache.close", {})];
  assert.deepEqual(answers.map((answer) => isEvent(answer, "cache.result")), answers.map(() => true));
  assert.deepEqual(answers.map(({ data }) => data?.result), [true, { title: "Film" }, undefined, false, true]);
  for (const answer of answers) {
    assert.equal(await errorOf("cache.result", answer), null, JSON.stringify(answer));
    assert.equal(answer.source, CACHE);
  }
  assert.equal(new Set(answers.map(({ id }) => id)).size, answers.length);
});

const get = { key: "tmdb|1", now: NOW };
const set = { key: "tmdb|1", value: "other", ttlMs: 60_000, now: NOW };
const request = (type, data, about) => () => eventFrom(MAIN, type, data, about);
/** Name, the message, the reason and the field of the line, and whether its id can be read. */
const REFUSED = [
  ["a message that is null", () => null, "json", "-", false],
  ["a message that is text and no event", () => "{\"id\":", "json", "-", false],
  ["a message that is a list", () => [], "json", "-", false],
  ["a request in the form of the version before", () => ({ id: 1, method: "get", key: "tmdb|1", now: NOW }), "type", "/type", false],
  ["an unknown type", request("cache.drop", get), "type", "/type", true],
  ["a type without the prefix", request("cache.get", get, { type: "cache.get" }), "type", "/type", true],
  ["an answer as a request", request("cache.result", {}, { causationid: randomUUID() }), "type", "/type", true],
  ["another sender", () => eventFrom(CACHE, "cache.set", set), "source", "/source", true],
  ["no sender", request("cache.set", set, { source: undefined }), "source", "/source", true],
  ["an id that is no UUID", request("cache.set", set, { id: "1" }), "schema", "/id", false],
  ["`get` without a key", request("cache.get", { now: NOW }), "schema", "/data/key", true],
  ["`get` with a key that is a number", request("cache.get", { ...get, key: 1 }), "schema", "/data/key", true],
  ["`get` with a time that is text", request("cache.get", { ...get, now: "1000" }), "schema", "/data/now", true],
  ["`set` with an empty key", request("cache.set", { ...set, key: "" }), "schema", "/data/key", true],
  ["`set` without a value", request("cache.set", { ...set, value: undefined }), "schema", "/data/value", true],
  ["`set` with a life that is text", request("cache.set", { ...set, ttlMs: "60000" }), "schema", "/data/ttlMs", true],
  ["`set` with a life that is no number", request("cache.set", { ...set, ttlMs: Number.NaN }), "schema", "/data/ttlMs", true],
  ["`set` with a field too many", request("cache.set", { ...set, bytes: 1 }), "schema", "/data/bytes", true],
  ["`close` with a field", request("cache.close", { now: NOW }), "schema", "/data/now", true]
];

for (const [name, message, reason, path, readable] of REFUSED) {
  test(`the worker drops ${name} with one line, changes nothing and ${readable ? "answers it" : "goes on"}`, BOUND, async (t) => {
    const worker = await startWorker(t);
    await worker.ask("cache.set", { ...set, value: "kept" });
    const sent = message();
    worker.send(sent);
    assert.equal((await worker.ask("cache.get", get)).data?.result, "kept");
    const refusals = worker.answers.slice(1, -1);
    assert.equal(refusals.length, readable ? 1 : 0, JSON.stringify(refusals));
    for (const refusal of refusals) {
      assert.equal(await errorOf("cache.result", refusal), null, JSON.stringify(refusal));
      assert.equal(refusal.causationid, sent.id);
      assert.equal(typeof refusal.data.error, "string");
    }
    const lines = await worker.lines();
    assert.equal(lines.length, 1, lines.join("\n"));
    assert.deepEqual(DROPPED.exec(lines[0])?.slice(1), [reason, path], lines[0]);
  });
}

/** A `DiskCache` whose worker is the test: what it is sent, and how it answers. */
async function serverSide(t) {
  const sent = [];
  let worker;
  t.mock.method(Worker.prototype, "postMessage", function postMessage(message) {
    worker = this;
    sent.push(message);
  });
  const warn = t.mock.method(console, "warn", () => {});
  const cache = new DiskCache({ directory: await directoryOf(t), reserveBytes: 0, now: () => NOW });
  t.after(() => worker?.terminate());
  return { cache, sent, films: cache.namespace("tmdb"), lines: () => warn.mock.calls.map(({ arguments: [line] }) => String(line)),
    /** The worker's answer to a request, with what is wrong with it. */
    answer: (asked, data, about = {}) => {
      if (asked) assert.match(String(asked.type), /^courses\.webauth\.cache\./, "the request is an event of the contract");
      worker.emit("message", { ...eventFrom(CACHE, "cache.result", data, { causationid: asked?.id }), ...about });
    },
    say: (message) => { worker.emit("message", message); } };
}

test("the server asks its worker with events of the contract, each under an id of its own", BOUND, async (t) => {
  const { cache, sent, films } = await serverSide(t);
  void films.get("1");
  void films.set("1", { title: "Film" }, 60_000);
  void cache.close();
  const types = ["cache.get", "cache.set", "cache.close"];
  assert.deepEqual(sent.map((message, at) => isEvent(message, types[at])), [true, true, true]);
  assert.deepEqual(await Promise.all(sent.map((message, at) => errorOf(types[at], message))), [null, null, null]);
  assert.deepEqual(sent.map(({ data }) => data), [{ key: "tmdb|1", now: NOW }, { key: "tmdb|1", value: { title: "Film" }, ttlMs: 60_000, now: NOW }, {}]);
  assert.equal(new Set(sent.map(({ id }) => id)).size, 3);
  assert.deepEqual(sent.map(({ source }) => source), [MAIN, MAIN, MAIN]);
});

for (const [name, data, about, reason, path] of [
  ["another sender", { result: "wrong" }, { source: MAIN }, "source", "/source"],
  ["an unknown type", { result: "wrong" }, { type: "courses.webauth.cache.done" }, "type", "/type"],
  ["a request as an answer", { key: "tmdb|1", now: NOW }, { type: "courses.webauth.cache.get" }, "type", "/type"],
  ["an error that is a number", { error: 5 }, {}, "schema", "/data/error"],
  ["a field too many", { result: "wrong", bytes: 1 }, {}, "schema", "/data/bytes"],
  ["an id that is no UUID", { result: "wrong" }, { id: "1" }, "schema", "/id"]
]) {
  test(`the server drops an answer with ${name} with one line, and its request ends as a miss`, BOUND, async (t) => {
    const { sent, films, lines, answer } = await serverSide(t);
    const [wrong, good] = [films.get("1"), films.get("2")];
    answer(sent[0], data, about);
    answer(sent[1], { result: "right" });
    assert.deepEqual(await Promise.all([wrong, good]), [undefined, "right"]);
    const dropped = lines().filter((line) => line.startsWith("[contract]"));
    assert.equal(dropped.length, 1, dropped.join("\n"));
    assert.deepEqual(DROPPED.exec(dropped[0])?.slice(1), [reason, path], dropped[0]);
  });
}

test("an answer that is no event or names no request leaves the requests waiting for theirs", BOUND, async (t) => {
  const { sent, films, lines, answer, say } = await serverSide(t);
  const film = films.get("1");
  for (const message of [null, "{\"id\":", { id: 1, result: "wrong" }]) say(message);
  answer(null, { result: "wrong" }, { causationid: undefined });
  answer(null, { result: "wrong" }, { causationid: randomUUID() });
  answer(sent[0], { result: "right" });
  assert.equal(await film, "right");
  assert.deepEqual(lines().map((line) => DROPPED.exec(line)?.slice(1)),
    [["json", "-"], ["json", "-"], ["type", "/type"], ["schema", "/causationid"]]);
});

test("a worker that refuses every request costs the viewer nothing, and says so once", BOUND, async (t) => {
  const { sent, lines, answer, cache } = await serverSide(t);
  const item = { provider: "fake", id: "1", language: "en" };
  const service = new SubtitleService({ cache: cache.namespace("subtitles"), providers: [{ name: "fake", search: async () => ({ status: "complete", items: [item] }) }] });
  const search = service.search({ kind: "movie", tmdbId: 1 });
  let isDone = false;
  void search.finally(() => { isDone = true; });
  for (let answered = 0; !isDone; await new Promise(setImmediate)) {
    for (; answered < sent.length; answered += 1) answer(sent[answered], { error: "SQLITE_FULL" });
  }
  const { providers: [found] } = await search;
  assert.deepEqual([found.status, found.items.map(({ id }) => id)], ["complete", ["1"]]);
  assert.ok(sent.length > 1);
  assert.deepEqual(lines(), ["[cache] disk cache unavailable: SQLITE_FULL"]);
});

test("a value that cannot be sent to the worker is not kept, and nobody is refused for it", BOUND, async (t) => {
  t.mock.method(console, "warn", () => {});
  const cache = new DiskCache({ directory: await directoryOf(t), reserveBytes: 0 });
  t.after(() => cache.close());
  const circle = {};
  circle.self = circle;
  const values = [undefined, circle, { size: 1n }, { name() {} }];
  const kept = await Promise.all(values.map(async (value, at) => cache.namespace("files").set(String(at), value, 60_000)));
  assert.deepEqual(kept.map(Boolean), [false, false, false, false]);
  assert.equal(await cache.namespace("files").set("4", "kept", 60_000), true);
});

test("a request that fails inside the worker is answered with an error, and costs the viewer nothing", BOUND, async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const directory = await directoryOf(t);
  const cache = new DiskCache({ directory, reserveBytes: 0 });
  t.after(() => cache.close());
  const films = cache.namespace("tmdb");
  assert.equal(await films.set("1", "film", 60_000), true);
  const file = new DatabaseSync(join(directory, "cache.sqlite"));
  file.exec("DROP TABLE entries");
  file.close();
  assert.deepEqual(await Promise.all([films.get("1"), films.set("2", "film", 60_000)]), [undefined, undefined]);
  assert.deepEqual(warn.mock.calls.map(({ arguments: [line] }) => line), ["[cache] disk cache unavailable: ERR_SQLITE_ERROR"]);
});

test("the server sends its worker no more than 16 requests and 16 MiB at a time, and all that come after an answer", BOUND, async (t) => {
  const { sent, films, answer } = await serverSide(t);
  const large = "a".repeat(6 * 1024 ** 2);
  for (let at = 0; at < 4; at += 1) {
    const kept = films.set(String(at), large, 60_000);
    assert.equal(sent.length, at + 1, "the bytes of an answered request are free again");
    answer(sent[at], { result: true });
    assert.equal(await kept, true);
  }
  void films.set("4", large, 60_000);
  void films.set("5", large, 60_000);
  assert.equal(await films.set("6", large, 60_000), undefined);
  for (let at = 0; at < 14; at += 1) void films.get(String(at));
  assert.equal(await films.get("14"), undefined);
  assert.equal(sent.length, 4 + 16);
});

test("a cache whose worker cannot start answers every read as a miss", BOUND, async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const directory = join(await directoryOf(t), "taken");
  await writeFile(directory, "a file");
  const cache = new DiskCache({ directory, reserveBytes: 0 });
  assert.equal(await cache.namespace("tmdb").get("1"), undefined);
  assert.equal(await cache.namespace("tmdb").set("1", "film", 60_000), undefined);
  await cache.close();
  assert.equal(warn.mock.callCount(), 1);
});
