/**
 * @file The page asks the server whether it still lists the proxy it watches
 * through, and tells the proxy when it does not (torrent-tv/meta#541). The
 * module is run alone: the proxy, `ask`, the clock, the two event targets and
 * the log are fakes. The check period is injected through `timing`; no test
 * names or imports the production value. Time moves only when a test advances
 * the fake clock.
 */

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const BOUND = { timeout: 5_000 };
/** The period these tests inject through `timing.intervalMs`. */
const INTERVAL = 1_000;
const ID = "abcdefgh1234567890";
const ID8 = "abcdefgh";
const OTHER_ID = "zyxwvuts0987654321";
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A scheduler and a clock the test moves by hand. */
function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  return {
    timing: {
      intervalMs: INTERVAL,
      now: () => now,
      setTimeout(fn, ms) { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
      clearTimeout(id) { timers.delete(id); }
    },
    pending: () => timers.size,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await flush();
      }
      now = end;
      await flush();
    }
  };
}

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

/** The watch over fakes, started unless `start: false`; the module is loaded here so a missing file fails this test. */
async function setup(t, { proxy: first = fakeProxy(), start = true } = {}) {
  const { createTunnelWatch } = await import("../public/domain/tunnel-watch.js");
  const clock = fakeClock();
  const ask = fakeAsk();
  const lines = [];
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const window = new EventTarget();
  const state = { current: first.proxy };
  const watch = createTunnelWatch({
    getProxy: () => state.current,
    ask,
    timing: clock.timing,
    env: { document, window },
    log: (...parts) => lines.push(parts.join(" "))
  });
  t.after(() => watch.stop());
  if (start) watch.start();
  return {
    watch, clock, ask, lines, document, window,
    proxy: first.proxy, target: first.target, touched: first.touched,
    setProxy(proxy) { state.current = proxy; },
    async visible() { document.visibilityState = "visible"; document.dispatchEvent(new Event("visibilitychange")); await flush(); },
    async hidden() { document.visibilityState = "hidden"; document.dispatchEvent(new Event("visibilitychange")); await flush(); },
    async online() { window.dispatchEvent(new Event("online")); await flush(); }
  };
}

// --- When the page asks ---

test("the timer asks about the proxy in hand one interval after start and not before", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask } = await setup(t);
  await clock.advance(INTERVAL - 1);
  assert.equal(ask.calls.length, 0);
  await clock.advance(1);
  assert.equal(ask.calls.length, 1);
  assert.equal(ask.calls[0].id, ID);
  assert.ok(ask.calls[0].signal instanceof AbortSignal);
});

test("the timer keeps asking every interval while the proxy is in hand", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask } = await setup(t);
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: true });
  await clock.advance(INTERVAL);
  await answer(ask.calls[1], { seen: true });
  await clock.advance(INTERVAL);
  assert.equal(ask.calls.length, 3);
});

test("the tab becoming visible asks", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { ask, visible } = await setup(t);
  await visible();
  assert.equal(ask.calls.length, 1);
  assert.equal(ask.calls[0].id, ID);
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
});

test("visible, online and the timer inside one interval ask once", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, visible, online } = await setup(t);
  await visible();
  await online();
  await answer(ask.calls[0], { seen: true });
  await visible();
  await online();
  await clock.advance(INTERVAL - 1);
  await visible();
  await online();
  assert.equal(ask.calls.length, 1);
});

test("the next check goes exactly one interval after the start of the previous", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, visible } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: true });
  await clock.advance(INTERVAL - 1);
  assert.equal(ask.calls.length, 1);
  await clock.advance(1);
  assert.equal(ask.calls.length, 2);
});

test("a trigger while the first answer is still out asks nothing", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, visible, online } = await setup(t);
  await visible();
  assert.equal(ask.calls.length, 1);
  await online();
  await clock.advance(INTERVAL - 1);
  await visible();
  assert.equal(ask.calls.length, 1);
});

test("a question with no answer is abandoned when the next is due, and the next goes", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask } = await setup(t);
  await clock.advance(INTERVAL);
  assert.equal(ask.calls.length, 1);
  await clock.advance(INTERVAL - 1);
  assert.equal(ask.calls[0].signal.aborted, false);
  assert.equal(ask.calls.length, 1);
  await clock.advance(1);
  assert.equal(ask.calls[0].signal.aborted, true);
  assert.equal(ask.calls.length, 2);
  assert.equal(ask.calls[1].signal.aborted, false);
});

test("an abandoned question that is answered later sends nothing", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, target } = await setup(t);
  await clock.advance(INTERVAL);
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 0);
});

// --- What the answer does ---

test("an answer that the server sees the proxy sends nothing to it", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, target } = await setup(t);
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: true });
  assert.equal(target.hints, 0);
});

test("an answer that the server does not see the proxy sends it one hint", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, target } = await setup(t);
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 1);
});

test("an answer for a proxy that is no longer the one in hand is dropped", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, target, setProxy } = await setup(t);
  const other = fakeProxy(OTHER_ID);
  await clock.advance(INTERVAL);
  setProxy(other.proxy);
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 0);
  assert.equal(other.target.hints, 0);
});

test("an answer for a proxy that is no longer open sends nothing", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, target } = await setup(t);
  await clock.advance(INTERVAL);
  target.isOpen = false;
  await answer(ask.calls[0], { seen: false });
  assert.equal(target.hints, 0);
});

const NOT_ANSWERS = [
  ["a rejected question", (call) => fail(call, new Error("offline"))],
  ["an empty answer", (call) => answer(call, {})],
  ["a seen that is a string", (call) => answer(call, { seen: "yes" })],
  ["a seen that is a number", (call) => answer(call, { seen: 0 })],
  ["a null answer", (call) => answer(call, null)]
];
for (const [name, respond] of NOT_ANSWERS) {
  test(`${name} sends nothing and the next check goes ahead`, { ...BOUND, todo: "AC-12" }, async (t) => {
    const { clock, ask, target } = await setup(t);
    await clock.advance(INTERVAL);
    await respond(ask.calls[0]);
    assert.equal(target.hints, 0);
    await clock.advance(INTERVAL);
    assert.equal(ask.calls.length, 2);
  });
}

// --- No proxy in hand ---

test("with no proxy in hand nothing is asked and no timer is left running", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, setProxy, visible, online } = await setup(t);
  setProxy(null);
  await clock.advance(INTERVAL * 3);
  await visible();
  await online();
  assert.equal(ask.calls.length, 0);
  assert.equal(clock.pending(), 0);
});

test("a proxy that is not open is not asked about", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, visible } = await setup(t, { proxy: fakeProxy(ID, { open: false }) });
  await clock.advance(INTERVAL * 3);
  await visible();
  assert.equal(ask.calls.length, 0);
  assert.equal(clock.pending(), 0);
});

test("the timer stops when the proxy in hand is gone", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, setProxy } = await setup(t);
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: true });
  setProxy(null);
  await clock.advance(INTERVAL * 3);
  assert.equal(ask.calls.length, 1);
  assert.equal(clock.pending(), 0);
});

test("an event that finds no proxy in hand leaves no timer pending", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, setProxy, visible } = await setup(t);
  assert.equal(clock.pending(), 1, "the timer runs while the proxy is in hand");
  setProxy(null);
  await visible();
  assert.equal(clock.pending(), 0);
});

test("the timer runs again once a proxy is in hand and an event asks", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, setProxy, visible } = await setup(t);
  setProxy(null);
  await clock.advance(INTERVAL);
  assert.equal(clock.pending(), 0);
  setProxy(fakeProxy().proxy);
  await visible();
  assert.equal(ask.calls.length, 1);
  await answer(ask.calls[0], { seen: true });
  await clock.advance(INTERVAL);
  assert.equal(ask.calls.length, 2);
});

test("stop removes the event listeners and the timer", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { watch, clock, ask, visible, online } = await setup(t);
  watch.stop();
  await visible();
  await online();
  await clock.advance(INTERVAL * 3);
  assert.equal(ask.calls.length, 0);
  assert.equal(clock.pending(), 0);
});

// --- What the page logs ---

test("true, false, false, true logs two lines: the first false and the return", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, lines } = await setup(t);
  for (const seen of [true, false, false, true]) {
    await clock.advance(INTERVAL);
    await answer(ask.calls.at(-1), { seen });
  }
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`\\[tunnel-watch\\] the server does not see proxy ${ID8}; told the proxy`));
  assert.match(lines[1], new RegExp(`\\[tunnel-watch\\] the server sees proxy ${ID8} again after ${2 * INTERVAL}ms`));
});

test("a log line names the proxy by its first 8 characters only", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, lines } = await setup(t);
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: false });
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(ID8));
  assert.equal(lines[0].includes(ID.slice(0, 9)), false);
});

test("answers that do not change the state log nothing", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, lines } = await setup(t);
  for (let index = 0; index < 3; index += 1) {
    await clock.advance(INTERVAL);
    await answer(ask.calls.at(-1), { seen: true });
  }
  assert.deepEqual(lines, []);
});

test("a run of failures after an answer logs one could-not-ask line with the reason", { ...BOUND, todo: "AC-12" }, async (t) => {
  const { clock, ask, lines } = await setup(t);
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: true });
  await clock.advance(INTERVAL);
  await fail(ask.calls[1], new Error("offline"));
  await clock.advance(INTERVAL);
  await fail(ask.calls[2], new Error("offline"));
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`\\[tunnel-watch\\] could not ask whether the server sees proxy ${ID8}: .*offline`));
});

// --- The hint never touches the player ---

test("a hint is sent for every false answer and the watch waits for no reply", { ...BOUND, todo: "AC-13" }, async (t) => {
  const { clock, ask, target } = await setup(t);
  target.reportTunnelUnseen = () => { target.hints += 1; return new Promise(() => {}); };
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: false });
  await clock.advance(INTERVAL);
  await answer(ask.calls[1], { seen: false });
  assert.equal(target.hints, 2);
});

test("a hint that throws does not stop the next check", { ...BOUND, todo: "AC-13" }, async (t) => {
  const { clock, ask, target } = await setup(t);
  target.reportTunnelUnseen = () => { target.hints += 1; throw new Error("channel gone"); };
  await clock.advance(INTERVAL);
  await answer(ask.calls[0], { seen: false });
  await clock.advance(INTERVAL);
  assert.equal(ask.calls.length, 2);
  assert.equal(target.hints, 1);
});

test("the watch uses nothing of the proxy but its id, its openness and the hint", { ...BOUND, todo: "AC-13" }, async (t) => {
  const { clock, ask, touched, visible } = await setup(t);
  await visible();
  await answer(ask.calls[0], { seen: false });
  await clock.advance(INTERVAL);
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
