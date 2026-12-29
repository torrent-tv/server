/**
 * @file A connection of the page is judged by its silence from its opening, whether or not anything waits on it
 * (torrent-tv/meta#574, stage 3). The production `WebRtcProxy` and `ControlConnection` run over the fake peers of
 * `viewing-network.js`; a proxy process that sends a probe every 500 ms is all there is to hear, and no request is made.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ControlConnection } from "../public/domain/transport/control-connection.js";
import { WebRtcProxy } from "../public/domain/webrtc-proxy.js";
import { Network, PROXY_ID, ProxyProcess } from "./fixtures/viewing-network.js";
import { settled } from "./fixtures/viewing-page.js";

/** `TRANSPORT_SILENCE_WINDOW_MS` of the specification. */
const SILENCE_MS = 60_000;
const PROBE_EVERY_MS = 500;
/** The control connection has one channel, the media connection every other one. */
const kindOf = ({ label }) => (label === "proxy-control" ? "control" : "media");

/** The browser's peers and sockets are those of the network until the test ends, which first calls `close`. */
function installs(t, network, close) {
  const names = { RTCPeerConnection: network.RTCPeerConnection, WebSocket: network.WebSocket,
    location: { protocol: "https:", host: "player.invalid" }, window: globalThis };
  const saved = Object.keys(names).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, value] of Object.entries(names)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => {
    close();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
}

/** One connection of the page to a process; the channels of the kind `silent` open and deliver nothing. */
async function connected(t, { silent = null } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.UTC(2026, 11, 25) });
  const openedAt = Date.now();
  t.mock.method(performance, "now", () => 1_000 + Date.now() - openedAt);
  for (const level of ["debug", "log", "info", "warn"]) t.mock.method(console, level, () => {});
  const network = new Network();
  const process = new ProxyProcess();
  const opened = process.channelOpened.bind(process);
  process.channelOpened = (channel) => {
    channel.isSilent = kindOf(channel) === silent;
    opened(channel);
  };
  network.process = process;
  const proxy = new WebRtcProxy(PROXY_ID);
  installs(t, network, () => { proxy.close(); });
  /** How often each kind of connection was lost. */
  const losses = { media: 0, control: 0 };
  proxy.onConnectionLost = () => { losses.media += 1; };
  proxy.onControlEnded = () => { losses.control += 1; };
  await proxy.connect();
  await settled();
  return {
    network, losses,
    async pass(ms) {
      for (let left = ms; left > 0; left -= PROBE_EVERY_MS) {
        t.mock.timers.tick(Math.min(PROBE_EVERY_MS, left));
        await settled(6);
      }
    }
  };
}

for (const kind of ["media", "control"]) {
  const lost = { media: 0, control: 0, [kind]: 1 };

  test(`a ${kind} connection that opens and never delivers a message is lost after 60 s, with nothing waiting`, async (t) => {
    const { losses, pass } = await connected(t, { silent: kind });
    await pass(SILENCE_MS - PROBE_EVERY_MS);
    assert.deepEqual(losses, { media: 0, control: 0 }, "nothing is lost before the 60 s are over");
    await pass(2 * PROBE_EVERY_MS);
    assert.deepEqual(losses, lost);
  });

  test(`a ${kind} connection that falls silent is lost 60 s after its last message, with nothing waiting`, async (t) => {
    const { network, losses, pass } = await connected(t);
    await pass(100_000);
    assert.deepEqual(losses, { media: 0, control: 0 }, "a connection that delivers probes is not lost");
    for (const channel of network.peers.flatMap(({ channels }) => channels)) channel.isSilent = kindOf(channel) === kind;
    await pass(SILENCE_MS - PROBE_EVERY_MS);
    assert.deepEqual(losses, { media: 0, control: 0 }, "nothing is lost before the 60 s are over");
    await pass(2 * PROBE_EVERY_MS);
    assert.deepEqual(losses, lost);
  });
}

test("neither connection is lost while the transport holds messages the page has not handled", async (t) => {
  const { network, losses, pass } = await connected(t);
  await pass(1_000);
  network.isAsleep = true;
  await pass(SILENCE_MS + 30_000);
  assert.deepEqual(losses, { media: 0, control: 0 });
  network.wake();
  await pass(SILENCE_MS + 30_000);
  assert.deepEqual(losses, { media: 0, control: 0 });
});

test("neither connection is lost while the transport holds every message since its opening", async (t) => {
  const { network, losses, pass } = await connected(t);
  network.isAsleep = true;
  await pass(SILENCE_MS + 30_000);
  assert.deepEqual(losses, { media: 0, control: 0 });
});

test("a request waiting on a control connection that delivered probes brings no check forward from the end of the 60 s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.UTC(2026, 11, 25) });
  const openedAt = Date.now();
  t.mock.method(performance, "now", () => 1_000 + Date.now() - openedAt);
  t.mock.method(console, "debug", () => {});
  const network = new Network();
  network.process = new ProxyProcess();
  let lastMessageAt = null;
  const after = { checked: [], lost: [] };
  const connection = new ControlConnection({
    proxyId: PROXY_ID, iceServers: [], silenceWindowMs: SILENCE_MS, pending: () => 1, acceptCandidate: () => true,
    onMessage: (raw) => {
      lastMessageAt = Date.now();
      const event = JSON.parse(raw);
      return { ...event, type: event.type.replace("courses.webauth.", "") };
    },
    onOpen: () => {}, onOpenFailed: () => {}, onClosed: () => { after.lost.push(Date.now() - lastMessageAt); }
  });
  installs(t, network, () => { connection.close(); });
  await connection.open();
  const connectedAt = Date.now();
  const pass = async (ms) => {
    for (let left = ms; left > 0; left -= 100) {
      t.mock.timers.tick(100);
      await settled(6);
    }
  };
  await pass(5_000);
  const { peer } = connection;
  const { getStats } = peer;
  peer.getStats = () => {
    after.checked.push(Date.now() - lastMessageAt);
    return getStats.call(peer);
  };
  connection.channel.isSilent = true;
  await pass(SILENCE_MS + 1_000);
  assert.ok(lastMessageAt > connectedAt, "no probe has arrived");
  // The 60 s count from the opening or from the last message, so no check is due before those of the opening are over.
  const firstDue = SILENCE_MS - (lastMessageAt - connectedAt);
  assert.deepEqual(after.checked.filter((ms) => ms < firstDue), [], "a check before the 60 s are over");
  assert.equal(after.lost.length, 1);
  assert.ok(after.lost[0] >= SILENCE_MS && after.lost[0] <= SILENCE_MS + 200, `lost after ${after.lost} ms`);
});

test("a control connection that fell silent behind messages the page had not handled is still judged after them", async (t) => {
  const { network, losses, pass } = await connected(t);
  await pass(1_000);
  network.isAsleep = true;
  await pass(SILENCE_MS + 30_000);
  network.wake();
  await pass(1_000);
  for (const channel of network.peers.flatMap(({ channels }) => channels)) channel.isSilent = kindOf(channel) === "control";
  await pass(SILENCE_MS + 1_000);
  assert.deepEqual(losses, { media: 0, control: 1 });
});
