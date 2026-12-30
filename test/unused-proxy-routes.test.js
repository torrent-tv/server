/**
 * @file Two routes that nothing calls are gone (torrent-tv/meta#574, AC 5.5; `proxy-pool`, "A proxy record and the proxy answers
 * carry no name"): the list of the proxies and their registration over HTTP. `server.js` runs as a child process with one proxy
 * on 127.0.0.1; the proxy is its stores alone, with no torrent.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { startSignalling } from "./fixtures/signalling-wire.js";

const BOUND = { timeout: 30_000 };

test("the list of the proxies and their registration are answered 404, and the connected proxy stays in the health answer as it was", { ...BOUND }, async (t) => {
  const wire = await startSignalling(t);
  const site = `http://127.0.0.1:${wire.port}/api/proxy-clients`;
  const clients = async () => (await (await fetch(`${site}/health`)).json()).clients;
  await wire.tunnel({ id: "proxy-1", uses() {} });
  await wire.until(async () => (await clients()).length === 1, "the proxy in the health answer");
  const before = await clients();
  assert.deepEqual(before.map(({ id }) => id), ["proxy-1"]);

  const register = (id) => fetch(`${site}/register`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, name: "Kitchen", baseUrl: "http://192.0.2.9:3000" })
  });
  const statuses = [(await fetch(site)).status, (await register("proxy-1")).status, (await register("proxy-2")).status];
  assert.deepEqual(statuses, [404, 404, 404]);
  assert.deepEqual(await clients(), before);
});
