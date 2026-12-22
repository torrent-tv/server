import test from "node:test";
import assert from "node:assert/strict";
import { SeekPosition } from "../public/domain/seek-position.js";

test("a seek stops old loads before reporting and starts only after acknowledgement", async () => {
  const position = new SeekPosition();
  const calls = [];
  let acknowledge;
  const moved = position.move(4868, {
    stopLoad: () => calls.push("stop"),
    reportSeek: target => { calls.push(["report", target]); return new Promise(resolve => { acknowledge = resolve; }); },
    startLoad: target => calls.push(["start", target])
  });
  assert.equal(position.value, 4868);
  assert.deepEqual(calls, ["stop", ["report", 4868]]);
  acknowledge();
  await moved;
  assert.deepEqual(calls.at(-1), ["start", 4868]);
});

test("late replies from rapid seeks cannot restart an earlier destination", async () => {
  const position = new SeekPosition();
  const replies = [];
  const starts = [];
  const actions = {
    stopLoad: () => {},
    reportSeek: () => new Promise(resolve => replies.push(resolve)),
    startLoad: target => starts.push(target)
  };
  const first = position.move(100, actions);
  const last = position.move(500, actions);
  replies[1]();
  await last;
  replies[0]();
  await first;
  assert.deepEqual(starts, [500]);
});

test("changing the file invalidates an outstanding seek", async () => {
  const position = new SeekPosition();
  let acknowledge;
  const starts = [];
  const moved = position.move(500, {
    stopLoad: () => {},
    reportSeek: () => new Promise(resolve => { acknowledge = resolve; }),
    startLoad: target => starts.push(target)
  });
  position.reset(960);
  acknowledge();
  await moved;
  assert.deepEqual(starts, []);
  assert.equal(position.value, 960);
});

// The window between a seek's stopLoad and its end is what the report states as "seek-restatement".
const idle = () => {};

test("restating is false before a seek, true while its report waits, false after its load restarted", async () => {
  const position = new SeekPosition();
  assert.equal(position.restating, false);
  let acknowledge;
  let atReport;
  const starts = [];
  const moved = position.move(300, {
    stopLoad: idle,
    reportSeek: () => { atReport = position.restating; return new Promise(resolve => { acknowledge = resolve; }); },
    startLoad: target => starts.push(target)
  });
  assert.equal(atReport, true, "true when the report is sent, after stopLoad");
  assert.equal(position.restating, true);
  acknowledge();
  await moved;
  assert.deepEqual(starts, [300]);
  assert.equal(position.restating, false);
});

test("restating is false after the seek's report failed", async () => {
  const position = new SeekPosition();
  let fail;
  const moved = position.move(300, {
    stopLoad: idle,
    reportSeek: () => new Promise((_resolve, reject) => { fail = reject; }),
    startLoad: () => assert.fail("a failed seek restarts nothing")
  });
  assert.equal(position.restating, true);
  fail(new Error("proxy refused"));
  await assert.rejects(moved, { message: "proxy refused" });
  assert.equal(position.restating, false);
});

test("restating is false after a reset in the window, and the late answer starts no load", async () => {
  const position = new SeekPosition();
  let acknowledge;
  const starts = [];
  const moved = position.move(500, {
    stopLoad: idle,
    reportSeek: () => new Promise(resolve => { acknowledge = resolve; }),
    startLoad: target => starts.push(target)
  });
  assert.equal(position.restating, true);
  position.reset(0);
  assert.equal(position.restating, false);
  acknowledge();
  await moved;
  assert.deepEqual(starts, []);
  assert.equal(position.restating, false);
});

test("a later seek keeps its own window until its own answer, whichever answer comes first", async () => {
  const position = new SeekPosition();
  const replies = [];
  const starts = [];
  const actions = {
    stopLoad: idle,
    reportSeek: () => new Promise(resolve => replies.push(resolve)),
    startLoad: target => starts.push(target)
  };
  const first = position.move(100, actions);
  const second = position.move(500, actions);
  assert.equal(position.restating, true, "true between the second stopLoad and the second answer");
  replies[1]();
  await second;
  assert.equal(position.restating, false);
  replies[0]();
  await first;
  assert.deepEqual(starts, [500], "the first's late answer starts no load");
  assert.equal(position.restating, false);
});

test("the earlier seek's answer does not end the window of the later seek", async () => {
  const position = new SeekPosition();
  const replies = [];
  const starts = [];
  const actions = {
    stopLoad: idle,
    reportSeek: () => new Promise(resolve => replies.push(resolve)),
    startLoad: target => starts.push(target)
  };
  const first = position.move(100, actions);
  const second = position.move(500, actions);
  replies[0]();
  await first;
  assert.equal(position.restating, true, "the second seek still waits for its answer");
  assert.deepEqual(starts, []);
  replies[1]();
  await second;
  assert.equal(position.restating, false);
  assert.deepEqual(starts, [500]);
});

test("a throwing stopLoad leaves restating false", async () => {
  const position = new SeekPosition();
  const failure = new Error("stopLoad failed");
  await assert.rejects(position.move(100, {
    stopLoad: () => { throw failure; },
    reportSeek: async () => {},
    startLoad: () => {}
  }), failure);
  assert.equal(position.restating, false);
});

// `restated` is the page's moment to state its demand: the proxy has answered the seek, loading has not resumed.
test("restated runs once, with the target, between the seek's answer and its load restart, still inside the window",
  async () => {
    const position = new SeekPosition();
    const calls = [];
    await position.move(300, {
      stopLoad: () => calls.push("stopLoad"),
      reportSeek: async target => { calls.push(["reportSeek", target]); },
      restated: target => calls.push(["restated", target, position.restating]),
      startLoad: target => calls.push(["startLoad", target])
    });
    assert.deepEqual(calls, ["stopLoad", ["reportSeek", 300], ["restated", 300, true], ["startLoad", 300]]);
  });

test("restated is not called when the seek's report failed", async () => {
  const position = new SeekPosition();
  const failure = new Error("proxy refused");
  await assert.rejects(position.move(300, {
    stopLoad: idle,
    reportSeek: async () => { throw failure; },
    restated: () => assert.fail("a failed seek states nothing"),
    startLoad: () => assert.fail("a failed seek restarts nothing")
  }), failure);
  assert.equal(position.restating, false);
});

test("a superseded seek's late answer calls neither restated nor startLoad, and only the later seek is restated",
  async () => {
    const position = new SeekPosition();
    const replies = [];
    const restated = [];
    const starts = [];
    const actions = {
      stopLoad: idle,
      reportSeek: () => new Promise(resolve => replies.push(resolve)),
      restated: target => restated.push(target),
      startLoad: target => starts.push(target)
    };
    const first = position.move(100, actions);
    const second = position.move(500, actions);
    replies[1]();
    await second;
    replies[0]();
    await first;
    assert.deepEqual(restated, [500]);
    assert.deepEqual(starts, [500]);
  });

test("restated is not called after a reset in the window, and the late answer starts no load", async () => {
  const position = new SeekPosition();
  let acknowledge;
  const moved = position.move(500, {
    stopLoad: idle,
    reportSeek: () => new Promise(resolve => { acknowledge = resolve; }),
    restated: () => assert.fail("a reset seek states nothing"),
    startLoad: () => assert.fail("a reset seek restarts nothing")
  });
  position.reset(0);
  acknowledge();
  await moved;
  assert.equal(position.restating, false);
});

test("a throwing restated ends the window", async () => {
  const position = new SeekPosition();
  const failure = new Error("restated failed");
  await assert.rejects(position.move(100, {
    stopLoad: idle,
    reportSeek: async () => {},
    restated: () => { throw failure; },
    startLoad: idle
  }), failure);
  assert.equal(position.restating, false);
});

test("a move given no restated calls stopLoad, reportSeek and startLoad, and restating holds from the first to the last",
  async () => {
    const position = new SeekPosition();
    const calls = [];
    await position.move(300, {
      stopLoad: () => calls.push(["stopLoad"]),
      reportSeek: async () => { calls.push(["reportSeek", position.restating]); },
      startLoad: () => calls.push(["startLoad", position.restating])
    });
    assert.deepEqual(calls, [["stopLoad"], ["reportSeek", true], ["startLoad", true]]);
    assert.equal(position.restating, false);
  });

/** Lets every promise chain that needs no timer run to its end. */
async function turns() {
  for (let turn = 0; turn < 3; turn += 1) await new Promise(resolve => setImmediate(resolve));
}

// `announced` is the page's moment to state the demand of the new viewing: in the same synchronous step that starts
// `reportSeek`, before the answer is awaited (torrent-tv/meta#239, AC-53).
test("announced runs with the target in the step that starts reportSeek, inside the window, before any answer",
  async () => {
    const position = new SeekPosition();
    const calls = [];
    let acknowledge;
    const moved = position.move(300, {
      stopLoad: () => calls.push("stopLoad"),
      reportSeek: async target => {
        calls.push(["reportSeek begins", target]);
        await new Promise(resolve => { acknowledge = resolve; });
        calls.push("reportSeek answered");
      },
      announced: target => calls.push(["announced", target, position.restating]),
      restated: target => calls.push(["restated", target]),
      startLoad: target => calls.push(["startLoad", target])
    });
    assert.deepEqual(calls, ["stopLoad", ["reportSeek begins", 300], ["announced", 300, true]],
      "all of it before `move` returns its promise");
    acknowledge();
    await moved;
    assert.deepEqual(calls.slice(3), ["reportSeek answered", ["restated", 300], ["startLoad", 300]]);
    assert.equal(position.restating, false);
  });

test("a superseded move has announced its own target, and only the later move is restated and restarted",
  async () => {
    const position = new SeekPosition();
    const replies = [];
    const announced = [];
    const restated = [];
    const starts = [];
    const actions = {
      stopLoad: idle,
      reportSeek: () => new Promise(resolve => replies.push(resolve)),
      announced: target => announced.push(target),
      restated: target => restated.push(target),
      startLoad: target => starts.push(target)
    };
    const first = position.move(100, actions);
    const second = position.move(500, actions);
    replies[1]();
    await second;
    replies[0]();
    await first;
    assert.deepEqual(announced, [100, 500]);
    assert.deepEqual(restated, [500]);
    assert.deepEqual(starts, [500]);
  });

test("a move whose reportSeek fails has announced once before the rejection, and restating ends", async () => {
  const position = new SeekPosition();
  const failure = new Error("proxy refused");
  const announced = [];
  await assert.rejects(position.move(300, {
    stopLoad: idle,
    reportSeek: async () => { throw failure; },
    announced: target => announced.push(target),
    restated: () => assert.fail("a failed seek states nothing more"),
    startLoad: () => assert.fail("a failed seek restarts nothing")
  }), failure);
  assert.deepEqual(announced, [300]);
  assert.equal(position.restating, false);
});

test("a throwing announced rejects the move with its error, ends the window, and the later failure of reportSeek is not unhandled",
  async () => {
    const unhandled = [];
    const watch = reason => unhandled.push(reason);
    process.on("unhandledRejection", watch);
    try {
      const position = new SeekPosition();
      const failure = new Error("announced failed");
      let failReport;
      const moved = position.move(300, {
        stopLoad: idle,
        reportSeek: () => new Promise((_resolve, reject) => { failReport = reject; }),
        announced: () => { throw failure; },
        restated: () => assert.fail("a move that threw states nothing more"),
        startLoad: () => assert.fail("a move that threw restarts nothing")
      });
      // Followed without waiting for it, so a move that never settles fails the assertion instead of hanging.
      const outcome = { settled: false, error: null };
      moved.then(() => { outcome.settled = true; }, error => { outcome.settled = true; outcome.error = error; });
      await turns();
      assert.equal(outcome.error, failure);
      assert.equal(position.restating, false);
      failReport?.(new Error("reportSeek failed later"));
      await turns();
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", watch);
    }
  });

test("a move given no announced is as before: stopLoad, reportSeek, restated, startLoad, restating true to the last", async () => {
  const position = new SeekPosition();
  const calls = [];
  await position.move(300, {
    stopLoad: () => calls.push(["stopLoad"]),
    reportSeek: async () => { calls.push(["reportSeek", position.restating]); },
    restated: () => calls.push(["restated", position.restating]),
    startLoad: () => calls.push(["startLoad", position.restating])
  });
  assert.deepEqual(calls, [["stopLoad"], ["reportSeek", true], ["restated", true], ["startLoad", true]]);
  assert.equal(position.restating, false);
});
