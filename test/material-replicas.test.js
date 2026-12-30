/**
 * @file What the page shows of the stores of the open file (torrent-tv/meta#574, stage 4): which of two stores is shown at every
 * moment of a reconnect, a restarted proxy and another file. The stores are the contract's own on both sides; what the whole
 * page makes of them is in `file-material-page.test.js`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { FileStoresPage, reading, settled } from "./fixtures/file-stores-page.js";
import { chapter, chaptersStore, trackStore } from "./fixtures/material-stores.js";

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
