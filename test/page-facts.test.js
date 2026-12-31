/**
 * @file The holder of the page's facts (torrent-tv/meta#574, stage 7): the file list, the file that plays, the file chosen, the
 * media information and the page's state in one store, each with one writer, over the TinyBase store the contract exports. No
 * browser: a page is an `EventTarget`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { pageFacts } from "../public/shared/page-facts.js";

const BOUND = { timeout: 5_000 };
const NOTHING = { files: { all: [], video: [], audio: [], subtitles: [] }, activeFile: -1, chosenFile: -1, mediaInfo: null, state: "" };
const NAMES = Object.keys(NOTHING);
const FILE = { index: 2, name: "Film.mkv", isVideo: true };
const LIST = { all: [FILE], video: [FILE], audio: [], subtitles: [] };

function newFacts() {
  return pageFacts(new EventTarget());
}
const read = (facts, names = NAMES) => Object.fromEntries(names.map((name) => [name, facts.get(name)]));
/** What a reader of these facts read at each telling. */
function readings(facts, names) {
  const told = [];
  facts.listen(names, () => { told.push(read(facts, names)); });
  return told;
}

test("a page that holds nothing answers each fact with its empty value", BOUND, () => {
  assert.deepEqual(read(newFacts()), NOTHING);
});

test("a reader that begins after a fact was set is told at once, and one of facts nobody set is not", BOUND, () => {
  const facts = newFacts();
  facts.writer("state")({ state: "OPENING" });
  assert.deepEqual(readings(facts, ["state", "activeFile"]), [{ state: "OPENING", activeFile: -1 }]);
  assert.deepEqual(readings(facts, ["mediaInfo"]), []);
});

test("what one write changes reaches a reader in one telling, whole", BOUND, () => {
  const facts = newFacts();
  const write = facts.writer("files", "activeFile", "chosenFile");
  const told = readings(facts, ["files", "activeFile", "chosenFile"]);
  write({ files: LIST, activeFile: 2, chosenFile: 2 });
  assert.deepEqual(told, [{ files: LIST, activeFile: 2, chosenFile: 2 }]);
});

test("what several writers change in one step reaches a reader in one telling, and the step itself reads each change at once", BOUND, () => {
  const facts = newFacts();
  const [writeFiles, writeInfo] = [facts.writer("files"), facts.writer("mediaInfo")];
  const told = readings(facts, ["files", "mediaInfo"]);
  const inside = facts.step(() => {
    writeFiles({ files: LIST });
    facts.step(() => { writeInfo({ mediaInfo: { releaseName: "Film" } }); });
    return [told.length, read(facts, ["files", "mediaInfo"])];
  });
  const whole = { files: LIST, mediaInfo: { releaseName: "Film" } };
  assert.deepEqual([inside, told], [[0, whole], [whole]]);
});

test("a step that throws gives its error to the caller, and what it wrote before is told, as what is written after it", BOUND, () => {
  const facts = newFacts();
  const write = facts.writer("state");
  const told = readings(facts, ["state"]);
  assert.throws(() => facts.step(() => {
    write({ state: "OPENING" });
    throw new Error("the step fails");
  }), /the step fails/);
  assert.deepEqual(told, [{ state: "OPENING" }]);
  write({ state: "ERROR" });
  assert.deepEqual(told, [{ state: "OPENING" }, { state: "ERROR" }]);
});

test("a value equal to the one held is told to nobody", BOUND, () => {
  const facts = newFacts();
  const write = facts.writer("files", "state", "mediaInfo");
  write({ files: LIST, state: "OPENING", mediaInfo: { work: { title: "Film" } } });
  const told = [];
  facts.listen(NAMES, () => { told.push("told"); });
  write({ files: structuredClone(LIST), state: "OPENING", mediaInfo: { work: { title: "Film" } } });
  assert.deepEqual(told, ["told"], "only the reader's own beginning");
});

test("a reader hears only of the facts it names", BOUND, () => {
  const facts = newFacts();
  const write = facts.writer("activeFile", "state");
  const told = readings(facts, ["state"]);
  write({ activeFile: 2 });
  assert.deepEqual(told, []);
});

test("readers are told in the order in which they began, whatever facts they name", BOUND, () => {
  const facts = newFacts();
  const write = facts.writer("files", "activeFile", "state");
  const order = [];
  for (const [reader, names] of [["first", ["state"]], ["second", ["files", "state"]], ["third", ["activeFile"]], ["fourth", NAMES]]) {
    facts.listen(names, () => { order.push(reader); });
  }
  write({ state: "OPENING", activeFile: 2, files: LIST });
  assert.deepEqual(order, ["first", "second", "third", "fourth"]);
});

test("a change a reader makes while the readers are told is held at once, and no reader ends with what was before it", BOUND, () => {
  const facts = newFacts();
  const [writeState, writeFile] = [facts.writer("state"), facts.writer("activeFile")];
  const early = readings(facts, ["state", "activeFile"]);
  const atOnce = [];
  facts.listen(["state"], () => {
    if (facts.get("state") !== "ERROR") return;
    writeFile({ activeFile: null });
    writeState({ state: "IDLE" });
    atOnce.push(read(facts, ["state", "activeFile"]));
  });
  const late = readings(facts, ["state", "activeFile"]);
  writeFile({ activeFile: 2 });
  writeState({ state: "ERROR" });
  const last = { state: "IDLE", activeFile: -1 };
  assert.deepEqual([atOnce, early.at(-1), late.at(-1)], [[last], last, last]);
});

test("what a reader writes while the readers are told is told after the change they are being told of", BOUND, () => {
  const facts = newFacts();
  const [writeState, writeFile] = [facts.writer("state"), facts.writer("activeFile")];
  const told = [];
  facts.listen(["state"], () => {
    told.push("first: state");
    if (facts.get("state") === "ERROR") writeFile({ activeFile: 2 });
  });
  facts.listen(["activeFile"], () => { told.push("second: file"); });
  facts.listen(["state"], () => { told.push("third: state"); });
  writeState({ state: "ERROR" });
  assert.deepEqual(told, ["first: state", "third: state", "second: file"]);
});

test("a reader that throws keeps neither the others from being told nor the writer from going on, and its error is logged", BOUND, (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const facts = newFacts();
  const write = facts.writer("state");
  facts.listen(["state"], () => { throw new Error("this reader fails"); });
  const told = readings(facts, ["state"]);
  write({ state: "OPENING" });
  write({ state: "ERROR" });
  assert.deepEqual(told, [{ state: "OPENING" }, { state: "ERROR" }]);
  assert.equal(logged.mock.callCount(), 2);
  assert.match(logged.mock.calls[0].arguments.map(String).join(" "), /this reader fails/);
});

test("a fact has one writer: a second is refused, and so is a write of another's fact, which changes nothing", BOUND, () => {
  const facts = newFacts();
  const write = facts.writer("files", "activeFile");
  assert.throws(() => facts.writer("state", "activeFile"), /activeFile/);
  assert.throws(() => write({ activeFile: 2, state: "OPENING" }), /state/);
  assert.deepEqual(read(facts), NOTHING);
  facts.writer("state")({ state: "OPENING" });
  assert.equal(facts.get("state"), "OPENING", "the refused claim took nothing");
});

test("a name that is no fact of the page is refused", BOUND, () => {
  const facts = newFacts();
  assert.throws(() => facts.get("file"), /file/);
  assert.throws(() => facts.writer("file"), /file/);
  assert.throws(() => facts.listen(["file"], () => {}), /file/);
});

test("null ends a fact: its readers are told once and read the empty value", BOUND, () => {
  const facts = newFacts();
  const write = facts.writer("files", "activeFile", "chosenFile", "mediaInfo");
  write({ files: LIST, activeFile: 2, chosenFile: 2, mediaInfo: { releaseName: "Film" } });
  const told = readings(facts, NAMES);
  write({ files: null, activeFile: null, chosenFile: null, mediaInfo: null });
  assert.deepEqual(told.slice(1), [NOTHING]);
});

test("a reader that stopped is not told again, also when another reader stops it in the middle of a telling", BOUND, () => {
  const facts = newFacts();
  const write = facts.writer("state");
  const told = [];
  let stop = () => {};
  facts.listen(["state"], () => { if (facts.get("state") === "ERROR") stop(); });
  stop = facts.listen(["state"], () => { told.push(facts.get("state")); });
  write({ state: "OPENING" });
  write({ state: "ERROR" });
  write({ state: "IDLE" });
  assert.deepEqual(told, ["OPENING"]);
});

test("nothing a reader does to the value it read changes what the page holds", BOUND, () => {
  const facts = newFacts();
  facts.writer("files")({ files: LIST });
  facts.get("files").all.push({ index: 9 });
  facts.get("files").all[0].name = "Other.mkv";
  assert.deepEqual(facts.get("files"), LIST);
  const empty = newFacts();
  empty.get("files").all.push({ index: 9 });
  assert.deepEqual(empty.get("files"), NOTHING.files);
});

test("each document has its own facts, and one document has the same ones for everyone", BOUND, () => {
  const [one, other] = [new EventTarget(), new EventTarget()];
  pageFacts(one).writer("state")({ state: "OPENING" });
  assert.deepEqual([pageFacts(one).get("state"), pageFacts(other).get("state")], ["OPENING", ""]);
});
