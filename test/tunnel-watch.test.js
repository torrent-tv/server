/**
 * @file The page asks the server whether it still lists the proxy it watches
 * through, and tells the proxy when it does not (torrent-tv/meta#541). The
 * module is run alone: the proxy, `ask`, the two event targets and the log are
 * fakes. The check is driven by events only (`visibilitychange` to visible,
 * `online`); the module has no timer and no clock seam, so a test moves time
 * by nothing: it dispatches an event and answers the question it is about.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const BOUND = { timeout: 5_000 };
const ID = "abcdefgh1234567890";
const ID8 = "abcdefgh";
const OTHER_ID = "zyxwvuts0987654321";
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A `WebRtcProxy` as the watch may see it: `proxyId`, `isOpen`, `reportTunnelUnseen`. */
function fakeProxy(id = ID, { open = true } = {}) {
  const touched = new Set();
  const target = { proxyId: id, isOpen: open, hints: 0, reportTunnelUnseen() { target.hints += 1; } };
  const proxy = new Proxy(target, {
    get(object, key) { if (typeof key === "string") touched.add(key); return Reflect.get(object, key); }
  });
  return { proxy, target, touched };
}

/** `ask(id, signal)` whose answers the test gives, one call at a time. */
function fakeAsk() {
  const calls = [];
  const ask = (id, signal) => {
    const call = { id, signal };
    call.promise = new Promise((resolve, reject) => { call.resolve = resolve; call.reject = reject; });
    calls.push(call);
    return call.promise;
  };
  ask.calls = calls;
  return ask;
}

async function answer(call, value) {
  call.resolve(value);
  await flush();
}
async function fail(call, error) {
  call.reject(error);
  await flush();
}

/** An event target that records every registration and removal made on it. */
function recordingTarget(extra = {}) {
  const target = Object.assign(new EventTarget(), extra);
  target.added = [];
  target.removed = [];
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (type, listener, ...rest) => { target.added.push({ type, listener }); return add(type, listener, ...rest); };
  target.removeEventListener = (type, listener, ...rest) => { target.removed.push({ type, listener }); return remove(type, listener, ...rest); };
  return target;
}

/** The watch over fakes, started unless `start: false`; the module is loaded here so a missing file fails this test. */
async function setup(t, { proxy: first = fakeProxy(), start = true } = {}) {
  const { createTunnelWatch } = await import("../public/domain/tunnel-watch.js");
  const ask = fakeAsk();
  const lines = [];
  const document = recordingTarget({ visibilityState: "visible" });
  const window = recordingTarget();
  const state = { current: first.proxy };
  const watch = createTunnelWatch({
    getProxy: () => state.current,
    ask,
    env: { document, window },
    log: (...parts) => lines.push(parts.join(" "))
  });
  t.after(() => watch.stop());
  if (start) watch.start();
  return {
    watch, ask, lines, document, window,
    proxy: first.proxy, target: first.target, touched: first.touched,
    setProxy(proxy) { state.current = proxy; },
    async visible() { document.visibilityState = "visible"; document.dispatchEvent(new Event("visibilitychange")); await flush(); },
    async hidden() { document.visibilityState = "hidden"; document.dispatchEvent(new Event("visibilitychange")); await flush(); },
    async online() { window.dispatchEvent(new Event("online")); await flush(); }
  };
}

// --- When the page asks ---

test("the tab becoming visible asks once about the proxy in hand, with an abort signal", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, visible } = await setup(t);
  await visible();
  assert.equal(ask.calls.length, 1);
  assert.equal(ask.calls[0].id, ID);
  assert.ok(ask.calls[0].signal instanceof AbortSignal);
  assert.equal(ask.calls[0].signal.aborted, false);
});

test("the tab becoming hidden asks nothing", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, hidden } = await setup(t);
  await hidden();
  assert.equal(ask.calls.length, 0);
});

test("the network coming back asks", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, online } = await setup(t);
  await online();
  assert.equal(ask.calls.length, 1);
  assert.equal(ask.calls[0].id, ID);
  assert.ok(ask.calls[0].signal instanceof AbortSignal);
});

test("with no event nothing is asked, however long the proxy is in hand", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask } = await setup(t);
  for (let turn = 0; turn < 5; turn += 1) await flush();
  assert.equal(ask.calls.length, 0);
});

test("the next event asks again after an answer", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, visible, online } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: true });
  await online();
  await answer(ask.calls[1], { seen: true });
  await visible();
  assert.equal(ask.calls.length, 3);
});

test("an event asks about the proxy that is in hand at that event", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, setProxy, visible } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: true });
  setProxy(fakeProxy(OTHER_ID).proxy);
  await visible();
  assert.equal(ask.calls[1].id, OTHER_ID);
});

test("a hidden event after an answer asks nothing more", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, visible, hidden } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: true });
  await hidden();
  assert.equal(ask.calls.length, 1);
});

// --- A newer event wins ---

test("a newer event aborts the question still out and asks one new question", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, visible, online } = await setup(t);
  await visible();
  assert.equal(ask.calls[0].signal.aborted, false);
  await online();
  assert.equal(ask.calls.length, 2);
  assert.equal(ask.calls[0].signal.aborted, true);
  assert.equal(ask.calls[1].signal.aborted, false);
});

test("at most one question is in flight at any time", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, visible, online } = await setup(t);
  const live = () => ask.calls.filter((call) => !call.signal.aborted).length;
  await visible();
  assert.equal(live(), 1);
  await online();
  assert.equal(live(), 1);
  await visible();
  assert.equal(live(), 1);
  await online();
  assert.equal(live(), 1);
  assert.equal(ask.calls.length, 4);
});

test("the answer of an aborted question sends nothing and logs nothing", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, lines, visible, online } = await setup(t);
  await visible();
  await online();
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 0);
  assert.deepEqual(lines, []);
});

test("the answer of the newest question is acted on after an older one was aborted", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, visible, online } = await setup(t);
  await visible();
  await online();
  await answer(ask.calls[0], { seen: false });
  await answer(ask.calls[1], { seen: false });
  assert.equal(target.hints, 1);
});

test("an event with no open proxy in hand while a question is out does not ask another", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, setProxy, visible, online } = await setup(t);
  await visible();
  setProxy(null);
  await online();
  assert.equal(ask.calls.length, 1);
});

// --- What the answer does ---

test("an answer that the server sees the proxy sends nothing to it", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, visible } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: true });
  assert.equal(target.hints, 0);
});

test("an answer that the server does not see the proxy sends it one hint", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, visible } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 1);
});

test("one hint for each answered question that says false", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, visible, online } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: false });
  await online();
  await answer(ask.calls[1], { seen: false });
  await visible();
  await answer(ask.calls[2], { seen: false });
  assert.equal(target.hints, 3);
});

test("an answer for a proxy that is no longer the one in hand is dropped", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, lines, setProxy, visible } = await setup(t);
  const other = fakeProxy(OTHER_ID);
  await visible();
  setProxy(other.proxy);
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 0);
  assert.equal(other.target.hints, 0);
  assert.deepEqual(lines, []);
});

test("an answer for a proxy that is no longer in hand at all is dropped", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, setProxy, visible } = await setup(t);
  await visible();
  setProxy(null);
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 0);
});

test("an answer false for a proxy that is no longer open sends nothing", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, visible } = await setup(t);
  await visible();
  target.isOpen = false;
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 0);
});

const NOT_ANSWERS = [
  ["a rejected question", (call) => fail(call, new Error("offline"))],
  ["an empty answer", (call) => answer(call, {})],
  ["a seen that is a string", (call) => answer(call, { seen: "yes" })],
  ["a seen that is a number", (call) => answer(call, { seen: 0 })],
  ["a seen that is undefined", (call) => answer(call, { seen: undefined })],
  ["a seen that is the text false", (call) => answer(call, { seen: "false" })],
  ["a seen that is null", (call) => answer(call, { seen: null })],
  ["a null answer", (call) => answer(call, null)],
  ["an answer that is not an object", (call) => answer(call, "seen")]
];
for (const [name, respond] of NOT_ANSWERS) {
  test(`${name} sends nothing and the next event asks again`, { ...BOUND, todo: "AC-12" }, async (t) => {
    const { ask, target, visible, online } = await setup(t);
    await visible();
    await respond(ask.calls[0]);
    assert.equal(target.hints, 0);
    await online();
    assert.equal(ask.calls.length, 2);
    assert.equal(ask.calls[1].signal.aborted, false);
  });
}

for (const [name, respond] of NOT_ANSWERS.filter(([label]) => label !== "a rejected question")) {
  test(`${name} after an answer logs one could-not-ask line, as a failure does`, { ...BOUND, todo: "AC-12" }, async (t) => {
    const { ask, lines, visible } = await setup(t);
    await visible();
    await answer(ask.calls[0], { seen: true });
    await visible();
    await respond(ask.calls[1]);
    assert.equal(lines.length, 1);
    assert.match(lines[0], new RegExp(`\\[tunnel-watch\\] could not ask whether the server sees proxy ${ID8}`));
  });
}

test("a failure at one question does not stop the hint of the next", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, target, visible, online } = await setup(t);
  await visible();
  await fail(ask.calls[0], new Error("offline"));
  await online();
  await answer(ask.calls[1], { seen: false });
  assert.equal(target.hints, 1);
});

// --- No proxy in hand ---

test("with no proxy in hand no event asks", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, setProxy, visible, online } = await setup(t);
  setProxy(null);
  await visible();
  await online();
  assert.equal(ask.calls.length, 0);
});

test("a proxy that is not open is not asked about", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, visible, online } = await setup(t, { proxy: fakeProxy(ID, { open: false }) });
  await visible();
  await online();
  assert.equal(ask.calls.length, 0);
});

test("an event asks again once a proxy is in hand", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, setProxy, visible } = await setup(t);
  setProxy(null);
  await visible();
  assert.equal(ask.calls.length, 0);
  setProxy(fakeProxy().proxy);
  await visible();
  assert.equal(ask.calls.length, 1);
});

// --- start and stop ---

test("start twice registers each of the two listeners once", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { watch, document, window, ask, visible } = await setup(t);
  watch.start();
  assert.deepEqual(document.added.map((entry) => entry.type), ["visibilitychange"]);
  assert.deepEqual(window.added.map((entry) => entry.type), ["online"]);
  await visible();
  assert.equal(ask.calls.length, 1);
});

test("stop removes both listeners, the same functions that start registered", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { watch, document, window, ask, visible, online } = await setup(t);
  watch.stop();
  assert.deepEqual(document.removed, document.added);
  assert.deepEqual(window.removed, window.added);
  await visible();
  await online();
  assert.equal(ask.calls.length, 0);
});

test("nothing is registered before start", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { document, window, ask, visible, online } = await setup(t, { start: false });
  assert.deepEqual(document.added, []);
  assert.deepEqual(window.added, []);
  await visible();
  await online();
  assert.equal(ask.calls.length, 0);
});

// --- No timer ---

test("no timer is set by any event, answer, failure or hint", { ...BOUND, todo: "AC-12" }, async (t) => {
  const timeouts = t.mock.method(globalThis, "setTimeout", () => 0);
  const intervals = t.mock.method(globalThis, "setInterval", () => 0);
  const { ask, visible, online, hidden } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: false });
  await online();
  await fail(ask.calls[1], new Error("offline"));
  await hidden();
  await visible();
  await online();
  await answer(ask.calls[3], { seen: true });
  assert.equal(timeouts.mock.callCount(), 0);
  assert.equal(intervals.mock.callCount(), 0);
});

test("the module's code names no timer", { ...BOUND, todo: "AC-12" }, async () => {
  const source = await readFile(new URL("../public/domain/tunnel-watch.js", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  assert.equal(/\b(?:setTimeout|setInterval|clearTimeout|clearInterval|requestAnimationFrame|setImmediate)\b/.test(code), false);
  assert.equal(/\btiming\b/.test(code), false, "no timing option");
});

// --- What the page logs ---

test("true, false, false, true logs two lines: the first false and the return, with the time since the first false", { ...BOUND, todo: "AC-12" }, async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const { ask, lines, visible } = await setup(t);
  for (const [at, seen] of [[1_000, true], [2_000, false], [3_000, false], [5_500, true]]) {
    now = at;
    await visible();
    await answer(ask.calls.at(-1), { seen });
  }
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`\\[tunnel-watch\\] the server does not see proxy ${ID8}; told the proxy`));
  assert.match(lines[1], new RegExp(`\\[tunnel-watch\\] the server sees proxy ${ID8} again after 3500ms`));
});

test("a log line names the proxy by its first 8 characters only", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, lines, visible } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: true });
  await visible();
  await answer(ask.calls[1], { seen: false });
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(ID8));
  assert.equal(lines[0].includes(ID.slice(0, 9)), false);
});

test("answers that do not change the state log nothing", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, lines, visible } = await setup(t);
  for (let index = 0; index < 3; index += 1) {
    await visible();
    await answer(ask.calls.at(-1), { seen: true });
  }
  assert.deepEqual(lines, []);
});

test("a run of failures after an answer logs one could-not-ask line with the reason", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, lines, visible } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: true });
  await visible();
  await fail(ask.calls[1], new Error("offline"));
  await visible();
  await fail(ask.calls[2], new Error("offline"));
  await visible();
  await answer(ask.calls[3], {});
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`\\[tunnel-watch\\] could not ask whether the server sees proxy ${ID8}: .*offline`));
});

// --- The hint never touches the player ---

test("the watch waits for no reply to a hint", { ...BOUND, todo: "AC-13" }, async (t) => {
  const { ask, target, visible, online } = await setup(t);
  target.reportTunnelUnseen = () => { target.hints += 1; return new Promise(() => {}); };
  await visible();
  await answer(ask.calls[0], { seen: false });
  await online();
  await answer(ask.calls[1], { seen: false });
  assert.equal(target.hints, 2);
});

test("a hint that throws does not stop the next check", { ...BOUND, todo: "AC-13" }, async (t) => {
  const { ask, target, visible, online } = await setup(t);
  target.reportTunnelUnseen = () => { target.hints += 1; throw new Error("channel gone"); };
  await visible();
  await answer(ask.calls[0], { seen: false });
  await online();
  assert.equal(ask.calls.length, 2);
  assert.equal(target.hints, 1);
});

test("the watch uses nothing of the proxy but its id, its openness and the hint", { ...BOUND, todo: "AC-13" }, async (t) => {
  const { ask, touched, visible, online } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: false });
  await online();
  await answer(ask.calls[1], { seen: true });
  const allowed = new Set(["proxyId", "isOpen", "reportTunnelUnseen"]);
  assert.deepEqual([...touched].filter((key) => !allowed.has(key)), []);
});

test("the watch module imports nothing of the player, session, transport, ledger or components", { ...BOUND, todo: "AC-13" }, async () => {
  const source = await readFile(new URL("../public/domain/tunnel-watch.js", import.meta.url), "utf8");
  const specifiers = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^"'`;]*?(?:from\s*)?["']([^"']+)["']/g)].map((match) => match[1]);
  const forbidden = /hls-player|torrent-session|playback|transport|webrtc-proxy|request-demand|ledger|wait-trace|player|session|components\//i;
  assert.deepEqual(specifiers.filter((specifier) => forbidden.test(specifier)), []);
  assert.equal(/\bimport\s*\(/.test(source), false, "no dynamic import either");
});
