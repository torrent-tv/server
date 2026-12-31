import test from "node:test";
import assert from "node:assert/strict";
import { ProxyTransport } from "../public/domain/proxy-transport.js";
import { TorrentSession } from "../public/domain/torrent-session.js";
import { NoCapacityError } from "../public/domain/proxy-outcome.js";
import { problemResponse } from "./fixtures/problems.js";

test("an older proxy cannot be cached as supporting map playback", async () => {
  const session = new TorrentSession(() => {});
  session.current = { sourceType: "magnet", sourceValue: "metadata-only" };
  let registrations = 0;
  const transport = { baseUrl: "proxy", connection: {}, fetch: async () => {
    registrations++;
    return { ok: true, json: async () => ({ sourceKey: "source" }) };
  } };
  await assert.rejects(session.registerSourceOnProxy(transport), /proxy needs an update/);
  transport.fetch = async (_path, options) => {
    registrations++;
    assert.equal(JSON.parse(options.body).consumerId, session.consumerId);
    return { ok: true, json: async () => ({ sourceKey: "source", playbackMapVersion: 1 }) };
  };
  assert.equal(await session.registerSourceOnProxy(transport), "source");
  assert.equal(await session.registerSourceOnProxy(transport), "source");
  assert.equal(registrations, 2);
});

// A source registration is a fact the proxy process holds in its memory, so the page's record of it counts only for the
// connection it was made over (torrent-tv/meta#247, AC-8). A WebRTC transport has one fixed base URL whatever
// connection it holds, and the page swaps the connection inside the same transport object on a reconnect.
const SOURCE_KEY = "torrent:abc";
const TORRENT = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc", files: [{ index: 1, isVideo: true }] };

/** One connection to a proxy process: records its `POST /api/sources` requests and answers them. */
function connectionTo(signalSessionId) {
  const connection = {
    signalSessionId,
    isOpen: true,
    posts: 0,
    async fetch(path, options) {
      assert.equal(path, "/api/sources");
      assert.equal(options.method, "POST");
      connection.posts += 1;
      return { ok: true, json: async () => ({ sourceKey: SOURCE_KEY, playbackMapVersion: 1 }) };
    }
  };
  return connection;
}

function sessionOf(onLog = () => {}) {
  const session = new TorrentSession(onLog);
  session.current = TORRENT;
  return session;
}

test("a registration over a connection is not repeated over the same connection", async () => {
  const connection = connectionTo("s1");
  const transport = ProxyTransport.fromWebRtc(connection);
  const session = sessionOf();
  assert.equal(await session.registerSourceOnProxy(transport), SOURCE_KEY);
  assert.equal(await session.registerSourceOnProxy(transport), SOURCE_KEY);
  assert.equal(connection.posts, 1);
});

test("a registration over an HTTP transport is not repeated", async () => {
  let posts = 0;
  const transport = new ProxyTransport({ baseUrl: "http://192.168.1.5:9090", fetchFn: async () => {
    posts += 1;
    return { ok: true, json: async () => ({ sourceKey: SOURCE_KEY, playbackMapVersion: 1 }) };
  } });
  const session = sessionOf();
  await session.registerSourceOnProxy(transport);
  await session.registerSourceOnProxy(transport);
  assert.equal(posts, 1);
});

test("the connection of a WebRTC transport is the proxy it holds, and the one it was swapped to", () => {
  const first = connectionTo("s1");
  const second = connectionTo("s2");
  const transport = ProxyTransport.fromWebRtc(first);
  assert.equal(transport.connection, first);
  transport.replaceWebRtcProxy(second);
  assert.equal(transport.connection, second);
});

test("a connection swapped in under the same transport is registered on again, over the new connection", async () => {
  const first = connectionTo("s1");
  const second = connectionTo("s2");
  const transport = ProxyTransport.fromWebRtc(first);
  const session = sessionOf();
  await session.registerSourceOnProxy(transport);
  transport.replaceWebRtcProxy(second);
  assert.equal(await session.registerSourceOnProxy(transport), SOURCE_KEY);
  assert.deepEqual([first.posts, second.posts], [1, 1]);
});

test("a new transport over a new connection is registered on again, though both share one base URL", async () => {
  const first = connectionTo("s1");
  const second = connectionTo("s2");
  const oldTransport = ProxyTransport.fromWebRtc(first);
  const newTransport = ProxyTransport.fromWebRtc(second);
  assert.equal(newTransport.baseUrl, oldTransport.baseUrl);
  const session = sessionOf();
  await session.registerSourceOnProxy(oldTransport);
  await session.registerSourceOnProxy(newTransport);
  assert.deepEqual([first.posts, second.posts], [1, 1]);
});

test("a registration that finishes after the connection was swapped does not count for the new connection", async () => {
  const second = connectionTo("s2");
  let answerFirst;
  const first = { ...connectionTo("s1"), fetch: () => new Promise(resolve => { answerFirst = resolve; }) };
  const transport = ProxyTransport.fromWebRtc(first);
  const session = sessionOf();
  const late = session.registerSourceOnProxy(transport);
  transport.replaceWebRtcProxy(second);
  answerFirst({ ok: true, json: async () => ({ sourceKey: SOURCE_KEY, playbackMapVersion: 1 }) });
  assert.equal(await late, SOURCE_KEY);
  await session.registerSourceOnProxy(transport);
  assert.equal(second.posts, 1);
});

test("clearing the session drops the registrations of every connection", async () => {
  const first = connectionTo("s1");
  const second = connectionTo("s2");
  const transport = ProxyTransport.fromWebRtc(first);
  const session = sessionOf();
  await session.registerSourceOnProxy(transport);
  transport.replaceWebRtcProxy(second);
  await session.registerSourceOnProxy(transport);
  session.clear({ keepSource: true });
  await session.registerSourceOnProxy(transport);
  transport.replaceWebRtcProxy(first);
  await session.registerSourceOnProxy(transport);
  assert.deepEqual([first.posts, second.posts], [2, 2]);
});

test("each registration logs one line naming the source and the connection", async () => {
  const lines = [];
  const first = connectionTo("s1");
  const second = connectionTo("s2");
  const transport = ProxyTransport.fromWebRtc(first);
  const session = sessionOf(line => lines.push(line));
  await session.registerSourceOnProxy(transport);
  await session.registerSourceOnProxy(transport);
  transport.replaceWebRtcProxy(second);
  await session.registerSourceOnProxy(transport);
  assert.deepEqual(lines.filter(line => line.includes(SOURCE_KEY)), [`source ${SOURCE_KEY} registered on connection s1`, `source ${SOURCE_KEY} registered on connection s2`]);
});

test("two sources over one connection are each registered once and both stay registered", async () => {
  const connection = connectionTo("s1");
  const transport = ProxyTransport.fromWebRtc(connection);
  const other = { ...TORRENT, sourceValue: "magnet:?xt=urn:btih:def" };
  const session = sessionOf();
  await session.registerSourceOnProxy(transport);
  session.current = other;
  await session.registerSourceOnProxy(transport);
  await session.registerSourceOnProxy(transport);
  session.current = TORRENT;
  await session.registerSourceOnProxy(transport);
  assert.equal(connection.posts, 2);
});

test("HTTP transports with different base URLs are each registered on", async () => {
  const posts = [];
  const httpTransport = baseUrl => new ProxyTransport({ baseUrl, fetchFn: async () => {
    posts.push(baseUrl);
    return { ok: true, json: async () => ({ sourceKey: SOURCE_KEY, playbackMapVersion: 1 }) };
  } });
  const session = sessionOf();
  await session.registerSourceOnProxy(httpTransport("http://192.168.1.5:9090"));
  await session.registerSourceOnProxy(httpTransport("http://192.168.1.6:9090"));
  assert.equal(posts.length, 2);
});

// A webseed URL from the torrent may carry a password or a token, so the log line names only its origin (AC-8).
test("the webseed log line writes only the origin of the URL", async t => {
  const webSeedUrl = "https://user:secret@host.example/path/file.mkv?token=abc";
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, status: 200, headers: new Headers({ "accept-ranges": "bytes" }) }));
  const lines = [];
  const files = [{ index: 0, isVideo: true, relativePath: "file.mkv" }];
  const session = new TorrentSession(line => lines.push(line), { getFiles: () => files });
  session.current = { type: "torrent", files, webSeeds: [webSeedUrl], isMultiFile: false };
  const video = { pause() {}, load() {}, play: async () => {} };
  assert.deepEqual(await session.streamFileToVideo(0, video), { mode: "webseed" });
  const line = lines.find(entry => entry.startsWith("Streaming from webseed"));
  assert.ok(line.includes("https://host.example"), line);
  for (const secret of ["user", "secret", "/path", "token"]) assert.ok(!line.includes(secret), `${secret} in: ${line}`);
});

/** A proxy that answers every registration with what `answer` gives; `posts` counts them. */
function refusing(answer) {
  const transport = { baseUrl: "proxy", connection: {}, posts: 0, fetch: async () => {
    transport.posts += 1;
    return answer();
  } };
  return transport;
}

const failureOf = (session, transport) => session.registerSourceOnProxy(transport).then(
  () => assert.fail("the registration was accepted"), (error) => error);

test("a registration refused for capacity fails as no capacity and is asked again the next time", async () => {
  const transport = refusing(() => problemResponse(409, "no-capacity", { reason: "memory", figures: null }));
  const session = sessionOf();
  for (const posts of [1, 2]) {
    const error = await failureOf(session, transport);
    assert.ok(error instanceof NoCapacityError, String(error));
    assert.equal(error.reason, "memory");
    assert.equal(transport.posts, posts);
  }
});

for (const [what, status, answer] of [
  ["409 with another name", 409, () => problemResponse(409, "output-unavailable")],
  ["409 without a name", 409, () => problemResponse(409, null, { detail: "no-capacity" })],
  ["409 with no problem", 409, () => new Response("<html>", { status: 409 })],
  ["500", 500, () => problemResponse(500, "no-capacity")]
]) {
  test(`a registration answered ${what} fails with its status`, async () => {
    const error = await failureOf(sessionOf(), refusing(answer));
    assert.ok(!(error instanceof NoCapacityError));
    assert.equal(error.message, `Proxy source registration failed (${status}).`);
  });
}
