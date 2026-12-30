/**
 * @file The page's side of the stores of the open file (torrent-tv/meta#574, stage 4): `material-replicas.js` over the contract's
 * own reader, with the connections of a test and what the page was told. A test moves the clock. No socket, no timer and no torrent.
 */

import assert from "node:assert/strict";
import { createReader } from "@torrent-tv/contract/replica.js";
import { eventFrom, proxySource } from "./contract-events.js";
import { namesOf } from "./material-stores.js";

const module = await import("../../public/domain/material-replicas.js").catch((missing) => ({ missing }));

const VIEWER = "/viewers/viewer-1";
const PROXY = proxySource("fake-proxy");
const DAY = Date.UTC(2026, 11, 25);

/** Lets every delivery arrive; a synchronization is several messages in turn, each in a task of its own. */
export async function settled() {
  for (let turn = 0; turn < 24; turn += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

export class FileStoresPage {
  lines = [];
  /** Each snapshot of the chapters the page was told, null for none. */
  told = [];
  /** The number of each track the page was told of, in order. */
  tracks = [];
  /** Each reader that was made: `{ subject, closed }`. */
  readers = [];

  /** The time the page reads, in ms; a test moves it. */
  clock = DAY;

  /** @param {import("node:test").TestContext} t */
  constructor(t) {
    assert.equal(module.missing, undefined, `public/domain/material-replicas.js does not load: ${module.missing?.message}`);
    this.replicas = module.createMaterialReplicas({
      createReader: (options) => this.#reader(options),
      log: (line) => { this.lines.push(line); },
      now: this.now,
      onChapters: (snapshot) => { this.told.push(structuredClone(snapshot)); },
      onTrack: (trackIndex) => { this.tracks.push(Number(trackIndex)); }
    });
    t.after(() => { for (const link of this.#links) link.lose(); });
  }

  #links = [];

  now = () => this.clock;

  #reader(options) {
    const reader = createReader(options);
    const made = { subject: options.subject, closed: 0 };
    this.readers.push(made);
    return {
      get replica() { return reader.replica; },
      get subject() { return reader.subject; },
      get synchronized() { return reader.synchronized; },
      connected: (connection) => { reader.connected(connection); },
      receive: (connection, event) => { reader.receive(connection, event); },
      disconnected: (connection) => { reader.disconnected(connection); },
      close: () => { made.closed += 1; reader.close(); }
    };
  }

  /** How often the page has closed the reader of this store. */
  closedOf(store) { return this.readers.filter(({ subject }) => subject === store.id).reduce((sum, { closed }) => sum + closed, 0); }

  /** The chapters shown now as `[state, titles]`, or null when none were told or the file is closed. */
  get chapters() {
    const shown = this.told.at(-1) ?? null;
    return shown && [shown.state, shown.sections.map(({ title }) => title)];
  }

  /** The lines of a track as `[start, end, text]`, in the order of the film. */
  linesOf(trackIndex) {
    const lines = this.replicas.linesOf(trackIndex)?.lines ?? [];
    return lines.map(({ start, end, text }) => [start, end, text]).sort(([a, , one], [b, , other]) => a - b || one.localeCompare(other));
  }

  /**
   * One control channel over which nothing moves until the test says so: the proxy takes one question of the page or one event
   * of a store in each turn, and answers a question from the store as it is then. What either side sends is `delay` turns on its
   * way. With `beside` the page does not play over it.
   */
  connectByTurns({ beside = false, delay = 0 } = {}) {
    let isUp = true;
    let turns = 0;
    let overlaps = 0;
    const stores = new Map();
    /** What is on its way, the oldest first, each with the turn at which it arrives. */
    const up = [];
    const down = [];
    /** What the proxy has still to take, the oldest first: `{ question }` of the page, or `{ event }` of a store. */
    const queue = [];
    /** What the store that is being asked sends in answer, or null outside a turn. */
    let answers = null;
    const connection = {
      send: ({ type, subject, data }) => { up.push({ at: turns + delay, question: structuredClone({ type, subject, data }) }); },
      close: () => {},
      messagesWaiting: async () => false
    };
    const proxyEnd = {
      send: ({ type, subject, data }) => {
        const event = stores.get(subject).sent({ ...eventFrom(PROXY, type, structuredClone(data), { subject }), type });
        if (answers) answers.push(event);
        else queue.push({ event });
      },
      close: () => {}
    };
    /** The library's number of a question: 1 asks for the hashes of a store, 4 and above for what differs. */
    const kindOf = ({ data: [, message] }) => (message === 1 ? "hashes" : message >= 4 ? "difference" : null);
    const arrive = () => {
      while (up.length > 0 && up[0].at <= turns) {
        const { question } = up.shift();
        const alike = (waiting) => waiting.question?.subject === question.subject && kindOf(waiting.question) === kindOf(question);
        if (kindOf(question) && queue.some(alike)) overlaps += 1;
        queue.push({ question });
      }
    };
    const link = {
      connection,
      names: async (named) => {
        for (const store of [named.chapters, ...Object.values(named.tracks ?? {})].filter(Boolean)) {
          if (stores.has(store.id)) continue;
          stores.set(store.id, store);
          store.attach(proxyEnd);
        }
        this.replicas.named(connection, namesOf(named), !beside);
        await settled();
      },
      get isIdle() { return up.length === 0 && queue.length === 0 && down.length === 0; },
      /** How often a question reached the proxy while one of its kind for the same store was still waiting there. */
      get overlaps() { return overlaps; },
      turn: async () => {
        arrive();
        const next = queue.shift();
        let delivered = next?.event ? [next.event] : [];
        if (next?.question) {
          const { type, subject, data } = next.question;
          answers = [];
          stores.get(subject)?.receive(proxyEnd, eventFrom(VIEWER, type, data, { subject }));
          await settled();
          delivered = answers;
          answers = null;
        }
        for (const event of delivered) down.push({ at: turns + delay, event });
        while (down.length > 0 && down[0].at <= turns) this.replicas.receive(connection, down.shift().event);
        turns += 1;
        await settled();
      },
      /** Turns until the link has nothing left to carry. */
      drain: async () => {
        await settled();
        while (!link.isIdle) await link.turn();
      },
      lose: () => {
        if (!isUp) return;
        isUp = false;
        up.length = 0;
        queue.length = 0;
        down.length = 0;
        for (const store of stores.values()) store.detach(proxyEnd);
        this.replicas.disconnected(connection);
      }
    };
    this.#links.push(link);
    return link;
  }

  /**
   * One control channel to a proxy. With `beside` the page does not play over it until `use`; with `replaces` it takes the
   * place of the channel that ended in the connection in use, of which the page is told by the names alone.
   */
  connect({ beside = false, replaces = false } = {}) {
    let isUp = true;
    let isInUse = !beside;
    /** Every store of the proxy by its id. It is attached for as long as the channel lives, named or not. */
    const stores = new Map();
    const connection = {
      sent: [], closes: 0,
      send: ({ type, subject, data }) => {
        const event = structuredClone({ type, subject, data });
        connection.sent.push(event);
        setImmediate(() => { if (isUp) stores.get(subject)?.receive(proxyEnd, eventFrom(VIEWER, type, event.data, { subject })); });
      },
      close: () => { connection.closes += 1; },
      messagesWaiting: async () => false
    };
    const proxyEnd = {
      send: ({ type, subject, data }) => {
        const event = stores.get(subject).sent({ ...eventFrom(PROXY, type, structuredClone(data), { subject }), type });
        setImmediate(() => { if (isUp) this.replicas.receive(connection, event); });
      },
      close: () => {}
    };
    const link = {
      connection,
      /** The proxy names these stores, `{ chapters, tracks: { 0: store } }`, having attached each before. */
      names: async (named) => {
        for (const store of [named.chapters, ...Object.values(named.tracks ?? {})].filter(Boolean)) {
          if (!stores.has(store.id)) store.attach(proxyEnd);
          stores.set(store.id, store);
        }
        this.replicas.named(connection, namesOf(named), isInUse);
        await settled();
      },
      /** The page plays over this connection from now on. */
      use: async () => {
        isInUse = true;
        this.replicas.use(connection);
        await settled();
      },
      lose: () => {
        if (!isUp) return;
        isUp = false;
        for (const store of stores.values()) store.detach(proxyEnd);
        this.replicas.disconnected(connection);
      }
    };
    this.#links.push(link);
    if (!beside && !replaces) this.replicas.use(connection);
    return link;
  }
}

/** The page with a file open whose proxy names these stores. */
export async function reading(t, named) {
  const page = new FileStoresPage(t);
  const link = page.connect();
  await link.names(named);
  return { page, link };
}
