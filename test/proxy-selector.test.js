/**
 * @file The page names a proxy by its id (torrent-tv/meta#538): the argument of
 * `onConnecting` and the console warning of a failed connection. The server's
 * answer carries no display name, so the chosen proxy here has none. The
 * WebRTC connection is replaced by one that cannot be made.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { ProxySelector } from "../public/components/proxy-selector/proxy-selector.js";

const BOUND = { timeout: 5_000 };

/** A chosen proxy as the server answers it now: an id and the base URL, no name. */
const chosenProxy = { id: "proxy-1", baseUrl: "http://192.168.1.7:9090", sameNetwork: false, holdsThisFilm: false };

/** The page's fetch: the first choice is the proxy above, the next one is none. */
function answerChoices(t) {
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () => {
    asked += 1;
    return { ok: true, json: async () => ({ chosen: asked === 1 ? chosenProxy : null, candidates: [], narrowedBy: "" }) };
  });
}

/** A peer connection that cannot be created, so every connect fails at once. */
function refuseConnections(t) {
  const original = globalThis.RTCPeerConnection;
  globalThis.RTCPeerConnection = class { constructor() { throw new Error("no connection in the test"); } };
  t.after(() => { globalThis.RTCPeerConnection = original; });
}

/** Run one selection that fails after the proxy was chosen; return what the page announced and warned. */
async function failedSelection(t) {
  answerChoices(t);
  refuseConnections(t);
  const warnings = [];
  t.mock.method(console, "warn", (...args) => { warnings.push(args.join(" ")); });
  const announced = [];
  await assert.rejects(new ProxySelector().chooseBestProxy({ onConnecting: (proxyId) => announced.push(proxyId) }), { code: "NO_PROXY_AVAILABLE" });
  return { announced, warnings };
}

test("onConnecting is called with the id of the chosen proxy", { ...BOUND, todo: "AC-6" }, async (t) => {
  const { announced } = await failedSelection(t);
  assert.deepEqual(announced, ["proxy-1"]);
});

test("the warning about a proxy that could not be connected to names it by its id", { ...BOUND, todo: "AC-6" }, async (t) => {
  const { warnings } = await failedSelection(t);
  const warning = warnings.find((line) => line.startsWith("[proxy-selector] could not connect to"));
  assert.ok(warning?.startsWith("[proxy-selector] could not connect to proxy-1;"), String(warning));
});
