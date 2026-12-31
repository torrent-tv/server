import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APP_EVENTS, MEDIA_INFO_EVENTS, PLAYER_EVENTS } from "../public/shared/events.js";
import { onFact } from "./fixtures/page-facts.js";

const markup = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const styling = readFileSync(new URL("../public/components/player/player.css", import.meta.url), "utf8");
const buttonMarkup = () => markup.match(/<button\b[^>]*\bid="player__share"[^>]*>/u)?.[0] ?? "";
const base = "https://example.test/?magnet=synthetic%26encoded&fileIndex=2&type=tmdb&id=42&kind=tv&season=1&episode=3";
const replacement = "https://example.test/?magnet=another&fileIndex=0";

class Node extends EventTarget {
  hidden = false;
  dataset = {};
  children = [];
  style = {};
  attributes = new Map();
  classes = new Set();
  classList = {
    add: (...names) => names.forEach(name => this.classes.add(name)),
    remove: (...names) => names.forEach(name => this.classes.delete(name)),
    contains: name => this.classes.has(name),
    toggle: (name, value) => value ? this.classes.add(name) : this.classes.delete(name)
  };
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  getAttribute(name) { return this.attributes.get(name); }
  toggleAttribute(name, enabled) { if (enabled) this.setAttribute(name, ""); else this.removeAttribute(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  querySelectorAll() { return [...this.children]; }
  contains(child) { return child === this || this.children.some(node => node.contains(child)); }
  focus() { document.activeElement = this; }
  matches() { return this.popover === true; }
  showPopover() { this.popover = true; }
  hidePopover() { this.popover = false; }
  getBoundingClientRect() { return { width: 640, height: 360, right: 640, top: 300 }; }
}

class Video extends Node {
  currentTime = 0;
  paused = true;
  actions = [];
  play() { this.actions.push("play"); this.paused = false; return Promise.resolve(); }
  pause() { this.actions.push("pause"); this.paused = true; }
}

async function fixture(t, write = () => Promise.resolve()) {
  const calls = [];
  const warnings = [];
  const logs = [];
  const timers = [];
  const events = [];
  const nodes = new Map([["#player__video", new Video()]]);
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, new Node());
    return nodes.get(selector);
  };
  const button = node("#player__share");
  button.hidden = /\bhidden\b/u.test(buttonMarkup());
  button.setAttribute("aria-label", buttonMarkup().match(/aria-label="([^"]+)"/u)?.[1]);
  // The fake legacy menu detects any activation that would open a menu.
  const menu = node("#player__share-menu");
  const document = Object.assign(new EventTarget(), {
    readyState: "loading",
    querySelector: node,
    createElement: () => new Node()
  });
  const globals = {
    document,
    window: Object.assign(new EventTarget(), { devicePixelRatio: 1, innerWidth: 640, innerHeight: 360, setInterval: () => 1, clearInterval() {} }),
    HTMLVideoElement: Video,
    customElements: { whenDefined: () => new Promise(() => {}) },
    ResizeObserver: class { observe() {} },
    navigator: { clipboard: { writeText(url) { calls.push(url); return write(url); } } }
  };
  const saved = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.mock.method(globalThis, "setTimeout", (fn, delay) => { timers.push({ fn, delay }); return timers.length; });
  t.mock.method(globalThis, "clearTimeout", () => {});
  t.mock.method(console, "warn", (...args) => warnings.push(args.join(" ")));
  for (const level of ["log", "info", "debug"]) t.mock.method(console, level, (...args) => logs.push(args.join(" ")));
  const { Player } = await import("../public/components/player/player.js");
  new Player();
  for (const type of [APP_EVENTS.SIGNAL, PLAYER_EVENTS.REQUEST_SEEK]) {
    document.addEventListener(type, () => events.push(type));
  }
  onFact("state", () => events.push("state"));
  for (const type of ["mediaplayrequest", "mediapauserequest", "mediaseekrequest"]) {
    node("#player__controller").addEventListener(type, () => events.push(type));
  }
  const send = (type, detail) => document.dispatchEvent(new CustomEvent(type, { detail }));
  const share = url => send(PLAYER_EVENTS.SET_SHARE_LINK, { url });
  const click = () => button.dispatchEvent(new Event("click"));
  return { button, menu, video: node("#player__video"), calls, warnings, logs, timers, events, send, share, click };
}

test("share activation copies the current whole second once and retains identity on later clicks", { timeout: 1000 }, async t => {
  const { button, video, calls, events, share, click } = await fixture(t);
  share(base);
  assert.equal(button.hidden, false);
  video.currentTime = 42.9;
  click();
  assert.deepEqual(calls, [base + "&currentTime=42"], "activation itself writes the current link");
  video.currentTime = 81.1;
  video.paused = false;
  click();
  assert.deepEqual(calls, [base + "&currentTime=42", base + "&currentTime=81"]);
  assert.deepEqual(events, []);
  assert.deepEqual(video.actions, []);
  assert.equal(video.currentTime, 81.1);
  assert.equal(video.paused, false);
});

test("share activation omits unavailable and sub-second positions and includes the first whole second", { timeout: 1000 }, async t => {
  const { video, calls, share, click } = await fixture(t);
  share(base);
  for (const position of [0, 0.99, NaN, Infinity, -1, undefined]) {
    video.currentTime = position;
    click();
  }
  video.currentTime = 1;
  click();
  assert.deepEqual(calls, [base, base, base, base, base, base, base + "&currentTime=1"]);
});

test("a share URL without query parameters uses the first query separator", { timeout: 1000 }, async t => {
  const { video, calls, share, click } = await fixture(t);
  share("https://example.test/");
  video.currentTime = 9;
  click();
  assert.deepEqual(calls, ["https://example.test/?currentTime=9"]);
});

test("successful share activation has no menu, changed appearance, label or feedback timer", { timeout: 1000 }, async t => {
  const { button, menu, video, calls, logs, timers, share, click } = await fixture(t);
  share(base);
  const label = button.getAttribute("aria-label");
  const classes = new Set(button.classes);
  for (const position of [4, 5]) {
    video.currentTime = position;
    click();
    await Promise.resolve();
    assert.notEqual(menu.popover, true, "activation must not open a share menu");
    assert.deepEqual(button.classes, classes, "success must not change button classes");
    assert.equal(button.getAttribute("aria-label"), label);
    assert.deepEqual(timers, []);
  }
  assert.deepEqual(calls, [base + "&currentTime=4", base + "&currentTime=5"]);
  assert.match(logs.join("\n"), /cop(?:y|ied)/iu, "successful copy is logged");
  assert.doesNotMatch(logs.join("\n"), /https:\/\/example\.test|synthetic%26encoded|synthetic&encoded/u);
});

test("share is a native current-position button without menu choices or menu ARIA", () => {
  const button = buttonMarkup();
  assert.ok(button, "native share button");
  assert.match(button, /\btype="button"/u);
  assert.doesNotMatch(button, /\baria-(?:haspopup|expanded|controls)=/u);
  assert.match(button, /aria-label="[^"]*copy[^"]*(?:current|position|time|moment)[^"]*"/iu);
  assert.doesNotMatch(markup, /id="player__share-menu"|\bdata-share=/u);
});

test("share has no copied or menu styling and keeps ordinary button hover and focus styling", () => {
  assert.equal(styling.match(/\.player__button--copied|\.player__share-menu/u)?.[0], undefined, "obsolete copied/menu CSS");
  assert.match(styling, /\.player__button\s*\{[^}]*&:hover,\s*&:focus-visible\s*\{/u);
});

test("missing share source and source reset prevent stale copies while a replacement can be copied", { timeout: 1000 }, async t => {
  const { button, video, calls, send, share, click } = await fixture(t);
  assert.equal(button.hidden, true);
  click();
  assert.deepEqual(calls, []);
  for (const reset of [APP_EVENTS.RESET_TO_PICKER, MEDIA_INFO_EVENTS.SELECTED]) {
    share(base);
    video.currentTime = 54;
    send(reset, {});
    assert.equal(button.hidden, true);
    click();
    assert.deepEqual(calls, []);
  }
  for (const invalid of ["", undefined, 5]) {
    share(base);
    share(invalid);
    assert.equal(button.hidden, true);
    click();
    assert.deepEqual(calls, []);
  }
  share(replacement);
  assert.equal(button.hidden, false);
  video.currentTime = 7.7;
  click();
  assert.deepEqual(calls, [replacement + "&currentTime=7"]);
});

test("a rejected share write is logged and a later click still copies without copied feedback", { timeout: 1000 }, async t => {
  let reject = true;
  const { button, warnings, calls, timers, video, share, click } = await fixture(t,
    () => reject ? Promise.reject(new Error("clipboard permission denied")) : Promise.resolve());
  share(base);
  video.currentTime = 12;
  const label = button.getAttribute("aria-label");
  click();
  await Promise.resolve();
  assert.match(warnings.join("\n"), /clipboard permission denied/u);
  assert.equal(button.getAttribute("aria-label"), label);
  assert.equal(button.classList.contains("player__button--copied"), false);
  reject = false;
  video.currentTime = 13;
  click();
  await Promise.resolve();
  assert.deepEqual(calls, [base + "&currentTime=12", base + "&currentTime=13"]);
  assert.deepEqual(timers, []);
  assert.equal(button.hidden, false);
});

test("a pending clipboard write cannot change a replacement source's presentation when it completes", { timeout: 1000 }, async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { button, video, calls, timers, send, share, click } = await fixture(t, () => pending);
  share(base);
  video.currentTime = 6;
  click();
  assert.deepEqual(calls, [base + "&currentTime=6"]);
  send(APP_EVENTS.RESET_TO_PICKER, {});
  share(replacement);
  const label = button.getAttribute("aria-label");
  finish();
  await pending;
  assert.equal(button.hidden, false);
  assert.equal(button.getAttribute("aria-label"), label);
  assert.equal(button.classList.contains("player__button--copied"), false);
  assert.deepEqual(timers, []);
});

test("share activation keys remain native instead of reaching playback shortcuts", { timeout: 1000 }, async t => {
  const { button, calls, share } = await fixture(t);
  share(base);
  for (const type of ["keydown", "keyup"]) {
    for (const key of [" ", "Enter", "ArrowLeft", "m"]) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "key", { value: key });
      button.dispatchEvent(event);
      assert.equal(event.cancelBubble, key === " " || key === "Enter", `${type} ${JSON.stringify(key)}`);
      assert.equal(event.defaultPrevented, false, "native button activation remains available");
    }
  }
  assert.deepEqual(calls, [], "the key handler must not also copy directly");
});
