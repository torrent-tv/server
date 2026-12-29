/**
 * @file Which proxies may be chosen, and why it is never a filter.
 *
 * The second preference is content affinity: a viewer of a film some proxy is
 * already downloading costs that proxy the encode and nothing else, while the
 * same viewer sent anywhere else starts the download from nothing. Everything
 * the score reads is about the machine and none of it is about the film, so
 * without this two strangers watching one film land together only by chance.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { choosePool } from "../services/proxy-choice.js";

const reachable = (id, extra = {}) => ({ id, reachable: true, sameNetwork: false, ...extra });

test("a proxy already downloading this film is preferred", () => {
  const { pool, narrowedBy } = choosePool([
    reachable("idle-but-empty"),
    reachable("has-the-film", { holdsThisFilm: true })
  ]);

  assert.deepEqual(pool.map((one) => one.id), ["has-the-film"]);
  assert.equal(narrowedBy, "content");
});

test("a saturated holder is not preferred, so a popular film does not pile onto one proxy", () => {
  // cpuLoad is the load average per processor, so 1 is "fully utilised" by the
  // definition of the figure — not a threshold chosen here.
  const { pool } = choosePool([
    reachable("busy-holder", { holdsThisFilm: true, metrics: { cpuLoad: 1.4 } }),
    reachable("free-but-empty", { metrics: { cpuLoad: 0.2 } })
  ]);

  assert.deepEqual(pool.map((one) => one.id), ["busy-holder", "free-but-empty"],
    "nobody is preferred, and the score's own order decides");
});

test("a proxy without measured room is left out while another reports room", () => {
  const { pool, narrowedBy } = choosePool([
    reachable("full", { holdsThisFilm: true, metrics: { encodeSpeedX: 0.94 } }),
    reachable("available", { metrics: { encodeSpeedX: 1.31 } })
  ]);

  assert.deepEqual(pool.map((one) => one.id), ["available"]);
  assert.equal(narrowedBy, "room");
});

test("all proxies without measured room remain candidates so the opening can answer", () => {
  const { pool, narrowedBy } = choosePool([
    reachable("one", { metrics: { encodeSpeedX: 0 } }),
    reachable("two", { metrics: { encodeSpeedX: 1 } })
  ]);

  assert.deepEqual(pool.map((one) => one.id), ["one", "two"]);
  assert.equal(narrowedBy, "", "capacity preference does not remove every possible proxy");
});

test("a missing headroom report does not exclude a proxy", () => {
  const { pool } = choosePool([
    reachable("unreported"),
    reachable("full", { metrics: { encodeSpeedX: 0.9 } })
  ]);

  assert.deepEqual(pool.map((one) => one.id), ["unreported"]);
});

test("nobody holding it leaves every reachable candidate eligible", () => {
  const { pool, narrowedBy } = choosePool([reachable("one"), reachable("two")]);

  assert.deepEqual(pool.map((one) => one.id), ["one", "two"]);
  assert.equal(narrowedBy, "", "a preference that narrows nothing says so");
});

test("reachability narrows first, and content only within that", () => {
  const { pool, narrowedBy } = choosePool([
    { id: "unreachable-holder", reachable: false, sameNetwork: false, holdsThisFilm: true },
    reachable("reachable-empty"),
    reachable("reachable-holder", { holdsThisFilm: true })
  ]);

  assert.deepEqual(pool.map((one) => one.id), ["reachable-holder"]);
  assert.equal(narrowedBy, "reachability+content");
});

test("when nothing is reachable, everyone stays eligible", () => {
  // A failed inbound probe does not prove WebRTC cannot connect. Filtering here
  // would leave the viewer with no proxy at all.
  const { pool } = choosePool([
    { id: "a", reachable: false, sameNetwork: false },
    { id: "b", reachable: null, sameNetwork: false }
  ]);

  assert.deepEqual(pool.map((one) => one.id), ["a", "b"]);
});

test("an unreachable proxy holding the film is still preferred when nobody is reachable", () => {
  // The two preferences compose: reachability narrows to everyone, and content
  // then picks the one that has the film.
  const { pool } = choosePool([
    { id: "empty", reachable: false, sameNetwork: false },
    { id: "holder", reachable: false, sameNetwork: false, holdsThisFilm: true }
  ]);

  assert.deepEqual(pool.map((one) => one.id), ["holder"]);
});

test("nothing answered at all is not an error", () => {
  assert.deepEqual(choosePool([]).pool, []);
  assert.deepEqual(choosePool(undefined).pool, []);
});

// The torrent a viewer brings: the length of its text and the number of its values.
const TORRENT = { bodyBytes: 925_204, values: 2_355 };

const taking = (id, takesBodyBytes = TORRENT.bodyBytes, takesValues = TORRENT.values, extra = {}) =>
  reachable(id, { ...extra, metrics: { takesBodyBytes, takesValues, ...extra.metrics } });
const tooSmall = (id, extra = {}) => taking(id, TORRENT.bodyBytes - 1, TORRENT.values, extra);

const chosenFrom = (candidates, torrent = TORRENT) => {
  const { pool, narrowedBy } = choosePool(candidates, torrent);
  return { pool: pool.map((one) => one.id), narrowedBy };
};

test("a proxy that takes a shorter body than the torrent's text is left out", () => {
  assert.deepEqual(chosenFrom([tooSmall("short"), taking("enough")]), { pool: ["enough"], narrowedBy: "memory" });
});

test("a proxy that takes fewer values than the torrent states is left out", () => {
  assert.deepEqual(chosenFrom([taking("few", TORRENT.bodyBytes, TORRENT.values - 1), taking("enough")]),
    { pool: ["enough"], narrowedBy: "memory" });
});

test("a proxy that takes exactly the torrent's numbers is enough", () => {
  assert.deepEqual(chosenFrom([tooSmall("short"), taking("exact")]).pool, ["exact"]);
});

test("a proxy that states neither number is not judged by memory", () => {
  assert.deepEqual(chosenFrom([tooSmall("short"), reachable("silent"), reachable("no-numbers", { metrics: { cpuLoad: 0.2 } })]).pool.sort(),
    ["no-numbers", "silent"]);
});

test("a proxy that states one of the two numbers is judged by it", () => {
  const only = (id, metrics) => reachable(id, { metrics });
  assert.deepEqual(chosenFrom([
    only("short-body", { takesBodyBytes: TORRENT.bodyBytes - 1 }),
    only("few-values", { takesValues: TORRENT.values - 1 }),
    only("long-body", { takesBodyBytes: TORRENT.bodyBytes }),
    only("many-values", { takesValues: TORRENT.values })
  ]).pool.sort(), ["long-body", "many-values"]);
});

test("when every proxy would refuse the torrent, all stay", () => {
  assert.deepEqual(chosenFrom([tooSmall("one"), tooSmall("two")]), { pool: ["one", "two"], narrowedBy: "" });
});

test("without a torrent nobody is left out for its memory", () => {
  const candidates = [taking("none", 0, 0), taking("enough")];
  assert.equal(chosenFrom(candidates, null).pool.length, 2);
  assert.equal(choosePool(candidates).pool.length, 2);
});

test("a proxy that holds the film and would refuse the torrent is not preferred", () => {
  assert.deepEqual(chosenFrom([tooSmall("holder", { holdsThisFilm: true }), taking("empty")]).pool, ["empty"]);
});

test("a proxy with the memory and no room for an encode comes before one with room and no memory", () => {
  assert.deepEqual(chosenFrom([
    tooSmall("room", { metrics: { encodeSpeedX: 2 } }),
    taking("memory", TORRENT.bodyBytes, TORRENT.values, { metrics: { encodeSpeedX: 0.9 } })
  ]), { pool: ["memory"], narrowedBy: "memory" });
});

test("an unreachable proxy with the memory does not come before a reachable one without it", () => {
  assert.deepEqual(chosenFrom([taking("unreachable", TORRENT.bodyBytes, TORRENT.values, { reachable: false }), tooSmall("reachable")]),
    { pool: ["reachable"], narrowedBy: "reachability" });
});
