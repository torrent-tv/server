import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { handleWsBrowserSignal } from "../routes/ws/browser-signal/get.js";
import { createProxyTunnelServer } from "../services/proxy-tunnel-server.js";
import { createSignalHub } from "../services/signal-hub.js";

const OFFER = "v=0 private-offer-fixture";
const ANSWER = "v=0 private-answer-fixture";
const CANDIDATE = "candidate:1 1 udp 1 203.0.113.7 4000 typ srflx";
const PROXY = "private-proxy-a";
const CONNECTION = "private-control-connection";

function socket() {
  const result = Object.assign(new EventEmitter(), { readyState: 1, sent: [] });
  result.send = raw => result.sent.push(JSON.parse(raw));
  result.receive = body => result.emit("message", Buffer.from(JSON.stringify(body)));
  result.close = () => { result.readyState = 2; };
  result.end = () => {
    result.readyState = 3;
    result.emit("close", 1006, Buffer.from(""));
  };
  return result;
}

function world(t) {
  let now = 800_000;
  t.mock.method(Date, "now", () => now + 1_700_000_000_000);
  t.mock.method(performance, "now", () => now);
  const logs = [];
  for (const level of ["log", "debug", "info", "warn"]) t.mock.method(console, level, (...args) => logs.push(args));
  const tunnel = createProxyTunnelServer();
  const hub = createSignalHub();
  tunnel.setSignalHandler((...args) => hub.forwardToBrowser(...args));
  function connect(id = PROXY) {
    const peer = socket();
    tunnel.registerConnection(id, peer);
    return peer;
  }
  function browser() {
    const page = socket();
    handleWsBrowserSignal(page, null, { signalHub: hub, tunnelServer: tunnel });
    return Object.assign(page, { sessionId: page.sent[0].sessionId });
  }
  function typedRecords() {
    return logs.flat().flatMap(part => {
      if (typeof part === "object" && part !== null) return [JSON.parse(JSON.stringify(part))];
      // The relay serializes the same validated event to its existing logger.
      const start = String(part).indexOf("{");
      if (start < 0) return [];
      try { return [JSON.parse(part.slice(start))]; } catch { return []; }
    }).filter(row => row?.version === 2 && row.producer === "relay");
  }
  const records = () => typedRecords().filter(row => row.row === "Signal");
  return { connect, browser, records, typedRecords, at: value => { now = value; } };
}

const offer = fields => ({ type: "offer", proxyId: PROXY, sdp: OFFER, connectionId: CONNECTION, ...fields });
const sentOffers = peer => peer.sent.filter(message => message.signal?.type === "offer");
const answers = page => page.sent.filter(message => message.type === "answer");
const answer = (peer, to, fields) => peer.receive({
  type: "signal", sessionId: to.sessionId,
  signal: { type: "answer", sdp: ANSWER, connectionId: CONNECTION, ...fields }
});
const nonceOf = message => message?.signal?.openingTraceId ?? message?.openingTraceId;
const witnessed = (rows, purpose) => rows.filter(row => row.event === "opening-witness" && row.phase === purpose);

test("offline signaling is not a forwarded offer; resend then answers on the relay's own clock", t => {
  const relay = world(t);
  relay.connect().end();
  const page = relay.browser();
  relay.at(800_100);
  page.receive(offer({ openingTrace: true }));
  assert.deepEqual(page.sent.slice(1), [{ type: "proxy-offline", waiting: true, connectionId: CONNECTION }]);
  assert.equal(witnessed(relay.records(), "signal-forward").length, 0, "offline receipt is not a tunnel dispatch");

  relay.at(800_400);
  const peer = relay.connect();
  assert.equal(sentOffers(peer).length, 0, "the route holds no offer body");
  assert.deepEqual(page.sent.at(-1), { type: "proxy-connected", connectionId: CONNECTION });
  relay.at(800_420);
  page.receive(offer({ openingTrace: true }));
  assert.equal(sentOffers(peer).length, 1, "the browser's actual resend reaches the tunnel once");
  const nonce = nonceOf(sentOffers(peer)[0]);
  relay.at(800_470);
  answer(peer, page, nonce ? { openingTraceId: nonce } : {});
  assert.equal(answers(page)[0]?.sdp, ANSWER, "observation does not determine the answer routed to the browser");

  assert.ok(nonce, "the actual accepted resend carries a relay-owned opening trace nonce");
  assert.equal(answers(page)[0]?.openingTraceId, nonce, "the exact matching answer retains the diagnostic carrier");
  const records = relay.records();
  assert.deepEqual(witnessed(records, "signal-forward").map(row => [row.link, row.at]), [[nonce, 800_420]]);
  assert.deepEqual(witnessed(records, "signal-answer").map(row => [row.link, row.at]), [[nonce, 800_470]]);
  const serialized = JSON.stringify(records);
  for (const privateValue of [page.sessionId, page.sessionId.slice(0, 8), PROXY, CONNECTION, OFFER, ANSWER, CANDIDATE]) {
    assert.ok(!serialized.includes(privateValue), "typed relay evidence contains no raw signal identity or payload");
  }
});

test("a nonce is trusted only on the matching browser socket, current tunnel and connection", t => {
  const relay = world(t);
  const old = relay.connect();
  const actual = relay.connect();
  const otherProxy = relay.connect("private-proxy-b");
  const [media, control] = [relay.browser(), relay.browser()];
  media.receive(offer({ openingTrace: true }));
  control.receive(offer({ openingTrace: true }));
  const [mediaOffer, controlOffer] = sentOffers(actual);
  assert.equal(mediaOffer.sessionId, media.sessionId);
  assert.equal(controlOffer.sessionId, control.sessionId);
  const mediaNonce = nonceOf(mediaOffer);
  const correct = mediaNonce ? { openingTraceId: mediaNonce } : {};

  // All five ordinary replies used to be routed. None can certify a matching
  // diagnostic answer, including a real nonce crossing peer/role/tunnel.
  answer(actual, control, correct);
  answer(otherProxy, media, correct);
  answer(old, media, correct);
  answer(actual, media, { ...correct, connectionId: "other-role" });
  answer(actual, media, { openingTraceId: "invalid/raw URL https://example.invalid" });
  answer(actual, media, {});
  const observedBefore = relay.records();
  answer(actual, media, correct);
  answer(actual, media, correct);
  assert.deepEqual([answers(control).length, answers(media).length], [1, 7],
    "relay diagnostics do not change ordinary routing, even on a replaced socket");

  assert.ok(mediaNonce && nonceOf(controlOffer), "both actual forwards receive independent opaque diagnostics");
  assert.notEqual(mediaNonce, nonceOf(controlOffer), "the same connection text in two sessions does not share a diagnostic flow");
  assert.equal(witnessed(observedBefore, "signal-answer").length, 0, "foreign or missing proof is never joined");
  assert.ok(observedBefore.some(row => row.reason === "ambiguous-signal" || row.reason === "stale-result"),
    "untrusted diagnostic attribution is recorded as unknown or discarded");
  assert.deepEqual(witnessed(relay.records(), "signal-answer").map(row => row.link), [mediaNonce],
    "one valid current answer, not the duplicate, consumes the exact pending proof");
  assert.deepEqual(answers(control).map(message => message.openingTraceId), [undefined]);
  assert.deepEqual(answers(media).map(message => message.openingTraceId),
    [undefined, undefined, undefined, undefined, undefined, mediaNonce, undefined]);
});

test("relay opt-in adds no requests or routing changes and never accepts a browser-assigned nonce", t => {
  const relay = world(t);
  const peer = relay.connect();
  const offered = (enabled, fields = {}) => {
    const page = relay.browser();
    page.receive(offer({ ...(enabled ? { openingTrace: true } : {}), ...fields }));
    page.receive({ type: "candidate", proxyId: PROXY, candidate: CANDIDATE, connectionId: CONNECTION });
    const dispatch = peer.sent.find(message => message.sessionId === page.sessionId && message.signal.type === "offer");
    const nonce = nonceOf(dispatch);
    answer(peer, page, nonce ? { openingTraceId: nonce } : {});
    return { page, dispatch, nonce,
      route: peer.sent.filter(message => message.sessionId === page.sessionId).map(message => {
        const { openingTrace, openingTraceId, ...product } = message.signal;
        return product;
      }),
      replies: answers(page).map(message => {
        const { openingTraceId, ...product } = message;
        return product;
      }) };
  };
  const without = offered(false);
  assert.equal(relay.records().length, 0, "trace-off emits no relay opening records");
  const invalid = offered(false, { openingTrace: "true", openingTraceId: "viewer-chosen" });
  const withTrace = offered(true, { openingTraceId: "viewer-chosen" });
  assert.deepEqual(withTrace.route, without.route);
  assert.deepEqual(withTrace.replies, without.replies);
  assert.deepEqual(invalid.route, without.route);
  assert.deepEqual(invalid.replies, without.replies);

  assert.ok(withTrace.nonce && withTrace.nonce !== "viewer-chosen", "relay allocates its own nonce only at an accepted traced forward");
  assert.equal(without.nonce, undefined);
  assert.equal(invalid.nonce, undefined, "malformed opt-in does not propagate an untrusted diagnostic");
  assert.equal(Object.hasOwn(without.dispatch.signal, "openingTrace"), false);
  assert.equal(Object.hasOwn(invalid.dispatch.signal, "openingTrace"), false);
  assert.equal(answers(without.page)[0].openingTraceId, undefined);
  assert.equal(answers(invalid.page)[0].openingTraceId, undefined);
});

test("overlapping offers on one live socket, tunnel and role do not share an older nonce", t => {
  const relay = world(t);
  const peer = relay.connect();
  const page = relay.browser();
  const newer = "v=0 private-newer-offer-fixture";
  relay.at(800_100);
  page.receive(offer({ openingTrace: true }));
  relay.at(800_200);
  page.receive(offer({ openingTrace: true, sdp: newer }));
  const forwards = sentOffers(peer);
  assert.deepEqual(forwards.map(row => [row.sessionId, row.signal.connectionId, row.signal.sdp]), [
    [page.sessionId, CONNECTION, OFFER], [page.sessionId, CONNECTION, newer]
  ]);
  const [first, second] = forwards.map(nonceOf);
  relay.at(800_300);
  answer(peer, page, first ? { openingTraceId: first } : {});
  relay.at(800_400);
  answer(peer, page, { sdp: "v=0 private-newer-answer-fixture", ...(second ? { openingTraceId: second } : {}) });
  assert.deepEqual(answers(page).map(row => row.sdp), [ANSWER, "v=0 private-newer-answer-fixture"],
    "diagnostic attribution does not drop either ordinary answer");

  assert.ok(first && second, "both actual overlapping forwards carry relay-owned diagnostic identity");
  assert.notEqual(first, second, "the newer immutable offer never reuses the outstanding offer's nonce");
  assert.deepEqual(witnessed(relay.records(), "signal-forward").map(row => [row.link, row.at]),
    [[first, 800_100], [second, 800_200]]);
  assert.deepEqual(answers(page).map(row => row.openingTraceId), [undefined, second]);
  assert.deepEqual(witnessed(relay.records(), "signal-answer").map(row => [row.link, row.at]), [[second, 800_400]],
    "only the currently outstanding offer's exact answer is admissible proof");
});

test("a later untraced offer and candidate on the same live flow emit no typed relay trace", t => {
  const relay = world(t);
  const peer = relay.connect();
  const page = relay.browser();
  page.receive(offer({ openingTrace: true }));
  const nonce = nonceOf(sentOffers(peer)[0]);
  answer(peer, page, nonce ? { openingTraceId: nonce } : {});
  const typedBefore = relay.typedRecords();
  const sentBefore = peer.sent.length;

  const untraced = "v=0 private-untraced-offer-fixture";
  relay.at(800_100);
  page.receive(offer({ sdp: untraced }));
  page.receive({ type: "candidate", proxyId: PROXY, candidate: CANDIDATE, connectionId: CONNECTION });
  answer(peer, page, {});
  const later = peer.sent.slice(sentBefore);
  assert.deepEqual(later.map(row => [row.sessionId, row.signal.type, row.signal.sdp ?? row.signal.candidate]), [
    [page.sessionId, "offer", untraced], [page.sessionId, "candidate", CANDIDATE]
  ]);
  assert.deepEqual(answers(page).map(row => row.sdp), [ANSWER, ANSWER]);

  assert.ok(nonce && witnessed(typedBefore, "signal-answer").some(row => row.link === nonce),
    "the earlier opt-in really produced a matching relay trace on these same live edges");
  assert.ok(later.every(row => !Object.hasOwn(row.signal, "openingTrace") && !Object.hasOwn(row.signal, "openingTraceId")));
  assert.equal(answers(page).at(-1)?.openingTraceId, undefined);
  assert.deepEqual(relay.typedRecords(), typedBefore, "the later disabled offer, candidate and answer add no typed records");
});

for (const replacementTarget of ["live", "closed"]) {
  test(`an accepted untraced offer to a ${replacementTarget} tunnel retires only its unresolved role`,
    { timeout: 4_000 }, t => {
      const relay = world(t);
      const peer = relay.connect();
      const page = relay.browser();
      const separate = undefined; // The same browser socket's media role has no control connection ID.
      const otherProxy = "private-proxy-b";
      const closed = relay.connect(otherProxy);
      closed.close();

      page.receive(offer({ openingTrace: true }));
      page.receive(offer({ connectionId: separate, openingTrace: true }));
      const forwarded = sentOffers(peer);
      assert.deepEqual(forwarded.map(message => message.signal.connectionId), [CONNECTION, separate]);
      const [old, stillCurrent] = forwarded.map(nonceOf);

      relay.at(800_100);
      // A malformed offer for the other role is rejected before routing.
      page.receive(offer({ sdp: 123, connectionId: separate, proxyId: otherProxy }));
      const replacement = "v=0 private-untraced-replacement";
      page.receive(offer({ sdp: replacement, ...(replacementTarget === "closed" ? { proxyId: otherProxy } : {}) }));
      if (replacementTarget === "closed") {
        assert.equal(sentOffers(closed).length, 0);
        assert.equal(sentOffers(peer).length, 2);
        assert.deepEqual(page.sent.at(-1), { type: "proxy-offline", waiting: false, connectionId: CONNECTION });
      } else {
        const sent = sentOffers(peer)[2];
        assert.equal(sentOffers(peer).length, 3);
        assert.equal(sent?.signal.sdp, replacement);
        assert.equal(sent?.signal.connectionId, CONNECTION);
        assert.equal(nonceOf(sent), undefined);
      }

      relay.at(800_200);
      answer(peer, page, old ? { openingTraceId: old } : {});
      answer(peer, page, {
        sdp: "v=0 private-separate-answer",
        connectionId: separate,
        ...(stillCurrent ? { openingTraceId: stillCurrent } : {})
      });
      assert.deepEqual(answers(page).map(row => [row.connectionId, row.sdp]), [
        [CONNECTION, ANSWER], [separate, "v=0 private-separate-answer"]
      ], "retiring a diagnostic offer never drops an ordinary product answer");

      assert.ok(old && stillCurrent && old !== stillCurrent, "two different roles have truly unresolved relay-owned offers");
      assert.deepEqual(answers(page).map(row => row.openingTraceId), [undefined, stillCurrent]);
      assert.deepEqual(witnessed(relay.records(), "signal-answer").map(row => row.link), [stillCurrent],
        "the retired nonce cannot certify a reply and the malformed offer cannot retire the other role");
    });
}
