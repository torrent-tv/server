import assert from "node:assert/strict";
import test from "node:test";

/** A whole second, so that an HTTP date states it exactly. */
const NOW = Date.UTC(2026, 0, 1);

/** 24 hours, the longest stated wait (specification of this change). */
const DAY_MS = 24 * 60 * 60_000;

/** Imported inside each test, so that the absence of the function fails these tests alone. */
const statedWait = () => import("../services/metadata/stated-wait.js");

/** The `[provider]` lines written while the test runs. */
function providerLines(t) {
  const lines = [];
  t.mock.method(console, "log", line => {
    if (String(line).startsWith("[provider] ")) lines.push(JSON.parse(line.slice("[provider] ".length)));
  });
  return lines;
}

test("the longest stated wait is 24 hours", async () => {
  const { LONGEST_STATED_WAIT_MS } = await statedWait();
  assert.equal(LONGEST_STATED_WAIT_MS, DAY_MS);
});

test("a wait of at most 24 hours ends when it says", async () => {
  const { statedWaitEnd } = await statedWait();
  for (const [stated, end] of [["60", NOW + 60_000], [" 60 ", NOW + 60_000], ["0", NOW], ["2.5", NOW + 2500],
    ["86400", NOW + DAY_MS], [new Date(NOW + 30_000).toUTCString(), NOW + 30_000], [NOW + 30_000, NOW + 30_000]]) {
    assert.equal(statedWaitEnd(stated, NOW, "tmdb"), end, JSON.stringify(stated));
  }
});

test("a wait that is already over is returned as it is", async () => {
  const { statedWaitEnd } = await statedWait();
  assert.equal(statedWaitEnd(NOW - 5000, NOW, "tmdb"), NOW - 5000);
  assert.equal(statedWaitEnd(new Date(NOW - 5000).toUTCString(), NOW, "tmdb"), NOW - 5000);
});

test("a wait of more than 24 hours ends after 24 hours", async () => {
  const { statedWaitEnd } = await statedWait();
  for (const stated of ["86401", "1000000000", "Fri, 31 Dec 9999 23:59:59 GMT", Date.UTC(9999, 0, 1)]) {
    assert.equal(statedWaitEnd(stated, NOW, "tmdb"), NOW + DAY_MS, JSON.stringify(stated));
  }
});

test("an empty, negative, infinite or unreadable value states no wait", async () => {
  const { statedWaitEnd } = await statedWait();
  for (const stated of [null, undefined, "", "   ", "-5", "abc", "Infinity", "9".repeat(400), Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    assert.equal(statedWaitEnd(stated, NOW, "tmdb"), null, String(stated));
  }
});

test("a shortened wait is logged with the provider and both numbers of seconds", async t => {
  const { statedWaitEnd } = await statedWait();
  const lines = providerLines(t);
  statedWaitEnd("86401", NOW, "tmdb");
  assert.deepEqual(lines, [{ provider: "tmdb", operation: "pause", statedWaitSeconds: 86_401, waitSeconds: 86_400 }]);
});

test("a wait that is kept writes no line", async t => {
  const { statedWaitEnd } = await statedWait();
  const lines = providerLines(t);
  statedWaitEnd("86400", NOW, "tmdb");
  statedWaitEnd("60", NOW, "tmdb");
  assert.deepEqual(lines, []);
});

test("a wait that ended at the epoch is over, not unstated", async () => {
  const { statedWaitEnd } = await statedWait();
  assert.equal(statedWaitEnd(0, NOW, "tmdb"), 0);
  assert.equal(statedWaitEnd(new Date(0).toUTCString(), NOW, "tmdb"), 0);
});
