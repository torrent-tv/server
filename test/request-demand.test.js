import assert from "node:assert/strict";
import test from "node:test";

const load = () => import("../public/domain/request-demand.js");
const ledger = async () => new (await load()).RequestDemand();

test("a request opens with method, path without consumer, attempt 1 and its release age", async () => {
  const demand = await ledger();
  const { id } = demand.open({ method: "GET", path: "/transcode/a/seg0.m4s?generation=3&consumer=viewer-1", now: 1_000 });
  assert.equal(id, "GET /transcode/a/seg0.m4s?generation=3 #1");
  const { open, closed, truncated } = demand.snapshot(2_200);
  assert.equal(truncated, false);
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

test("the same method and path requested again is attempt 2 with a different id and the first one closed", { todo: "S-AC-1" }, async () => {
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
  test(`a request closed as ${outcome} leaves open and is listed with that outcome`, { todo: "S-AC-1" }, async () => {
    const demand = await ledger();
    const opened = demand.open({ method: "GET", path: "/api/o", now: 0 });
    demand.close(opened, outcome, 50);
    const { open, closed } = demand.snapshot(60);
    assert.deepEqual(open, []);
    assert.deepEqual(closed.map(entry => [entry.id, entry.outcome]), [[opened.id, outcome]]);
  });
}

test("closing a request twice keeps the first outcome and one entry", { todo: "S-AC-1" }, async () => {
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
  assert.deepEqual(demand.snapshot(20), { open: [], closed: [], truncated: false });
});

test("a closed request stays for 30 s after it closed and then leaves the report", { todo: "S-AC-1" }, async () => {
  const demand = await ledger();
  const opened = demand.open({ method: "GET", path: "/api/window", now: 0 });
  demand.close(opened, "completed", 1_000);
  assert.deepEqual(demand.snapshot(30_999).closed.map(entry => entry.id), [opened.id]);
  assert.deepEqual(demand.snapshot(31_001).closed, []);
});

test("a request closed after a later one keeps the order in which the requests were opened", { todo: "S-AC-1" }, async () => {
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
  assert.deepEqual(demand.snapshot(3), { open: [], closed: [], truncated: false });
  assert.equal(demand.open({ method: "GET", path: "/api/epoch", now: 4 }).id, "GET /api/epoch #1");
});

test("exactly MAX_ENTRIES open requests are reported whole", async () => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const demand = new RequestDemand();
  for (let index = 0; index < MAX_ENTRIES; index += 1) demand.open({ method: "GET", path: `/api/n${index}`, now: 0 });
  const snapshot = demand.snapshot(1);
  assert.equal(snapshot.open.length, MAX_ENTRIES);
  assert.equal(snapshot.truncated, false);
});

test("one open request more than MAX_ENTRIES sets truncated and invents or reorders nothing", async () => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const demand = new RequestDemand();
  const opened = [];
  for (let index = 0; index <= MAX_ENTRIES; index += 1) {
    opened.push(demand.open({ method: "GET", path: "/api/m", now: index }).id);
  }
  const snapshot = demand.snapshot(1_000);
  assert.equal(snapshot.truncated, true);
  assert.ok(snapshot.open.length <= MAX_ENTRIES);
  const reported = snapshot.open.map(entry => entry.id);
  assert.equal(new Set(reported).size, reported.length);
  let from = 0;
  for (const id of reported) {
    const at = opened.indexOf(id, from);
    assert.notEqual(at, -1, `${id} was reported out of opening order or was never opened`);
    from = at + 1;
  }
});

test("more than MAX_ENTRIES closed requests within the window sets truncated", async () => {
  const { RequestDemand, MAX_ENTRIES } = await load();
  const demand = new RequestDemand();
  for (let index = 0; index <= MAX_ENTRIES; index += 1) {
    const opened = demand.open({ method: "GET", path: "/api/c", now: 0 });
    demand.close(opened, "completed", 1);
  }
  const snapshot = demand.snapshot(2);
  assert.equal(snapshot.truncated, true);
  assert.ok(snapshot.closed.length <= MAX_ENTRIES);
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
