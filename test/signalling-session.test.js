/**
 * @file One attempt of the page to connect, by its stores (torrent-tv/meta#574, stage 5; `signalling-stores`): the offer the
 * page states, the one answer it takes, and what it does when its socket closes. The socket, the peer, the clock and the
 * timers are fakes; the stores on both sides are the contract's. No network and no torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { PAGE_PARTS, SignallingSession } from "../public/domain/transport/signalling-session.js";
import { VIEWER_ID } from "../public/domain/viewer-id.js";
import { candidateOf, pageSocketClass } from "./fixtures/page-socket.js";
import { settled } from "./fixtures/turns.js";

const BOUND = { timeout: 5_000 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OFFER_SDP = "v=0\r\na=sctp-init:abc\r\nm=application\r\n";
const FIRST = "candidate:1 1 udp 1 203.0.113.7 4000 typ srflx";
const SECOND = "candidate:2 1 udp 1 203.0.113.8 4001 typ srflx";
const THIRD = "candidate:3 1 udp 1 203.0.113.9 4002 typ srflx";
/** The wait before another socket when no code says that a server is there, as the design states it. */
const BACKOFF_MS = 2_000;

/** A peer that notes what it is given. `parts` replaces its methods. */
function fakePeer(parts = {}) {
  const peer = Object.assign(new EventTarget(), {
    remotes: [], candidates: [], iceGatheringState: "new",
    createOffer: async () => ({ type: "offer", sdp: OFFER_SDP }),
    setLocalDescription: async (description) => { peer.local = description; },
    setRemoteDescription: async (description) => { peer.remotes.push(description); },
    addIceCandidate: async ({ candidate }) => { peer.candidates.push(candidate); },
    close() {}
  }, parts);
  return peer;
}

/**
 * A session that was opened, with everything it did.
 *
 * @param {{ proxyId?: string, role?: string, peer?: object, server?: { isThere: boolean }, options?: object }} [about]
 *   `server.isThere`: whether the next socket is accepted.
 */
async function attempt(t, { proxyId = "abcdef0123456789", role = "media", peer = fakePeer(), server = { isThere: true }, options = {} } = {}) {
  const sockets = [], lines = [], logged = [], warnings = [], failures = [], spans = [], timers = new Set();
  let now = 1_000_000, peersMade = 0;
  const log = (line) => {
    lines.push(String(line));
    logged.push(String(line));
  };
  const warn = (line) => {
    lines.push(String(line));
    warnings.push(String(line));
  };
  t.mock.method(console, "debug", (...parts) => { log(parts.join(" ")); });
  t.mock.method(performance, "now", () => now);
  const globals = { WebSocket: pageSocketClass(sockets, { accepts: () => server.isThere }), location: { protocol: "https:", host: "test.invalid" } };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete globalThis[name];
    });
  }
  const session = new SignallingSession({
    proxyId, role, createReader, createWriter, log, warn,
    now: () => now,
    setTimer: (act, ms) => {
      const timer = { act, at: now + ms };
      timers.add(timer);
      return timer;
    },
    clearTimer: (timer) => { timers.delete(timer); },
    createPeer: (id) => {
      peersMade += 1;
      peer.offerId = id;
      return peer;
    },
    acceptCandidate: () => true,
    trace: (step) => (step === "offer" ? (result) => { spans.push(result); } : undefined),
    onFail: (error) => { failures.push(error); },
    ...options
  });
  t.after(() => { session.close(); });
  session.open();
  await settled();
  return {
    session, sockets, lines, logged, warnings, failures, spans, peer, server,
    get peersMade() { return peersMade; },
    get messages() { return failures.map(({ message }) => message); },
    signalLines: (text) => lines.filter((line) => line.startsWith("[signal]") && line.includes(text)),
    /** The clock moves on, and the timers that are due run. */
    async pass(ms) {
      now += ms;
      for (const timer of [...timers].filter(({ at }) => at <= now)) {
        timers.delete(timer);
        timer.act();
      }
      await settled();
    }
  };
}

/** The attempt has begun as it should: one socket, and the offer on it. */
function assertOffered({ sockets }) {
  assert.equal(sockets.length, 1);
  assert.ok(sockets[0].offer, "the server has the page's offer");
}

// The offer.

for (const role of ["media", "control"]) {
  test(`the server gets the offer of a ${role} connection without a message of its own first`, { ...BOUND }, async (t) => {
    const { session, sockets, peer } = await attempt(t, { proxyId: "proxy-1", role });
    assert.deepEqual(sockets.map(({ url }) => url), ["wss://test.invalid/ws/browser-signal"]);
    assert.deepEqual(sockets[0].offer, { id: session.offerId, proxyId: "proxy-1", role,
      description: { type: "offer", sdp: "v=0\r\nm=application\r\n" }, candidates: [] });
    assert.match(session.offerId, UUID);
    assert.equal(peer.offerId, session.offerId, "the peer is made for the offer's id");
    assert.equal(peer.local.sdp, OFFER_SDP, "the peer keeps what the browser made");
  });
}

test("the page makes its peer before the socket is open", { ...BOUND }, async (t) => {
  const state = await attempt(t, { server: { isThere: false } });
  assert.equal(state.peersMade, 1);
  assert.deepEqual(state.failures, []);
});

test("each session has another source, which does not hold the viewer's id", { ...BOUND }, async (t) => {
  const sources = [];
  for (let count = 0; count < 2; count += 1) {
    const state = await attempt(t);
    assertOffered(state);
    const own = new Set(state.sockets[0].sent.map(({ source }) => source));
    assert.equal(own.size, 1, "one source for one session");
    sources.push(...own);
  }
  assert.notEqual(sources[0], sources[1]);
  for (const source of sources) {
    assert.match(source.replace("/viewers/", ""), UUID);
    assert.equal(source.includes(VIEWER_ID), false);
  }
});

test("an offer the store refuses ends the attempt at once", { ...BOUND }, async (t) => {
  const refusing = (about) => Object.assign(createWriter(about), { set: () => false });
  const { messages } = await attempt(t, { options: { createWriter: refusing } });
  assert.deepEqual(messages, ["The offer could not be written."]);
});

// The answer.

test("the answer is applied once, and then its candidates in order", { ...BOUND }, async (t) => {
  const order = [];
  const peer = fakePeer({
    setRemoteDescription: async (description) => { order.push(description); },
    addIceCandidate: async (candidate) => { order.push({ candidate: candidate.candidate, sdpMid: candidate.sdpMid }); }
  });
  const state = await attempt(t, { peer });
  assertOffered(state);
  state.sockets[0].answers("the-answer", [candidateOf(FIRST), candidateOf(SECOND, "1")]);
  await settled();
  assert.deepEqual(order, [{ type: "answer", sdp: "the-answer" }, candidateOf(FIRST), candidateOf(SECOND, "1")]);
});

test("a later answer adds only the candidates that were not added yet", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  for (const candidates of [[FIRST], [FIRST, SECOND], [FIRST, SECOND], [SECOND, FIRST, THIRD]]) {
    state.sockets[0].answers("the-answer", candidates.map((candidate) => candidateOf(candidate)));
    await settled();
  }
  assert.equal(state.peer.remotes.length, 1);
  assert.deepEqual(state.peer.candidates, [FIRST, SECOND, THIRD]);
  assert.deepEqual(state.failures, []);
});

test("candidates that come while the first answer is being applied are added once each", { ...BOUND }, async (t) => {
  const applying = Promise.withResolvers();
  const peer = fakePeer({ setRemoteDescription: async (description) => {
    peer.remotes.push(description);
    await applying.promise;
  } });
  const state = await attempt(t, { peer });
  assertOffered(state);
  state.sockets[0].answers("the-answer", [candidateOf(FIRST)]);
  await settled();
  state.sockets[0].answers("the-answer", [candidateOf(FIRST), candidateOf(SECOND)]);
  await settled();
  assert.deepEqual(peer.candidates, [], "none before the description");
  applying.resolve();
  await settled();
  assert.equal(peer.remotes.length, 1);
  assert.deepEqual(peer.candidates, [FIRST, SECOND]);
});

test("the answer that was applied, from another server and with one candidate more, adds only that candidate", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].answers("the-answer", [candidateOf(FIRST)]);
  await settled();
  state.sockets[0].drops(1012, "server restart");
  await settled();
  assert.equal(state.sockets.length, 2);
  state.sockets[1].answers("the-answer", [candidateOf(FIRST), candidateOf(SECOND)]);
  await settled();
  assert.equal(state.peer.remotes.length, 1);
  assert.deepEqual(state.peer.candidates, [FIRST, SECOND]);
  assert.deepEqual(state.failures, []);
});

test("an answer to another offer is ignored, and the page's own is taken after it", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].answers("another-answer", [candidateOf(FIRST)], crypto.randomUUID());
  await settled();
  assert.deepEqual([state.peer.remotes, state.peer.candidates, state.failures], [[], [], []]);
  state.sockets[0].answers("the-answer");
  await settled();
  assert.deepEqual(state.peer.remotes, [{ type: "answer", sdp: "the-answer" }]);
});

test("another description for the same offer ends the attempt at once", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].answers("the-answer");
  await settled();
  state.sockets[0].answers("the-answer-after-a-restart", [candidateOf(FIRST)]);
  await settled();
  assert.deepEqual(state.messages, ["The proxy restarted while connecting."]);
  assert.equal(state.peer.remotes.length, 1);
  assert.deepEqual(state.peer.candidates, []);
});

test("an answer the peer refuses ends the attempt with the peer's error", { ...BOUND }, async (t) => {
  const state = await attempt(t, { peer: fakePeer({ setRemoteDescription: async () => { throw new Error("no such answer"); } }) });
  assertOffered(state);
  state.sockets[0].answers("the-answer");
  await settled();
  assert.deepEqual(state.messages, ["no such answer"]);
});

test("a text of the server that is no event of its stores is dropped with a line, and the attempt goes on", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  for (const text of ["not json", '{"type":"session","sessionId":"s"}', '{"type":"answer","sdp":"old"}']) state.sockets[0].receiveText(text);
  await settled();
  assert.equal(state.lines.filter((line) => line.startsWith("[contract] dropped type=")).length, 3, state.lines.join("\n"));
  state.sockets[0].answers("the-answer");
  await settled();
  assert.deepEqual(state.peer.remotes, [{ type: "answer", sdp: "the-answer" }]);
  assert.deepEqual(state.failures, []);
});

test("a dropped message of the server is written with warn, and not with log", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].receiveText('{"type":"answer","sdp":"old"}');
  await settled();
  const dropped = (lines) => lines.filter((line) => line.startsWith("[contract] dropped"));
  assert.equal(dropped(state.warnings).length, 1, state.lines.join("\n"));
  assert.deepEqual(dropped(state.logged), []);
});

test("the page's own warn is console.warn", { ...BOUND }, (t) => {
  const written = t.mock.method(console, "warn", () => {});
  PAGE_PARTS.warn("a line");
  assert.deepEqual(written.mock.calls.map((call) => call.arguments), [["a line"]]);
});

// Whether the proxy has a tunnel.

/** The id as the line may hold it, bare or as a JSON text. */
const ID8 = '"?abcdef01"?';

test("the page writes that the proxy has no tunnel, and after how long it has one, and sends nothing again", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].says({ proxyConnected: false });
  await settled();
  const { length } = state.sockets[0].sent;
  await state.pass(2_500);
  state.sockets[0].says({ proxyConnected: true });
  await settled();
  const lines = state.signalLines("proxy");
  assert.equal(lines.length, 2, state.lines.join("\n"));
  assert.match(lines[0], new RegExp(`^\\[signal\\] proxy ${ID8} has no tunnel$`));
  assert.match(lines[1], new RegExp(`^\\[signal\\] proxy ${ID8} connected 2500 ms after it had no tunnel$`));
  assert.equal(state.sockets[0].offers.length, 1, "the offer was written once");
  assert.equal(state.sockets[0].sent.slice(length).some(({ data }) => JSON.stringify(data).includes("m=application")), false);
  assert.deepEqual(state.failures, []);
});

test("a proxy that has a tunnel from the beginning makes no line", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].says({ proxyConnected: true });
  await settled();
  assert.deepEqual(state.signalLines("proxy"), []);
});

test("a proxy's id with a line break stands on one line", { ...BOUND }, async (t) => {
  const state = await attempt(t, { proxyId: "ab\n[evt] forged" });
  assertOffered(state);
  state.sockets[0].says({ proxyConnected: false });
  await settled();
  const [line] = state.signalLines("has no tunnel");
  assert.ok(line, state.lines.join("\n"));
  assert.equal(/[\r\n]/.test(line), false, line);
});

// A socket that closes before the connection is made.

test("after 1012 another socket is opened at once, with the same offer and the same peer", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  const { offer } = state.sockets[0];
  state.sockets[0].drops(1012, "server restart");
  await settled();
  assert.equal(state.sockets.length, 2);
  assert.deepEqual(state.sockets[1].offer, offer);
  assert.equal(state.peersMade, 1);
  assert.deepEqual(state.failures, []);
  assert.deepEqual(state.signalLines("socket"), [
    "[signal] socket closed code=1012; another in 0 ms", "[signal] socket open again 0 ms after it closed"]);
});

for (const code of [1000, 1001, 1005, 1006, 1011]) {
  test(`after ${code} another socket is opened when 2 000 ms have passed, with the same offer and the same peer`, { ...BOUND }, async (t) => {
    const state = await attempt(t);
    assertOffered(state);
    const { offer } = state.sockets[0];
    state.sockets[0].drops(code);
    await state.pass(BACKOFF_MS - 1);
    assert.equal(state.sockets.length, 1);
    await state.pass(1);
    assert.equal(state.sockets.length, 2);
    assert.deepEqual(state.sockets[1].offer, offer);
    assert.equal(state.peersMade, 1);
    assert.deepEqual(state.failures, []);
    assert.deepEqual(state.signalLines("socket"), [
      `[signal] socket closed code=${code}; another in 2000 ms`, "[signal] socket open again 2000 ms after it closed"]);
  });
}

test("a server that refuses the socket is asked again every 2 000 ms until it accepts", { ...BOUND }, async (t) => {
  const state = await attempt(t, { server: { isThere: false } });
  for (let count = 2; count <= 4; count += 1) {
    await state.pass(BACKOFF_MS - 1);
    assert.equal(state.sockets.length, count - 1);
    state.server.isThere = count === 4;
    await state.pass(1);
    assert.equal(state.sockets.length, count);
  }
  assert.equal(state.sockets[3].offer?.id, state.session.offerId);
  assert.equal(state.peersMade, 1);
  assert.deepEqual(state.failures, []);
});

test("a socket opened after 1012 that is refused is followed by one after 2 000 ms", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.server.isThere = false;
  state.sockets[0].drops(1012, "server restart");
  await settled();
  assert.equal(state.sockets.length, 2, "at once, and not a third one at once");
  state.server.isThere = true;
  await state.pass(BACKOFF_MS);
  assert.equal(state.sockets.length, 3);
  assert.equal(state.sockets[2].offer?.id, state.session.offerId);
});

test("an answer over the second socket connects the peer", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].drops(1006);
  await state.pass(BACKOFF_MS);
  state.sockets[1].answers("the-answer", [candidateOf(FIRST)]);
  await settled();
  assert.deepEqual(state.peer.remotes, [{ type: "answer", sdp: "the-answer" }]);
  assert.deepEqual(state.peer.candidates, [FIRST]);
});

for (const [code, reason] of [[1008, "another offer"], [1008, "attempt over"], [1013, "proxy full"], [1013, "another reason"]]) {
  test(`${code} with the reason "${reason}" ends the attempt, and no other socket is opened`, { ...BOUND }, async (t) => {
    const state = await attempt(t);
    assertOffered(state);
    state.sockets[0].drops(code, reason);
    await state.pass(BACKOFF_MS);
    assert.equal(state.failures.length, 1);
    assert.equal(state.sockets.length, 1);
    const isFull = reason === "proxy full";
    assert.equal(state.failures[0].code === "PROXY_FULL", isFull);
    assert.equal(state.failures[0].message === "The proxy has no place for another connection.", isFull);
  });
}

test("1013 with the reason \"server full\" ends the attempt with an error for the viewer that offers Retry", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].drops(1013, "server full");
  await state.pass(BACKOFF_MS);
  assert.deepEqual(state.messages, ["The server is full, try again."]);
  const [{ code, canRetry, viewerFacing }] = state.failures;
  assert.deepEqual({ code, canRetry, viewerFacing }, { code: "SERVER_FULL", canRetry: true, viewerFacing: true });
  assert.equal(state.sockets.length, 1);
});

test("a page whose socket is refused before its offer because the server is full ends the attempt", { ...BOUND }, async (t) => {
  const state = await attempt(t, { peer: fakePeer({ createOffer: () => new Promise(() => {}) }) });
  assert.equal(state.sockets[0].offer, null);
  state.sockets[0].drops(1013, "server full");
  await settled();
  assert.deepEqual(state.failures.map(({ code }) => code), ["SERVER_FULL"]);
  assert.equal(state.sockets.length, 1);
});

test("a bad fact of the server ends the attempt", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  const answer = { offerId: state.session.offerId, description: { type: "answer", sdp: "the-answer" }, candidates: [] };
  state.sockets[0].forges("answer", answer, { ...answer, note: "no member of an answer" });
  await settled();
  await state.pass(BACKOFF_MS);
  assert.equal(state.failures.length, 1);
  assert.equal(state.sockets.length, 1);
  assert.deepEqual(state.peer.remotes, []);
});

// The connection is made, or the owner ends the attempt.

test("when the connection is made the page takes its offer back and keeps the socket", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.session.connected();
  await settled();
  assert.equal(state.sockets[0].isTakenBack, true);
  assert.equal(state.sockets[0].readyState, 1);
  assert.deepEqual(state.sockets[0].closes, []);
});

for (const [code, reason] of [[1006, ""], [1008, "attempt over"], [1012, "server restart"], [1013, "proxy full"]]) {
  test(`a socket that closes with ${code} after the connection was made starts and ends nothing`, { ...BOUND }, async (t) => {
    const state = await attempt(t);
    assertOffered(state);
    state.session.connected();
    await settled();
    state.sockets[0].drops(code, reason);
    await state.pass(BACKOFF_MS);
    assert.equal(state.sockets.length, 1);
    assert.deepEqual(state.failures, []);
  });
}

test("a connection made while the page waits to open its socket again leaves the socket closed", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].drops(1006);
  await settled();
  state.session.connected();
  await state.pass(BACKOFF_MS);
  assert.equal(state.sockets.length, 1);
  assert.deepEqual(state.failures, []);
});

test("an attempt its owner ends closes its socket and opens no other", { ...BOUND }, async (t) => {
  for (const isWaiting of [false, true]) {
    const state = await attempt(t);
    assertOffered(state);
    if (isWaiting) state.sockets[0].drops(1006);
    state.session.close();
    await state.pass(BACKOFF_MS);
    assert.equal(state.sockets.length, 1);
    assert.equal(state.sockets[0].readyState, 3);
    assert.deepEqual(state.failures, []);
  }
});

// The span of the offer.

test("the span of an offer that was written is ended once", { ...BOUND }, async (t) => {
  const { spans } = await attempt(t);
  assert.equal(spans.length, 1);
});

test("the span of an offer that cannot be made is ended once, and the attempt fails once", { ...BOUND }, async (t) => {
  const { spans, messages } = await attempt(t, { peer: fakePeer({ createOffer: async () => { throw new Error("no offer"); } }) });
  assert.equal(spans.length, 1);
  assert.deepEqual(messages, ["no offer"]);
});

for (const step of ["createOffer", "setLocalDescription"]) {
  test(`the span of the offer is ended once when the session is closed while ${step} is pending`, { ...BOUND }, async (t) => {
    const pending = Promise.withResolvers();
    const state = await attempt(t, { peer: fakePeer({ [step]: () => pending.promise }) });
    assert.equal(state.peersMade, 1);
    state.session.close();
    pending.resolve({ type: "offer", sdp: OFFER_SDP });
    await settled();
    assert.equal(state.spans.length, 1);
    assert.deepEqual(state.failures, []);
  });

  test(`the span of the offer is ended once when the socket closes while ${step} is pending`, { ...BOUND }, async (t) => {
    const pending = Promise.withResolvers();
    const state = await attempt(t, { peer: fakePeer({ [step]: () => pending.promise }) });
    state.sockets[0].drops(1006);
    pending.resolve({ type: "offer", sdp: OFFER_SDP });
    await state.pass(BACKOFF_MS);
    assert.equal(state.spans.length, 1);
    assert.equal(state.sockets[1].offer?.id, state.session.offerId, "the offer goes over the next socket");
  });
}

test("the session does not call an onAnswered option", { ...BOUND }, async (t) => {
  let calls = 0;
  const state = await attempt(t, { options: { onAnswered: () => { calls += 1; } } });
  assertOffered(state);
  state.sockets[0].answers("the-answer");
  await settled();
  assert.equal(state.peer.remotes.length, 1);
  assert.equal(calls, 0);
});

// What stands in the offer, and what an attempt that has ended does no more.

test("a local candidate without sdpMid, found before the offer has its description, stands in it with sdpMid 0", { ...BOUND }, async (t) => {
  const installing = Promise.withResolvers();
  const state = await attempt(t, { peer: fakePeer({ setLocalDescription: () => installing.promise }) });
  state.session.addLocalCandidate({ candidate: FIRST, sdpMid: null });
  installing.resolve();
  await settled();
  assert.deepEqual(state.sockets[0].offer.candidates, [candidateOf(FIRST)]);
});

test("after the attempt failed, a late candidate, connected() and a later answer change nothing", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].answers("the-answer");
  await settled();
  state.sockets[0].answers("the-answer-after-a-restart");
  await settled();
  const { length } = state.sockets[0].sent;
  state.session.addLocalCandidate(candidateOf(FIRST));
  state.session.connected();
  state.sockets[0].answers("the-answer", [candidateOf(SECOND)]);
  state.sockets[0].says({ proxyConnected: false });
  await settled();
  assert.deepEqual(state.signalLines("tunnel"), []);
  assert.equal(state.sockets[0].sent.slice(length).some(({ data }) => /m=application|candidate:/.test(JSON.stringify(data))), false);
  assert.equal(state.sockets[0].isTakenBack, false);
  assert.deepEqual(state.peer.candidates, []);
  assert.equal(state.failures.length, 1);
});

test("an attempt fails once, and the socket it waited for is not opened", { ...BOUND }, async (t) => {
  for (const code of [1008, 1006]) {
    const creating = Promise.withResolvers();
    const state = await attempt(t, { peer: fakePeer({ createOffer: () => creating.promise }) });
    state.sockets[0].drops(code);
    creating.reject(new Error("no offer"));
    await settled();
    await state.pass(BACKOFF_MS);
    assert.equal(state.failures.length, 1);
    assert.equal(state.sockets.length, 1);
  }
});

test("an answer with another description after the connection was made ends nothing", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  assertOffered(state);
  state.sockets[0].answers("the-answer");
  await settled();
  const { offerId } = { offerId: state.session.offerId };
  state.session.connected();
  state.sockets[0].answers("the-answer-after-a-restart", [], offerId);
  await settled();
  assert.deepEqual(state.failures, []);
});

test("an attempt its owner ended while the offer was being made reports no failure", { ...BOUND }, async (t) => {
  const creating = Promise.withResolvers();
  const state = await attempt(t, { peer: fakePeer({ createOffer: () => creating.promise }) });
  state.session.close();
  creating.reject(new Error("no offer"));
  await settled();
  assert.deepEqual(state.failures, []);
});

for (const [step, next] of [["createOffer", "setLocalDescription"], ["setLocalDescription", null]]) {
  test(`a session closed while ${step} is pending goes no further, and the offer's span ends as closed`, { ...BOUND }, async (t) => {
    const pending = Promise.withResolvers();
    let calls = 0;
    const parts = { [step]: () => pending.promise };
    if (next) parts[next] = async () => { calls += 1; };
    const state = await attempt(t, { peer: fakePeer(parts) });
    state.session.close();
    pending.resolve({ type: "offer", sdp: OFFER_SDP });
    await settled();
    assert.equal(calls, 0);
    assert.deepEqual(state.spans, [{ outcome: "closed" }]);
  });
}

// The order of the answer, its candidates and `answered`.

/** A peer whose candidates are applied when the test says so. `begun` has each that was given to it. */
function slowPeer() {
  const begun = [], pending = [];
  const peer = fakePeer({ addIceCandidate: ({ candidate }) => {
    begun.push(candidate);
    const applying = Promise.withResolvers();
    pending.push(applying);
    return applying.promise;
  } });
  return { peer, begun, async applyOne() { pending.shift().resolve(); await settled(); } };
}

test("candidates are applied one at a time, and answered resolves after the last of them", { ...BOUND }, async (t) => {
  const slow = slowPeer();
  const state = await attempt(t, { peer: slow.peer });
  let isAnswered = false;
  void state.session.answered.then(() => { isAnswered = true; });
  state.sockets[0].answers("the-answer", [candidateOf(FIRST), candidateOf(SECOND)]);
  await settled();
  state.sockets[0].answers("the-answer", [candidateOf(FIRST), candidateOf(SECOND), candidateOf(THIRD)]);
  await settled();
  assert.deepEqual([slow.begun, isAnswered], [[FIRST], false]);
  await slow.applyOne();
  await slow.applyOne();
  await slow.applyOne();
  assert.deepEqual([slow.begun, isAnswered], [[FIRST, SECOND, THIRD], true]);
});

test("a session closed while a candidate is applied gives the peer no other one, and answered does not resolve", { ...BOUND }, async (t) => {
  const slow = slowPeer();
  const state = await attempt(t, { peer: slow.peer });
  let isAnswered = false;
  void state.session.answered.then(() => { isAnswered = true; });
  state.sockets[0].answers("the-answer", [candidateOf(FIRST), candidateOf(SECOND)]);
  await settled();
  state.session.close();
  await slow.applyOne();
  assert.deepEqual([slow.begun, isAnswered], [[FIRST], false]);
});

test("a refused candidate is told with how it came, and the attempt goes on", { ...BOUND }, async (t) => {
  const refused = [];
  const peer = fakePeer({ addIceCandidate: async () => { throw new Error("no such candidate"); } });
  const state = await attempt(t, { peer, options: { onCandidateRefused: (error, { candidate }, how) => {
    refused.push([error.message, candidate, how]);
  } } });
  state.sockets[0].answers("the-answer", [candidateOf(FIRST)]);
  await settled();
  state.sockets[0].answers("the-answer", [candidateOf(FIRST), candidateOf(SECOND)]);
  await settled();
  assert.deepEqual(refused, [["no such candidate", FIRST, "buffered"], ["no such candidate", SECOND, "trickled"]]);
  assert.deepEqual(state.failures, []);
});

// The lines.

test("each return of the socket is counted from the close before it, over every socket that was refused", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  state.server.isThere = false;
  state.sockets[0].drops(1006);
  await state.pass(BACKOFF_MS);
  state.server.isThere = true;
  await state.pass(BACKOFF_MS);
  state.sockets.at(-1).drops(1006);
  await state.pass(BACKOFF_MS);
  assert.deepEqual(state.signalLines("open again"), [
    "[signal] socket open again 4000 ms after it closed", "[signal] socket open again 2000 ms after it closed"]);
});

test("each time the proxy loses its tunnel makes one pair of lines, in whole milliseconds, also over another socket", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  state.sockets[0].says({ proxyConnected: false });
  await settled();
  await state.pass(100.4);
  state.sockets[0].drops(1012, "server restart");
  await settled();
  state.sockets[1].says({ proxyConnected: false });
  await settled();
  await state.pass(100);
  state.sockets[1].says({ proxyConnected: true });
  await settled();
  state.sockets[1].says({ proxyConnected: false });
  await settled();
  await state.pass(300);
  state.sockets[1].says({ proxyConnected: true });
  await settled();
  assert.deepEqual(state.signalLines("tunnel").map((line) => line.replace(/.*abcdef01"? /, "")),
    ["has no tunnel", "connected 200 ms after it had no tunnel", "has no tunnel", "connected 300 ms after it had no tunnel"]);
});

test("the drop lines that were held back are counted when the session is closed", { ...BOUND }, async (t) => {
  const state = await attempt(t);
  for (let count = 0; count < 100; count += 1) state.sockets[0].receiveText("not json");
  await settled();
  state.session.close();
  assert.equal(state.lines.filter((line) => /^\[contract\] dropped more=\d+ from=server$/.test(line)).length, 1, state.lines.slice(-3).join("\n"));
});

for (const [code, reason] of [[1008, "proxy full"], [1008, "server full"]]) {
  test(`${code} with the reason "${reason}" is not read as a full ${reason.split(" ")[0]}`, { ...BOUND }, async (t) => {
    const state = await attempt(t);
    state.sockets[0].drops(code, reason);
    await settled();
    assert.deepEqual(state.messages, [`The server ended the attempt to connect (${code} "${reason}").`]);
    assert.equal(state.failures[0].code, undefined);
  });
}

// The opening trace.

/** An opening trace that notes what is done with its operations. `without` names rows it gives no operation for. */
function fakeOpening({ without = [] } = {}) {
  const done = [], witnesses = [];
  return {
    done, witnesses,
    write: (...args) => { witnesses.push(args); },
    op: (row) => (without.includes(row) ? undefined : {
      mark: (_phase, about) => { done.push([row, "mark", about?.mark]); },
      end: (...args) => { done.push([row, "end", ...args]); },
      signal: () => {}
    })
  };
}

test("an answer for which the trace gives no operation is witnessed with the offer's id", { ...BOUND }, async (t) => {
  const opening = fakeOpening({ without: ["A2.2.3"] });
  const state = await attempt(t, { options: { opening, openingPeer: "the-peer", openingResource: "the-resource" } });
  state.sockets[0].answers("the-answer");
  await settled();
  assert.deepEqual(opening.witnesses, [["opening-witness",
    { row: "Signal", phase: "signal-accept", link: state.session.offerId, peer: "the-peer", resource: "the-resource" }]]);
});

test("the trace of the exchange notes that the offer was sent", { ...BOUND }, async (t) => {
  const opening = fakeOpening();
  await attempt(t, { options: { opening } });
  assert.ok(opening.done.some(([row, what, mark]) => row === "A2.2" && what === "mark" && mark === "offer-sent"), JSON.stringify(opening.done));
});

test("an attempt that fails ends its open operations and those of the candidates that wait", { ...BOUND }, async (t) => {
  const opening = fakeOpening();
  const state = await attempt(t, { options: { opening }, peer: fakePeer({ setRemoteDescription: () => new Promise(() => {}) }) });
  state.sockets[0].answers("the-answer", [candidateOf(FIRST)]);
  await settled();
  state.sockets[0].drops(1008, "attempt over");
  await settled();
  const cancelled = opening.done.filter(([, , outcome]) => outcome === "cancelled").map(([row, , , reason]) => [row, reason]);
  assert.deepEqual(cancelled, [["A2.2", "connect-failed"], ["A2.2.4", "connect-failed"]]);
});
