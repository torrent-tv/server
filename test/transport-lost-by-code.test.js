/**
 * @file What the page takes for a lost connection, and for a file the browser cannot play, while it opens a file
 * (torrent-tv/meta#574, AC 6): never a text, which an answer of the proxy can also carry. The whole page runs, over fakes of the
 * browser, the server and the proxies. No socket, no torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { VIEWER_FAILURE_MESSAGES } from "../public/domain/viewer-failure.js";
import { problemAnswer } from "./fixtures/problems.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const PAGE_BOUND = { timeout: 20_000 };
/** Longer than an attempt at the control connection may take (`CONNECT_TIMEOUT_MS` of `control-connection.js`, 30 s). */
const CONTROL_ATTEMPT_MS = 31_000;
/** Longer than the page's three reconnects, whose questions for a proxy the server holds for 60 s each. */
const RECONNECTS_MS = 400_000;
const PLAN = /^POST \/api\/playback-plan$/;
const PROGRESS = /^GET .*\/progress$/;
const REGISTRATION = /^POST \/api\/sources$/;
const OFFERS_RETRY = /connection lost, offering Retry/;
/** Details of a refusal in the words of the page's own transport. */
const DETAILS = ["the file could not be read: the channel closed.", "Data channel is not open.", "Proxy connection lost."];
const NAMED_FILES = [{ fileIndex: 2, name: "Film.1080p.mkv", kind: "video", length: 1e9 }];

const named = (id) => {
  const proxy = new ProxyProcess({ id });
  proxy.film.files = NAMED_FILES;
  return proxy;
};

/**
 * The page over a film whose file name states a resolution. For it the server names the second proxy, so the chosen file is
 * registered over a new connection, after the first proxy has read the torrent.
 */
async function pageOfTwo(t) {
  const [first, second] = [named(), named("second-proxy")];
  const page = await ViewingPage.load(t, first);
  Object.defineProperty(page, "pool", { get: () => (page.canServeAsked.length > 0 ? [second] : [first]) });
  return { page, second };
}

/** What happens to the connection as the page makes this request over it; `isThere` says from when. */
function asItAsks(t, path, happens, isThere = () => true) {
  const { fetch } = ProxyTransport.prototype;
  t.mock.method(ProxyTransport.prototype, "fetch", function (asked, options) {
    return (asked === path && isThere() ? happens() : undefined) ?? fetch.call(this, asked, options);
  });
}

/** Ends of a connection, as `[what, (page) => the answer in place of the transport's own, if any]`. */
const ENDS = [
  // The channel takes no more and has not said that it closed.
  ["is closing", (page) => { page.network.open("media").at(-1).readyState = "closing"; }],
  ["is lost", () => Promise.reject(Object.assign(new Error("the connection of this request ended"), { code: "TRANSPORT_LOST" }))]
];

async function untilItEnds(page) {
  await page.until(() => page.errors.length > 0 || page.state === "ADVANCING", "the opening ends", 60_000);
}

async function untilFailed(page) {
  await page.until(() => page.errors.length > 0, "the page says that it failed", 60_000);
}

function assertRefused(page) {
  assert.equal(page.errors.at(-1), VIEWER_FAILURE_MESSAGES.final);
  assert.equal(page.isRetryOffered, false);
}

function assertLost(page) {
  assert.equal(page.errors.at(-1), page.messages.connectionLost);
  assert.equal(page.isRetryOffered, true);
}

for (const detail of DETAILS) {
  test(`a plan refused with "${detail}" shows that the video cannot be played, without Retry`, PAGE_BOUND, async (t) => {
    const proxy = new ProxyProcess();
    proxy.answerWith(PLAN, () => problemAnswer(500, null, { detail, canRetry: false }));
    const page = await ViewingPage.load(t, proxy);
    await page.open();
    await untilItEnds(page);
    assertRefused(page);
  });

  test(`a registration refused with "${detail}" shows that the video cannot be played, without Retry`, PAGE_BOUND, async (t) => {
    const { page, second } = await pageOfTwo(t);
    second.answerWith(REGISTRATION, () => problemAnswer(500, null, { detail, canRetry: false }));
    await page.open();
    await untilItEnds(page);
    assert.equal(second.asked(REGISTRATION).length, 1);
    assertRefused(page);
  });
}

for (const [what, end] of ENDS) {
  test(`a connection that ${what} as the plan is asked for shows the lost connection with Retry`, PAGE_BOUND, async (t) => {
    const page = await ViewingPage.load(t, new ProxyProcess());
    asItAsks(t, "/api/playback-plan", () => end(page));
    await page.open();
    await untilItEnds(page);
    assertLost(page);
    assert.equal(page.linesOf(OFFERS_RETRY).length, 1);
  });

  test(`a connection that ${what} as the file is registered over it shows the lost connection with Retry`, PAGE_BOUND, async (t) => {
    const { page, second } = await pageOfTwo(t);
    asItAsks(t, "/api/sources", () => end(page), () => page.network.offeredTo.at(-1) === second.id);
    await page.open();
    await untilItEnds(page);
    assert.equal(second.asked(REGISTRATION).length, 0);
    assertLost(page);
  });
}

test("the connection lost while the plan is asked for: the reconnect opens the file, and the failure of that request offers no Retry",
  PAGE_BOUND, async (t) => {
    const proxy = new ProxyProcess();
    const page = await ViewingPage.load(t, proxy);
    proxy.hold(PLAN);
    await page.open();
    await page.until(() => proxy.held.length > 0, "the plan is asked for");
    await page.lose(new ProxyProcess());
    await untilItEnds(page);
    assert.deepEqual(page.errors, []);
    assert.equal(page.state, "ADVANCING");
    assert.deepEqual(page.linesOf(OFFERS_RETRY), []);
  });

test("a seek that fails for another reason than the connection offers Retry", PAGE_BOUND, async (t) => {
  const page = await ViewingPage.load(t, new ProxyProcess());
  await page.play();
  page.players.at(-1).startLoad = () => { throw new Error("this player cannot load"); };
  await page.seek(900);
  await untilFailed(page);
  assert.equal(page.isRetryOffered, true);
  assert.deepEqual(page.linesOf(OFFERS_RETRY), []);
});

/** The proxy's reason for an output that failed, in the words the page has for a file the browser cannot play. */
const UNSUPPORTED = "Selected video file format is not supported by the browser.";

for (const error of [UNSUPPORTED, "ffmpeg ended"]) {
  test(`an output that failed with "${error}" is not asked for again in another form`, PAGE_BOUND, async (t) => {
    const proxy = new ProxyProcess();
    proxy.answerWith(PROGRESS, () => ({ status: 200, body: JSON.stringify({ state: "failed", error, seekId: proxy.viewing.facts.seek?.id }) }));
    const page = await ViewingPage.load(t, proxy);
    page.video.refusesAddresses = true;
    await page.openFromAddress();
    await untilItEnds(page);
    assert.equal(proxy.sessionStarts.length, 1);
    assertRefused(page);
  });
}

const failing = (code) => () => Promise.reject(Object.assign(new Error("this request failed"), { code }));

for (const [what, path] of [["plan", "/api/playback-plan"], ["registration", "/api/sources"]]) {
  test(`a ${what} that fails with another code is no lost connection`, PAGE_BOUND, async (t) => {
    const { page, second } = await pageOfTwo(t);
    asItAsks(t, path, failing("OTHER"), () => page.network.offeredTo.at(-1) === second.id);
    await page.open();
    await untilItEnds(page);
    assertRefused(page);
  });
}

test("a session start that fails with the code of a lost connection is not asked for again in another form", PAGE_BOUND, async (t) => {
  const page = await ViewingPage.load(t, new ProxyProcess());
  let asked = 0;
  asItAsks(t, "/api/transcode-sessions", () => {
    asked += 1;
    return failing("TRANSPORT_LOST")();
  });
  page.video.refusesAddresses = true;
  await page.openFromAddress();
  await untilItEnds(page);
  assert.equal(asked, 1);
});

/** Ways in which an attempt to build the control connection again does not succeed. */
const FAILED_ATTEMPTS = [
  ["closed before it opened", (peer) => { peer.channels[0].close(); }],
  ["ran out of time", (_peer, page) => page.pass(CONTROL_ATTEMPT_MS)],
  ["lost its peer", (peer) => {
    peer.connectionState = "failed";
    peer.dispatchEvent(new Event("connectionstatechange"));
  }],
  ["the server ended", (_peer, page) => { page.network.waiting.at(-1).refuse(1008, "attempt over"); }],
  ["the proxy had no place for", (_peer, page) => { page.network.waiting.at(-1).refuse(1013, "proxy full"); }],
  ["a restarted proxy answered again", async (_peer, page) => {
    const { give } = page.network.waiting.at(-1);
    give("the answer of the process before");
    await page.pass(250);
    give("the answer of the process after");
  }]
];

/** The control connection has ended while no request waited, and the attempt to build it again is under way. */
async function controlIsAway(page) {
  assert.ok(page.network.open("media").length > 0, "the page is connected");
  page.network.process = null;
  page.network.loseControl();
  await page.pass(250);
  assert.deepEqual(page.errors, []);
}

/** What waits for that attempt, as `[what, (page, proxy, away) => the film is opened]`; `away` ends the control connection. */
const WAITING = [
  ["the registration of a chosen file", async (page, proxy, away = controlIsAway) => {
    await page.open({ fileIndex: null });
    await page.until(() => page.state === "CHOOSING_FILE", "the files are listed");
    // Nothing is registered over the connection that replaces the one the torrent was read over.
    await page.lose(proxy);
    await page.until(() => page.network.open("control").length > 0, "the page connects again");
    await away(page);
    await page.selectFile(3);
  }],
  ["the registration of a file the browser cannot play from its address", async (page, _proxy, away = controlIsAway) => {
    await away(page);
    page.video.refusesAddresses = true;
    await page.openFromAddress();
  }],
  ["the registration of a torrent that is being read", async (page, _proxy, away = controlIsAway) => {
    await away(page);
    await page.open();
  }]
];

for (const [what, open] of WAITING) {
  for (const [how, end] of FAILED_ATTEMPTS) {
    test(`${what} waits for a control connection that ${how}: the lost connection with Retry, and Retry opens the film`, PAGE_BOUND, async (t) => {
      const proxy = new ProxyProcess();
      const page = await ViewingPage.load(t, proxy);
      await page.pass(500);
      await open(page, proxy);
      await page.pass(250);
      assert.deepEqual(page.errors, []);
      await end(page.network.peers.at(-1), page);
      await page.until(() => page.errors.length > 0, "the page says how the opening ended", RECONNECTS_MS);
      assertLost(page);
      page.network.process = new ProxyProcess();
      await page.retry();
      await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the film plays after Retry", 60_000);
    });
  }
}

/** What the browser no longer makes: each has the name of its global. */
for (const name of ["RTCPeerConnection", "WebSocket"]) {
  for (const [what, open] of WAITING) {
    test(`${what} waits for a control connection whose ${name} the browser cannot make: the lost connection with Retry, and Retry opens the film`,
      PAGE_BOUND, async (t) => {
        const proxy = new ProxyProcess();
        const page = await ViewingPage.load(t, proxy);
        await page.pass(500);
        const makes = globalThis[name];
        await open(page, proxy, async () => {
          globalThis[name] = class { constructor() { throw new Error("the browser makes no more of them"); } };
          page.network.loseControl();
          await page.pass(250);
          assert.deepEqual(page.errors, []);
        });
        await untilFailed(page);
        assertLost(page);
        globalThis[name] = makes;
        await page.retry();
        await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the film plays after Retry", 60_000);
      });
  }
}

for (const [how, end] of FAILED_ATTEMPTS) {
  test(`the plan waits for a control connection that ${how}: the lost connection with Retry`, PAGE_BOUND, async (t) => {
    const proxy = new ProxyProcess();
    const page = await ViewingPage.load(t, proxy);
    await page.play();
    await controlIsAway(page);
    await page.selectFile(3);
    await page.pass(250);
    assert.equal(proxy.asked(PLAN).length, 1, "the plan of the other file is not sent");
    await end(page.network.peers.at(-1), page);
    await page.until(() => page.errors.length > 0, "the page says how the opening ended", RECONNECTS_MS);
    assertLost(page);
  });
}
