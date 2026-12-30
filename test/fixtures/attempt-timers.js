/**
 * @file Loaded before `server.js` in a child process of a test: a timer of about the time of one attempt to connect
 * (`CONNECT_TIMEOUT_MS`) runs when the test sends SIGUSR2, and not after that time. Every other timer is as it was.
 */

import { CONNECT_TIMEOUT_MS } from "../../public/domain/connect-deadline.js";

/** What an attempt may have spent before a timer for the rest of its time begins, on a loaded machine. */
const SPENT_MS = 15_000;
const { setTimeout: start, clearTimeout: stop } = globalThis;
const waiting = new Map();

globalThis.setTimeout = (act, ms, ...args) => {
  if (!(ms > CONNECT_TIMEOUT_MS - SPENT_MS && ms <= CONNECT_TIMEOUT_MS)) return start(act, ms, ...args);
  const timer = { unref: () => timer, ref: () => timer, hasRef: () => true, refresh: () => timer };
  waiting.set(timer, () => { act(...args); });
  return timer;
};
globalThis.clearTimeout = (timer) => { if (!waiting.delete(timer)) stop(timer); };

process.on("SIGUSR2", () => {
  const due = [...waiting.values()];
  waiting.clear();
  for (const act of due) act();
  console.log(`[test] ${due.length} attempt timer(s) ran`);
});
