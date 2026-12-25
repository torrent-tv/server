import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import test from "node:test";
import * as before from "./fixtures/page-before-linear.js";
import { assertTimeInProportion } from "./fixtures/page-time-ratio.js";
import { seeded } from "./fixtures/seeded-input.js";

const load = () => import("../public/domain/request-demand.js");
const ledger = async () => new (await load()).RequestDemand();
const NO_CUT = { open: 0, closed: 0 };
const WINDOW_MS = 30_000;
const reportedIds = list => list.map(entry => entry.id);

test("a request opens with method, path without consumer, attempt 1 and its release age", async () => {
  const demand = await ledger();
  const { id } = demand.open({ method: "GET", path: "/transcode/a/seg0.m4s?generation=3&consumer=viewer-1", now: 1_000 });
  assert.equal(id, "GET /transcode/a/seg0.m4s?generation=3 #1");
  const { open, closed, cut } = demand.snapshot(2_200);
  assert.deepEqual(cut, NO_CUT);
  assert.deepEqual(closed, []);
  assert.equal(open.length, 1);
  assert.equal(open[0].id, id);
  assert.equal(open[0].method, "GET");
  assert.equal(open[0].path, "/transcode/a/seg0.m4s?generation=3");
  assert.equal(open[0].attempt, 1);
  assert.equal(open[0].releasedAgeMs, 1_200);
  assert.equal(open[0].receivedBytes, 0);
});

test("an open request reports the link and the bytes its demand handle has received so far", async () => {
  const demand = await ledger();
  const opened = demand.open({ method: "GET", path: "/transcode/a/seg1.m4s", now: 0 });
  opened.demand.link = "media";
  opened.demand.bytes = 4_096;
  const [entry] = demand.snapshot(500).open;
  assert.equal(entry.link, "media");
  assert.equal(entry.receivedBytes, 4_096);
});

test("an open control request reports the control link", async () => {
  const demand = await ledger();
  const opened = demand.open({ method: "GET", path: "/api/transcode-sessions/s/progress", now: 0 });
  opened.demand.link = "control";
  assert.equal(demand.snapshot(10).open[0].link, "control");
});

test("the cap is the wire contract's 64 entries", async () => {
  assert.equal((await load()).MAX_ENTRIES, 64);
});

test("the same method and path requested again is attempt 2 with a different id and the first one closed", async () => {
  const demand = await ledger();
  const first = demand.open({ method: "GET", path: "/transcode/a/seg2.m4s", now: 0 });
  first.demand.bytes = 700;
  demand.close(first, "cancelled", 400);
  const second = demand.open({ method: "GET", path: "/transcode/a/seg2.m4s", now: 410 });
  assert.notEqual(second.id, first.id);
  assert.equal(second.id, "GET /transcode/a/seg2.m4s #2");
  const { open, closed } = demand.snapshot(500);
  assert.deepEqual(open.map(entry => [entry.id, entry.attempt]), [[second.id, 2]]);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].id, first.id);
  assert.equal(closed[0].attempt, 1);
  assert.equal(closed[0].outcome, "cancelled");
  assert.equal(closed[0].receivedBytes, 700);
  assert.equal(closed[0].closedAgeMs, 100);
  assert.equal(closed[0].releasedAgeMs, 500);
});

test("attempts are counted per method and path", async () => {
  const demand = await ledger();
  const get = demand.open({ method: "GET", path: "/api/x", now: 0 });
  const post = demand.open({ method: "POST", path: "/api/x", now: 0 });
  const other = demand.open({ method: "GET", path: "/api/y", now: 0 });
  assert.deepEqual([get.id, post.id, other.id], ["GET /api/x #1", "POST /api/x #1", "GET /api/y #1"]);
});

for (const outcome of ["completed", "cancelled", "failed", "replaced"]) {
  test(`a request closed as ${outcome} leaves open and is listed with that outcome`, async () => {
    const demand = await ledger();
    const opened = demand.open({ method: "GET", path: "/api/o", now: 0 });
    demand.close(opened, outcome, 50);
    const { open, closed } = demand.snapshot(60);
    assert.deepEqual(open, []);
    assert.deepEqual(closed.map(entry => [entry.id, entry.outcome]), [[opened.id, outcome]]);
  });
}

test("closing a request twice keeps the first outcome and one entry", async () => {
  const demand = await ledger();
  const opened = demand.open({ method: "GET", path: "/api/twice", now: 0 });
  demand.close(opened, "cancelled", 10);
  demand.close(opened, "failed", 20);
  const { closed } = demand.snapshot(30);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].outcome, "cancelled");
  assert.equal(closed[0].closedAgeMs, 20);
});

test("closing a handle that was never opened changes nothing", async () => {
  const demand = await ledger();
  demand.close({ id: "GET /nothing #1", demand: { bytes: 0, link: null } }, "completed", 10);
  assert.deepEqual(demand.snapshot(20), { open: [], closed: [], cut: NO_CUT });
});

test("a closed request stays for 30 s after it closed and then leaves the report", async () => {
  const demand = await ledger();
  const opened = demand.open({ method: "GET", path: "/api/window", now: 0 });
  demand.close(opened, "completed", 1_000);
  assert.deepEqual(demand.snapshot(30_999).closed.map(entry => entry.id), [opened.id]);
  assert.deepEqual(demand.snapshot(31_001).closed, []);
});

test("a request closed after a later one keeps the order in which the requests were opened", async () => {
  const demand = await ledger();
  const first = demand.open({ method: "GET", path: "/api/first", now: 0 });
  const second = demand.open({ method: "GET", path: "/api/second", now: 1 });
  demand.close(second, "completed", 5);
  demand.close(first, "completed", 6);
  assert.deepEqual(demand.snapshot(10).closed.map(entry => entry.id), [first.id, second.id]);
});

test("reset starts a new epoch: no entries and attempts count from 1 again", async () => {
  const demand = await ledger();
  const opened = demand.open({ method: "GET", path: "/api/epoch", now: 0 });
  demand.close(opened, "completed", 1);
  demand.open({ method: "GET", path: "/api/epoch", now: 2 });
  demand.reset();
  assert.deepEqual(demand.snapshot(3), { open: [], closed: [], cut: NO_CUT });
  assert.equal(demand.open({ method: "GET", path: "/api/epoch", now: 4 }).id, "GET /api/epoch #1");
});

test("exactly MAX_ENTRIES open requests are reported whole", async () => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const demand = new RequestDemand();
  for (let index = 0; index < MAX_ENTRIES; index += 1) demand.open({ method: "GET", path: `/api/n${index}`, now: 0 });
  const snapshot = demand.snapshot(1);
  assert.equal(snapshot.open.length, MAX_ENTRIES);
  assert.deepEqual(snapshot.cut, NO_CUT);
});

test("one open request more than MAX_ENTRIES is counted in cut.open and invents or reorders nothing", async () => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const demand = new RequestDemand();
  const opened = [];
  for (let index = 0; index <= MAX_ENTRIES; index += 1) {
    opened.push(demand.open({ method: "GET", path: "/api/m", now: index }).id);
  }
  const snapshot = demand.snapshot(1_000);
  assert.deepEqual(snapshot.cut, { open: 1, closed: 0 });
  assert.equal(snapshot.open.length, MAX_ENTRIES);
  assert.deepEqual(reportedIds(snapshot.open), opened.slice(0, MAX_ENTRIES));
  const reported = reportedIds(snapshot.open);
  assert.equal(new Set(reported).size, reported.length);
  let from = 0;
  for (const id of reported) {
    const at = opened.indexOf(id, from);
    assert.notEqual(at, -1, `${id} was reported out of opening order or was never opened`);
    from = at + 1;
  }
});

test("exactly MAX_ENTRIES closed requests within the window are reported whole", async () => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const demand = new RequestDemand();
  for (let index = 0; index < MAX_ENTRIES; index += 1) {
    demand.close(demand.open({ method: "GET", path: "/api/c", now: 0 }), "completed", 1);
  }
  const snapshot = demand.snapshot(2);
  assert.equal(snapshot.closed.length, MAX_ENTRIES);
  assert.deepEqual(snapshot.cut, NO_CUT);
});

for (const [total, dropped] of [[65, 1], [90, 26]]) {
  test(`${total} closed requests within the window keep 64, in opening order, and count ${dropped} in cut.closed`, async () => {
    const { RequestDemand, MAX_ENTRIES } = await load();
    const demand = new RequestDemand();
    // The first one opened is closed last: it is among the most recently closed, so it is kept.
    const first = demand.open({ method: "GET", path: "/api/c", now: 0 });
    const others = [];
    for (let index = 1; index < total; index += 1) {
      const opened = demand.open({ method: "GET", path: "/api/c", now: index });
      demand.close(opened, "completed", 100 + index);
      others.push(opened.id);
    }
    demand.close(first, "completed", 1_000);
    const snapshot = demand.snapshot(1_001);
    assert.deepEqual(snapshot.cut, { open: 0, closed: dropped });
    assert.deepEqual(reportedIds(snapshot.closed), [first.id, ...others.slice(dropped)]);
    assert.equal(snapshot.closed.length, MAX_ENTRIES);
    assert.deepEqual(snapshot.open, []);
  });
}

test("exactly MAX_ENTRIES live keys are not cut", async () => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const demand = new RequestDemand();
  for (let index = 0; index < MAX_ENTRIES; index += 1) demand.open({ method: "GET", path: `/api/k${index}`, now: 0 });
  assert.deepEqual(demand.snapshot(1).cut, NO_CUT);
});

// A key is numbered while any record of it is open or inside the window; 100 keys are more than the lists keep (64).
const LIVE_KEYS = 100;
const openKeys = (demand, count, now) => Array.from({ length: count }, (_, index) =>
  demand.open({ method: "GET", path: `/api/live${index}`, now }));

test("100 live keys, none closed, are all numbered apart, and the first key's next request is #2", async () => {
  const demand = await ledger();
  const opened = openKeys(demand, LIVE_KEYS, 0);
  const again = demand.open({ method: "GET", path: "/api/live0", now: 1 });
  assert.equal(again.id, "GET /api/live0 #2");
  assert.equal(new Set([...opened, again].map(handle => handle.id)).size, LIVE_KEYS + 1, "no id repeats");
});

test("100 live keys give a cut of the lists only: open holds 64, cut.open is 36 and cut has no identity member",
  async () => {
    const { MAX_ENTRIES } = await load();
    const demand = await ledger();
    openKeys(demand, LIVE_KEYS, 0);
    const snapshot = demand.snapshot(1);
    assert.equal(snapshot.open.length, MAX_ENTRIES);
    assert.deepEqual(snapshot.cut, { open: LIVE_KEYS - MAX_ENTRIES, closed: 0 });
    assert.equal("identity" in snapshot.cut, false);
  });

test("live keys in both lists, with no list cut, give a cut of zero and no identity member", async () => {
  const demand = await ledger();
  for (let index = 0; index < 40; index += 1) {
    demand.close(demand.open({ method: "GET", path: `/api/done${index}`, now: 0 }), "completed", 1);
  }
  for (let index = 0; index < 40; index += 1) demand.open({ method: "GET", path: `/api/open${index}`, now: 2 });
  const snapshot = demand.snapshot(3);
  assert.equal(snapshot.open.length, 40);
  assert.equal(snapshot.closed.length, 40);
  assert.deepEqual(snapshot.cut, NO_CUT);
});

test("a key whose records all left the window starts again at #1", async () => {
  const demand = await ledger();
  demand.close(demand.open({ method: "GET", path: "/api/gone", now: 0 }), "completed", 0);
  assert.equal(demand.open({ method: "GET", path: "/api/gone", now: 40_000 }).id, "GET /api/gone #1");
});

test("a key still counts at the last instant of the window of its last record and starts again one millisecond after",
  async () => {
    const demand = await ledger();
    demand.close(demand.open({ method: "GET", path: "/api/edge", now: 0 }), "completed", 1_000);
    const atTheEdge = demand.open({ method: "GET", path: "/api/edge", now: 1_000 + WINDOW_MS });
    assert.equal(atTheEdge.id, "GET /api/edge #2");
    demand.close(atTheEdge, "completed", 1_000 + WINDOW_MS);
    demand.close(demand.open({ method: "GET", path: "/api/past", now: 0 }), "completed", 1_000);
    assert.equal(demand.open({ method: "GET", path: "/api/past", now: 1_001 + WINDOW_MS }).id, "GET /api/past #1");
  });

test("a key with an open request is never forgotten, however long it stays open", async () => {
  const demand = await ledger();
  demand.open({ method: "GET", path: "/api/long", now: 0 });
  assert.equal(demand.open({ method: "GET", path: "/api/long", now: 5 * WINDOW_MS }).id, "GET /api/long #2");
});

test("a key with a record in the window keeps counting while 100 other keys come and go", async () => {
  const demand = await ledger();
  demand.close(demand.open({ method: "GET", path: "/api/kept", now: 0 }), "completed", 10_000);
  for (const handle of openKeys(demand, LIVE_KEYS, 12_000)) demand.close(handle, "completed", 13_000);
  assert.equal(demand.open({ method: "GET", path: "/api/kept", now: 20_000 }).id, "GET /api/kept #2");
});

test("reset forgets every live key: each restarts at #1", async () => {
  const demand = await ledger();
  openKeys(demand, LIVE_KEYS, 0);
  demand.reset();
  assert.deepEqual([0, 50, LIVE_KEYS - 1].map(index => demand.open({ method: "GET", path: `/api/live${index}`, now: 1 }).id),
    ["GET /api/live0 #1", "GET /api/live50 #1", `GET /api/live${LIVE_KEYS - 1} #1`]);
});

test("a session of many distinct paths, each closed past the window, never reports a cut", async () => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const demand = new RequestDemand();
  const reported = [];
  let now = 0;
  for (let index = 0; index < MAX_ENTRIES + 6; index += 1) {
    demand.close(demand.open({ method: "GET", path: `/api/dead${index}`, now }), "completed", now + 1);
    now += WINDOW_MS + 1_000;
    reported.push(demand.snapshot(now).cut);
  }
  assert.deepEqual(reported.filter(cut => cut.open !== 0 || cut.closed !== 0), []);
  assert.equal(reported.length, MAX_ENTRIES + 6);
  assert.deepEqual(reported[0], NO_CUT);
});

test("the snapshot has no truncated member", async () => {
  const demand = await ledger();
  assert.equal("truncated" in demand.snapshot(0), false);
});

function recordConsole(t) {
  const lines = { debug: [], warn: [] };
  for (const level of Object.keys(lines)) {
    t.mock.method(console, level, (...values) => {
      const line = values.join(" ");
      if (line.includes("[torrent-tv][demand]")) lines[level].push(line);
    });
  }
  return lines;
}

function closeMany(demand, count, { opened, closedAt }) {
  for (let index = 0; index < count; index += 1) {
    demand.close(demand.open({ method: "GET", path: "/api/c", now: opened }), "completed", closedAt);
  }
}

test("a closed list cut is said once when it rises, once when it ends, and not in between", async (t) => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const lines = recordConsole(t);
  const demand = new RequestDemand();
  closeMany(demand, MAX_ENTRIES + 26, { opened: 0, closedAt: 1 });
  assert.equal(demand.snapshot(2).cut.closed, 26);
  assert.equal(lines.debug.length, 1);
  assert.match(lines.debug[0], /closed list cut/);
  assert.match(lines.debug[0], /dropped=26\b/);
  assert.match(lines.debug[0], new RegExp(`kept=${MAX_ENTRIES}\\b`));
  assert.match(lines.debug[0], new RegExp(`window=${WINDOW_MS}ms`));
  closeMany(demand, 1, { opened: 3, closedAt: 3 });
  assert.equal(demand.snapshot(4).cut.closed, 27);
  assert.equal(demand.snapshot(5).cut.closed, 27);
  assert.equal(lines.debug.length, 1, "the same cut, even a larger one, logs nothing");
  assert.equal(demand.snapshot(4 + WINDOW_MS + 1).cut.closed, 0);
  assert.equal(lines.debug.length, 2);
  assert.match(lines.debug[1], /closed list no longer cut/);
  demand.snapshot(5 + WINDOW_MS + 1);
  assert.equal(lines.debug.length, 2, "no second 'no longer cut' line");
  assert.deepEqual(lines.warn, []);
});

test("a cut closed list that rises again after it ended is said again", async (t) => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const lines = recordConsole(t);
  const demand = new RequestDemand();
  closeMany(demand, MAX_ENTRIES + 1, { opened: 0, closedAt: 1 });
  demand.snapshot(2);
  demand.snapshot(2 + WINDOW_MS);
  closeMany(demand, MAX_ENTRIES + 1, { opened: 2 * WINDOW_MS, closedAt: 2 * WINDOW_MS + 1 });
  demand.snapshot(2 * WINDOW_MS + 2);
  assert.equal(lines.debug.filter(line => line.includes("closed list cut")).length, 2);
});

test("an open list cut warns once on its rise", async (t) => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const lines = recordConsole(t);
  const demand = new RequestDemand();
  for (let index = 0; index <= MAX_ENTRIES; index += 1) demand.open({ method: "GET", path: "/api/m", now: index });
  demand.snapshot(1_000);
  demand.snapshot(1_001);
  assert.equal(lines.warn.length, 1);
  assert.match(lines.warn[0], /open list cut/);
  assert.match(lines.warn[0], /dropped=1\b/);
  assert.deepEqual(lines.debug, []);
});

test("many live keys with no list cut are said nowhere: no line says ids may repeat", async (t) => {
  const { RequestDemand } = await load();
  const lines = recordConsole(t);
  const demand = new RequestDemand();
  for (let index = 0; index < 40; index += 1) {
    demand.close(demand.open({ method: "GET", path: `/api/done${index}`, now: 0 }), "completed", 1);
  }
  for (let index = 0; index < 40; index += 1) demand.open({ method: "GET", path: `/api/open${index}`, now: 2 });
  demand.snapshot(3);
  demand.snapshot(4);
  assert.deepEqual(lines, { debug: [], warn: [] });
});

test("reset forgets the cut: the same cut in the next epoch is said again", async (t) => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const lines = recordConsole(t);
  const demand = new RequestDemand();
  closeMany(demand, MAX_ENTRIES + 1, { opened: 0, closedAt: 1 });
  demand.snapshot(2);
  demand.reset();
  closeMany(demand, MAX_ENTRIES + 1, { opened: 3, closedAt: 4 });
  demand.snapshot(5);
  assert.equal(lines.debug.filter(line => line.includes("closed list cut")).length, 2);
  demand.reset();
  assert.equal(demand.snapshot(6).cut.closed, 0);
  assert.equal(lines.debug.filter(line => line.includes("no longer cut")).length, 0, "a reset is not an end of a cut");
});

test("nothing is logged when nothing was ever cut", async (t) => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const lines = recordConsole(t);
  const demand = new RequestDemand();
  closeMany(demand, MAX_ENTRIES, { opened: 0, closedAt: 1 });
  demand.snapshot(2);
  demand.snapshot(2 + WINDOW_MS + 1);
  assert.deepEqual(lines, { debug: [], warn: [] });
});

test("two requests of one method and path in flight together are separate records", async () => {
  const demand = await ledger();
  const first = demand.open({ method: "GET", path: "/api/transcode-sessions/s/progress?generation=1", now: 100 });
  const second = demand.open({ method: "GET", path: "/api/transcode-sessions/s/progress?generation=1", now: 700 });
  first.demand.bytes = 10;
  second.demand.bytes = 20;
  const { open, closed } = demand.snapshot(1_000);
  assert.deepEqual(closed, []);
  assert.deepEqual(open.map(entry => [entry.id, entry.attempt, entry.releasedAgeMs, entry.receivedBytes]), [
    ["GET /api/transcode-sessions/s/progress?generation=1 #1", 1, 900, 10],
    ["GET /api/transcode-sessions/s/progress?generation=1 #2", 2, 300, 20]
  ]);
});

test("demandPathOf drops consumer wherever it stands and keeps generation", async () => {
  const { demandPathOf } = await load();
  assert.equal(demandPathOf("/p/seg.m4s?generation=3&consumer=c1"), "/p/seg.m4s?generation=3");
  assert.equal(demandPathOf("/p/seg.m4s?consumer=c1&generation=3"), "/p/seg.m4s?generation=3");
  assert.equal(demandPathOf("/p/seg.m4s?consumer=c1"), "/p/seg.m4s");
  assert.equal(demandPathOf("/p/seg.m4s"), "/p/seg.m4s");
});

test("demandPathOf and the id stay within the wire's 200 and 240 characters", async () => {
  const { RequestDemand, demandPathOf } = await load();
  const long = `/transcode/${"a".repeat(400)}/seg.m4s?generation=3`;
  assert.ok(demandPathOf(long).length <= 200);
  assert.ok(demandPathOf(long).startsWith("/transcode/aaaa"));
  const { id } = new RequestDemand().open({ method: "DELETE", path: long, now: 0 });
  assert.ok(id.length <= 240);
});

// The ledger's work stays in proportion to the requests it records (torrent-tv/meta#584).

test("many requests opened and then closed are recorded in time proportional to them", async () => {
  const { RequestDemand } = await load();
  await assertTimeInProportion({
    n: 250,
    prepare: (n) => {
      const demand = new RequestDemand();
      const paths = Array.from({ length: n }, (_value, index) => `/api/stats?fileIndex=${index}`);
      return () => {
        const handles = paths.map((path) => demand.open({ method: "GET", path, now: 1 }));
        for (const handle of handles) demand.close(handle, "completed", 2);
      };
    }
  });
});

test("generated requests are recorded and reported as before", async (t) => {
  const { RequestDemand } = await load();
  // Both ledgers say when a list is cut; the lines are not what is compared.
  t.mock.method(console, "debug", () => {});
  t.mock.method(console, "warn", () => {});
  const random = seeded(584_014);
  const cuts = { open: 0, closed: 0 };
  for (let round = 0; round < 1_500; round += 1) {
    const now = new RequestDemand();
    const then = new before.RequestDemand();
    const handles = [];
    // Some sessions hold more requests than a report lists, over few keys or many.
    const long = random.chance(0.03);
    const paths = long ? 400 : 1 + random.int(5);
    let clock = 0;
    for (let step = long ? 500 : random.int(40); step > 0; step -= 1) {
      // The page's clock does not go back.
      clock += random.pick(long ? [0, 1, 100] : [0, 1, 100, 1_000, 15_000, WINDOW_MS, WINDOW_MS + 1]);
      const action = random.pick(["open", "open", "open", "close", "close", "snapshot", "bytes", "reset"]);
      if (action === "open") {
        const request = { method: random.pick(["GET", "POST"]), now: clock,
          path: `/api/p${random.int(paths)}${random.pick(["", "?consumer=a", "?generation=1&consumer=b"])}` };
        const pair = [now.open(request), then.open(request)];
        assert.equal(pair[0].id, pair[1].id);
        handles.push(pair);
      } else if (action === "close" && handles.length > 0) {
        const [left, right] = random.pick(handles);
        const outcome = random.pick(["completed", "cancelled", "failed", "replaced", "unheard-of"]);
        now.close(left, outcome, clock);
        then.close(right, outcome, clock);
      } else if (action === "bytes" && handles.length > 0) {
        const [left, right] = random.pick(handles);
        const bytes = random.int(1_000);
        const link = random.pick([null, "media", "control"]);
        Object.assign(left.demand, { bytes, link });
        Object.assign(right.demand, { bytes, link });
      } else if (action === "snapshot") {
        assert.deepEqual(now.snapshot(clock), then.snapshot(clock), `round ${round}`);
      } else if (action === "reset" && !long && random.chance(0.2)) {
        now.reset();
        then.reset();
      }
    }
    const last = now.snapshot(clock);
    assert.deepEqual(last, then.snapshot(clock), `round ${round}`);
    cuts.open += last.cut.open > 0 ? 1 : 0;
    cuts.closed += last.cut.closed > 0 ? 1 : 0;
  }
  assert.ok(cuts.open > 0 && cuts.closed > 0, `the generated sessions cut both lists: ${JSON.stringify(cuts)}`);
});

test("a close that is told an earlier time does not shorten how long its key counts", async () => {
  const demand = await ledger();
  const request = { method: "GET", path: "/api/stats", now: 0 };
  const first = demand.open(request);
  const second = demand.open(request);
  demand.close(first, "completed", 100);
  demand.close(second, "completed", 50);
  // The first is still within the window of its close, so its attempt number is not given again.
  assert.match(demand.open({ ...request, now: WINDOW_MS + 80 }).id, /#3$/);
});

test("a report leaves out an expired record that was closed after a younger one", async () => {
  const demand = await ledger();
  const late = demand.open({ method: "GET", path: "/api/late", now: 0 });
  const early = demand.open({ method: "GET", path: "/api/early", now: 0 });
  demand.close(late, "completed", WINDOW_MS);
  demand.close(early, "completed", 10);
  assert.deepEqual(demand.snapshot(WINDOW_MS + 20).closed.map(({ path }) => path), ["/api/late"]);
});

test("requests that leave the window are forgotten in time proportional to them", async () => {
  const { RequestDemand } = await load();
  await assertTimeInProportion({
    n: 250,
    prepare: (n) => {
      const demand = new RequestDemand();
      return () => {
        for (let index = 0; index < n; index += 1) {
          const now = index * (WINDOW_MS + 1);
          demand.close(demand.open({ method: "GET", path: `/api/stats?fileIndex=${index}`, now }), "completed", now);
        }
      };
    }
  });
});

test("requests opened after most of a long closed list left are recorded in time proportional to them",
  async () => {
    const { RequestDemand } = await load();
    await assertTimeInProportion({
      n: 4_000,
      prepare: (n) => {
        const demand = new RequestDemand();
        const handles = Array.from({ length: n }, (_value, index) =>
          demand.open({ method: "GET", path: `/api/stats?fileIndex=${index}`, now: 0 }));
        // Seven in ten are closed at once and the rest a second later, so that only the first leave.
        handles.forEach((handle, index) => {
          if (index < n * 0.7) demand.close(handle, "completed", 0);
        });
        handles.forEach((handle, index) => {
          if (index >= n * 0.7) demand.close(handle, "completed", 1_000);
        });
        const paths = Array.from({ length: n }, (_value, index) => `/api/plan?fileIndex=${index}`);
        return () => {
          for (const path of paths) demand.open({ method: "GET", path, now: WINDOW_MS + 500 });
        };
      }
    });
  });

test("requests that leave a long closed list one at a time are forgotten in time proportional to them", async () => {
  const { RequestDemand } = await load();
  await assertTimeInProportion({
    n: 4_000,
    prepare: (n) => {
      const demand = new RequestDemand();
      const handles = Array.from({ length: n }, (_value, index) =>
        demand.open({ method: "GET", path: `/api/stats?fileIndex=${index}`, now: 0 }));
      // Closed a millisecond apart, so that each later open finds one more of them past the window.
      handles.forEach((handle, index) => demand.close(handle, "completed", index));
      const paths = Array.from({ length: n }, (_value, index) => `/api/plan?fileIndex=${index}`);
      return () => {
        paths.forEach((path, index) => demand.open({ method: "GET", path, now: WINDOW_MS + 1 + index }));
      };
    }
  });
});

/** Collects what nothing holds any more. */
function collectGarbage() {
  setFlagsFromString("--expose-gc");
  runInNewContext("gc")();
}

/** Which of the records of `handles` nothing holds any more: a record holds its handle. */
async function released(handles) {
  // A target of a `WeakRef` is held until the job that made or read it ends.
  await new Promise((resolve) => setImmediate(resolve));
  collectGarbage();
  return handles.map((handle) => handle.deref() === undefined);
}

test("a record that left the window is let go without a report being made", async () => {
  const demand = await ledger();
  // Three records closed at once, and one of four closed earlier than the others.
  const gone = (closedAt) => {
    const handles = closedAt.map((_at, index) => demand.open({ method: "GET", path: `/api/p${index}`, now: 0 }));
    handles.forEach((handle, index) => demand.close(handle, "completed", closedAt[index]));
    return handles.map((handle) => new WeakRef(handle));
  };
  const together = gone([0, 0, 0]);
  demand.open({ method: "GET", path: "/api/after", now: 40_000 });
  assert.deepEqual(await released(together), [true, true, true]);
  demand.reset();
  const apart = gone([0, 1_000, 1_000, 1_000]);
  demand.open({ method: "GET", path: "/api/after", now: WINDOW_MS + 500 });
  assert.deepEqual(await released(apart), [true, false, false, false]);
});

test("a ledger whose reports are never made does not grow with the requests that passed", async () => {
  const demand = await ledger();
  let passed = 0;
  // Each request is made after the one before it has left the window.
  const pass = (count) => {
    for (let left = count; left > 0; left -= 1, passed += 1) {
      const now = passed * (WINDOW_MS + 1);
      demand.close(demand.open({ method: "GET", path: "/api/stats", now }), "completed", now);
    }
  };
  const heapMib = () => {
    collectGarbage();
    collectGarbage();
    return process.memoryUsage().heapUsed / 1024 / 1024;
  };
  pass(1_000);
  const before = heapMib();
  pass(1_000_000);
  const grown = heapMib() - before;
  // Measured 2026-12-25 on an Apple M5 Pro, on macOS with Node 24.23.0 and in Linux with Node 24.22.3: -0.9 MiB, and
  // 9.7 to 9.9 MiB for a list whose left places are never cut off. The bound is half of the least of those.
  assert.ok(grown < 4.8, `the heap grew by ${grown.toFixed(1)} MiB`);
});
