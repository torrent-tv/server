import assert from "node:assert/strict";
import { mock, test } from "node:test";

const CHECK = { timeout: 5000 };
mock.timers.enable({ apis: ["setInterval"] });
globalThis.window = Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 720 });
globalThis.document = { visibilityState: "visible" };
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Chrome/157" }, configurable: true });

const server = [];
let serverReply = () => ({ status: 204, ok: true });
globalThis.fetch = async (_url, { body }) => { server.push(body); return serverReply(); };
await import("../public/shared/client-logger.js");
const logger = window.__ttvClientLogger;
const turn = () => new Promise(resolve => setImmediate(resolve));
const messages = body => JSON.parse(body).lines.map(line => line.msg);
const native = (owner, sequence, fields) => ({ version: 2, producer: "browser", incarnation: owner, sequence, at: 100, ...fields });
const end = (owner, sequence = 2) => native(owner, sequence, { event: "stream", phase: "end", highWater: sequence });
const begin = owner => native(owner, 1, { event: "stream", phase: "begin" });
const record = row => logger.recordWaitTrace(row);
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const exactIn = (body, row) => messages(body).some(line => {
  if (!line.startsWith("[wait-trace] ")) return false;
  try { return canonical(JSON.parse(line.slice(13))) === canonical(row); } catch { return false; }
});
async function observed(calls, row) {
  for (let n = 0; n < 20 && !calls.some(body => exactIn(body, row)); n++) await turn();
  assert.ok(calls.some(body => exactIn(body, row)), "exact marker reached a real sink call");
}

test("alive marker proof waits for real accepted exact batch; earlier accepted rows, queued marker and wrong owner do not suffice", CHECK, async () => {
  const calls = [];
  const response = Promise.withResolvers();
  const marker = end("alive-a");
  logger.setProxySink({ isOpen: () => true, send: async body => {
    calls.push(body);
    return exactIn(body, marker) ? response.promise : { status: 204, ok: true };
  } });
  record(begin("wrong-owner")); record(end("wrong-owner"));
  record(begin("alive-a"));
  const pending = logger.flushCaptureEnd(marker, { timeoutMs: 2000 });
  let completed = false;
  pending.then(() => { completed = true; });
  await turn();
  assert.equal(completed, false);
  record(marker);
  mock.timers.tick(2000);
  await observed(calls, marker);
  assert.equal(completed, false, "enqueued exact marker is not a response");
  response.resolve({ status: 204, ok: true });
  const result = await pending;
  assert.equal(result.route, "proxy");
  assert.equal(result.owner, marker.incarnation);
  assert.equal(result.sequence, marker.sequence);
  assert.equal(result.highWater, marker.highWater);
  assert.ok(Number.isInteger(result.batchSeq));
});

test("undefined, rejected or non-successful sink responses never establish alive proof; real fallback can", CHECK, async () => {
  for (const [kind, response] of [["undefined", undefined], ["not-real", { ok: true }], ["refusal", { ok: false, status: 503 }]]) {
    const marker = end(`alive-${kind}`);
    const calls = [];
    logger.setProxySink({ isOpen: () => true, send: async body => { calls.push(body); return response; } });
    serverReply = () => ({ ok: false, status: 503 });
    record(begin(marker.incarnation)); record(marker);
    const abort = new AbortController();
    const waiting = logger.flushCaptureEnd(marker, { signal: abort.signal, timeoutMs: 2000 });
    await observed(calls, marker);
    abort.abort();
    assert.equal(await waiting, undefined, kind);
  }
  const marker = end("alive-fallback");
  serverReply = () => ({ ok: true, status: 204 });
  logger.setProxySink({ isOpen: () => true, send: async () => { throw new Error("fake lost connection"); } });
  record(begin(marker.incarnation)); record(marker);
  const proof = await logger.flushCaptureEnd(marker, { timeoutMs: 2000 });
  assert.equal(proof.route, "server");
  assert.equal(proof.owner, marker.incarnation);
  assert.ok(server.some(body => exactIn(body, marker)));
});

test("an ordinary beacon or false matching end cannot establish alive proof", CHECK, async () => {
  const calls = [];
  Object.defineProperty(globalThis.navigator, "sendBeacon", { configurable: true, value: (_url, body) => { calls.push(body); return true; } });
  logger.setProxySink(null);
  serverReply = () => ({ ok: true, status: 204 });
  const marker = end("alive-beacon");
  record(begin(marker.incarnation)); record(marker);
  logger.flushWaitTrace();
  const abort = new AbortController();
  const pending = logger.flushCaptureEnd(marker, { signal: abort.signal, timeoutMs: 2000 });
  await turn();
  abort.abort();
  assert.equal(await pending, undefined);
  assert.ok(calls.length > 0);
});

test("the unarmed ordinary logger continues accepting existing diagnostics", async () => {
  const calls = [];
  logger.setProxySink({ isOpen: () => true, send: async body => { calls.push(body); return { ok: true, status: 204 }; } });
  const marker = end("ordinary-log");
  record(begin(marker.incarnation)); record(marker);
  mock.timers.tick(2000);
  await observed(calls, marker);
});

// Independent literal file-readback oracle for the field harness. These
// simulated source files are separate from accepted HTTP batch evidence.
function completeOriginalSlots(files, marker) {
  const slots = new Map();
  for (const original of files) {
    for (const row of original) {
      if (row.event === "loss" && (row.incarnation === marker.incarnation || row.owner === marker.incarnation)) return false;
      if (row.incarnation !== marker.incarnation) continue;
      const previous = slots.get(row.sequence);
      if (previous && canonical(previous) !== canonical(row)) return false;
      slots.set(row.sequence, row);
    }
  }
  if (slots.size !== marker.highWater || slots.get(1)?.event !== "stream" || slots.get(1)?.phase !== "begin") return false;
  for (let seq = 1; seq <= marker.highWater; seq++) if (!slots.has(seq)) return false;
  return canonical(slots.get(marker.highWater)) === canonical(marker);
}

test("independent readback oracle requires every original owner slot despite HTTP 204 and accommodates exact rotation duplicates", () => {
  const owner = "readback-page";
  const first = begin(owner), second = native(owner, 2, { event: "action", phase: "begin", page: owner, action: "a", revision: 0, originAt: 100 });
  const marker = end(owner, 3);
  assert.equal(completeOriginalSlots([[first, second], [Object.fromEntries(Object.entries(second).reverse()), marker]], marker), true);
  assert.equal(completeOriginalSlots([[first, marker]], marker), false, "accepted marker alone cannot prove missing earlier slot");
  assert.equal(completeOriginalSlots([[first, second], [{ ...second, at: 101 }, marker]], marker), false);
  assert.equal(completeOriginalSlots([[first, second, end("unrelated", 3)]], marker), false);
  assert.equal(completeOriginalSlots([[first, second, marker], [native("logger", 1, { event: "loss", owner, count: 1, reason: "evicted" })]], marker), false);
});
