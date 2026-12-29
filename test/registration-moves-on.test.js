/**
 * @file A proxy that refuses a torrent at its registration is left for another
 * one, and the opening goes on (torrent-tv/meta#588, criterion 8). The methods
 * of the page run here cut out of its text, over the real `ProxySelector`, the
 * server's own `chooseProxy` and its `can-serve` route; the session, the
 * network, the connection and the document are fakes, so nothing is connected
 * to.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { afterEach, beforeEach, mock } from "node:test";
import { ProxySelector } from "../public/components/proxy-selector/proxy-selector.js";
import { openingAudioTrack } from "../public/domain/audio-opening.js";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { NoCapacityError } from "../public/domain/proxy-outcome.js";
import { mediaInfoHintFromFilename } from "../public/domain/release-hints.js";
import { describeFailure, viewerError } from "../public/domain/viewer-failure.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { handleApiProxyClientsCanServePost } from "../routes/api/proxy-clients/can-serve/post.js";
import { contactOf } from "../services/proxy-candidates.js";
import { chooseProxy } from "../services/proxy-choice.js";
import { withPageMembers } from "./fixtures/page-source.js";

const BOUND = { timeout: 5_000 };
const FILM = "a".repeat(40);
const CHOSEN_FILE = 3;
const POSITION = 754;
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

function method(name) {
  const match = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  assert.ok(match, `the page has no ${name}`);
  return source.slice(match.index, source.indexOf("\n  }\n", match.index) + 4);
}
// The method that moves the page to another proxy for the film.
const [, MOVE] = /^  async (#useProxy\w+Film)\(/m.exec(source);
const messagesAt = source.indexOf("  static MESSAGES = {");
const MESSAGES = new Function(`return ${source.slice(source.indexOf("{", messagesAt), source.indexOf("\n  };", messagesAt) + 4)}`)();

const NO_CAPACITY = { description: new NoCapacityError({}).message, canRetry: true };

class HTMLVideoElement { currentTime = 0; paused = true; }

beforeEach(() => { mock.method(console, "warn", () => {}); });
afterEach(() => { mock.restoreAll(); });

/** The members every page here has; the connection is made by the page's own methods. */
const PROXIES = `
  #proxy = null; #transport = null; #transportAcquisition = null; #restrictProxiesTo = null;
  #playbackEpoch = 0; #cancelRequested = false; #refusedProxiesForThisOpen = new Set();
  #anotherProxyMayServe = true; #mediaInfoForOffer = null; #resumeState = null;
  #sourceFlow = null; #sourceFlowRunning = false; #openingFileIndex = null;
  #session = env.session; #proxySelector = env.selector;
  #seekPosition = { reset() {} }; #holds = { end() {}, clear() {}, reset() {} }; #debug() {} #logEvt() {}
  async #ensureLocalNetworkPermission() {}
  setStatus(status) { env.statuses.push(status); }
  #adoptProxy({ proxyId }) {
    if (env.noTransport) return null;
    this.#proxy = { proxyId, isOpen: true, close: () => env.closed.push(proxyId) };
    this.#transport = { id: proxyId };
    return this.#transport;
  }
  // The connection the page took as it opened, before anything was known of the film.
  holding(id) { this.#adoptProxy({ proxyId: id }); }
  // The connection the page makes by its own question.
  connect() { return this.#acquireTransport(); }
  // A transport with no proxy connection of its own to name.
  holdingTransport(id) { this.#transport = { id }; this.#proxy = null; }
  // The connection in hand stops being open and another caller begins to replace it.
  connectAgain() { this.#proxy.isOpen = false; void this.#acquireTransport().catch(() => {}); }
  abandon() { this.#abandonTransportAcquisition(); }
  // The two other places that leave a connection: the move to the proxy that holds the film, and to those that can serve it.
  moveForTheFilm() { return this.${MOVE}(); }
  limitTo(ids) { this.#restrictProxiesToPool(ids); }
  refuse(id) { this.#refusedProxiesForThisOpen.add(id); }
  restrictTo(ids) { this.#restrictProxiesTo = ids; }
  cancel() { this.#cancelRequested = true; this.#playbackEpoch += 1; }
  // What a newer opening does to the page: its own epoch, nothing cancelled.
  replace() { this.#playbackEpoch += 1; this.#cancelRequested = false; }
  offeredFor(mediaInfo) { this.#mediaInfoForOffer = mediaInfo; }
  get refused() { return [...this.#refusedProxiesForThisOpen]; }
  get restriction() { return this.#restrictProxiesTo; }
  get resume() { return this.#resumeState; }
  retry() { this.#onRetryPlayback(); }`;

/**
 * The network and the connection of a page over `env.pool`: the server's
 * question is answered by its own choice, and a WebRTC connection succeeds
 * unless its proxy is unreachable.
 */
function fakeNetwork(env) {
  const candidate = (id) => ({ id, baseUrl: "", metrics: metricsOf(env, id), rttMs: 10, reachable: true,
    sameNetwork: env.sameNetwork.includes(id), holdsThisFilm: env.holders.includes(id) });
  mock.method(globalThis, "fetch", async (_url, options) => {
    const { infoHash, torrent = null, tried = [], onlyIds = null, current = null } = JSON.parse(options.body);
    if (tried.length > 0) {
      env.asked.push({ infoHash, tried });
      env.whileAsked?.();
    }
    const { chosen, move, pool } = chooseProxy(env.pool.map(candidate), { tried: tried.map((one) => one.id), onlyIds, current, torrent });
    const named = env.named ? candidate(env.named) : chosen;
    return { ok: true, status: 200, json: async () => ({ chosen: named && contactOf(named), move, candidates: pool.map(contactOf) }) };
  });
  mock.method(WebRtcProxy.prototype, "connect", async function connect() {
    env.connects += 1;
    if (env.connects > 3 * env.pool.length) throw new Error("a proxy was connected to again and again");
    env.whileConnecting?.(this.proxyId);
    if (env.unreachable.includes(this.proxyId)) throw env.unreached;
  });
  mock.method(WebRtcProxy.prototype, "ping", async () => 10);
  mock.method(WebRtcProxy.prototype, "close", () => {});
}

/**
 * A proxy that has taken the torrent has that much less memory for another, and
 * states so. It is not sent the same torrent twice.
 */
function hold(env, id) {
  const { takes, torrent, held } = env;
  if (!torrent || !takes[id] || held.has(id)) return;
  held.add(id);
  env.takes = { ...takes, [id]: { takesBodyBytes: takes[id].takesBodyBytes - torrent.bodyBytes,
    takesValues: takes[id].takesValues - torrent.values } };
}

/** What a proxy says of its machine: `env.takes[id]` is what it takes of a torrent. */
const metricsOf = (env, id) => ({ cpuLoad: 0.2, memFree: 0.5, ...env.takes[id] });

/**
 * The server's own `can-serve` route over the proxies of `env`. A proxy can
 * serve what a file's name says when it is in `env.namedFor`, and what the file
 * was found to be when it is in `env.describedFor`.
 */
async function canServe(env, body) {
  let status = 200;
  let answer = null;
  const reply = { code(code) { status = code; return reply; }, send(value) { answer = value; return reply; } };
  await handleApiProxyClientsCanServePost({ body }, reply, {
    clientsStore: { listClients: () => env.pool.map((id) => ({ id })) },
    tunnelServer: {
      isConnected: () => true,
      stateOf: (id) => ({ metrics: metricsOf(env, id), holds: [] }),
      requestCanServe: async (id, mediaInfo) => {
        const serves = mediaInfo.height === DESCRIBED.height ? env.describedFor : env.namedFor;
        return { offer: { copy: serves.includes(id) ? [mediaInfo.height] : [], transcode: [] }, rttMs: 10 };
      }
    }
  });
  return { ok: status === 200, status, json: async () => answer };
}

/**
 * A page over `pool`, of which `refusing` refuse every registration.
 *
 * @returns the page and what happened to it.
 */
function pageOver(members, { pool, refusing = [], fails = null, failing = [], unreachable = [], noTransport = false,
  holders = [], sameNetwork = [], takes = {}, torrent = null, cannot = [], namedFor = [], describedFor = [] }) {
  const env = { pool, holders, sameNetwork, takes, torrent, held: new Set(), cannot, namedFor, describedFor, closed: [], registered: [], asked: [], canServe: [], filesAskedOf: [], plansOf: [],
    failures: [], video: new HTMLVideoElement(), statuses: [], statusAtPlan: null, connects: 0, unreachable, noTransport,
    unreached: new Error("ICE failed") };
  env.session = {
    current: { sourceType: "torrent", infoHashHex: FILM, files: [{ index: CHOSEN_FILE, isVideo: true }] },
    async registerSourceOnProxy({ id }) {
      env.registered.push(id);
      if (env.registered.length > 2 * env.pool.length) throw new Error("a proxy was asked again and again");
      env.whileRegistering?.(id);
      if (fails) throw fails;
      if (failing.includes(id)) throw new Error("Proxy source registration failed (500).");
      if (refusing.includes(id)) throw new NoCapacityError({ reason: "memory" });
      hold(env, id);
      return `key-${id}`;
    },
    releaseActiveTranscodeSessions() {}, abortPendingRequests() {}, clear() {}, torrentSize: () => env.torrent,
    openParsedTorrentDetails: () => { env.whileParsing?.(); return { name: "Film", files: [{ index: 0 }, { index: 1 }] }; },
    openMagnetDetails: () => ({}),
    async prepareProxyPlaybackPlan(_fileIndex, { id }) {
      env.plansOf.push(id);
      env.statusAtPlan = env.statuses.at(-1);
      if (env.cannot.includes(id)) return { cannotServe: "no height", mediaInfoForOffer: DESCRIBED, sourceKey: `key-${id}` };
      throw stop();
    }
  };
  env.selector = new ProxySelector();
  fakeNetwork(env);
  const scope = {
    env, HTMLVideoElement, PlaybackTasks, NoCapacityError, viewerError, describeFailure, lastProxyRefusal: () => "",
    Loading: { MESSAGES }, categoryOfTorrent: () => "", getDebugState: () => ({}), window: {}, measureLink: () => {},
    LOADING_EVENTS: { PLAYBACK_FAILED: "failed", FILE_CHOSEN: "chosen", SHOW: "show" }, PLAYER_EVENTS: {},
    location: { search: "" }, readUrlState: () => ({ currentTime: POSITION, magnet: "" }),
    fileOpenState: () => ({}), viewerHasStopped: () => false, mediaInfoHintFromFilename, openingAudioTrack,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    document: { dispatchEvent: (event) => { if (event.type === "failed") env.failures.push(event.detail); } },
    waitTrace: {
      current: null, event() {}, finish() {}, attempt() {}, contextForOperation: () => null, open: () => () => {},
      run: (_name, action) => action(),
      actual: { input() {}, finishInput() {}, finish() {}, source() {}, manualRetry() {} },
      fetch: async (path, options) => { env.canServe.push(path); return canServe(env, JSON.parse(options.body)); }
    }
  };
  const body = `return class {\n${PROXIES}\n${members()}\n}`;
  const Page = new Function(...Object.keys(scope), withPageMembers(source, body))(...Object.values(scope));
  return { page: new Page(), env };
}

/** What a plan found a file to be; its height is not the one its name states. */
const DESCRIBED = { height: 720 };

/** What ends a flow here once it has shown which proxy it goes on with: the page is silent about an abort. */
const stop = () => Object.assign(new Error("the test ends the flow here"), { name: "AbortError" });

// The registration itself.

/** The page reading a torrent with no file chosen yet. */
function registering(options, { openingFile = null } = {}) {
  const built = pageOver(() => `
    #waitingModel = { reset() {} }; #chapters = { clear() {} };
    ${method("#registerTorrent")}
    register() {
      this.#sourceFlow = env.flow;
      this.#sourceFlowRunning = true;
      this.#openingFileIndex = env.openingFile;
      return this.#registerTorrent();
    }`, options);
  built.env.flow = () => {};
  built.env.openingFile = openingFile;
  return built;
}

const tried = (...ids) => ids.map((id) => ({ id, error: "no-capacity" }));

test("a refused torrent is registered with the next proxy, on a new connection", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"] });
  page.offeredFor({ height: 1080 });
  assert.deepEqual(await page.register(), { transport: { id: "b" }, sourceKey: "key-b" });
  assert.deepEqual(env.closed, ["a"]);
  assert.deepEqual(env.asked, [{ infoHash: FILM, tried: tried("a") }]);
  assert.deepEqual(env.canServe, [], "a film known by an earlier one's description is not asked about");
  assert.equal(page.restriction, null);
});

test("a proxy less preferred than one that cannot be connected to is still asked", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b", "c"], holders: ["b"], refusing: ["a"], unreachable: ["b"] });
  page.holding("a");
  assert.deepEqual(await page.register(), { transport: { id: "c" }, sourceKey: "key-c" });
  assert.deepEqual(env.registered, ["a", "c"]);
});

test("after a second refusal the third proxy takes the torrent", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b", "c"], refusing: ["a", "b"] });
  assert.equal((await page.register()).sourceKey, "key-c");
  assert.deepEqual(env.registered, ["a", "b", "c"]);
  assert.deepEqual(env.asked.at(-1).tried, tried("a", "b"));
});

test("a torrent taken at once keeps a restriction set before it", { ...BOUND }, async () => {
  const { page } = registering({ pool: ["a", "b"] });
  page.restrictTo(["b"]);
  assert.equal((await page.register()).sourceKey, "key-b");
  assert.deepEqual(page.restriction, ["b"]);
});

test("when every proxy refuses, each was asked once and Retry reads the torrent again", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a", "b"] });
  await assert.rejects(page.register(), { name: "NoCapacityError" });
  assert.deepEqual(env.registered, ["a", "b"]);
  assert.equal(page.restriction, null);
  assert.deepEqual(page.resume, { restartSource: env.flow });
});

test("the connection to a proxy that refused is closed, also when no other is left", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a", "b"] });
  await assert.rejects(page.register(), { name: "NoCapacityError" });
  assert.deepEqual(env.closed, ["a", "b"]);
});

test("a refusal with a file already chosen leaves no torrent to be read again", { ...BOUND }, async () => {
  const { page } = registering({ pool: ["a"], refusing: ["a"] }, { openingFile: CHOSEN_FILE });
  await assert.rejects(page.register(), { name: "NoCapacityError" });
  assert.equal(page.resume, null);
});

test("a restriction to proxies that can serve a described file stays, and nobody outside it is asked", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b", "c"], refusing: ["a", "b"] });
  page.restrictTo(["a", "b"]);
  await assert.rejects(page.register(), { name: "NoCapacityError" });
  assert.deepEqual([env.registered, page.restriction], [["a", "b"], ["a", "b"]]);
});

test("another failure of a registration is thrown at once and no other proxy is asked for", { ...BOUND }, async () => {
  const failure = new Error("Proxy source registration failed (500).");
  const { page, env } = registering({ pool: ["a", "b"], fails: failure });
  await assert.rejects(page.register(), failure);
  assert.deepEqual([env.registered, env.asked, env.closed], [["a"], [], []]);
});

test("another failure of a registration on the second proxy is thrown as it is", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b", "c"], refusing: ["a"], failing: ["b"] });
  await assert.rejects(page.register(), { message: "Proxy source registration failed (500)." });
  assert.deepEqual([env.registered, page.restriction, page.resume], [["a", "b"], null, null]);
});

test("a proxy that the server gives again after its refusal ends the registration", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a"], refusing: ["a"] });
  env.named = "a";
  await assert.rejects(page.register(), { name: "NoCapacityError" });
  assert.ok(env.registered.length <= 2, env.registered.join());
});

test("a registration with no connection to make says there is no source", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a"], noTransport: true });
  await assert.rejects(page.register(), { message: MESSAGES.noProxyAndNoWebseed });
  assert.deepEqual(env.registered, []);
});

test("an opening cancelled while the next connection is made registers nothing more", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"] });
  env.whileConnecting = (id) => { if (id === "b") page.cancel(); };
  await assert.rejects(page.register(), { name: "AbortError" });
  assert.deepEqual([env.registered, page.restriction, page.resume], [["a"], null, null]);
});

// An opening replaced by a newer one.

/** A newer opening takes the page over and limits it to proxies of its own. */
const replaceBy = (page) => () => { page.replace(); page.restrictTo(["newer"]); };

for (const [when, hook, registered] of [
  ["it connects", "whileConnecting", []],
  ["a proxy refuses its torrent", "whileRegistering", ["a"]],
  ["the server is asked for another proxy", "whileAsked", ["a"]]
]) {
  test(`an opening replaced while ${when} is cancelled and leaves the newer one as it is`, { ...BOUND }, async () => {
    const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"] });
    env[hook] = replaceBy(page);
    await assert.rejects(page.register(), { name: "AbortError" });
    assert.deepEqual([env.registered, page.restriction, page.resume], [registered, ["newer"], null]);
    assert.deepEqual(page.refused, hook === "whileAsked" ? ["a"] : []);
  });
}

test("an opening replaced while the next proxy cannot be connected to is cancelled and shows no refusal", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"], unreachable: ["b"] });
  env.whileConnecting = (id) => { if (id === "b") page.replace(); };
  await assert.rejects(page.register(), { name: "AbortError" });
  assert.equal(page.resume, null);
});

for (const [what, overtake] of [
  ["a newer opening replaced this one", (page) => page.replace()],
  ["a cancel", (page) => page.cancel()]
]) {
  test(`a registration that succeeds after ${what} is cancelled`, { ...BOUND }, async () => {
    const { page, env } = registering({ pool: ["a"] });
    env.whileRegistering = () => overtake(page);
    await assert.rejects(page.register(), { name: "AbortError" });
  });
}

test("a .torrent file taken after a newer opening replaced it leaves the source of the newer one", { ...BOUND }, async (t) => {
  t.mock.method(console, "error", () => {});
  const { page, env } = opening("a .torrent file", { pool: ["a"] });
  env.whileRegistering = () => { page.replace(); page.activeSourceKey = "newer"; };
  await page.start();
  await settled();
  assert.deepEqual([page.activeSourceKey, env.filesAskedOf, env.failures], ["newer", [], []]);
});

// What else may happen to the connection meanwhile.

test("a connection attempt that is abandoned after a refusal ends as cancelled and shows no refusal", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"] });
  env.whileConnecting = (id) => { if (id === "b") page.abandon(); };
  await assert.rejects(page.register(), { name: "AbortError" });
  assert.equal(page.resume, null);
});

test("a proxy that refused a file earlier in this opening is asked to register, and is not named before it refuses the torrent", { ...BOUND }, async () => {
  const { page } = registering({ pool: ["a", "b"] });
  page.refuse("a");
  assert.equal((await page.register()).sourceKey, "key-a");
});

test("a proxy that refused a file earlier and now refuses the torrent is left for the next one", { ...BOUND }, async () => {
  const { page } = registering({ pool: ["a", "b"], refusing: ["a"] });
  page.refuse("a");
  assert.equal((await page.register()).sourceKey, "key-b");
});

test("a refusal over a transport with no proxy to name ends the registration", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"] });
  page.holdingTransport("a");
  await assert.rejects(page.register(), { name: "NoCapacityError" });
  assert.deepEqual(env.registered, ["a"]);
});

test("a connection begun while a refused registration was in flight is not the one the next registration uses", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"] });
  env.whileRegistering = (id) => { if (id === "a") page.connectAgain(); };
  assert.equal((await page.register()).sourceKey, "key-b");
  assert.deepEqual(env.registered, ["a", "b"]);
});

test("the second attempt to connect, over the local network, names the refusers too", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"], sameNetwork: ["b"] });
  page.holding("a");
  let failed = false;
  env.whileConnecting = (id) => {
    if (id === "b" && !failed) { failed = true; throw env.unreached; }
  };
  assert.equal((await page.register()).sourceKey, "key-b");
  assert.deepEqual(env.registered, ["a", "b"]);
});

test("a page that moves to the proxy holding the film registers the torrent there", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], holders: ["b"] });
  page.holding("a");
  await page.moveForTheFilm();
  assert.equal((await page.register()).sourceKey, "key-b");
  assert.deepEqual(env.closed, ["a"]);
});

test("a page limited to the proxies that can serve a file leaves the connection in hand", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"] });
  page.holding("a");
  page.limitTo(["b"]);
  assert.equal((await page.register()).sourceKey, "key-b");
  assert.deepEqual(env.closed, ["a"]);
});

// No other proxy can be connected to.

test("when no other proxy can be connected to after a refusal, the refusal is thrown and Retry reads the torrent again", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"], unreachable: ["b"] });
  await assert.rejects(page.register(), { name: "NoCapacityError" });
  assert.deepEqual([env.registered, page.restriction], [["a"], null]);
  assert.deepEqual(page.resume, { restartSource: env.flow });
});

test("a proxy on the viewer's network that cannot be reached after a refusal shows the refusal", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a", "b"], refusing: ["a"], unreachable: ["b"], sameNetwork: ["b"] });
  page.holding("a");
  await assert.rejects(page.register(), { name: "NoCapacityError" });
  assert.deepEqual(page.resume, { restartSource: env.flow });
});

test("a connection that fails with no refusal before it says there is no source", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a"], unreachable: ["a"] });
  await assert.rejects(page.register(), { code: "NO_PROXY_AVAILABLE" });
  assert.deepEqual([env.asked.map((one) => one.tried.map(({ id }) => id)), page.resume], [[["a"]], null]);
});

test("a proxy on the viewer's network that cannot be reached with no refusal before it fails with its own error", { ...BOUND }, async () => {
  const { page, env } = registering({ pool: ["a"], unreachable: ["a"], sameNetwork: ["a"] });
  await assert.rejects(page.register(), (error) => error === env.unreached);
  assert.equal(page.resume, null);
});

// The two ways a torrent is opened.

const PAYLOAD = { file: new File([], "film.torrent"), torrentBytes: new Uint8Array(1), meta: {} };

/** The page about to open a torrent by the flow `name`. */
function opening(name, options) {
  const built = pageOver(() => `
    #videoElement = env.video; #isProcessing = false; #pendingCurrentTime = null; #pendingFileIndex = null;
    #pendingOriginalWaitStartedAt = null; #currentPlaybackWaitStartedAt = null; #activeSourceKey = "";
    #playbackTasks = new PlaybackTasks(); #frameAction = null; #sourceFlowCycles = 0; #reconnectCycles = 0;
    #waitingModel = { reset() {} }; #hlsPlayer = { clear() {} }; #subtitlePlayback = { clear() {} }; #chapters = { clear() {} };
    #resetSourceState() {} #cancelFrameAction() {} #suspendFrameAttempt() {} #addressedRecord() { return {}; }
    #recordSourceIntent() {} #announceMediaSelection() { return {}; }
    async #askWhatIsInTheTorrent({ id }) { env.filesAskedOf.push(id); env.stopped(); throw env.stop(); }
    start() { return this.#startSourceFlow(env.flow); }
    get activeSourceKey() { return this.#activeSourceKey; }
    set activeSourceKey(key) { this.#activeSourceKey = key; }
    newAttempt(options) { return this.#runPlaybackTask(async () => {}, options); }
    ${["#processPlayback", "#processMagnetPlayback", "#startSourceFlow", "#runSourceFlow", "#runPlaybackTask"].map(method).join("\n")}
    processPlayback(payload) { return this.#processPlayback(payload); }
    processMagnetPlayback() { return this.#processMagnetPlayback("magnet:?xt=urn:btih:${FILM}"); }`, options);
  const { page, env } = built;
  env.stop = stop;
  env.stopped = () => {};
  env.flow = name === "a magnet link" ? () => page.processMagnetPlayback() : () => page.processPlayback(PAYLOAD);
  return built;
}

/** Everything that waits on nothing outside has run. */
const settled = async () => { for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };

for (const name of ["a .torrent file", "a magnet link"]) {
  test(`${name} refused by one proxy has its files asked of the next, with no error shown`, { ...BOUND }, async (t) => {
    t.mock.method(console, "error", () => {});
    const { page, env } = opening(name, { pool: ["a", "b"], refusing: ["a"] });
    await page.start();
    await settled();
    assert.deepEqual([env.filesAskedOf, env.closed, env.failures], [["b"], ["a"], []]);
  });

  test(`${name} refused by the only proxy shows that it has no capacity, and Retry opens it again`, { ...BOUND }, async (t) => {
    t.mock.method(console, "error", () => {});
    const { page, env } = opening(name, { pool: ["a"], refusing: ["a"] });
    await page.start();
    await settled();
    assert.deepEqual(env.failures, [NO_CAPACITY]);
    page.retry();
    await settled();
    assert.deepEqual(env.registered, ["a", "a"]);
  });
}

test("a torrent refused with no other proxy to connect to shows that there is no capacity, and Retry opens it again", { ...BOUND }, async (t) => {
  t.mock.method(console, "error", () => {});
  const { page, env } = opening("a .torrent file", { pool: ["a", "b"], refusing: ["a"], unreachable: ["b"] });
  await page.start();
  await settled();
  assert.deepEqual(env.failures, [NO_CAPACITY]);
  page.retry();
  await settled();
  assert.deepEqual(env.registered, ["a", "a"]);
});

// A restriction to proxies that can serve a described file, and the viewing it was set in.

/** A page whose first film was limited to "b" while it was opened, and was refused by "b". */
async function refusedWhileLimited(t) {
  t.mock.method(console, "error", () => {});
  const built = opening("a .torrent file", { pool: ["a", "b"], refusing: ["b"] });
  const { page, env } = built;
  env.whileParsing = () => { env.whileParsing = null; page.limitTo(["b"]); };
  await page.start();
  await settled();
  assert.deepEqual([env.registered, env.failures], [["b"], [NO_CAPACITY]]);
  return built;
}

for (const [what, again] of [
  ["a second film opened", (page) => page.start()],
  ["Retry", (page) => page.retry()]
]) {
  test(`${what} after a refusal under a restriction is asked of any proxy of the pool`, { ...BOUND }, async (t) => {
    const { page, env } = await refusedWhileLimited(t);
    await again(page);
    await settled();
    assert.deepEqual([env.filesAskedOf, env.failures], [["a"], [NO_CAPACITY]]);
  });
}

test("an attempt after a move to another proxy keeps the restriction", { ...BOUND }, async () => {
  const { page } = opening("a .torrent file", { pool: ["a", "b"] });
  page.restrictTo(["b"]);
  await page.newAttempt({ keepRefusedProxies: true });
  assert.deepEqual(page.restriction, ["b"]);
});

// A chosen file, on a proxy that has not seen the torrent.

/** The page about to open the chosen file. */
function playing(options) {
  const built = pageOver(() => `
    #videoElement = env.video; #activeSourceKey = ""; #pendingOriginalWaitStartedAt = null; #pendingCurrentTime = null;
    #currentPlaybackWaitStartedAt = null; #playlistChoiceEnd = null; #frameAction = null; #navigatingHistory = false;
    #mediaSelection = null; #coldStart = null; #coldStartStages = null; #audioMetadataRefreshSeq = 0;
    #playbackTasks = new PlaybackTasks(); #waitingModel = { reset() {} }; #hlsPlayer = { clear() {} }; #subtitlePlayback = { clear() {} }; #chapters = { clear() {} };
    #beginFrameAction() {} #renewFrameAttempt() {} #cancelFrameAction() {} #suspendFrameAttempt() {} #writePlaybackState() {}
    #currentMagnetUri() { return ""; } async #preferProxyFromFilename() {}
    #startTorrentStatsPoll() { return () => {}; } #warmSourceInBackground() {}
    #resumePositionFor() { return { position: ${POSITION} }; }
    ${["#playVideoFile", "#runPlaybackTask"].map(method).join("\n")}
    play() { return this.#runPlaybackTask(() => this.#playVideoFile(${CHOSEN_FILE})); }`, options);
  return built;
}

test("a chosen file refused by a proxy is registered and planned on the next one", { ...BOUND }, async (t) => {
  t.mock.method(console, "error", () => {});
  const { page, env } = playing({ pool: ["a", "b"], refusing: ["a"] });
  await page.play();
  await settled();
  assert.deepEqual([env.registered, env.plansOf, env.failures], [["a", "b"], ["b"], []]);
});

test("a chosen file refused by every proxy offers Retry of that file at its position", { ...BOUND }, async (t) => {
  t.mock.method(console, "error", () => {});
  const { page, env } = playing({ pool: ["a"], refusing: ["a"] });
  await page.play();
  await settled();
  assert.deepEqual(env.failures, [{ description: MESSAGES.proxyCannotKeepUp, canRetry: true }]);
  assert.deepEqual(page.resume, { fileIndex: CHOSEN_FILE, positionSeconds: POSITION, sessionCurrent: env.session.current });
});

test("after a registration that moved, the status says the metadata is fetched and not that a proxy is connected to", { ...BOUND }, async (t) => {
  t.mock.method(console, "error", () => {});
  const { page, env } = playing({ pool: ["a", "b"], refusing: ["a"] });
  await page.play();
  await settled();
  assert.equal(env.statuses.filter((status) => status === MESSAGES.connectingToProxy).length, 2);
  assert.equal(env.statusAtPlan, MESSAGES.fetchingMetadata);
});

// A chosen file whose name says what picture it holds.

/** The page about to open a file named by its picture, asking the server what the name says. */
function playingNamed(options) {
  const built = pageOver(() => `
    #videoElement = env.video; #activeSourceKey = ""; #pendingOriginalWaitStartedAt = null; #pendingCurrentTime = null;
    #currentPlaybackWaitStartedAt = null; #playlistChoiceEnd = null; #frameAction = null; #navigatingHistory = false;
    #mediaSelection = null; #coldStart = null; #coldStartStages = null; #audioMetadataRefreshSeq = 0;
    #playbackTasks = new PlaybackTasks(); #waitingModel = { reset() {} }; #hlsPlayer = { clear() {} };
    #subtitlePlayback = { clear() {}, setPlan() {} }; #chapters = { clear() {}, select() {} };
    #beginFrameAction() {} #renewFrameAttempt() {} #cancelFrameAction() {} #suspendFrameAttempt() {} #writePlaybackState() {}
    #currentMagnetUri() { return ""; }
    #startTorrentStatsPoll() { return () => {}; } #warmSourceInBackground() {}
    #announceFingerprint() {} #announceContainerMetadata() {} #refreshFrameEndpoint() {} #startSubtitlesForVideo() {}
    #applyRememberedAudioTrack() {} async #predictCodecSupport() { return {}; }
    #resumePositionFor() { return { position: ${POSITION} }; }
    ${["#playVideoFile", "#runPlaybackTask", "#preferProxyFromFilename", "#proxiesThatCanServe"].map(method).join("\n")}
    play() { return this.#runPlaybackTask(() => this.#playVideoFile(${CHOSEN_FILE})); }
    register() { return this.#registerTorrent(); }
    // The opening a move to another proxy makes: the refusers and the limit of this viewing stay.
    playAfterMove() { return this.#runPlaybackTask(() => this.#playVideoFile(${CHOSEN_FILE}), { keepRefusedProxies: true }); }`, options);
  built.env.session.current.files[0].name = "Film.1080p.mkv";
  return built;
}

test("the name of a file does not take the page back to the proxy it left for want of memory",
  { ...BOUND }, async (t) => {
    t.mock.method(console, "error", () => {});
    const { page, env } = playingNamed({
      pool: ["a", "b"], refusing: ["a"], namedFor: ["a"],
      torrent: { bodyBytes: 2000, values: 10 },
      takes: { a: { takesBodyBytes: 1000, takesValues: 100 }, b: { takesBodyBytes: 4000, takesValues: 100 } }
    });
    page.holding("a");
    await page.moveForTheFilm();
    await page.connect();
    await page.play();
    await settled();
    assert.deepEqual([env.registered, env.plansOf, env.failures], [["b"], ["b"], []]);
  });

test("the name of a file leaves the page with the proxy that holds the torrent, whatever memory that one has left",
  { ...BOUND }, async (t) => {
    t.mock.method(console, "error", () => {});
    const { page, env } = playingNamed({
      pool: ["a", "b"], namedFor: ["a", "b"], torrent: { bodyBytes: 2000, values: 10 },
      takes: { a: { takesBodyBytes: 3000, takesValues: 100 }, b: { takesBodyBytes: 4000, takesValues: 100 } }
    });
    page.holding("a");
    await page.register();
    await page.play();
    await settled();
    assert.deepEqual([env.closed, env.plansOf, env.failures, page.restriction], [[], ["a"], [], null]);
  });

