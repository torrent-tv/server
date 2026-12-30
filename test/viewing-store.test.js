/**
 * @file The viewer's store of the page and the wait for the answer to a seek (torrent-tv/meta#574, stage 3): each exit of
 * `whenAnswered`, `untilAnswered` and `ended`, over the contract's own stores on both sides, fake connections and a fake clock.
 * And what the page is told of the proxy's facts (stage 4): the advice, and the sessions that have ended. And which connection
 * the stores of the open file are read over; what is shown of them is in `material-replicas.test.js`.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { eventFrom } from "./fixtures/contract-events.js";
import { chapter, chaptersStore, line, trackStore } from "./fixtures/material-stores.js";
import { ViewingProcess } from "./fixtures/viewing-proxy.js";

const module = await import("../public/domain/viewing-store.js").catch((missing) => ({ missing }));
const material = await import("../public/domain/material-replicas.js").catch((missing) => ({ missing }));

const SOURCE = "/viewers/viewer-1";
const WINDOW_MS = 60_000;
const FILM = { sourceKey: "torrent:abc", fileIndex: 2 };
const NOT_ANSWERED = "the seek was not answered";
const REFUSED_STORE = "the proxy's store was refused";

/** Lets every delivery that needs no timer arrive; a synchronization is several messages in turn, each in a task of its own. */
async function settled() {
  for (let turn = 0; turn < 16; turn += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

class FakeClock {
  time = Date.UTC(2026, 11, 25);
  #timers = new Map();
  #last = 0;
  now = () => this.time;
  setTimer = (run, ms) => {
    this.#last += 1;
    this.#timers.set(this.#last, { run, at: this.time + ms });
    return this.#last;
  };
  clearTimer = (id) => { this.#timers.delete(id); };
  async advance(ms) {
    const end = this.time + ms;
    for (;;) {
      await settled();
      const next = [...this.#timers].filter(([, { at }]) => at <= end).sort(([, a], [, b]) => a.at - b.at)[0];
      if (!next) break;
      const [id, { run, at }] = next;
      this.#timers.delete(id);
      this.time = Math.max(this.time, at);
      run();
    }
    this.time = end;
    await settled();
  }
}

/** Follows a promise without waiting for it, so that one that never settles fails an assertion and hangs nothing. */
function follow(promise) {
  const outcome = { state: "waiting", value: undefined, error: undefined };
  promise.then(
    (value) => { Object.assign(outcome, { state: "resolved", value }); },
    (error) => { Object.assign(outcome, { state: "rejected", error }); }
  );
  return outcome;
}

/** The page's store with the connections of a test. */
class Page {
  clock = new FakeClock();
  lines = [];
  failed = [];
  /** Each advice the page was told, and each list of ended sessions. */
  advised = [];
  ended = [];
  /** Each snapshot of the chapters the page was told. */
  chapters = [];
  /** The id of each store of the file whose reader was closed. */
  closed = [];
  leavesOutSeeks = false;
  #links = [];

  constructor(t) {
    assert.equal(module.missing, undefined, `public/domain/viewing-store.js does not load: ${module.missing?.message}`);
    this.store = module.createViewingStore({
      source: SOURCE,
      createWriter: (options) => {
        const writer = createWriter(options);
        const set = (fact, value) => (fact === "seek" && this.leavesOutSeeks ? false : writer.set(fact, value));
        return new Proxy(writer, { get: (target, name) => (name === "set" ? set : target[name]) });
      },
      createReader,
      createMaterialReplicas: (options) => material.createMaterialReplicas({
        ...options,
        createReader: (made) => {
          const reader = options.createReader(made);
          const { close } = reader;
          return Object.assign(reader, { close: () => { this.closed.push(made.subject); close(); } });
        }
      }),
      log: (line) => { this.lines.push(line); },
      now: this.clock.now,
      randomUUID,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer
    });
    this.store.onConnectionFailed = (connection, reason) => { this.failed.push({ connection, reason }); };
    this.store.onAdvice = (advice) => { this.advised.push(advice); };
    this.store.onSessionsEnded = (ids) => { this.ended.push([...ids]); };
    this.store.onChapters = (snapshot) => { this.chapters.push(structuredClone(snapshot)); };
    t.after(() => { for (const link of this.#links) link.lose(); });
  }

  /** The lines about seeks, without the `[sync]` ones of the contract's package. */
  get seekLines() { return this.lines.filter((line) => line.startsWith("[seek]")); }

  open(positionSeconds = 0, file = FILM) {
    return this.store.openFile({ ...file, positionSeconds, paused: false });
  }

  seek(positionSeconds) {
    const { id, ended } = this.store.seek(positionSeconds);
    return { id, ended: follow(ended) };
  }

  /**
   * Opens one control channel between the store and a process.
   *
   * @param {ViewingProcess} process
   * @param {{ mediaReplaced?: boolean }} [options]
   */
  async connect(process, { mediaReplaced = true } = {}) {
    let isUp = true;
    const pageEnd = {
      sent: [], closes: 0, holdsMessages: false,
      send: (message) => {
        pageEnd.sent.push(structuredClone(message));
        const { type, subject, data } = structuredClone(message);
        setImmediate(() => { if (isUp) process.receive(proxyEnd, eventFrom(SOURCE, type, data, { subject })); });
      },
      close: () => { pageEnd.closes += 1; },
      messagesWaiting: async () => pageEnd.holdsMessages
    };
    const undelivered = [];
    const deliver = (event) => { setImmediate(() => { if (isUp) this.store.receive(pageEnd, event); }); };
    const proxyEnd = {
      send: (event) => {
        const copy = structuredClone(event);
        if (pageEnd.holdsMessages) undelivered.push(copy);
        else deliver(copy);
      },
      close: () => {}
    };
    const link = {
      connection: pageEnd,
      lose: ({ whole = true } = {}) => {
        if (!isUp) return;
        isUp = false;
        process.disconnected(proxyEnd);
        this.store.disconnected(pageEnd, { whole });
      },
      /** The page handles what its transport held while it slept. */
      handleMessages: () => {
        pageEnd.holdsMessages = false;
        for (const event of undelivered.splice(0)) deliver(event);
      }
    };
    this.#links.push(link);
    process.connected(proxyEnd);
    this.store.connected(pageEnd, { mediaReplaced });
    await settled();
    return link;
  }

  /** Every `[seek] waits` line is followed by one line of its end before the next of the same id. */
  assertWaitsPaired() {
    const open = new Set();
    for (const line of this.seekLines) {
      const [, word, id] = /^\[seek\] (waits|wait) id=(\S+)/.exec(line) ?? [];
      if (word === "waits") {
        assert.equal(open.has(id), false, `two waits of ${id} are open`);
        open.add(id);
      } else if (word === "wait") {
        assert.equal(open.delete(id), true, `an end without a wait: ${line}`);
      }
    }
    assert.deepEqual([...open], [], "each wait has its end");
  }
}

const silent = (t, clock) => {
  const process = new ViewingProcess({ answers: false, now: clock.now });
  t.after(() => { process.close(); });
  return process;
};
const answering = (t, clock) => Object.assign(silent(t, clock), { answers: true });
const report = (seekId, positionSeconds) => ({ seekId, positionSeconds, playing: true, waiting: false });

test("three seeks made without a connection: the proxy gets the last one alone", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  page.open(0);
  page.seek(100);
  page.seek(200);
  const last = page.seek(300);
  await page.connect(proxy);
  assert.deepEqual(proxy.seeks, [{ id: last.id, positionSeconds: 300 }]);
  assert.deepEqual(proxy.first.file, FILM);
  assert.equal(proxy.first.paused, false);
});

test("a seek and the last report made without a connection arrive together in the first synchronization", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  page.open(0);
  const { id } = page.seek(300);
  assert.equal(page.store.set("report", report(id, 301)), true);
  assert.equal(page.store.set("report", report(id, 302)), true);
  await page.connect(proxy);
  assert.deepEqual(proxy.first.seek, { id, positionSeconds: 300 });
  assert.deepEqual(proxy.reports.map(({ positionSeconds }) => positionSeconds), [302]);
});

test("a process that never held the viewer gets the seek of before and the later report", async (t) => {
  const page = new Page(t);
  page.open(0);
  const { id } = page.seek(600);
  const link = await page.connect(answering(t, page.clock));
  page.store.set("report", report(id, 2_700));
  link.lose();
  const restarted = silent(t, page.clock);
  await page.connect(restarted);
  assert.deepEqual(restarted.first.seek, { id, positionSeconds: 600 });
  assert.equal(restarted.first.report.positionSeconds, 2_700);
  assert.deepEqual(restarted.seeks.map((seek) => seek.id), [id], "no new seek is written for it");
});

test("an adopted seek ends its wait and opens the loading", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  const start = follow(page.store.whenAnswered(new AbortController().signal));
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  assert.deepEqual([seek.ended.state, start.state, load.state], ["waiting", "waiting", "waiting"]);
  await page.clock.advance(1_250);
  proxy.answer();
  await settled();
  assert.deepEqual([seek.ended.value, start.state, load.state], ["adopted", "resolved", "resolved"]);
  assert.deepEqual(page.seekLines.slice(-2),
    [`[seek] waits id=${seek.id} position=500 for=answer`, `[seek] wait id=${seek.id} ended=adopted ms=1250`]);
  page.assertWaitsPaired();
});

test("a refused seek fails its wait and the start, and the player's load goes on waiting", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  const start = follow(page.store.whenAnswered(new AbortController().signal));
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  proxy.answer({ adopted: false });
  await settled();
  for (const outcome of [seek.ended, start]) {
    assert.equal(outcome.state, "rejected");
    assert.ok(outcome.error instanceof module.SeekRefusedError);
    assert.equal(outcome.error.canRetry, true);
  }
  assert.equal(load.state, "waiting");
  assert.equal(page.seekLines.at(-1), `[seek] wait id=${seek.id} ended=failed ms=0 reason=failed`);
});

test("a start asked for after the refusal is refused too", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  page.seek(500);
  await settled();
  proxy.answer({ adopted: false });
  await settled();
  const start = follow(page.store.whenAnswered(new AbortController().signal));
  await settled();
  assert.ok(start.error instanceof module.SeekRefusedError);
});

test("Retry after a refusal writes a new seek into the same store, and its answer lets the waiting load go", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const refused = page.seek(500);
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  proxy.answer({ adopted: false });
  await settled();
  const { viewing } = proxy;
  page.open(500);
  await settled();
  assert.notEqual(page.store.present.id, refused.id);
  assert.equal(page.store.present.positionSeconds, 500);
  assert.equal(proxy.viewing, viewing);
  assert.equal(load.state, "waiting");
  proxy.answer();
  await settled();
  assert.equal(load.state, "resolved");
});

test("an answer to the seek before, adopted or refused, says nothing about the present one", async (t) => {
  for (const adopted of [true, false]) {
    const page = new Page(t);
    const proxy = silent(t, page.clock);
    await page.connect(proxy);
    page.open(0);
    const before = page.seek(100);
    const present = page.seek(500);
    const start = follow(page.store.whenAnswered(new AbortController().signal));
    const load = follow(page.store.untilAnswered(new AbortController().signal));
    await settled();
    const written = page.lines.length;
    proxy.answer({ id: before.id, adopted });
    await settled();
    assert.deepEqual([present.ended.state, start.state, load.state], ["waiting", "waiting", "waiting"], `adopted: ${adopted}`);
    assert.deepEqual(page.lines.slice(written).filter((line) => line.startsWith("[seek]")), []);
  }
});

test("an answer given to another store of the page opens nothing", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  await settled();
  proxy.answer({ viewing: randomUUID() });
  await settled();
  assert.equal(seek.ended.state, "waiting");
  proxy.answer();
  await settled();
  assert.equal(seek.ended.value, "adopted");
});

test("a second seek ends the first wait, and who asked before it waits for the second", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const first = page.seek(100);
  const start = follow(page.store.whenAnswered(new AbortController().signal));
  await page.clock.advance(400);
  const second = page.seek(500);
  await settled();
  assert.equal(first.ended.value, "superseded");
  assert.equal(start.state, "waiting");
  assert.deepEqual(page.seekLines.slice(-2),
    [`[seek] wait id=${first.id} ended=superseded ms=400`, `[seek] waits id=${second.id} position=500 for=answer`]);
  proxy.answer();
  await settled();
  assert.equal(start.state, "resolved");
  assert.equal(second.ended.value, "adopted");
});

test("closing the file, or opening another one, ends the wait as superseded", async (t) => {
  for (const close of [(page) => page.store.closeFile(), (page) => page.open(0, { ...FILM, fileIndex: 3 })]) {
    const page = new Page(t);
    const proxy = silent(t, page.clock);
    await page.connect(proxy);
    page.open(0);
    const seek = page.seek(500);
    await settled();
    const { viewing } = proxy;
    close(page);
    await settled();
    assert.equal(seek.ended.value, "superseded");
    assert.match(page.seekLines.find((line) => line.startsWith(`[seek] wait id=${seek.id}`)), /ended=superseded/);
    if (page.store.present) assert.notEqual(proxy.viewing, viewing, "another file has another store");
  }
});

test("a closed file has no present seek and no place", (t) => {
  const page = new Page(t);
  page.open(300);
  page.store.closeFile();
  assert.equal(page.store.present, null);
  assert.equal(page.store.place(FILM.fileIndex), null);
});

test("each way to ask ends with an AbortError when its own signal aborts, and the seek waits on", async (t) => {
  const page = new Page(t);
  await page.connect(silent(t, page.clock));
  page.open(0);
  const seek = page.seek(500);
  for (const ask of ["whenAnswered", "untilAnswered"]) {
    const cancel = new AbortController();
    const asked = follow(page.store[ask](cancel.signal));
    const askedLate = follow(page.store[ask](AbortSignal.abort()));
    await settled();
    assert.equal(asked.state, "waiting");
    assert.equal(askedLate.error?.name, "AbortError");
    cancel.abort();
    await settled();
    assert.equal(asked.error?.name, "AbortError", ask);
  }
  assert.equal(seek.ended.state, "waiting");
});

test("a lost connection fails the start as a loss and leaves the seek and the load waiting for the next one", async (t) => {
  const page = new Page(t);
  const link = await page.connect(silent(t, page.clock));
  page.open(0);
  const seek = page.seek(500);
  const start = follow(page.store.whenAnswered(new AbortController().signal));
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  link.lose();
  await settled();
  assert.equal(start.error?.code, "TRANSPORT_LOST");
  assert.notEqual(start.error.name, "AbortError");
  assert.deepEqual([seek.ended.state, load.state], ["waiting", "waiting"]);
  await page.connect(answering(t, page.clock));
  assert.deepEqual([seek.ended.value, load.state], ["adopted", "resolved"]);
  page.assertWaitsPaired();
});

test("a start asked for with no connection open fails as a loss", async (t) => {
  const page = new Page(t);
  page.open(0);
  const start = follow(page.store.whenAnswered(new AbortController().signal));
  await settled();
  assert.equal(start.error?.code, "TRANSPORT_LOST");
});

test("the control connection alone lost during a wait fails nothing, and the rebuilt one brings the answer", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  const link = await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  const start = follow(page.store.whenAnswered(new AbortController().signal));
  link.lose({ whole: false });
  await settled();
  assert.equal(start.state, "waiting");
  await page.connect(proxy, { mediaReplaced: false });
  proxy.answer();
  await settled();
  assert.deepEqual([start.state, seek.ended.value], ["resolved", "adopted"]);
});

test("an answered seek stays answered while only the control connection is away", async (t) => {
  const page = new Page(t);
  const link = await page.connect(answering(t, page.clock));
  page.open(0);
  page.seek(500);
  await settled();
  const written = page.lines.length;
  link.lose({ whole: false });
  const away = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  assert.equal(away.state, "resolved");
  await page.connect(silent(t, page.clock), { mediaReplaced: false });
  const back = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  assert.equal(back.state, "resolved");
  assert.deepEqual(page.lines.slice(written).filter((line) => line.startsWith("[seek]")), []);
});

test("an answered seek waits again once the media connection is replaced, and an old answer does not count", async (t) => {
  const page = new Page(t);
  const link = await page.connect(answering(t, page.clock));
  page.open(0);
  const { id } = page.seek(500);
  await settled();
  link.lose();
  await settled();
  assert.equal(page.seekLines.at(-1), `[seek] waits id=${id} position=500 for=connection`);
  const restarted = silent(t, page.clock);
  await page.connect(restarted);
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  assert.equal(load.state, "waiting");
  restarted.answer();
  await settled();
  assert.equal(load.state, "resolved");
  assert.match(page.seekLines.at(-1), new RegExp(`^\\[seek\\] wait id=${id} ended=adopted ms=`));
  page.assertWaitsPaired();
});

test("a proxy of a reconnect that refuses a seek answered before fails the start", async (t) => {
  const page = new Page(t);
  const link = await page.connect(answering(t, page.clock));
  page.open(0);
  page.seek(500);
  await settled();
  link.lose();
  const other = silent(t, page.clock);
  await page.connect(other);
  const start = follow(page.store.whenAnswered(new AbortController().signal));
  other.answer({ adopted: false });
  await settled();
  assert.ok(start.error instanceof module.SeekRefusedError);
  assert.match(page.seekLines.at(-1), /ended=failed ms=\d+ reason=failed$/);
});

test("60 s without the answer give the connection up once, not a millisecond earlier", async (t) => {
  const page = new Page(t);
  const { connection } = await page.connect(silent(t, page.clock));
  page.open(0);
  await page.clock.advance(20_000);
  const seek = page.seek(500);
  await page.clock.advance(WINDOW_MS - 1);
  assert.deepEqual(page.failed, []);
  await page.clock.advance(1);
  assert.deepEqual(page.failed, [{ connection, reason: NOT_ANSWERED }]);
  assert.equal(page.seekLines.at(-1), `[seek] unanswered id=${seek.id} ms=60000`);
  await page.clock.advance(WINDOW_MS);
  assert.equal(page.failed.length, 1);
  assert.equal(seek.ended.state, "waiting", "the next connection may still answer it");
});

test("a connection that opened after the seek has its own 60 s", async (t) => {
  const page = new Page(t);
  page.open(0);
  page.seek(500);
  await page.clock.advance(WINDOW_MS * 2);
  const first = await page.connect(silent(t, page.clock));
  await page.clock.advance(WINDOW_MS - 1);
  assert.deepEqual(page.failed, []);
  await page.clock.advance(1);
  assert.deepEqual(page.failed.map(({ connection }) => connection), [first.connection]);
  first.lose();
  await page.clock.advance(10_000);
  const second = await page.connect(silent(t, page.clock));
  await page.clock.advance(WINDOW_MS);
  assert.deepEqual(page.failed.map(({ connection }) => connection), [first.connection, second.connection]);
});

test("a control connection built again beside the same media connection does not renew the 60 s", async (t) => {
  const page = new Page(t);
  const link = await page.connect(silent(t, page.clock));
  page.open(0);
  page.seek(500);
  await page.clock.advance(40_000);
  link.lose({ whole: false });
  const rebuilt = await page.connect(silent(t, page.clock), { mediaReplaced: false });
  await page.clock.advance(20_000);
  assert.deepEqual(page.failed, [{ connection: rebuilt.connection, reason: NOT_ANSWERED }]);
});

test("an answered seek is not judged by the 60 s", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  page.seek(500);
  await page.clock.advance(WINDOW_MS - 1);
  proxy.answer();
  await page.clock.advance(WINDOW_MS * 2);
  assert.deepEqual(page.failed, []);
});

test("a page that slept handles the answer it was sent and keeps the connection", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  const link = await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  await settled();
  link.connection.holdsMessages = true;
  proxy.answer();
  page.clock.time += 5 * WINDOW_MS;
  await page.clock.advance(0);
  assert.deepEqual(page.failed, [], "judged while the transport holds messages");
  link.handleMessages();
  await page.clock.advance(WINDOW_MS);
  assert.deepEqual(page.failed, []);
  assert.equal(seek.ended.value, "adopted");
});

test("held messages without the answer among them give the connection up once they are handled", async (t) => {
  const page = new Page(t);
  const link = await page.connect(silent(t, page.clock));
  page.open(0);
  page.seek(500);
  await settled();
  link.connection.holdsMessages = true;
  await page.clock.advance(WINDOW_MS);
  assert.deepEqual(page.failed, []);
  link.handleMessages();
  await page.clock.advance(WINDOW_MS);
  assert.deepEqual(page.failed.map(({ reason }) => reason), [NOT_ANSWERED]);
});

test("a refused store of the proxy gives up each connection, one the page has not moved to included", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  const inUse = await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  const trial = await page.connect(proxy, { mediaReplaced: false });
  proxy.spoils = true;
  proxy.answer();
  await settled();
  assert.deepEqual(new Set(page.failed.map(({ connection }) => connection)), new Set([inUse.connection, trial.connection]));
  assert.deepEqual(page.failed.map(({ reason }) => reason), [REFUSED_STORE, REFUSED_STORE]);
  assert.ok(page.lines.some((line) => line.startsWith("[sync] refused type=viewing.sync")));
  assert.equal(seek.ended.state, "waiting");
});

test("a seek the store leaves out fails at once and sends nothing", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const before = page.seek(100);
  await settled();
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  page.leavesOutSeeks = true;
  const seek = page.seek(500);
  await settled();
  assert.ok(seek.ended.error instanceof module.SeekRefusedError);
  assert.equal(seek.ended.error.canRetry, true);
  assert.match(page.seekLines.at(-1), new RegExp(`^\\[seek\\] wait id=${seek.id} ended=failed ms=0 reason=left-out$`));
  assert.deepEqual(proxy.facts.seek, { id: before.id, positionSeconds: 100 });
  proxy.answer();
  await settled();
  assert.equal(load.state, "waiting", "the answer to the seek before loads nothing");
});

test("Retry after a seek that was left out opens the file into a new store", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  await settled();
  const { viewing } = proxy;
  page.leavesOutSeeks = true;
  page.seek(500);
  await settled();
  page.leavesOutSeeks = false;
  page.open(500);
  await settled();
  assert.notEqual(proxy.viewing, viewing);
  assert.equal(proxy.facts.seek.positionSeconds, 500);
});

test("reconnects that give up end the wait as connection-lost and keep the store for Retry", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  const link = await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  await settled();
  const { viewing } = proxy;
  link.lose();
  await page.clock.advance(5_000);
  page.store.giveUp();
  await settled();
  assert.equal(seek.ended.value, "connection-lost");
  assert.equal(page.seekLines.at(-1), `[seek] wait id=${seek.id} ended=connection-lost ms=5000`);
  page.open(500);
  await settled();
  assert.equal(page.store.present.id, seek.id, "Retry goes on with the same seek");
  assert.equal(page.seekLines.at(-1), `[seek] waits id=${seek.id} position=500 for=connection`);
  const restarted = answering(t, page.clock);
  await page.connect(restarted);
  assert.deepEqual([restarted.viewing, restarted.seeks], [viewing, [{ id: seek.id, positionSeconds: 500 }]]);
  page.assertWaitsPaired();
});

test("a seek after the reconnects gave up ends at once, and Retry waits for it", async (t) => {
  const page = new Page(t);
  page.open(0);
  page.store.giveUp();
  const seek = page.seek(900);
  await settled();
  assert.equal(seek.ended.value, "connection-lost");
  assert.deepEqual(page.seekLines.slice(-2),
    [`[seek] waits id=${seek.id} position=900 for=connection`, `[seek] wait id=${seek.id} ended=connection-lost ms=0`]);
  page.open(page.store.place(FILM.fileIndex));
  const proxy = answering(t, page.clock);
  await page.connect(proxy);
  assert.deepEqual(proxy.seeks, [{ id: seek.id, positionSeconds: 900 }]);
  page.assertWaitsPaired();
});

test("a seek during a reconnect ends the wait before it, and the next connection gets it alone", async (t) => {
  const page = new Page(t);
  const link = await page.connect(silent(t, page.clock));
  page.open(0);
  const before = page.seek(100);
  link.lose();
  const present = page.seek(500);
  await settled();
  assert.equal(before.ended.value, "superseded");
  assert.equal(page.seekLines.at(-1), `[seek] waits id=${present.id} position=500 for=connection`);
  const next = answering(t, page.clock);
  await page.connect(next);
  assert.deepEqual(next.seeks, [{ id: present.id, positionSeconds: 500 }]);
  assert.equal(present.ended.value, "adopted");
});

test("the place is the report's while it names the present seek, else the seek's, and null for another file", async (t) => {
  const page = new Page(t);
  page.open(9);
  assert.equal(page.store.place(FILM.fileIndex), 9);
  page.store.set("report", report(page.store.present.id, 43));
  assert.equal(page.store.place(FILM.fileIndex), 43);
  page.seek(900);
  assert.equal(page.store.place(FILM.fileIndex), 900, "no report names the later seek yet");
  assert.equal(page.store.place(3), null);
});

test("the soundtrack is the fact as it was last written, and none before that", async (t) => {
  const page = new Page(t);
  assert.equal(page.store.soundtrack ?? null, null, "no file is open");
  page.open(0);
  assert.equal(page.store.soundtrack ?? null, null);
  assert.equal(page.store.set("soundtrack", { trackIndex: 0, browserPlays: true }), true);
  assert.deepEqual(page.store.soundtrack, { trackIndex: 0, browserPlays: true });
  page.store.set("soundtrack", { trackIndex: 1, browserPlays: false });
  assert.deepEqual(page.store.soundtrack, { trackIndex: 1, browserPlays: false });
});

test("the soundtrack stays over a connection that is replaced, and each process gets it with its first synchronization", async (t) => {
  const page = new Page(t);
  const link = await page.connect(answering(t, page.clock));
  page.open(0);
  page.store.set("soundtrack", { trackIndex: 1, browserPlays: false });
  link.lose();
  const next = answering(t, page.clock);
  await page.connect(next);
  assert.deepEqual(next.first?.soundtrack, { trackIndex: 1, browserPlays: false });
  assert.deepEqual(page.store.soundtrack, { trackIndex: 1, browserPlays: false });
});

test("another file, and none, has no soundtrack of the file before it", async (t) => {
  const page = new Page(t);
  page.open(0);
  page.store.set("soundtrack", { trackIndex: 1, browserPlays: true });
  assert.deepEqual(page.store.soundtrack, { trackIndex: 1, browserPlays: true });
  page.open(0, { ...FILM, fileIndex: 3 });
  assert.equal(page.store.soundtrack ?? null, null);
  page.store.set("soundtrack", { trackIndex: 1, browserPlays: true });
  page.store.closeFile();
  assert.equal(page.store.soundtrack ?? null, null);
});

test("a trial connection is waited for on its own answer while the one in use still counts for the load", async (t) => {
  const page = new Page(t);
  await page.connect(answering(t, page.clock));
  page.open(0);
  page.seek(500);
  await settled();
  const other = silent(t, page.clock);
  const trial = await page.connect(other, { mediaReplaced: false });
  const moved = follow(page.store.whenAnswered(new AbortController().signal, { connection: trial.connection }));
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  assert.deepEqual([moved.state, load.state], ["waiting", "resolved"]);
  other.answer();
  await settled();
  assert.equal(moved.state, "resolved");
});

test("a trial without the answer in 60 s is given up alone, and the seek stays answered", async (t) => {
  const page = new Page(t);
  await page.connect(answering(t, page.clock));
  page.open(0);
  page.seek(500);
  await settled();
  const trial = await page.connect(silent(t, page.clock), { mediaReplaced: false });
  const moved = follow(page.store.whenAnswered(new AbortController().signal, { connection: trial.connection }));
  await page.clock.advance(WINDOW_MS);
  assert.deepEqual(page.failed, [{ connection: trial.connection, reason: NOT_ANSWERED }]);
  trial.lose();
  await settled();
  assert.equal(moved.error?.code, "TRANSPORT_LOST");
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  assert.equal(load.state, "resolved");
});

test("once the page has moved to the trial, the end of the old connection changes nothing", async (t) => {
  const page = new Page(t);
  const old = await page.connect(answering(t, page.clock));
  page.open(0);
  page.seek(500);
  await settled();
  const trial = await page.connect(answering(t, page.clock), { mediaReplaced: false });
  page.store.adopted(trial.connection);
  old.lose();
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  assert.equal(load.state, "resolved");
  page.assertWaitsPaired();
});

test("closing the file ends a start that waits with an AbortError and lets the player's load go", async (t) => {
  for (const close of [(page) => page.store.closeFile(), (page) => page.open(0, { ...FILM, fileIndex: 3 })]) {
    const page = new Page(t);
    await page.connect(silent(t, page.clock));
    page.open(0);
    const start = follow(page.store.whenAnswered(new AbortController().signal));
    close(page);
    await settled();
    assert.equal(start.error?.name, "AbortError");
  }
  const page = new Page(t);
  page.open(0);
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  page.store.closeFile();
  await settled();
  assert.equal(load.state, "resolved", "without a store there is nothing to wait for");
});

test("a trial that refuses the seek fails its own wait, and the one in use keeps its answer", async (t) => {
  const page = new Page(t);
  await page.connect(answering(t, page.clock));
  page.open(0);
  page.seek(500);
  await settled();
  const other = silent(t, page.clock);
  const trial = await page.connect(other, { mediaReplaced: false });
  const moved = follow(page.store.whenAnswered(new AbortController().signal, { connection: trial.connection }));
  other.answer({ adopted: false });
  await settled();
  assert.ok(moved.error instanceof module.SeekRefusedError);
  assert.equal(page.store.present.state, "answered");
});

test("a wait for the answer on a connection that has ended fails as a loss, whatever the one in use has", async (t) => {
  const page = new Page(t);
  await page.connect(answering(t, page.clock));
  page.open(0);
  page.seek(500);
  await settled();
  const moved = follow(page.store.whenAnswered(new AbortController().signal, { connection: null }));
  await settled();
  assert.equal(moved.error?.code, "TRANSPORT_LOST");
});

test("the answer of a trial counts for the player only once the page has moved to it", async (t) => {
  const page = new Page(t);
  await page.connect(silent(t, page.clock));
  page.open(0);
  const seek = page.seek(500);
  const trial = await page.connect(answering(t, page.clock), { mediaReplaced: false });
  const load = follow(page.store.untilAnswered(new AbortController().signal));
  await settled();
  assert.deepEqual([seek.ended.state, load.state], ["waiting", "waiting"]);
  page.store.adopted(trial.connection);
  await settled();
  assert.deepEqual([seek.ended.value, load.state], ["adopted", "resolved"]);
  page.assertWaitsPaired();
});

test("Retry over a connection that has answered since the reconnects gave up waits no longer", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  page.seek(500);
  await settled();
  page.store.giveUp();
  proxy.answer();
  await settled();
  assert.equal(page.store.present.state, "given-up");
  page.open(0);
  assert.equal(page.store.present.state, "answered");
  page.assertWaitsPaired();
});

test("a file opened over an open connection reaches the proxy", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(300);
  await settled();
  assert.deepEqual(proxy.seeks.map(({ positionSeconds }) => positionSeconds), [300]);
});

test("held messages without the answer give the connection up as they are handled, not a window later", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  const link = await page.connect(proxy);
  page.open(0);
  page.seek(500);
  await settled();
  link.connection.holdsMessages = true;
  proxy.answer({ id: randomUUID() });
  await page.clock.advance(WINDOW_MS);
  assert.deepEqual(page.failed, []);
  link.handleMessages();
  await settled();
  assert.deepEqual(page.failed.map(({ reason }) => reason), [NOT_ANSWERED]);
});

test("an answer that arrives while the connection is being judged keeps it", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  const { connection } = await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  await settled();
  const { promise, resolve } = Promise.withResolvers();
  connection.messagesWaiting = () => promise;
  await page.clock.advance(WINDOW_MS);
  proxy.answer();
  await settled();
  resolve(false);
  await settled();
  assert.deepEqual(page.failed, []);
  assert.equal(seek.ended.value, "adopted");
});

test("a store refused on one connection gives up the others too, also one from which nothing bad has come", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  const inUse = await page.connect(proxy);
  page.open(0);
  page.seek(500);
  const trial = await page.connect(silent(t, page.clock), { mediaReplaced: false });
  proxy.spoils = true;
  proxy.answer();
  await settled();
  assert.deepEqual(new Set(page.failed.map(({ connection }) => connection)), new Set([inUse.connection, trial.connection]));
});

test("a fact written after the seek reaches the proxy as a change of its own, after it", async (t) => {
  const page = new Page(t);
  const changes = [];
  const proxy = new ViewingProcess({ answers: false, now: page.clock.now, onChange: (facts) => { changes.push(facts); } });
  t.after(() => { proxy.close(); });
  await page.connect(proxy);
  page.open(0);
  await settled();
  changes.length = 0;
  page.seek(500);
  assert.equal(page.store.set("paused", true), true);
  await settled();
  assert.deepEqual(changes, [["seek"], ["paused"]]);
});

test("a choice written twice is sent once", async (t) => {
  const page = new Page(t);
  const { connection } = await page.connect(silent(t, page.clock));
  page.open(0);
  assert.equal(page.store.set("subtitles", { fileIndex: 2, trackIndex: 1 }), true);
  await settled();
  const sent = connection.sent.length;
  assert.equal(page.store.set("subtitles", { fileIndex: 2, trackIndex: 1 }), true);
  await settled();
  assert.equal(connection.sent.length, sent);
});

test("a fact above the store's bound is left out and leaves the one before it", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const { id } = page.store.present;
  page.store.set("report", report(id, 10));
  const video = Array.from({ length: 257 }, (_, at) => ({ start: at, end: at + 0.5 }));
  assert.equal(page.store.set("report", { ...report(id, 20), bufferedRanges: { media: [], video, timestampOffsets: {} } }), false);
  await settled();
  assert.equal(proxy.facts.report.positionSeconds, 10);
  assert.equal(page.store.place(FILM.fileIndex), 10);
});

// --- the proxy's facts: the advice and the sessions that have ended -----------------------------------------------------

const OTHER_FILM = { sourceKey: "torrent:abc", fileIndex: 3 };
const LOWER = { sessionId: "s1", requestedHeight: 720, requestedUrgent: true };
const LOWEST = { sessionId: "s1", requestedHeight: 480, requestedUrgent: false, minimumBufferSeconds: 12, servingVerdict: { verdict: "does not fit" } };
const CONTENT = { sessionId: "s1", requestedHeight: 0, requestedUrgent: false };

async function writes(process, facts) {
  process.write(facts);
  await settled();
}

/** The page with the film open over a process that adopts each seek and has written these facts. */
async function watching(t, facts = {}) {
  const page = new Page(t);
  const proxy = answering(t, page.clock);
  const link = await page.connect(proxy);
  page.open(0);
  await settled();
  await writes(proxy, facts);
  return { page, proxy, link };
}

test("the advice is told once, as it was written, and again when it changes", async (t) => {
  const { page, proxy } = await watching(t, { advice: LOWER });
  assert.deepEqual(page.advised, [LOWER]);
  page.seek(500);
  await settled();
  assert.deepEqual(page.advised, [LOWER], "another fact has changed");
  await writes(proxy, { advice: LOWEST });
  assert.deepEqual(page.advised, [LOWER, LOWEST]);
});

const LOSSES = [
  { name: "the control connection", whole: false },
  { name: "the whole connection", whole: true }
];

for (const { name, whole } of LOSSES) {
  test(`advice that changed while ${name} was away is told once with the next one, the present advice alone`, async (t) => {
    const { page, proxy, link } = await watching(t, { advice: LOWER });
    link.lose({ whole });
    await writes(proxy, { advice: CONTENT });
    await writes(proxy, { advice: LOWEST });
    assert.deepEqual(page.advised, [LOWER]);
    await page.connect(proxy, { mediaReplaced: whole });
    assert.deepEqual(page.advised, [LOWER, LOWEST]);
  });

  test(`advice that has not changed while ${name} was away is not told again`, async (t) => {
    const { page, proxy, link } = await watching(t, { advice: LOWER });
    link.lose({ whole });
    await page.connect(proxy, { mediaReplaced: whole });
    assert.deepEqual(page.advised, [LOWER]);
  });

  test(`the sessions that ended while ${name} was away are told once with the next one`, async (t) => {
    const { page, proxy, link } = await watching(t, { sessions: ["s1", "s2", "s3"] });
    link.lose({ whole });
    await writes(proxy, { sessions: ["s3"] });
    assert.deepEqual(page.ended, []);
    await page.connect(proxy, { mediaReplaced: whole });
    assert.deepEqual(page.ended, [["s1", "s2"]]);
    await writes(proxy, { advice: LOWER });
    assert.deepEqual(page.ended, [["s1", "s2"]], "told once");
  });

  test(`a session released before ${name} was lost, and gone from the store meanwhile, is not told as ended`, async (t) => {
    const { page, proxy, link } = await watching(t, { sessions: ["s1"] });
    page.store.sessionsReleased();
    link.lose({ whole });
    await writes(proxy, { sessions: [] });
    await page.connect(proxy, { mediaReplaced: whole });
    assert.deepEqual(page.ended, []);
  });
}

test("advice is told only once the proxy's store names the store of the open file", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  await settled();
  await writes(proxy, { advice: LOWER });
  assert.deepEqual(page.advised, [], "it names no store");
  proxy.answer({ viewing: randomUUID() });
  await settled();
  assert.deepEqual(page.advised, [], "it names another store");
  proxy.answer();
  await settled();
  assert.deepEqual(page.advised, [LOWER]);
});

test("a session that leaves the store is told as ended, once and alone", async (t) => {
  const { page, proxy } = await watching(t, { sessions: ["s1", "s2"] });
  await writes(proxy, { sessions: ["s2"] });
  assert.deepEqual(page.ended, [["s1"]]);
  await writes(proxy, { sessions: ["s2", "s3"] });
  assert.deepEqual(page.ended, [["s1"]]);
});

test("a session that takes the place of another one is no end of its own", async (t) => {
  const { page, proxy } = await watching(t, { sessions: [] });
  await writes(proxy, { sessions: ["s1"] });
  assert.deepEqual(page.ended, []);
  await writes(proxy, { sessions: ["s2"] });
  assert.deepEqual(page.ended, [["s1"]]);
});

for (const whole of [false, true]) {
  test(`a restarted proxy whose clock is 10 minutes behind ends no session, and its advice is told${whole ? "" : ", over the control connection alone"}`, async (t) => {
      const { page, proxy, link } = await watching(t, { advice: LOWER, sessions: ["s1"] });
      link.lose({ whole });
      proxy.close();
      const restarted = new ViewingProcess({ now: () => page.clock.now() - 600_000 });
      t.after(() => { restarted.close(); });
      restarted.write({ advice: LOWER, sessions: [] });
      await page.connect(restarted, { mediaReplaced: whole });
      assert.deepEqual(page.advised, [LOWER, LOWER], "the advice of another store is told although it is the same");
      assert.deepEqual(page.ended, []);
      await writes(restarted, { advice: LOWEST, sessions: ["s1"] });
      await writes(restarted, { sessions: [] });
      assert.deepEqual(page.advised, [LOWER, LOWER, LOWEST]);
      assert.deepEqual(page.ended, [["s1"]], "a session of the new store ends as any other");
    });
}

// AC 4.1
test("a restarted proxy that has the same sessions as the one before tells the end of one of them", async (t) => {
  const { page, proxy, link } = await watching(t, { sessions: ["s1"] });
  link.lose();
  proxy.close();
  const restarted = answering(t, page.clock);
  restarted.write({ sessions: ["s1"] });
  await page.connect(restarted);
  await writes(restarted, { sessions: [] });
  assert.deepEqual(page.ended, [["s1"]]);
});

// AC 4.1
test("a restarted proxy that has no sessions yet tells the end of one it has later", async (t) => {
  const { page, proxy, link } = await watching(t, { sessions: ["s1"] });
  link.lose();
  proxy.close();
  const restarted = answering(t, page.clock);
  await page.connect(restarted);
  await writes(restarted, { sessions: ["s2"] });
  assert.deepEqual(page.ended, []);
  await writes(restarted, { sessions: [] });
  assert.deepEqual(page.ended, [["s2"]]);
});

test("a session the page released and started again under the same id is told as ended only when that one ends", async (t) => {
  const { page, proxy } = await watching(t, { sessions: ["s1"] });
  page.store.sessionsReleased();
  await writes(proxy, { sessions: [] });
  await writes(proxy, { sessions: ["s1"] });
  assert.deepEqual(page.ended, [], "the page's own release");
  await writes(proxy, { sessions: [] });
  assert.deepEqual(page.ended, [["s1"]]);
});

for (const [what, change] of [
  ["another fact changes", async ({ page }) => { page.seek(500); await settled(); }],
  ["the control connection comes back", async ({ page, proxy, link }) => {
    link.lose({ whole: false });
    await page.connect(proxy, { mediaReplaced: false });
  }]
]) {
  test(`a released session is not told as ended when ${what} before the store has lost it`, async (t) => {
    const { page, proxy, link } = await watching(t, { sessions: ["s1"] });
    page.store.sessionsReleased();
    await change({ page, proxy, link });
    await writes(proxy, { sessions: [] });
    await writes(proxy, { sessions: ["s1", "s2"] });
    assert.deepEqual(page.ended, []);
    await writes(proxy, { sessions: ["s1"] });
    assert.deepEqual(page.ended, [["s2"]]);
  });
}

test("the facts of a second connection are told once the page has moved to it, and end no session of the first", async (t) => {
  const { page } = await watching(t, { advice: LOWER, sessions: ["s1"] });
  const second = answering(t, page.clock);
  second.write({ advice: LOWEST, sessions: ["s8", "s9"] });
  const trial = await page.connect(second, { mediaReplaced: false });
  await writes(second, { sessions: ["s9"] });
  assert.deepEqual([page.advised, page.ended], [[LOWER], []], "while it is tried");
  page.store.adopted(trial.connection);
  await settled();
  assert.deepEqual([page.advised, page.ended], [[LOWER, LOWEST], []], "at the move");
  await writes(second, { sessions: [] });
  assert.deepEqual(page.ended, [["s9"]]);
});

test("after the move to a second connection the first one's facts are told no more", async (t) => {
  const { page, proxy } = await watching(t, { advice: LOWER, sessions: ["s1"] });
  const second = answering(t, page.clock);
  second.write({ advice: LOWEST, sessions: ["s1"] });
  const trial = await page.connect(second, { mediaReplaced: false });
  page.store.adopted(trial.connection);
  await settled();
  await writes(proxy, { advice: CONTENT, sessions: [] });
  assert.deepEqual([page.advised, page.ended], [[LOWER, LOWEST], []]);
});

test("the move to a second connection of the same proxy tells nothing again", async (t) => {
  const { page, proxy } = await watching(t, { advice: LOWER, sessions: ["s1", "s2"] });
  const trial = await page.connect(proxy, { mediaReplaced: false });
  await writes(proxy, { sessions: ["s2"] });
  page.store.adopted(trial.connection);
  await settled();
  assert.deepEqual([page.advised, page.ended], [[LOWER], [["s1"]]]);
});

test("another file ends no session of the one before it, and has the advice given for itself alone", async (t) => {
  const { page, proxy } = await watching(t, { advice: LOWER, sessions: ["s1"] });
  proxy.answers = false;
  page.open(0, OTHER_FILM);
  await settled();
  await writes(proxy, { advice: LOWEST, sessions: [] });
  assert.deepEqual([page.advised, page.ended], [[LOWER], []], "the proxy still speaks of the file before");
  proxy.answer();
  await settled();
  assert.deepEqual([page.advised, page.ended], [[LOWER, LOWEST], []]);
});

test("another file is told the advice its proxy has, though it is the one of the file before", async (t) => {
  const { page } = await watching(t, { advice: LOWER });
  page.open(0, OTHER_FILM);
  await settled();
  assert.deepEqual(page.advised, [LOWER, LOWER]);
});

test("the present advice can be asked for while the connection in use has it for the open file", async (t) => {
  const { page, proxy } = await watching(t, { advice: LOWER });
  assert.deepEqual(page.store.advice, LOWER);
  await writes(proxy, { advice: LOWEST });
  assert.deepEqual(page.store.advice, LOWEST);
  proxy.answers = false;
  page.open(0, OTHER_FILM);
  await settled();
  assert.equal(page.store.advice ?? null, null, "the proxy still speaks of the file before");
  page.store.closeFile();
  assert.equal(page.store.advice ?? null, null, "no file is open");
});

test("the present advice is that of the connection in use, not of one beside it", async (t) => {
  const { page } = await watching(t, { advice: LOWER });
  const second = answering(t, page.clock);
  second.write({ advice: LOWEST });
  const trial = await page.connect(second, { mediaReplaced: false });
  assert.deepEqual(page.store.advice, LOWER);
  page.store.adopted(trial.connection);
  assert.deepEqual(page.store.advice, LOWEST);
});

test("a proxy that writes every fact of the contract has its seek adopted and keeps its connection", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  await settled();
  await writes(proxy, { advice: LOWEST, sessions: ["s1"], material: { chapters: randomUUID(), tracks: { 0: randomUUID() } } });
  proxy.answer();
  await settled();
  assert.equal(seek.ended.value, "adopted");
  assert.deepEqual(page.failed, []);
});

test("a proxy that writes only its answers has its seek adopted, keeps its connection and tells nothing", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  const seek = page.seek(500);
  await settled();
  proxy.answer();
  await settled();
  assert.equal(seek.ended.value, "adopted");
  assert.deepEqual([page.failed, page.advised, page.ended, page.store.advice ?? null], [[], [], [], null]);
});

// --- the stores of the open file ---------------------------------------------------------------------------------------

const OPENING = chapter("Opening", 0);
const ENDING = chapter("Ending", 120);
const NEW_OPENING = chapter("New opening", 0);
const titles = (snapshot) => snapshot && snapshot.sections.map(({ title }) => title);

/** The page with the film open over a process that adopts each seek and names these chapters. */
async function withChapters(t, store = chaptersStore("available", [OPENING])) {
  const scene = await watching(t);
  scene.proxy.names({ chapters: store });
  await settled();
  return { ...scene, store };
}

test("the chapters are told with the file they belong to (AC 4.1)", async (t) => {
  const { page } = await withChapters(t);
  const { sourceKey, fileIndex, state } = page.chapters.at(-1);
  assert.deepEqual({ sourceKey, fileIndex, state, titles: titles(page.chapters.at(-1)) }, { ...FILM, state: "available", titles: ["Opening"] });
});

test("the names of a store of the file count only while the proxy's store names the store of the open file (AC 4.1)", async (t) => {
  const page = new Page(t);
  const proxy = silent(t, page.clock);
  await page.connect(proxy);
  page.open(0);
  await settled();
  proxy.names({ chapters: chaptersStore("available", [OPENING]) });
  await settled();
  proxy.answer({ viewing: randomUUID() });
  await settled();
  assert.deepEqual(page.chapters.filter(Boolean), [], "it speaks of another store of the page");
  proxy.answer();
  await settled();
  assert.deepEqual(titles(page.chapters.at(-1)), ["Opening"]);
});

for (const { name, whole } of LOSSES) {
  test(`chapters that changed while ${name} was away are told over the next one (AC 4.1)`, async (t) => {
    const { page, proxy, link, store } = await withChapters(t);
    const { length } = page.chapters;
    link.lose({ whole });
    store.write({ chapters: { 0: chapter("Opening, renamed", 0), 1: ENDING } });
    await settled();
    assert.equal(page.chapters.length, length, "nothing is told while it is away");
    await page.connect(proxy, { mediaReplaced: whole });
    assert.deepEqual(page.chapters.slice(length).map(titles), [["Opening, renamed", "Ending"]]);
  });

  test(`after ${name} was lost the chapters of a restarted proxy whose clock is 10 minutes behind follow those before (AC 4.1)`, async (t) => {
    const { page, proxy, link } = await withChapters(t);
    const { length } = page.chapters;
    link.lose({ whole });
    proxy.close();
    const now = () => page.clock.now() - 600_000;
    const restarted = new ViewingProcess({ now });
    t.after(() => { restarted.close(); });
    restarted.names();
    await page.connect(restarted, { mediaReplaced: whole });
    const store = chaptersStore("pending", [], { now });
    restarted.names({ chapters: store });
    await settled();
    assert.equal(page.chapters.length, length);
    store.write({ state: { state: "available", complete: true }, chapters: { 0: NEW_OPENING } });
    await settled();
    assert.deepEqual(page.chapters.slice(length).map(titles), [["New opening"]]);
  });
}

test("another file has none of the chapters of the one before it, whatever of theirs comes late (AC 4.1)", async (t) => {
  const { page, proxy, store } = await withChapters(t);
  const { length } = page.chapters;
  proxy.answers = false;
  page.open(0, OTHER_FILM);
  store.write({ chapters: { 1: ENDING } });
  await settled();
  assert.deepEqual(page.chapters.slice(length), [null], "the proxy still names the stores of the file before");
  proxy.names({ chapters: chaptersStore("available", [NEW_OPENING]) });
  proxy.answer();
  await settled();
  const { fileIndex, ...snapshot } = page.chapters.at(-1);
  assert.deepEqual([fileIndex, titles(snapshot)], [OTHER_FILM.fileIndex, ["New opening"]]);
});

test("the chapters of a second connection are told once the page has moved to it, and those of the first no more (AC 4.1)", async (t) => {
  const { page, store } = await withChapters(t);
  const { length } = page.chapters;
  const second = answering(t, page.clock);
  second.names({ chapters: chaptersStore("available", [NEW_OPENING]) });
  const trial = await page.connect(second, { mediaReplaced: false });
  assert.equal(page.chapters.length, length, "while it is tried");
  page.store.adopted(trial.connection);
  await settled();
  store.write({ chapters: { 1: ENDING } });
  await settled();
  assert.deepEqual(page.chapters.slice(length).map(titles), [["New opening"]]);
});

test("the chapters of a second connection are read while it is tried, so that the move to it waits for no message (AC 4.1)", async (t) => {
  const { page } = await withChapters(t);
  const { length } = page.chapters;
  const second = answering(t, page.clock);
  second.names({ chapters: chaptersStore("available", [NEW_OPENING]) });
  const trial = await page.connect(second, { mediaReplaced: false });
  trial.connection.holdsMessages = true;
  page.store.adopted(trial.connection);
  await settled();
  assert.deepEqual(page.chapters.slice(length).map(titles), [["New opening"]]);
});

test("a store that another takes the place of is closed, also when the channel that named it ended alone (AC 4.1)", async (t) => {
  const { page, proxy, link, store } = await withChapters(t);
  link.lose({ whole: false });
  await page.connect(proxy, { mediaReplaced: false });
  proxy.names({ chapters: chaptersStore("available", [NEW_OPENING]) });
  await settled();
  assert.deepEqual(titles(page.chapters.at(-1)), ["New opening"]);
  assert.deepEqual(page.closed, [store.id]);
});

test("the move to a second connection of the same proxy tells no chapters again, and the store goes on over it (AC 4.1)", async (t) => {
  const { page, proxy, link, store } = await withChapters(t);
  const { length } = page.chapters;
  const trial = await page.connect(proxy, { mediaReplaced: false });
  page.store.adopted(trial.connection);
  link.lose();
  await settled();
  assert.equal(page.chapters.length, length);
  store.write({ chapters: { 1: ENDING } });
  await settled();
  assert.deepEqual(titles(page.chapters.at(-1)), ["Opening", "Ending"]);
});

for (const [name, make] of [["the chapters", () => ({ chapters: chaptersStore("available", [OPENING]) })],
  ["a track", () => ({ tracks: { 0: trackStore(1, [line(1, "One")]) } })]]) {
  test(`a refused store of ${name} fails no connection, and the next seek is adopted (AC 4.1)`, async (t) => {
    const { page, proxy, link } = await watching(t);
    const named = make();
    const [store] = [named.chapters, ...Object.values(named.tracks ?? {})].filter(Boolean);
    store.spoils = true;
    proxy.names(named);
    await settled();
    assert.equal(page.lines.filter((said) => said.startsWith("[sync] refused type=material.sync")).length, 1, "it was read and refused");
    assert.deepEqual([page.failed, link.connection.closes], [[], 0]);
    const seek = page.seek(500);
    await settled();
    assert.equal(seek.ended.value, "adopted");
  });
}
