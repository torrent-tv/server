/**
 * @file The proxy's side of the viewer's two stores, for the tests of the page (torrent-tv/meta#574, stage 3): a replica of
 * `viewer.sync` and a store of `viewing.sync`, both made by the contract's own `createReader` and `createWriter`. One object
 * is one process: a restarted proxy is a new object. It has the stores of the open file as well (stage 4), which a test makes
 * with `material-stores.js`. It keeps no torrent and opens no connection of its own.
 */

import assert from "node:assert/strict";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { eventFrom, proxySource } from "./contract-events.js";
import { namesOf } from "./material-stores.js";

const clone = (value) => JSON.parse(JSON.stringify(value));

export class ViewingProcess {
  /** Every seek that reached this process, in the order of arrival. */
  seeks = [];
  /** Every report that reached it, with the seek and the pause of that moment. */
  reports = [];
  /** Every soundtrack that reached it, in the order of arrival. */
  soundtracks = [];
  /** The viewer's facts at each answer it gave to a seek. */
  factsAtAnswers = [];
  /** What the first synchronization held, or null before it. */
  first = null;
  /** Whether a new seek is adopted as soon as it arrives. */
  answers;
  /** Whether its next facts are written in a form the contract refuses. */
  spoils = false;
  #writer;
  #reader;
  #onChange;
  /** The stores of the file that every connection is given, by their ids. */
  #stores = new Map();

  /**
   * @param {{ id?: string, answers?: boolean, now?: () => number, onChange?: (facts: string[]) => void }} [options]
   */
  constructor({ id = "fake-proxy", answers = true, now = Date.now, onChange = () => {} } = {}) {
    this.source = proxySource(id);
    this.answers = answers;
    this.#onChange = onChange;
    this.#writer = createWriter({ type: "viewing.sync", log: () => {}, now });
    this.#reader = createReader({
      type: "viewer.sync", log: () => {}, now,
      onChange: (facts) => { this.#changed(facts); },
      onSynchronized: () => { this.first ??= this.facts; }
    });
  }

  /** The viewer's facts as this process has them. */
  get facts() { return clone(this.#reader.replica?.getValues() ?? {}); }

  /** The seek it has, which a test needs before it can say anything about it. */
  get seek() {
    const { seek } = this.facts;
    assert.ok(seek, "the viewer's seek is in no store this process has");
    return seek;
  }

  /** The id of the viewer's store it reads. */
  get viewing() { return this.#reader.subject; }

  /** @param {{ send: (event: object) => void, close: () => void }} connection - The proxy's end of one control channel. */
  connected(connection) {
    const end = {
      send: ({ type, subject, data }) => {
        const event = eventFrom(this.source, type, data, { subject });
        connection.send(this.#stores.get(subject)?.sent(event) ?? this.#spoiled(event));
      },
      close: () => { connection.close(); }
    };
    this.#ends.set(connection, end);
    this.#reader.connected(end);
    this.#writer.attach(end);
    for (const store of this.#stores.values()) store.attach(end);
  }

  disconnected(connection) {
    const end = this.#ends.get(connection);
    if (!end) return;
    this.#ends.delete(connection);
    this.#reader.disconnected(end);
    this.#writer.detach(end);
    for (const store of this.#stores.values()) store.detach(end);
  }

  receive(connection, event) {
    const end = this.#ends.get(connection);
    if (!end) return;
    if (event.type.endsWith("viewer.sync")) this.#reader.receive(end, event);
    else if (event.type.endsWith("viewing.sync")) this.#writer.receive(end, event);
    else if (event.type.endsWith("material.sync")) this.#stores.get(event.subject)?.receive(end, event);
  }

  /** Answers a seek, the present one unless `id` names another. */
  answer({ id = this.seek.id, adopted = true, viewing = this.viewing } = {}) {
    this.factsAtAnswers.push(this.facts);
    this.#writer.together(() => {
      this.#writer.set("viewing", viewing);
      this.#writer.set("seekAnswer", { id, adopted, ...(!adopted && { reason: "failed" }) });
    });
  }

  /** Writes facts of its own beside the answers, as one change. The contract must take each. */
  write(facts) {
    this.#writer.together(() => {
      for (const [fact, value] of Object.entries(facts)) assert.equal(this.#writer.set(fact, value), true, `the contract takes ${fact}`);
    });
  }

  /**
   * Names these stores of the file, and none when there are none: `{ chapters, tracks: { 0: store } }`. Each is attached to
   * every connection before it is named; one that is named no longer goes on being written.
   */
  names(stores = {}) {
    for (const store of [stores.chapters, ...Object.values(stores.tracks ?? {})].filter(Boolean)) {
      this.#stores.set(store.id, store);
      for (const end of this.#ends.values()) store.attach(end);
    }
    this.write({ material: namesOf(stores) });
  }

  close() {
    for (const connection of [...this.#ends.keys()]) this.disconnected(connection);
  }

  #ends = new Map();

  #changed(facts) {
    const { seek, report, paused, soundtrack } = this.facts;
    if (facts.includes("soundtrack")) this.soundtracks.push(soundtrack);
    if (facts.includes("report")) this.reports.push({ ...report, seek, paused });
    if (facts.includes("seek")) {
      this.seeks.push(seek);
      if (this.answers) this.answer();
    }
    this.#onChange(facts);
  }

  #spoiled(event) {
    return this.spoils ? JSON.parse(JSON.stringify(event).replaceAll(String.raw`\"adopted\":true`, String.raw`\"adopted\":\"yes\"`)) : event;
  }
}
