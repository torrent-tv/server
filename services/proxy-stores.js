/**
 * @file What each proxy says of itself, read from the proxy's store, and what this server says to it, written to a
 * store of its own (`openspec/specs/proxy-stores`).
 *
 * The proxy is the only writer of `proxy.sync`: its `state` and the `endpoint` it opened on its router. This server
 * process is the only writer of `server.sync`, one store for each proxy: `leaving`. A proxy may be here on two tunnels at
 * once, while it renews one: both carry the same two stores.
 *
 * ONE TUNNEL HAS ONE `proxy.sync`: its first event fixes the `subject`, and an event with another one ends the tunnel
 * before the replica sees it. A proxy that restarts opens another tunnel.
 *
 * A PAIR IS MADE ONLY WHEN A TUNNEL IS REGISTERED, so an id that a page invents makes none. It ends with the proxy's
 * last tunnel.
 *
 * NOBODY KEEPS A COPY of what a proxy said: it is read here at each use. Every fact has been checked against the
 * contract by the replica; `endpoint` alone needs a check more, because a text of the right form may be no address.
 */

import { isIP } from "node:net";
import { logText } from "@torrent-tv/contract/envelope.js";
import { loggedProxyId } from "../utils/proxy-id.js";

/** How much of an id a line of the stores holds. */
const LOGGED_ID_LENGTH = 8;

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
 * One tunnel as the stores see it: neither function throws. `close` gives the reason `bad store` unless told another.
 *
 * @typedef {{ send: (event: { type: string, subject: string, data: unknown[] }) => void, close: (reason?: string) => void }} StoreConnection
 */

/**
 * @param {{
 *   createReader: typeof import("@torrent-tv/contract/replica.js").createReader,
 *   createWriter: typeof import("@torrent-tv/contract/replica.js").createWriter,
 *   log: (line: string) => void,
 *   debug: (line: string) => void,
 *   now: () => number,
 *   onEndpoint: (proxyId: string, endpoint: Endpoint) => void
 * }} parts - `debug`: for the lines about the stores' own life, which say of no fault. `onEndpoint`: a proxy has written an address that can be used.
 */
export function createProxyStores({ createReader, createWriter, log, debug, now, onEndpoint }) {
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
   */
  /** @type {Map<string, Pair>} */
  const proxies = new Map();
  /** This process hands over to another one: a state of the process, the same for every proxy. */
  let isLeaving = false;

  function begin(proxyId) {
    /** @type {Pair} */
    const pair = {
      id: proxyId, connections: new Map(), accepted: null, isRefusalLogged: false,
      writer: createWriter({ type: "server.sync", log, now }),
      reader: createReader({ type: "proxy.sync", log, now, onChange: (facts) => { changed(pair, facts); } })
    };
    pair.writer.set("leaving", isLeaving);
    proxies.set(proxyId, pair);
    return pair;
  }

  function changed(pair, facts) {
    if (facts.includes("endpoint")) takeEndpoint(pair, pair.reader.replica.getValue("endpoint"));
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
    if (pair.connections.size > 0) return;
    proxies.delete(pair.id);
    const bytes = [pair.writer.store, pair.reader.replica]
      .reduce((sum, store) => sum + (store ? JSON.stringify(store.getMergeableContent()).length : 0), 0);
    pair.reader.close();
    debug(`[sync] store dropped proxy=${logText(pair.id.slice(0, LOGGED_ID_LENGTH))} bytes=${bytes}`);
  }

  /** A registered tunnel is over for the stores, whether or not its close has arrived. */
  function closed(proxyId, connection) {
    const pair = proxies.get(proxyId);
    if (!pair?.connections.delete(connection)) return;
    pair.writer.detach(connection);
    pair.reader.disconnected(connection);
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
    },

    /** A registered tunnel has closed. */
    closed,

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
