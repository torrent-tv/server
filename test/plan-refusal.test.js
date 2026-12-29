/**
 * @file A playback plan that refuses the file (torrent-tv/meta#574, AC 3.4): what the page keeps of the plan, over a fake
 * transport, and what the viewer gets, on the whole page over fakes of the browser, the server and two proxies. No socket, no
 * torrent and no real media.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { PROXY_ID, ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const BOUND = { timeout: 5_000 };
const PAGE_BOUND = { timeout: 20_000 };
const DESCRIPTION = { width: 3840, height: 2160, codec: "hevc", durationSeconds: 7_200 };
const REFUSAL = "this proxy cannot keep up with the file at any quality";
const PLAN = /^POST \/api\/playback-plan$/;
const PROGRESS = /^GET .*\/progress$/;

// --- what the page keeps of the plan ---------------------------------------------------------------------------------

async function planOf(fields) {
  const session = new TorrentSession(() => {});
  session.current = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc",
    files: [{ index: 1, isVideo: true }] };
  const transport = new ProxyTransport({ baseUrl: "http://192.0.2.1:9090", fetchFn: async (url) => Response.json(
    String(url).endsWith("/api/sources") ? { sourceKey: "torrent:abc", playbackMapVersion: 1 } : { mode: "hls", ...fields }) });
  return session.prepareProxyPlaybackPlan(1, transport);
}

test("the plan keeps the proxy's refusal and the description to ask other proxies with", { ...BOUND }, async () => {
  const { cannotServe, mediaInfoForOffer } = await planOf({ cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION });
  assert.deepEqual({ cannotServe, mediaInfoForOffer }, { cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION });
});

for (const [name, values] of [["cannotServe", [5, "", null, true, {}]], ["mediaInfoForOffer", ["x", [], [DESCRIPTION], null, 5]]]) {
  test(`a ${name} of another type or an empty one counts as absent`, BOUND, async () => {
    for (const value of values) {
      assert.ok(!(await planOf({ [name]: value }))[name], `${name}: ${JSON.stringify(value)}`);
    }
  });
}

// --- what the viewer gets ---------------------------------------------------------------------------------------------

/** A proxy whose plan carries `fields` beside what it always says. */
function planning(fields, options) {
  const proxy = new ProxyProcess(options);
  proxy.answerWith(PLAN, () => planAnswer(proxy, fields));
  return proxy;
}

function planAnswer(proxy, fields) {
  return { status: 200, body: JSON.stringify({ mode: "hls", audioCodec: "aac", videoCodec: "h264", container: "matroska",
    durationSeconds: proxy.film.durationSeconds, videoWidth: 1280, videoHeight: 720, audioTracks: proxy.film.audioTracks,
    subtitleTracks: [], sidecarSubtitles: [], ...fields }) };
}

/** The page over a pool of `first` and, when given, `second`. */
async function pageOver(t, first, second) {
  const page = await ViewingPage.load(t, first);
  page.pool = second ? [first, second] : [first];
  return page;
}

test("a file the first proxy's plan refuses opens on another proxy that can serve it", { ...PAGE_BOUND }, async (t) => {
  const first = planning({ cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION });
  const second = new ProxyProcess({ id: "second-proxy" });
  const page = await pageOver(t, first, second);
  await page.open({ currentTime: 754 });
  await page.until(() => second.sessionStarts.length > 0 || first.sessionStarts.length > 0, "a session starts");
  assert.equal(first.sessionStarts.length, 0, "a session started on the proxy that refused");
  await page.until(() => page.state === "ADVANCING", "the film plays on the second proxy");
  assert.deepEqual(page.canServeAsked, [{ mediaInfo: DESCRIPTION, exclude: PROXY_ID, torrent: null }]);
  assert.equal(second.sessionStarts.length, 1);
});

test("a file the only proxy's plan refuses shows the text for no capacity with Retry", { ...PAGE_BOUND }, async (t) => {
  const only = planning({ cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION });
  const page = await pageOver(t, only);
  await page.open();
  await page.until(() => page.isRetryOffered || only.sessionStarts.length > 0, "the opening ends or a session starts");
  assert.equal(only.sessionStarts.length, 0, "a session started on the proxy that refused");
  assert.equal(page.errors.at(-1), page.messages.proxyCannotKeepUp);
  assert.ok(page.isRetryOffered);
  assert.deepEqual(page.canServeAsked, [{ mediaInfo: DESCRIPTION, exclude: PROXY_ID, torrent: null }]);
});

test("a proxy that refuses during playback is left for one that can serve the file, at the viewer's place", { ...PAGE_BOUND }, async (t) => {
  const first = planning({ mediaInfoForOffer: DESCRIPTION });
  const second = new ProxyProcess({ id: "second-proxy" });
  const page = await pageOver(t, first, second);
  await page.play({ currentTime: 100 });
  first.answerWith(PROGRESS, () => ({ status: 409, body: JSON.stringify({ outcome: "no-capacity", reason: "start-needs-more-room", figures: null }) }));
  await page.seek(900);
  await page.until(() => page.linesOf(/proxy has no place for this video/).length > 0, "the page acts on the refusal", 60_000);
  await page.pass(1_000);
  assert.deepEqual(page.canServeAsked, [{ mediaInfo: DESCRIPTION, exclude: PROXY_ID, torrent: null }]);
  await page.until(() => second.sessionStarts.length > 0, "a session starts on the second proxy", 60_000);
  assert.equal(second.viewing.seek.positionSeconds, 900);
  await page.until(() => page.state === "ADVANCING" && page.video.currentTime >= 900, "the film goes on at the viewer's place", 60_000);
});

// --- a file name that states a resolution ------------------------------------------------------------------------------

/**
 * A proxy refuses in no more plans than this, and no more waits once it has been asked for this many: a page that came back to
 * it without end is served there, and the test fails at its assertion.
 */
const PLANS_THAT_REFUSE = 3;
const NAMED_FILES = [2, 3].map((fileIndex) => ({ fileIndex, name: `Film.E0${fileIndex}.1080p.mkv`, kind: "video", length: 1e9 }));

/** A proxy of a film whose file names state a resolution. It refuses in its plan when `refuses` says so. */
function named({ refuses = false, id } = {}) {
  const proxy = planning({ mediaInfoForOffer: DESCRIPTION }, { id });
  proxy.film.files = NAMED_FILES;
  if (refuses) {
    proxy.answerWith(PLAN, () => planAnswer(proxy, proxy.asked(PLAN).length > PLANS_THAT_REFUSE
      ? { mediaInfoForOffer: DESCRIPTION } : { cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION }));
  }
  return proxy;
}

const RUNS = [
  { when: "in its plan", refuses: true, act: async (page) => { await page.open(); } },
  { when: "during playback", refuses: false, act: async (page, first) => {
    await page.play({ currentTime: 100 });
    first.answerWith(PROGRESS, () => (first.asked(PLAN).length > PLANS_THAT_REFUSE
      ? { status: 200, body: JSON.stringify({ state: "running", ...first.progress, seekId: first.viewing.seek.id }) }
      : { status: 409, body: JSON.stringify({ outcome: "no-capacity", reason: "start-needs-more-room", figures: null }) }));
    await page.seek(900);
  } }
];

for (const { when, refuses, act } of RUNS) {
  test(`a file whose name states a resolution opens on another proxy when the first refuses ${when}`,
    { ...PAGE_BOUND }, async (t) => {
      const first = named({ refuses });
      const second = named({ id: "second-proxy" });
      const page = await pageOver(t, first, second);
      await act(page, first);
      await page.until(() => second.sessionStarts.length > 0 || first.asked(PLAN).length > 1,
        "the file opens on the second proxy, or the first is asked for another plan", 60_000);
      assert.equal(first.asked(PLAN).length, 1, "plans asked of the proxy that refused");
      await page.until(() => second.sessionStarts.length > 0 && page.state === "ADVANCING", "the film plays on the second proxy", 60_000);
      assert.equal(second.asked(PLAN).length, 1);
    });

  test(`a file whose name states a resolution shows the text for no capacity when the second proxy refuses too, the first ${when}`,
    { ...PAGE_BOUND }, async (t) => {
      const first = named({ refuses });
      const second = named({ refuses: true, id: "second-proxy" });
      const page = await pageOver(t, first, second);
      await act(page, first);
      await page.until(() => page.isRetryOffered || first.asked(PLAN).length > 1,
        "Retry is offered, or the first is asked for another plan", 60_000);
      assert.equal(first.asked(PLAN).length, 1, "plans asked of the proxy that refused");
      assert.equal(second.asked(PLAN).length, 1);
      assert.equal(page.errors.at(-1), page.messages.proxyCannotKeepUp);
      assert.ok(page.isRetryOffered);
      assert.equal(second.sessionStarts.length, 0);
    });
}

/** The pool of a test by what the last question to the server was: `pools.name` answers one asked for the file name. */
function poolByQuestion(page, pools) {
  Object.defineProperty(page, "pool", { get: () => {
    const last = page.canServeAsked.at(-1);
    return last && !JSON.stringify(last).includes(`"width":${DESCRIPTION.width}`) ? pools.name : pools.otherwise;
  } });
}

test("a file name that states a resolution does not widen the choice a refusal has narrowed", { ...PAGE_BOUND }, async (t) => {
  const first = named({ refuses: true });
  const second = named({ id: "second-proxy" });
  const third = named({ id: "third-proxy" });
  const page = await pageOver(t, first, second);
  // The server would name the third for the file name, and did not for the description of the file.
  poolByQuestion(page, { otherwise: [first, second], name: [first, third, second] });
  await page.open();
  await page.until(() => second.sessionStarts.length > 0 || third.asked(PLAN).length > 0, "another proxy is asked", 60_000);
  assert.equal(third.asked(PLAN).length, 0, "a proxy outside the choice is asked for a plan");
  await page.until(() => page.state === "ADVANCING", "the film plays", 60_000);
  assert.equal(second.sessionStarts.length, 1);
});

test("a file name that states a resolution does not bring back a proxy that refused the torrent", { ...PAGE_BOUND }, async (t) => {
  const first = named();
  first.answerWith(/^POST \/api\/sources$/, () => ({ status: 409, body: JSON.stringify({ outcome: "no-capacity",
    reason: "torrent-needs-more-room", figures: null }) }));
  const second = named({ id: "second-proxy" });
  const page = await pageOver(t, first, second);
  // For the file name the server names the proxy that refused and no other.
  poolByQuestion(page, { otherwise: [first, second], name: [first] });
  await page.open();
  await page.until(() => second.sessionStarts.length > 0 || first.asked(PLAN).length > 0, "a proxy is asked for a plan", 60_000);
  assert.equal(first.asked(PLAN).length, 0, "the proxy that refused is asked for a plan");
  await page.until(() => page.state === "ADVANCING", "the film plays", 60_000);
  assert.equal(second.sessionStarts.length, 1);
});

// --- the other proxy cannot be connected -------------------------------------------------------------------------------

test("a file refused by the first proxy shows the text for no capacity when the other the pool names has gone",
  { ...PAGE_BOUND }, async (t) => {
    const first = planning({ cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION });
    const second = new ProxyProcess({ id: "second-proxy" });
    const page = await pageOver(t, first, second);
    page.gone.add(second.id);
    await page.open();
    await page.until(() => page.errors.length > 0 || first.asked(PLAN).length > 1, "the opening ends");
    assert.equal(page.errors.at(-1), page.messages.proxyCannotKeepUp);
    assert.ok(page.isRetryOffered);
    assert.equal(first.asked(PLAN).length, 1);
    assert.equal(first.sessionStarts.length, 0);
  });

test("a connection that fails with no refusal does not show the text for no capacity", { ...PAGE_BOUND }, async (t) => {
  const first = named();
  const second = named({ id: "second-proxy" });
  const page = await pageOver(t, first, second);
  poolByQuestion(page, { otherwise: [first, second], name: [second] });
  page.gone.add(second.id);
  await page.open();
  await page.until(() => page.errors.length > 0 || second.asked(PLAN).length + first.asked(PLAN).length > 0, "the opening ends", 60_000);
  assert.equal(page.errors.length, 1, "the failure is shown");
  assert.notEqual(page.errors.at(-1), page.messages.proxyCannotKeepUp);
});

test("a viewer who leaves while the next proxy is being connected gets no error and no Retry of that file", { ...PAGE_BOUND },
  async (t) => {
    const first = planning({ cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION });
    const second = new ProxyProcess({ id: "second-proxy" });
    const page = await pageOver(t, first, second);
    const answerPool = page.holdCanServe();
    await page.open();
    await page.until(() => page.canServeAsked.length === 1, "the pool is asked");
    // From now no offer is answered, so the connection to the second stays under way until its time runs out.
    let isHeld = true;
    let chosen = first;
    Object.defineProperty(page.network, "process", { get: () => (isHeld ? null : chosen), set: (process) => { chosen = process; } });
    await answerPool();
    await page.until(() => page.network.waiting.length > 0, "the second proxy is being connected");
    await page.leave();
    const errors = page.errors.length;
    await page.pass(120_000);
    assert.equal(page.errors.length, errors, `errors shown: ${page.errors.join(" | ")}`);
    isHeld = false;
    const asked = () => [first.requests.length, second.requests.length];
    const before = asked();
    await page.retry();
    await page.pass(10_000);
    assert.deepEqual(asked(), before, "Retry asks for nothing of the file that was left");
  });

test("a viewer who picks another file while the next proxy is being connected gets no Retry of the file left", { ...PAGE_BOUND },
  async (t) => {
    const first = new ProxyProcess();
    first.answerWith(PLAN, ({ body }) => planAnswer(first, JSON.parse(body).fileIndex === 2
      ? { cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION } : {}));
    const second = new ProxyProcess({ id: "second-proxy" });
    const page = await pageOver(t, first, second);
    const answerPool = page.holdCanServe();
    await page.open();
    await page.until(() => page.canServeAsked.length === 1, "the pool is asked");
    let isHeld = true;
    let chosen = first;
    Object.defineProperty(page.network, "process", { get: () => (isHeld ? null : chosen), set: (process) => { chosen = process; } });
    // The server says the second proxy shares the viewer's network, so the page tries it again over every address.
    const serve = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const answer = await serve(url, init);
      if (!String(url).includes("/api/proxy-clients/choose")) return answer;
      const body = await answer.json();
      return Response.json(body.chosen?.id === second.id ? { chosen: { ...body.chosen, sameNetwork: true } } : body);
    };
    await answerPool();
    await page.until(() => page.network.waiting.length > 0, "the second proxy is being connected");
    // The first attempt, over public addresses, runs out of its time; the attempt over every address is under way.
    await page.until(() => page.network.waiting.length > 1, "the second attempt is made", 60_000);
    await page.selectFile(3);
    const plans = () => first.asked(PLAN).map(({ body }) => JSON.parse(body).fileIndex);
    await page.until(() => page.network.waiting.length > 2, "the attempt under way fails and the other file is connected", 120_000);
    isHeld = false;
    page.network.arrive(chosen);
    await page.until(() => page.state === "ADVANCING", "the other file plays", 60_000);
    assert.deepEqual(page.errors, []);
    await page.retry();
    await page.pass(10_000);
    assert.deepEqual(plans(), [2, 3], "Retry asks for nothing of the file that was left");
  });

// --- the viewer leaves while the pool is asked -------------------------------------------------------------------------

const LEAVINGS = [
  { way: "leaves the film", leave: (page) => page.leave(), opens: [] },
  { way: "picks another file", leave: (page) => page.selectFile(3), opens: [3] }
];

for (const { way, leave, opens } of LEAVINGS) {
  test(`a refusal answered after the viewer ${way} has no further effect`, { ...PAGE_BOUND }, async (t) => {
    const first = new ProxyProcess();
    first.answerWith(PLAN, ({ body }) => planAnswer(first, JSON.parse(body).fileIndex === 2
      ? { cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION } : {}));
    const second = new ProxyProcess({ id: "second-proxy" });
    const page = await pageOver(t, first, second);
    const answerPool = page.holdCanServe();
    await page.open();
    await page.until(() => page.canServeAsked.length === 1, "the pool is asked");
    await leave(page);
    await page.pass(3_000);
    const connections = () => page.network.open("media").filter((channel) => channel.process === first);
    const before = connections();
    const errors = page.errors.length;
    await answerPool();
    await page.pass(5_000);
    assert.deepEqual(connections().map((channel) => before.indexOf(channel)), before.map((_, at) => at),
      "the connection to the first proxy is the same one, and still open");
    assert.deepEqual(second.requests.map(({ path }) => path), [], "nothing is asked of the second proxy");
    assert.deepEqual(first.asked(PLAN).map(({ body }) => JSON.parse(body).fileIndex), [2, ...opens], "the files planned");
    assert.equal(first.sessionStarts.length, opens.length);
    assert.equal(page.errors.length, errors, `errors shown: ${page.errors.join(" | ")}`);
  });
}

// --- a refusal while the page reconnects -------------------------------------------------------------------------------

/** How the connection is lost: `lose` brings the page to the reconnect, which finds `after` on the network and `pool` behind the server. */
const LOSSES = {
  opening: { when: "while the file is opened", lose: async (page, first, after, pool) => {
    first.hold(PLAN);
    await page.open();
    await page.until(() => first.held.length > 0, "the plan is asked");
    page.pool = pool;
    await page.lose(after);
  } },
  rebuild: { when: "with a player that has to be rebuilt", lose: async (page, first, after, pool) => {
    await page.play({ currentTime: 100 });
    // Another output than the player's, so the player cannot be kept.
    after.sessionId = "0123456789abcdef";
    page.pool = pool;
    await page.lose(after);
  } }
};

const REFUSED_REGISTRATION = { status: 409, body: JSON.stringify({ outcome: "no-capacity",
  reason: "torrent-needs-more-room", figures: null }) };

/**
 * What the proxies of the reconnect refuse: `arrange` returns the pool and, as `asked`, what each proxy that refuses was
 * asked, and `relent` lets the first of them serve.
 */
const REFUSALS = {
  alone: { how: "and the pool names no other", arrange: (page, after) => ({ pool: [after], asked: [[after, PLAN]] }) },
  unreachable: { how: "and the other the pool names cannot be connected", arrange: (page, after) => {
    const second = new ProxyProcess({ id: "second-proxy" });
    page.gone.add(second.id);
    return { pool: [after, second], asked: [[after, PLAN]] };
  } },
  registration: { how: "and every proxy refuses the registration", arrange: (page, after) => {
    const second = new ProxyProcess({ id: "second-proxy" });
    const sources = /^POST \/api\/sources$/;
    for (const proxy of [after, second]) proxy.answerWith(sources, () => REFUSED_REGISTRATION);
    return { pool: [after, second], asked: [[after, sources], [second, sources]], relent: () => {
      after.answerWith(sources, () => ({ status: 200, body: JSON.stringify({ playbackMapVersion: 1, sourceKey: "torrent:abc" }) }));
    } };
  } }
};

for (const [loss, refusal] of [["opening", "alone"], ["rebuild", "alone"], ["rebuild", "unreachable"], ["opening", "registration"], ["rebuild", "registration"]]) {
  const { when, lose } = LOSSES[loss];
  const { how, arrange } = REFUSALS[refusal];
  test(`a proxy refuses after a connection lost ${when} ${how}: the reconnect ends with no capacity and Retry`,
    { ...PAGE_BOUND }, async (t) => {
      const first = new ProxyProcess();
      const after = refusal === "registration" ? new ProxyProcess()
        : planning({ cannotServe: REFUSAL, mediaInfoForOffer: DESCRIPTION });
      const page = await pageOver(t, first);
      const { pool, asked, relent } = arrange(page, after);
      await lose(page, first, after, pool);
      await page.until(() => page.errors.length > 0, "the reconnect ends", 60_000);
      await page.pass(30_000);
      assert.deepEqual(page.errors, [page.messages.proxyCannotKeepUp]);
      assert.ok(page.isRetryOffered);
      for (const [proxy, pattern] of asked) assert.equal(proxy.asked(pattern).length, 1, `${proxy.id} is asked once`);
      assert.equal(page.linesOf(/reconnect attempt \d\/3/).length, 1, "attempts of the reconnect");

      if (relent) relent();
      else after.answerWith(PLAN, () => planAnswer(after, {}));
      page.pool = [after];
      const starts = after.sessionStarts.length;
      await page.retry();
      await page.until(() => after.sessionStarts.length > starts && page.state === "ADVANCING", "Retry opens the file again", 60_000);
    });
}

// --- a session start refused while the page reconnects -------------------------------------------------------------------

const STARTS = /^POST \/api\/transcode-sessions$/;
const REFUSED_START = { status: 409, body: JSON.stringify({ outcome: "no-capacity", reason: "start-needs-more-room", figures: null }) };

/** What a proxy answers a session start it accepts. */
function sessionOf(proxy, { body }) {
  proxy.sessions.add(proxy.sessionId);
  const root = `/transcode/${proxy.sessionId}`;
  return { status: 200, body: JSON.stringify({ sessionId: proxy.sessionId, playlistPath: `${root}/v/720/index.m3u8`,
    masterPath: `${root}/master.m3u8`, variantHeight: 720, offeredHeights: [720], lookaheadSeconds: 30,
    fileIndex: JSON.parse(body).fileIndex, tracks: { video: true, audio: true } }) };
}

/** The film plays on `first` and its connection is lost; the proxy that comes back refuses to start the session again. */
async function refusedStart(t, { second } = {}) {
  const first = new ProxyProcess();
  const after = new ProxyProcess();
  after.answerWith(STARTS, () => REFUSED_START);
  const page = await pageOver(t, first);
  await page.play({ currentTime: 100 });
  page.pool = second ? [after, second] : [after];
  return { page, after };
}

test("a proxy that refuses to start the session again under the kept player is left for another, which plays the film",
  { ...PAGE_BOUND }, async (t) => {
    const second = new ProxyProcess({ id: "second-proxy" });
    const { page, after } = await refusedStart(t, { second });
    await page.lose(after);
    await page.until(() => second.sessionStarts.length > 0 && page.state === "ADVANCING", "the film plays on the second proxy", 60_000);
    assert.ok(second.viewing.seek.positionSeconds >= 100, `at the viewer's place: ${second.viewing.seek.positionSeconds}`);
    assert.equal(after.sessionStarts.length, 1, "starts asked of the proxy that refused");
    assert.deepEqual(page.errors, []);
    assert.equal(page.linesOf(/the proxy refused to start session .* again; rebuilding on another one/).length, 1);
  });

for (const { how, isNamed } of [{ how: "and the pool names no other", isNamed: false },
  { how: "and the other the pool names cannot be connected", isNamed: true }]) {
  test(`a proxy refuses to start the session again under the kept player ${how}: the reconnect ends with no capacity and Retry`,
    { ...PAGE_BOUND }, async (t) => {
      const second = isNamed ? new ProxyProcess({ id: "second-proxy" }) : undefined;
      const { page, after } = await refusedStart(t, { second });
      if (second) page.gone.add(second.id);
      await page.lose(after);
      await page.until(() => page.errors.length > 0, "the reconnect ends", 60_000);
      await page.pass(30_000);
      assert.deepEqual(page.errors, [page.messages.proxyCannotKeepUp]);
      assert.ok(page.isRetryOffered);
      assert.equal(after.sessionStarts.length, 1, "starts asked of the proxy that refused");
      assert.equal(page.linesOf(/reconnect attempt \d\/3/).length, 1, "attempts of the reconnect");
      assert.equal(page.linesOf(/reconnect ended: the film was refused for want of capacity/).length, 1);
      assert.equal(page.linesOf(/no other proxy could be connected after a refusal/).length, 1);
    });
}

test("a viewer who leaves while the next proxy is being connected after a refused start gets no error", { ...PAGE_BOUND },
  async (t) => {
    const second = new ProxyProcess({ id: "second-proxy" });
    const { page, after } = await refusedStart(t, { second });
    const answerPool = after.answerWith.bind(after);
    let isHeld = false;
    let chosen = after;
    Object.defineProperty(page.network, "process", { get: () => (isHeld ? null : chosen), set: (process) => { chosen = process; } });
    // From the refusal on no offer is answered, so the connection to the second stays under way until its time runs out.
    answerPool(STARTS, () => { isHeld = true; return REFUSED_START; });
    await page.lose(after);
    await page.until(() => page.network.waiting.length > 0, "the second proxy is being connected", 60_000);
    await page.leave();
    await page.pass(120_000);
    assert.deepEqual(page.errors, []);
    assert.deepEqual(page.linesOf(/no other proxy could be connected after a refusal/), [], "no failure is said of a film that was left");
    isHeld = false;
    const asked = () => [after.requests.length, second.requests.length];
    const before = asked();
    await page.retry();
    await page.pass(10_000);
    assert.deepEqual(asked(), before, "Retry asks for nothing of the film that was left");
  });

test("a viewer who picks another file while the next proxy is being connected after a refused start does not have the file left opened",
  { ...PAGE_BOUND }, async (t) => {
    const second = new ProxyProcess({ id: "second-proxy" });
    const { page, after } = await refusedStart(t, { second });
    let isHeld = false;
    let chosen = after;
    Object.defineProperty(page.network, "process", { get: () => (isHeld ? null : chosen), set: (process) => { chosen = process; } });
    after.answerWith(STARTS, () => { isHeld = true; return REFUSED_START; });
    await page.lose(after);
    await page.until(() => page.network.waiting.length > 0, "the second proxy is being connected", 60_000);
    await page.selectFile(3);
    isHeld = false;
    page.network.arrive(chosen);
    await page.until(() => page.state === "ADVANCING", "the other file plays", 60_000);
    // The connection that was under way runs out of its time.
    await page.pass(120_000);
    assert.deepEqual(page.errors, []);
    assert.deepEqual(second.sessionStarts.map(({ body }) => JSON.parse(body).fileIndex), [3], "the files opened on the second proxy");
  });

test("a session start that fails with no refusal does not leave the proxy", { ...PAGE_BOUND }, async (t) => {
  const second = new ProxyProcess({ id: "second-proxy" });
  const { page, after } = await refusedStart(t, { second });
  let failures = 1;
  after.answerWith(STARTS, (request) => (failures-- > 0 ? { status: 500, body: "{}" } : sessionOf(after, request)));
  await page.lose(after);
  await page.until(() => after.sessionStarts.length > 1 && page.state === "ADVANCING", "the film is rebuilt on the same proxy", 60_000);
  await page.pass(5_000);
  assert.deepEqual(second.requests.map(({ path }) => path), [], "nothing is asked of another proxy");
  assert.deepEqual(page.errors, []);
});

test("a proxy that refuses the session of a file opened again after a lost connection ends the reconnect with no capacity and Retry",
  { ...PAGE_BOUND }, async (t) => {
    const first = new ProxyProcess();
    const after = new ProxyProcess();
    after.answerWith(STARTS, () => REFUSED_START);
    const page = await pageOver(t, first);
    await LOSSES.opening.lose(page, first, after, [after]);
    await page.until(() => page.errors.length > 0, "the reconnect ends", 60_000);
    await page.pass(30_000);
    assert.deepEqual(page.errors, [page.messages.proxyCannotKeepUp]);
    assert.ok(page.isRetryOffered);
    assert.equal(after.sessionStarts.length, 1, "starts asked of the proxy that refused");
    assert.equal(page.linesOf(/reconnect attempt \d\/3/).length, 1, "attempts of the reconnect");
  });

test("a viewer who picks another file while a lost connection of an opening is being made again gets only that file", { ...PAGE_BOUND },
  async (t) => {
    const first = new ProxyProcess();
    const after = new ProxyProcess();
    const page = await pageOver(t, first);
    first.hold(PLAN);
    await page.open();
    await page.until(() => first.held.length > 0, "the plan is asked");
    page.pool = [after];
    // No offer is answered until the viewer has picked, so the next connection stays under way.
    let isHeld = true;
    let chosen = after;
    Object.defineProperty(page.network, "process", { get: () => (isHeld ? null : chosen), set: (process) => { chosen = process; } });
    page.network.lose();
    await page.until(() => page.network.waiting.length > 0, "the next connection is being made", 60_000);
    await page.selectFile(3);
    isHeld = false;
    page.network.arrive(chosen);
    await page.until(() => page.state === "ADVANCING", "the picked file plays", 60_000);
    await page.pass(30_000);
    assert.deepEqual(after.sessionStarts.map(({ body }) => JSON.parse(body).fileIndex), [3], "the files started");
    assert.deepEqual(page.errors, []);
  });

/** The film plays, the connection is lost, both attempts at the same proxy time out and the third is waiting for a proxy. */
async function atThirdAttempt(t) {
  const first = new ProxyProcess();
  const page = await pageOver(t, first);
  await page.play({ currentTime: 100 });
  // The server holds the question for a proxy until one is on the network.
  page.pool = null;
  await page.lose();
  await page.until(() => page.linesOf(/reconnect attempt 3\/3/).length === 1, "attempts 1 and 2 time out", 60_000);
  await page.pass(1_000);
  return page;
}

const startedFiles = (proxy) => proxy.sessionStarts.map(({ body }) => JSON.parse(body).fileIndex);

test("a viewer who picks another file while a lost connection under a kept player is being made again gets only that file",
  { ...PAGE_BOUND }, async (t) => {
    const page = await atThirdAttempt(t);
    const next = new ProxyProcess();
    await page.selectFile(3);
    page.network.arrive(next);
    await page.until(() => page.state === "ADVANCING" && next.sessionStarts.length > 0, "the picked file plays", 60_000);
    await page.pass(30_000);
    assert.deepEqual(startedFiles(next), [3], "the files started");
    assert.deepEqual(page.errors, []);
  });

test("a viewer who picks another file while the proxy after a refused start is being connected, at the third attempt, gets only that file",
  { ...PAGE_BOUND }, async (t) => {
    const page = await atThirdAttempt(t);
    const next = new ProxyProcess();
    const second = new ProxyProcess({ id: "second-proxy" });
    let isHeld = false;
    let chosen = null;
    Object.defineProperty(page.network, "process", { get: () => (isHeld ? null : chosen), set: (process) => { chosen = process; } });
    next.answerWith(STARTS, () => { isHeld = true; return REFUSED_START; });
    page.pool = [next, second];
    page.network.arrive(next);
    await page.until(() => isHeld && page.network.waiting.length > 0, "the second proxy is being connected", 60_000);
    await page.selectFile(3);
    isHeld = false;
    page.network.arrive(chosen);
    await page.until(() => page.state === "ADVANCING" && second.sessionStarts.length > 0, "the picked file plays", 60_000);
    await page.pass(30_000);
    assert.deepEqual(startedFiles(second), [3], "the files opened on the second proxy");
    assert.deepEqual(page.errors, []);
  });

test("a picked file is opened although the proxy of the new connection has not answered the seek of the one that was left",
  { ...PAGE_BOUND }, async (t) => {
    const page = await atThirdAttempt(t);
    const next = new ProxyProcess({ answers: false });
    await page.selectFile(3);
    page.network.arrive(next);
    await page.until(() => next.asked(PLAN).length > 0, "the picked file is planned", 60_000);
    assert.deepEqual(next.asked(PLAN).map(({ body }) => JSON.parse(body).fileIndex), [3], "the files planned");
    assert.deepEqual(next.sessionStarts.map(({ body }) => JSON.parse(body).fileIndex).filter((index) => index !== 3), []);
  });

