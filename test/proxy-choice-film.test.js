/**
 * @file Every question the page asks about a proxy names the film in hand
 * (torrent-tv/meta#588). The methods of the page that ask run here cut out of
 * its text; the session, the selector and the trace are fakes.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { withPageMembers } from "./fixtures/page-source.js";

const BOUND = { timeout: 5_000 };
const FILM = "a".repeat(40);
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");

function method(name) {
  const match = new RegExp(`^  (async )?${name}\\(`, "m").exec(source);
  assert.ok(match, name);
  return source.slice(match.index, source.indexOf("\n  }\n", match.index) + 4);
}

const PAGE = `return class {
  #session = { current: { sourceType: "torrent", infoHashHex: env.film } };
  #proxySelector = env.selector;
  #proxy = null; #transport = null; #restrictProxiesTo = null; #transportAcquisition = null;
  #logEvt() {} #throwIfCancelled() {} #throwIfAbandoned() {} async #ensureLocalNetworkPermission() {}
  #adoptProxy(proxy) { return proxy; }
  ${["#connectTransport", "#useProxyThatHoldsTheFilm"].map(method).join("\n")}
  connect() {
    const record = { listeners: new Set(), announced: null, controller: new AbortController() };
    this.#transportAcquisition = record;
    return this.#connectTransport(record);
  }
  leaveFor() {
    this.#proxy = { proxyId: "in-hand", close() {} };
    return this.#useProxyThatHoldsTheFilm();
  }
}`;

function pageWith(selector) {
  const scope = {
    env: { film: FILM, selector },
    waitTrace: { contextForOperation: () => null, open: () => () => {} }
  };
  const Page = new Function(...Object.keys(scope), withPageMembers(source, PAGE))(...Object.values(scope));
  return new Page();
}

test("both attempts to connect ask for a proxy for the film in hand", { ...BOUND }, async () => {
  const asked = [];
  const page = pageWith({
    chooseBestProxy: async ({ infoHash }) => {
      asked.push(infoHash);
      if (asked.length === 1) throw new Error("no public path");
      return { close() {} };
    }
  });
  await page.connect();
  assert.deepEqual(asked, [FILM, FILM]);
});

test("the question whether to leave the proxy in hand names the film", { ...BOUND }, async () => {
  const asked = [];
  const page = pageWith({ betterProxyIdFor: async (about) => { asked.push(about); return ""; } });
  await page.leaveFor();
  assert.deepEqual(asked, [{ infoHash: FILM, onlyIds: null, current: "in-hand" }]);
});
