/**
 * @file Loaded before `server.js` by `server-process.js`: the server listens on
 * a port the system gives it at that moment, and prints it. A port found free
 * before the server listens can be taken by the server of another test file.
 */

import { subscribe } from "node:diagnostics_channel";
import { registerHooks } from "node:module";

registerHooks({
  resolve: (specifier, context, next) => specifier === "get-port" && context.parentURL?.endsWith("/server.js")
    ? { url: "data:text/javascript,export default async () => 0", format: "module", shortCircuit: true }
    : next(specifier, context)
});

subscribe("tracing:net.server.listen:asyncEnd", ({ server }) => {
  console.log(`[test] listening on port ${server.address().port}`);
});
