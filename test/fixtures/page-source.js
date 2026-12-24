/** @file The page's members for the tests that run some of its methods cut out of its text. */

/**
 * A class body cut from the page, with every private member it names and does not declare added as the page declares it.
 *
 * @param {string} source - The text of the page's component.
 * @param {string} body - Text that holds one `return class {`.
 * @returns {string}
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
  return body.replace("return class {", () => `return class {\n${added.join("\n")}`);
}

/** A field or a method of the page, whole; null when the page has none of that name. */
function declarationOf(source, name) {
  const at = new RegExp(`^  (?:async |get |set )?${name}(?: = |;|\\()`, "m").exec(source);
  if (at === null) return null;
  const line = source.slice(at.index, source.indexOf("\n", at.index));
  if (line.endsWith(";")) return line;
  const end = /^ {2}[\])}]+;?$/m.exec(source.slice(at.index));
  return source.slice(at.index, at.index + end.index + end[0].length);
}
