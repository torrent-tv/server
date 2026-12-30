import assert from "node:assert/strict";
import test from "node:test";
import { createActualTrace } from "@torrent-tv/contract/actual-trace.js";
import { reportNow, startNetReporter, stopNetReporter } from "../public/domain/net-report.js";
import { NoCapacityError, OutputUnavailableError } from "../public/domain/proxy-outcome.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { TorrentSession, waitForHlsPlaylist } from "../public/domain/torrent-session.js";
import { VIEWER_ID } from "../public/domain/viewer-id.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";
import { delivery, globals, openViewing, references, settled, witnessed } from "./fixtures/delivery-observation.js";

const BOUND = { timeout: 4_000 };
const SOURCE = "fixture-source";
const PLAYLIST_PATH = "/transcode/private-output/level.m3u8";
const ALLOCATE = "/api/transcode-sessions";
const PLAYLIST = "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nsegment.m4s\n#EXT-X-ENDLIST\n";
const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,AVERAGE-BANDWIDTH=900,RESOLUTION=640x360\nlevel.m3u8\n';
const MP4 = () => Uint8Array.of(0, 0, 0, 8, 102, 114, 101, 101);
const reply = (status, value, after) => new Response(typeof value === "object" ? JSON.stringify(value) : value, {
  status, headers: after ? { "retry-after": String(after) } : {}
});

test("allocation uses the adopted seek at dispatch and consumes the newer place without another POST", { ...BOUND }, async t => {
  const allocation = Promise.withResolvers(), firstSend = Promise.withResolvers();
  const playlist = Promise.withResolvers(), playlistSent = Promise.withResolvers();
  const doc = new EventTarget();
  globals(t, { document: doc });
  t.mock.method(console, "debug", () => {});
  t.after(stopNetReporter);
  let store, generation = 1;
  const trace = delivery(t, { installTimers: true,
    readViewer: () => ({ consumer: VIEWER_ID, seekId: store?.viewing.present?.id ?? null, generation }) });
  store = openViewing(t, trace.host, SOURCE);
  const { process, viewing } = store;
  const reqs = [], plays = [];
  const transport = new ProxyTransport({ baseUrl: "http://proxy.invalid/", fetchFn: (value, options) => {
    const path = new URL(value, "http://proxy.invalid").pathname;
    const req = { path, method: options.method ?? "GET", seek: process.seek.id,
      context: JSON.parse(new Headers(options.headers).get("x-ttv-actual-context")) };
    reqs.push(req);
    if (path === ALLOCATE) { firstSend.resolve(req); return allocation.promise; }
    assert.equal(path, PLAYLIST_PATH);
    playlistSent.resolve(req);
    return playlist.promise;
  } });
  const session = new TorrentSession(() => {}, { viewing });
  session.current = { type: "torrent", files: [{ index: 4, isVideo: true }] };
  const first = viewing.present.id;
  const run = session.streamFileToVideoWithAudioTranscode(4, {}, { transport, sourceKey: SOURCE,
    playHls: async (_element, path, options) => { plays.push([path, options.startPosition]); },
    getStartPositionSeconds: () => process.seek.positionSeconds });
  void run.catch(() => {});
  const sent = await firstSend.promise;
  assert.equal(sent.seek, first);
  trace.at(50);
  generation++;
  const next = viewing.seek(51);
  await viewing.untilAnswered();
  assert.equal(process.seek.id, next.id);
  assert.notEqual(first, next.id);
  trace.at(80);
  allocation.resolve(reply(200, { playlistPath: PLAYLIST_PATH }));
  const poll = await playlistSent.promise;
  const beforePlaylist = trace.records.slice();
  assert.deepEqual(plays, [], "an allocated session has not played while the physical playlist is blocked");
  trace.at(90);
  playlist.resolve(reply(200, PLAYLIST));
  const result = await run;
  assert.equal(result.mode, "proxy-hls");
  assert.deepEqual(plays, [[transport.url(PLAYLIST_PATH), 51]]);
  assert.deepEqual(reqs.map(({ method, path }) => [method, path]), [["POST", ALLOCATE], ["GET", PLAYLIST_PATH]]);

  const adopted = trace.edges("B4.alloc");
  const firstEdge = witnessed(adopted, e => e.scope.seekId === first && e.scope.generation === 1,
    "B4.alloc names the actual seek under which allocation was allowed to dispatch");
  const restated = witnessed(adopted, e => e.kind === "position" && e.scope.seekId === next.id && e.value === 51,
    "B4.alloc records the actual newer adopted position consumed before playHls");
  assert.equal(restated.scope.generation, 2);
  assert.ok(firstEdge.sequence < restated.sequence);
  assert.ok(!adopted.some(e => e.phase === "dispatch" && e.scope.seekId === next.id && e.kind === "allocation-seek" && e.request !== sent.context?.request),
    "observing the newer place does not fabricate a seek POST");
  const requested = trace.edges("B1", "allocation").filter(e => e.request === sent.context.request);
  assert.ok(requested.some(e => e.scope.seekId === first && e.scope.generation === 1), "the real allocation retains the dispatched identity");
  assert.ok(!requested.some(e => e.scope.seekId === next.id), "late allocation reply cannot relabel its physical request");
  const dispatch = witnessed(requested, e => e.phase === "dispatch", "the real allocation POST has a dispatch");
  assert.ok(adopted.some(e => e.scope.seekId === first && e.scope.generation === 1 && references(dispatch.predecessor, e)),
    "B1 dispatch cites the exact prior B4 adoption, not just the same seek string");
  const accepted = witnessed(requested, e => e.phase === "end" && e.outcome === "success" && e.at === 80,
    "B1 accepts the proxy allocation independently of the blocked playlist");
  const cut = witnessed(beforePlaylist, e => e.event === "delivery-cut" && e.kind === "allocation-ready" && e.op === accepted.op &&
    e.sequence > accepted.sequence, "the allocation-ready cut names the earlier actual B1 success");
  assert.equal(cut.originAt, 6, "adopting a newer seek does not move the original opening clock");
  assert.ok(!beforePlaylist.some(e => e.row === "B3" && e.kind === "playlist-valid" && e.request === poll.context.request));
  assert.ok(trace.edges("B3", "playlist-valid").some(e => e.request === poll.context.request && e.sequence > cut.sequence));
});

for (const [status, payload, after, expectedReason] of [
  [202, {}, 1, "producer-pending"], [503, { retryable: true }, 1, "retryable-response"],
  [200, "#EXTM3U\n", null, "incomplete-playlist"]
]) {
  test(`a ${status} playlist retry wakes only when the host actually runs its callback`, { ...BOUND }, async t => {
    const trace = delivery(t, { installTimers: true });
    const seen = [];
    const transport = new ProxyTransport({ baseUrl: "http://proxy.invalid/", fetchFn: async () => {
      seen.push(trace.host.now());
      return seen.length === 1 ? reply(status, payload, after) : reply(200, PLAYLIST);
    } });
    const run = waitForHlsPlaylist(transport.url(PLAYLIST_PATH), { fetchFn: (url, options) => transport.fetch(new URL(url).pathname, options) });
    void run.catch(() => {});
    await settled();
    const delay = after ? 1000 : 750;
    assert.ok([...trace.pending.values()].some(timer => timer.due === 10 + delay));
    trace.at(10 + delay);
    const before = trace.records.slice();
    await settled();
    assert.deepEqual(seen, [10], "being due does not execute the callback");
    trace.at(10 + delay + 7);
    trace.run(delay);
    await run;
    assert.deepEqual(seen, [10, 10 + delay + 7], "the product wakes and issues the second real poll");
    const retry = trace.edges("PlaylistRetry", "retry-timer");
    const arm = witnessed(retry, e => e.phase === "queue", "the playlist retry timer arm is observed");
    assert.equal(arm.dueAt, 10 + delay);
    assert.equal(arm.reason, expectedReason, "the timer must distinguish this response from a generic recheck");
    assert.ok(!before.some(e => e.row === "PlaylistRetry" && e.phase === "release"));
    const wake = witnessed(retry, e => e.phase === "release" && e.op === arm.op, "the same timer's real wake is observed");
    assert.equal(wake.at, seen[1]);
    const dispatch = witnessed(trace.edges("PlaylistRetry", "retry-dispatch"), e => e.phase === "dispatch" && references(e.predecessor, wake),
      "the next poll is caused by the callback, not the scheduled due time");
    const polls = trace.edges("B3", "playlist-poll").filter(e => e.phase === "dispatch");
    assert.equal(polls.length, 2);
    assert.notEqual(polls[0].request, polls[1].request);
    assert.ok(trace.edges("B3").some(e => e.request === polls[0].request && e.sequence < arm.sequence &&
      e.outcome !== "success" && references(arm.predecessor, e)), "the timer cites the rejected first response for this exact request");
    assert.equal(dispatch.request, polls[1].request);
    assert.ok(trace.edges("B3", "playlist-valid").some(e => e.request === dispatch.request), "only the next real body is valid");
  });
}

test("cancelling a due playlist timer never dispatches or validates a replacement", { ...BOUND }, async t => {
  const trace = delivery(t, { installTimers: true });
  const abort = new AbortController();
  let polls = 0;
  const transport = new ProxyTransport({ baseUrl: "http://proxy.invalid/", fetchFn: async () => {
    polls++;
    return reply(202, {}, 1);
  } });
  const run = waitForHlsPlaylist(transport.url(PLAYLIST_PATH), { signal: abort.signal,
    fetchFn: (url, options) => transport.fetch(new URL(url).pathname, options) });
  const rejected = assert.rejects(run, { name: "AbortError" });
  void rejected.catch(() => {});
  await settled();
  assert.equal(trace.pending.size, 1);
  trace.at(1010);
  abort.abort();
  await rejected;
  trace.at(5000);
  await settled();
  assert.equal(trace.pending.size, 0);
  assert.equal(polls, 1);
  const timers = trace.edges("PlaylistRetry", "retry-timer");
  const arm = witnessed(timers, e => e.phase === "queue", "the cancelled timer must have an exact arm");
  assert.ok(timers.some(e => e.op === arm.op && e.outcome === "cancelled" && e.reason === "aborted" && e.at === 1010),
    "cancellation retires the armed timer rather than treating the due time as a wake");
  assert.ok(!timers.some(e => e.phase === "release"));
  assert.equal(trace.edges("PlaylistRetry", "retry-dispatch").length, 0);
  assert.equal(trace.edges("B3", "playlist-valid").length, 0);
});

const fragment = (kind, level, sn = 0) => ({ type: kind, level, sn, cc: 4 });
const mediaContext = (kind, level, part) => ({ url: "http://webrtc-proxy/transcode/private-media/segment.m4s",
  frag: fragment(kind, level), responseType: "arraybuffer", ...(part === undefined ? {} : { part: { index: part } }) });
const mediaResponse = () => new Response(MP4(), { status: 200 });

async function replaceLoad(t, enabled) {
  t.mock.method(console, "debug", () => {});
  const trace = delivery(t, { enabled });
  const allocateId = t.mock.method(crypto, "randomUUID");
  const gate = Promise.withResolvers();
  const requests = [], callbacks = [];
  const transport = new ProxyTransport({ baseUrl: "http://webrtc-proxy/", fetchFn: (url, options) => {
    const answered = Promise.withResolvers();
    requests.push({ url, options, answered, at: trace.host.now() });
    return answered.promise;
  } });
  const viewing = { present: { id: "fixture-seek" }, untilAnswered: () => gate.promise };
  const Loader = createWebRtcHlsLoader(transport, "fixture-viewer", viewing);
  const loader = new Loader();
  const old = loader.load(mediaContext("audio", 0, 0), {}, { onSuccess: () => callbacks.push("old") });
  trace.at(20);
  assert.equal(requests.length, 0, "the seek gate holds the actual loader");
  gate.resolve();
  await old;
  assert.equal(requests.length, 1);
  trace.at(30);
  viewing.present = { id: "replacement-seek" };
  Object.assign(trace.viewing, { generation: 2, seekId: viewing.present.id });
  const replacement = loader.load(mediaContext("audio", 1, 1), {}, { onSuccess: () => callbacks.push("new") });
  await replacement;
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, requests[1].url, "neither URL nor SN separates these attempts");
  assert.equal(requests[0].options.signal.aborted, true);
  trace.at(40);
  requests[0].answered.resolve(mediaResponse());
  await settled();
  const beforeNew = trace.records.slice();
  assert.deepEqual(callbacks, []);
  trace.at(60);
  requests[1].answered.resolve(mediaResponse());
  await settled();
  assert.deepEqual(callbacks, ["new"]);
  const product = { requests: requests.map(({ at, options }) => [at, options.signal.aborted]), callbacks };
  return { trace, product, beforeNew, ids: allocateId.mock.callCount() };
}

test("the loader records separate gate and physical attempts across a superseded same-URL, same-SN audio load",
  { ...BOUND }, async t => {
    const { trace, beforeNew } = await replaceLoad(t, true);
    const edges = trace.edges("B7.a");
    const old = witnessed(edges, e => e.phase === "dispatch" && e.at === 20 && e.kind === "fragment",
      "the first actual gated audio dispatch is recorded");
    const current = witnessed(edges, e => e.phase === "dispatch" && e.at === 30 && e.kind === "fragment",
      "the replacement actual dispatch is recorded");
    assert.notEqual(old.op, current.op);
    assert.notEqual(old.request, current.request);
    assert.deepEqual([old.scope.seekId, current.scope.seekId], ["fixture-seek", "replacement-seek"]);
    assert.deepEqual([old.scope.generation, current.scope.generation], [1, 2]);
    assert.deepEqual([old.level, current.level, old.part, current.part, old.sn, current.sn], [0, 1, 0, 1, 0, 0]);
    assert.ok(trace.edges("B7.a", "loader-gate").some(e => e.phase === "release" && e.at === 20));
    assert.ok(trace.edges("HlsCancel").some(e => e.at === 30 && ["superseded", "cancelled"].includes(e.outcome)));
    assert.ok(!beforeNew.some(e => e.event === "delivery-edge" && e.kind === "body-validated" && e.outcome === "success"));
    const body = witnessed(edges, e => e.kind === "body-validated" && e.request === current.request && e.outcome === "success",
      "only the current attempt has usable validation");
    assert.equal(body.sizeBytes, MP4().byteLength);
    assert.equal(body.at, 60);
    assert.ok(!JSON.stringify(trace.records.filter(e => e.event.startsWith("delivery-"))).includes("private-media"));
  });

test("disabled delivery tracing leaves the loader's gate, replacement and callbacks identical", { ...BOUND }, async t => {
  let off, on;
  await t.test("trace off", async edge => { off = await replaceLoad(edge, false); });
  await t.test("trace on", async edge => { on = await replaceLoad(edge, true); });
  assert.deepEqual(on.product, off.product);
  assert.deepEqual(off.trace.traceClock, []);
  assert.equal(off.ids, 0, "opt-out must not even allocate trace-only attempt aliases");
  assert.ok(!off.trace.records.some(e => e.event.startsWith("delivery-")));
  assert.ok(on.trace.edges("B7.a").length > 0, "the ON leg must exercise the typed delivery diagnostics");
});

test("manifest, video level and selected audio playlist never share one B5 load attempt", { ...BOUND }, async t => {
  const trace = delivery(t);
  t.mock.method(console, "debug", () => {});
  const requests = [];
  const transport = new ProxyTransport({ baseUrl: "http://webrtc-proxy/", fetchFn: async value => {
    requests.push(value);
    return reply(200, value.includes("main.m3u8") ? MASTER : PLAYLIST);
  } });
  const Loader = createWebRtcHlsLoader(transport, "fixture-viewer");
  for (const [i, [type, name]] of [["manifest", "main"], ["level", "level"], ["audioTrack", "audio"]].entries()) {
    trace.at(20 + i * 10);
    const completion = Promise.withResolvers();
    await new Loader().load({ type, level: 0, id: 0, groupId: "aud", url: transport.url(`/transcode/private-output/${name}.m3u8`),
      responseType: "text" }, {}, { onSuccess: completion.resolve, onError: completion.reject });
    assert.ok((await completion.promise).data.startsWith("#EXTM3U"));
  }
  assert.equal(requests.length, 3);
  const dispatches = [];
  for (const [row, kind] of [["B5", "manifest"], ["B5", "level-playlist"], ["B6.a.p", "audio-playlist"]]) {
    dispatches.push(witnessed(trace.edges(row, kind), e => e.phase === "dispatch", `${kind} has its own real request`));
  }
  assert.equal(new Set(dispatches.map(e => e.op)).size, 3);
  assert.equal(new Set(dispatches.map(e => e.request)).size, 3);
  assert.deepEqual(dispatches.map(e => e.at), [20, 30, 40]);
});

test("a captured report neither dispatches an HTTP request nor claims replica adoption on a local refusal",
  { ...BOUND }, t => {
    const trace = delivery(t, { installTimers: true });
    t.after(stopNetReporter);
    const written = [];
    let publication = "full";
    const viewing = { present: { id: "fixture-seek" }, together: run => run(), set(fact, value) {
      if (fact !== "report") return true;
      written.push(value);
      return publication === "full" || publication === "compact" && !("requestDemand" in value);
    } };
    startNetReporter({ viewing, transport: { fetch: () => assert.fail("report is not an HTTP request") },
      sessionId: "fixture-session", getPositionSeconds: () => 2, getBufferedAheadSec: () => 3 });
    publication = "compact";
    written.length = 0;
    trace.at(40);
    reportNow();
    assert.equal(written.length, 2);
    assert.ok("requestDemand" in written[0]);
    assert.ok(!("requestDemand" in written[1]));
    assert.equal(written.at(-1).seekId, "fixture-seek");
    assert.equal(written.at(-1).positionSeconds, 2);
    publication = "none";
    written.length = 0;
    trace.at(50);
    reportNow();
    assert.equal(written.length, 2, "both real local publications are refused");
    for (const [at, outcome] of [[40, "success"], [50, "refused"]]) {
      const capture = witnessed(trace.edges("C2", "report-capture"), e => e.at === at, "C2 captures the real report before publication");
      assert.ok(trace.edges("C2", "report-published").some(e => e.at === at && e.outcome === outcome &&
        (e.op === capture.op || references(e.predecessor, capture))),
      "local publication distinguishes compact success from refusal by both forms");
    }
    assert.equal(trace.edges("C2", "replica-wire").length, 0, "no wire connection was supplied");
    assert.equal(trace.edges("C2", "report-adopted").length, 0, "local set is not a remote ack");
  });

test("session allocation warmup retries only after its actual timer, retaining the original input", { ...BOUND }, async t => {
  const trace = delivery(t, { installTimers: true });
  t.mock.method(console, "debug", () => {});
  const allocations = [];
  const transport = new ProxyTransport({ baseUrl: "http://proxy.invalid/", fetchFn: async (path, options) => {
    if (path !== ALLOCATE) {
      assert.equal(path, PLAYLIST_PATH);
      return reply(200, PLAYLIST);
    }
    allocations.push({ at: trace.host.now(), context: JSON.parse(new Headers(options.headers).get("x-ttv-actual-context")) });
    return allocations.length === 1 ? reply(500, { error: "HLS playlist is still warming up" }) : reply(200, { playlistPath: PLAYLIST_PATH });
  } });
  const session = new TorrentSession(() => {});
  const run = session.tryCreateTranscodeSession(transport, SOURCE, 1, null);
  void run.catch(() => {});
  await settled();
  assert.deepEqual(allocations.map(e => e.at), [10]);
  assert.ok([...trace.pending.values()].some(e => e.due === 760));
  trace.at(760);
  await settled();
  assert.equal(allocations.length, 1);
  const due = trace.records.slice();
  trace.at(777);
  trace.run(750);
  assert.equal((await run).playlistUrl, transport.url(PLAYLIST_PATH));
  assert.deepEqual(allocations.map(e => e.at), [10, 777]);
  assert.notEqual(allocations[0].context.request, allocations[1].context.request);
  assert.equal(allocations[0].context.action, allocations[1].context.action);

  const arm = witnessed(due, e => e.event === "delivery-edge" && e.row === "SessionRetry" && e.kind === "retry-timer" && e.phase === "queue",
    "the actual warmup response arms a session allocation retry, not a playlist poll");
  assert.equal(arm.dueAt, 760);
  assert.ok(trace.edges("B1").some(e => e.request === allocations[0].context.request && e.outcome !== "success" &&
    e.sequence < arm.sequence && references(arm.predecessor, e)), "a session retry cites the actual refused allocation");
  assert.ok(!due.some(e => e.row === "SessionRetry" && e.phase === "release"));
  const wake = witnessed(trace.edges("SessionRetry", "retry-timer"), e => e.phase === "release" && e.op === arm.op && e.at === 777,
    "the session timer fires at the actual host callback");
  assert.ok(trace.edges("SessionRetry", "retry-dispatch").some(e => references(e.predecessor, wake) && e.request === allocations[1].context.request));
  assert.ok(trace.tape("delivery-cut").some(e => e.kind === "allocation-ready" && e.originAt === 6));
});

function terminalAllocationFixture(t, fetchReply) {
  const trace = delivery(t, { installTimers: true });
  t.mock.method(console, "debug", () => {});
  trace.at(15);
  const action = trace.action("fixture-open", 1, 10);
  trace.at(20);
  trace.action("fixture-open", 2, 10);
  trace.viewing.generation = 2;
  const requests = [];
  const transport = new ProxyTransport({ baseUrl: "http://proxy.invalid/", fetchFn: async (path, options) => {
    assert.equal(path, ALLOCATE, "a refused allocation cannot issue a playlist request");
    assert.equal(options.method, "POST");
    const header = new Headers(options.headers).get("x-ttv-actual-context");
    requests.push({ context: header === null ? null : JSON.parse(header), data: JSON.parse(options.body) });
    return fetchReply(requests.length);
  } });
  const session = new TorrentSession(() => {});
  return { trace, action, requests, allocate: () => session.tryCreateTranscodeSession(transport, SOURCE, 1, null) };
}

function assertTerminalAllocation({ trace, action, requests }, at) {
  const physical = requests.at(-1).context;
  assert.equal(physical.action, action.action);
  assert.equal(physical.revision, 2);
  const dispatch = witnessed(trace.edges("B1", "allocation"), e => e.request === physical.request && e.phase === "dispatch",
    "the actual terminal allocation has its own B1 dispatch");
  const refusal = witnessed(trace.edges("B1", "allocation"), e => e.request === physical.request && e.phase === "end" &&
    e.outcome === "refused" && e.reason === "terminal-response", "the actual terminal allocation publishes B1 refusal");
  assert.equal(refusal.scope.generation, 2);
  assert.equal(refusal.at, at);
  assert.equal(refusal.op, dispatch.op);
  assert.ok(dispatch.sequence < refusal.sequence);
  const cuts = trace.tape("delivery-cut").filter(e => e.kind === "terminal");
  assert.equal(cuts.length, 1, "only the final allocation refusal emits a terminal delivery cut");
  const [cut] = cuts;
  assert.deepEqual(cut.scope, refusal.scope);
  assert.equal(cut.incarnation, refusal.incarnation);
  assert.equal(cut.op, refusal.op);
  assert.equal(cut.request, physical.request);
  assert.equal(cut.originAt, 6, "the terminal locator preserves the original input clock through a revision");
  assert.equal(cut.at, at);
  assert.ok(cut.sequence > refusal.sequence, "the terminal locator is not evidence ahead of its refusal");
  assert.ok(!trace.tape("delivery-cut").some(e => e.op === dispatch.op && e.kind === "allocation-ready"));
}

for (const [outcome, ErrorType] of [["no-capacity", NoCapacityError], ["output-unavailable", OutputUnavailableError]]) {
  test(`a ${outcome} answer marks the exact allocation terminal without changing its rejection`,
    { ...BOUND }, async t => {
      const held = Promise.withResolvers();
      const fixture = terminalAllocationFixture(t, n => n === 1 ? reply(409, { outcome }) : held.promise);
      const { trace, requests, allocate } = fixture;
      const beforeOff = trace.records.slice();
      waitTrace.enabled = false;
      await assert.rejects(allocate(), error => error instanceof ErrorType && error.outcome === outcome && error.canRetry === true);
      assert.deepEqual(trace.records, beforeOff, "trace-off writes no diagnostic records on the same refusal");
      assert.equal(requests[0].context, null);
      waitTrace.enabled = true;
      const rejected = assert.rejects(allocate(), error => error instanceof ErrorType && error.outcome === outcome && error.canRetry === true);
      await settled();
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[0].data, requests[1].data, "tracing does not change the allocation body");
      assert.ok(!trace.tape("delivery-cut").some(e => e.kind === "terminal"), "a pending reply has no terminal witness");
      trace.at(40);
      held.resolve(reply(409, { outcome }));
      await rejected;
      assertTerminalAllocation(fixture, 40);
    });
}

test("a generic 503 allocation marks terminal only when the actual answer forbids another try",
  { ...BOUND }, async t => {
    const fixture = terminalAllocationFixture(t, n => reply(503, n === 1 ? { retryable: true } : { retryable: false }));
    const { trace, requests, allocate } = fixture;
    await assert.rejects(allocate(), error => error.message === "Transcode session request failed (503)" && error.canRetry === true);
    assert.equal(requests.length, 1);
    assert.ok(!trace.tape("delivery-cut").some(e => e.kind === "terminal"), "the caller still has a retryable refusal");
    trace.at(50);
    await assert.rejects(allocate(), error => error.message === "Transcode session request failed (503)" && error.canRetry === false);
    assert.equal(requests.length, 2);
    assert.notEqual(requests[0].context.request, requests[1].context.request);
    assertTerminalAllocation(fixture, 50);
  });

test("the warmup callback's final rejection marks its new exact allocation, not the warming attempt",
  { ...BOUND }, async t => {
    const fixture = terminalAllocationFixture(t, n => n === 1 ? reply(500, { error: "HLS playlist is still warming up" }) :
      reply(500, { error: "refused fixture" }));
    const { trace, requests, allocate } = fixture;
    const rejected = assert.rejects(allocate(), error => error.message === "Transcode session request failed (500): refused fixture" &&
      error.canRetry === false);
    await settled();
    assert.equal(requests.length, 1);
    assert.ok(!trace.tape("delivery-cut").some(e => e.kind === "terminal"), "the warming response only queues the retry");
    trace.at(770);
    trace.run(750);
    await rejected;
    assert.equal(requests.length, 2);
    assert.notEqual(requests[0].context.request, requests[1].context.request);
    assertTerminalAllocation(fixture, 770);
  });

test("aborting a loader while its current seek waits closes the intent without inventing a wire dispatch",
  { ...BOUND }, async t => {
    const trace = delivery(t);
    const gate = Promise.withResolvers();
    const enteredGate = Promise.withResolvers();
    const viewing = { present: { id: "fixture-seek" }, untilAnswered(signal) {
      enteredGate.resolve();
      return Promise.race([gate.promise, new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })]);
    } };
    const transport = new ProxyTransport({ baseUrl: "http://webrtc-proxy/", fetchFn: () => assert.fail("aborted before dispatch") });
    const Loader = createWebRtcHlsLoader(transport, "fixture-viewer", viewing);
    const loader = new Loader();
    const run = loader.load(mediaContext("main", 0), {}, { onSuccess: () => assert.fail("aborted load cannot succeed"),
      onError: () => assert.fail("aborted load should not reach the player as an error") });
    await enteredGate.promise;
    trace.at(30);
    loader.abort();
    await run;
    trace.at(40);
    gate.resolve();
    await settled();
    assert.equal(loader.stats.aborted, true);
    const gates = trace.edges("B7.v", "loader-gate");
    const held = witnessed(gates, e => e.phase === "block" && e.at === 10,
      "the actual gated intent is measurable even when no network attempt ever starts");
    assert.ok(trace.edges("HlsCancel", "loader-cancel").some(e => e.outcome === "cancelled" && e.reason === "aborted" &&
      e.at === 30 && (e.op === held.op || references(e.predecessor, held))), "abort closes the exact pending intent, not a later gate");
    assert.ok(!gates.some(e => e.phase === "release"));
    assert.ok(!trace.edges("B7.v", "fragment").some(e => e.phase === "dispatch"));
    assert.ok(!trace.edges("Drain").some(e => e.kind === "request-dispatch"));
  });


test("a pre-seek allocation cut and later canonical revisions use their exact original input and action marks",
  { ...BOUND }, async t => {
    const trace = delivery(t);
    t.mock.method(console, "debug", () => {});
    trace.viewing.seekId = null;
    const requests = [];
    const transport = new ProxyTransport({ baseUrl: "http://proxy.invalid/", fetchFn: async (path, options) => {
      assert.ok(path === ALLOCATE || path === PLAYLIST_PATH);
      if (path === ALLOCATE) requests.push(JSON.parse(new Headers(options.headers).get("x-ttv-actual-context")));
      return path === ALLOCATE ? reply(200, { playlistPath: PLAYLIST_PATH }) : reply(200, PLAYLIST);
    } });
    const allocate = () => new TorrentSession(() => {}).tryCreateTranscodeSession(transport, SOURCE, 1, null);
    trace.at(30);
    assert.equal((await allocate()).playlistUrl, transport.url(PLAYLIST_PATH));
    const provisional = trace.records.slice();
    const input = witnessed(provisional, e => e.event === "input" && e.phase === "begin", "the real input precedes any adopted seek");
    assert.equal(input.originAt, 6);
    assert.equal(requests[0].seekId, null);
    assert.ok(!provisional.some(e => e.event === "action" && e.version === 2));

    trace.at(40);
    const current = trace.action("canonical-open", 1, 10);
    trace.viewing.seekId = "adopted-seek";
    trace.at(55);
    assert.equal((await allocate()).playlistUrl, transport.url(PLAYLIST_PATH));
    trace.at(60);
    trace.action("canonical-open", 2, 10);
    trace.viewing.generation = 2;
    trace.at(80);
    assert.equal((await allocate()).playlistUrl, transport.url(PLAYLIST_PATH));

    const boundInput = witnessed(trace.records, e => e.event === "identity" && e.action === current.action && e.input === input.input,
      "the canonical begin points back to the exact provisional input");
    const early = witnessed(provisional, e => e.event === "delivery-cut" && e.kind === "allocation-ready" &&
      e.scope.action === input.input && e.scope.revision === 0 && e.scope.seekId === null,
    "real pre-seek allocation has a cut before any canonical action exists");
    assert.equal(early.originAt, input.originAt);
    assert.ok(early.sequence < boundInput.sequence);
    for (const [revision, at, phase] of [[1, 55, "begin"], [2, 80, "revise"]]) {
      const action = witnessed(trace.records, e => e.event === "action" && e.version === 2 && e.action === current.action &&
        e.revision === revision && e.phase === phase, "the underlying action owner records the current canonical revision");
      const cut = witnessed(trace.tape("delivery-cut"), e => e.kind === "allocation-ready" && e.scope.action === action.action &&
        e.scope.revision === action.revision && e.at === at, "the current revision gets its own observed allocation cut");
      assert.equal(cut.originAt, action.originAt);
      assert.equal(cut.originAt, input.originAt);
      assert.ok(action.sequence < cut.sequence);
    }
  });

test("the shared writer returns only the exact handed-off record and never references failed writes",
  { ...BOUND }, () => {
    const seen = [];
    const writer = createActualTrace({ producer: "browser", incarnation: "test-page", now: () => 20, emit: e => {
      if (e.op === "sink-failed") throw new Error("fixture sink failure");
      seen.push(e);
    } });
    const scope = { page: writer.incarnation, action: "test-action", revision: 1, consumer: "test-viewer", seekId: "test-seek", generation: 1 };
    const fields = { scope, row: "B11", op: "observed-metadata", kind: "metadata", phase: "observe", player: "test-player", readyState: 1 };
    const invalid = writer.write("delivery-edge", { ...fields, notInDictionary: true });
    assert.equal(seen.filter(e => e.event === "loss").length, 1, "malformed input becomes explicit loss");
    const lost = writer.write("delivery-edge", { ...fields, op: "sink-failed" });
    const handedOff = writer.write("delivery-edge", fields);
    writer.close();
    const closed = writer.write("delivery-edge", { ...fields, op: "already-closed" });
    assert.deepEqual([invalid, lost, closed], [undefined, undefined, undefined], "no rejected record becomes a causal predecessor");
    const edge = witnessed(seen, e => e.event === "delivery-edge" && e.op === fields.op, "the actual valid record reaches the sink");
    assert.deepEqual(handedOff, edge, "the return includes exactly the handed-off owner, op, phase and allocated sequence");
    assert.ok(edge.sequence > seen[1].sequence + 1, "sink failure leaves its allocated sequence missing");
  });


test("a held progress response stays with its departed seek and never becomes a usable verdict",
  { ...BOUND }, async t => {
    let store, generation = 1;
    const trace = delivery(t, { installTimers: true,
      readViewer: () => ({ consumer: VIEWER_ID, seekId: store?.viewing.present?.id ?? null, generation }) });
    store = openViewing(t, trace.host, SOURCE);
    const { process, viewing } = store;
    globals(t, { document: new EventTarget() });
    t.mock.method(console, "debug", () => {});
    t.after(stopNetReporter);
    const pending = Promise.withResolvers(), dispatched = Promise.withResolvers();
    const requests = [];
    const transport = new ProxyTransport({ baseUrl: "http://proxy.invalid/", fetchFn: (value, options) => {
      const path = new URL(value, "http://proxy.invalid/").pathname;
      if (path === ALLOCATE) return Promise.resolve(reply(200, { playlistPath: PLAYLIST_PATH, sessionId: "fixture-session" }));
      if (path === PLAYLIST_PATH) return Promise.resolve(reply(200, PLAYLIST));
      assert.equal(path, "/api/transcode-sessions/fixture-session/progress");
      const context = JSON.parse(new Headers(options.headers).get("x-ttv-actual-context"));
      requests.push(context);
      if (requests.length === 1) {
        dispatched.resolve(context);
        return pending.promise;
      }
      return Promise.resolve(reply(200, { seekId: process.seek.id, state: "running" }));
    } });
    const session = new TorrentSession(() => {}, { viewing });
    await session.tryCreateTranscodeSession(transport, SOURCE, 4, null);
    const originalSeek = process.seek.id;
    trace.at(30);
    const old = session.fetchActiveTranscodeProgress();
    void old.catch(() => {});
    const oldRequest = await dispatched.promise;
    assert.equal(oldRequest.seekId, originalSeek);
    trace.at(40);
    generation++;
    const next = viewing.seek(51);
    await viewing.untilAnswered();
    assert.equal(process.seek.id, next.id);
    assert.notEqual(next.id, originalSeek);
    trace.at(50);
    pending.resolve(reply(200, { seekId: originalSeek, state: "running" }));
    assert.equal(await old, null, "the real reader refuses the old seek answer");
    trace.at(60);
    assert.equal((await session.fetchActiveTranscodeProgress()).seekId, next.id);
    assert.equal(requests[1].seekId, next.id);
    assert.notEqual(requests[1].request, oldRequest.request);

    const oldEdges = trace.edges("B2", "progress-poll").filter(e => e.request === oldRequest.request);
    assert.ok(oldEdges.some(e => e.phase === "dispatch" && e.scope.seekId === originalSeek),
      "B2 binds the original progress dispatch to the seek the proxy was asked about");
    assert.ok(oldEdges.some(e => e.phase === "discard" && e.outcome === "superseded" && e.reason === "stale" &&
      e.scope.seekId === originalSeek), "typed evidence records the actual late response disposition on its old request");
    assert.ok(!trace.edges("B2").some(e => e.request === oldRequest.request && e.outcome === "success"),
      "old transport completion does not make progress usable");
    assert.ok(trace.edges("B2").some(e => e.request === requests[1].request && e.outcome === "success" && e.scope.seekId === next.id));
  });
