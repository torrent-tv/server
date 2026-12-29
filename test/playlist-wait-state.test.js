import test from "node:test";
import assert from "node:assert/strict";
import { TorrentSession, waitForHlsPlaylist } from "../public/domain/torrent-session.js";

test("allocation has no production deadline and a terminal warmup refusal is not retried", async () => {
  const session = new TorrentSession();
  let requests = 0;
  await assert.rejects(session.tryCreateTranscodeSession({ fetch: async (_path, options) => {
    requests++;
    assert.equal(options.timeoutMs, 0);
    assert.equal(options.signal, session.abortController.signal);
    return Response.json({ error: "HLS playlist is still warming up", retryable: false }, { status: 500 });
  } }, "source", 0), error => error.canRetry === false);
  assert.equal(requests, 1);
});

test("a ready media playlist completes without a production deadline", async () => {
  await waitForHlsPlaylist("/playlist", { fetchFn: async () =>
    new Response("#EXTM3U\n#EXTINF:4,\nsegment.m4s", { status: 200 }) });
});

test("terminal playlist failures cannot automatically restart the output", async () => {
  for (const status of [404, 410, 422, 500, 503]) {
    let requests = 0;
    await assert.rejects(waitForHlsPlaylist("/playlist", { fetchFn: async () => {
      requests++;
      return Response.json({ error: "Unavailable sample", retryable: false }, { status });
    } }), error => error.isProxyRefusal === true && error.canRetry === false);
    assert.equal(requests, 1);
  }
});

test("a cancelled viewer does not request a playlist", async () => {
  await assert.rejects(waitForHlsPlaylist("/playlist", {
    signal: AbortSignal.abort(), fetchFn: () => assert.fail("cancelled viewer requested bytes")
  }), { name: "AbortError" });
});

test("cancellation interrupts a legacy pending-response delay", async () => {
  const cancellation = new AbortController();
  const waiting = waitForHlsPlaylist("/playlist", {
    signal: cancellation.signal,
    fetchFn: async () => new Response(null, { status: 202, headers: { "Retry-After": "3600" } })
  });
  await new Promise(resolve => setImmediate(resolve));
  cancellation.abort();
  await assert.rejects(waiting, { name: "AbortError" });
});

// The wait stated with an answer (torrent-tv/meta#588). The clock is mocked; as in a browser and in Node, a delay that
// does not fit a signed 32-bit number of milliseconds runs at once.
const LONGEST_DELAY_MS = 2 ** 31 - 1;

const waitForPlaylist = (signal, fetchFn) => waitForHlsPlaylist("/playlist", { signal, fetchFn });

/**
 * The moments, in ms from the first, at which the page asks while `answer` gives every answer.
 *
 * @param {(signal: AbortSignal, fetchFn: () => Promise<Response>) => Promise<unknown>} [wait] - What asks.
 */
async function askedWhile(t, answer, untilMs, wait = waitForPlaylist) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const mocked = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (run, ms, ...args) => mocked(run, ms > LONGEST_DELAY_MS ? 1 : ms, ...args));
  const cancellation = new AbortController();
  const asked = [];
  const waiting = wait(cancellation.signal, async () => {
    asked.push(Date.now());
    return answer();
  });
  const ended = assert.rejects(waiting, { name: "AbortError" });
  const settled = () => new Promise(resolve => setImmediate(resolve));
  await settled();
  while (Date.now() < untilMs) {
    t.mock.timers.tick(1);
    await settled();
  }
  cancellation.abort();
  await ended;
  t.mock.reset();
  return asked;
}

/** The same while every answer is `status` with this `Retry-After`. */
const askedAt = (t, status, retryAfter, untilMs) => askedWhile(t,
  () => new Response(null, { status, headers: retryAfter === null ? {} : { "Retry-After": retryAfter } }), untilMs);

for (const status of [202, 503, 404]) {
  test(`a ${status} that states a wait of 9000000000 s is asked again after 3000 ms`, { timeout: 30_000 }, async t => {
    assert.deepEqual(await askedAt(t, status, "9000000000", 3000), [0, 3000]);
  });

  test(`a ${status} that states a wait of 0 s is asked again after 250 ms, each time`,
    { timeout: 30_000 }, async t => {
      assert.deepEqual(await askedAt(t, status, "0", 500), [0, 250, 500]);
    });

  test(`a ${status} that states a wait of 1 s, as the proxy does, is asked again after 1000 ms`, { timeout: 30_000 }, async t => {
    assert.deepEqual(await askedAt(t, status, "1", 1000), [0, 1000]);
  });

  for (const [stated, retryAfter] of [["nothing", null], ["a date", "Fri, 31 Dec 9999 23:59:59 GMT"], ["a wait below 0", "-1"]]) {
    test(`a ${status} that states ${stated} is asked again after waits that grow by 250 ms`, { timeout: 30_000 }, async t => {
      assert.deepEqual(await askedAt(t, status, retryAfter, 2000), status === 202 ? [0, 500, 1250] : [0, 750, 1750]);
    });
  }
}

for (const [name, answer] of [
  ["a playlist without a segment", () => new Response("#EXTM3U\n")],
  ["a request that fails", () => { throw new Error("no connection"); }]
]) {
  test(`${name} is asked again after waits that grow by 250 ms`, { timeout: 30_000 }, async t => {
    assert.deepEqual(await askedWhile(t, answer, 2000), [0, 750, 1750]);
  });
}

test("a session whose playlist is still warming up is asked for again after waits that grow by 250 ms to 3000 ms",
  { timeout: 30_000 }, async t => {
    const session = new TorrentSession();
    const asked = await askedWhile(t, () => Response.json({ error: "HLS playlist is still warming up" }, { status: 500 }), 22_250,
      (signal, fetchFn) => {
        signal.addEventListener("abort", () => session.abortController.abort());
        return session.tryCreateTranscodeSession({ fetch: fetchFn }, "source", 0);
      });
    assert.deepEqual(asked.slice(1).map((at, index) => at - asked[index]),
      [750, 1000, 1250, 1500, 1750, 2000, 2250, 2500, 2750, 3000, 3000]);
  });

test("a lost connection ends the wait for the playlist", async () => {
  const lost = Object.assign(new Error("Proxy connection lost."), { code: "TRANSPORT_LOST" });
  const cancellation = new AbortController();
  let requests = 0;
  await assert.rejects(waitForHlsPlaylist("/playlist", { signal: cancellation.signal, fetchFn: async () => {
    requests += 1;
    // A wait that goes on is ended here, so that it fails below.
    setImmediate(() => { cancellation.abort(); });
    throw lost;
  } }), lost);
  assert.equal(requests, 1);
});

test("a request that fails over an open connection is asked again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let requests = 0;
  let isDone = false;
  const waiting = waitForHlsPlaylist("/playlist", { fetchFn: async () => {
    requests += 1;
    if (requests === 1) throw new Error("the request was reset");
    return new Response("#EXTM3U\n#EXTINF:4,\nsegment.m4s", { status: 200 });
  } }).then(() => { isDone = true; });
  for (let step = 0; step < 20 && !isDone; step += 1) {
    t.mock.timers.tick(500);
    await new Promise((resolve) => { setImmediate(resolve); });
  }
  assert.equal(isDone, true, "the wait goes on to the playlist");
  await waiting;
  assert.equal(requests, 2);
});
