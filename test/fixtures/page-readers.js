/**
 * @file The page of `viewing-page.js` with the components that show its facts (torrent-tv/meta#574, stage 7): the production
 * playlist, metadata component, tab title and system media controls beside the production `Loading` and `TorrentTV`. The document
 * keeps the elements of the playlist, and the server's metadata answers are the test's. No socket, no torrent and no real media.
 */

import { readFileSync } from "node:fs";
import { ProxyProcess } from "./viewing-network.js";
import { settled, ViewingPage } from "./viewing-page.js";

let pages = 0;

/** As much of an element as the playlist draws and reads. */
class Element extends EventTarget {
  dataset = {};
  children = [];
  parent = null;
  open = false;
  hidden = false;
  #attributes = new Map();
  #text = "";
  constructor(name) { super(); this.localName = name; }
  get textContent() { return this.#text; }
  set textContent(text) { this.#text = String(text); this.children = []; }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  setAttribute(name, value) { this.#attributes.set(name, String(value)); }
  removeAttribute(name) { this.#attributes.delete(name); }
  getAttribute(name) { return this.#attributes.get(name) ?? null; }
  hasAttribute(name) { return this.#attributes.has(name); }
  toggleAttribute(name, isOn = !this.#attributes.has(name)) { if (isOn) this.setAttribute(name, ""); else this.removeAttribute(name); }
  focus() {}
  matches(selector) {
    if (selector === "button[data-file-index]") return this.localName === "button" && "fileIndex" in this.dataset;
    return selector.replace(/^:is\((.*)\)$/, "$1").split(", ").includes(this.localName);
  }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  *#below() { for (const child of this.children) { yield child; yield* child.#below(); } }
  querySelectorAll(selector) { return [...this.#below()].filter((element) => element.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}
class Button extends Element {}

/** An element for `document.createElement`, which the playlist can take for a button. */
const elementOf = (name) => (name === "button" ? new Button(name) : new Element(name));

/**
 * The mark the stylesheet fills a row by. `aria-current` says which file plays; the stylesheet tells which of the two it goes by.
 */
const MARK = /&\[([\w-]+)[^\]]*\] \{\s*background-color/.exec(
  readFileSync(new URL("../../public/components/playlist/playlist.css", import.meta.url), "utf8"))[1];
const marked = (rows, attribute) => rows.filter((row) => row.hasAttribute(attribute)).map(({ dataset }) => Number(dataset.fileIndex));

/** The browser's side of the system media controls: its handlers, the pictures it has, and every title it was given, null for none. */
function systemControls() {
  return { titles: [], artwork: [], playbackState: "none", handlers: new Map(),
    set metadata(metadata) {
      this.titles.push(metadata?.title ?? null);
      this.artwork = metadata?.artwork.map(({ src }) => src) ?? [];
    },
    setActionHandler(action, handler) { this.handlers.set(action, handler); } };
}

export class ReadersPage {
  /** The metadata questions the server has not answered, as `{ path, body, answer(body) }`. */
  questions = [];
  /** Each list of files whose names the playlist asked for. */
  wanted = [];
  list = new Element("ul");
  system = systemControls();

  /**
   * @param {import("node:test").TestContext} t
   * @param {{ process?: ProxyProcess }} [options] - and those of `ViewingPage.load`
   */
  static async load(t, { process = new ProxyProcess(), ...options } = {}) {
    const page = new ReadersPage();
    page.process = process;
    page.viewing = await ViewingPage.load(t, process, { ...options, readers: async () => {
      page.#install(t);
      await page.#begin(["playlist/playlist", "media-session/media-session", "media-info/media-info", "media-info/page-title"]);
    } });
    document.addEventListener("MEDIA_INFO:WANT_FILES", ({ detail }) => { page.wanted.push(detail.fileIndexes); });
    await settled();
    return page;
  }

  async #begin(components) {
    pages += 1;
    for (const component of components) await import(`../../public/components/${component}.js?readers=${pages}`);
  }

  /** The playlist, the system's controls and the tab's title begin anew, with nothing drawn yet. */
  async reload() {
    this.list = new Element("ul");
    this.system = systemControls();
    await this.#begin(["playlist/playlist", "media-session/media-session", "media-info/page-title"]);
    await settled();
  }

  #install(t) {
    const { questions } = this;
    const { querySelector, createElement } = document;
    document.querySelector = (selector) => (selector === "#playlist" ? this.list : querySelector(selector));
    document.createElement = (name) => (["track", "audio", "video"].includes(name) ? createElement(name) : elementOf(name));
    const ask = globalThis.fetch;
    const values = { Element, HTMLElement: Element, HTMLButtonElement: Button, MediaMetadata: class { constructor(fields) { Object.assign(this, fields); } },
      fetch: (url, options) => {
        if (!String(url).startsWith("/api/metadata/")) return ask(url, options);
        const { promise, resolve } = Promise.withResolvers();
        questions.push({ path: String(url), body: JSON.parse(options.body), answer: (body) => { resolve(Response.json(body)); } });
        return promise;
      } };
    const saved = Object.keys(values).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
    for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    Object.defineProperty(navigator, "mediaSession", { get: () => this.system, configurable: true });
    t.after(() => {
      delete navigator.mediaSession;
      for (const [name, descriptor] of saved) {
        if (name === "fetch") continue;
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    });
  }

  get #rows() { return this.list.querySelectorAll("button[data-file-index]"); }

  /** What the viewer, a screen reader, the browser's tab and the system's controls are shown of the facts. */
  get shown() {
    const { handlers, titles } = this.system;
    return {
      rows: this.#rows.map(({ textContent }) => textContent),
      groups: this.list.querySelectorAll("summary, h2").map(({ textContent }) => textContent),
      current: marked(this.#rows, "aria-current"),
      highlighted: marked(this.#rows, MARK),
      tab: document.title,
      system: titles.at(-1) === "Torrent TV" ? null : titles.at(-1) ?? null,
      neighbours: ["previoustrack", "nexttrack"].map((action) => Boolean(handlers.get(action)))
    };
  }

  /** The viewer clicks the row of a file. */
  click(fileIndex) {
    const row = this.#rows.find(({ dataset }) => dataset.fileIndex === String(fileIndex));
    const event = new Event("click");
    Object.defineProperty(event, "target", { value: row });
    this.list.dispatchEvent(event);
  }

  /** Answers every metadata question of a kind that waits, and lets the answer arrive. */
  async answer(path, body) {
    for (const question of this.questions.splice(0)) {
      if (question.path.endsWith(path)) question.answer(typeof body === "function" ? body(question.body) : body);
      else this.questions.push(question);
    }
    await settled();
  }
}
