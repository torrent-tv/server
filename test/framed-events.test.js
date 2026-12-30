/**
 * @file A long event of the proxy that comes in frames (torrent-tv/meta#574, stage 4): what the joiner of one channel gives on
 * and what it drops, whatever comes between the frames, and the whole page, whose seek is answered between two of them. The
 * frames are cut by the test from the text of an event; nothing reaches a torrent.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { eventFrames, eventFrom, proxySource, readFrame } from "./fixtures/contract-events.js";
import { PROXY_ID, ProxyProcess } from "./fixtures/viewing-network.js";
import { settled, ViewingPage } from "./fixtures/viewing-page.js";

const module = await import("../public/domain/framed-events.js").catch((missing) => ({ missing }));

const MAX_FRAMED_EVENT_BYTES = 4_194_304;
const FRAME_BYTES = 65_536;
const FRAME = { reason: "frame", type: "", path: "" };
const encode = (text) => new TextEncoder().encode(text);

/** The joiner of one channel with all it gave on and dropped. */
function joiner() {
  assert.equal(module.missing, undefined, `public/domain/framed-events.js does not load: ${module.missing?.message}`);
  const texts = [];
  const dropped = [];
  const framed = module.createFramedEvents({ onText: (text) => { texts.push(text); }, onDropped: (refusal) => { dropped.push(refusal); } });
  const take = (id, bytes, isLast = false) => { framed.take(id, typeof bytes === "string" ? encode(bytes) : bytes, isLast); };
  return { take, texts, dropped };
}

/** Frames of this many bytes in all, the last one with what is left. */
function takeBytes({ take }, id, total, { ends = true } = {}) {
  for (let taken = 0; taken < total; taken += FRAME_BYTES) {
    const isLast = taken + FRAME_BYTES >= total;
    take(id, new Uint8Array(Math.min(FRAME_BYTES, total - taken)).fill(0x78), ends && isLast);
  }
}

test("the frames of an event are joined in their order once the last is there", () => {
  const { take, texts, dropped } = joiner();
  take("a", "one ");
  take("a", "two ");
  assert.deepEqual(texts, []);
  take("a", "three", true);
  assert.deepEqual([texts, dropped], [["one two three"], []]);
});

test("an event of one frame is given on, and so is the next one", () => {
  const { take, texts, dropped } = joiner();
  take("a", "first", true);
  take("b", "second", true);
  assert.deepEqual([texts, dropped], [["first", "second"], []]);
});

test("a last frame without bytes ends its event", () => {
  const { take, texts } = joiner();
  take("a", "all");
  take("a", "", true);
  assert.deepEqual(texts, ["all"]);
});

test("a character cut by the end of a frame is whole in the joined text", () => {
  const { take, texts } = joiner();
  const text = "Привет, 世界 🎬";
  const bytes = encode(text);
  bytes.forEach((byte, at) => { take("a", Uint8Array.of(byte), at === bytes.length - 1); });
  assert.deepEqual(texts, [text]);
});

test("a first frame without bytes that is not the last is refused as a bad frame, and its event with it (AC 4.1)", () => {
  const { take, texts, dropped } = joiner();
  take("a", "");
  take("a", "the rest");
  take("a", " of it", true);
  take("b", "next", true);
  assert.deepEqual([texts, dropped], [["next"], [FRAME]]);
});

test("a frame without bytes in the middle of an event is refused as a bad frame, and the event with it (AC 4.1)", () => {
  const { take, texts, dropped } = joiner();
  take("a", "one ");
  take("a", "");
  take("a", "two", true);
  take("b", "next", true);
  assert.deepEqual([texts, dropped], [["next"], [FRAME]]);
});

test("frames of one event without bytes, one after another, write one line between them (AC 4.1)", () => {
  const { take, texts, dropped } = joiner();
  for (let sent = 0; sent < 1_000; sent += 1) take("a", "");
  take("a", "late", true);
  take("b", "next", true);
  assert.deepEqual([texts, dropped], [["next"], [FRAME]]);
});

test("a frame without bytes of another event leaves the unfinished one whole (AC 4.1)", () => {
  const { take, texts, dropped } = joiner();
  take("a", "one ");
  take("b", "");
  take("a", "two", true);
  assert.deepEqual([texts, dropped], [["one two"], [FRAME]]);
});

test("bytes that are no UTF-8 are dropped once as no JSON, and the next event is given on", () => {
  const { take, texts, dropped } = joiner();
  take("a", Uint8Array.of(0x22, 0xc3));
  take("a", Uint8Array.of(0x28, 0x22), true);
  take("b", "next", true);
  assert.deepEqual(dropped.map(({ reason }) => reason), ["json"]);
  assert.deepEqual(texts, ["next"]);
});

test("an event that begins before the one before it ended is dropped once, and the first is whole", () => {
  const { take, texts, dropped } = joiner();
  take("a", "one ");
  take("b", "x");
  take("b", "y");
  take("a", "two");
  take("b", "z", true);
  take("a", "", true);
  take("c", "third", true);
  assert.deepEqual([texts, dropped], [["one two", "third"], [FRAME]]);
});

test("the rest of a dropped event that comes after the first has ended is no event of its own", () => {
  const { take, texts, dropped } = joiner();
  take("a", "one ");
  take("b", "x");
  take("a", "two", true);
  take("b", "y");
  take("b", "z", true);
  take("c", "third", true);
  assert.deepEqual([texts, dropped], [["one two", "third"], [FRAME]]);
});

test("an event of the bound's bytes is given on", () => {
  const scene = joiner();
  takeBytes(scene, "a", MAX_FRAMED_EVENT_BYTES);
  assert.deepEqual([scene.texts.map((text) => text.length), scene.dropped], [[MAX_FRAMED_EVENT_BYTES], []]);
});

test("an event one byte above the bound is dropped once by its size, also when only its last frame goes above", () => {
  const scene = joiner();
  takeBytes(scene, "a", MAX_FRAMED_EVENT_BYTES + 1);
  assert.deepEqual([scene.texts, scene.dropped.map(({ reason }) => reason)], [[], ["size"]]);
  scene.take("b", "next", true);
  assert.deepEqual(scene.texts, ["next"]);
});

test("the frames that follow an event given up for its size are ignored up to its last, and another one is read meanwhile", () => {
  const scene = joiner();
  takeBytes(scene, "a", MAX_FRAMED_EVENT_BYTES + 1, { ends: false });
  scene.take("a", "more");
  scene.take("b", "ne");
  scene.take("a", "last", true);
  scene.take("b", "xt", true);
  assert.deepEqual([scene.texts, scene.dropped.map(({ reason }) => reason)], [["next"], ["size"]]);
});

// AC 4.1
test("an event dropped in one frame leaves the one given up for its size ignored up to its last", () => {
  const scene = joiner();
  takeBytes(scene, "a", MAX_FRAMED_EVENT_BYTES + 1, { ends: false });
  scene.take("b", "ne");
  scene.take("c", "other", true);
  scene.take("a", "last", true);
  scene.take("b", "xt", true);
  assert.deepEqual([scene.texts, scene.dropped.map(({ reason }) => reason)], [["next"], ["size", "frame"]]);
});

test("the bound is of one event: the bytes of those before it do not count", () => {
  const scene = joiner();
  for (const id of ["a", "b"]) takeBytes(scene, id, MAX_FRAMED_EVENT_BYTES);
  assert.deepEqual([scene.texts.length, scene.dropped], [2, []]);
});

test("each channel has its own unfinished event", () => {
  const [one, other] = [joiner(), joiner()];
  one.take("a", "one ");
  other.take("b", "other", true);
  one.take("a", "whole", true);
  assert.deepEqual([one.texts, other.texts, one.dropped, other.dropped], [["one whole"], ["other"], [], []]);
});

// --- a real track -----------------------------------------------------------------------------------------------------

/** Every message of the contract's writer for a track of 3 000 cues of 60 characters, as a reader gets them. */
async function trackEvents() {
  const writer = createWriter({ type: "material.sync", log: () => {} });
  writer.together(() => {
    writer.set("track", { language: "eng", clusters: 1, cut: false });
    for (let at = 0; at < 3_000; at += 1) writer.setRecord("cues", at, { cue: { start: at * 2, end: at * 2 + 1.5, text: `${at} `.padEnd(60, "text ") } });
  });
  const events = [];
  const reader = createReader({ type: "material.sync", subject: writer.id, log: () => {} });
  const readerEnd = { send: ({ type, subject, data }) => { setImmediate(() => { writer.receive(writerEnd, { type, subject, data }); }); }, close() {} };
  const writerEnd = { send: ({ type, subject, data }) => {
    const event = eventFrom(proxySource(PROXY_ID), type, structuredClone(data), { subject });
    events.push(event);
    setImmediate(() => { reader.receive(readerEnd, structuredClone(event)); });
  }, close() {} };
  writer.attach(writerEnd);
  reader.connected(readerEnd);
  await settled();
  assert.equal(reader.replica.getRowCount("cues"), 3_000);
  reader.close();
  writer.detach(writerEnd);
  return events;
}

/** The one message that holds the whole track. */
const wholeTrack = async () => (await trackEvents()).toSorted((one, other) => JSON.stringify(other).length - JSON.stringify(one).length)[0];

test("a track of 3 000 cues of 60 characters arrives as it was written", async () => {
  const written = await wholeTrack();
  const { take, texts, dropped } = joiner();
  const frames = eventFrames(written).map(readFrame);
  assert.ok(frames.length > 4, "it is longer than one message");
  for (const { flags, id, payload } of frames) take(id, payload, (flags & 1) === 1);
  assert.deepEqual(dropped, []);
  assert.deepEqual(texts.map((text) => JSON.parse(text)), [written]);
});

// --- the whole page ----------------------------------------------------------------------------------------------------

test("a seek is answered between two frames of a long store, which costs the page no answer, no connection and no line", async (t) => {
  const longest = await wholeTrack();
  const frames = eventFrames(longest);
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  await page.play({ currentTime: 100 });
  const before = page.lines.length;
  const control = page.network.open("control").at(-1);
  // A store of the file speaks up first, as a short message, before the page reads it.
  control.deliver(JSON.stringify(eventFrom(proxySource(PROXY_ID), "material.sync", [null, 2, [0, 0]], { subject: longest.subject })));
  for (const frame of frames.slice(0, 2)) control.deliver(frame);
  await settled();
  await page.seek(900);
  await settled();
  const waitsEnded = () => page.lines.slice(before).filter((line) => /^\[seek\] wait id=\S+ ended=adopted/.test(line)).length;
  assert.equal(waitsEnded(), 1, "the answer came before the last frame");
  for (const frame of frames.slice(2)) control.deliver(frame);
  await page.pass(1_000);
  await page.seek(1_500);
  await page.pass(1_000);
  assert.equal(waitsEnded(), 2, "a seek after the store is answered as well");
  assert.deepEqual(page.lines.slice(before).filter((line) => /^\[contract\]|^\[sync\] (replaced|refused)|connection lost|association ended/.test(line)), []);
  assert.equal(page.network.open("control").at(-1), control, "the control connection is the same");
});

test("a store of the file that speaks before the page reads any takes nothing from the facts of the viewing", async (t) => {
  const proxy = new ProxyProcess();
  const page = await ViewingPage.load(t, proxy);
  page.heights = [720, 480];
  await page.play({ currentTime: 100 });
  const before = page.lines.length;
  const control = page.network.open("control").at(-1);
  control.deliver(JSON.stringify(eventFrom(proxySource(PROXY_ID), "material.sync", [null, 2, [0, 0]], { subject: randomUUID() })));
  await page.pass(500);
  proxy.asksForHeight(480);
  await page.pass(1_000);
  assert.deepEqual(proxy.preparations.map(({ output }) => output), ["v/480"]);
  assert.deepEqual(page.lines.slice(before).filter((line) => /^\[contract\]|^\[sync\]/.test(line)), []);
});
