/** @file Loaded before `server.js`: the handler of `GET /env.js` throws an error whose message names something internal. */

import { registerHooks } from "node:module";

registerHooks({
  load: (url, context, next) => (url.endsWith("/routes/env/get.js")
    ? { format: "module", shortCircuit: true,
      source: "export async function handleEnvGet() { throw new Error('no such column in /var/lib/internal.db'); }" }
    : next(url, context))
});
