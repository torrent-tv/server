import assert from "node:assert/strict";
import test from "node:test";

const load = async () => (await import("../public/domain/request-demand.js")).inFlightStreamsOf;
const none = { forwardLimitSeconds: null, streams: { video: null, audio: null } };
const fragment = (state, sn, start) => ({ state, frag: { sn, stats: { loading: { start } } } });

test("each stream reports its state, fragment number and release age, with the forward limit", async () => {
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
  test(`state ${state} is reported by its own name`, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment(state, 1, 1) } }, 10);
    assert.equal(result.streams.video.state, state);
  });
}

for (const state of ["KEY_LOADING", "FRAG_LOADING_WAITING_RETRY", "NOT_A_STATE"]) {
  test(`state ${state} is reported as OTHER`, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { audio: fragment(state, 1, 1) } }, 10);
    assert.equal(result.streams.audio.state, "OTHER");
  });
}

// The audio stream's waits: hls.js 1.7.5 gives it WAITING_TRACK and WAITING_INIT_PTS besides the main stream's states.
test("an audio fragment waiting for the picture's timestamps is reported as WAITING_INIT_PTS with its number and release age",
  async () => {
    const inFlightStreamsOf = await load();
    const hls = { maxBufferLength: 30, inFlightFragments: { audio: fragment("WAITING_INIT_PTS", 0, 900) } };
    assert.deepEqual(inFlightStreamsOf(hls, 1_000).streams.audio, { state: "WAITING_INIT_PTS", sn: 0, releasedAgeMs: 100 });
  });

test("an audio stream waiting for its track is reported as WAITING_TRACK", async () => {
  const inFlightStreamsOf = await load();
  const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { audio: fragment("WAITING_TRACK", 1, 1) } }, 10);
  assert.equal(result.streams.audio.state, "WAITING_TRACK");
});

for (const state of ["WAITING_INIT_PTS", "WAITING_TRACK"]) {
  test(`${state} carries no stop reason, though one is given`, async () => {
    const inFlightStreamsOf = await load();
    const hls = { maxBufferLength: 30, inFlightFragments: { audio: fragment(state, 0, 1) } };
    assert.deepEqual(inFlightStreamsOf(hls, 10, "seek-restatement").streams.audio, { state, sn: 0, releasedAgeMs: 9 });
  });
}

test("a stream hls.js does not list is null", async () => {
  const inFlightStreamsOf = await load();
  const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("IDLE", 1, 1) } }, 10);
  assert.equal(result.streams.audio, null);
  assert.notEqual(result.streams.video, null);
});

for (const [name, sn] of [["a fraction", 1.5], ["a string", "7"], ["not a number", Number.NaN],
  ["beyond the safe integers", 2 ** 53], ["missing", undefined]]) {
  test(`a fragment number that is ${name} is reported as null`, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("PARSED", sn, 1) } }, 10);
    assert.equal(result.streams.video.sn, null);
  });
}

test("fragment number 0 is a valid number", async () => {
  const inFlightStreamsOf = await load();
  const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("PARSED", 0, 1) } }, 10);
  assert.equal(result.streams.video.sn, 0);
});

for (const [name, start] of [["now", 1_000], ["in the future", 1_001], ["missing", undefined], ["not a number", "900"]]) {
  test(`a load start ${name} gives no release age`, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("PARSED", 2, start) } }, 1_000);
    assert.equal(result.streams.video.releasedAgeMs, null);
  });
}

test("a fragment without stats gives no release age", async () => {
  const inFlightStreamsOf = await load();
  const hls = { maxBufferLength: 30, inFlightFragments: { main: { state: "FRAG_LOADING", frag: { sn: 2 } } } };
  assert.equal(inFlightStreamsOf(hls, 1_000).streams.video.releasedAgeMs, null);
});

for (const [name, value] of [["zero", 0], ["negative", -1], ["infinite", Number.POSITIVE_INFINITY],
  ["not a number", Number.NaN], ["missing", undefined]]) {
  test(`a maxBufferLength that is ${name} gives a null forward limit`, async () => {
    const inFlightStreamsOf = await load();
    const result = inFlightStreamsOf({ maxBufferLength: value, inFlightFragments: { main: fragment("IDLE", 1, 1) } }, 10);
    assert.equal(result.forwardLimitSeconds, null);
  });
}

test("an hls.js without inFlightFragments gives no streams and no limit", async () => {
  const inFlightStreamsOf = await load();
  assert.deepEqual(inFlightStreamsOf({ maxBufferLength: 30 }, 10), none);
});

test("a throwing inFlightFragments getter gives no streams and no limit", async () => {
  const inFlightStreamsOf = await load();
  const hls = { maxBufferLength: 30, get inFlightFragments() { throw new Error("detached"); } };
  assert.deepEqual(inFlightStreamsOf(hls, 10), none);
});

const readable = { maxBufferLength: 30, inFlightFragments: { main: fragment("IDLE", 1, 1) } };
const unreadableGetter = { maxBufferLength: 30, get inFlightFragments() { throw new Error("detached"); } };
const unreadableFrag = {
  maxBufferLength: 30,
  inFlightFragments: { main: { state: "IDLE", get frag() { throw new Error("frag gone"); } } }
};
const warnLine = "[torrent-tv][demand] hls.js streams could not be read";

// The outage flag lives in the module and persists across tests: each starts with a completed read.
async function warnings(t, read) {
  const inFlightStreamsOf = await load();
  inFlightStreamsOf(readable, 10);
  const lines = [];
  t.mock.method(console, "warn", (...values) => lines.push(values));
  read(inFlightStreamsOf);
  return lines;
}

test("two reads of a throwing inFlightFragments getter warn once, with the error", async (t) => {
  const lines = await warnings(t, (read) => {
    assert.deepEqual(read(unreadableGetter, 10), none);
    assert.deepEqual(read(unreadableGetter, 20), none);
  });
  assert.equal(lines.length, 1);
  assert.equal(lines[0][0], warnLine);
  assert.equal(lines[0][1].message, "detached");
});

test("two reads of a stream whose frag throws warn once, with the error", async (t) => {
  const lines = await warnings(t, (read) => {
    assert.deepEqual(read(unreadableFrag, 10), none);
    assert.deepEqual(read(unreadableFrag, 20), none);
  });
  assert.equal(lines.length, 1, "a failing frag read warns once per outage, not on every read");
  assert.equal(lines[0][0], warnLine);
  assert.equal(lines[0][1].message, "frag gone");
});

test("a failed read, a completed read and a failed read warn twice", async (t) => {
  const lines = await warnings(t, (read) => {
    assert.deepEqual(read(unreadableGetter, 10), none);
    assert.equal(read(readable, 10).streams.video.state, "IDLE");
    assert.deepEqual(read(unreadableGetter, 10), none);
  });
  assert.equal(lines.length, 2);
});

test("a completed read warns nothing", async (t) => {
  const lines = await warnings(t, (read) => { read(readable, 10); });
  assert.deepEqual(lines, []);
});

const SEEK = "seek-restatement";
const stopped = { state: "STOPPED", frag: null };

test("a stopped stream says why it stopped when the reason is given", async () => {
  const inFlightStreamsOf = await load();
  const hls = { maxBufferLength: 30, inFlightFragments: { main: stopped, audio: { state: "IDLE", frag: null } } };
  const { streams } = inFlightStreamsOf(hls, 1_000, SEEK);
  assert.deepEqual(streams.video, { state: "STOPPED", sn: null, releasedAgeMs: null, stoppedFor: SEEK });
  assert.deepEqual(streams.audio, { state: "IDLE", sn: null, releasedAgeMs: null });
  assert.equal("stoppedFor" in streams.audio, false);
});

test("both streams say why they stopped when both are stopped", async () => {
  const inFlightStreamsOf = await load();
  const { streams } = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: stopped, audio: stopped } }, 1_000, SEEK);
  assert.equal(streams.video.stoppedFor, SEEK);
  assert.equal(streams.audio.stoppedFor, SEEK);
});

test("a stopped stream without a given reason has no stoppedFor", async () => {
  const inFlightStreamsOf = await load();
  const { streams } = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: stopped } }, 1_000);
  assert.deepEqual(streams.video, { state: "STOPPED", sn: null, releasedAgeMs: null });
});

test("an unknown stoppedFor value is dropped from the entry and the known one is kept", async () => {
  const inFlightStreamsOf = await load();
  const hls = { maxBufferLength: 30, inFlightFragments: { main: stopped } };
  const unknown = inFlightStreamsOf(hls, 1_000, "something-else").streams.video;
  assert.deepEqual(unknown, { state: "STOPPED", sn: null, releasedAgeMs: null });
  assert.equal(inFlightStreamsOf(hls, 1_000, SEEK).streams.video.stoppedFor, SEEK);
});

test("a stream that is not stopped has no stoppedFor even when a reason is given", async () => {
  const inFlightStreamsOf = await load();
  const { streams } = inFlightStreamsOf({ maxBufferLength: 30, inFlightFragments: { main: fragment("PARSED", 7, 900) } }, 1_000, SEEK);
  assert.deepEqual(streams.video, { state: "PARSED", sn: 7, releasedAgeMs: 100 });
});
