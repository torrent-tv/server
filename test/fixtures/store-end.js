/**
 * @file One side of a pair of stores between two sides, for the tests of the server and the page (torrent-tv/meta#574, stage 5):
 * the store this side writes and the replica of the other's, both made by the contract's own `createWriter` and `createReader`.
 * One object is one process, or one page, whatever number of connections it has. It opens no connection and starts nothing.
 */

import assert from "node:assert/strict";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { eventFrom, isEvent } from "./contract-events.js";

const clone = (value) => JSON.parse(JSON.stringify(value));
/** What the library puts before the JSON text of an object, and a stamp of its form. */
const JSON_MARK = "\uFFFD";
const STAMP = "0".repeat(16);
/** The library's number of the message that carries a change, and the last member of what such a message carries. */
const CHANGE = 3;
const CHANGE_MARK = 1;

/** Calls `change` with every object of facts, by their names, inside what an event of a store carries. */
function eachFacts(part, change) {
  if (part === null || typeof part !== "object") return;
  if (!Array.isArray(part) && Object.values(part).some(Array.isArray)) change(part);
  for (const inner of Object.values(part)) eachFacts(inner, change);
}

export class StoreEnd {
  /** The other side's facts at every change this side saw, in order. */
  seen = [];
  /** The other side's facts at the first synchronization, or null before it. */
  first = null;
  #writes;
  #reads;
  #waits;
  #writer;
  #reader;
  /** The open connections. */
  #connections = new Set();
  /** Facts that leave this side in a form its own writer would refuse, by name. */
  #forged = new Map();
  #onChange;

  /**
   * @param {{ source: string, writes: string, reads: string, waits?: boolean, now?: () => number, onChange?: (facts: string[]) => void }} options
   *   `writes` and `reads`: the types of the two stores; `waits`: this side gives its store to a connection only after the
   *   first event of the other's on it.
   */
  constructor({ source, writes, reads, waits = false, now = Date.now, onChange = () => {} }) {
    Object.assign(this, { source });
    this.#writes = writes;
    this.#reads = reads;
    this.#waits = waits;
    this.#onChange = onChange;
    this.#writer = createWriter({ type: writes, log: () => {}, now });
    this.#reader = createReader({
      type: reads, log: () => {}, now,
      onChange: (facts) => {
        this.seen.push(this.facts);
        this.#onChange(facts);
      },
      onSynchronized: () => { this.first ??= this.facts; }
    });
  }

  /** The other side's facts as this side has them. */
  get facts() { return clone(this.#reader.replica?.getValues() ?? {}); }

  /** Every value of one fact of the other side, in order, without repeats next to each other. */
  valuesOf(fact) {
    return this.seen.map((facts) => facts[fact]).filter((value, index, all) => index === 0 || JSON.stringify(value) !== JSON.stringify(all[index - 1]));
  }

  /** The bytes of the merge content of this side's own store and of its replica, each number counted as one digit: a hash has 1 to 10. */
  get storeBytes() {
    const asOneDigit = (_name, value) => (typeof value === "number" ? 0 : value);
    return [this.#writer.store, this.#reader.replica].map((store) => JSON.stringify(store.getMergeableContent(), asOneDigit).length);
  }

  /** This side's own value of a fact, or null. */
  own(fact) { return clone(this.#writer.store.getValue(fact) ?? null); }

  /**
   * @param {(text: string) => void} send
   * @param {() => void} close
   * @returns {object} What `receive` and `closed` are given for this connection.
   */
  opened(send, close) {
    const connection = { isGiven: false };
    connection.end = {
      send: ({ type, subject, data }) => { send(JSON.stringify(this.#asForged(eventFrom(this.source, type, data, { subject })))); },
      close
    };
    this.#connections.add(connection);
    this.#reader.connected(connection.end);
    if (!this.#waits) this.attaches(connection);
    return connection;
  }

  /** Give this side's own store to a connection. */
  attaches(connection) {
    if (connection.isGiven) return;
    connection.isGiven = true;
    this.#writer.attach(connection.end);
  }

  receive(connection, message) {
    if (!this.#connections.has(connection)) return;
    if (isEvent(message, this.#reads)) {
      // The stores know a type by its name without the prefix of the envelope.
      this.#reader.receive(connection.end, { ...message, type: this.#reads });
      this.attaches(connection);
    } else if (isEvent(message, this.#writes)) {
      this.#writer.receive(connection.end, { ...message, type: this.#writes });
    }
  }

  closed(connection) {
    if (!this.#connections.delete(connection)) return;
    this.#reader.disconnected(connection.end);
    this.#writer.detach(connection.end);
  }

  /** Use a `ws` client of `server.js`. One that is still connecting loses no message: the first may come together with the opening. */
  uses(client) {
    const start = () => {
      const connection = this.opened((text) => { if (client.readyState === 1) client.send(text); }, () => { client.close(); });
      client.on("message", (data) => { this.receive(connection, JSON.parse(String(data))); });
      client.on("close", () => { this.closed(connection); });
    };
    if (client.readyState === 0) client.once("open", start);
    else start();
    return client;
  }

  /** Writes facts of its own as one change. The contract must take each. */
  write(facts) {
    for (const fact of Object.keys(facts)) this.#forged.delete(fact);
    this.#put(facts);
  }

  /** Writes a fact whose value, or whose name with `as`, the contract does not allow: the message has it, this side's own store has `valid`. */
  forges(fact, valid, value, { as = fact } = {}) {
    this.#forged.set(fact, { value, as });
    this.#put({ [fact]: valid });
  }

  /** One message, already as text, that writes a fact no store of this type has. */
  foreignChange(fact = "not-a-fact") {
    return JSON.stringify(eventFrom(this.source, this.#writes, [null, CHANGE, [[{}], [{ [fact]: [1, STAMP] }], CHANGE_MARK]], { subject: this.#writer.id }));
  }

  #put(facts) {
    this.#writer.together(() => {
      for (const [fact, value] of Object.entries(facts)) assert.equal(this.#writer.set(fact, value), true, `the contract takes ${fact}`);
    });
  }

  #asForged(event) {
    if (this.#forged.size === 0) return event;
    const changed = clone(event);
    eachFacts(changed.data, (facts) => {
      for (const [fact, { value, as }] of this.#forged) {
        if (!Array.isArray(facts[fact])) continue;
        const [, ...stamp] = facts[fact];
        delete facts[fact];
        facts[as] = [value !== null && typeof value === "object" ? JSON_MARK + JSON.stringify(value) : value, ...stamp];
      }
    });
    return changed;
  }
}
