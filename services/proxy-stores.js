/**
 * @file What each proxy says of itself, read from the proxy's store, and what this server says to it, written to a
 * store of its own (`openspec/specs/proxy-stores`).
 *
 * The proxy is the only writer of `proxy.sync`: its `state`, the `endpoint` it opened on its router and its `answers` to
 * the offers of the pages and its `verdicts` on the questions. This server process is the only writer of `server.sync`,
 * one store for each proxy: `leaving`, `offers`, the open offers of the pages that connect to it, and `questions`, the
 * files it is asked about. A proxy may be here on two tunnels at once, while it renews one: both carry the same two stores.
 *
 * ONE TUNNEL HAS ONE `proxy.sync`: its first event fixes the `subject`, and an event with another one ends the tunnel
 * before the replica sees it. A proxy that restarts opens another tunnel.
 *
 * A PAIR IS MADE ONLY WHEN A TUNNEL IS REGISTERED, so an id that a page invents makes none. It ends when the proxy has
 * no tunnel and no page has an open offer to it.
 *
 * A PAGE GETS AN ANSWER ONLY WHILE AN OPEN TUNNEL CARRIES THE STORE IT IS IN. The store outlives the last tunnel while a
 * page has an offer, and the process that wrote it may be gone.
 *
 * NOBODY KEEPS A COPY of what a proxy said: it is read here at each use. Every fact has been checked against the
 * contract by the replica; `endpoint` alone needs a check more, because a text of the right form may be no address.
 */

import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { MAX_OPEN, MAX_SIGNAL_BYTES } from "@torrent-tv/contract/bounds.js";
import { bytesOf } from "@torrent-tv/contract/envelope.js";
import { loggedProxyId, shortProxyId } from "../utils/proxy-id.js";
import { withFailureLogged } from "./websocket-messages.js";

/** What a question says of a file: all that a prediction of the heights reads. What else a page sent stays here. */
const QUESTION_FIELDS = ["width", "height", "fps", "bitrateKbps", "codec", "bitDepth", "sourceKey", "fileIndex"];
/** How long a question waits for its verdict. Chosen: the answer is arithmetic on the proxy, and a viewer waits for it. */
const QUESTION_MS = 2_000;

/** A question that was not asked. `isFull`: the proxy has as many open as it may have. */
const notAsked = (message, isFull = false) => Object.assign(new Error(message), { isAsked: false, isFull });

/**
 * Whether the server may use what a proxy names as its external address. `isIP` accepts an IPv6 zone (`%en0`), which
 * names an interface of one machine and never an address of the internet.
 *
 * @param {string | null} externalIp
 * @returns {boolean}
 */
const isUsable = (externalIp) => externalIp === null || (!externalIp.includes("%") && isIP(externalIp) !== 0);

/**
 * @typedef {{ externalIp: string | null, externalPort: number, protocol: "TCP" | "UDP" }} Endpoint
 */

/**
 * One tunnel as the stores see it: no function throws. `close` gives the reason `bad store` unless told another.
 *
 * @typedef {{ send: (event: { type: string, subject: string, data: unknown[] }) => void, close: (reason?: string) => void,
 *   isOpen: () => boolean }} StoreConnection
 */

/**
 * @param {{
 *   createReader: typeof import("@torrent-tv/contract/replica.js").createReader,
 *   createWriter: typeof import("@torrent-tv/contract/replica.js").createWriter,
 *   log: (line: string) => void,
 *   debug: (line: string) => void,
 *   now: () => number,
 *   onEndpoint: (proxyId: string, endpoint: Endpoint) => void,
 *   onCountChanged: () => void,
 *   pages: () => Pick<import("./page-stores.js").PageStores, "offersFor" | "offered" | "full" | "answered">
 * }} parts - `debug`: for the lines about the stores' own life, which say of no fault. `onEndpoint`: a proxy has written
 *   an address that can be used. `onCountChanged`: there are stores of another number of proxies. `pages`: the offers of
 *   the pages, and where the answers go.
 */
export function createProxyStores({ createReader, createWriter, log, debug, now, onEndpoint, onCountChanged, pages }) {
  /**
   * @typedef {object} Pair
   * @property {string} id - The proxy's.
   * @property {ReturnType<typeof createWriter>} writer
   * @property {ReturnType<typeof createReader>} reader
   * @property {Map<StoreConnection, string | null>} connections - The registered tunnels, each with the id of the proxy's
   *   store it carries; null before its first `proxy.sync`.
   * @property {{ store: string, endpoint: Endpoint } | null} accepted - The last address that can be used, with the
   *   proxy's store it stood in: another store is another process, whose address is checked anew.
   * @property {boolean} isRefusalLogged - A refused address of the newest connection has its line.
   * @property {boolean} isWriteDue - An offer has changed in this turn of the event loop.
   * @property {Map<string, { question: object, end: (settle: () => void) => void, resolve: (verdict: object | null) => void,
   *   reject: (error: Error) => void }>} questions - The open ones, by id.
   */
  /** @type {Map<string, Pair>} */
  const proxies = new Map();
  /** This process hands over to another one: a state of the process, the same for every proxy. */
  let isLeaving = false;

  function begin(proxyId) {
    // The library would catch an error too, and write its message as it is.
    const take = withFailureLogged({
      name: `[tunnel] ${loggedProxyId(proxyId)}`,
      handle: ({ facts }) => { changed(pair, facts); }
    });
    /** @type {Pair} */
    const pair = {
      id: proxyId, connections: new Map(), accepted: null, isRefusalLogged: false, isWriteDue: false, questions: new Map(),
      writer: createWriter({ type: "server.sync", log, now }),
      reader: createReader({ type: "proxy.sync", log, now, onChange: (facts) => { take({ type: "proxy.sync", facts }); } })
    };
    pair.writer.set("leaving", isLeaving);
    proxies.set(proxyId, pair);
    writeOffers(pair);
    onCountChanged();
    return pair;
  }

  function changed(pair, facts) {
    if (facts.includes("endpoint")) takeEndpoint(pair, pair.reader.replica.getValue("endpoint"));
    if (facts.includes("answers")) giveAnswers(pair);
    if (facts.includes("verdicts")) takeVerdicts(pair, pair.reader.replica.getValue("verdicts"));
  }

  const writeQuestions = ({ writer, questions }) =>
    writer.set("questions", Object.fromEntries([...questions].map(([id, { question }]) => [id, question])));

  function takeVerdicts({ questions }, verdicts) {
    for (const [id, { end, resolve }] of [...questions]) {
      if (Object.hasOwn(verdicts, id)) end(() => { resolve(verdicts[id]); });
    }
  }

  /** Put a question to the proxy; it ends by its verdict, with the proxy's last tunnel or after its time. */
  function ask(proxyId, mediaInfo) {
    const pair = proxies.get(proxyId);
    if (!pair || pair.connections.size === 0) return Promise.reject(notAsked("The proxy has no tunnel."));
    const { questions } = pair;
    if (questions.size >= MAX_OPEN) {
      log(`[sync] question refused proxy=${shortProxyId(proxyId)} open=${questions.size} limit=${MAX_OPEN}`);
      return Promise.reject(notAsked("The proxy has too many open questions.", true));
    }
    const question = Object.fromEntries(QUESTION_FIELDS.filter((name) => mediaInfo[name] !== undefined).map((name) => [name, mediaInfo[name]]));
    if (bytesOf(JSON.stringify(question)) > MAX_SIGNAL_BYTES) return Promise.reject(notAsked("The question is too large."));
    const id = randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers();
    let timer = null;
    const end = (settle) => {
      clearTimeout(timer);
      questions.delete(id);
      writeQuestions(pair);
      settle();
    };
    questions.set(id, { question, end, resolve, reject });
    if (!writeQuestions(pair)) {
      questions.delete(id);
      return Promise.reject(notAsked("The question could not be written."));
    }
    timer = setTimeout(() => {
      log(`[sync] question unanswered proxy=${shortProxyId(proxyId)} ms=${QUESTION_MS}`);
      end(() => { reject(new Error("The proxy did not answer in time.")); });
    }, QUESTION_MS);
    return promise;
  }

  /** Give the pages the answers that stand in the store read now, if an open tunnel carries it. */
  function giveAnswers({ id, connections, reader }) {
    const isCarried = [...connections].some(([connection, store]) => store === reader.subject && connection.isOpen());
    if (isCarried) pages().answered(id, reader.replica?.getValue("answers") ?? {});
  }

  /**
   * Write the open offers to this proxy as they are now. An offer without a place is refused: the ones that stand in the
   * store unchanged come first, then those that have changed, then the new ones, the oldest first.
   */
  function writeOffers(pair) {
    const open = pages().offersFor(pair.id);
    if (open.size === 0 && !pair.writer.store.hasValue("offers")) return;
    const held = pair.writer.store.getValue("offers") ?? {};
    const newness = ([id, offer]) => (Object.hasOwn(held, id) ? Number(!isDeepStrictEqual(held[id], offer)) : 2);
    const offers = [...open].sort((one, other) => newness(one) - newness(other));
    const refused = offers.splice(MAX_OPEN);
    // The writer refuses a value that the store has no room for.
    while (!pair.writer.set("offers", Object.fromEntries(offers)) && offers.length > 0) refused.unshift(offers.pop());
    pages().offered(pair.id, offers.map(([id]) => id));
    for (const [id] of refused) pages().full(pair.id, id, offers.length);
  }

  /** What the pages have changed in one turn of the event loop is one write. */
  function writeWhenRead(pair) {
    if (pair.isWriteDue) return;
    pair.isWriteDue = true;
    setImmediate(() => {
      pair.isWriteDue = false;
      if (proxies.get(pair.id) !== pair) return;
      writeOffers(pair);
      // The proxy may have answered an offer before: a page that opened another socket has made it again.
      giveAnswers(pair);
      dropWhenOver(pair);
    });
  }

  /** A refused address leaves the one accepted before it. The value is the proxy's own and stays out of the line. */
  function takeEndpoint(pair, endpoint) {
    if (isUsable(endpoint.externalIp)) {
      pair.accepted = { store: pair.reader.subject, endpoint };
      onEndpoint(pair.id, endpoint);
    } else if (!pair.isRefusalLogged) {
      pair.isRefusalLogged = true;
      log(`[reachability] ${loggedProxyId(pair.id)}: endpoint refused (externalIp)`);
    }
  }

  function dropWhenOver(pair) {
    if (pair.connections.size > 0 || pages().offersFor(pair.id).size > 0) return;
    proxies.delete(pair.id);
    const bytes = [pair.writer.store, pair.reader.replica]
      .reduce((sum, store) => sum + (store ? JSON.stringify(store.getMergeableContent()).length : 0), 0);
    pair.reader.close();
    debug(`[sync] store dropped proxy=${shortProxyId(pair.id)} bytes=${bytes}`);
    onCountChanged();
  }

  /** A registered tunnel is over for the stores, whether or not its close has arrived. */
  function closed(proxyId, connection) {
    const pair = proxies.get(proxyId);
    if (!pair?.connections.delete(connection)) return;
    pair.writer.detach(connection);
    pair.reader.disconnected(connection);
    if (pair.connections.size === 0) {
      for (const { end, reject } of [...pair.questions.values()]) end(() => { reject(new Error("The proxy's last tunnel closed.")); });
    }
    dropWhenOver(pair);
  }

  function setLeaving(value) {
    isLeaving = value;
    for (const { writer } of proxies.values()) writer.set("leaving", value);
  }

  return {
    /** A tunnel of this proxy is registered: from here on it carries both stores. */
    registered(proxyId, connection) {
      const pair = proxies.get(proxyId) ?? begin(proxyId);
      pair.connections.set(connection, null);
      pair.isRefusalLogged = false;
      pair.reader.connected(connection);
      pair.writer.attach(connection);
    },

    /**
     * An event of a store has arrived on a tunnel. One of a tunnel that is not registered does nothing, nor does one
     * behind a bad fact: the replica no longer knows its connection.
     *
     * @param {string} proxyId
     * @param {StoreConnection} connection
     * @param {{ source: string, type: string, subject: string, data: unknown[] }} event - Checked by the contract.
     */
    receive(proxyId, connection, event) {
      const pair = proxies.get(proxyId);
      if (!pair?.connections.has(connection)) return;
      if (event.type === "server.sync") {
        pair.writer.receive(connection, event);
        return;
      }
      const carried = pair.connections.get(connection);
      if (carried !== null && carried !== event.subject) {
        connection.close("another store");
        closed(proxyId, connection);
        return;
      }
      pair.connections.set(connection, event.subject);
      pair.reader.receive(connection, event);
      // The tunnel may have brought back the store that is read already: nothing in it changes, so nothing else says so.
      if (carried === null) giveAnswers(pair);
    },

    /** A registered tunnel has closed. */
    closed,

    /** A page has made, changed or taken back its offer to this proxy. One without stores gets the offers when it registers. */
    offersChanged(proxyId) {
      const pair = proxies.get(proxyId);
      if (pair) writeWhenRead(pair);
    },

    /** Of how many proxies there are stores. */
    count: () => proxies.size,

    /** How many questions are open, of all proxies. */
    questionCount: () => [...proxies.values()].reduce((sum, { questions }) => sum + questions.size, 0),

    /**
     * Ask a proxy whether it could sustain a file it is only told about.
     *
     * The description comes from the proxy that already probed the file, so nobody else adds the torrent, fetches a byte
     * or runs ffmpeg: the answer is arithmetic against that host's own startup benchmarks. That is what makes it
     * affordable to ask everyone.
     *
     * @param {string} proxyId
     * @param {object} mediaInfo - Only `QUESTION_FIELDS` of it go to the proxy.
     * @returns {Promise<{ copy: number[], transcode: number[] } | null>} The heights it could serve, or null when it
     *   cannot say. Rejects when it was not asked (`isAsked` false, `isFull` when it has too many open questions), when
     *   its last tunnel closes and when the time is over.
     */
    ask,

    /** What the proxy says now, or null before its first message and after a bad fact. */
    valuesOf: (proxyId) => proxies.get(proxyId)?.reader.replica?.getValues() ?? null,

    /** The id of the proxy's store that is read now, or null: a proxy that restarted has another one. */
    storeOf: (proxyId) => proxies.get(proxyId)?.reader.subject ?? null,

    /** The last address of the proxy's present store that can be used, or null. @returns {Endpoint | null} */
    acceptedEndpoint(proxyId) {
      const pair = proxies.get(proxyId);
      return pair?.accepted && pair.accepted.store === pair.reader.subject ? pair.accepted.endpoint : null;
    },

    /** This process hands over: every proxy opens a tunnel to the one that replaces it. */
    leave() { setLeaving(true); },

    /** This process serves, also when a hand-over has failed. */
    stay() { setLeaving(false); }
  };
}
