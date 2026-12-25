import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { SubtitlePlayback } from "../public/components/loading/SubtitlePlayback.js";
import { bufferedAheadSeconds, bufferedEndSeconds } from "../public/domain/buffer-metrics.js";
import { stopNetReporter } from "../public/domain/net-report.js";
import { nextSeekHoldAsk, PictureHolds } from "../public/domain/picture-holds.js";
import { pausedSeekDone } from "../public/domain/playback-intent.js";
import { sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame } from "../public/domain/first-advancing-frame.js";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { readinessVerdict } from "../public/domain/readiness-gate.js";
import { SeekPosition } from "../public/domain/seek-position.js";
import { subtitleStartHold } from "../public/domain/subtitle-start.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { PLAYER_EVENTS } from "../public/shared/events.js";
import { withPageMembers } from "./fixtures/page-source.js";
import { observeReadiness, progressAnswer } from "./fixtures/readiness-observation.js";
import { announceFilm, FakeVideo, installSubtitlePage, offering, vtt } from "./fixtures/subtitle-playback.js";

// What the page tells the proxy after a reconnect that keeps the player (torrent-tv/meta#261, AC5): the viewer's file and
// position, then the subtitle choice. A proxy forgets both with the viewer's last connection. The page's reconnect paths
// and its seek gate run here, cut out of the page as test/loading-reconnect-kept-player.test.js does, over the production
// `TorrentSession`, `ProxyTransport` and `SubtitlePlayback`. The fakes are the connection, the element, the player and the
// browser's globals. No browser, network or torrent is involved.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
/** The statement that builds the page's `SubtitlePlayback`, with what the page gives it. */
const BUILD_SUBTITLES = /^ {4}this\.#subtitlePlayback = new SubtitlePlayback\(\{\n.*?^ {4}\}\);$/ms.exec(source)?.[0];
assert.ok(BUILD_SUBTITLES, "the page builds its SubtitlePlayback in one statement");

const PAGE = withPageMembers(source, `return class {
  #playbackEpoch = 0; #cancelRequested = false; #playbackTasks = new PlaybackTasks(); #isProcessing = false;
  #proxy = env.connection; #transport = env.transport; #lastProxyDescriptor = { id: "the page's proxy" };
  #proxySelector = { reconnectTo: async () => env.connect() };
  #session = env.session; #activeFileIndex = 2; #openingFileIndex = null; #videoElement = env.video;
  #seekPosition = new SeekPosition(); #pendingCurrentTime = null; #holds = env.holds; #subtitlePlayback = null;
  #waitingModel = { update: () => ({ cushionPercent: 0 }), reset() {} };
  #hlsPlayer = { isActive: () => true, stopLoad() {}, startLoad() {}, resumeLoadAt: () => false, clear() {} };
  #sleep() { return Promise.resolve(); }
  #failWith(_epoch, error) { env.failures.push(error); }
  #dispatchConnectionLost() { env.failures.push(new Error("connection lost")); }
  #adoptProxy(proxy) { this.#proxy = proxy; this.#transport.replaceWebRtcProxy(proxy); return this.#transport; }
  async #acquireTransport() { return this.#adoptProxy(env.connect()); }
  async #switchToVideoFile() { env.failures.push(new Error("the player was rebuilt")); }
  async #moveToAnotherProxy() { throw new Error("no other proxy in this test"); }
  #rebuildAtPosition() {} #connectEarly() {} #abandonTransportAcquisition() {} #logColdStart() {} #noteEffectiveQuality() {}
  #publishTranscodeMeasurements() {}
  async #fetchBufferingStats() { return null; }
  buildSubtitles() {
${BUILD_SUBTITLES}
    return this.#subtitlePlayback;
  }
  lose() { this.#proxy.isOpen = false; this.#onTransportLost(this.#proxy); }
  stall() { this.#onDeliveryStalled(this.#proxy); }
  beginOpening(fileIndex) { this.#openingFileIndex = fileIndex; }
  seek() {
    const seq = this.#holds.beginSeek();
    void this.#holdSeekUntilReady(seq, this.#playbackEpoch, performance.now());
    return () => this.#holds.holdsSeek(seq);
  }
}`);

/** The element: the tracks of the subtitle fake, and media held from 0 to 5000 s. */
class HTMLVideoElement extends FakeVideo {
  paused = false; error = null; readyState = 4;
  buffered = { length: 1, start: () => 0, end: () => 5000 };
}

const previousMedia = globalThis.HTMLMediaElement;
globalThis.HTMLMediaElement = class {};
after(() => {
  if (previousMedia === undefined) delete globalThis.HTMLMediaElement;
  else globalThis.HTMLMediaElement = previousMedia;
});

const SOURCE_KEY = "torrent:abc";
const SESSION = "e79bbd3ac3a5bcba";
const TORRENT = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc",
  files: [0, 1, 2, 3, 4, 5].map(index => ({ index, name: `${index}.mkv`, isVideo: index === 2 || index === 3 })) };
const EMBEDDED = [{ index: 0, textBased: true, language: "eng", isDefault: true }, { index: 1, textBased: true, language: "ger" }];
const NO_DEFAULT = EMBEDDED.map(track => ({ ...track, isDefault: false }));
const SIDECAR = { fileIndex: 5, naming: { code: "fra" } };
const READY = { ready: true, delaySeconds: 0, reason: "trajectory-safe-now", subtitles: { fileIndex: 2, trackIndex: 0, ready: true } };
// A backstop for a regression that never ends a reconnect; no test waits for it.
const BOUND = { timeout: 10_000 };

const settle = async () => { for (let turn = 0; turn < 50; turn += 1) await new Promise(resolve => setImmediate(resolve)); };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/**
 * A connection to the proxy. It holds each statement (`POST /api/playback-plan`, `POST /api/subtitles`) in `env.statements`
 * until the test answers it, and answers every other request at once, but a registration of the source in
 * `env.registrations`, when the test sets that, only once the test calls it. With `env.late`, an answer already on its way
 * when the page aborts its request still arrives.
 */
function connectionOn(env, name) {
  return {
    signalSessionId: name, proxyId: "proxy", isOpen: true,
    close() { this.isOpen = false; }, retire() { this.isOpen = false; }, identifyViewer() {},
    async fetch(path, { method = "GET", body, signal } = {}) {
      if (method === "POST" && (path === "/api/playback-plan" || path === "/api/subtitles")) {
        return new Promise((resolve, reject) => {
          if (!env.late) signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          env.statements.push({ path, body: JSON.parse(body), connection: name,
            answer: (status = 200) => resolve(json(status === 200 ? { mode: "direct", received: true } : { error: "refused" }, status)),
            fail: () => reject(new Error("Data channel request timed out.")) });
        });
      }
      if (path === "/api/sources" && env.registrations) await new Promise(resolve => { env.registrations.push(resolve); });
      if (path === "/api/sources") return json({ sourceKey: SOURCE_KEY, playbackMapVersion: 1 });
      if (path === "/api/transcode-sessions") return json({ sessionId: SESSION, playlistPath: `/transcode/${SESSION}/index.m3u8` });
      if (path.includes("/warm?")) return new Response(null, { status: 204 });
      if (path.includes(".m3u8")) return new Response("#EXTM3U\n#EXTINF:4,\nsegment.m4s");
      if (path.startsWith("/api/subtitles?")) return new Response(vtt("a line"), { headers: { "x-subtitle-cursor": "1" } });
      return json({});
    }
  };
}

/**
 * The viewer plays file 2 at 600 s over connection `first`. File 2 has `subtitles` embedded, the first the container's
 * default, which the proxy has recorded, and `sidecars` beside it. Connections made later are `second`, `third`.
 */
async function playing(t, { subtitles = EMBEDDED, sidecars = [SIDECAR], late = false } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const env = { statements: [], lines: [], warnings: [], failures: [], late, readiness: READY, video: new HTMLVideoElement(),
    holds: new PictureHolds({ held() {}, released() {} }) };
  t.mock.method(console, "debug", (...said) => {
    const [, line] = /^\[evt\] [\d:.]+ (.*)$/s.exec(said.join(" ")) ?? [];
    if (line !== undefined) env.lines.push(line);
  });
  for (const level of ["log", "info", "error"]) t.mock.method(console, level, () => {});
  t.mock.method(console, "warn", (...said) => { env.warnings.push(said.map(String).join(" ")); });
  const restore = installSubtitlePage({ window: { setTimeout, clearTimeout, setInterval, clearInterval }, fetch: offering("opensubtitles") });
  document.querySelector = () => null;
  let keys = [];
  document.addEventListener(PLAYER_EVENTS.SET_SUBTITLE_TRACKS, event => { keys = event.detail.items.map(item => item.key); });

  const names = ["second", "third"];
  env.connect = () => connectionOn(env, names.shift());
  env.connection = connectionOn(env, "first");
  env.transport = ProxyTransport.fromWebRtc(env.connection);
  env.session = new TorrentSession(() => {});
  env.session.current = TORRENT;
  env.video.currentTime = 600;
  await env.session.tryCreateTranscodeSession(env.transport, SOURCE_KEY, 2, null, false, { transcodeAudio: true, audioTrackIndex: 1 });
  // The proxy's progress of the session on screen; null once the proxy no longer holds the session.
  const progress = async () => env.readiness && progressAnswer({ requestedAt: performance.now(), receivedAt: performance.now(),
    proxyMs: 0, readiness: env.readiness });
  env.session.fetchActiveTranscodeProgress = progress;
  env.session.fetchActiveTranscodeProgressVia = progress;

  const scope = { env, PlaybackTasks, SeekPosition, SubtitlePlayback, HTMLVideoElement, bufferedAheadSeconds, bufferedEndSeconds,
    sameFrameScope, forecastFirstAdvancingFrame, observeFirstAdvancingFrame, coversFrame,
    subtitleStartHold, readinessVerdict, observeReadiness, nextSeekHoldAsk, pausedSeekDone,
    waitTrace: { current: null, event() {}, finish() {}, open: () => () => {}, run: (_name, action) => action() },
    Loading: { MESSAGES: {} }, LOADING_EVENTS: { SHOW: "loading:show" }, RECONNECT_SAME_PROXY_ATTEMPTS: 2, RECONNECT_TOTAL_ATTEMPTS: 3,
    RECONNECT_CONNECT_TIMEOUT_MS: 10_000, RECONNECT_BACKOFF_MS: 2_000, RECONNECT_MAX_CYCLES: 3, RECONNECT_STABLE_RESET_MS: 30_000,
    ProxyTransport };
  const page = new (new Function(...Object.keys(scope), PAGE)(...Object.values(scope)))();
  const playback = page.buildSubtitles();
  t.after(() => {
    playback.clear();
    stopNetReporter();
    restore();
  });

  const openFile = async (fileIndex, embedded = subtitles) => {
    playback.setPlan({ subtitleTracks: embedded, sidecarSubtitles: sidecars });
    playback.setTorrentSubtitleFiles(sidecars.map(({ fileIndex: index }) => ({ index })));
    await playback.loadForVideo(fileIndex);
    env.video.loadTracks();
    await settle();
  };
  /** The viewer's choice in the menu: the item whose key ends so, or "" for off. */
  const choose = async (suffix) => {
    const key = suffix && keys.find(item => item.endsWith(suffix));
    assert.notEqual(key, undefined, `the menu offers ${suffix}`);
    playback.select(key);
    await settle();
    env.video.loadTracks();
    await settle();
  };
  await openFile(2);
  for (const statement of env.statements) statement.answer();
  await settle();
  env.statements.length = 0;
  env.lines.length = 0;
  return { env, page, playback, openFile, choose };
}

/** Answers what the proxy was told of the choices made before the reconnect, and forgets it. */
async function recordChoices({ env }) {
  for (let at = 0; at < env.statements.length; at += 1) {
    env.statements[at].answer();
    await settle();
  }
  env.statements.length = 0;
  env.lines.length = 0;
}

// The three ways the page keeps the player on a new connection.
const PATHS = [
  ["a seamless reconnect", async ({ page }) => { page.lose(); await settle(); }],
  ["the move to a second connection", async ({ page }) => { page.stall(); await settle(); }],
  ["a session started again under the kept player", async ({ env, page }) => {
    env.readiness = null;
    page.lose();
    await settle();
    env.readiness = READY;
  }]
];
const [[, reconnect]] = PATHS;

const said = ({ env }) => env.statements.map(({ path, connection }) => `${path} on ${connection}`);
const FILE = "/api/playback-plan on second";
const CHOICE = "/api/subtitles on second";
const outcomes = ({ env }) => env.lines.filter(line => line.startsWith("reconnect: file "));
const restated = (choice, file = "restated") => [`reconnect: file ${file}, subtitle choice ${choice}`];
const choiceOf = ({ body: { consumerId, sourceKey, fileIndex, trackIndex, off } }) => ({ consumerId, sourceKey, fileIndex, trackIndex, off });
const viewerChoice = ({ env }, choice) => ({ consumerId: env.session.consumerId, sourceKey: SOURCE_KEY, off: false, ...choice });

/** The page named the file on the new connection and nothing else yet. */
function assertFileNamed(scene) {
  assert.deepEqual(said(scene), [FILE], "the file is named on the new connection, and nothing before its answer");
}
/** The player was kept: nothing rebuilt it, and the page plays over the new connection. */
function assertReconnected({ env }, connection = "second") {
  assert.deepEqual(env.failures, []);
  assert.equal(env.transport.connection.signalSessionId, connection);
}
/** Starts a seek and gives whether it is still held. */
async function startSeek({ page }) {
  const held = page.seek();
  await settle();
  return held;
}

for (const [path, run] of PATHS) {
  test(`${path} names the file at the viewer's position, without a wish to play or a wait`, BOUND, async t => {
    const scene = await playing(t);
    await run(scene);

    assertFileNamed(scene);
    assert.deepEqual(scene.env.statements[0].body, { sourceKey: SOURCE_KEY, fileIndex: 2,
      userAgent: navigator.userAgent, consumerId: scene.env.session.consumerId, positionSeconds: 600 });
  });

  test(`${path} states the embedded track once the file is answered`, BOUND, async t => {
    const scene = await playing(t);
    await run(scene);
    assertFileNamed(scene);
    scene.env.statements[0].answer();
    await settle();

    assert.deepEqual(said(scene), [FILE, CHOICE]);
    assert.deepEqual(choiceOf(scene.env.statements[1]), viewerChoice(scene, { fileIndex: 2, trackIndex: 0 }));
  });

  test(`${path} logs the recorded choice once, when it is answered`, BOUND, async t => {
    const scene = await playing(t);
    await run(scene);
    assertFileNamed(scene);
    scene.env.statements[0].answer();
    await settle();
    assert.deepEqual(outcomes(scene), [], "the outcome is not known yet");
    scene.env.statements[1].answer();
    await settle();

    assert.deepEqual(outcomes(scene), restated("recorded"));
  });

  test(`${path} stands when the proxy refuses the file`, BOUND, async t => {
    const scene = await playing(t);
    await run(scene);
    assertFileNamed(scene);
    scene.env.statements[0].answer(500);
    await settle();

    assertReconnected(scene);
    assert.deepEqual(said(scene), [FILE], "no choice is stated for a file the proxy did not take");
    assert.deepEqual(outcomes(scene), restated("refused", "refused"));
  });
}

for (const [path, run] of [PATHS[0], PATHS[2]]) {
  test(`${path} names the position the kept player has reached, not the one at the loss`, BOUND, async t => {
    const scene = await playing(t);
    const { connect } = scene.env;
    scene.env.connect = () => { scene.env.video.currentTime = 612; return connect(); };
    await run(scene);

    assertFileNamed(scene);
    assert.equal(scene.env.statements[0].body.positionSeconds, 612);
  });
}

for (const [path, run] of PATHS) {
  test(`${path} names the position held at the loss when the element has no media left`, BOUND, async t => {
    const scene = await playing(t);
    const { session, video } = scene.env;
    const restateSoundtrack = session.restateSoundtrack.bind(session);
    // The last step before the file is named.
    session.restateSoundtrack = (...said) => { video.readyState = 0; return restateSoundtrack(...said); };
    await run(scene);

    assertFileNamed(scene);
    assert.equal(scene.env.statements[0].body.positionSeconds, 600);
  });
}

/** A reconnect at 600 s whose viewer seeks to 1200 s while the source is being registered on the new connection. */
async function seekDuringRegistration(scene, run) {
  const { env } = scene;
  env.registrations = [];
  await run(scene);
  assert.equal(env.registrations.length, 1, "the source is being registered");
  assert.deepEqual(said(scene), []);
  env.video.currentTime = 1200;
  env.registrations[0]();
  await settle();
}

for (const [path, run] of PATHS.slice(0, 2)) {
  test(`${path} names the position sought while the source was being registered`, BOUND, async t => {
    const scene = await playing(t);
    await seekDuringRegistration(scene, run);

    assertFileNamed(scene);
    assert.equal(scene.env.statements[0].body.positionSeconds, 1200);
  });
}

test("a session started again under the kept player names the position sought while the source was being registered", BOUND, async t => {
  const scene = await playing(t);
  await seekDuringRegistration(scene, PATHS[2][1]);

  assertFileNamed(scene);
  assert.equal(scene.env.statements[0].body.positionSeconds, 1200);
});

test("a session started again under the kept player does not wait for the file's answer", BOUND, async t => {
  const scene = await playing(t);
  await PATHS[2][1](scene);

  assertFileNamed(scene);
  assert.ok(scene.env.lines.some(line => line.includes("recreated under the kept player")), scene.env.lines.join("\n"));
});

test("a reconnect at the start of the film names position 0", BOUND, async t => {
  const scene = await playing(t);
  scene.env.video.currentTime = 0;
  await reconnect(scene);

  assertFileNamed(scene);
  assert.equal(scene.env.statements[0].body.positionSeconds, 0);
});

// --- each kind of choice -----------------------------------------------------------------------------------------

for (const [what, options, suffix, choice] of [
  ["another embedded track the viewer chose", {}, ":embedded:1", { fileIndex: 2, trackIndex: 1 }],
  ["a file beside the video", {}, ":sidecar:5", { fileIndex: 5, trackIndex: null }],
  ["a file beside a video with no embedded track", { subtitles: [] }, ":sidecar:5", { fileIndex: 5, trackIndex: null }]
]) {
  test(`a reconnect names the video, then states ${what}`, BOUND, async t => {
    const scene = await playing(t, options);
    await scene.choose(suffix);
    await recordChoices(scene);
    await reconnect(scene);
    assertFileNamed(scene);
    assert.equal(scene.env.statements[0].body.fileIndex, 2);
    scene.env.statements[0].answer();
    await settle();

    assert.deepEqual(said(scene), [FILE, CHOICE]);
    assert.deepEqual(choiceOf(scene.env.statements[1]), viewerChoice(scene, choice));
    scene.env.statements[1].answer();
    await settle();
    assert.deepEqual(outcomes(scene), restated("recorded"));
  });
}

const OFF = { fileIndex: 2, trackIndex: null, off: true };

for (const [path, run] of PATHS) {
  test(`${path} tells the proxy again that subtitles are off, once the file is answered`, BOUND, async t => {
    const scene = await playing(t);
    await scene.choose("");
    await recordChoices(scene);
    await run(scene);
    assertFileNamed(scene);
    scene.env.statements[0].answer();
    await settle();

    assert.deepEqual(said(scene), [FILE, CHOICE]);
    assert.deepEqual(choiceOf(scene.env.statements[1]), viewerChoice(scene, OFF));
    scene.env.statements[1].answer();
    await settle();
    assert.equal(scene.env.statements.length, 2, "off is told once");
    assert.deepEqual(outcomes(scene), restated("recorded"));
  });
}

test("an off unanswered on the first connection is told again on the second", BOUND, async t => {
  const scene = await playing(t);
  await scene.choose("");
  await PATHS[1][1](scene);
  assert.deepEqual(said(scene), ["/api/subtitles on first", FILE]);
  scene.env.statements[1].answer();
  await settle();

  assert.deepEqual(said(scene), ["/api/subtitles on first", FILE, CHOICE]);
  assert.deepEqual(choiceOf(scene.env.statements[2]), viewerChoice(scene, OFF));
});

const chooseDownloaded = async (scene) => {
  announceFilm();
  await settle();
  await scene.choose(":provider:opensubtitles:1");
};

test("a reconnect with a downloaded file shown names the file, then tells the proxy off", BOUND, async t => {
  const scene = await playing(t);
  await chooseDownloaded(scene);
  await recordChoices(scene);
  await reconnect(scene);
  assertFileNamed(scene);
  scene.env.statements[0].answer();
  await settle();

  assert.deepEqual(said(scene), [FILE, CHOICE]);
  assert.deepEqual(choiceOf(scene.env.statements[1]), viewerChoice(scene, OFF));
  scene.env.statements[1].answer();
  await settle();
  assert.deepEqual(outcomes(scene), restated("recorded"));
});

for (const [what, prepare] of [["subtitles turned off", scene => scene.choose("")], ["a downloaded file", chooseDownloaded]]) {
  test(`a refused file after a reconnect with ${what} is logged as refused with its choice`, BOUND, async t => {
    const scene = await playing(t);
    await prepare(scene);
    await recordChoices(scene);
    await reconnect(scene);
    assertFileNamed(scene);
    scene.env.statements[0].answer(500);
    await settle();

    assertReconnected(scene);
    assert.deepEqual(said(scene), [FILE]);
    assert.deepEqual(outcomes(scene), restated("refused", "refused"));
  });

  test(`a seek after a reconnect with ${what} waits for no choice`, BOUND, async t => {
    const scene = await playing(t);
    await prepare(scene);
    await recordChoices(scene);
    await reconnect(scene);
    assertFileNamed(scene);

    assert.equal((await startSeek(scene))(), false);
  });
}

for (const [what, options] of [
  ["no subtitles in the torrent", { subtitles: [], sidecars: [] }],
  ["tracks of which none was chosen", { subtitles: NO_DEFAULT }]
]) {
  for (const [answered, status, file] of [["answered", 200, "restated"], ["refused", 500, "refused"]]) {
    test(`a reconnect with ${what} states no choice, the file ${answered}`, BOUND, async t => {
      const scene = await playing(t, options);
      await reconnect(scene);
      assertFileNamed(scene);
      scene.env.statements[0].answer(status);
      await settle();

      assertReconnected(scene);
      assert.deepEqual(said(scene), [FILE]);
      assert.deepEqual(outcomes(scene), restated("none", file));
    });
  }
}

test("a reconnect in a file with no choice told states none of the file before it", BOUND, async t => {
  const scene = await playing(t);
  await scene.openFile(3, NO_DEFAULT);
  await reconnect(scene);
  assertFileNamed(scene);
  scene.env.statements[0].answer();
  await settle();

  assert.deepEqual(said(scene), [FILE]);
  assert.deepEqual(outcomes(scene), restated("none"));
});

test("a second connection adopted while another file is being opened names no file and states no choice", BOUND, async t => {
  const scene = await playing(t);
  const { connect } = scene.env;
  scene.env.connect = () => { scene.page.beginOpening(3); return connect(); };
  await PATHS[1][1](scene);

  assertReconnected(scene);
  assert.deepEqual(said(scene), []);
  assert.deepEqual(outcomes(scene), []);
});

// --- the seek gate, and a refused, failed or aborted statement ----------------------------------------------------

test("a seek made after a reconnect is held until the proxy has answered the choice", BOUND, async t => {
  const scene = await playing(t);
  await reconnect(scene);
  const held = await startSeek(scene);
  assert.equal(held(), true, "the file is not answered");
  assert.ok(scene.env.lines.some(line => /^seek hold: waiting .*reason=subtitles-pending$/.test(line)), scene.env.lines.join("\n"));
  scene.env.statements[0].answer();
  await settle();
  assert.equal(held(), true, "the choice is not answered");
  scene.env.statements[1].answer();
  await settle();

  assert.equal(held(), false);
});

for (const [what, end] of [["refuses", statement => statement.answer(409)], ["does not answer", statement => statement.fail()]]) {
  test(`a seek held for the choice is let go when the proxy ${what} the file`, BOUND, async t => {
    const scene = await playing(t);
    await reconnect(scene);
    const held = await startSeek(scene);
    assert.equal(held(), true);
    end(scene.env.statements[0]);
    await settle();

    assert.equal(held(), false);
    assertReconnected(scene);
    assert.deepEqual(said(scene), [FILE]);
    assert.deepEqual(outcomes(scene), restated("refused", "refused"));
  });

  test(`a seek held for the choice is let go when the proxy ${what} the choice`, BOUND, async t => {
    const scene = await playing(t);
    await reconnect(scene);
    const held = await startSeek(scene);
    assertFileNamed(scene);
    scene.env.statements[0].answer();
    await settle();
    assert.equal(held(), true);
    end(scene.env.statements[1]);
    await settle();

    assert.equal(held(), false);
    assertReconnected(scene);
    assert.deepEqual(said(scene), [FILE, CHOICE]);
    assert.deepEqual(outcomes(scene), restated("refused"));
  });
}

test("a file beside the video is logged as refused when the proxy refuses it", BOUND, async t => {
  const scene = await playing(t);
  await scene.choose(":sidecar:5");
  await recordChoices(scene);
  await reconnect(scene);
  assertFileNamed(scene);
  scene.env.statements[0].answer();
  await settle();
  scene.env.statements[1].answer(409);
  await settle();

  assert.deepEqual(outcomes(scene), restated("refused"));
  assert.equal(scene.env.warnings.filter(line => line.includes("selection report failed")).length, 1);
});

test("a track chosen after the proxy refused the file is told", BOUND, async t => {
  const scene = await playing(t);
  await reconnect(scene);
  assertFileNamed(scene);
  scene.env.statements[0].answer(500);
  await settle();
  await scene.choose(":embedded:1");

  assert.deepEqual(said(scene), [FILE, CHOICE]);
  assert.deepEqual(choiceOf(scene.env.statements[1]), viewerChoice(scene, { fileIndex: 2, trackIndex: 1 }));
});

for (const [what, answered, lost] of [["file", 0, restated("refused", "refused")], ["choice", 1, restated("refused")]]) {
  test(`a statement of the ${what} lost with its connection is logged as refused, and the next reconnect logs its own`, BOUND,
    async t => {
      const scene = await playing(t);
      await reconnect(scene);
      assertFileNamed(scene);
      for (const statement of scene.env.statements.slice(0, answered)) statement.answer();
      await settle();
      assert.equal(scene.env.statements.length, answered + 1);
      // The connection rejects what waits on it, then says that it is lost.
      scene.env.statements[answered].fail();
      await reconnect(scene);
      assertReconnected(scene, "third");
      assert.deepEqual(outcomes(scene), lost);
      scene.env.statements.at(-1).answer();
      await settle();
      scene.env.statements.at(-1).answer();
      await settle();

      assert.deepEqual(said(scene).slice(-2), ["/api/playback-plan on third", "/api/subtitles on third"]);
      assert.deepEqual(outcomes(scene), [...lost, ...restated("recorded")]);
    });

  test(`an aborted statement of the ${what} ends without a warning, an outcome or a held seek`, BOUND, async t => {
    const scene = await playing(t);
    await reconnect(scene);
    assertFileNamed(scene);
    for (const statement of scene.env.statements.slice(0, answered)) statement.answer();
    await settle();
    const before = said(scene);
    assert.equal(before.length, answered + 1);
    scene.env.warnings.length = 0;
    scene.env.session.abortPendingRequests();
    await settle();

    assert.deepEqual(said(scene), before, "nothing more is stated");
    assert.deepEqual(scene.env.warnings, []);
    assert.deepEqual(outcomes(scene), []);
    assert.equal((await startSeek(scene))(), false);
  });
}

// --- a statement replaced while it is unanswered ------------------------------------------------------------------

test("another embedded track chosen while the file is unanswered is the only choice stated, after the file", BOUND, async t => {
  const scene = await playing(t);
  await reconnect(scene);
  await scene.choose(":embedded:1");
  assertFileNamed(scene);
  scene.env.statements[0].answer();
  await settle();

  assert.deepEqual(said(scene), [FILE, CHOICE]);
  assert.deepEqual(choiceOf(scene.env.statements[1]), viewerChoice(scene, { fileIndex: 2, trackIndex: 1 }));
  const held = await startSeek(scene);
  assert.equal(held(), true, "the new choice is not answered");
  scene.env.statements[1].answer();
  await settle();
  assert.equal(held(), false);
  assert.equal(scene.env.statements.length, 2);
  assert.deepEqual(outcomes(scene), restated("replaced"));
  assert.ok(scene.env.lines.includes("subtitles: the proxy recorded the choice of embedded track 1"), scene.env.lines.join("\n"));
});

test("a track chosen while the file is unanswered, subtitles having been off, is stated after the file", BOUND, async t => {
  const scene = await playing(t);
  await scene.choose("");
  await recordChoices(scene);
  await reconnect(scene);
  await scene.choose(":embedded:1");
  assertFileNamed(scene);
  scene.env.statements[0].answer();
  await settle();

  assert.deepEqual(said(scene), [FILE, CHOICE]);
  assert.deepEqual(choiceOf(scene.env.statements[1]), viewerChoice(scene, { fileIndex: 2, trackIndex: 1 }));
  scene.env.statements[1].answer();
  await settle();
  assert.deepEqual(outcomes(scene), restated("replaced"), "the off told before is the choice restated");
});

test("the answer of a restated choice the viewer has since replaced does not let a seek go", BOUND, async t => {
  const scene = await playing(t);
  await reconnect(scene);
  assertFileNamed(scene);
  scene.env.statements[0].answer();
  await settle();
  await scene.choose(":embedded:1");
  assert.deepEqual(said(scene), [FILE, CHOICE], "the new choice waits for the answer of the one before");
  const held = await startSeek(scene);
  scene.env.statements[1].answer();
  await settle();

  assert.equal(held(), true);
  assert.deepEqual(choiceOf(scene.env.statements.at(-1)), viewerChoice(scene, { fileIndex: 2, trackIndex: 1 }));
  scene.env.statements.at(-1).answer();
  await settle();
  assert.deepEqual(outcomes(scene), restated("replaced"));
});

test("subtitles turned off while the file is unanswered let a held seek go and are told once, in place of the old track", BOUND, async t => {
  const scene = await playing(t);
  await reconnect(scene);
  const held = await startSeek(scene);
  assertFileNamed(scene);
  assert.equal(held(), true);
  await scene.choose("");
  assert.equal(held(), false);
  assertFileNamed(scene);
  scene.env.statements[0].answer();
  await settle();
  scene.env.statements.at(-1).answer();
  await settle();
  assert.deepEqual(scene.env.statements.filter(({ path }) => path === "/api/subtitles").map(choiceOf),
    [viewerChoice(scene, OFF)]);
  assert.deepEqual(outcomes(scene), restated("replaced"));
});

test("another embedded track chosen while the file is unanswered holds no seek once the proxy refuses the file", BOUND, async t => {
  const scene = await playing(t);
  await reconnect(scene);
  await scene.choose(":embedded:1");
  const held = await startSeek(scene);
  assertFileNamed(scene);
  assert.equal(held(), true);
  scene.env.statements[0].answer(500);
  await settle();

  assert.equal(held(), false);
  assert.deepEqual(said(scene), [FILE]);
  assert.deepEqual(outcomes(scene), restated("replaced", "refused"));
});

test("of two choices made while the file is unanswered only the last is posted", BOUND, async t => {
  const scene = await playing(t);
  await reconnect(scene);
  await scene.choose(":embedded:1");
  await scene.choose(":sidecar:5");
  assertFileNamed(scene);
  for (const at of [0, 1]) {
    scene.env.statements[at].answer();
    await settle();
  }

  assert.deepEqual(said(scene), [FILE, CHOICE]);
  assert.deepEqual(choiceOf(scene.env.statements[1]), viewerChoice(scene, { fileIndex: 5, trackIndex: null }));
  assert.deepEqual(outcomes(scene), restated("replaced"));
});

test("another file opened with no choice told, while the file is unanswered, has none stated", BOUND, async t => {
  const scene = await playing(t);
  await reconnect(scene);
  await scene.openFile(3, NO_DEFAULT);
  scene.env.statements[0].answer();
  await settle();

  assert.deepEqual(said(scene), [FILE]);
});

for (const [late, status] of [["late answer", 200], ["late refusal", 500]]) {
  test(`another file opened while the file is unanswered has only its own choice stated, and the ${late} changes nothing`, BOUND,
    async t => {
      const scene = await playing(t);
      await reconnect(scene);
      assertFileNamed(scene);
      await scene.openFile(3);
      const choices = () => scene.env.statements.filter(({ path }) => path === "/api/subtitles");
      assert.deepEqual(choices().map(choiceOf), [viewerChoice(scene, { fileIndex: 3, trackIndex: 0 })],
        "it does not wait for the file left");
      const held = await startSeek(scene);
      scene.env.statements[0].answer(status);
      await settle();

      assert.equal(choices().length, 1);
      assert.equal(held(), true, "the choice of the file open now is not answered");
      choices()[0].answer();
      await settle();
      assert.equal(held(), false);
      assert.deepEqual(outcomes(scene), [], "the file left has no outcome");
    });

  for (const [path, run] of PATHS.slice(0, 2)) {
    test(`${path} made while the file of an earlier one is unanswered replaces it, whose ${late} changes nothing`, BOUND,
      async t => {
        const scene = await playing(t, { late: true });
        await run(scene);
        assertFileNamed(scene);
        scene.env.video.currentTime = 620;
        await run(scene);
        assertReconnected(scene, "third");
        assert.deepEqual(said(scene), [FILE, "/api/playback-plan on third"]);
        assert.equal(scene.env.statements[1].body.positionSeconds, 620);
        const held = await startSeek(scene);

        scene.env.statements[0].answer(status);
        await settle();
        assert.equal(scene.env.statements.length, 2, "no choice is stated yet");
        assert.equal(held(), true, "and no seek is let go");
        scene.env.statements[1].answer();
        await settle();
        assert.equal(said(scene).at(-1), "/api/subtitles on third");
        scene.env.statements[2].answer();
        await settle();

        assert.equal(held(), false);
        assert.equal(scene.env.statements.length, 3, "the choice is stated once");
        assert.deepEqual(outcomes(scene), restated("recorded"));
      });
  }
}
