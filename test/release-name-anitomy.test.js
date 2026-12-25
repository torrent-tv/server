/**
 * @file A name `anitomy` throws on is read from the other evidence: it fails no
 * request (`anitomy` 0.0.35, names that begin with `&` or `+` and one more
 * character). No request leaves this machine: every provider here is a
 * function.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { parse as parseAnime } from "anitomy";
import { parseReleaseName } from "../services/metadata/release-name.js";
import { AniListProvider } from "../services/metadata/AniListProvider.js";
import { MetadataCache } from "../services/metadata/MetadataCache.js";
import { MetadataRegistry } from "../services/metadata/MetadataRegistry.js";
import { MetadataService } from "../services/metadata/MetadataService.js";
import { SharedFetches } from "../services/metadata/SharedFetches.js";
import { TmdbProvider } from "../services/metadata/TmdbProvider.js";
import { handleApiMetadataIdentifyPost } from "../routes/api/metadata/identify/post.js";

/** A server whose TMDB finds nothing and whose AniList answers with `synonyms`. */
function server(synonyms = []) {
  const service = new MetadataService({
    source: { search: async () => ({ results: [], totalPages: 1 }) },
    cache: new MetadataCache({ budgetBytes: 1 << 20, maxEntryBytes: 1 << 16 }),
    fetches: new SharedFetches({ waiterLimit: 64 })
  });
  const media = [{ id: 1, title: { romaji: "Alpha One" }, synonyms, format: "TV", episodes: 1, startDate: { year: 2001 } }];
  const anilist = new AniListProvider({
    gate: { run: (task) => task(), pause() {} },
    fetch: async () => Response.json({ data: { Page: { pageInfo: { hasNextPage: false }, media } } })
  });
  return new MetadataRegistry({ providers: [new TmdbProvider(service), anilist] });
}

async function ask(metadata, names) {
  const reply = { raw: { once() {} }, code(status) { reply.status = status; return reply; }, send(payload) { reply.body = payload; return reply; } };
  await handleApiMetadataIdentifyPost({ body: { names, kindHint: null, language: "en-US" }, id: "r" }, reply, { metadata });
  return reply;
}

test("an identify request with a file anitomy throws on is answered", async () => {
  const reply = await ask(server(), ["&a.mkv", "Moana.2016.mkv"]);
  assert.equal(reply.status, undefined);
  assert.equal(reply.body.status, "not-found");
  assert.equal(reply.body.releaseEvidence.length, 2);
  assert.deepEqual(reply.body.releaseEvidence[1], parseReleaseName("Moana.2016.mkv"));
});

test("an AniList title anitomy throws on does not fail the request", async () => {
  const reply = await ask(server(["&a"]), ["Drifters"]);
  assert.equal(reply.status, undefined);
  assert.equal(reply.body.status, "not-found");
});

test("a name anitomy throws on is read from the other evidence", () => {
  const read = parseReleaseName("&a.2001.1080p.mkv");
  assert.deepEqual(read.years, { from: 2001, to: 2001 });
  assert.equal(read.release.normalized.resolution, "1080p");
  assert.equal(read.release.sources.anitomy, undefined);
  assert.deepEqual(parseReleaseName("+b").release.sources.anitomy?.title, undefined);
});

test("anitomy's error is logged once, without the name", async (t) => {
  let message;
  try {
    parseAnime("&a");
  } catch (error) {
    message = error.message;
  }
  // An instance of its own: it has logged nothing yet.
  const fresh = await import("../services/metadata/release-name.js?once");
  const lines = [];
  for (const method of ["log", "info", "warn", "error"]) {
    t.mock.method(console, method, (...args) => lines.push(args.map((arg) => String(arg?.message ?? arg)).join(" ")));
  }
  for (const name of ["&a.mkv", "&a.mkv", "+b"]) fresh.parseReleaseName(name);
  assert.equal(lines.filter((line) => line.includes(message)).length, 1, lines.join("\n"));
  assert.ok(lines.every((line) => !line.includes("&a")), lines.join("\n"));
});

test("an error of the server's own reading still shows", (t) => {
  const split = String.prototype.split;
  t.mock.method(String.prototype, "split", function (...args) {
    if (this.includes("Boomzqx")) throw new Error("reading failed");
    return split.apply(this, args);
  });
  assert.throws(() => parseReleaseName("Boomzqx Film 2001"), /reading failed/u);
});
