import assert from "node:assert/strict";
import test from "node:test";

const load = async () => (await import("../public/domain/request-demand.js")).inFlightStreamsOf;
const none = { forwardLimitSeconds: null, streams: { video: null, audio: null } };
const fragment = (state, sn, start) => ({ state, frag: { sn, stats: { loading: { start } } } });

test("each stream reports its state, fragment number and release age, with the forward limit", { todo: "S-AC-2" }, async () => {
  const inFlightStreamsOf = await load();
  const hls = {
    maxBufferLength: 30,
    inFlightFragments: { main: fragment("PARSED", 7, 900), audio: { state: "IDLE", frag: null } }
  };
  assert.deepEqual(inFlightStreamsOf(hls, 1_000), {
    forwardLimitSeconds: 30,
    streams: {
      video: { state: "PARSED", sn: 7, releasedAgeMs: 100 },
      audio: { state: "IDLE", sn: null, releasedAgeMs: null }
    }
  });
});

for (const state of ["IDLE", "FRAG_LOADING", "PARSING", "PARSED", "WAITING_LEVEL", "STOPPED", "ERROR", "ENDED"]) {
  test(`state ${state} is reported by its own name`, { todo: "S-AC-2" }, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment(state, 1, 1) } }, 10);
    assert.equal(result.streams.video.state, state);
  });
}

for (const state of ["KEY_LOADING", "WAITING_TRACK", "WAITING_INIT_PTS", "FRAG_LOADING_WAITING_RETRY", "NOT_A_STATE"]) {
  test(`state ${state} is reported as OTHER`, { todo: "S-AC-2" }, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { audio: fragment(state, 1, 1) } }, 10);
    assert.equal(result.streams.audio.state, "OTHER");
  });
}

test("a stream hls.js does not list is null", { todo: "S-AC-2" }, async () => {
  const inFlightStreamsOf = await load();
  const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("IDLE", 1, 1) } }, 10);
  assert.equal(result.streams.audio, null);
  assert.notEqual(result.streams.video, null);
});

for (const [name, sn] of [["a fraction", 1.5], ["a string", "7"], ["not a number", Number.NaN],
  ["beyond the safe integers", 2 ** 53], ["missing", undefined]]) {
  test(`a fragment number that is ${name} is reported as null`, { todo: "S-AC-2" }, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("PARSED", sn, 1) } }, 10);
    assert.equal(result.streams.video.sn, null);
  });
}

test("fragment number 0 is a valid number", { todo: "S-AC-2" }, async () => {
  const inFlightStreamsOf = await load();
  const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("PARSED", 0, 1) } }, 10);
  assert.equal(result.streams.video.sn, 0);
});

for (const [name, start] of [["now", 1_000], ["in the future", 1_001], ["missing", undefined], ["not a number", "900"]]) {
  test(`a load start ${name} gives no release age`, { todo: "S-AC-2" }, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("PARSED", 2, start) } }, 1_000);
    assert.equal(result.streams.video.releasedAgeMs, null);
  });
}

test("a fragment without stats gives no release age", { todo: "S-AC-2" }, async () => {
  const inFlightStreamsOf = await load();
  const hls = { maxBufferLength: 30, inFlightFragments: { main: { state: "FRAG_LOADING", frag: { sn: 2 } } } };
  assert.equal(inFlightStreamsOf(hls, 1_000).streams.video.releasedAgeMs, null);
});

for (const [name, value] of [["zero", 0], ["negative", -1], ["infinite", Number.POSITIVE_INFINITY],
  ["not a number", Number.NaN], ["missing", undefined]]) {
  test(`a maxBufferLength that is ${name} gives a null forward limit`, { todo: "S-AC-2" }, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: value, inFlightFragments: { main: fragment("IDLE", 1, 1) } }, 10);
    assert.equal(result.forwardLimitSeconds, null);
  });
}

test("an hls.js without inFlightFragments gives no streams and no limit", { todo: "S-AC-2" }, async () => {
  const inFlightStreamsOf = await load();
  assert.deepEqual(inFlightStreamsOf({ maxBufferLength: 30 }, 10), none);
});

test("a throwing inFlightFragments getter gives no streams and no limit", { todo: "S-AC-2" }, async () => {
  const inFlightStreamsOf = await load();
  const hls = { maxBufferLength: 30, get inFlightFragments() { throw new Error("detached"); } };
  assert.deepEqual(inFlightStreamsOf(hls, 10), none);
});
