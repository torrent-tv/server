import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { WaitTrace, waitTrace } from "../public/domain/wait-trace.js";

const CHECK = { timeout: 5000 };
const token = Buffer.alloc(32, 75).toString("base64url");
const capture = "6d55e226-f34b-4dd7-b2a7-f6287ffeebff";
const nonce = n => `50325dd2-fc14-4a63-84e8-${n.toString(16).padStart(12, "0")}`;
const requestOf = (page, n, phase = "start", scope) => ({ capture, checkpoint: nonce(n), page, phase, ...(scope ? { scope } : {}) });
const receiptOf = (request, n = 1) => ({ ...request, worker: { owner: "worker-owner-a", sequence: n + 2, epoch: "1798811243.5" },
  proxy: { owner: "proxy-owner-a", sequence: n + 4, epoch: "1798811230.25" } });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const tick = () => new Promise(resolve => setImmediate(resolve));

function traceScene(t) {
  const saved = { ...waitTrace };
  const rows = [];
  let now = 100;
  let seekId = "seek-a";
  Object.assign(waitTrace, { enabled: true, now: () => now++, emit: row => rows.push(row), current: null, hlsObservers: new Map(), manifestParseEnds: new Map() });
  t.after(() => Object.assign(waitTrace, saved));
  const actual = waitTrace.actual;
  actual.setViewer(() => ({ consumer: "viewer-a", seekId, generation: 1 }));
  waitTrace.begin("torrent-file", 100);
  waitTrace.attempt(0, 100, true);
  actual.frame({ id: "frame-a", kind: "open", revision: 0, startedAt: 100, targetSeconds: null }, waitTrace.current);
  const markerRows = () => rows.filter(row => row.event === "capture-checkpoint");
  return { actual, rows, markerRows, changeSeek: () => { seekId = "seek-b"; },
    revise: () => actual.frame({ id: "frame-a", kind: "open", revision: 1, startedAt: now, targetSeconds: null }, waitTrace.current) };
}

test("unarmed raw checkpoint transport refuses; armed clean fixed POST creates no normal request demand or trace", CHECK, async t => {
  const s = traceScene(t);
  const calls = [];
  const page = s.rows.find(row => row.event === "stream" && row.phase === "begin").incarnation;
  const request = requestOf(page, 1);
  const conn = { isOpen: true, async fetch(path, options) { calls.push({ path, options }); return json(receiptOf(request)); } };
  const transport = ProxyTransport.fromWebRtc(conn);
  const before = transport.requestDemandSnapshot(performance.now());
  const count = s.rows.length;
  waitTrace.enabled = false;
  assert.equal(await transport.captureCheckpoint(request, token), undefined);
  assert.deepEqual(calls, []);
  waitTrace.enabled = true;
  for (const bad of [token + "=", "bad", undefined]) assert.equal(await transport.captureCheckpoint(request, bad), undefined);
  assert.equal(await transport.captureCheckpoint({ ...request, extra: true }, token), undefined);
  assert.deepEqual(calls, []);
  conn.isOpen = false;
  assert.equal(await transport.captureCheckpoint(request, token), undefined);
  conn.isOpen = true;
  assert.deepEqual(await transport.captureCheckpoint(request, token), receiptOf(request));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/trace-checkpoint");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(Object.fromEntries(new Headers(calls[0].options.headers)), { "content-type": "application/json" });
  assert.deepEqual(JSON.parse(calls[0].options.body), { token, request });
  for (const field of ["demand", "actualTraceWire", "actualTraceOpening", "deliveryObservation", "waitProcess"]) assert.equal(calls[0].options[field], undefined);
  assert.deepEqual(transport.requestDemandSnapshot(performance.now()), before);
  assert.equal(s.rows.length, count);
});

test("checkpoint raw response requires exact status, typed echo, bounded body and current connection through read completion", CHECK, async t => {
  const s = traceScene(t);
  const page = s.rows.find(row => row.event === "stream" && row.phase === "begin").incarnation;
  const request = requestOf(page, 1), receipt = receiptOf(request);
  let reply;
  const logs = [];
  for (const method of ["warn", "error", "info", "debug"]) t.mock.method(console, method, (...args) => logs.push(args.join(" ")));
  const conn = { isOpen: true, fetch: async () => reply() };
  const transport = ProxyTransport.fromWebRtc(conn);
  for (const bad of [() => json(receipt, 201), () => json(receipt, 404), () => json({ ...receipt, checkpoint: nonce(2) }),
    () => json({ ...receipt, proxy: { ...receipt.proxy, epoch: "unknown" } }), () => json({ ...receipt, extra: true }),
    () => new Response("not-json"), () => new Response(JSON.stringify(receipt) + " ".repeat(2048), { headers: { "content-length": "10" } }),
    () => { throw new Error(token); }]) {
    reply = bad;
    assert.equal(await transport.captureCheckpoint(request, token), undefined);
  }
  for (const kind of ["abort", "aba", "closed"]) {
    const body = Promise.withResolvers();
    const abort = new AbortController();
    reply = () => new Response(new ReadableStream({ async start(controller) {
      await body.promise; controller.enqueue(new TextEncoder().encode(JSON.stringify(receipt))); controller.close();
    } }));
    const pending = transport.captureCheckpoint(request, token, { signal: abort.signal });
    await tick();
    if (kind === "abort") abort.abort();
    if (kind === "aba") { transport.replaceWebRtcProxy({ isOpen: true, fetch: async () => json(receipt) }); transport.replaceWebRtcProxy(conn); }
    if (kind === "closed") conn.isOpen = false;
    body.resolve();
    assert.equal(await pending, undefined, kind);
    conn.isOpen = true;
  }
  assert.deepEqual(s.markerRows(), []);
  assert.equal(logs.join("").includes(token), false);
});

test("HTTP checkpoint never follows redirect or copies connection credentials into URL", CHECK, async t => {
  const s = traceScene(t);
  const page = s.rows.find(row => row.event === "stream" && row.phase === "begin").incarnation;
  const request = requestOf(page, 1);
  let called = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    called++;
    assert.equal(url, "http://proxy.invalid/api/trace-checkpoint");
    assert.equal(options.redirect, "error");
    assert.deepEqual(Object.fromEntries(new Headers(options.headers)), { "content-type": "application/json" });
    return new Response(null, { status: 302, headers: { location: "https://other.invalid/" } });
  });
  assert.equal(await ProxyTransport.fromHttp("http://proxy.invalid").captureCheckpoint(request, token), undefined);
  assert.equal(called, 1);
});

test("only exact independently dispatched current opening request authorizes checkpoint sample", CHECK, async t => {
  const s = traceScene(t);
  let dispatch = false;
  let header;
  let generation;
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, async fetch(_path, options) {
    const headers = new Headers(options.headers);
    header = JSON.parse(headers.get("x-ttv-actual-context"));
    generation = JSON.parse(headers.get("x-ttv-opening-generation"));
    if (dispatch) options.actualTraceOpening?.dispatch("control");
    return json({});
  } });
  const scope = () => { const { page: _page, ...rest } = header; return { ...rest, generation }; };
  await transport.fetch("/api/sources", { waitProcess: "A4" });
  assert.equal(s.actual.captureCheckpointScope(scope()), undefined, "allocation alone does not prove dispatch");
  dispatch = true;
  await transport.fetch("/api/sources", { waitProcess: "A4" });
  assert.ok(s.rows.some(row => row.event === "opening-witness" && row.phase === "send" && row.request === header.request));
  const exact = scope();
  assert.equal(s.actual.capturePage(), header.page);
  const current = s.actual.captureCheckpointScope(exact);
  assert.equal(current(), true);
  for (const patch of [{ request: "invented" }, { generation: exact.generation + 1 }, { consumer: "other" }, { seekId: "other" }, { revision: 9 }])
    assert.equal(s.actual.captureCheckpointScope({ ...exact, ...patch }), undefined);
  s.revise();
  assert.equal(current(), false);
  assert.equal(s.actual.captureCheckpointScope(exact), undefined);
  const witnessed = s.rows.filter(row => row.event === "opening-witness" && row.phase === "send").length;
  await transport.fetch("/api/status");
  assert.equal(s.rows.filter(row => row.event === "opening-witness" && row.phase === "send").length, witnessed,
    "nonopening request cannot create an opening dispatch witness");
  if (header) {
    assert.equal(s.actual.captureCheckpointScope(scope()), undefined, "nonopening request cannot authorize sample");
    assert.equal(s.actual.captureCheckpointScope({ ...scope(), generation: exact.generation }), undefined,
      "adding a known generation cannot authorize an undispatched request");
  } else {
    assert.equal(s.actual.captureCheckpointScope({ ...exact, revision: 1, request: "invented" }), undefined,
      "a request with no actual header cannot authorize an invented sample");
  }
  assert.equal(s.actual.captureCheckpointScope(exact), undefined, "original stale opening remains unavailable");
});

test("explicit controller is inert until opt-in, sends once, validates echoes and native owners, and discards late reply after replacement", CHECK, async t => {
  const s = traceScene(t);
  const { createCaptureCheckpointControl } = await import("../public/domain/capture-checkpoint-control.js");
  let enabled = false, calls = 0, response;
  const conn = { isOpen: true, fetch: async () => { calls++; return response(); } };
  const transport = ProxyTransport.fromWebRtc(conn);
  let current = transport;
  const control = createCaptureCheckpointControl({ actual: s.actual, transportOf: () => current, logger: {}, enabled: () => enabled });
  const nativePage = s.rows.find(row => row.event === "stream" && row.phase === "begin").incarnation;
  const start = requestOf(nativePage, 1);
  response = () => json(receiptOf(start));
  assert.equal(control.page(), undefined);
  assert.equal(await control.checkpoint({ token, request: start }), undefined);
  assert.equal(calls, 0);
  enabled = true;
  assert.equal(control.page(), nativePage);
  assert.equal(await control.checkpoint({ token, request: { ...start, page: "other-page" } }), undefined);
  assert.equal(calls, 0);
  assert.ok(await control.checkpoint({ token, request: start }));
  assert.equal(s.markerRows().length, 1);
  assert.equal(s.markerRows()[0].checkpoint, start.checkpoint);
  assert.deepEqual(s.markerRows()[0].proxy, receiptOf(start).proxy);
  assert.equal(await control.checkpoint({ token, request: start }), undefined);
  assert.equal(calls, 1);
  const end = requestOf(nativePage, 2, "end");
  const reply = Promise.withResolvers();
  response = () => reply.promise;
  const pending = control.checkpoint({ token, request: end });
  await tick();
  assert.equal(await control.checkpoint({ token, request: requestOf(nativePage, 3, "end") }), undefined);
  current = ProxyTransport.fromWebRtc(conn);
  reply.resolve(json(receiptOf(end, 2)));
  assert.equal(await pending, undefined);
  assert.equal(s.markerRows().length, 1);
  assert.equal(calls, 2);
  assert.ok(!JSON.stringify(s.rows).includes(token));
});

test("native receipt requires exact own request echo and real stream sink; generic close emits only one actual terminal", CHECK, () => {
  const rows = [];
  const trace = new WaitTrace({ enabled: true, now: () => 10, emit: row => rows.push(row) }).actual;
  const page = trace.capturePage();
  const start = requestOf(page, 1), end = requestOf(page, 2, "end");
  assert.equal(trace.checkpointReceipt(start, receiptOf({ ...start, checkpoint: nonce(9) })), undefined);
  assert.ok(trace.checkpointReceipt(start, receiptOf(start)));
  assert.ok(trace.checkpointReceipt(end, receiptOf(end, 2)));
  const marker = trace.closeCaptureTrace();
  assert.equal(marker.phase, "end");
  assert.equal(marker.highWater, marker.sequence);
  assert.deepEqual(rows.at(-1), marker);
  trace.close();
  assert.equal(rows.filter(row => row.event === "stream" && row.phase === "end").length, 1);
  assert.equal(trace.capturePage(), undefined);
  assert.equal(trace.checkpointReceipt(end, receiptOf(end)), undefined);
});

test("controller closes browser only after real valid end receipt and requires exact accepted marker while page alive", CHECK, async t => {
  const s = traceScene(t);
  const { createCaptureCheckpointControl } = await import("../public/domain/capture-checkpoint-control.js");
  let reply;
  const transport = ProxyTransport.fromWebRtc({ isOpen: true, fetch: async () => reply() });
  const called = [];
  const acknowledged = Promise.withResolvers();
  const logger = { flushCaptureEnd: async marker => { called.push(marker); return acknowledged.promise; } };
  const control = createCaptureCheckpointControl({ actual: s.actual, transportOf: () => transport, logger, enabled: () => true });
  const page = control.page();
  assert.equal(await control.close(), undefined);
  const start = requestOf(page, 1), end = requestOf(page, 2, "end");
  reply = () => json(receiptOf(start));
  assert.ok(await control.checkpoint({ token, request: start }));
  assert.equal(await control.close(), undefined);
  assert.deepEqual(called, []);
  assert.equal(s.actual.capturePage(), page);
  reply = () => json(receiptOf(end, 2));
  assert.ok(await control.checkpoint({ token, request: end }));
  const pending = control.close();
  await tick();
  assert.equal(called.length, 1);
  const marker = called[0];
  assert.deepEqual(s.rows.at(-1), marker);
  assert.equal(marker.phase, "end");
  assert.equal(marker.highWater, marker.sequence);
  const proof = { route: "proxy", batchSeq: 4, owner: marker.incarnation, sequence: marker.sequence, highWater: marker.highWater };
  acknowledged.resolve(proof);
  assert.deepEqual(await pending, { end: marker, accepted: proof });
});

test("a native sink refusing checkpoint or closing record cannot manufacture emitted evidence", CHECK, () => {
  for (const kind of ["capture-checkpoint", "stream-end"]) {
    const rows = [];
    const trace = new WaitTrace({ enabled: true, now: () => 10, emit: row => {
      if (row.event === kind || kind === "stream-end" && row.event === "stream" && row.phase === "end") throw new Error("fake sink refusal");
      rows.push(row);
    } }).actual;
    const start = requestOf(trace.capturePage(), 1);
    const record = trace.checkpointReceipt(start, receiptOf(start));
    if (kind === "capture-checkpoint") {
      assert.equal(record, undefined);
      assert.equal(rows.some(row => row.event === kind), false);
    } else {
      assert.ok(record);
      assert.equal(trace.closeCaptureTrace(), undefined);
      assert.equal(rows.some(row => row.event === "stream" && row.phase === "end"), false);
    }
  }
});
