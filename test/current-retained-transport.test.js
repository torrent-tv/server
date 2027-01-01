import assert from "node:assert/strict";
import test from "node:test";
import { waitTrace } from "../public/domain/wait-trace.js";
import { ProxyProcess } from "./fixtures/viewing-network.js";
import { ViewingPage } from "./fixtures/viewing-page.js";

const BOUND = { timeout: 10_000 };

async function playing(t, enabled = true) {
  const prior = { ...waitTrace };
  Object.assign(waitTrace, { enabled, now: () => performance.now(), current: null, sequence: 0 });
  t.after(() => { Object.assign(waitTrace, prior); });
  const records = [];
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy, { search: enabled ? "?waitTrace=1" : "", readers: () => {
    window.__ttvClientLogger = { recordWaitTrace: row => records.push(JSON.parse(JSON.stringify(row))) };
  } });
  await page.play({ currentTime: 100 });
  return { page, proxy, records };
}

test("a real unbuffered seek re-associates the actual retained transport without another connection", BOUND, async t => {
  const { page, proxy, records } = await playing(t);
  const prior = records.findLast(row => row.event === "opening-link" && row.row === "A2" && row.phase === "retain");
  assert.ok(prior, "a prior acquisition is genuinely retained");
  const peers = page.network.peers.slice();
  const openChannels = peers.flatMap(peer => peer.channels).filter(channel => channel.readyState === "open");
  assert.ok(openChannels.some(channel => channel.label === "proxy-control") && openChannels.length >= 2);
  const before = records.length;
  proxy.viewing.answers = false;
  await page.seek(900);
  const newAction = records.slice(before).findLast(row => row.version === 2 && row.event === "action" && ["begin", "revise"].includes(row.phase));
  assert.ok(newAction, "the native seek actually adopts a new action");
  assert.equal(proxy.viewing.seek.positionSeconds, 900);
  assert.deepEqual(page.network.peers, peers);
  const retained = records.slice(before).filter(row => row.event === "opening-link" && row.row === "A2" &&
    row.phase === "retain" && row.scope?.action === newAction.action && row.scope.revision === newAction.revision);
  assert.equal(retained.length, 1, "current actual seek needs exactly one retained native transport association");
  assert.equal(retained[0].op, prior.op);
  assert.equal(retained[0].resource, prior.resource);
  assert.equal(retained[0].scope.consumer, prior.scope.consumer);
  assert.equal(retained[0].scope.generation, prior.scope.generation);
  assert.ok(retained[0].sequence > newAction.sequence);
  assert.ok(!records.slice(before).some(row => row.event === "opening-op" && row.row === "A2" && row.phase === "start"));
});

test("the later native opening revision witnesses the current retained transport before readiness", BOUND, async t => {
  const { page, records } = await playing(t);
  const revision = records.findLast(row => row.version === 2 && row.event === "action" && row.phase === "revise");
  assert.ok(revision?.revision >= 2, "native startup really advances to a later revision without reconnecting");
  const prior = records.findLast(row => row.event === "opening-link" && row.row === "A2" &&
    row.phase === "retain" && row.scope?.action === revision.action && row.scope.revision < revision.revision);
  assert.ok(prior, "earlier selected revision owns the real held native transport");
  const retained = records.filter(row => row.event === "opening-link" && row.row === "A2" &&
    row.phase === "retain" && row.scope?.action === revision.action && row.scope.revision === revision.revision);
  assert.equal(retained.length, 1, "later native opening revision needs one current retained association");
  assert.deepEqual([retained[0].op, retained[0].resource, retained[0].scope.generation],
    [prior.op, prior.resource, prior.scope.generation]);
  assert.ok(retained[0].sequence > revision.sequence);
  assert.ok(!records.some(row => row.sequence > revision.sequence && row.event === "opening-op" &&
    row.row === "A2" && row.phase === "start"));
  assert.equal(page.network.peers.length, 2);
});

for (const label of ["proxy", "proxy-control"]) {
  test(`an already closed native ${label} channel cannot authorize a retained transport on the next seek`, BOUND, async t => {
    const { page, proxy, records } = await playing(t);
    const channel = page.network.peers.flatMap(peer => peer.channels).find(value => value.label === label);
    assert.ok(channel && channel.readyState === "open", "the native acquisition was previously live");
    // Native readyState changes before the queued close event is delivered.
    // The observer must inspect both currently held channels, not a prior open event.
    channel.readyState = "closed";
    const before = records.length;
    proxy.viewing.answers = false;
    await page.seek(900);
    const next = records.slice(before).findLast(row => row.version === 2 && row.event === "action" &&
      ["begin", "revise"].includes(row.phase));
    assert.ok(next, "the viewer's next seek really entered the native action");
    assert.ok(!records.slice(before).some(row => row.event === "opening-link" && row.row === "A2" &&
      row.phase === "retain" && row.scope?.action === next.action && row.scope.revision === next.revision));
    assert.ok(records.slice(before).some(row => row.event === "opening-state" && row.row === "A2" &&
      ["unknown", "blocked"].includes(row.state) && row.reason &&
      row.scope?.action === next.action && row.scope.revision === next.revision),
    "a closed required native channel is an observed current unavailable state");
  });
}

test("trace-off leaves the ordinary held-transport seek unchanged and emits no trace", BOUND, async t => {
  const { page, proxy, records } = await playing(t, false);
  const peers = page.network.peers.slice();
  proxy.viewing.answers = false;
  await page.seek(900);
  assert.equal(proxy.viewing.seek.positionSeconds, 900);
  assert.deepEqual(page.network.peers, peers);
  assert.equal(records.length, 0);
});
