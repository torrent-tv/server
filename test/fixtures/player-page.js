/** @file The production player, and the state machine when a test asks for it, over a fake document that keeps its elements. */

import { LOADING_EVENTS } from "../../public/shared/events.js";
import { setFacts } from "./page-facts.js";

let pages = 0;

class Node extends EventTarget {
  hidden = false;
  dataset = {};
  style = {};
  children = [];
  textContent = "";
  #attributes = new Map();
  #classes = new Set();
  classList = { add: (...names) => { for (const name of names) this.#classes.add(name); },
    remove: (...names) => { for (const name of names) this.#classes.delete(name); }, contains: (name) => this.#classes.has(name),
    toggle: (name, isOn) => { if (isOn) this.#classes.add(name); else this.#classes.delete(name); } };
  setAttribute(name, value) { this.#attributes.set(name, String(value)); }
  removeAttribute(name) { this.#attributes.delete(name); }
  getAttribute(name) { return this.#attributes.get(name) ?? null; }
  hasAttribute(name) { return this.#attributes.has(name); }
  toggleAttribute(name, isOn) { if (isOn) this.setAttribute(name, ""); else this.removeAttribute(name); }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains(node) { return node === this; }
  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  focus() {}
  matches() { return false; }
  getBoundingClientRect() { return { width: 1280, height: 720 }; }
}

class Video extends Node {
  paused = true;
  plays = 0;
  currentTime = 0;
  readyState = 4;
  textTracks = Object.assign(new EventTarget(), { length: 0 });
  buffered = { length: 0 };
  async play() {
    this.plays += 1;
    this.paused = false;
  }
  pause() { this.paused = true; }
  requestVideoFrameCallback() { return 1; }
  cancelVideoFrameCallback() {}
  load() {}
}

/**
 * @param {import("node:test").TestContext} t
 * @param {(() => void) | null} [before] - What happens on the page before the player is there.
 * @param {{ withMachine?: boolean }} [options]
 */
export async function playerPage(t, before = null, { withMachine = false } = {}) {
  const video = new Video();
  const nodes = new Map([["#player__video", video]]);
  // As `index.html` has them before the player is there.
  for (const selector of ["#player", "#player__buffering", "#player__playlist-toggle"]) nodes.set(selector, Object.assign(new Node(), { hidden: true }));
  const node = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, new Node());
    return nodes.get(selector);
  };
  const document = Object.assign(new EventTarget(), { readyState: "complete", querySelector: node, querySelectorAll: () => [],
    createElement: () => new Node(), documentElement: new Node() });
  const window = Object.assign(new EventTarget(), { devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720,
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} });
  const values = { document, window, HTMLVideoElement: Video, ResizeObserver: class { observe() {} },
    customElements: { whenDefined: () => new Promise(() => {}) }, getComputedStyle: () => ({ fontSize: "16px" }) };
  const saved = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  for (const level of ["debug", "log", "info"]) t.mock.method(console, level, () => {});
  before?.();
  pages += 1;
  await import(`../../public/components/player/player.js?page=${pages}`);
  if (withMachine) await import(`../../public/components/torrent-tv/torrent-tv.js?player=${pages}`);
  return {
    node, video,
    /** The page chooses a file to open. */
    choose(fileIndex) {
      setFacts({ chosenFile: fileIndex });
      document.dispatchEvent(new CustomEvent(LOADING_EVENTS.FILE_CHOSEN, { detail: { fileIndex, startedAt: 0 } }));
    },
    /** The viewer presses a control of the player. */
    request(type) {
      const event = new CustomEvent(type, { detail: undefined, cancelable: true });
      event.composedPath = () => [node("#player__play")];
      node("#player__controller").dispatchEvent(event);
    }
  };
}
