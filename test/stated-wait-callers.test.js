import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "../services/metadata/adult-http.js";
import { AniListProvider } from "../services/metadata/AniListProvider.js";
import { RequestGate } from "../services/metadata/RequestGate.js";
import { TmdbSource } from "../services/metadata/TmdbSource.js";
import { OpenSubtitles } from "../services/subtitles/OpenSubtitles.js";

/** A whole second, so that an HTTP date states it exactly. */
const NOW = Date.UTC(2026, 0, 1);

/** 24 hours, the longest stated wait (specification of this change). */
const DAY_MS = 24 * 60 * 60_000;

const YEAR_9999 = "Fri, 31 Dec 9999 23:59:59 GMT";
const DATE_IN_30_S = new Date(NOW + 30_000).toUTCString();

/** No spacing between starts: the clock is moved by hand, so only a pause may hold a request back. */
const openGate = () => new RequestGate({ concurrency: 1, perSecond: Number.POSITIVE_INFINITY, queueLimit: 8 });

/** The provider answers `first` once, and then that it holds nothing. */
function provider(first) {
  const asked = { count: 0 };
  asked.fetch = async () => (++asked.count === 1 ? first() : Response.json({ data: { Media: null }, results: [], total_pages: 0 }));
  return asked;
}

const tooMany = headers => () => new Response("{}", { status: 429, headers });

function openSubtitles(fetch) {
  const source = new OpenSubtitles({ key: "test-key", fetch });
  source.http.gate = openGate();
  return source;
}

/** Each reader of `Retry-After`: the provider it names in the log, and how it asks. */
const CALLERS = {
  subtitles: {
    log: "opensubtitles",
    open(fetch) {
      const { http } = openSubtitles(fetch);
      return () => http.json("/api/v1/subtitles");
    }
  },
  "subtitle file": {
    log: "opensubtitles",
    open(fetch) {
      const { http } = openSubtitles(fetch);
      return () => http.file("https://dl.opensubtitles.com/file.srt", ["dl.opensubtitles.com"]);
    }
  },
  adult: {
    log: "provider.example",
    open(fetch) {
      const gate = openGate();
      return () => requestJson({ fetch, gate, label: "ThePornDB", url: "https://provider.example", init: {} });
    }
  },
  AniList: {
    log: "anilist",
    open(fetch) {
      const source = new AniListProvider({ fetch, gate: openGate() });
      return () => source.identify({ externalIds: { anilist: 1 }, names: [] }, { prior: { status: "not-found" }, again: async () => {} });
    }
  },
  TMDB: {
    log: "tmdb",
    open(fetch) {
      const source = new TmdbSource({ token: "test-token", gate: openGate(), fetch });
      return () => source.search("movie", "Title", "en-US", 1, { deadlineAt: Date.now() + 1000 });
    }
  }
};

function mockClock(t) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  t.mock.method(console, "warn", () => {});
}

/** The `[provider]` lines about a pause written while the test runs. */
function pauseLines(t) {
  const lines = [];
  t.mock.method(console, "log", line => {
    if (!String(line).startsWith("[provider] ")) return;
    const entry = JSON.parse(line.slice("[provider] ".length));
    if (entry.operation === "pause") lines.push(entry);
  });
  return lines;
}

/** No request reaches the provider 1 ms before `waitMs` has passed, and one does at `waitMs`. */
async function assertAskedAgainAfter(t, asked, ask, waitMs) {
  await ask().catch(() => {});
  assert.equal(asked.count, 1, "one request states the wait");
  t.mock.timers.setTime(NOW + waitMs - 1);
  await ask().catch(() => {});
  assert.equal(asked.count, 1, `no request ${waitMs - 1} ms later`);
  t.mock.timers.setTime(NOW + waitMs);
  await ask().catch(() => {});
  assert.equal(asked.count, 2, `a request ${waitMs} ms later`);
}

/** One test: the caller is answered a `429` with `headers` and asks again after `waitMs`. */
function pauses(caller, what, headers, waitMs) {
  test(`${caller}: ${what}`, async t => {
    mockClock(t);
    const asked = provider(tooMany(headers));
    await assertAskedAgainAfter(t, asked, CALLERS[caller].open(asked.fetch), waitMs);
  });
}

for (const caller of Object.keys(CALLERS)) {
  pauses(caller, "1000000000 seconds are waited for 24 hours", { "retry-after": "1000000000" }, DAY_MS);
}

// A date in the year 9999, far more than a day ahead.
for (const caller of ["subtitles", "subtitle file", "adult", "AniList", "TMDB"]) {
  pauses(caller, "a date in the year 9999 is waited for 24 hours", { "retry-after": YEAR_9999 }, DAY_MS);
}

for (const caller of ["subtitles", "adult", "AniList", "TMDB"]) {
  pauses(caller, "60 seconds are waited for", { "retry-after": "60" }, 60_000);
}

pauses("subtitles", "a date 30 seconds ahead is waited for", { "retry-after": DATE_IN_30_S }, 30_000);
pauses("TMDB", "a date 30 seconds ahead is waited for", { "retry-after": DATE_IN_30_S }, 30_000);
pauses("adult", "a date 30 seconds ahead is waited for", { "retry-after": DATE_IN_30_S }, 30_000);
pauses("AniList", "a date 30 seconds ahead is waited for", { "retry-after": DATE_IN_30_S }, 30_000);

pauses("subtitles", "0 seconds are waited for 1 second", { "retry-after": "0" }, 1000);
pauses("adult", "0 seconds are waited for the default 60 seconds", { "retry-after": "0" }, 60_000);
pauses("AniList", "0 seconds are waited for the default 60 seconds", { "retry-after": "0" }, 60_000);

pauses("subtitles", "no Retry-After is the default 60 seconds", {}, 60_000);
pauses("adult", "no Retry-After is the default 60 seconds", {}, 60_000);
pauses("AniList", "no Retry-After is the default 60 seconds", {}, 60_000);
pauses("TMDB", "no Retry-After is the default 10 seconds", {}, 10_000);

pauses("subtitles", "an unreadable Retry-After is the default 60 seconds", { "retry-after": "abc" }, 60_000);
pauses("subtitles", "a negative Retry-After is the default 60 seconds", { "retry-after": "-5" }, 60_000);
pauses("adult", "an unreadable Retry-After is the default 60 seconds", { "retry-after": "abc" }, 60_000);
pauses("adult", "an infinite Retry-After is the default 60 seconds", { "retry-after": "9".repeat(400) }, 60_000);
pauses("AniList", "an infinite Retry-After is the default 60 seconds", { "retry-after": "9".repeat(400) }, 60_000);
pauses("TMDB", "an unreadable Retry-After is the default 10 seconds", { "retry-after": "abc" }, 10_000);
pauses("TMDB", "a negative Retry-After is the default 10 seconds", { "retry-after": "-5" }, 10_000);

for (const caller of ["adult", "AniList"]) {
  pauses(caller, "a date already past is the default 60 seconds", { "retry-after": new Date(NOW - 30_000).toUTCString() }, 60_000);
}

// The rate headers of the subtitle providers.
for (const name of ["x-ratelimit-reset-after", "ratelimit-reset"]) {
  pauses("subtitles", `${name} of 1000000000 seconds is waited for 24 hours`, { [name]: "1000000000" }, DAY_MS);
  pauses("subtitles", `an infinite ${name} is the default 60 seconds`, { [name]: "Infinity" }, 60_000);
  pauses("subtitles", `${name} of 0 is the default 60 seconds`, { [name]: "0" }, 60_000);
}
pauses("subtitles", "x-ratelimit-reset in the year 9999 is waited for 24 hours",
  { "x-ratelimit-reset": String(Date.parse(YEAR_9999) / 1000) }, DAY_MS);
pauses("subtitles", "x-ratelimit-reset 30 seconds ahead is waited for", { "x-ratelimit-reset": String((NOW + 30_000) / 1000) }, 30_000);
pauses("subtitles", "the latest of the stated waits is kept", { "retry-after": "30", "x-ratelimit-reset-after": "90" }, 90_000);

/** A download quota that is used up: a 200 with none left, or a 406. */
const QUOTA = {
  200: reset => () => Response.json({ remaining: 0, ...(reset === undefined ? {} : { reset_time_utc: reset }) }),
  406: reset => () => Response.json({ message: "Download limit reached", ...(reset === undefined ? {} : { reset_time_utc: reset }) }, { status: 406 })
};

/** One test: downloads reach the provider again `waitMs` after the quota answer. */
function quota(status, what, reset, waitMs) {
  test(`download quota ${status}: ${what}`, async t => {
    mockClock(t);
    const asked = provider(QUOTA[status](reset));
    const source = openSubtitles(asked.fetch);
    await assertAskedAgainAfter(t, asked, () => source.download({ id: "1" }), waitMs);
  });
}

for (const status of [200, 406]) {
  quota(status, "a reset in the year 9999 is waited for 24 hours", "9999-12-31T23:59:59Z", DAY_MS);
  quota(status, "a reset 30 seconds ahead is waited for", new Date(NOW + 30_000).toISOString(), 30_000);
  quota(status, "no reset time is the default 24 hours", undefined, DAY_MS);
  quota(status, "an unreadable reset time is the default 24 hours", "abc", DAY_MS);
}

// A provider may send anything as its reset time. A list or an object is not a time, whatever it holds.
for (const status of [200, 406]) {
  quota(status, "a reset time that is a list is the default 24 hours", [new Date(NOW + 30_000).toISOString()], DAY_MS);
  quota(status, "a reset time that is a list of 200000 items is the default 24 hours", new Array(200_000).fill(0), DAY_MS);
  quota(status, "a reset time that is an object is the default 24 hours", { at: NOW + 30_000 }, DAY_MS);
  quota(status, "a reset time that is a number is a moment in ms", NOW + 30_000, 30_000);
  quota(status, "a number far ahead is waited for 24 hours", Date.parse(YEAR_9999), DAY_MS);
}

for (const [caller, { log, open }] of Object.entries(CALLERS)) {
  test(`${caller}: a shortened wait writes one line with both numbers and the provider`, async t => {
    mockClock(t);
    const lines = pauseLines(t);
    await open(provider(tooMany({ "retry-after": "1000000000" })).fetch)().catch(() => {});
    assert.equal(lines.length, 1);
    const { provider: named, statedWaitSeconds, waitSeconds } = lines[0];
    assert.deepEqual({ statedWaitSeconds, waitSeconds }, { statedWaitSeconds: 1_000_000_000, waitSeconds: 86_400 });
    assert.equal(named, log);
  });

  test(`${caller}: a wait of 60 seconds writes no line`, async t => {
    mockClock(t);
    const lines = pauseLines(t);
    await open(provider(tooMany({ "retry-after": "60" })).fetch)().catch(() => {});
    assert.deepEqual(lines, []);
  });
}

test("subtitles: an answer with several headers that are cut writes one line", async t => {
  mockClock(t);
  const lines = pauseLines(t);
  const headers = { "retry-after": "1000000000", "x-ratelimit-reset-after": "1000000000", "ratelimit-reset": "1000000000" };
  await CALLERS.subtitles.open(provider(tooMany(headers)).fetch)().catch(() => {});
  assert.equal(lines.length, 1);
});

for (const status of [200, 406]) {
  test(`download quota ${status}: a shortened wait writes one line`, async t => {
    mockClock(t);
    const lines = pauseLines(t);
    const source = openSubtitles(provider(QUOTA[status]("9999-12-31T23:59:59Z")).fetch);
    await source.download({ id: "1" }).catch(() => {});
    assert.equal(lines.length, 1);
    assert.equal(lines[0].provider, "opensubtitles");
    assert.equal(lines[0].waitSeconds, 86_400);
    assert.ok(lines[0].statedWaitSeconds > 86_400);
  });
}

test("TMDB: a Retry-After date at the epoch is over, and the request is tried again at once", async t => {
  mockClock(t);
  const asked = provider(tooMany({ "retry-after": new Date(0).toUTCString() }));
  await CALLERS.TMDB.open(asked.fetch)().catch(() => {});
  assert.equal(asked.count, 2);
});

test("download quota 200: a reset at the epoch is over, and the next download reaches the provider", async t => {
  mockClock(t);
  const asked = provider(QUOTA[200](new Date(0).toISOString()));
  const source = openSubtitles(asked.fetch);
  await source.download({ id: "1" }).catch(() => {});
  await source.download({ id: "1" }).catch(() => {});
  assert.equal(asked.count, 2);
});

/** An answer whose body states a reset far ahead, which only the download quota applies. */
const answeredWithReset = status => () => Response.json({ reset_time_utc: "9999-12-31T23:59:59Z" }, { status });

// `subtitles` asks a search, so its 406 is not the answer to a download.
for (const [caller, status] of [["subtitles", 500], ["subtitles", 406], ["subtitle file", 403], ["adult", 500], ["adult", 429],
  ["AniList", 500], ["TMDB", 500]]) {
  test(`${caller}: a ${status} with a reset far ahead writes no line`, async t => {
    mockClock(t);
    const lines = pauseLines(t);
    await CALLERS[caller].open(provider(answeredWithReset(status)).fetch)().catch(() => {});
    assert.deepEqual(lines, []);
  });
}

test("adult: a 429 without Retry-After whose body states a reset is waited for the default 60 seconds", async t => {
  mockClock(t);
  const asked = provider(answeredWithReset(429));
  await assertAskedAgainAfter(t, asked, CALLERS.adult.open(asked.fetch), 60_000);
});

for (const [what, first] of [
  ["a 500 with a reset far ahead", answeredWithReset(500)],
  ["an answer with downloads left", () => Response.json({ remaining: 5, reset_time_utc: "9999-12-31T23:59:59Z" })]
]) {
  test(`download: after ${what} the next download reaches the provider`, async t => {
    mockClock(t);
    const asked = provider(first);
    const source = openSubtitles(asked.fetch);
    await source.download({ id: "1" }).catch(() => {});
    await source.download({ id: "1" }).catch(() => {});
    assert.equal(asked.count, 2);
  });
}
