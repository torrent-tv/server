import assert from "node:assert/strict";
import test from "node:test";
import { TorrentSession } from "../public/domain/torrent-session.js";

// `TorrentSession.restateFile`: the viewer's file named to the proxy again after a reconnect (torrent-tv/meta#261, AC5), and
// what stops it. The transport is a fake that holds each request until the test answers it. No proxy, no torrent, no browser.
const PLAN_PATH = "/api/playback-plan";
const settle = () => new Promise(resolve => setImmediate(resolve));

/** Holds each request in `requests` until the test ends it. As `fetch` does, it rejects an aborted one, before or after it is made. */
function heldTransport() {
  const requests = [];
  return {
    requests, baseUrl: "http://proxy.invalid/", connection: {}, isHttp: false,
    url: path => `http://proxy.invalid${path}`,
    plans: () => requests.filter(({ path }) => path === PLAN_PATH),
    fetch(path, { headers, body, signal } = {}) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        requests.push({ path, headers, body: JSON.parse(body), fail: reject,
          answer: (status = 200) => resolve(new Response(JSON.stringify({ sourceKey: "torrent:abc", playbackMapVersion: 1 }), { status })) });
      });
    }
  };
}

/** A session whose source is registered on the transport, unless `registered` is false. */
async function sessionOn({ registered = true } = {}) {
  const session = new TorrentSession(() => {});
  session.current = { type: "torrent", sourceType: "magnet", sourceValue: "magnet:?xt=urn:btih:abc",
    files: [{ index: 2, isVideo: true }, { index: 3, isVideo: true }] };
  const transport = heldTransport();
  if (registered) {
    const registration = session.registerSourceOnProxy(transport);
    transport.requests[0].answer();
    await registration;
    transport.requests.length = 0;
  }
  return { session, transport };
}

/** The viewer's position is read by the statement itself, when it is sent. */
const restate = ({ session, transport }, position = () => 600) => session.restateFile(2, position, transport);
const open = ({ session, transport }) => session.prepareProxyPlaybackPlan(3, transport);

test("the position stated is the viewer's when the statement is sent, not when the source began to be registered",
  async () => {
    const scene = await sessionOn({ registered: false });
    let position = 600;
    const outcome = restate(scene, () => position);
    await settle();
    assert.deepEqual(scene.transport.plans(), []);
    position = 1200.5;
    scene.transport.requests[0].answer();
    await settle();
    const [{ body, answer }] = scene.transport.plans();
    answer();

    assert.equal(body.positionSeconds, 1200.5);
    assert.equal(await outcome, "restated");
  });

for (const position of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
  test(`a viewer at ${position} is stated at 0`, async () => {
    const scene = await sessionOn();
    const outcome = restate(scene, () => position);
    await settle();
    const [{ headers, body, answer }] = scene.transport.plans();
    answer();

    assert.equal(body.positionSeconds, 0);
    assert.equal(headers["Content-Type"], "application/json");
    assert.equal(await outcome, "restated");
  });
}

for (const [request, send] of [["the file's statement", restate], ["the plan of a file being opened", open]]) {
  for (const [what, navigator, stated] of [
    ["the browser's name", { userAgent: "Browser/1" }, "Browser/1"],
    ["an empty name for a browser that gives none", {}, ""],
    ["an empty name outside a browser", undefined, ""]
  ]) {
    test(`${request} has ${what}`, async t => {
      const own = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      Object.defineProperty(globalThis, "navigator", { value: navigator, configurable: true });
      t.after(() => Object.defineProperty(globalThis, "navigator", own));
      const scene = await sessionOn();
      const outcome = send(scene).catch(error => error);
      await settle();

      assert.deepEqual(scene.transport.plans().map(({ body }) => body.userAgent), [stated]);
      scene.transport.plans()[0].answer();
      await outcome;
    });
  }
}

for (const [what, next, fileIndex, positionSeconds] of [
  ["another statement", scene => restate(scene, () => 620), 2, 620],
  ["a file being opened", open, 3, 0]
]) {
  test(`${what} aborts an unanswered statement and is not aborted itself`, async () => {
    const scene = await sessionOn();
    const first = restate(scene);
    await settle();
    const aborted = assert.rejects(first, { name: "AbortError" });
    const stands = assert.doesNotReject(next(scene));
    await settle();
    assert.equal(scene.transport.plans().length, 2);
    // Had the statement not been aborted, this would answer it.
    scene.transport.plans()[0].answer();
    await aborted;
    scene.transport.plans()[1].answer();

    await stands;
  });

  test(`${what} stops a statement whose source is still being registered`, async () => {
    const scene = await sessionOn({ registered: false });
    const aborted = assert.rejects(restate(scene), { name: "AbortError" });
    const stands = assert.doesNotReject(next(scene));
    for (const registration of [...scene.transport.requests]) registration.answer();
    await settle();

    assert.deepEqual(scene.transport.plans().map(({ body }) => [body.fileIndex, body.positionSeconds]), [[fileIndex, positionSeconds]]);
    scene.transport.plans()[0].answer();
    await Promise.all([aborted, stands]);
  });
}

for (const [what, end, reason] of [
  ["the proxy's status", ({ answer }) => answer(409), '"the proxy answered 409"'],
  ["an error's message, escaped", ({ fail }) => fail(new Error("lost\nforged line")), String.raw`"lost\nforged line"`],
  ["a reason that is no error", ({ fail }) => fail("closed"), '"closed"']
]) {
  test(`a statement that fails is refused, and the log gives ${what}`, async t => {
    const lines = [];
    t.mock.method(console, "debug", (...said) => { lines.push(said.join(" ")); });
    const scene = await sessionOn();
    const outcome = restate(scene);
    await settle();
    end(scene.transport.plans()[0]);

    assert.equal(await outcome, "refused");
    assert.deepEqual(lines.filter(line => line.includes("restating")), [`[torrent-tv] restating file 2 failed: ${reason}`]);
  });
}
