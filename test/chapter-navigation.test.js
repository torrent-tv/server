import test from "node:test";
import assert from "node:assert/strict";
import {
  chapterTree,
  currentSectionId,
  formatChapterTime,
  navigableSections,
  playbackSectionIntervals,
  sectionLabel
} from "../public/domain/chapter-navigation.js";
import { MEDIA_INFO_EVENTS } from "../public/shared/events.js";
import * as before from "./fixtures/page-before-linear.js";
import { assertTimeInProportion } from "./fixtures/page-time-ratio.js";
import { seeded } from "./fixtures/seeded-input.js";

const sections = [
  { id: "late", startSeconds: 65, order: 2 },
  { id: "first", startSeconds: 0, order: 0 },
  { id: "invalid", startSeconds: Number.NaN },
  { id: "middle", startSeconds: 30, order: 1 }
];

test("chapter navigation filters invalid entries and sorts by media time", () => {
  assert.deepEqual(navigableSections(sections).map(({ id }) => id), ["first", "middle", "late"]);
});

test("chapter tree follows declared parents and leaves flat or orphaned chapters at the root", () => {
  const tree = chapterTree([
    { id: "child-b", parentId: "parent", startSeconds: 20, order: 3 },
    { id: "flat", startSeconds: 12, order: 2 },
    { id: "parent", startSeconds: 0, order: 0 },
    { id: "orphan", parentId: "missing", startSeconds: 30, order: 4 },
    { id: "child-a", parentId: "parent", startSeconds: 5, order: 1 }
  ]);

  assert.deepEqual(tree.map(({ section, children }) => [section.id, children.map(({ section: child }) => child.id)]), [
    ["parent", ["child-a", "child-b"]], ["flat", []], ["orphan", []]
  ]);
});

test("current chapter follows the last start at or before playback time", () => {
  const ordered = navigableSections(sections);
  assert.equal(currentSectionId(ordered, 0, 100), "first");
  assert.equal(currentSectionId(ordered, 30, 100), "middle");
  assert.equal(currentSectionId(ordered, 90, 100), "late");
  assert.equal(currentSectionId(ordered, -1, 100), null);
  assert.equal(currentSectionId(ordered, Number.NaN, 100), null);
  assert.equal(currentSectionId(ordered, 30, Number.NaN), null);
});

test("chapter intervals keep declared gaps and clip overlaps to the next sibling", () => {
  const source = [
    { id: "first", startSeconds: 0, endSeconds: 20, order: 0 },
    { id: "second", startSeconds: 10, endSeconds: 12, order: 1 },
    { id: "third", startSeconds: 15, order: 2 }
  ];
  const intervals = playbackSectionIntervals(source, 30);
  assert.deepEqual(intervals.map(({ id, startSeconds, endSeconds }) => [id, startSeconds, endSeconds]), [
    ["first", 0, 10], ["second", 10, 12], ["third", 15, 30]
  ]);
  assert.equal(currentSectionId(source, 13, 30), null);
  assert.equal(currentSectionId(source, 15, 30), "third");
});

test("chapter intervals respect a declared parent end and keep short final sections", () => {
  const source = [
    { id: "parent", startSeconds: 0, endSeconds: 20, order: 0 },
    { id: "child-a", parentId: "parent", startSeconds: 5, displayEndSeconds: 100, order: 1 },
    { id: "child-b", parentId: "parent", startSeconds: 10, displayEndSeconds: 100, order: 2 },
    { id: "post", startSeconds: 29.5, endSeconds: 30, type: "post-credits", order: 3 }
  ];
  const intervals = playbackSectionIntervals(source, 30);
  assert.deepEqual(intervals.map(({ id, startSeconds, endSeconds }) => [id, startSeconds, endSeconds]), [
    ["parent", 0, 20], ["child-a", 5, 10], ["child-b", 10, 20], ["post", 29.5, 30]
  ]);
  assert.equal(currentSectionId(source, 4, 30), "parent");
  assert.equal(currentSectionId(source, 5, 30), "child-a");
  assert.equal(currentSectionId(source, 10, 30), "child-b");
  assert.equal(sectionLabel(source[3]), "Post-credits: Untitled chapter");
});

test("nested intervals stop at the parent's inferred display end", () => {
  const source = [
    { id: "parent", startSeconds: 0, displayEndSeconds: 12, order: 0 },
    { id: "child", parentId: "parent", startSeconds: 5, displayEndSeconds: 20, order: 1 },
    { id: "next", startSeconds: 12, displayEndSeconds: 30, order: 2 }
  ];

  assert.deepEqual(
    playbackSectionIntervals(source, 30).map(({ id, startSeconds, endSeconds }) => [id, startSeconds, endSeconds]),
    [["parent", 0, 12], ["child", 5, 12], ["next", 12, 30]]
  );
  assert.equal(currentSectionId(source, 12, 30), "next");
});

test("invalid intervals are omitted and unknown duration produces no timeline cues", () => {
  const source = [
    { id: "bad", startSeconds: 4, endSeconds: 3, displayEndSeconds: 9 },
    { id: "outside", startSeconds: 15, endSeconds: 20 }
  ];
  assert.deepEqual(playbackSectionIntervals(source, 10), []);
  assert.deepEqual(playbackSectionIntervals(source, Infinity), []);
});

test("chapter time uses a compact media timestamp", () => {
  assert.equal(formatChapterTime(83), "1:23");
  assert.equal(formatChapterTime(3723), "1:02:03");
  assert.equal(formatChapterTime(Number.NaN), "–:––");
});

// The work on the stated chapters stays in proportion to their number (torrent-tv/meta#584).

// Later than every generated start, and before the end, so that sections with no sibling after them cover it.
const DURATION = 1e9;
const NOW = DURATION - 1;

test("the intervals of sections with as many parents are made in time proportional to them", async () => {
  await assertTimeInProportion({
    n: 1500,
    prepare: (n) => {
      const source = Array.from({ length: n }, (_value, index) =>
        ({ id: `s${index}`, parentId: `p${index}`, startSeconds: index }));
      return () => playbackSectionIntervals(source, DURATION);
    }
  });
});

/** One chain: each section under the one before it, all covering `NOW`. */
const chain = (length) => Array.from({ length }, (_value, index) =>
  ({ id: `c${index}`, parentId: `c${index - 1}`, startSeconds: index / 1000, order: index }));

/** @param {(n: number) => object[]} sectionsOf */
const currentSectionInProportion = (sectionsOf) => assertTimeInProportion({
  n: 250,
  prepare: (n) => {
    const source = sectionsOf(n);
    return () => currentSectionId(source, NOW, DURATION);
  }
});

test("the current section of one long parent chain is found in time proportional to it", async () => {
  await currentSectionInProportion(chain);
});

test("the current section of one long cycle of parents is found in time proportional to it", async () => {
  await currentSectionInProportion((n) => {
    const ring = chain(n);
    ring[0].parentId = `c${n - 1}`;
    return ring;
  });
});

test("the current section among many sections of one id is found in time proportional to them", async () => {
  await currentSectionInProportion((n) => {
    const linked = chain(n / 2);
    linked[0].parentId = "same";
    const repeated = Array.from({ length: n / 2 }, (_value, index) =>
      ({ id: "same", parentId: `gone${index}`, startSeconds: (n + index) / 1000, order: n + index }));
    return [...linked, ...repeated];
  });
});

test("the current chapter of a cycle of parents is the deepest, and among equal depths the latest", () => {
  const ring = [
    { id: "a", parentId: "c", startSeconds: 0 },
    { id: "b", parentId: "a", startSeconds: 1 },
    { id: "c", parentId: "b", startSeconds: 2 }
  ];
  assert.equal(currentSectionId(ring, 50, 100), "c");
  assert.equal(currentSectionId([...ring, { id: "below", parentId: "c", startSeconds: 0.5 }], 50, 100), "below");
});

test("generated chapters give the intervals and the current chapter they gave before", () => {
  const random = seeded(584_008);
  for (let round = 0; round < 20_000; round += 1) {
    const ids = 1 + random.int(7);
    const idOf = () => `s${random.int(ids)}`;
    const source = random.list(10, (index) => ({
      id: random.chance(0.05) ? undefined : idOf(),
      parentId: random.pick([idOf(), idOf(), idOf(), "missing", undefined, null]),
      startSeconds: random.pick([random.int(10), random.int(10), index, -1, Number.NaN]),
      endSeconds: random.pick([null, undefined, undefined, random.int(12), Number.NaN]),
      displayEndSeconds: random.pick([null, undefined, random.int(12)]),
      order: random.pick([undefined, index, random.int(3)])
    }));
    const at = random.int(10) + 0.5;
    const said = JSON.stringify({ source, at });
    assert.deepEqual(playbackSectionIntervals(source, 10), before.playbackSectionIntervals(source, 10), said);
    assert.equal(currentSectionId(source, at, 10), before.currentSectionId(source, at, 10), said);
  }
});

/** As much of an element as the chapter panel touches when it draws. */
class PanelElement {
  dataset = {};
  children = [];
  attributes = new Map();
  constructor(name) { this.localName = name; }
  append(...children) { for (const child of children) this.children.push(child); }
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

/** Draws the panel for these sections and returns, for each nested list, its id and what its button says it controls. */
async function drawnLists(source) {
  const root = new PanelElement("ul");
  const page = Object.assign(new EventTarget(), {
    readyState: "complete",
    querySelector: () => root,
    createElement: (name) => new PanelElement(name),
    createElementNS: (_namespace, name) => new PanelElement(name)
  });
  // The module makes its own panel on the document it is first imported under.
  globalThis.document = Object.assign(new EventTarget(), { readyState: "complete", querySelector: () => new PanelElement("ul") });
  const { Chapters } = await import("../public/components/chapters/chapters.js");
  globalThis.document = page;
  new Chapters();
  page.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.CHAPTERS,
    { detail: { sourceKey: "source", fileIndex: 0, generation: 1, sections: source, state: "ready", complete: true } }));

  const lists = [];
  const unread = [root];
  while (unread.length > 0) {
    const element = unread.pop();
    for (const child of element.children) unread.push(child);
    const list = element.children.find((child) => child.localName === "ul");
    const button = element.children.find((child) => child.localName === "button" && child.attributes.has("aria-controls"));
    if (element.localName === "li" && list) {
      lists.push({ parent: element.children[0].dataset.chapterId, id: list.id, controls: button?.attributes.get("aria-controls") });
    }
  }
  return lists;
}

test("each button of the chapter panel names the list of its own subchapters", async () => {
  const lists = await drawnLists([
    { id: "a", startSeconds: 0 },
    { id: "a1", parentId: "a", startSeconds: 1 },
    { id: "a11", parentId: "a1", startSeconds: 2 },
    { id: "a2", parentId: "a", startSeconds: 3 },
    { id: "a21", parentId: "a2", startSeconds: 4 },
    { id: "b", startSeconds: 5 },
    { id: "b1", parentId: "b", startSeconds: 6 }
  ]);
  assert.deepEqual(lists.map(({ parent }) => parent).sort(), ["a", "a1", "a2", "b"]);
  for (const list of lists) assert.equal(list.controls, list.id);
  assert.equal(new Set(lists.map(({ id }) => id)).size, lists.length);
});

test("the ids of the panel's lists for one chain of chapters take a length proportional to it", async () => {
  const idLengthOf = async (levels) => {
    const lists = await drawnLists(chain(levels));
    assert.equal(lists.length, levels - 1);
    assert.equal(new Set(lists.map(({ id }) => id)).size, lists.length, "the ids are distinct");
    for (const list of lists) assert.equal(list.controls, list.id);
    return lists.reduce((length, { id }) => length + id.length, 0);
  };
  // 1,600 levels: the panel recurses once for each, and Node's stack ends between 2,000 and 4,000 (design.md, the sweep).
  const small = await idLengthOf(100);
  const large = await idLengthOf(1600);
  assert.ok(large < 64 * small, `the ids of 1600 levels hold ${large} characters and of 100 levels ${small}`);
});

test("a repeated id in a cycle, under a section below that cycle, counts the steps up to itself", () => {
  // The later "p" is the one the parents lead through; the earlier one hangs under "d", two steps above itself.
  // "p" is met first, so "d" joins the cycle at its third member.
  const source = [
    { id: "root", startSeconds: 0, endSeconds: 0.1 },
    { id: "p", parentId: "d", startSeconds: 0.5 },
    { id: "d", parentId: "r", startSeconds: 0.55, endSeconds: 0.4 },
    { id: "s", parentId: "root", startSeconds: 0.6 },
    { id: "p", parentId: "q", startSeconds: 1, endSeconds: 2 },
    { id: "q", parentId: "r", startSeconds: 1, endSeconds: 2 },
    { id: "r", parentId: "p", startSeconds: 1, endSeconds: 2 }
  ];
  assert.equal(currentSectionId(source, 10, 100), "p");
});

test("a repeated id under the sibling of its own section counts the steps through that sibling", () => {
  // The later "a" has a section below it; the earlier one hangs under "b", which stands beside the later one.
  const source = [
    { id: "t", startSeconds: 0, endSeconds: 0.1 },
    { id: "root", startSeconds: 0, endSeconds: 0.1 },
    { id: "a", parentId: "b", startSeconds: 0.5 },
    { id: "s", parentId: "root", startSeconds: 0.55 },
    { id: "b", parentId: "t", startSeconds: 0.6, endSeconds: 0.4 },
    { id: "a", parentId: "t", startSeconds: 1, endSeconds: 2 },
    { id: "a1", parentId: "a", startSeconds: 1, endSeconds: 2 }
  ];
  assert.equal(currentSectionId(source, 10, 100), "a");
});
