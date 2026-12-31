/** @file The page's members for the tests that run some of its methods cut out of its text. */
import { factsOfCutText } from "./page-facts.js";

/** Where the cut text finds what the page's component imports. */
const IMPORTED = Symbol.for("torrent-tv.test.page-facts");
globalThis[IMPORTED] = factsOfCutText;

/**
 * A class body cut from the page, with every private member it names and does not declare added as the page declares it.
 *
 * @param {string} source - The text of the page's component.
 * @param {string} body - Text that holds one `return class {`.
 * @returns {string} The text; the facts it names are those of the `document` of its scope.
 */
export function withPageMembers(source, body) {
  const added = [];
  for (;;) {
    const text = `${body}\n${added.join("\n")}`;
    const missing = [...new Set([...text.matchAll(/this\.(#\w+)/g)].map(([, name]) => name))]
      .filter(name => !new RegExp(`(?<!\\.)${name}\\s*(?:=(?!=)|;|\\()`).test(text))
      .map(name => declarationOf(source, name)).filter(Boolean);
    if (missing.length === 0) break;
    added.push(...missing);
  }
  // A field may be built from another: they stand in the page's order.
  added.sort((a, b) => source.indexOf(a) - source.indexOf(b));
  const facts = added.some(text => text.includes("pageFacts("))
    ? `const pageFacts = () => globalThis[Symbol.for(${JSON.stringify(IMPORTED.description)})](document);\n` : "";
  return facts + body.replace("return class {", () => `return class {\n${added.join("\n")}`);
}

/** A field or a method of the page, whole; null when the page has none of that name. */
function declarationOf(source, name) {
  const at = new RegExp(`^  (?:async |get |set )?${name}(?: = |;|\\()`, "m").exec(source);
  if (at === null) return null;
  const line = source.slice(at.index, source.indexOf("\n", at.index));
  if (line.endsWith(";") || /\{.*\}$/.test(line)) return line;
  const end = /^ {2}[\])}]+;?$/m.exec(source.slice(at.index));
  return source.slice(at.index, at.index + end.index + end[0].length);
}
