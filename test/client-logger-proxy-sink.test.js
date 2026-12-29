import assert from "node:assert/strict";
import { mock, test } from "node:test";

/**
 * The forwarder installs itself on import and flushes on a two-second
 * interval, so the page around it is faked once for the whole file: a window
 * to install on, a document, a navigator without `sendBeacon`, and a `fetch`
 * that records what reached the registry server.
 */
mock.timers.enable({ apis: ["setInterval"] });
globalThis.window = Object.assign(new EventTarget(), { innerWidth: 1280, innerHeight: 720 });
globalThis.document = { visibilityState: "visible" };
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/157" }, configurable: true });
/** @type {string[]} bodies the server accepted */
const toServer = [];
globalThis.fetch = async (_url, { body }) => {
  toServer.push(body);
  return { ok: true, status: 200 };
};
await import("../public/shared/client-logger.js");
const logger = /** @type {any} */ (globalThis.window).__ttvClientLogger;

/** Lines of the bodies, flattened. @param {string[]} bodies */
function messagesOf(bodies) {
  return bodies.flatMap((body) => JSON.parse(body).lines.map((line) => line.msg));
}

/** One interval tick, then the promise chains of the sends it started. */
async function flushOnce() {
  mock.timers.tick(2000);
  for (let turn = 0; turn < 10; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("wait trace emitted before proxy connection is replayed to the proxy log", async () => {
  logger.recordWaitTrace({ version: 1, wait: "early", event: "action", process: "A0" });
  /** @type {string[]} */
  const toProxy = [];
  logger.setProxySink({ isOpen: () => true, send: async (body) => { toProxy.push(body); return { ok: true }; } });
  logger.recordWaitTrace({ version: 1, wait: "connected", event: "action", process: "A0" });
  await flushOnce();
  assert.ok(messagesOf(toProxy).some((msg) => msg.includes('"wait":"early"')));
});

test("wait trace is replayed when an existing proxy connection opens", async () => {
  let open = false;
  /** @type {string[]} */
  const toProxy = [];
  logger.setProxySink({ isOpen: () => open, send: async (body) => { toProxy.push(body); return { ok: true }; } });
  logger.recordWaitTrace({ version: 1, wait: "opens-later", event: "action", process: "A0" });
  open = true;
  await flushOnce();
  assert.ok(messagesOf(toProxy).some((msg) => msg.includes('"wait":"opens-later"')));
});

test("replaying more than the ordinary log queue limit preserves every wait event", async () => {
  let open = false;
  /** @type {string[]} */
  const toProxy = [];
  logger.setProxySink({ isOpen: () => open, send: async (body) => { toProxy.push(body); return { ok: true }; } });
  for (let index = 0; index < 700; index++) {
    logger.recordWaitTrace({ version: 1, wait: "large-replay", event: "begin", process: `A${index}` });
  }
  open = true;
  await flushOnce();
  const replayed = messagesOf(toProxy).filter((msg) => msg.includes('"wait":"large-replay"'));
  assert.equal(replayed.length, 700);
});

test("a closed proxy connection is not tried, and a reconnect takes the lines again", async () => {
  let open = true;
  /** @type {string[]} */
  const toProxy = [];
  logger.setProxySink({
    isOpen: () => open,
    send: async (body) => {
      if (!open) {
        throw new Error("Data channel is not open.");
      }
      toProxy.push(body);
      return { ok: true };
    }
  });
  console.info("a line written while the new proxy sink is open");

  await flushOnce();
  assert.ok(toProxy.length > 0, "while the connection is open the proxy takes the lines");
  const serverBefore = toServer.length;

  open = false;
  console.info("a line written after the connection closed");
  await flushOnce();
  const afterClose = messagesOf(toServer.slice(serverBefore));
  assert.ok(afterClose.includes("a line written after the connection closed"), "the server takes the lines");
  assert.ok(afterClose.some((msg) => msg.startsWith("[client-logger] the proxy connection is closed")), "the switch is said");
  assert.equal(afterClose.filter((msg) => msg.startsWith("[client-logger] since")).length, 0, "no batch failed on the dead connection");

  // Field 2026-10-08: with nothing else logged, the old forwarder still wrote a
  // failure line every two seconds for hours, each about the previous one.
  const quiet = toServer.length;
  await flushOnce();
  await flushOnce();
  await flushOnce();
  assert.equal(toServer.length, quiet, "a quiet page sends nothing");

  // A reconnect swaps the connection inside the same transport, so the same
  // sink opens again.
  open = true;
  const proxyBefore = toProxy.length;
  console.info("a line written after the reconnect");
  await flushOnce();
  assert.equal(toServer.length, quiet, "the server is not used once the connection is open again");
  assert.ok(messagesOf(toProxy.slice(proxyBefore)).includes("a line written after the reconnect"));
});

test("a WebRTC transport is as open as the connection it holds now", async () => {
  const { ProxyTransport } = await import("../public/domain/proxy-transport.js");
  const closed = { isOpen: false, fetch: async () => ({ ok: true }) };
  const opened = { isOpen: true, fetch: async () => ({ ok: true }) };
  const transport = ProxyTransport.fromWebRtc(/** @type {any} */ (closed));
  assert.equal(transport.isOpen, false);
  transport.replaceWebRtcProxy(/** @type {any} */ (opened));
  assert.equal(transport.isOpen, true);
  assert.equal(ProxyTransport.fromHttp("http://192.168.1.5:9090").isOpen, true);
});

test("actual evidence makes pre-sink eviction visible in serialized wait records", { timeout: 10000 }, async () => {
  let open = false;
  const toProxy = [];
  logger.setProxySink({ isOpen: () => open, send: async body => { toProxy.push(body); return { ok: true }; } });
  const base = { version: 2, producer: "browser", incarnation: "overflow", at: 10 };
  logger.recordWaitTrace({ ...base, sequence: 1, event: "stream", phase: "begin" });
  for (let sequence = 2; sequence <= 5001; sequence++) {
    logger.recordWaitTrace({ ...base, sequence, event: "action", phase: "begin",
      page: "overflow", action: `action-${sequence}`, revision: 1, originAt: 10 });
  }
  open = true;
  await flushOnce();
  const rows = messagesOf(toProxy).filter(line => line.startsWith("[wait-trace] "))
    .map(line => JSON.parse(line.slice("[wait-trace] ".length)));
  assert.ok(rows.some(row => row.version === 2 && row.event === "loss"),
    "pre-proxy queue overrun must be observable rather than silently losing the stream start");
  assert.equal(rows.find(row => row.version === 2 && row.event === "loss" && row.reason === "pre-sink-overflow")?.owner, "overflow",
    "the loss belongs to the evicted producer rather than an unrelated stream");
  assert.ok(rows.some(row => row.incarnation === "overflow" && row.sequence === 5001), "the retained tail arrives intact");
});

test("actual evidence rejects sensitive and oversized fields before serialization", { timeout: 10000 }, async () => {
  let open = false;
  const toProxy = [];
  logger.setProxySink({ isOpen: () => open, send: async body => { toProxy.push(body); return { ok: true }; } });
  const secret = "private-secret-field";
  const base = { version: 2, producer: "browser", incarnation: "redaction", at: 10 };
  logger.recordWaitTrace({ ...base, sequence: 1, event: "action", phase: "begin",
    page: "redaction", action: "valid-action", revision: 1, originAt: 10,
    privateUrl: `https://user:${secret}@10.0.0.2/film.mkv?token=${secret}` });
  logger.recordWaitTrace({ ...base, sequence: 2, event: "action", phase: "begin",
    page: "redaction", action: "x".repeat(2500), revision: 1, originAt: 10 });
  open = true;
  await flushOnce();
  const lines = messagesOf(toProxy).filter(line => line.startsWith("[wait-trace] "));
  assert.equal(lines.some(line => line.includes(secret)), false, "unknown raw media fields must not enter the sink");
  assert.ok(lines.every(line => line.length <= 2000), "no actual record exceeds the real line cap");
  assert.ok(lines.some(line => JSON.parse(line.slice("[wait-trace] ".length)).event === "loss"),
    "an oversized identity is a reported evidence gap, not clipped JSON");
});

test("actual evidence rejects foreign producer, mismatched page and private identity before server fallback",
  { timeout: 10000 }, async () => {
    const baseline = toServer.length;
    logger.setProxySink({ isOpen: () => false, send: async () => assert.fail("the fake proxy is closed") });
    const base = { version: 2, producer: "browser", incarnation: "fallback-owner", at: 10,
      sequence: 2, event: "action", phase: "begin", page: "fallback-owner", action: "valid-action", revision: 1, originAt: 10 };
    logger.recordWaitTrace(base);
    logger.recordWaitTrace({ ...base, sequence: 3, producer: "proxy", action: "foreign-action" });
    logger.recordWaitTrace({ ...base, sequence: 4, page: "wrong-page", action: "mismatched-action" });
    logger.recordWaitTrace({ ...base, sequence: 5, action: "https://secret-token@10.0.0.2/source" });
    logger.flushWaitTrace?.();
    await flushOnce();
    const lines = messagesOf(toServer.slice(baseline)).filter(line => line.startsWith("[wait-trace] "));
    const rows = lines.map(line => JSON.parse(line.slice("[wait-trace] ".length)));
    assert.ok(rows.some(row => row.action === "valid-action" && row.page === row.incarnation),
      "a legitimate browser trace arrives at the actual server fallback sink");
    assert.ok(!rows.some(row => row.action === "foreign-action" || row.action === "mismatched-action"));
    assert.ok(!lines.some(line => line.includes("secret-token")), "raw private identifiers never reach the fallback sink");
    assert.ok(rows.some(row => row.event === "loss"), "rejected records leave bounded evidence of loss");
  });
