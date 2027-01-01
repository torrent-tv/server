/**
 * @file The stores of an open file as a proxy writes them, its chapters or the lines of one subtitle track, for the tests of the
 * page (torrent-tv/meta#574, stage 4). Made by the contract's own `createWriter`; nothing is read from a film.
 */

import assert from "node:assert/strict";
import { createWriter } from "@torrent-tv/contract/replica.js";

const WITHDRAWN = { withdrawn: true };

export class MaterialStore {
  /** Whether its next facts are sent in a form the contract refuses. */
  spoils = false;
  #writer;

  /** @param {{ now?: () => number }} [options] */
  constructor({ now = Date.now } = {}) { this.#writer = createWriter({ type: "material.sync", log: () => {}, now }); }

  get id() { return this.#writer.id; }

  /** Native immutable cue cell version of the exact accepted record. */
  stampOf(row) { return this.#writer.store.getMergeableContent()[0][0].cues[0][row][0].cue[1]; }

  /**
   * Writes these facts as one change. `chapters` and `cues` are records by their keys, null for one that is taken back. The
   * contract must take each.
   *
   * @param {{ state?: object, track?: object, chapters?: Record<string, object | null>, cues?: Record<string, object | null> }} facts
   */
  write({ state, track, chapters = {}, cues = {} }) {
    this.#writer.together(() => {
      for (const [fact, value] of Object.entries({ state, track })) {
        if (value !== undefined) assert.equal(this.#writer.set(fact, value), true, `the contract takes ${fact}`);
      }
      for (const [table, cell, records] of [["chapters", "chapter", chapters], ["cues", "cue", cues]]) {
        for (const [key, value] of Object.entries(records)) {
          assert.equal(this.#writer.setRecord(table, key, { [cell]: value ?? WITHDRAWN }), true, `the contract takes ${table}/${key}`);
        }
      }
    });
    return this;
  }

  attach(connection) { this.#writer.attach(connection); }
  detach(connection) { this.#writer.detach(connection); }
  receive(connection, event) { this.#writer.receive(connection, event); }

  /** The event as this store sends it: a boolean of its facts is a text once it spoils. */
  sent(event) {
    if (!this.spoils) return event;
    return JSON.parse(JSON.stringify(event).replaceAll(String.raw`\"complete\":true`, String.raw`\"complete\":\"yes\"`)
      .replaceAll(String.raw`\"cut\":false`, String.raw`\"cut\":\"no\"`));
  }
}

/** One chapter as the store has it. */
export const chapter = (title, startSeconds, more = {}) =>
  ({ id: `at-${startSeconds}`, order: startSeconds, startSeconds, type: "chapter", title, ...more });

/** One line of a track, 2 s long unless `end` says otherwise. */
export const line = (start, text, end = start + 2) => ({ start, end, text });

const byKey = (records) => Object.fromEntries(records.map((record, key) => [key, record]));

/** A store of chapters in this state, with these chapters. */
export const chaptersStore = (state, chapters = [], options = {}) =>
  new MaterialStore(options).write({ state: { state, complete: state !== "pending" && state !== "error" }, chapters: byKey(chapters) });

/** A store of a track that has read this many clusters, with these lines. */
export const trackStore = (clusters, lines = [], options = {}) =>
  new MaterialStore(options).write({ track: { clusters, cut: false }, cues: byKey(lines) });

/** The names of these stores, as `material` of the proxy's store has them. */
export const namesOf = ({ chapters, tracks = {} }) =>
  ({ ...(chapters && { chapters: chapters.id }), tracks: Object.fromEntries(Object.entries(tracks).map(([track, { id }]) => [track, id])) });
