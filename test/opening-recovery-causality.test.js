import assert from "node:assert/strict";
import test from "node:test";
import { waitTrace } from "../public/domain/wait-trace.js";
import { TORRENT_EVENTS } from "../public/shared/events.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const SOURCE = /^POST \/api\/sources$/;
const LATER_MAGNET = `magnet:?xt=urn:btih:${"b".repeat(40)}&dn=Film`;

async function readingSource(t) {
  const tape = [];
  const wasEnabled = waitTrace.enabled;
  waitTrace.enabled = true;
  t.mock.method(waitTrace, "emit", row => { tape.push(row); });
  t.after(() => { waitTrace.enabled = wasEnabled; });
  const proxy = new ProxyProcess();
  proxy.hold(SOURCE);
  const page = await ViewingPage.load(t, proxy, { search: "?waitTrace=1" });
  const originAt = performance.now();
  await page.open({ fileIndex: 3, currentTime: 754 });
  await page.until(() => proxy.held.length === 1, "the first native source registration is outstanding");
  assert.equal(proxy.sessionStarts.length, 0, "no file has been admitted");
  const initial = proxy.asked(SOURCE)[0];
  assert.ok(initial, "the old transport actually sent its registration");
  return { page, proxy, tape, originAt, initial };
}

function loseSource({ page, tape }) {
  const next = new ProxyProcess();
  next.hold(SOURCE);
  page.network.process = next;
  const oldPeers = [...page.network.peers];
  const media = page.network.open("media").at(-1);
  assert.ok(media);
  const loss = { event: "fixture-media-close", at: performance.now() };
  tape.push(loss);
  media.close();
  return { next, oldPeers, loss };
}

async function recovered({ page, proxy, tape }, { next, oldPeers }, fileIndex) {
  await page.until(() => next.held.length === 1, "the replacement transport really sends one source registration");
  const [request] = next.asked(SOURCE);
  assert.ok(request);
  const arrived = { event: "fixture-registration-received", at: performance.now() };
  tape.push(arrived);
  assert.equal(next.asked(SOURCE).length, 1);
  assert.equal(request.channel.readyState, "open");
  assert.ok(oldPeers.every(peer => peer.closed === 1), "the old native peers have been closed");
  assert.equal(page.linesOf(/transport lost before a file was chosen — reading the torrent again \(cycle 1\)/).length, 1);
  assert.deepEqual(page.linesOf(/reconnect attempt/), [], "recovery did not run the already-selected file ladder");
  proxy.release();
  next.release();
  await page.until(() => page.state === "ADVANCING" && page.video.readyState >= 2, "the chosen file plays after the source reply");
  assert.deepEqual(next.sessionStarts.map(({ body }) => JSON.parse(body).fileIndex), [fileIndex]);
  assert.equal(proxy.sessionStarts.length, 0, "the retired source reply cannot start a file");
  assert.deepEqual(page.shown.filter(({ kind }) => kind === "failure" || kind === "error screen"), []);
  return { request, arrived };
}

const recovery = tape => tape.filter(row => row.event === "opening-retry" && row.row === "Recovery");

test("pre-file source recovery observes its actual wake on the same operation before the replacement dispatch",
  { timeout: 4_000 }, async t => {
    const scene = await readingSource(t);
    const retry = loseSource(scene);
    const { request, arrived } = await recovered(scene, retry, 3);
    assert.notEqual(request.channel, scene.initial.channel, "the new source request used a different native channel");
    assert.equal(request.body, scene.initial.body, "the automatic recovery reads exactly the same source");

    const observed = recovery(scene.tape);
    const armed = observed.find(row => row.phase === "arm");
    assert.ok(armed?.op && armed.resource, "the actually recovered pre-file loss must have an observed arm");
    const woke = observed.find(row => row.phase === "wake" && row.op === armed.op && row.resource === armed.resource);
    assert.ok(woke, "the actual pre-file wake must be on the originally armed operation, not a different gate");
    const dispatched = observed.filter(row => row.phase === "dispatch");
    assert.equal(dispatched.length, 1, "only the actually accepted restart dispatched");
    const [dispatch] = dispatched;
    assert.equal(dispatch.op, armed.op);
    assert.equal(dispatch.resource, armed.resource);
    assert.ok(dispatch.attempt, "actual recovery has an opening attempt of its own");
    const positions = [retry.loss, armed, woke, dispatch, arrived].map(row => scene.tape.indexOf(row));
    assert.ok(positions.every((index, at) => at === 0 || index > positions[at - 1]),
      "real loss → arm → exact wake → accepted dispatch → replacement registration");
    assert.ok([armed, woke, dispatch].every(row => row.at >= retry.loss.at && row.at <= arrived.at));
    assert.ok([armed, woke, dispatch].every(row => row.dueAt === undefined && row.delayMs === undefined),
      "a native transport loss has no scheduled deadline");
    assert.deepEqual(scene.tape.filter(row => row.event === "opening-cut" && row.kind === "intent").map(row => row.originAt),
      [scene.originAt], "recovery retains the viewer's original input and never invents a second one");
  });

test("a real new source submitted before the queued pre-file recovery retires that retry without dispatch",
  { timeout: 4_000 }, async t => {
    const scene = await readingSource(t);
    const retry = loseSource(scene);
    // The existing serialized playback task is still unwinding here; the viewer replaces its queued recovery.
    document.dispatchEvent(new CustomEvent(TORRENT_EVENTS.MAGNET_READY,
      { detail: { magnetUri: LATER_MAGNET, fileIndex: 2, currentTime: 12 } }));
    const { request } = await recovered(scene, retry, 2);
    assert.match(request.body, new RegExp("b".repeat(40)), "only the newly requested source reached the new transport");
    assert.doesNotMatch(request.body, new RegExp("a".repeat(40)));

    const observed = recovery(scene.tape);
    const armed = observed.find(row => row.phase === "arm");
    assert.ok(armed?.op && armed.resource, "the real queued restart is observed even when replaced by the viewer");
    assert.ok(observed.some(row => row.op === armed.op && row.resource === armed.resource &&
      (row.phase === "discard" || (row.phase === "end" && ["cancelled", "superseded"].includes(row.outcome)))),
      "the exact replaced Recovery operation must be retired");
    assert.deepEqual(observed.filter(row => row.phase === "dispatch"), [],
      "the obsolete automatic restart did not dispatch, and could not take credit for the new source's send");
  });
