/** @file As much of the document as the chapter panel touches when it draws and is clicked, and what it has drawn. */

export class PanelElement {
  dataset = {};
  children = [];
  attributes = new Map();
  textContent = "";
  listeners = [];
  constructor(name) { this.localName = name; }
  append(...children) { for (const child of children) this.children.push(child); }
  replaceChildren() { this.children = []; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, listener) { this.listeners.push({ type, listener }); }
  closest(selector) { return selector === "button[data-chapter-id]" && this.localName === "button" && this.dataset.chapterId ? this : null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

/** What the panel says: the titles of its chapters from top to bottom, or its one message. */
export function panelTexts(root) {
  return root.children.flatMap((element) => {
    if (element.className === "chapters__message" || element.className === "chapters__title") return [element.textContent];
    return panelTexts(element);
  });
}

/**
 * The viewer clicks the chapter of this title, as far as the panel has a button for it.
 *
 * @returns {boolean} Whether there was one.
 */
export function clickChapter(root, title) {
  const buttonIn = (element) => (element.localName === "button" && element.children.some((child) => child.textContent === title)
    ? element : element.children.map(buttonIn).find(Boolean));
  const target = buttonIn(root);
  if (!target) return false;
  const names = ["Element", "HTMLButtonElement"];
  const saved = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const name of names) Object.defineProperty(globalThis, name, { value: PanelElement, configurable: true });
  try {
    for (const { type, listener } of root.listeners) if (type === "click") listener({ target });
  } finally {
    names.forEach((name, at) => {
      if (saved[at]) Object.defineProperty(globalThis, name, saved[at]);
      else delete globalThis[name];
    });
  }
  return true;
}
