/**
 * @file The order of a move of the playhead: the loading stops, the seek is written, its report follows in the same step, and the
 * loading starts again only when the wait for that seek has ended `adopted` (torrent-tv/meta#239, #574). `reportSeek` gives the
 * seek's id and the end of its wait, as the viewer's store does.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { SeekPosition } from "../public/domain/seek-position.js";

const idle = () => {};

/** The seeks a test makes: each has an id and a wait the test ends. */
class Seeks {
  made = [];
  write = (positionSeconds) => {
    const { promise: ended, resolve: end, reject: fail } = Promise.withResolvers();
    const seek = { id: `seek-${this.made.length + 1}`, positionSeconds, end, fail };
    this.made.push(seek);
    return { id: seek.id, ended };
  };
}

/** Lets every promise chain that needs no timer run to its end. */
async function turns() {
  for (let turn = 0; turn < 3; turn += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

test("a move stops the loading, writes the seek, announces, waits, restates and starts, and restating holds from the first to the last",
  async () => {
    const position = new SeekPosition();
    const seeks = new Seeks();
    const calls = [];
    const note = (name) => (target) => { calls.push([name, target, position.restating]); };
    assert.equal(position.restating, false);
    const moved = position.move(300, {
      stopLoad: () => { calls.push(["stopLoad"]); },
      reportSeek: (target) => { note("reportSeek")(target); return seeks.write(target); },
      announced: note("announced"), restated: note("restated"), startLoad: note("startLoad")
    });
    const before = [["stopLoad"], ["reportSeek", 300, true], ["announced", 300, true]];
    assert.equal(position.value, 300);
    assert.deepEqual(calls, before, "all of it before `move` returns its promise");
    await turns();
    assert.deepEqual(calls, before, "nothing runs before the answer");
    seeks.made[0].end("adopted");
    await moved;
    assert.deepEqual(calls.slice(3), [["restated", 300, true], ["startLoad", 300, true]]);
    assert.equal(position.restating, false);
  });

test("a move without announced and restated writes the seek and starts the loading after its answer", async () => {
  const position = new SeekPosition();
  const seeks = new Seeks();
  const calls = [];
  const moved = position.move(300, {
    stopLoad: () => { calls.push("stopLoad"); },
    reportSeek: (target) => { calls.push("reportSeek"); return seeks.write(target); },
    startLoad: () => { calls.push(["startLoad", position.restating]); }
  });
  await turns();
  assert.deepEqual(calls, ["stopLoad", "reportSeek"]);
  seeks.made[0].end("adopted");
  await moved;
  assert.deepEqual(calls.at(-1), ["startLoad", true]);
  assert.equal(position.restating, false);
});

for (const ended of ["superseded", "connection-lost"]) {
  test(`a wait that ends ${ended} starts nothing, throws nothing and ends restating`, async () => {
    const position = new SeekPosition();
    const seeks = new Seeks();
    const moved = position.move(300, {
      stopLoad: idle, reportSeek: seeks.write,
      restated: () => assert.fail("nothing is restated"),
      startLoad: () => assert.fail("nothing is loaded")
    });
    seeks.made[0].end(ended);
    await moved;
    assert.equal(position.restating, false);
    assert.equal(position.value, 300);
  });
}

test("a refused seek rejects the move with its error, starts nothing and ends restating", async () => {
  const position = new SeekPosition();
  const seeks = new Seeks();
  const failure = new Error("the proxy refused the seek");
  const announced = [];
  const moved = position.move(300, {
    stopLoad: idle,
    reportSeek: (target) => {
      const seek = seeks.write(target);
      seek.ended.catch(() => {}); // `move` tells of the refusal, so a page that drops the wait fails below and not by an unhandled rejection
      return seek;
    },
    announced: (target) => { announced.push(target); },
    restated: () => assert.fail("a failed seek states nothing more"),
    startLoad: () => assert.fail("a failed seek restarts nothing")
  });
  assert.equal(position.restating, true);
  seeks.made[0].fail(failure);
  await assert.rejects(moved, failure);
  assert.deepEqual(announced, [300]);
  assert.equal(position.restating, false);
});

for (const order of [[0, 1], [1, 0]]) {
  test(`of two moves only the later one loads, with the answers in the order ${order.join(", ")}`, async () => {
    const position = new SeekPosition();
    const seeks = new Seeks();
    const calls = { announced: [], restated: [], startLoad: [] };
    const actions = {
      stopLoad: idle, reportSeek: seeks.write,
      announced: (target) => { calls.announced.push(target); },
      restated: (target) => { calls.restated.push(target); },
      startLoad: (target) => { calls.startLoad.push(target); }
    };
    const moves = [position.move(100, actions), position.move(500, actions)];
    const restating = [];
    for (const at of order) {
      seeks.made[at].end("adopted");
      await moves[at];
      restating.push(position.restating);
    }
    assert.deepEqual(calls, { announced: [100, 500], restated: [500], startLoad: [500] });
    assert.deepEqual(restating, order[0] === 0 ? [true, false] : [false, false], "the window is the later seek's");
  });
}

test("a reset during the wait keeps its own position, ends restating, and the answer after it calls nothing", async () => {
  const position = new SeekPosition();
  const seeks = new Seeks();
  const moved = position.move(500, {
    stopLoad: idle, reportSeek: seeks.write,
    restated: () => assert.fail("a forgotten move states nothing"),
    startLoad: () => assert.fail("a forgotten move loads nothing")
  });
  position.reset(960);
  assert.equal(position.restating, false);
  seeks.made[0].end("adopted");
  await moved;
  await turns();
  assert.equal(position.value, 960);
  assert.equal(position.restating, false);
});

for (const [name, replace] of [
  ["another move", (position, seeks) => position.move(700, { stopLoad: idle, reportSeek: seeks.write, startLoad: idle })],
  ["a reset", (position) => { position.reset(700); }]
]) {
  test(`a move that ${name} has replaced says nothing of the refusal of its seek`, async () => {
    const position = new SeekPosition();
    const seeks = new Seeks();
    const moved = position.move(300, { stopLoad: idle, reportSeek: seeks.write, startLoad: idle });
    void replace(position, seeks);
    seeks.made[0].fail(new Error("refused"));
    await assert.doesNotReject(moved);
    assert.equal(position.value, 700);
  });
}

test("a throwing stopLoad ends the window and writes no seek", async () => {
  const position = new SeekPosition();
  const failure = new Error("stopLoad failed");
  await assert.rejects(position.move(100, {
    stopLoad: () => { throw failure; },
    reportSeek: () => assert.fail("no seek is written"),
    startLoad: idle
  }), failure);
  assert.equal(position.restating, false);
});

test("a throwing restated ends the window", async () => {
  const position = new SeekPosition();
  const seeks = new Seeks();
  const failure = new Error("restated failed");
  let isAnswered = false;
  const moved = position.move(100, {
    stopLoad: idle, reportSeek: seeks.write,
    restated: () => { assert.equal(isAnswered, true, "restated waits for the answer"); throw failure; },
    startLoad: () => assert.fail("a move that threw loads nothing")
  });
  moved.catch(idle);
  await turns();
  isAnswered = true;
  seeks.made[0].end("adopted");
  await assert.rejects(moved, failure);
  assert.equal(position.restating, false);
});

test("a throwing announced rejects the move with its error, ends the window, and the later end of the wait is not unhandled",
  async () => {
    const unhandled = [];
    const watch = (reason) => { unhandled.push(reason); };
    process.on("unhandledRejection", watch);
    try {
      const position = new SeekPosition();
      const seeks = new Seeks();
      const failure = new Error("announced failed");
      const outcome = { settled: false, error: null };
      position.move(300, {
        stopLoad: idle, reportSeek: seeks.write,
        announced: () => { throw failure; },
        restated: () => assert.fail("a move that threw states nothing more"),
        startLoad: () => assert.fail("a move that threw restarts nothing")
      }).then(() => { outcome.settled = true; }, (error) => { Object.assign(outcome, { settled: true, error }); });
      await turns();
      assert.equal(outcome.error, failure);
      assert.equal(position.restating, false);
      seeks.made[0].fail(new Error("the seek failed later"));
      await turns();
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", watch);
    }
  });
