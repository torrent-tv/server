/**
 * @file What the page shows of the stores of the open file (torrent-tv/meta#574, stage 4): which of two stores is shown at every
 * moment of a reconnect, a restarted proxy and another file. The stores are the contract's own on both sides; what the whole
 * page makes of them is in `file-material-page.test.js`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { FileStoresPage, reading, settled } from "./fixtures/file-stores-page.js";
import { chapter, chaptersStore, line, trackStore } from "./fixtures/material-stores.js";

const OPENING = chapter("Opening", 0);
const MIDDLE = chapter("Middle", 60);
const ENDING = chapter("Ending", 120);
/** A restarted proxy has the same film and other words for it, so that what is shown says whose it is. */
const NEW_OPENING = chapter("New opening", 0);
const BEHIND = { now: () => Date.UTC(2026, 11, 25) - 600_000 };
/** The states of a store that has nothing to keep, and those of one whose reading has ended with an answer. */
const UNREAD = ["pending", "error"];
const READ = ["available", "absent", "unsupported"];

// --- the chapters ------------------------------------------------------------------------------------------------------

test("the chapters are told in the order of their keys, without one that was taken back (AC 4.1)", async (t) => {
  const store = chaptersStore("available");
  store.write({ chapters: { 10: chapter("Eleventh", 600), 2: chapter("Third", 120) } });
  store.write({ chapters: { 0: OPENING, 1: null } });
  const { page } = await reading(t, { chapters: store });
  assert.deepEqual(page.chapters, ["available", ["Opening", "Third", "Eleventh"]]);
});

test("a snapshot of the chapters has the fields of the store as they are (AC 4.1)", async (t) => {
  const whole = chapter("Part", 60, { parentId: "at-0", endSeconds: 90, displayEndSeconds: 95, type: "credits" });
  const store = chaptersStore("available", [OPENING, whole]);
  store.write({ state: { state: "available", complete: false, reason: "cut" } });
  const { page } = await reading(t, { chapters: store });
  const { state, complete, reason, sections } = page.told.at(-1);
  assert.deepEqual({ state, complete, reason, sections }, { state: "available", complete: false, reason: "cut", sections: [OPENING, whole] });
});

test("chapters are told again when the store changes, and not when it does not (AC 4.1)", async (t) => {
  const store = chaptersStore("pending", [OPENING]);
  const { page } = await reading(t, { chapters: store });
  assert.deepEqual(page.chapters, ["pending", ["Opening"]]);
  store.write({ state: { state: "available", complete: true }, chapters: { 1: ENDING } });
  await settled();
  assert.deepEqual(page.chapters, ["available", ["Opening", "Ending"]]);
  const { length } = page.told;
  store.write({ state: { state: "available", complete: true }, chapters: { 1: ENDING } });
  await settled();
  assert.equal(page.told.length, length);
});

test("the line about the chapters has their state and number at each snapshot (AC 4.1)", async (t) => {
  const store = chaptersStore("pending");
  const { page } = await reading(t, { chapters: store });
  store.write({ state: { state: "available", complete: true }, chapters: { 0: OPENING, 1: ENDING, 2: null } });
  await settled();
  const lines = page.lines.filter((line) => line.startsWith("[material] chapters"));
  assert.equal(lines.length, page.told.length);
  assert.equal(lines.at(0), "[material] chapters state=pending sections=0");
  assert.equal(lines.at(-1), "[material] chapters state=available sections=2");
});

for (const [name, replaces] of [["the control connection alone", true], ["the whole connection", false]]) {
  test(`chapters that changed while ${name} was away are told with the next one, and stay meanwhile (AC 4.1)`, async (t) => {
    const store = chaptersStore("available", [OPENING, MIDDLE]);
    const { page, link } = await reading(t, { chapters: store });
    const { length } = page.told;
    link.lose();
    store.write({ chapters: { 1: chapter("Middle, renamed", 60), 2: ENDING } });
    await settled();
    assert.equal(page.told.length, length, "nothing is told while it is away");
    await page.connect({ replaces }).names({ chapters: store });
    assert.deepEqual(page.chapters, ["available", ["Opening", "Middle, renamed", "Ending"]]);
    assert.equal(page.lines.filter((line) => line.startsWith("[sync] first store=")).length, 1, "the same replica goes on");
  });
}

test("chapters whose store is named no longer stay, and nothing of that store is told until another is named (AC 4.1)", async (t) => {
  const store = chaptersStore("available", [OPENING]);
  const { page, link } = await reading(t, { chapters: store });
  const { length } = page.told;
  await link.names({});
  store.write({ chapters: { 1: ENDING } });
  await settled();
  assert.equal(page.told.length, length);
  assert.equal(page.closedOf(store), 0, "it is still shown");
});

for (const readAs of READ) {
  test(`the chapters of a restarted proxy are told once its reading has ended as ${readAs}, and those before stay until then (AC 4.1)`, async (t) => {
    const old = chaptersStore("available", [OPENING, MIDDLE]);
    const { page, link } = await reading(t, { chapters: old });
    const { length } = page.told;
    link.lose();
    const next = page.connect();
    await next.names({});
    const restarted = chaptersStore("pending", [], BEHIND);
    await next.names({ chapters: restarted });
    restarted.write({ chapters: { 0: NEW_OPENING } });
    await settled();
    assert.equal(page.told.length, length, "a store that is still read takes no place");
    assert.equal(page.closedOf(old), 0);
    restarted.write({ state: { state: readAs, complete: true } });
    await settled();
    assert.deepEqual(page.chapters, [readAs, ["New opening"]], "none of the old ones is left");
    assert.equal(page.told.length, length + 1);
    assert.equal(page.closedOf(old), 1);
  });

  for (const state of UNREAD) {
    test(`chapters read as ${readAs} are kept against a new store that is ${state} (AC 4.1)`, async (t) => {
      const old = chaptersStore(readAs, [OPENING]);
      const { page, link } = await reading(t, { chapters: old });
      await link.names({ chapters: chaptersStore(state, [NEW_OPENING], BEHIND) });
      assert.deepEqual(page.chapters, [readAs, ["Opening"]]);
    });
  }
}

for (const shown of UNREAD) {
  for (const state of [...UNREAD, "available"]) {
    test(`a store of chapters that is ${shown} gives way to a new one that is ${state} (AC 4.1)`, async (t) => {
      const old = chaptersStore(shown, [OPENING]);
      const { page, link } = await reading(t, { chapters: old });
      assert.deepEqual(page.chapters, [shown, ["Opening"]]);
      await link.names({ chapters: chaptersStore(state, [NEW_OPENING], BEHIND) });
      assert.deepEqual(page.chapters, [state, ["New opening"]]);
      assert.equal(page.closedOf(old), 1);
    });
  }
}

test("a new store of chapters with an error is told when none was shown before (AC 4.1)", async (t) => {
  const { page } = await reading(t, { chapters: chaptersStore("error") });
  assert.deepEqual(page.chapters, ["error", []]);
});

test("a new store whose reading failed and is tried again takes the place once it is available (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { chapters: chaptersStore("available", [OPENING]) });
  const next = chaptersStore("error", [], BEHIND);
  await link.names({ chapters: next });
  assert.deepEqual(page.chapters, ["available", ["Opening"]]);
  next.write({ state: { state: "pending", complete: false } });
  next.write({ state: { state: "available", complete: true }, chapters: { 0: NEW_OPENING } });
  await settled();
  assert.deepEqual(page.chapters, ["available", ["New opening"]]);
});

test("of two proxies started one after the other only the last one's chapters take the place (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { chapters: chaptersStore("available", [OPENING]) });
  const second = chaptersStore("pending", [], BEHIND);
  await link.names({ chapters: second });
  const third = chaptersStore("pending");
  await link.names({ chapters: third });
  assert.equal(page.closedOf(second), 1, "it is named by nobody and was never shown");
  second.write({ state: { state: "available", complete: true }, chapters: { 0: chapter("Second", 0) } });
  await settled();
  assert.deepEqual(page.chapters, ["available", ["Opening"]]);
  third.write({ state: { state: "available", complete: true }, chapters: { 0: chapter("Third", 0) } });
  await settled();
  assert.deepEqual(page.chapters, ["available", ["Third"]]);
});

test("closing the file tells that there are no chapters, and an event of its store that comes late tells nothing (AC 4.1)", async (t) => {
  const store = chaptersStore("available", [OPENING]);
  const { page, link } = await reading(t, { chapters: store });
  const { length } = page.told;
  page.replicas.closeFile();
  store.write({ chapters: { 1: ENDING } });
  await settled();
  assert.deepEqual(page.told.slice(length), [null]);
  assert.equal(page.closedOf(store), 1);
  await link.names({ chapters: chaptersStore("pending") });
  assert.deepEqual(page.chapters, ["pending", []], "the next file has nothing of the one before to keep");
});

test("a store that nobody named is not read (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { chapters: chaptersStore("available", [OPENING]) });
  const { told: { length }, readers } = page;
  page.replicas.receive(link.connection, { ...link.connection.sent[0], subject: crypto.randomUUID() });
  await settled();
  assert.deepEqual([page.told.length, readers.length], [length, 1]);
});

test("a refused store of chapters reads as an error without chapters, closes nothing and is not asked for again (AC 4.1)", async (t) => {
  const store = chaptersStore("available", [OPENING]);
  const { page, link } = await reading(t, { chapters: store });
  store.spoils = true;
  store.write({ state: { state: "absent", complete: true } });
  await settled();
  assert.deepEqual(page.chapters, ["error", []]);
  assert.equal(link.connection.closes, 0);
  store.spoils = false;
  link.lose();
  const next = page.connect();
  await next.names({ chapters: store });
  assert.deepEqual(page.chapters, ["error", []]);
  assert.deepEqual(next.connection.sent, []);
});

test("a store of chapters refused before it took the place leaves the one that is shown (AC 4.1)", async (t) => {
  const shown = chaptersStore("available", [OPENING]);
  const { page, link } = await reading(t, { chapters: shown });
  const { length } = page.told;
  const refused = chaptersStore("available", [NEW_OPENING], BEHIND);
  refused.spoils = true;
  await link.names({ chapters: refused });
  assert.equal(page.told.length, length);
  await link.names({ chapters: chaptersStore("available", [ENDING]) });
  assert.deepEqual(page.chapters, ["available", ["Ending"]]);
});

test("a store of chapters refused before any was shown reads as an error, and another one takes its place at once (AC 4.1)", async (t) => {
  const refused = chaptersStore("available", [OPENING]);
  refused.spoils = true;
  const { page, link } = await reading(t, { chapters: refused });
  assert.deepEqual(page.chapters, ["error", []]);
  await link.names({ chapters: chaptersStore("pending") });
  assert.deepEqual(page.chapters, ["pending", []]);
});

test("a new store of chapters that is refused leaves the one that is still being read (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { chapters: chaptersStore("pending", [OPENING]) });
  const refused = chaptersStore("available", [NEW_OPENING], BEHIND);
  refused.spoils = true;
  await link.names({ chapters: refused });
  assert.equal(page.lines.filter((said) => said.startsWith("[sync] refused")).length, 1);
  assert.deepEqual(page.chapters, ["pending", ["Opening"]]);
});

test("a new store of chapters that was refused is not asked for again when the connection is made again (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { chapters: chaptersStore("available", [OPENING]) });
  const refused = chaptersStore("available", [NEW_OPENING], BEHIND);
  refused.spoils = true;
  await link.names({ chapters: refused });
  refused.spoils = false;
  link.lose();
  const next = page.connect();
  await next.names({ chapters: refused });
  assert.deepEqual(next.connection.sent, []);
  assert.deepEqual(page.chapters, ["available", ["Opening"]]);
});

test("the chapters of a file that is opened again are told, though they read as they did before it was closed (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { chapters: chaptersStore("available", [OPENING]) });
  page.replicas.closeFile();
  await link.names({ chapters: chaptersStore("available", [OPENING]) });
  assert.deepEqual(page.chapters, ["available", ["Opening"]]);
});

test("a store that the connection in use names no longer does not take the place, also while another connection names it (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { chapters: chaptersStore("available", [OPENING]) });
  const next = chaptersStore("pending", [], BEHIND);
  await link.names({ chapters: next });
  await page.connect({ beside: true }).names({ chapters: next });
  await link.names({});
  next.write({ state: { state: "available", complete: true }, chapters: { 0: NEW_OPENING } });
  await settled();
  assert.deepEqual(page.chapters, ["available", ["Opening"]]);
});

// --- the wait for a store, in the log ----------------------------------------------------------------------------------

/** The lines about the waits for stores, or for this one. */
const waitsOf = (page, store) => page.lines.filter((said) => /^\[material\] waits? store=/.test(said) && said.includes(store?.id ?? ""));
const begins = (store, what) => `[material] waits store=${store.id} ${what}`;
const ends = (store, what, how, ms) => `[material] wait store=${store.id} ${what} ended=${how} ms=${ms}`;

test("the wait for a named store of chapters is in the log, and its milliseconds once it is synchronized (AC 4.1)", async (t) => {
  const page = new FileStoresPage(t);
  const link = page.connectByTurns();
  const store = chaptersStore("pending");
  await link.names({ chapters: store });
  assert.deepEqual(waitsOf(page), [begins(store, "chapters")]);
  page.clock += 1_500;
  await link.drain();
  const both = [begins(store, "chapters"), ends(store, "chapters", "synchronized", 1_500)];
  assert.deepEqual(waitsOf(page), both);
  page.clock += 1_000;
  store.write({ state: { state: "available", complete: true }, chapters: { 0: OPENING } });
  await link.names({ chapters: store });
  await link.drain();
  link.lose();
  const next = page.connectByTurns();
  await next.names({ chapters: store });
  await next.drain();
  page.replicas.closeFile();
  assert.deepEqual(waitsOf(page), both, "a store that was synchronized is not waited for again");
});

for (const [name, how, end] of [
  ["the connection is lost", "connection-lost", ({ link }) => link.lose()],
  ["the file is closed", "file-closed", ({ page }) => page.replicas.closeFile()],
  ["the proxy names it no longer", "unnamed", ({ link }) => link.names({})],
  ["another store is named in its place", "unnamed", ({ link }) => link.names({ chapters: chaptersStore("pending") })]
]) {
  test(`when ${name} the wait for a store of chapters ends with its milliseconds and why (AC 4.1)`, async (t) => {
    const page = new FileStoresPage(t);
    const link = page.connectByTurns();
    const store = chaptersStore("available", [OPENING]);
    await link.names({ chapters: store });
    page.clock += 700;
    await end({ page, link });
    await link.drain();
    page.replicas.closeFile();
    assert.deepEqual(waitsOf(page, store), [begins(store, "chapters"), ends(store, "chapters", how, 700)]);
  });
}

test("a store that arrived in a file that was closed is waited for anew when the file is opened again (AC 4.1)", async (t) => {
  const page = new FileStoresPage(t);
  const link = page.connectByTurns();
  const store = chaptersStore("available", [OPENING]);
  await link.names({ chapters: store });
  await link.drain();
  page.replicas.closeFile();
  await link.names({ chapters: store });
  page.clock += 200;
  await link.drain();
  const once = (ms) => [begins(store, "chapters"), ends(store, "chapters", "synchronized", ms)];
  assert.deepEqual(waitsOf(page), [...once(0), ...once(200)]);
});

test("a refused store of chapters ends its wait with its milliseconds and why, and is not waited for again (AC 4.1)", async (t) => {
  const page = new FileStoresPage(t);
  const link = page.connectByTurns();
  const store = chaptersStore("available", [OPENING]);
  store.spoils = true;
  await link.names({ chapters: store });
  page.clock += 700;
  await link.drain();
  const both = [begins(store, "chapters"), ends(store, "chapters", "refused", 700)];
  assert.deepEqual(waitsOf(page), both);
  link.lose();
  const next = page.connectByTurns();
  await next.names({ chapters: store });
  page.replicas.closeFile();
  assert.deepEqual(waitsOf(page), both);
});

test("a store that a second connection names as well is waited for once, until the last of them is lost (AC 4.1)", async (t) => {
  const page = new FileStoresPage(t);
  const link = page.connectByTurns();
  const second = page.connectByTurns({ beside: true });
  const store = chaptersStore("available", [OPENING]);
  await link.names({ chapters: store });
  await second.names({ chapters: store });
  page.clock += 300;
  link.lose();
  assert.deepEqual(waitsOf(page), [begins(store, "chapters")], "the second one may still bring it");
  page.clock += 400;
  second.lose();
  assert.deepEqual(waitsOf(page), [begins(store, "chapters"), ends(store, "chapters", "connection-lost", 700)]);
});

test("a store named again after its connection was lost is waited for anew, from that moment (AC 4.1)", async (t) => {
  const page = new FileStoresPage(t);
  const link = page.connectByTurns();
  const store = chaptersStore("available", [OPENING]);
  await link.names({ chapters: store });
  page.clock += 300;
  link.lose();
  page.clock += 5_000;
  const next = page.connectByTurns();
  await next.names({ chapters: store });
  page.clock += 200;
  await next.drain();
  assert.deepEqual(waitsOf(page), [begins(store, "chapters"), ends(store, "chapters", "connection-lost", 300),
    begins(store, "chapters"), ends(store, "chapters", "synchronized", 200)]);
});

// --- a second connection -----------------------------------------------------------------------------------------------

test("the store that a second connection names as well has one replica, and the move to it tells nothing (AC 4.1)", async (t) => {
  const store = chaptersStore("available", [OPENING]);
  const { page, link } = await reading(t, { chapters: store });
  const { length } = page.told;
  const second = page.connect({ beside: true });
  await second.names({ chapters: store });
  await second.use();
  link.lose();
  await settled();
  assert.equal(page.told.length, length);
  assert.equal(page.readers.length, 1);
  store.write({ chapters: { 1: ENDING } });
  await settled();
  assert.deepEqual(page.chapters, ["available", ["Opening", "Ending"]], "it goes on over the second one");
});

test("the chapters of another proxy are read before the page moves to it and told at the move (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { chapters: chaptersStore("available", [OPENING]) });
  const { length } = page.told;
  const second = page.connect({ beside: true });
  await second.names({ chapters: chaptersStore("available", [NEW_OPENING], BEHIND) });
  assert.equal(page.told.length, length, "while it is tried");
  await second.use();
  assert.deepEqual(page.chapters, ["available", ["New opening"]], "at the move, not only once the first one has ended");
  link.lose();
  await settled();
  assert.deepEqual(page.told.slice(length).map(({ sections }) => sections.map(({ title }) => title)), [["New opening"]]);
});

test("a second connection that is given up takes nothing with it (AC 4.1)", async (t) => {
  const store = chaptersStore("available", [OPENING]);
  const other = chaptersStore("available", [NEW_OPENING], BEHIND);
  const { page } = await reading(t, { chapters: store });
  const second = page.connect({ beside: true });
  await second.names({ chapters: other });
  second.lose();
  await settled();
  assert.equal(page.closedOf(other), 1, "no connection names it and it is shown nowhere");
  store.write({ chapters: { 1: ENDING } });
  await settled();
  assert.deepEqual(page.chapters, ["available", ["Opening", "Ending"]]);
});

test("the chapters and each track are read apart: the names of one say nothing of the other (AC 4.1)", async (t) => {
  const chapters = chaptersStore("available", [OPENING]);
  const { page, link } = await reading(t, { chapters });
  const { length } = page.told;
  await link.names({ chapters, tracks: { 0: trackStore(1), 3: trackStore(2) } });
  await link.names({ tracks: { 0: trackStore(1) } });
  assert.equal(page.told.length, length);
  assert.deepEqual([...new Set(page.tracks)].sort(), [0, 3]);
});

test("a page without a file has nothing to close (AC 4.1)", (t) => {
  const page = new FileStoresPage(t);
  page.replicas.closeFile();
  assert.deepEqual(page.told.filter((snapshot) => snapshot !== null), []);
});

// --- the lines of a track ----------------------------------------------------------------------------------------------

const ONE = line(1, "One");
const TWO = line(4, "Two");
const THREE = line(7, "Three");
const shownOf = (...lines) => lines.map(({ start, end, text }) => [start, end, text]);

/** The page with a track of a proxy that has read 40 clusters, two lines of it, and then a restarted proxy that names a store of 10. */
async function restarted(t, lines, { clusters = 10, old = [ONE, TWO] } = {}) {
  const before = trackStore(40, old);
  const { page, link } = await reading(t, { tracks: { 0: before } });
  link.lose();
  const next = page.connect();
  await next.names({});
  assert.deepEqual(page.linesOf(0), shownOf(...old), "the lines stay while no store is named");
  const after = trackStore(clusters, lines, BEHIND);
  await next.names({ tracks: { 0: after } });
  return { page, next, before, after };
}

test("the lines of a track are those of its store, without the ones taken back, and each change is told (AC 4.1)", async (t) => {
  const store = trackStore(1, [ONE, TWO]);
  store.write({ cues: { 1: null } });
  const { page } = await reading(t, { tracks: { 2: store } });
  assert.deepEqual(page.linesOf(2), shownOf(ONE));
  assert.deepEqual([...new Set(page.tracks)], [2]);
  const { length } = page.tracks;
  store.write({ cues: { 2: THREE } });
  await settled();
  assert.deepEqual(page.linesOf(2), shownOf(ONE, THREE));
  assert.ok(page.tracks.length > length);
  assert.equal(page.told.filter(Boolean).length, 0, "nothing is said of chapters");
});

test("a track of the store is cut or not, and has the language read from its text (AC 4.1)", async (t) => {
  const store = trackStore(1, [ONE]);
  const { page } = await reading(t, { tracks: { 0: store } });
  assert.deepEqual([page.replicas.linesOf(0).isCut, page.replicas.linesOf(0).detectedLanguage ?? null], [false, null]);
  const detectedLanguage = { code: "rus", name: "Russian" };
  store.write({ track: { clusters: 2, cut: true, detectedLanguage } });
  await settled();
  assert.deepEqual([page.replicas.linesOf(0).isCut, page.replicas.linesOf(0).detectedLanguage], [true, detectedLanguage]);
});

test("two records of one start and text are one line with the greater end, whichever comes first (AC 4.1)", async (t) => {
  const store = trackStore(1, [line(1, "One", 2), line(1.0002, "One", 5), line(4, "Two", 9), line(4, "Two", 6), line(4, "Other", 5)]);
  const { page } = await reading(t, { tracks: { 0: store } });
  assert.deepEqual(page.linesOf(0).map(([start, end, text]) => [Math.round(start), end, text]), [[1, 5, "One"], [4, 5, "Other"], [4, 9, "Two"]]);
});

for (const [name, replaces] of [["the control connection alone", true], ["the whole connection", false]]) {
  test(`lines that changed while ${name} was away are those of the store after it: one more, one longer, one taken back (AC 4.1)`, async (t) => {
    const store = trackStore(1, [ONE, TWO, THREE]);
    const { page, link } = await reading(t, { tracks: { 0: store } });
    link.lose();
    store.write({ cues: { 1: line(4, "Two", 6.5), 2: null, 3: line(9, "Four") } });
    await settled();
    assert.deepEqual(page.linesOf(0), shownOf(ONE, TWO, THREE), "they stay meanwhile");
    await page.connect({ replaces }).names({ tracks: { 0: store } });
    assert.deepEqual(page.linesOf(0), shownOf(ONE, line(4, "Two", 6.5), line(9, "Four")));
  });
}

test("each track has the lines of its own store, and a change of one is told for that one (AC 4.1)", async (t) => {
  const [first, second] = [trackStore(1, [ONE]), trackStore(1, [TWO])];
  const { page } = await reading(t, { tracks: { 0: first, 11: second } });
  assert.deepEqual([page.linesOf(0), page.linesOf(11)], [shownOf(ONE), shownOf(TWO)]);
  const { length } = page.tracks;
  second.write({ cues: { 1: THREE } });
  await settled();
  assert.deepEqual([page.linesOf(0), page.linesOf(11)], [shownOf(ONE), shownOf(TWO, THREE)]);
  assert.deepEqual([...new Set(page.tracks.slice(length))], [11]);
});

test("a restarted proxy that has read less shows the lines of both runs, each once and as it has it, and no less than before (AC 4.1)", async (t) => {
    const shorter = line(4, "Two", 5);
    const { page, before } = await restarted(t, [shorter, THREE]);
    assert.deepEqual(page.linesOf(0), shownOf(ONE, shorter, THREE));
    assert.equal(page.closedOf(before), 0);
  });

test("the lines of the run before go once the new one has read as many clusters, and not one cluster earlier (AC 4.1)", async (t) => {
  const { page, before, after } = await restarted(t, [TWO]);
  after.write({ track: { clusters: 39, cut: false }, cues: { 1: THREE } });
  await settled();
  assert.deepEqual(page.linesOf(0), shownOf(ONE, TWO, THREE));
  assert.deepEqual(page.lines.filter((said) => said.startsWith("[material] replaced")), []);
  after.write({ track: { clusters: 40, cut: false } });
  await settled();
  assert.deepEqual(page.linesOf(0), shownOf(TWO, THREE), "none of the old run is left");
  assert.equal(page.closedOf(before), 1);
  assert.deepEqual(page.lines.filter((said) => said.startsWith("[material] replaced")), ["[material] replaced track=0 lines=2 clusters=40"]);
});

test("a new store that has read more than the one before when it is named shows its own lines at once (AC 4.1)", async (t) => {
  const { page } = await restarted(t, [THREE], { clusters: 41 });
  assert.deepEqual(page.linesOf(0), shownOf(THREE));
});

test("a line the seek's own read has found is shown beside the old ones before any cluster is read (AC 4.1)", async (t) => {
  const { page } = await restarted(t, [THREE], { clusters: 0 });
  assert.deepEqual(page.linesOf(0), shownOf(ONE, TWO, THREE));
});

test("two stores of which none has read a cluster are both shown, and the first cluster of the new one ends that (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { tracks: { 0: trackStore(0, [ONE]) } });
  const next = trackStore(0, [TWO]);
  await link.names({ tracks: { 0: next } });
  assert.deepEqual(page.linesOf(0), shownOf(ONE, TWO));
  next.write({ track: { clusters: 1, cut: false } });
  await settled();
  assert.deepEqual(page.linesOf(0), shownOf(TWO));
});

test("a line taken back by the new run stays while the old one has it (AC 4.1)", async (t) => {
  const { page, after } = await restarted(t, [TWO, THREE]);
  after.write({ cues: { 0: null, 1: null } });
  await settled();
  assert.deepEqual(page.linesOf(0), shownOf(ONE, TWO));
});

test("of three runs the lines of the last two are shown, and the second is what the third has to catch up with (AC 4.1)", async (t) => {
  const { page, next, before, after } = await restarted(t, [TWO]);
  const third = trackStore(5, [THREE]);
  await next.names({ tracks: { 0: third } });
  assert.deepEqual(page.linesOf(0), shownOf(TWO, THREE));
  assert.equal(page.closedOf(before), 1);
  third.write({ track: { clusters: 10, cut: false } });
  await settled();
  assert.deepEqual(page.linesOf(0), shownOf(THREE));
  assert.equal(page.closedOf(after), 1);
});

test("a refused store of a track costs its lines alone: the other track, the chapters and the connection go on (AC 4.1)", async (t) => {
  const [refused, other, chapters] = [trackStore(1, [ONE]), trackStore(1, [TWO]), chaptersStore("available", [OPENING])];
  const { page, link } = await reading(t, { chapters, tracks: { 0: refused, 1: other } });
  const { length } = page.tracks;
  refused.spoils = true;
  refused.write({ track: { clusters: 2, cut: false }, cues: { 1: THREE } });
  await settled();
  assert.deepEqual(page.linesOf(0), []);
  assert.ok(page.tracks.slice(length).includes(0), "the page is told");
  other.write({ cues: { 1: THREE } });
  chapters.write({ chapters: { 1: ENDING } });
  await settled();
  assert.deepEqual([page.linesOf(1), page.chapters[1], link.connection.closes], [shownOf(TWO, THREE), ["Opening", "Ending"], 0]);
});

test("a new store of a track that is refused leaves the lines of the one before (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { tracks: { 0: trackStore(40, [ONE]) } });
  const refused = trackStore(50, [THREE], BEHIND);
  refused.spoils = true;
  await link.names({ tracks: { 0: refused } });
  assert.deepEqual(page.linesOf(0), shownOf(ONE));
});

const RUSSIAN = { code: "rus", name: "Russian" };
const GERMAN = { code: "ger", name: "German" };

/** A store of a track that has read 40 clusters, has one line, is cut and reads as Russian. */
function cutRussian() {
  const store = trackStore(40, [ONE]);
  store.write({ track: { clusters: 40, cut: true, detectedLanguage: RUSSIAN } });
  return store;
}

const saidOf = ({ replicas }) => {
  const { isCut, detectedLanguage } = replicas.linesOf(0);
  return [isCut, detectedLanguage];
};

test("while two runs are shown the track is cut or not, and has the language, as the newer one says (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { tracks: { 0: cutRussian() } });
  const newer = trackStore(10, [TWO], BEHIND);
  newer.write({ track: { clusters: 10, cut: false, detectedLanguage: GERMAN } });
  await link.names({ tracks: { 0: newer } });
  assert.deepEqual([page.linesOf(0), ...saidOf(page)], [shownOf(ONE, TWO), false, GERMAN]);
});

test("a newer store of two shown that is refused leaves the lines of the one before, its cut and its language (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { tracks: { 0: cutRussian() } });
  const newer = trackStore(10, [THREE], BEHIND);
  await link.names({ tracks: { 0: newer } });
  assert.deepEqual(page.linesOf(0), shownOf(ONE, THREE));
  newer.spoils = true;
  newer.write({ track: { clusters: 11, cut: false } });
  await settled();
  assert.deepEqual([page.linesOf(0), ...saidOf(page)], [shownOf(ONE), true, RUSSIAN]);
});

test("the page that moves back to the proxy of the run before, which has read more, shows its lines alone (AC 4.1)", async (t) => {
  const { page, link } = await reading(t, { tracks: { 0: trackStore(40, [ONE, TWO]) } });
  const second = page.connect({ beside: true });
  await second.names({ tracks: { 0: trackStore(10, [THREE], BEHIND) } });
  await second.use();
  assert.deepEqual(page.linesOf(0), shownOf(ONE, TWO, THREE));
  await link.use();
  assert.deepEqual(page.linesOf(0), shownOf(ONE, TWO));
});

test("closing the file leaves no lines, and what comes late of its stores gives none (AC 4.1)", async (t) => {
  const { page, before, after } = await restarted(t, [THREE]);
  page.replicas.closeFile();
  const { length } = page.tracks;
  assert.deepEqual(page.linesOf(0), []);
  after.write({ cues: { 5: line(20, "Late") } });
  await settled();
  assert.deepEqual([page.linesOf(0), page.tracks.length], [[], length]);
  assert.deepEqual([page.closedOf(before), page.closedOf(after)], [1, 1]);
});

// --- a store that changes while it is compared -------------------------------------------------------------------------

/**
 * Writes one more line into each of these stores before each of these turns of the link, and carries all there is to carry.
 *
 * @returns {Promise<number>} The lines written into each.
 */
async function writtenWhileCompared(link, stores, turnsOfWrites) {
  let written = 0;
  for (let turn = 0; turn <= turnsOfWrites.at(-1) || !link.isIdle; turn += 1) {
    if (turnsOfWrites.includes(turn)) {
      written += 1;
      for (const store of stores) {
        store.write({ track: { clusters: 1 + written, cut: false }, cues: { [written]: line(written * 3, `Line ${written}`) } });
      }
      await settled();
    }
    await link.turn();
  }
  return written;
}

/** The first line and this many written after it, as the page gives them. */
const writtenLines = (written) => Array.from({ length: written + 1 }, (_, at) => [at * 3, at * 3 + 2, `Line ${at}`]);

// The turns of the writes and the delays are those at which a link that drops one of two waiting questions of a kind for one
// store leaves a track without a line.
for (const [name, count, delay, turnsOfWrites] of [["the store of one track", 1, 1, [1, 3, 5]],
  ["the stores of four tracks", 4, 5, [1, 5, 9, 13, 17, 21]]]) {
  test(`${name}, changed between the page's questions and their answers, ends synchronized with all its lines when every question is answered in its turn (AC 4.1)`,
    { timeout: 30_000 }, async (t) => {
      const page = new FileStoresPage(t);
      const link = page.connectByTurns({ delay });
      const stores = Array.from({ length: count }, () => trackStore(1, [line(0, "Line 0")]));
      await link.names({ tracks: { ...stores } });
      const written = await writtenWhileCompared(link, stores, turnsOfWrites);
      assert.ok(link.overlaps > 0, "two comparisons of one store waited for their answers at once");
      assert.deepEqual(stores.map((_, track) => page.linesOf(track)), stores.map(() => writtenLines(written)));
      assert.equal(page.lines.filter((said) => said.startsWith("[sync] first store=")).length, count);
      for (const store of stores) store.write({ cues: { [written + 1]: line((written + 1) * 3, `Line ${written + 1}`) } });
      await link.drain();
      assert.deepEqual(stores.map((_, track) => page.linesOf(track)), stores.map(() => writtenLines(written + 1)));
    });
}

// --- the wait for a store of a track, in the log -----------------------------------------------------------------------

test("the wait for a named store of a track says which track, and its milliseconds once it is synchronized (AC 4.1)", async (t) => {
  const page = new FileStoresPage(t);
  const link = page.connectByTurns();
  const [first, twelfth] = [trackStore(1, [ONE]), trackStore(1, [TWO])];
  await link.names({ tracks: { 0: first, 11: twelfth } });
  assert.deepEqual(waitsOf(page).sort(), [begins(first, "track=0"), begins(twelfth, "track=11")].sort());
  page.clock += 900;
  await link.drain();
  assert.deepEqual(waitsOf(page, first), [begins(first, "track=0"), ends(first, "track=0", "synchronized", 900)]);
  assert.deepEqual(waitsOf(page, twelfth), [begins(twelfth, "track=11"), ends(twelfth, "track=11", "synchronized", 900)]);
});

for (const [name, how, spoils, end] of [
  ["whose connection is lost", "connection-lost", false, (link) => link.lose()],
  ["that is refused", "refused", true, (link) => link.drain()]
]) {
  test(`the wait for a store of a track ${name} ends with its milliseconds and why (AC 4.1)`, async (t) => {
    const page = new FileStoresPage(t);
    const link = page.connectByTurns();
    const store = trackStore(1, [ONE]);
    store.spoils = spoils;
    await link.names({ tracks: { 3: store } });
    page.clock += 400;
    await end(link);
    assert.deepEqual(waitsOf(page), [begins(store, "track=3"), ends(store, "track=3", how, 400)]);
  });
}


test("native cue provenance identifies only each effective winner in a pair of retained stores", { timeout: 10_000 }, async t => {
  const first = line(1, "One");
  const old = trackStore(40, [first, line(4, "Two", 9)]);
  const { page, link } = await reading(t, { tracks: { 0: old } });
  const newer = trackStore(10, [line(4, "Two", 5), line(4, "Two", 6), line(8, "Three")], BEHIND);
  await link.names({ tracks: { 0: newer } });
  assert.deepEqual(page.linesOf(0), shownOf(first, line(4, "Two", 6), line(8, "Three")));
  const evidence = new Map();
  page.replicas.linesOf(0, evidence);
  assert.deepEqual([...evidence.values()].sort((a, b) => a[1] - b[1]), [
    [old.id, 0, old.stampOf(0)], [newer.id, 1, newer.stampOf(1)], [newer.id, 2, newer.stampOf(2)]
  ]);
});
