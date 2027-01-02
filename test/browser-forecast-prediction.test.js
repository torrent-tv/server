import assert from "node:assert/strict";
import test from "node:test";
import { ACTUAL_TRACE_HEADER, MAX_ACTUAL_TRACE_BYTES, validateActualTrace } from "@torrent-tv/contract/envelope.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { PLAYER_EVENTS } from "../public/shared/events.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const operations = ["audio", "gate", "holds", "metadata", "permission", "presentation", "report", "video"];
const progressPath = /^GET \/api\/transcode-sessions\/[^/]+\/progress$/;
const has = (record, field) => Object.hasOwn(record, field);
const scopeOf = ({ action: { id, revision } }) => ({ id, revision });
const same = (publication, action) => publication.action.id === action.id && publication.action.revision === action.revision;
const pending = (publication) => ["pending", "external"].includes(publication.state);
let overlays = 0;

async function scene(t, { enabled = true, overlay = false, traceOffset = 0, submit = () => {}, configure = () => {} } = {}) {
  const traces = [];
  const endpoints = [];
  const saved = { ...waitTrace };
  // The actual WaitTrace exposes these callbacks. Manual clock marks distinguish
  // calculation from trace emission, while the output boundary can refuse a row.
  /* test-double: {"collaborator":"WaitTrace clock","reason":"uncontrolled-nondeterminism","evidence":"Native performance.now does not support a chosen offset between calculation and trace emission.","preserves":"Actual trace methods and the product clock from ViewingPage."} */
  /* test-double: {"collaborator":"WaitTrace output sink","reason":"unreachable-fault","evidence":"The default logger has no input that synchronously refuses exactly a valid atom or seal.","preserves":"Actual producer and record emission ordering, with controllable submission faults."} */
  Object.assign(waitTrace, { enabled, now: () => performance.now() + traceOffset, current: null,
    emit: row => { submit(row); traces.push(row); }, hlsObservers: new Map(), manifestParseEnds: new Map() });
  t.after(() => Object.assign(waitTrace, saved));
  const proxy = new ProxyProcess();
  configure(proxy);
  const whole = await ViewingPage.load(t, proxy, { search: enabled ? "?waitTrace=1" : "", readers: async () => {
    document.addEventListener(PLAYER_EVENTS.FRAME_ENDPOINT, ({ detail }) => {
      endpoints.push({ detail, recordsAtDispatch: traces.length, seekAtDispatch: waitTrace.actual.capture()?.seekId,
        predictionRowsAtDispatch: JSON.stringify(traces.filter(row => row.event === "prediction-cut" || row.event === "prediction-atom")) });
    });
    if (overlay) await import(`../public/components/waiting/waiting.js?prediction=${++overlays}`);
  } });
  whole.video.webkitAudioDecodedByteCount = 0;
  whole.video.playbackRate = 1;
  let frames = 0;
  const rows = (event, phase) => traces.filter(row => row.version === 2 && row.event === event && (!phase || row.phase === phase));
  const latest = () => endpoints.at(-1)?.detail;
  const transaction = (publication = latest()) => {
    assert.ok(publication, "the production owner published an endpoint");
    const { recordsAtDispatch } = endpoints.find(entry => entry.detail === publication);
    const cut = rows("prediction-cut", "begin").find(row => row.scope.action === publication.action.id &&
      row.scope.revision === publication.action.revision && row.forecastRevision === publication.forecastRevision);
    assert.ok(cut, "changed FRAME_ENDPOINT must publish a prediction-cut begin for its exact revision");
    const atoms = rows("prediction-atom").filter(row => row.cut === cut.cut);
    const seal = rows("prediction-cut", "seal").find(row => row.cut === cut.cut);
    assert.ok(seal, "the atom transaction must seal");
    assert.ok([cut, ...atoms, seal].every(row => traces.indexOf(row) < recordsAtDispatch), "all cut rows precede dispatch");
    const snapshot = JSON.parse(endpoints.find(entry => entry.detail === publication).predictionRowsAtDispatch);
    assert.deepEqual(snapshot.filter(row => row.cut === cut.cut), [cut, ...atoms, seal], "the actual dispatch snapshot is immutable");
    return { cut, atoms, seal };
  };
  /* test-double: {"collaborator":"Native MediaSource SourceBuffer/TimeRanges","reason":"unavailable-dependency","evidence":"Node has no MediaSource or native SourceBuffer. The existing ViewingPage HLS edge exposes bufferController for controlled playback ranges.","preserves":"The production HLS readPlayerBuffers normalization and the actual Loading coverage assessment."} */
  const buffer = (target, { audio = true, video = true } = {}) => {
    const timeRanges = { length: 1, start: () => target - 1, end: () => target + 10 };
    // The browser's SourceBuffer can retain other object graphs; the real HLS
    // reader must copy only range numbers, not the native object.
    timeRanges.nativeHandle = timeRanges;
    whole.players.at(-1).bufferController = { sourceBuffers: [["video", { buffered: video ? timeRanges : { length: 0 } }],
      ["audio", { buffered: audio ? timeRanges : { length: 0 } }]] };
  };
  // These are synthetic application-event inputs to the real Loading listeners.
  // The actual Player UI and its native frame callback are not running here.
  const permission = (publication = latest(), state = "granted", reason) => {
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.PLAY_PERMISSION, { detail: { scope: scopeOf(publication),
      state, reason, at: performance.now() } }));
  };
  const frame = (mediaTime, publication = latest()) => {
    whole.video.webkitAudioDecodedByteCount += 10;
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.FRAME_SAMPLE, { detail: { scope: scopeOf(publication),
      at: performance.now(), mediaTime, presentedFrames: ++frames,
      paused: false, seeking: false, audioDecodedBytes: whole.video.webkitAudioDecodedByteCount } }));
  };
  const finish = async (delay = 0) => {
    const publication = latest();
    const target = whole.video.currentTime;
    buffer(target);
    permission(publication);
    whole.video.dispatchEvent(new Event("playing"));
    if (delay) await whole.pass(delay);
    frame(target + 0.04, publication);
    await whole.pass(20);
    frame(target + 0.08, publication);
    assert.equal(latest().state, "observed", `the real same-revision observer completed: ${JSON.stringify(rows("frame-observation", "callback").filter(row => row.action === publication.action.id).map(row => [row.revision, row.reason, row.mediaTime, row.audioDelta]))}`);
    return rows("frame-observation", "confirmed").find(row => row.action === publication.action.id && row.revision === publication.action.revision);
  };
  const play = async () => { proxy.viewing.answers = true; waitTrace.begin("magnet", performance.now());
    await whole.play({ currentTime: 100 }); proxy.viewing.answers = false; return latest(); };
  const seek = async target => { await whole.seek(target); return latest(); };
  const bufferedSeek = async target => {
    proxy.viewing.answers = true;
    buffer(target);
    await whole.seekByBrowser(target);
    await whole.until(() => !whole.video.paused && !whole.video.seeking, "the buffered native seek is playable");
    const publication = latest();
    permission(publication);
    whole.video.dispatchEvent(new Event("playing"));
    return latest();
  };
  return { whole, proxy, traces, endpoints, rows, latest, transaction, buffer, permission, frame, finish, play, seek, bufferedSeek };
}

function checkTransaction({ cut, atoms, seal }) {
  assert.deepEqual([cut.producer, cut.kind, cut.scope.page], ["browser", "browser-frame", cut.incarnation]);
  assert.deepEqual([cut.atoms, atoms.length, seal.atoms, seal.state], [8, 8, 8, "complete"]);
  assert.deepEqual(atoms.map(atom => atom.operation).sort(), operations);
  assert.deepEqual(atoms.map(atom => atom.ordinal).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(new Set(atoms.map(atom => atom.atom)).size, 8);
  assert.ok(atoms.every(atom => cut.sequence < atom.sequence && atom.sequence < seal.sequence));
  for (const row of [cut, ...atoms, seal]) {
    const line = JSON.stringify(row);
    assert.ok(Buffer.byteLength(line) <= MAX_ACTUAL_TRACE_BYTES);
    assert.equal(validateActualTrace(JSON.parse(line)), null);
    assert.ok(!line.includes("torrent:abc") && !has(row, "observedAt"), "source key and second envelope mark are private");
  }
  assert.ok(atoms.every(atom => atom.binding.state !== "target"), "local model facts are not physical joins");
}

const atomFor = (atoms, operation) => atoms.find(atom => atom.operation === operation);
const contextOf = request => JSON.parse(request.headers[ACTUAL_TRACE_HEADER] ?? "null");
function installReplies(proxy, { forecast = {}, timing, ready = proxy.progress.playbackReadiness } = {}) {
  return proxy.answerWith(progressPath, request => {
    const query = new URLSearchParams(request.query);
    const response = { state: "running", seekId: request.seekId, playlistReady: true, playbackReadiness: ready,
      snapshotTransport: timing === undefined ? { clockEpoch: 55, snapshotClockEpoch: 55, requestReceivedAtProxyMs: 1000,
        snapshotAtProxyMs: 1000, responsePreparedAtProxyMs: 1000 } : timing,
      frameForecast: { endpoint: "first-advancing-audio-ready-frame", phase: "active", state: "available", pointMs: null,
        action: { id: query.get("frameAction"), revision: Number(query.get("frameRevision")) },
        requestRevision: Number(query.get("frameRequest")), sourceKey: "torrent:abc", fileIndex: 2, seekId: request.seekId,
        ...forecast } };
    return { status: 200, body: JSON.stringify(response) };
  });
}

async function receipt(p, options = {}, target = 900) {
  p.proxy.hold(progressPath);
  const restore = installReplies(p.proxy, options);
  const before = p.proxy.progressReads.length;
  const publication = await p.seek(target);
  const seekId = p.proxy.viewing.seek.id;
  p.proxy.viewing.answer();
  await p.whole.until(() => p.proxy.progressReads.slice(before).some(request => request.seekId === seekId &&
    new URLSearchParams(request.query).get("frameAction") === publication.action.id), "the real current seek asks for progress");
  const request = p.proxy.progressReads.slice(before).find(request => request.seekId === seekId &&
    new URLSearchParams(request.query).get("frameAction") === publication.action.id);
  p.proxy.release();
  await p.whole.pass(250);
  restore();
  return { request, publication, admitted: p.endpoints.findLast(({ detail }) => same(detail, publication.action) &&
    detail.forecast.proxyInput?.requestRevision === Number(new URLSearchParams(request.query).get("frameRequest")))?.detail };
}

async function checkCanonicalReplay(p, cut, confirmed) {
  const { replayForecastPredictions } = await import("@torrent-tv/contract/envelope.js");
  assert.equal(typeof replayForecastPredictions, "function");
  const result = replayForecastPredictions(p.traces.filter(row => row.version === 2), { owner: cut.incarnation, cut: cut.cut });
  assert.equal(result.cuts.length, 1);
  const [selected] = result.cuts;
  assert.deepEqual(selected.key, [cut.producer, cut.incarnation, cut.cut]);
  assert.equal(selected.completeness, "complete");
  assert.deepEqual(selected.frame?.record, [confirmed.producer, confirmed.incarnation, confirmed.sequence]);
  assert.deepEqual([selected.frame.frameAt, selected.frame.confirmedAt], [confirmed.frameAt, confirmed.confirmedAt]);
}

const bound = { timeout: 10_000 };

async function trainSeek(p, target, delay) {
  await p.bufferedSeek(target);
  return p.finish(delay);
}

test("a changed endpoint seals its eight immutable facts before dispatch", { ...bound }, async t => {
  const p = await scene(t, { traceOffset: 1 });
  const publication = await p.play();
  const first = p.endpoints.find(({ detail }) => same(detail, publication.action) && pending(detail)).detail;
  assert.ok(first.forecast.reason, "the real opening published an unknown dependency");
  const began = p.rows("action", "begin").find(row => row.action === publication.action.id);
  assert.ok(began, "the real opening owns the action");
  p.buffer(p.whole.video.currentTime, { audio: false });
  p.permission(publication);
  const changed = p.latest();
  assert.equal(changed.forecast.reason, "audio-range-unavailable");
  p.proxy.hold(/^GET \/transcode\/.*\/a\/1\/warm$/);
  await p.whole.selectAudioTrack(1);
  assert.ok(p.rows("frame-observation", "hold").some(row => row.owner === "audio" && row.state === "taken"));
  p.buffer(p.whole.video.currentTime);
  p.permission(p.latest());
  const held = p.latest();
  assert.notEqual(held, changed, "after the audio range becomes known the held picture has a new publication");
  const result = p.transaction(first);
  checkTransaction(result);
  assert.deepEqual([result.cut.actionOriginAt, result.cut.originAt, result.cut.captureAt, result.cut.forecastRevision],
    [first.action.startedAt, first.at, first.at, first.forecastRevision]);
  assert.ok(result.cut.at > result.cut.captureAt);
  const frozen = JSON.stringify(result);
  checkTransaction(p.transaction(changed));
  assert.equal(atomFor(p.transaction(changed).atoms, "audio").finish.reason, "audio-range-unavailable");
  assert.ok(!JSON.stringify(p.transaction(changed)).includes("nativeHandle"));
  assert.equal(atomFor(p.transaction(held).atoms, "holds").finish.reason, "hold-release-unavailable");
  assert.equal(JSON.stringify(result), frozen);
});

test("capture distinguishes an unknown required seek report, exact zero and an external permission", { ...bound }, async t => {
  const p = await scene(t, { configure(proxy) {
    proxy.answerWith(/^POST \/api\/playback-plan$/, () => ({ status: 200, body: JSON.stringify({ mode: "hls", audioCodec: null,
      videoCodec: "h264", container: "matroska", durationSeconds: 7200, videoWidth: 1280, videoHeight: 720,
      audioTracks: [], subtitleTracks: [], sidecarSubtitles: [] }) }));
  } });
  await p.play();
  const publication = await p.seek(900);
  assert.equal(publication.report.required, true);
  const unknown = p.endpoints.find(({ detail }) => same(detail, publication.action) && detail.report.required && detail.report.remainingMs === null).detail;
  p.proxy.viewing.answer();
  await p.whole.until(() => p.latest().report.state === "settled", "the real viewing replica adopted the report");
  const zero = p.latest();
  assert.equal(zero.report.remainingMs, 0);
  await p.whole.seekByBrowser(1500);
  const scheduled = p.latest();
  assert.ok(scheduled.report.required && scheduled.report.remainingMs > 0);
  // Move the existing fake clock to the native report deadline without running
  // the due task; another event at that mark can precede the timer callback.
  t.mock.timers.setTime(Date.now() + scheduled.report.remainingMs);
  p.permission(scheduled);
  const due = p.latest();
  assert.deepEqual(due.report, { state: "pending", required: true, remainingMs: 0 });
  await p.whole.pauseByViewer();
  p.permission(due, "external", "viewer-paused");
  const paused = p.latest();
  assert.equal(paused.state, "external");
  const { cut, atoms } = p.transaction(unknown);
  assert.deepEqual(cut.report, { state: "pending", required: true });
  assert.equal(atomFor(atoms, "report").finish.state, "unknown");
  assert.deepEqual(atomFor(atoms, "audio").finish, { state: "inapplicable", reason: "not-required" });
  assert.deepEqual(p.transaction(zero).cut.report, { state: "settled", required: false, remainingMs: 0 });
  const exact = p.transaction(due);
  assert.deepEqual(exact.cut.report, { state: "pending", required: true, remainingMs: 0 });
  assert.deepEqual(atomFor(exact.atoms, "report").finish, { state: "bounded", minAt: due.at, maxAt: due.at });
  assert.equal(atomFor(p.transaction(paused).atoms, "permission").finish.state, "external");
});

test("receipt provenance comes only from the exact admitted transport response", { ...bound }, async t => {
  const p = await scene(t);
  await p.play();
  const accepted = await receipt(p);
  assert.equal(accepted.admitted?.forecast.proxyInput.state, "available");
  const rejected = await receipt(p, { forecast: { fileIndex: 7 } }, 1500);
  assert.equal(rejected.admitted?.forecast.proxyInput.reason, "proxy-frame-evidence-unavailable");
  const restore = installReplies(p.proxy);
  p.proxy.hold(progressPath);
  const before = p.proxy.progressReads.length;
  const old = await p.seek(1800);
  const oldSeek = p.proxy.viewing.seek.id;
  p.proxy.viewing.answer();
  await p.whole.until(() => p.proxy.progressReads.slice(before).some(request => request.seekId === oldSeek), "the prior revision's actual request is in flight");
  const oldRequest = p.proxy.progressReads.slice(before).find(request => request.seekId === oldSeek);
  const replacement = await p.seek(2400);
  const newSeek = p.proxy.viewing.seek.id;
  assert.notEqual(newSeek, oldSeek);
  assert.ok(replacement.action.revision > old.action.revision);
  p.proxy.viewing.answer();
  p.proxy.release();
  await p.whole.until(() => p.endpoints.some(({ detail }) => same(detail, replacement.action) &&
    detail.forecast.proxyInput?.seekId === newSeek), "the replacement gets its own actual response");
  restore();
  const newPublication = p.endpoints.findLast(({ detail }) => same(detail, replacement.action) && detail.forecast.proxyInput?.seekId === newSeek).detail;
  assert.ok(!p.endpoints.some(({ detail }) => same(detail, replacement.action) && detail.forecast.proxyInput?.seekId === oldSeek));
  assert.deepEqual(p.transaction(accepted.admitted).cut.scope, contextOf(accepted.request));
  assert.ok(!has(p.transaction(rejected.admitted).cut.scope, "request"));
  assert.equal(p.transaction(newPublication).cut.scope.seekId, newSeek);
  assert.notEqual(p.transaction(newPublication).cut.scope.request, contextOf(oldRequest).request);
});

test("the cut keeps the exact request of an admitted unavailable response", { ...bound }, async t => {
  const p = await scene(t);
  await p.play();
  const reason = "source-measurement-unavailable";
  const result = await receipt(p, { forecast: { state: "unknown", reason } });
  assert.equal(result.admitted?.forecast.proxyInput.reason, reason);
  const { cut } = p.transaction(result.admitted);
  assert.equal(cut.state, "unknown");
  assert.deepEqual(cut.scope, contextOf(result.request));
});

test("prediction reasons omit private suffixes and reject unlisted codes", { ...bound }, async t => {
  const p = await scene(t);
  await p.play();
  const known = "startup-work-predecessor-unknown";
  const received = await receipt(p, { ready: { ...p.proxy.progress.playbackReadiness, ready: false,
    delaySeconds: null, reason: `${known}:private-job:private-dependency` } });
  p.buffer(900);
  p.permission(received.publication);
  const actual = p.endpoints.findLast(({ detail }) => same(detail, received.publication.action) && detail.forecast.reason.includes(known))?.detail;
  assert.ok(actual, "the actual seek gate exposed its named unknown");
  const unknownCode = "startup-work-private-unlisted";
  const second = await receipt(p, { ready: { ...p.proxy.progress.playbackReadiness, ready: false,
    delaySeconds: null, reason: `${unknownCode}:private-job:private-dependency` } }, 1500);
  p.buffer(1500);
  p.permission(second.publication);
  const unlisted = p.endpoints.findLast(({ detail }) => same(detail, second.publication.action) && detail.forecast.reason?.includes(unknownCode))?.detail;
  assert.ok(unlisted, "the real gate exposed the unlisted unknown");
  const result = p.transaction(actual);
  assert.equal(result.cut.reason, known);
  assert.equal(atomFor(result.atoms, "gate").finish.reason, known);
  assert.ok(!JSON.stringify(result).includes("private-"));
  const cleaned = p.transaction(unlisted);
  assert.equal(cleaned.cut.reason, "model-unavailable");
  assert.equal(atomFor(cleaned.atoms, "gate").finish.reason, "model-unavailable");
  assert.ok(!JSON.stringify(cleaned).includes("private-"));
});

for (const { name, refuses, submitted, lossCount } of [
  { name: "a refused atom", refuses: row => row.event === "prediction-atom" && row.ordinal === 3, submitted: 2, lossCount: 6 },
  { name: "a refused complete seal", refuses: row => row.event === "prediction-cut" && row.phase === "seal" && row.state === "complete", submitted: 8, lossCount: 1 }
]) {
  test(`${name} leaves an incomplete cut and does not suppress endpoint dispatch`, { ...bound }, async t => {
    let refused;
    const p = await scene(t, { submit(row) { if (!refused && refuses(row)) { refused = row; throw new Error("fixture refused one trace submission"); } } });
    await p.play();
    assert.ok(p.endpoints.some(({ detail }) => pending(detail)), "the real page published despite sink refusal");
    assert.ok(refused, "the fake sink must receive the selected record from the prediction producer");
    assert.equal(validateActualTrace(refused), null);
    const first = p.rows("prediction-cut", "begin").find(row => row.cut === refused.cut);
    const publication = p.endpoints.find(({ detail }) => same(detail, { id: first.scope.action, revision: first.scope.revision }) && detail.forecastRevision === first.forecastRevision).detail;
    const { cut, atoms, seal } = p.transaction(publication);
    assert.deepEqual(atoms.map(row => row.ordinal), Array.from({ length: submitted }, (_, index) => index + 1));
    assert.deepEqual([seal.state, seal.reason, seal.atoms], ["incomplete", "capture-gap", submitted]);
    assert.deepEqual(p.rows("loss").filter(row => row.incarnation === cut.incarnation && refused.sequence < row.sequence && row.sequence <= seal.sequence).map(row => [row.reason, row.count]),
      [["capture-gap", lossCount]]);
  });
}

test("a point and the real frame and display have independent marks", { ...bound }, async t => {
  const p = await scene(t, { overlay: true });
  await p.play();
  await p.finish();
  await trainSeek(p, 110, 50);
  const publication = await p.bufferedSeek(120);
  assert.ok(publication.forecast.pointAt > publication.at, `the next seek has a real measured point: ${JSON.stringify(publication.forecast)}`);
  const render = p.rows("display-observation", "rendered").find(row => row.action === publication.action.id &&
    row.forecastRevision === publication.forecastRevision);
  assert.ok(render, "the real overlay rendered the point");
  const confirmed = await p.finish(20);
  const cleared = p.rows("display-observation", "cleared").find(row => row.action === publication.action.id &&
    row.forecastRevision === render.forecastRevision);
  assert.deepEqual([cleared?.overlaySequence, cleared?.reason, cleared?.at], [render.overlaySequence, "frame-observed", confirmed.confirmedAt]);
  const { cut, atoms } = p.transaction(publication);
  assert.ok(confirmed.frameAt < confirmed.confirmedAt);
  const presentation = atomFor(atoms, "presentation");
  assert.equal(presentation.predecessors.state, "known");
  assert.deepEqual(presentation.predecessors.atoms.map(id => atoms.find(atom => atom.atom === id)?.operation).sort(),
    operations.filter(operation => operation !== "presentation"));
  assert.equal(presentation.start.at, publication.forecast.support.startedAt);
  assert.equal(cut.endpoint.pointAt, publication.forecast.pointAt);
  assert.notEqual(presentation.service.state, "known");
  assert.deepEqual([render.page, render.revision, render.forecastRevision, render.deadline, render.paintObserved],
    [cut.scope.page, cut.scope.revision, cut.forecastRevision, cut.endpoint.pointAt, false]);
  assert.ok(["forecastRevision", "generation", "attempt", "request"].every(key => !has(confirmed, key)));
  assert.ok(!p.rows("prediction-cut", "begin").some(row => row.scope.action === publication.action.id && row.forecastRevision === p.latest().forecastRevision));
  assert.equal(cut.scope.action, confirmed.action);
});

test("zero-duration support produces bounded timing without a point or raw samples", { ...bound }, async t => {
  const p = await scene(t);
  await p.play();
  await p.finish();
  await trainSeek(p, 110, 0);
  await trainSeek(p, 120, 40);
  const publication = await p.bufferedSeek(130);
  assert.equal(publication.forecast.support?.minimumMs, 0);
  assert.equal(publication.forecast.support?.maximumMs, 40);
  assert.equal(publication.forecast.pointMs, null);
  const { cut } = p.transaction(publication);
  assert.ok(!has(cut.endpoint, "pointAt"));
  assert.deepEqual(cut.endpoint.support, publication.forecast.support);
});

test("an unchanged tick and a retained poll preserve the cut across replacement and no-frame", { ...bound }, async t => {
  const p = await scene(t);
  await p.play();
  const ready = { ...p.proxy.progress.playbackReadiness, ready: false, delaySeconds: null,
    reason: "startup-work-predecessor-unknown", stored: true };
  const restore = installReplies(p.proxy, { ready });
  const old = await p.seek(900);
  p.proxy.viewing.answer();
  await p.whole.until(() => p.endpoints.some(({ detail }) => same(detail, old.action) && detail.forecast.proxyInput?.state === "available"),
    "the actual seek admits the first stored measurement");
  const prior = p.latest();
  const cutCount = p.rows("prediction-cut", "begin").length;
  const readsBefore = p.proxy.progressReads.length;
  const count = p.endpoints.length;
  p.whole.video.dispatchEvent(new Event("timeupdate"));
  assert.equal(p.endpoints.length, count);
  await p.whole.until(() => p.proxy.progressReads.length > readsBefore, "the real wait polls its retained result again");
  await p.whole.pass(0);
  assert.equal(p.latest(), prior, "the equal capture and ordinary clock advance do not republish");
  assert.equal(p.rows("prediction-cut", "begin").length, cutCount);
  restore();
  const revised = await p.seek(1500);
  assert.equal(revised.action.id, old.action.id);
  assert.ok(revised.action.revision > old.action.revision);
  p.whole.video.dispatchEvent(new Event("ended"));
  const terminal = p.latest();
  assert.equal(terminal.state, "cancelled");
  assert.ok(same(terminal, revised.action));
  assert.deepEqual(p.rows("frame-observation", "disposition").filter(row => row.action === old.action.id).map(row => [row.revision, row.outcome]),
    [[old.action.revision, "superseded"], [revised.action.revision, "no-frame"]]);
  assert.ok(!p.rows("frame-observation", "confirmed").some(row => row.action === old.action.id));
  const former = p.transaction(prior);
  const replacement = p.transaction(revised);
  assert.notEqual(former.cut.cut, replacement.cut.cut);
  assert.ok(!p.rows("prediction-cut", "begin").some(row => row.scope.action === terminal.action.id &&
    row.scope.revision === terminal.action.revision && row.forecastRevision === terminal.forecastRevision));
});

test("trace-off leaves the endpoint and does no capture or added timer work", { ...bound }, async t => {
  const p = await scene(t, { enabled: false });
  await p.play();
  const random = t.mock.method(crypto, "randomUUID", crypto.randomUUID.bind(crypto));
  const timeout = t.mock.method(globalThis, "setTimeout");
  const interval = t.mock.method(globalThis, "setInterval");
  const actual = waitTrace.actual;
  const receive = typeof actual.predictionContext === "function" ? t.mock.method(actual, "predictionContext") : null;
  const counts = () => [random.mock.callCount(), timeout.mock.callCount(), interval.mock.callCount(), receive?.mock.callCount() ?? 0];
  const prior = counts();
  const old = p.latest();
  p.buffer(p.whole.video.currentTime, { audio: false });
  p.permission(old);
  const before = p.latest();
  assert.notEqual(before, old);
  assert.deepEqual(counts(), prior, "trace-off refresh creates no alias, timer or trace receipt lookup");
  assert.equal(before.state, "pending");
  assert.deepEqual(p.traces, []);
  assert.ok(p.proxy.progressReads.every(request => contextOf(request) === null));
  const anonymous = await receipt(p);
  assert.equal(contextOf(anonymous.request), null);
  assert.equal(anonymous.admitted?.forecast.proxyInput.state, "available");
  assert.equal(receive?.mock.callCount() ?? 0, 0, "the actual disabled response does not look up trace custody");
  await p.whole.leave();
  waitTrace.enabled = true;
  await p.play();
  assert.equal(p.latest().state, before.state);
  p.transaction();
});

test("an expired rendered estimate and a viewer cancellation do not become frame evidence", { ...bound }, async t => {
  const p = await scene(t, { overlay: true });
  await p.play();
  await p.finish();
  await trainSeek(p, 110, 50);
  const publication = await p.bufferedSeek(120);
  assert.ok(publication.forecast.pointAt > performance.now());
  await p.whole.pass(publication.forecast.pointAt - performance.now() + 1);
  p.permission(publication);
  const expired = p.latest();
  assert.equal(expired.forecast.reason, "decode-presentation-forecast-expired");
  const cleared = p.rows("display-observation", "cleared").find(row => row.action === publication.action.id &&
    row.forecastRevision === publication.forecastRevision);
  assert.deepEqual([cleared?.deadline, cleared?.reason], [publication.forecast.pointAt, "expired"]);
  await p.whole.leave();
  assert.ok(p.rows("frame-observation", "disposition").some(row => row.action === publication.action.id));
  assert.ok(!p.rows("frame-observation", "confirmed").some(row => row.action === publication.action.id));
  assert.equal(p.transaction(publication).cut.endpoint.pointAt, publication.forecast.pointAt);
  assert.ok(!has(p.transaction(expired).cut.endpoint, "pointAt"));
});

test("the first explicit seek revision cut precedes the new store seek and remains immutable", { ...bound }, async t => {
  const p = await scene(t);
  await p.play();
  const first = await receipt(p);
  assert.equal(first.admitted?.forecast.proxyInput.state, "available");
  const previous = p.proxy.viewing.seek.id;
  const next = await receipt(p, {}, 1500);
  assert.equal(next.publication.action.id, first.publication.action.id);
  assert.ok(next.publication.action.revision > first.publication.action.revision);
  const initial = p.endpoints.find(({ detail }) => same(detail, next.publication.action) && detail.state === "pending");
  assert.equal(initial.seekAtDispatch, previous, "the real browser's old seek is present during the first publication");
  assert.notEqual(next.request.seekId, previous);
  await p.whole.until(() => !p.whole.video.paused && !p.whole.video.seeking, "the adopted seek resumes");
  const confirmed = await p.finish();
  assert.equal(confirmed.seekId, next.request.seekId);
  const { cut } = p.transaction(initial.detail);
  for (const field of ["seekId", "request", "generation", "attempt"]) assert.ok(!has(cut.scope, field));
  const exact = p.transaction(next.admitted).cut;
  assert.deepEqual(exact.scope, contextOf(next.request));
  assert.deepEqual(p.transaction(first.admitted).cut.scope, contextOf(first.request));
  assert.notEqual(cut.cut, exact.cut);
  await checkCanonicalReplay(p, exact, confirmed);
});

test("a completed file opening cannot lend its generation or attempt to a later ordinary seek", { ...bound }, async t => {
  const p = await scene(t);
  const opening = await p.play();
  const witness = p.rows("opening-cut").find(row => row.scope.action === opening.action.id && row.kind === "early");
  assert.ok(witness, "the actual opening owns its typed cut");
  const typed = p.rows("opening-witness", "send").find(row => !row.reason && row.scope.action === witness.scope.action &&
    row.scope.revision === witness.scope.revision && row.scope.generation === witness.scope.generation && row.attempt === witness.attempt &&
    p.proxy.requests.some(request => { const context = contextOf(request); return context?.request === row.request &&
      context.action === row.scope.action && context.revision === row.scope.revision && context.consumer === row.scope.consumer;
    }));
  assert.ok(typed, "an independently typed request was sent for this opening revision");
  const witnessed = p.endpoints.find(({ detail, recordsAtDispatch }) => detail.action.id === witness.scope.action &&
    detail.action.revision === witness.scope.revision && pending(detail) && recordsAtDispatch > Math.max(p.traces.indexOf(witness), p.traces.indexOf(typed)))?.detail;
  assert.ok(witnessed, "the witnessed opening revision really published after its early cut and exact send");
  const first = await p.finish();
  assert.ok(first);
  const seek = await receipt(p);
  assert.notEqual(seek.publication.action.id, opening.action.id);
  assert.ok(!p.rows("opening-cut").some(row => row.scope.action === seek.publication.action.id));
  await p.whole.until(() => !p.whole.video.paused && !p.whole.video.seeking, "the adopted seek resumes");
  const confirmed = await p.finish();
  assert.equal(confirmed.seekId, seek.request.seekId);
  const openCut = p.transaction(witnessed).cut;
  assert.deepEqual([openCut.scope.generation, openCut.scope.attempt], [witness.scope.generation, witness.attempt]);
  const cut = p.transaction(seek.admitted).cut;
  assert.ok(!has(cut.scope, "generation") && !has(cut.scope, "attempt"));
  assert.deepEqual(cut.scope, contextOf(seek.request));
  await checkCanonicalReplay(p, cut, confirmed);
});

async function directOpening(t) {
  const p = await scene(t);
  waitTrace.begin("torrent-file", performance.now());
  await p.whole.openFromAddress({ currentTime: 100 });
  await p.whole.until(() => p.whole.state === "ADVANCING" && !p.whole.video.paused && p.whole.video.readyState >= 2,
    "the actual page plays directly from its Webseed address");
  assert.ok(p.whole.video.src.startsWith("https://seed.invalid/"));
  assert.equal(p.whole.players.length, 0, "the direct route has no HLS player");
  const publication = p.latest();
  assert.ok(pending(publication));
  const exact = row => row?.action === publication.action.id && row?.revision === publication.action.revision;
  const direct = p.rows("opening-op", "start").find(row => row.row === "Webseed" && row.lane === "direct");
  assert.ok(direct && p.rows("opening-link").some(row => row.op === direct.op && row.scope?.action === publication.action.id),
    "the real direct Webseed operation belongs to this opening action");
  assert.ok(p.rows("opening-op", "end").some(row => row.op === direct.op && row.reason === "stale-result"),
    "the fixture's initial emptied/loadedmetadata advances the action revision before local adoption");
  assert.ok(!p.rows("identity").some(row => exact(row) && row.request), "the selected action revision has no typed proxy request");
  assert.ok(!p.rows("opening-witness", "send").some(row => exact(row.scope)), "local adoption has no independent typed send");
  assert.ok(!p.proxy.requests.some(request => { const context = contextOf(request); return context && exact(context); }));
  return { p, publication, exact };
}

test("a direct Webseed ending without a frame replays its exact local disposition", { ...bound }, async t => {
  const { p, publication, exact } = await directOpening(t);
  p.permission(publication);
  await p.whole.pass(10);
  p.frame(100.04, publication);
  await p.whole.pass(10);
  p.frame(100.08, publication);
  const callbacks = p.rows("frame-observation", "callback").filter(exact);
  assert.equal(callbacks.length, 2);
  assert.ok(callbacks.every(row => row.reason === "audio-unproved"));
  p.whole.video.dispatchEvent(new Event("ended"));
  const terminal = p.latest();
  assert.ok(same(terminal, publication.action));
  assert.equal(terminal.state, "cancelled");
  assert.ok(p.rows("frame-observation", "disposition").some(row => exact(row) && row.outcome === "no-frame"));
  assert.ok(p.rows("action", "end").some(row => exact(row) && row.outcome === "no-frame"));
  assert.ok(!p.rows("frame-observation", "confirmed").some(exact));
  const transaction = p.transaction(publication);
  checkTransaction(transaction);
  const { cut } = transaction;
  assert.deepEqual(cut.scope, { page: cut.incarnation, action: publication.action.id, revision: publication.action.revision });
  const { replayForecastPredictions } = await import("@torrent-tv/contract/envelope.js");
  const result = replayForecastPredictions(p.traces.filter(row => row.version === 2), { owner: cut.incarnation, cut: cut.cut });
  assert.equal(result.cuts.length, 1);
  const [selected] = result.cuts;
  assert.deepEqual(selected.key, [cut.producer, cut.incarnation, cut.cut]);
  assert.equal(selected.completeness, "complete");
  assert.deepEqual([selected.disposition, selected.frame], ["no-frame", null]);
  assert.ok(!result.actuals.some(({ key }) => key[0] === "frame"), "the selected cut has no canonical frame execution");
});

for (const { name, timing } of [
  { name: "absent", timing: null },
  { name: "out-of-order", timing: { clockEpoch: 55, snapshotClockEpoch: 55, requestReceivedAtProxyMs: 1000,
    snapshotAtProxyMs: 1030, responsePreparedAtProxyMs: 1020 } }
]) {
  test(`an exact transport receipt survives ${name} proxy capture timing`, { ...bound }, async t => {
    const p = await scene(t);
    await p.play();
    const wrong = await receipt(p, { timing, forecast: { fileIndex: 7 } });
    assert.equal(wrong.admitted?.forecast.proxyInput.reason, "proxy-frame-evidence-unavailable");
    const right = await receipt(p, { timing }, 1500);
    assert.equal(right.admitted?.forecast.proxyInput.reason, "proxy-capture-age-unavailable");
    assert.deepEqual([right.admitted.forecast.proxyInput.age, right.admitted.forecast.proxyInput.capture], [null, null]);
    assert.ok(!has(p.transaction(wrong.admitted).cut.scope, "request"));
    assert.deepEqual(p.transaction(right.admitted).cut.scope, contextOf(right.request));
  });
}
