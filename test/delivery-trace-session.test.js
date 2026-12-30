import assert from "node:assert/strict";
import test from "node:test";
import { validateActualTrace } from "@torrent-tv/contract/actual-trace.js";
import { reconstructDeliveryCut } from "@torrent-tv/contract/delivery-trace-replay.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { witnessed } from "./fixtures/delivery-observation.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";

const BOUND = { timeout: 10_000 };
const TRACKS = [{ index: 0, codec: "aac", language: "eng" }, { index: 1, codec: "aac", language: "rus" }];
const PLAN = /^POST \/api\/playback-plan$/;
const AUDIO_REFRESH = /^POST \/api\/playback-plan\/audio-tracks$/;
const fakeJson = value => ({ status: 200, body: JSON.stringify(value) });
const tape = (records, row, kind) => records.filter(e => e.event === "delivery-edge" && e.row === row && e.kind === kind);

async function pageWithTrace(t, proxy) {
  const records = [], before = { ...waitTrace };
  Object.assign(waitTrace, { enabled: true, now: () => performance.now(), current: null,
    hlsObservers: new Map(), manifestParseEnds: new Map(), emit: e => records.push(structuredClone(e)) });
  t.after(() => Object.assign(waitTrace, before));
  const page = await ViewingPage.load(t, proxy, { search: "?waitTrace=1" });
  return { page, records, now: () => performance.now() };
}

test("an empty pending soundtrack inventory remains unknown until the current refresh proves absence", { ...BOUND }, async t => {
  const proxy = new ProxyProcess();
  proxy.answerWith(PLAN, () => fakeJson({ mode: "hls", audioCodec: "", videoCodec: "h264",
    container: "matroska", durationSeconds: proxy.film.durationSeconds, videoWidth: 1280, videoHeight: 720,
    audioTracks: [], audioTracksPending: true, subtitleTracks: [], sidecarSubtitles: [] }));
  proxy.answerWith(AUDIO_REFRESH, () => fakeJson({ audioTracks: [], pending: false }));
  proxy.hold(AUDIO_REFRESH);
  const { page, records } = await pageWithTrace(t, proxy);
  page.audioTracks = [];
  await page.open();
  await page.until(() => proxy.asked(AUDIO_REFRESH).length === 1, "the actual track metadata refresh is in flight");
  const before = records.slice();
  assert.ok(proxy.held.length > 0, "the proxy still holds the metadata reply");
  const request = proxy.asked(AUDIO_REFRESH)[0];
  assert.equal(JSON.parse(request.body).fileIndex, 2);
  proxy.release();
  await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the ordinary media path continues");
  assert.equal(proxy.asked(AUDIO_REFRESH).length, 1);
  assert.equal(page.players.at(-1).audioTracks.length, 0);

  const pending = witnessed(tape(before, "AudioList", "inventory"), e => e.audioState === "unknown" && e.reason === "audio-unknown",
    "pending empty soundtrack metadata must be unknown, not evidence of absence");
  assert.ok(!tape(before, "AudioList", "inventory").some(e => e.audioState === "absent"));
  const absent = witnessed(tape(records, "AudioList", "inventory"), e => e.audioState === "absent" && e.trackCount === 0 && e.sequence > pending.sequence,
    "the real completed inventory can prove absence");
  assert.equal(absent.scope.action, pending.scope.action);
  assert.equal(absent.scope.generation, pending.scope.generation);
});

test("two actual soundtrack choices supersede the earlier preparation without relabelling it as current", { ...BOUND }, async t => {
  const proxy = new ProxyProcess();
  proxy.film.audioTracks = [...TRACKS, { index: 2, codec: "aac", language: "deu" }];
  const { page, records, now } = await pageWithTrace(t, proxy);
  page.audioTracks = proxy.film.audioTracks.map(({ index }) => ({ id: index, name: `private-sound-label-${index}` }));
  await page.play({ currentTime: 100 });
  const player = page.players.at(-1);
  assert.equal(player.audioTrack, 0);
  const warmFirst = /^GET \/transcode\/[^/]+\/a\/1\/warm$/;
  proxy.hold(warmFirst);
  const firstAt = now();
  await page.selectAudioTrack(1);
  await page.until(() => proxy.asked(warmFirst).length === 1, "only the actual request for track one is held");
  assert.equal(player.audioTrack, 0);
  const secondAt = now();
  await page.selectAudioTrack(2);
  await page.until(() => player.audioTrack === 2, "the player actually switches to track two");
  proxy.release();
  await settled();
  assert.equal(player.audioTrack, 2, "a late preparation of track one cannot retake the audio selection");
  assert.deepEqual(proxy.preparations.map(e => e.output), ["a/1", "a/2"]);
  assert.equal(page.players.length, 1, "switching a separate soundtrack preserves the existing player");

  const changes = tape(records, "AudioChange", "soundtrack");
  const first = witnessed(changes, e => e.phase === "begin" && e.at === firstAt && e.change,
    "the actual first soundtrack choice owns an original diagnostic intent");
  const second = witnessed(changes, e => e.phase === "begin" && e.at === secondAt && e.change !== first.change,
    "the second in-place soundtrack choice has a separate diagnostic intent");
  assert.deepEqual([first.startedAt, second.startedAt], [firstAt, secondAt],
    "each soundtrack intent preserves the fake-clock time of the actual choice");
  assert.ok(changes.some(e => e.change === first.change && ["superseded", "cancelled"].includes(e.outcome)));
  assert.ok(!changes.some(e => e.change === first.change && e.outcome === "success"));
  const adopted = witnessed(changes, e => e.change === second.change && e.selection && e.outcome === "success",
    "the applied soundtrack is attached to the exact child change and selection");
  assert.notEqual(adopted.selection, first.selection, "the old selection cannot prove newly applied audio");
  assert.ok(!JSON.stringify(records.filter(e => e.event.startsWith("delivery-"))).includes("private-sound-label"));
});

test("superseding a quality recommendation retains distinct change times and only the applied quality becomes current",
  { ...BOUND }, async t => {
    const proxy = new ProxyProcess();
    const { page, records, now } = await pageWithTrace(t, proxy);
    page.heights = [720, 480, 360];
    await page.play({ currentTime: 100 });
    const first = /^GET \/transcode\/[^/]+\/v\/480\/warm$/;
    proxy.hold(first);
    const issuedFirst = now();
    proxy.asksForHeight(480);
    await page.until(() => proxy.asked(first).length === 1, "the actual quality warm request is waiting");
    const issuedSecond = now();
    proxy.asksForHeight(360);
    const second = /^GET \/transcode\/[^/]+\/v\/360\/warm$/;
    await page.until(() => proxy.asked(second).length === 1, "the successor recommendation prepares its own output");
    await settled();
    proxy.release();
    await settled();
    assert.deepEqual(proxy.preparations.map(e => e.output), ["v/480", "v/360"]);
    assert.equal(page.players.length, 1, "the available variants switch without rebuilding the player");
    assert.equal(page.players[0].nextLevel, 2, "the winning prepared quality was actually selected for loading");
    const player = page.players[0];
    assert.equal(player.currentLevel, 0, "requesting the next level has not applied it yet");
    const preparedOnly = records.slice();
    await page.pass(250);
    const appliedAt = now();
    player.currentLevel = 2;
    player.emit(player.constructor.Events.LEVEL_SWITCHED, { level: player.currentLevel });
    await settled();
    assert.ok(page.linesOf(/quality: now playing 360p/).length > 0, "the real page acknowledges the applied native callback");

    const moves = tape(records, "Quality", "picture-quality");
    const old = witnessed(moves, e => e.phase === "begin" && e.change && e.at >= issuedFirst && e.at <= issuedSecond,
      "the first real quality recommendation has its own diagnostic intent");
    const latest = witnessed(moves, e => e.phase === "begin" && e.change && e.change !== old.change && e.at >= issuedSecond,
      "the second real quality recommendation has its own later intent");
    assert.ok(moves.some(e => e.change === old.change && ["superseded", "cancelled"].includes(e.outcome)));
    assert.ok(!moves.some(e => e.change === old.change && e.outcome === "success"));
    assert.ok(moves.some(e => e.change === latest.change && e.at >= latest.at),
      "the later measured outcome stays with the actual successor");
    assert.deepEqual([old.startedAt, latest.startedAt], [old.at, latest.at], "each intent begins at its observed choice time");
    assert.ok(!tape(preparedOnly, "Quality", "picture-quality").some(e => e.change === latest.change && e.outcome === "success"),
      "a warm response and a next-level request do not prove applied quality");
    const applied = witnessed(moves, e => e.change === latest.change && e.phase === "end" && e.outcome === "success" &&
      e.at === appliedAt && e.selection, "only the actual matching level callback applies this successor");
    assert.equal(applied.scope.generation, latest.scope.generation);
  });

test("the opening records real metadata readiness and keeps actual recurring report wire separate from progress GET",
  { ...BOUND }, async t => {
    const proxy = new ProxyProcess();
    const originalReceive = proxy.receive.bind(proxy);
    const replicaFrames = [];
    proxy.receive = (channel, raw) => {
      if (typeof raw === "string") {
        const event = JSON.parse(raw);
        if (event.type.endsWith("viewer.sync")) replicaFrames.push({ id: event.id, channel: channel.label });
      }
      originalReceive(channel, raw);
    };
    const { page, records } = await pageWithTrace(t, proxy);
    await page.play({ currentTime: 100 });
    await page.pass(11_000);
    assert.ok(proxy.progressReads.length > 0);
    assert.ok(proxy.viewing.reports.length > 1);
    assert.ok(replicaFrames.some(frame => frame.channel === "proxy-control"), "the actual replica used the fake control peer");
    assert.deepEqual(proxy.oldForms, [], "neither adoption nor reports introduce obsolete POSTs");
    const metadata = witnessed(tape(records, "B11", "metadata"), e => e.readyState >= 1 && e.player,
      "the opening includes a current-player metadata observation, not a guessed advancing frame");
    if ("width" in metadata) assert.equal(metadata.width, page.video.videoWidth);
    if ("height" in metadata) assert.equal(metadata.height, page.video.videoHeight);
    const progress = witnessed(tape(records, "B2", "progress-poll"), e => e.phase === "dispatch" && e.request,
      "B2 observes the actual independent HTTP GET");
    const capture = witnessed(tape(records, "C2", "report-capture"), e => e.scope.seekId === proxy.viewing.seek.id,
      "the real reporter captures the current adopted seek");
    const wire = witnessed(tape(records, "C2", "replica-wire"), e => e.wire && replicaFrames.some(f => f.id === e.wire),
      "the report is joined to a real control replica envelope rather than a second fictitious GET");
    assert.notEqual(wire.wire, progress.wire);
    assert.equal(wire.scope.action, capture.scope.action);
  });

test("a live adopted seek does not become another B4 allocation restatement", { ...BOUND }, async t => {
  const proxy = new ProxyProcess();
  const { page, records } = await pageWithTrace(t, proxy);
  await page.play({ currentTime: 100 });
  const openingSeek = proxy.viewing.seek;
  const before = records.slice();
  const allocations = proxy.sessionStarts.length;
  await page.seek(900);
  await page.until(() => proxy.viewing.seek.positionSeconds === 900, "the actual live seek reaches the proxy replica");
  const laterSeek = proxy.viewing.seek;
  await page.until(() => proxy.segments.includes(225), "live loading follows the actual adopted seek");
  assert.notEqual(laterSeek.id, openingSeek.id);
  assert.equal(proxy.sessionStarts.length, allocations);
  assert.deepEqual(proxy.oldForms, []);
  assert.ok(before.some(e => e.event === "delivery-edge" && e.row === "B4.alloc" && e.scope.seekId === openingSeek.id),
    "the real opening had allocation adoption evidence, so the negative live check is not vacuous");
  assert.ok(!records.slice(before.length).some(e => e.event === "delivery-edge" && e.row === "B4.alloc" && e.scope.seekId === laterSeek.id),
    "no allocation analysis is fabricated for the separate #601 live release path");
});

const REVIEW_PAGE = { timeout: 10_000 };

test("review closure: a metadata-only gate never makes a picture dimension claim", REVIEW_PAGE, async t => {
  const proxy = new ProxyProcess();
  const { page, records } = await pageWithTrace(t, proxy);
  await page.play({ currentTime: 100 });
  assert.ok(page.video.videoWidth > 0 && page.video.videoHeight > 0, "the element offered tempting numeric dimensions");
  const metadata = witnessed(tape(records, "B11", "metadata"), e => e.outcome === "success" && e.player,
    "the current player's real metadata-only readiness succeeded");
  assert.ok(metadata.readyState >= 1);
  assert.equal("width" in metadata || "height" in metadata, false,
    "metadata-only readiness must not attest a picture");
});

test("review closure: a deferred error from the same native player is a failure, never stale", REVIEW_PAGE, async t => {
  const proxy = new ProxyProcess();
  const { page, records } = await pageWithTrace(t, proxy);
  t.mock.method(page.video, "setDuration", () => {});
  await page.open({ currentTime: 100 });
  await page.until(() => tape(records, "B11", "metadata").some(e => e.phase === "begin"), "the real metadata gate waits");
  const attempt = tape(records, "B11", "metadata").find(e => e.phase === "begin");
  const owner = page.players.at(-1);
  assert.equal(page.video.readyState, 0);
  assert.equal(owner.media, page.video);
  assert.ok(!tape(records, "B11", "metadata").some(e => e.op === attempt.op && e.outcome));

  page.video.error = { code: 4 };
  page.video.dispatchEvent(new Event("error"));
  await settled();
  const failure = witnessed(tape(records, "B11", "metadata"), e => e.op === attempt.op && e.outcome === "failed",
    "the actual metadata gate reports its failure");
  assert.equal(failure.player, attempt.player);
  assert.equal(failure.scope.generation, attempt.scope.generation);
  assert.ok(!["stale", "aborted", "replaced"].includes(failure.reason),
    "an actual unsupported-media error was delivered before any owner replacement");
});

test("review closure: an audio request cannot mint an applied identity without its native selected track",
  { timeout: 10_000 }, async t => {
    const proxy = new ProxyProcess();
    const { page, records } = await pageWithTrace(t, proxy);
    await page.play({ currentTime: 100 });
    const player = page.players.at(-1);
    const first = player.audioTracks[0];
    const assignment = [];
    let slot = player.audioTrack;
    Object.defineProperty(player, "audioTrack", {
      configurable: true,
      get: () => slot,
      set(index) {
        assignment.push(index);
        slot = index;
        player.audioTracks = [first];
        player.emit(player.constructor.Events.AUDIO_TRACK_SWITCHED, { id: index });
      }
    });

    await page.selectAudioTrack(1);
    await page.until(() => assignment.length === 1, "the checked proxy warm request reached the actual player assignment");
    assert.deepEqual(assignment, [1]);
    assert.equal(player.audioTracks[slot], undefined, "the native callback only carries a slot, not a real current selection");
    assert.deepEqual(proxy.preparations.map(e => e.output), ["a/1"]);
    assert.equal(page.players.at(-1), player);

    const intent = witnessed(tape(records, "AudioChange", "soundtrack"), e => e.phase === "begin" && e.change,
      "the actual soundtrack intent remains observable even without a selected owner");
    const choice = tape(records, "AudioChange", "soundtrack").filter(e => e.change === intent.change);
    assert.ok(choice.some(e => e.reason === "missing-identity"), "without the selected owner there is named missing identity");
    assert.ok(!choice.some(e => e.selection || e.outcome === "success"), "neither the intent nor its disposition fabricates a selection");
  });

test("R5 browser replay recognizes the exact position consumed after allocation adopts a newer seek",
  { ...BOUND }, async t => {
    const proxy = new ProxyProcess();
    proxy.hold(/^POST \/api\/transcode-sessions$/);
    const { page, records } = await pageWithTrace(t, proxy);
    await page.open({ currentTime: 100 });
    await page.until(() => proxy.sessionStarts.length === 1, "the real allocation request is awaiting its held reply");
    const initial = proxy.viewing.seek;
    const target = 428;
    assert.equal(initial.positionSeconds, 100);
    await page.seek(target);
    await page.until(() => proxy.viewing.seek.positionSeconds === target, "the newer seek is actually adopted while allocation waits");
    const adopted = proxy.viewing.seek;
    assert.notEqual(adopted.id, initial.id);
    assert.ok(proxy.held.length > 0);
    assert.equal(page.players.length, 0, "the allocation answer has not reached the player yet");

    proxy.release();
    await page.until(() => proxy.segments.includes(target / 4), "the allocated player actually loads at the new position");
    assert.equal(proxy.sessionStarts.length, 1);
    assert.ok(page.starts.includes(target));
    const positions = tape(records, "B4.alloc", "position");
    const position = witnessed(positions, e => e.phase === "end" && e.outcome === "success" && e.scope.seekId === adopted.id,
      "actual allocation consumes the newer adopted position rather than the position when the request started");
    assert.equal(position.value, adopted.positionSeconds);
    assert.equal(position.request, undefined);
    const cut = witnessed(records, e => e.event === "delivery-cut" && e.kind === "allocation-ready" &&
      e.op === position.op && e.sequence > position.sequence, "the position operation emits its own allocation-ready cut");
    assert.deepEqual(cut.scope, position.scope);
    const actual = records.filter(r => r.version === 2 && r.producer === "browser");
    for (const row of actual) assert.equal(validateActualTrace(row), null, row.event);
    const selector = { ...cut.scope, cut: cut.cut };
    const projected = reconstructDeliveryCut(actual, selector);
    assert.equal(projected.cut?.cut, cut.cut);
    const lacksWitness = result => result.gaps.some(gap => gap.kind === "gap" && gap.reason === "missing-cut-witness");
    assert.equal(lacksWitness(projected), false, "replay recognizes the actual measured B4 position/end cut");

    const unrelated = witnessed(tape(records, "B4.alloc", "allocation-seek"), e => e.op !== position.op,
      "the actual allocation also has a separate request/reply operation");
    const { outcome: _outcome, ...beforeConsumption } = position;
    const { value: _value, ...withoutValue } = position;
    for (const [meaning, replacement] of [
      ["an observation without consumption", { ...beforeConsumption, phase: "observe" }],
      ["successful termination without a measured position", withoutValue],
      ["a position operation that failed", { ...position, outcome: "failed", reason: "failed" }],
      ["the wrong producer operation", { ...position, op: unrelated.op }],
      ["the old adopted seek scope", { ...position, scope: { ...position.scope, seekId: initial.id } }],
      ["a future terminal", { ...position, sequence: actual.at(-1).sequence + 1, at: actual.at(-1).at }]
    ]) {
      assert.equal(validateActualTrace(replacement), null, meaning);
      const negative = actual.map(row => row === position ? replacement : row);
      assert.ok(lacksWitness(reconstructDeliveryCut(negative, selector)), meaning);
    }
  });

test("R5 browser replay a delayed old-group audio notification cannot complete the new same-slot choice",
  { ...BOUND }, async t => {
    const proxy = new ProxyProcess();
    const { page, records } = await pageWithTrace(t, proxy);
    const group = groupId => [0, 1].map(id => ({ id, groupId, name: `track-${id}`,
      url: `/transcode/fixture/a/${groupId}/${id}.m3u8` }));
    const a = group("A"), b = group("B");
    page.audioTracks = a;
    await page.play({ currentTime: 100 });
    const player = page.players.at(-1);
    const switched = player.constructor.Events.AUDIO_TRACK_SWITCHED;
    const nativeEmit = player.emit.bind(player);
    const delayed = [];
    t.mock.method(player, "emit", (event, data) => {
      if (event !== switched) return nativeEmit(event, data);
      // The native HLS controller emits a copy of the track that just switched,
      // whose group and id survive a delayed delivery of that notification.
      const notification = { ...player.audioTracks[data.id] };
      if (data.id === 0) delayed.push(notification);
      else nativeEmit(event, notification);
    });
    const changes = () => tape(records, "AudioChange", "soundtrack");
    await page.selectAudioTrack(1);
    await page.until(() => player.audioTrack === 1, "the intervening track is selected first");
    await page.selectAudioTrack(0);
    await page.until(() => delayed.length === 1 && player.audioTrack === 0, "A/0 was selected and its native notification is held");
    const choiceA = changes().findLast(e => e.phase === "begin");
    assert.ok(choiceA);
    await page.selectAudioTrack(1);
    await page.until(() => player.audioTrack === 1, "the intervening selection supersedes A/0");

    player.audioTracks = b;
    await page.selectAudioTrack(0);
    await page.until(() => delayed.length === 2 && player.audioTrack === 0, "B/0 was independently selected in the new group");
    const choiceB = changes().findLast(e => e.phase === "begin");
    assert.ok(choiceB && choiceB.change !== choiceA.change);
    assert.deepEqual(delayed.map(({ id, groupId }) => [id, groupId]), [[0, "A"], [0, "B"]]);
    assert.ok(changes().some(e => e.change === choiceB.change && e.phase === "dispatch"));
    const success = () => changes().filter(e => e.change === choiceB.change && e.outcome === "success");
    assert.deepEqual(success(), [], "B's own native notification has not yet occurred");
    nativeEmit(switched, delayed[0]);
    await settled();
    assert.deepEqual(success(), [], "the delayed native notification from A/0 cannot prove B/0 was applied");
    nativeEmit(switched, delayed[1]);
    await settled();
    const [applied] = success();
    assert.equal(success().length, 1, "only the genuine B/0 notification completes the actual current choice");
    assert.ok(applied.selection);
    assert.equal(page.players.length, 1, "the real application switched without a player rebuild");
  });

test("R8 source-only buffering stats travel without an action claim while owned stats retain theirs", { ...BOUND }, async t => {
  const proxy = new ProxyProcess();
  const stats = /^GET \/api\/sources\/[^/]+\/stats$/;
  const received = [];
  const original = proxy.receive.bind(proxy);
  proxy.receive = (channel, raw) => {
    if (typeof raw === "string") {
      const { type, data } = JSON.parse(raw);
      if (type.endsWith("http.request") && stats.test(`${data.method} ${data.path}`)) {
        received.push({ query: new URLSearchParams(data.query), headers: new Headers(data.headers) });
      }
    }
    original(channel, raw);
  };
  proxy.answerWith(stats, () => fakeJson({ numPeers: 4, downloadSpeed: 1_700_000, resumeNeededBytes: 9_000,
    resumeDownloadedBytes: 1_000 }));
  const { page } = await pageWithTrace(t, proxy);
  await page.open();
  await page.until(() => received.some(e => !e.query.has("consumer")) &&
    received.some(e => e.query.has("consumer") && e.headers.has("x-ttv-actual-context")),
  "the real page invokes both source-only and context-bearing viewer stats");
  await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the ordinary media path advances");
  const sourceReads = received.filter(e => !e.query.has("consumer"));
  assert.ok(sourceReads.every(e => e.query.get("fileIndex") === "2" && [...e.query.keys()].every(key => key === "fileIndex")),
    "source-only statistics remain ordinary per-file reads, without a fabricated viewer");
  const viewer = received.find(e => e.query.has("consumer") && e.headers.has("x-ttv-actual-context"));
  assert.equal(JSON.parse(viewer.headers.get("x-ttv-actual-context")).consumer, viewer.query.get("consumer"));
  assert.ok(sourceReads.every(e => !e.headers.has("x-ttv-actual-context")),
    "a source-only statistics request must not claim ownership by the current viewer action");
});
