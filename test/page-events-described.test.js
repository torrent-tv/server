/**
 * @file The page's events in the contract (torrent-tv/meta#574, criterion 7 and 2.1): each `CustomEvent` the page dispatches is a
 * message of `asyncapi.json` whose `name` is the event's and whose `data` describes its `detail`, and what the events carried on the
 * whole page passes that check. Waits for the version of `@torrent-tv/contract` that describes them. No socket and no torrent.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as events from "../public/shared/events.js";
import { ReadersPage } from "./fixtures/page-readers.js";
import { problemAnswer } from "./fixtures/problems.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BOUND = { timeout: 20_000 };
const contract = JSON.parse(readFileSync(new URL(import.meta.resolve("@torrent-tv/contract/asyncapi.json")), "utf8"));
/** The key of a page event in the document: a key holds no colon. */
const keyOf = (name) => name.replace(":", ".");
const isDescribed = (name) => contract.components.messages[keyOf(name)]?.name === name;

/** The constants of the page's code whose events are dispatched, as `PLAYER_EVENTS.READY`. */
const dispatched = () => [...new Set(execFileSync("git", ["-C", ROOT, "grep", "-hoE", "new CustomEvent\\([A-Z_]+_EVENTS\\.[A-Z_]+", "--", "public"],
  { encoding: "utf8" }).trim().split("\n").map((found) => found.replace("new CustomEvent(", "")))].sort();
const nameOf = (constant) => constant.split(".").reduce((value, key) => value?.[key], events);

test("each event the page dispatches is described in the contract", BOUND, () => {
  const found = dispatched().filter((constant) => nameOf(constant));
  assert.ok(found.length > 40, `the search finds the page's events: ${found.length}`);
  assert.deepEqual(found.filter((constant) => !isDescribed(nameOf(constant))), []);
});

test("what the page's events carry while a film opens, another file is chosen, one fails and the viewer leaves is as described", BOUND, async (t) => {
  const { validateEvent } = await import("@torrent-tv/contract/validators-inside.js");
  const page = await ReadersPage.load(t);
  const seen = new Set();
  const wrong = new Set();
  const own = new Set(dispatched().map(nameOf));
  const { dispatchEvent } = document;
  document.dispatchEvent = (event) => {
    if (own.has(event.type)) {
      seen.add(event.type);
      const error = validateEvent(keyOf(event.type), { type: event.type, data: event.detail });
      if (error) wrong.add(`${event.type}: ${error.path} ${error.keyword}`);
    }
    return dispatchEvent.call(document, event);
  };
  await page.viewing.open({ fileIndex: null });
  await page.viewing.until(() => page.viewing.state === "CHOOSING_FILE", "the list of files");
  page.click(2);
  await page.viewing.until(() => page.viewing.state === "ADVANCING", "the film plays");
  page.process.answerWith(/^POST \/api\/playback-plan$/, () => problemAnswer(500, null, { detail: "the plan failed" }));
  page.click(3);
  await page.viewing.until(() => page.viewing.state === "ERROR", "the failure", 120_000);
  await page.viewing.leave();
  assert.ok(seen.size > 15, `the page dispatched its events: ${[...seen]}`);
  assert.deepEqual([...wrong], []);
});
