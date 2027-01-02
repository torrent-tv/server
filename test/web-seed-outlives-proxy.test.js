/**
 * @file A film that plays from its web seed when the connection to the proxy is lost (torrent-tv/meta#574, stage 7): the picture goes
 * on, the page connects again behind it, and a proxy that comes serves what needs one. A film the proxy serves is recovered as
 * before. The whole page over fakes of the browser, the server and a proxy. No socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { WAITING_EVENTS } from "../public/shared/events.js";
import { pageFacts } from "../public/shared/page-facts.js";
import { ReadersPage } from "./fixtures/page-readers.js";
import { candidateOf } from "./fixtures/page-socket.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";

const BOUND = { timeout: 20_000 };
const START = /^POST \/api\/transcode-sessions$/;
const LOST = "Connection to the video source was lost. Press Retry to continue from where you were.";
const NO_SOURCE = "No video source is available right now. Try again later.";
const PLAYER_STOPPED = "The video player stopped and can't continue. Press Retry to start it again from where you were.";
const startedOf = (process) => process.asked(START).map(({ body }) => JSON.parse(body).fileIndex);
const isNear = (seconds, place) => Math.abs(seconds - place) <= 2;
const isFromSeed = (page) => page.viewing.video.src.startsWith("https://seed.invalid/");
const plays = (page, fileIndex, withinMs) => page.viewing.until(() => pageFacts().get("activeFile") === fileIndex && page.viewing.state === "ADVANCING" &&
  page.viewing.video.readyState >= 2, `file ${fileIndex} plays`, withinMs);
const PLAYS_ON = /the film plays on from its web seed; connecting in the background/;
const connections = ({ viewing: { network } }) => [network.open("media").length, network.open("control").length];

/** File 2 has played from its web seed for 20 s, and the page is connected to a proxy. */
async function playedFromSeed(t) {
  const page = await ReadersPage.load(t);
  await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
  await plays(page, 2);
  await page.viewing.pass(20_000);
  assert.deepEqual([isFromSeed(page), connections(page)], [true, [1, 1]]);
  return page;
}

/** What the viewer sees of the film from now on: a stop of the element, a state, an overlay or an error. */
function watched(page) {
  const { video, states, shown } = page.viewing;
  const seen = [];
  for (const name of ["pause", "waiting", "emptied", "seeking", "error"]) video.addEventListener(name, () => { seen.push(name); });
  const [state, screen] = [states.length, shown.length];
  return () => [seen, states.slice(state), shown.slice(screen)];
}
const NOTHING = [[], [], []];

// --- the film goes on -------------------------------------------------------------------------------------------------

test("a film from its web seed plays on when the connection is lost and no proxy comes", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const { video } = page.viewing;
  const [place, src] = [video.currentTime, video.src];
  const seen = watched(page);
  await page.viewing.lose();
  assert.deepEqual(connections(page), [0, 0], "the dead connection is let go");
  await page.viewing.pass(400_000);
  assert.deepEqual(seen(), NOTHING);
  assert.ok(isNear(video.currentTime, place + 400), `at ${video.currentTime} s, expected ${place + 400} s`);
  assert.deepEqual([video.src, page.viewing.state, page.shown.current, page.shown.highlighted], [src, "ADVANCING", [2], [2]]);
});

/** The release has the files 0 and 1. */
async function openFirstFile(page) {
  const { film } = page.process;
  page.process.film = { ...film, files: film.files.map((file, index) => ({ ...file, fileIndex: index })) };
  await page.viewing.openFromAddress({ fileIndexes: [0, 1] });
}

for (const [which, [file, open]] of Object.entries({
  "the first file of a release": [0, openFirstFile],
  "a file from an http address": [2, ({ viewing }) => viewing.openFromAddress({ address: "http://seed.invalid/film.mp4" })]
})) {
  test(`${which} plays on from its web seed when the connection is lost`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    await open(page);
    await plays(page, file);
    await page.viewing.pass(5_000);
    const place = page.viewing.video.currentTime;
    const seen = watched(page);
    await page.viewing.lose();
    await page.viewing.pass(150_000);
    assert.deepEqual(seen(), NOTHING);
    assert.ok(isNear(page.viewing.video.currentTime, place + 150), `at ${page.viewing.video.currentTime} s`);
  });
}

test("the log says once for each loss that the film plays on from its web seed", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  await page.viewing.lose(new ProxyProcess());
  await page.viewing.pass(5_000);
  assert.equal(page.viewing.linesOf(PLAYS_ON).length, 1);
  await page.viewing.lose();
  assert.equal(page.viewing.linesOf(PLAYS_ON).length, 2);
});

test("a proxy that is there again is connected behind the film, once and with nothing pressed", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const seen = watched(page);
  const { network, video } = page.viewing;
  const place = video.currentTime;
  await page.viewing.lose();
  await page.viewing.pass(30_000);
  network.arrive(new ProxyProcess());
  await page.viewing.pass(5_000);
  assert.deepEqual([connections(page), seen()], [[1, 1], NOTHING]);
  await page.viewing.lose(new ProxyProcess());
  await page.viewing.pass(5_000);
  assert.deepEqual([connections(page), seen()], [[1, 1], NOTHING], "after a second loss too");
  assert.ok(isNear(video.currentTime, place + 40), `at ${video.currentTime} s, expected ${place + 40} s`);
});

test("a film from its web seed that is paused when the connection is lost stays paused, and plays on when the viewer says so", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  await page.viewing.pauseByViewer();
  assert.equal(page.viewing.state, "PAUSED");
  const { video } = page.viewing;
  const place = video.currentTime;
  const seen = watched(page);
  await page.viewing.lose();
  await page.viewing.pass(150_000);
  assert.deepEqual([seen(), video.paused, video.currentTime], [NOTHING, true, place]);
  await page.viewing.resumeByViewer();
  await page.viewing.pass(5_000);
  assert.deepEqual([page.viewing.state, video.paused, isFromSeed(page), page.viewing.errors], ["ADVANCING", false, true, []]);
  assert.ok(isNear(video.currentTime, place + 5), `at ${video.currentTime} s`);
});

// --- what needs a proxy ------------------------------------------------------------------------------------------------

test("a file that needs a proxy, chosen while the page connects again, plays over that connection once the proxy is there", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const { network, video } = page.viewing;
  await page.viewing.lose();
  await page.viewing.pass(30_000);
  assert.equal(page.viewing.state, "ADVANCING");
  const offers = network.offeredTo.length;
  video.refusesAddresses = true;
  page.click(3);
  await page.viewing.pass(20_000);
  assert.deepEqual([page.viewing.state, page.viewing.errors], ["OPENING", []]);
  const next = new ProxyProcess();
  network.arrive(next);
  await plays(page, 3);
  await page.viewing.pass(5_000);
  assert.deepEqual([startedOf(next), page.viewing.errors, page.shown.current], [[3], [], [3]]);
  assert.deepEqual([connections(page), network.offeredTo.length - offers], [[1, 1], 2], "one media and one control connection");
});

test("a file that needs a proxy, still opening after a film from its web seed when the connection is lost, plays over the next proxy", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  page.viewing.video.refusesAddresses = true;
  page.process.hold(START);
  page.click(3);
  await page.viewing.until(() => startedOf(page.process).length > 0, "the proxy is asked for file 3");
  assert.equal(page.viewing.state, "OPENING");
  const next = new ProxyProcess();
  await page.viewing.lose(next);
  await plays(page, 3);
  assert.deepEqual([startedOf(next), page.viewing.errors, page.viewing.linesOf(PLAYS_ON)], [[3], [], []]);
});

test("a file that needs a proxy, chosen after the page has connected again, plays over that connection", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const { network, video } = page.viewing;
  const next = new ProxyProcess();
  await page.viewing.lose(next);
  await page.viewing.pass(5_000);
  assert.deepEqual([page.viewing.states.at(-1), connections(page)], ["ADVANCING", [1, 1]]);
  const offers = network.offeredTo.length;
  video.refusesAddresses = true;
  page.click(3);
  await plays(page, 3);
  assert.deepEqual([startedOf(next), network.offeredTo.length - offers, page.viewing.errors], [[3], 0, []]);
});

test("a file that needs a proxy plays when it is chosen after a proxy came 300 s after the loss", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const seen = watched(page);
  await page.viewing.lose();
  await page.viewing.pass(300_000);
  const next = new ProxyProcess();
  page.viewing.network.arrive(next);
  await page.viewing.pass(5_000);
  assert.deepEqual(seen(), NOTHING);
  page.viewing.video.refusesAddresses = true;
  page.click(3);
  await plays(page, 3);
  assert.deepEqual([startedOf(next), page.viewing.errors, connections(page)], [[3], [], [1, 1]]);
});

test("a file that needs a proxy, chosen while none comes, ends in the text for no source with Retry", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  await page.viewing.lose();
  await page.viewing.pass(30_000);
  assert.equal(page.viewing.state, "ADVANCING");
  page.viewing.video.refusesAddresses = true;
  page.click(3);
  await page.viewing.until(() => page.viewing.state === "ERROR", "the error", 245_000);
  assert.deepEqual([page.viewing.errors, page.viewing.isRetryOffered], [[NO_SOURCE], true]);
});

test("a web seed that fails after the loss says that the player stopped, and Retry plays the film over a proxy from where it was", BOUND, async (t) => {
  const page = await playedFromSeed(t);
  const { video, network } = page.viewing;
  await page.viewing.lose();
  await page.viewing.pass(10_000);
  const place = video.currentTime;
  await page.viewing.failMedia();
  assert.deepEqual([page.viewing.state, page.viewing.errors, page.viewing.isRetryOffered], ["ERROR", [PLAYER_STOPPED], true]);
  video.refusesAddresses = true;
  const next = new ProxyProcess();
  network.arrive(next);
  await page.viewing.retry();
  await plays(page, 2);
  assert.ok(isNear(video.currentTime, place), `plays at ${video.currentTime} s, failed at ${place} s`);
  assert.deepEqual([startedOf(next), page.viewing.errors.length, connections(page)], [[2], 1, [1, 1]]);
});

// --- a film the proxy serves is recovered as before --------------------------------------------------------------------

/** The film of the same torrent that the proxy plays, because the browser cannot play it from the address. */
const SERVED = {
  "whose web seed the browser cannot play": async (page) => {
    page.viewing.video.refusesAddresses = true;
    await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
    await plays(page, 2);
    return 2;
  },
  "chosen after one that played from its web seed": async (page) => {
    await page.viewing.openFromAddress({ fileIndexes: [2, 3] });
    await plays(page, 2);
    page.viewing.video.refusesAddresses = true;
    page.click(3);
    await plays(page, 3);
    return 3;
  }
};

for (const [which, open] of Object.entries(SERVED)) {
  test(`a film ${which} is reconnected: it plays on over the next proxy, and without one the connection is lost, with Retry`, BOUND, async (t) => {
    const page = await ReadersPage.load(t);
    const file = await open(page);
    await page.viewing.pass(10_000);
    assert.equal(isFromSeed(page), false);
    const next = new ProxyProcess();
    const place = page.viewing.video.currentTime;
    await page.viewing.lose(next);
    await page.viewing.pass(20_000);
    assert.deepEqual([page.viewing.state, page.viewing.errors, startedOf(next)], ["ADVANCING", [], [file]]);
    assert.deepEqual(page.viewing.linesOf(PLAYS_ON), []);
    assert.ok(page.viewing.video.currentTime > place + 5, "the film plays on");
    await page.viewing.lose();
    await page.viewing.until(() => page.viewing.state === "ERROR", "the reconnects give up", 200_000);
    assert.deepEqual([page.viewing.errors, page.viewing.isRetryOffered], [[LOST], true]);
  });
}

test("a film that plays from its web seed after one the proxy served plays on when the connection is lost", BOUND, async (t) => {
  const page = await ReadersPage.load(t);
  await SERVED["whose web seed the browser cannot play"](page);
  page.viewing.video.refusesAddresses = false;
  page.click(3);
  await plays(page, 3);
  await page.viewing.pass(5_000);
  assert.equal(isFromSeed(page), true);
  const seen = watched(page);
  await page.viewing.lose();
  await page.viewing.pass(150_000);
  assert.deepEqual(seen(), NOTHING);
});

// --- the film is still opening (torrent-tv/meta#622) ---------------------------------------------------------------------

const OPEN_AT = 100; // The requested position used in file-chosen-after-loss.test.js.
const NO_PROXY_MS = 400_000; // AC 1.
const PROXY_ARRIVAL_MS = 30_000; // AC 2.
const OPENING_TOLERANCE_MS = 5_000; // The first picture of the seed in the issue's fixture.

/** The selected address is attached, but the web seed has given no media bytes yet. */
async function openingFromSeed(t, options) {
  const page = await ReadersPage.load(t, options);
  const { video } = page.viewing;
  video.withholdsFile = true;
  await page.viewing.openFromAddress({ currentTime: OPEN_AT, fileIndexes: [2, 3] });
  await page.viewing.until(() => connections(page).every((count) => count === 1), "the opening has a proxy to lose");
  assert.deepEqual([page.viewing.state, isFromSeed(page), video.readyState], ["OPENING", true, 0]);
  return page;
}

function recoveryScreens(viewing, from) {
  return viewing.shown.slice(from).filter(({ kind, text }) =>
    kind === "error screen" || (kind === "overlay" && text === viewing.messages.reconnecting));
}

/** Leaves the probes for one file in the test's hands, including a reply to a retired probe. */
function holdSeedProbes(t, matchesFile) {
  const fetch = globalThis.fetch;
  const probes = [];
  let failed = false;
  let requests = 0;
  const answer = (status) => new Response(null, { status, headers: { "accept-ranges": "bytes" } });
  /* test-double: {"collaborator":"The selected file's web-seed HEAD response from the page fixture's fetch","reason":"unreachable-fault","evidence":"ViewingPage answers web-seed URLs immediately with a successful response and offers no way to hold or fail that probe","preserves":"Real request creation and response handling in probeWebSeed, and the fixture's original fetch behavior for every other request"} */
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (options?.method !== "HEAD" || !matchesFile(String(url))) return fetch(url, options);
    requests += 1;
    if (failed) return Promise.resolve(answer(503));
    const { promise, resolve } = Promise.withResolvers();
    probes.push((status = 200) => resolve(answer(status)));
    return promise;
  });
  return {
    probes,
    get requests() { return requests; },
    fail: () => { failed = true; probes.forEach((reply) => { reply(503); }); }
  };
}

async function openingBeforeSeedProbe(t, options) {
  const page = await ReadersPage.load(t, options);
  const seed = holdSeedProbes(t, (url) => url.startsWith("https://seed.invalid/"));
  await page.viewing.openFromAddress({ currentTime: OPEN_AT });
  await page.viewing.until(() => seed.probes.length === 1 && connections(page).every((count) => count === 1),
    "the seed probe and the connection to lose");
  assert.deepEqual([page.viewing.state, isFromSeed(page)], ["OPENING", false]);
  return { page, seed };
}

test("the attached web seed opens the film through proxy loss and gives the picture at the requested position",
  BOUND, async (t) => {
    const page = await openingFromSeed(t);
    const { video, shown } = page.viewing;
    const src = video.src;
    const screen = shown.length;
    const lostAt = Date.now();
    const emptied = t.mock.fn();
    video.addEventListener("emptied", emptied);
    await page.viewing.lose();
    video.giveFile();
    await plays(page, 2, OPENING_TOLERANCE_MS);
    assert.ok(isNear(video.currentTime, OPEN_AT), `at ${video.currentTime} s, expected ${OPEN_AT} s`);
    await page.viewing.pass(NO_PROXY_MS - (Date.now() - lostAt));
    assert.deepEqual([recoveryScreens(page.viewing, screen), connections(page), video.src, page.viewing.state, emptied.mock.callCount()],
      [[], [0, 0], src, "ADVANCING", 0]);
    assert.ok(video.currentTime >= OPEN_AT + (NO_PROXY_MS - OPENING_TOLERANCE_MS) / 1_000);
  });

test("the next file starts from its seed when the proxy is lost during its probe with the previous address still attached",
  BOUND, async (t) => {
    const page = await playedFromSeed(t);
    const { video, shown } = page.viewing;
    const previous = video.src;
    const { probes } = holdSeedProbes(t, (url) => url !== previous && url.startsWith("https://seed.invalid/"));
    page.click(3);
    await page.viewing.until(() => probes.length === 1, "the next file's first seed probe");
    assert.deepEqual([page.viewing.state, video.src], ["OPENING", previous]);
    const screen = shown.length;
    await page.viewing.lose();
    await page.viewing.until(() => probes.length === 2, "a new seed probe without a proxy", OPENING_TOLERANCE_MS);
    probes[1]();
    await plays(page, 3, OPENING_TOLERANCE_MS);
    const newAddress = video.src;
    assert.ok(isFromSeed(page) && newAddress !== previous);
    const position = video.currentTime;
    let reloads = 0;
    video.addEventListener("emptied", () => { reloads += 1; });
    probes[0]();
    await page.viewing.pass(0);
    assert.equal(reloads, 0, "a successful reply to the retired probe does not reload the same URL");
    assert.deepEqual([recoveryScreens(page.viewing, screen), connections(page), video.src, page.viewing.state, video.currentTime],
      [[], [0, 0], newAddress, "ADVANCING", position]);
  });

test("the local network permission action appears only after the web seed needs the proxy",
  BOUND, async (t) => {
    const original = new ProxyProcess();
    const next = Object.assign(new ProxyProcess({ id: "local-proxy" }), { sameNetwork: true });
    const page = await openingFromSeed(t, { process: original, pool: [original] });
    const { viewing } = page;
    const { network, loadingAction, messages } = viewing;
    let permission = "denied";
    const permissions = Object.getOwnPropertyDescriptor(navigator, "permissions");
    // test-double: {"collaborator":"Chromium Permissions API","reason":"unavailable-dependency","evidence":"ViewingPage runs in Node without Chromium or navigator.permissions","preserves":"The real permission query receives a state that changes only when the viewer changes site settings"}
    Object.defineProperty(navigator, "permissions", {
      configurable: true, value: { query: async () => ({ state: permission }) }
    });
    t.after(() => {
      if (permissions) Object.defineProperty(navigator, "permissions", permissions);
      else delete navigator.permissions;
    });
    const privateCandidate = candidateOf("candidate:2 1 udp 1 192.168.10.20 4001 typ host");
    // The local candidate is the same shape as the one in opening-trace-observation.test.js.
    const answer = network.WebSocket.prototype.answers;
    /* test-double: {"collaborator":"The fake server's signalling answer in Network","reason":"unreachable-fault","evidence":"Network always answers with no candidates and cannot present a private-only route","preserves":"The existing fake socket and stores deliver a real signalling answer with one private candidate"} */
    t.mock.method(network.WebSocket.prototype, "answers", function (sdp, _candidates, offerId) {
      answer.call(this, sdp, [privateCandidate], offerId);
    });
    const receive = next.receive.bind(next);
    /* test-double: {"collaborator":"The local ProxyProcess liveness response","reason":"unreachable-fault","evidence":"ProxyProcess always echoes link.ping and exposes no way to suppress one type of event","preserves":"The fake proxy processes all other messages and the real page times out waiting for the echo while permission is denied"} */
    t.mock.method(next, "receive", (channel, raw) => {
      if (permission === "denied" && typeof raw === "string" && JSON.parse(raw).type.endsWith("link.ping")) return;
      receive(channel, raw);
    });
    const status = [];
    document.addEventListener(WAITING_EVENTS.STEP, ({ detail }) => { status.push(detail.value); });
    const peerCount = network.peers.length;
    viewing.pool = [next];
    await viewing.lose();
    await viewing.until(() => network.peers.slice(peerCount).some(({ closed }) => closed),
      "the background public connection fails its liveness check");
    await viewing.pass(0);
    assert.ok(viewing.linesOf(/remote local candidate skipped/).length > 0, "the failed public attempt saw a private candidate");
    assert.deepEqual([status.filter((text) => [messages.lanPermissionExplainer, messages.lanPermissionDenied].includes(text)),
      loadingAction.hidden, viewing.state], [[], true, "OPENING"]);

    await viewing.failMedia();
    await viewing.until(() => !loadingAction.hidden, "the failed seed now needs the local-network permission");
    assert.equal(loadingAction.textContent, "Check again");
    assert.ok(status.includes(messages.lanPermissionDenied));
    permission = "granted";
    loadingAction.dispatchEvent(new Event("click"));
    await plays(page, 2);
    assert.deepEqual([startedOf(next), viewing.errors], [[2], []]);
  });

test("the proxy that comes during a web-seed opening connects once per channel without opening the film",
  BOUND, async (t) => {
    const page = await openingFromSeed(t);
    const { network, shown, video } = page.viewing;
    const src = video.src;
    const screen = shown.length;
    const offers = network.offeredTo.length;
    network.process = null;
    network.loseControl();
    await page.viewing.pass(PROXY_ARRIVAL_MS);
    const next = new ProxyProcess();
    network.arrive(next);
    await page.viewing.until(() => connections(page).every((count) => count === 1), "one media and one control association");
    assert.deepEqual([page.viewing.state, video.src, video.readyState], ["OPENING", src, 0]);
    video.giveFile();
    await plays(page, 2, OPENING_TOLERANCE_MS);
    assert.deepEqual([recoveryScreens(page.viewing, screen), connections(page), network.offeredTo.length - offers, next.asked(START)],
      [[], [1, 1], 2, []]);
  });

for (const [failure, fail] of [
  ["decode error", (viewing) => viewing.failMedia()],
  ["network error", async (viewing) => {
    // Code 2 is the retryable connection error consumed by waitForMediaReady.
    const { video } = viewing;
    video.error = { code: 2, message: "Media connection failed" };
    video.dispatchEvent(new Event("error"));
    video.error = null;
    await viewing.pass(0);
  }]
]) {
  test(`a proxy that arrives after the attached web seed's ${failure} opens the requested file`,
    BOUND, async (t) => {
      const page = await openingFromSeed(t);
      const { network, video } = page.viewing;
      await page.viewing.lose();
      await fail(page.viewing);
      const next = new ProxyProcess();
      network.arrive(next);
      await plays(page, 2);
      assert.ok(isNear(video.currentTime, OPEN_AT), `at ${video.currentTime} s, expected ${OPEN_AT} s`);
      assert.deepEqual([isFromSeed(page), page.viewing.errors, startedOf(next), connections(page)], [false, [], [2], [1, 1]]);
    });
}

test("a failed seed probe with no proxy shows no source and Retry opens the requested file over a proxy",
  BOUND, async (t) => {
    const { page, seed } = await openingBeforeSeedProbe(t);
    const { network, video } = page.viewing;
    await page.viewing.lose();
    seed.fail();
    await page.viewing.until(() => page.viewing.state === "ERROR", "the opening runs out of sources", NO_PROXY_MS);
    assert.deepEqual([page.viewing.errors, page.viewing.isRetryOffered], [[NO_SOURCE], true]);
    const next = new ProxyProcess();
    network.arrive(next);
    await page.viewing.retry();
    await plays(page, 2);
    assert.ok(isNear(video.currentTime, OPEN_AT), `at ${video.currentTime} s, expected ${OPEN_AT} s`);
    assert.deepEqual([isFromSeed(page), page.viewing.errors, startedOf(next), connections(page)],
      [false, [NO_SOURCE], [2], [1, 1]]);
  });

for (const saturated of ["proxy pool", "signalling server"]) {
  test(`a failed seed probe with a full ${saturated} shows no source and Retry opens the requested file`,
    BOUND, async (t) => {
      const original = new ProxyProcess();
      const { page, seed } = await openingBeforeSeedProbe(t, { process: original, pool: [original] });
      const { viewing } = page;
      const { network, video } = viewing;
      const replacement = new ProxyProcess({ id: "replacement-proxy" });
      replacement.isFull = saturated === "proxy pool";
      network.isServerFull = saturated === "signalling server";
      viewing.pool = [replacement];
      await viewing.lose();
      await viewing.until(() => seed.probes.length === 2, "the restarted seed probe");
      seed.fail();
      await viewing.until(() => viewing.state === "ERROR", "the error for an opening without a source");
      assert.ok(network.offeredTo.includes(replacement.id), "the saturated path rejected a connection offer");
      assert.deepEqual([viewing.errors, viewing.isRetryOffered], [[NO_SOURCE], true]);

      replacement.isFull = false;
      network.isServerFull = false;
      await viewing.retry();
      await plays(page, 2);
      assert.ok(isNear(video.currentTime, OPEN_AT), `at ${video.currentTime} s, expected ${OPEN_AT} s`);
      assert.deepEqual([startedOf(replacement), isFromSeed(page), viewing.errors], [[2], false, [NO_SOURCE]]);
    });
}

for (const [phase, request] of [["source registration", /^POST \/api\/sources$/], ["transcode startup", START]]) {
  test(`a second proxy loss during ${phase} opens over the next proxy while the seed still fails`,
    BOUND, async (t) => {
      const { page, seed } = await openingBeforeSeedProbe(t);
      const { viewing } = page;
      const first = new ProxyProcess();
      first.hold(request);
      await viewing.lose(first);
      await viewing.until(() => seed.probes.length === 2, "the restarted seed probe");
      seed.fail();
      await viewing.until(() => first.held.length === 1, `the replacement proxy holds ${phase}`);
      assert.deepEqual([viewing.state, connections(page), first.asked(request).length], ["OPENING", [1, 1], 1]);
      const probesBeforeLoss = seed.requests;
      const second = new ProxyProcess();
      await viewing.lose(second);
      await viewing.until(() => startedOf(second).length > 0 || viewing.state === "ERROR",
        "the next proxy starts playback or the opening fails");
      assert.equal(seed.requests, probesBeforeLoss, "recovery must keep using the proxy after the seed has failed");
      await plays(page, 2);
      assert.ok(isNear(viewing.video.currentTime, OPEN_AT), `at ${viewing.video.currentTime} s, expected ${OPEN_AT} s`);
      assert.deepEqual([isFromSeed(page), startedOf(second), viewing.errors, connections(page)], [false, [2], [], [1, 1]]);
    });
}
