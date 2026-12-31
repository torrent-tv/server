/**
 * @file The registry of the page's events, `public/shared/events.js` (torrent-tv/meta#574, criterion 7): each event the page
 * dispatches or listens to has its name there, and no name is there for an event that nobody dispatches or nobody hears.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as events from "../public/shared/events.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BOUND = { timeout: 10_000 };
/** Heard by the tests alone: the moment at which the first frame of a wait was confirmed (`docs/layout.md`). */
const HEARD_BY_TESTS = ["PLAYER_EVENTS.FIRST_FRAME"];
/** The value of a question on `APP:SIGNAL`, and no event. */
const NO_EVENT = ["APP_EVENTS.PLAY_AWAITS_FORECAST"];

/** The constants of the registry that follow this text in the page's code, on the same line or on the next. */
function used(before) {
  const code = execFileSync("git", ["-C", ROOT, "grep", "-hE", "-A1", before, "--", "public"], { encoding: "utf8" });
  return [...new Set([...code.matchAll(new RegExp(`(?:${before})\\s*([A-Z_]+_EVENTS\\.[A-Z_]+)`, "g"))].map(([, constant]) => constant))].sort();
}
const dispatched = used("new CustomEvent[(]");
const heard = used("addEventListener[(]");
const registered = Object.entries(events).filter(([name]) => name.endsWith("_EVENTS"))
  .flatMap(([name, own]) => Object.keys(own).map((key) => `${name}.${key}`)).filter((constant) => !NO_EVENT.includes(constant)).sort();
const lackedBy = (list) => (constant) => !list.includes(constant);

test("each event the page dispatches or listens to has a name in the registry", BOUND, () => {
  assert.ok(dispatched.length > 40 && heard.length > 40, `the search finds the page's events: ${dispatched.length}, ${heard.length}`);
  assert.deepEqual([...new Set([...dispatched, ...heard])].filter(lackedBy(registered)), []);
  assert.equal(events.PLAYER_EVENTS.DECLARED_TRACKS, "PLAYER:DECLARED_TRACKS");
});

test("no two events of the registry have one name", () => {
  const names = registered.map((constant) => constant.split(".").reduce((value, key) => value[key], events));
  assert.equal(new Set(names).size, names.length);
});

test("each event of the registry is dispatched", BOUND, () => {
  assert.deepEqual(registered.filter(lackedBy(dispatched)), []);
});

test("each event of the registry is heard", BOUND, () => {
  assert.deepEqual(registered.filter(lackedBy([...heard, ...HEARD_BY_TESTS])), []);
});
