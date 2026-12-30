import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createDropLog, MAX_MESSAGE_BYTES, read, sourceOf } from "@torrent-tv/contract/envelope.js";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { loggedProxyId } from "../utils/proxy-id.js";
import { createProxyStores } from "./proxy-stores.js";
import { closeSocket, createSender, MAX_TUNNELS } from "./store-socket.js";
import { withFailureLogged } from "./websocket-messages.js";

/** The events a registered proxy sends. */
const TUNNEL_EVENTS = ["link.ping", "link.echo", "server.sync", "proxy.sync"];
/**
 * The most bytes a tunnel may have queued when the server sends to it. Chosen: one message of the largest size may still
 * be on its way when the next one is made, and a proxy that has two of them waiting does not take them in time.
 */
const MAX_QUEUED_BYTES = 2 * MAX_MESSAGE_BYTES;

/** Before the pages are known, and for a caller that has none. */
const NO_PAGES = {
  offersFor: () => new Map(), offered() {}, full() {}, answered() {}, proxyChanged() {}, count: () => ({ sockets: 0, offers: 0 })
};

/**
 * The two closes a proxy sends for its own stop, as `[code, reason]`: SIGINT
 * and SIGTERM close with `1000` `shutdown` (proxy `services/transport/tunnel-client.js`
 * `disconnect`), a torrent worker that ended closes with `1011`
 * `torrent-worker-ended` (proxy `services/server/proxy-shutdown.js`). No other
 * close is one (torrent-tv/meta#522).
 */
const PROXY_OWN_STOPS = [[1000, "shutdown"], [1011, "torrent-worker-ended"]];

/**
 * Whether a close is one a proxy sends for its own stop: both the code and
 * the reason match one pair exactly.
 *
 * @param {number} code
 * @param {string} reason
 * @returns {boolean}
 */
function isProxyOwnStop(code, reason) {
  return PROXY_OWN_STOPS.some(([ownCode, ownReason]) => code === ownCode && reason === ownReason);
}

/**
 * Read a message of a proxy's tunnel, which the contract checks whole.
 *
 * @param {Buffer | string} rawData
 * @param {string} proxyId - The proxy the tunnel belongs to, and so the only accepted sender.
 * @param {string[]} types - The events accepted now.
 * @returns {ReturnType<typeof read>}
 */
export function readFromProxy(rawData, proxyId, types) {
  return read(rawData.toString(), { source: sourceOf("proxies", proxyId), types });
}

/**
 * The lines about the messages of one tunnel WebSocket the contract refuses.
 * The id is cut and quoted as in the other `[tunnel]` lines; the control
 * characters, line separators and direction marks `JSON.stringify` leaves are
 * escaped too.
 *
 * @param {string} proxyId
 * @returns {ReturnType<typeof createDropLog>}
 */
export function createTunnelDropLog(proxyId) {
  const from = loggedProxyId(proxyId).replace(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return createDropLog({ from, warn: (line) => console.warn(line) });
}

/**
 * Public API of the server-side tunnel manager.
 *
 * @typedef {Object} ProxyTunnelServer
 * @property {string} source
 *   The `source` of every event this server process sends, on every tunnel.
 * @property {(proxyId: string, socket: import("ws").WebSocket, options?: { followsMoves?: boolean, verified?: boolean, drops?: ReturnType<typeof createTunnelDropLog> }) => void} registerConnection
 *   Register (or replace) the WebSocket connection for a proxy. `followsMoves`
 *   says the proxy opens a new connection when asked to move and answers each
 *   request on the connection it arrived on. `drops` is the socket's log of
 *   dropped messages, closed by whoever made it; without it the connection
 *   makes and closes its own.
 * @property {(proxyId: string) => boolean} hasRoom
 *   Whether this proxy may register a tunnel: it has one, or fewer than
 *   `MAX_TUNNELS` proxies have. Another tunnel of a proxy takes no place. A
 *   tunnel that is closing counts until its `close` event: it holds its socket.
 * @property {(socket: import("ws").WebSocket) => void} refuseFull
 *   Close the socket of a proxy there is no room for, with a line, and tell
 *   the handler of `setRefusalHandler`.
 * @property {(socket: import("ws").WebSocket) => boolean} beginChallenge
 *   Count this socket among those that wait for their identity proof, at most
 *   `MAX_TUNNELS`: after a release every proxy may come back at once. With so
 *   many waiting the socket is closed as by `refuseFull`, and this is `false`.
 * @property {(socket: import("ws").WebSocket) => void} endChallenge
 *   The socket waits no more; one that did not wait changes nothing.
 * @property {(handler: () => void) => void} setRefusalHandler
 *   Wire up the callback told of each such refusal.
 * @property {() => { proxyId: string, followsMoves: boolean }[]} connectedProxies
 *   Every proxy with an open tunnel connection now.
 * @property {(options?: { signal?: AbortSignal }) => Promise<void>} waitForFirstConnection
 *   Resolve when a proxy tunnel is connected, or reject when the caller aborts.
 * @property {() => void} leave
 *   Say to every proxy, also to one that registers later, that this server
 *   process hands over: each opens a tunnel to the one that replaces it.
 * @property {() => void} stay
 *   Say to every proxy that this server process serves.
 * @property {(code: number, reason: string) => void} closeAll
 *   Close every tunnel connection.
 * @property {(handler: (proxyId: string, connected: boolean) => void) => void} setConnectionHandler
 *   Wire up the callback told when a proxy's tunnel opens or closes.
 * @property {(isKnown?: (proxyId: string) => boolean) => { id: string, code: number, ownStop: boolean }[]} departed
 *   How the current tunnel of each proxy that has left closed: the close code
 *   and whether it was a close the proxy sends for its own stop. An entry is
 *   removed when that proxy registers again. Given `isKnown`, it also removes
 *   every entry whose proxy `isKnown` does not accept, and returns the rest.
 * @property {(proxyId: string) => boolean} isConnected
 *   Return true when the proxy has an open tunnel connection.
 * @property {(pages: import("./page-stores.js").PageStores) => void} setPageStores
 *   Wire up the stores of the connecting pages: their offers go to the proxies
 *   and the answers come back. Called once during server bootstrap.
 * @property {(proxyId: string) => void} offersChanged
 *   Say that a page has made, changed or taken back its offer to this proxy.
 * @property {() => void} noteStores
 *   Write the line with the numbers of the stores: the number of proxies or of
 *   page sockets has changed.
 * @property {(handler: (proxyId: string, endpoint: { externalIp: string | null, externalPort: number, protocol: string }) => void) => void} setEndpointHandler
 *   Wire up the callback told each address a proxy writes into its store (the
 *   UPnP-mapped external endpoint) that can be used. Called once during server
 *   bootstrap.
 * @property {(proxyId: string, endpoint: { externalIp: string | null, externalPort: number, protocol: string }) => () => boolean} endpointWatch
 *   Returns a function that says whether the proxy is connected, its store is
 *   still the one of this moment and `endpoint` still the last address accepted
 *   from it. While the store has none, any address counts as the last one.
 * @property {(proxyId: string) => ProxyState | null} stateOf
 *   What a proxy says about itself now (the fact `state` of its store), with
 *   the tunnel round trip last measured; `null` before it has said anything.
 * @property {(proxyId: string, mediaInfo: object) => Promise<{ copy: number[], transcode: number[] } | null>} ask
 *   Ask a proxy whether it could sustain a file it is only told about
 *   (`proxy-stores.js`, `ask`).
 */

/**
 * What a proxy says about itself.
 *
 * @typedef {Object} ProxyState
 * @property {{ cpuLoad?: number, memFree?: number, encodeSpeedX?: number | null, encodeOccupiedCostSec?: number,
 *   takesBodyBytes?: number, takesValues?: number }} metrics - `takes*`: the longest body and the most values it takes now.
 * @property {{ infoHash: string, progress: number | null, bytes: number, wholeFiles?: number[] }[]} holds - The films it holds.
 * @property {number | null} rttMs - The tunnel round trip last measured.
 */

/**
 * Create the server-side WebSocket tunnel manager.
 *
 * Maintains one persistent WebSocket connection per proxy client, which
 * carries the stores of the proxy and this server (`proxy-stores.js`).
 *
 * @returns {ProxyTunnelServer}
 */
export function createProxyTunnelServer() {
  const source = sourceOf("servers", randomUUID());
  /** @type {Map<string, import("ws").WebSocket>} */
  const connections = new Map();
  /** The last tunnel round trip measured, per proxy. @type {Map<string, number>} */
  const roundTrips = new Map();
  /**
   * How the current tunnel of each proxy that has left closed. Removed when
   * the proxy registers again, or when `departed` is asked to drop the proxies
   * its caller does not know; otherwise kept until the process ends.
   *
   * @type {Map<string, { code: number, ownStop: boolean }>}
   */
  const departures = new Map();
  /**
   * The connections whose proxy follows a move (see `registerConnection`).
   *
   * @type {WeakSet<import("ws").WebSocket>}
   */
  const followingMoves = new WeakSet();
  /** Sockets whose proxy proved its key (torrent-tv/meta#475). */
  const verifiedSockets = new WeakSet();
  const connectedProxies = () => {
    const proxies = [];
    for (const [proxyId, socket] of connections) {
      if (socket.readyState === 1 /* OPEN */) {
        proxies.push({ proxyId, followsMoves: followingMoves.has(socket) });
      }
    }
    return proxies;
  };

  /**
   * Called when a proxy's tunnel opens or closes. Set from server.js.
   *
   * @type {((proxyId: string, connected: boolean) => void) | null}
   */
  let onConnectionChange = null;

  /** Told of each refusal for want of a place. @type {(() => void) | null} */
  let onRefusedFull = null;

  /** The sockets that wait for their identity proof. @type {Set<import("ws").WebSocket>} */
  const challenged = new Set();

  /** @type {Set<() => void>} */
  const firstConnectionWaiters = new Set();

  /**
   * Called when a proxy has written an address that can be used.
   * Set from the outside (server.js) to trigger the dial-back probe.
   *
   * @type {((proxyId: string, endpoint: { externalIp: string | null, externalPort: number, protocol: string }) => void) | null}
   */
  let onEndpointFromProxy = null;

  /** The stores of the connecting pages. Set from server.js. */
  let pages = NO_PAGES;

  /** The measurement of the chosen bounds of the stores. */
  function noteStores() {
    const { sockets, offers } = pages.count();
    console.debug(`[sync] stores proxies=${stores.count()} sockets=${sockets} questions=${stores.questionCount()} ` +
      `offers=${offers} heap=${process.memoryUsage().heapUsed}`);
  }

  const stores = createProxyStores({
    createReader,
    createWriter,
    log: (line) => console.log(line),
    debug: (line) => console.debug(line),
    now: () => Date.now(),
    onEndpoint: (proxyId, endpoint) => onEndpointFromProxy?.(proxyId, endpoint),
    onCountChanged: noteStores,
    pages: () => pages
  });

  const isConnected = (proxyId) => connections.get(proxyId)?.readyState === 1 /* OPEN */;

  const hasRoom = (proxyId) => connections.has(proxyId) || connections.size < MAX_TUNNELS;

  function refuseFull(socket, count = `open=${connections.size}`) {
    console.log(`[tunnel] refused: full ${count} limit=${MAX_TUNNELS}`);
    closeSocket(socket, 1013, "server full");
    onRefusedFull?.();
  }

  function beginChallenge(socket) {
    if (challenged.size >= MAX_TUNNELS) {
      refuseFull(socket, `challenged=${challenged.size}`);
      return false;
    }
    challenged.add(socket);
    return true;
  }

  /**
   * Process a single message received from a proxy, already checked by the
   * contract.
   * A replaced connection gives on messages until it has closed. Those of the
   * stores are taken: they are the proxy's and not the connection's.
   * The round trip is that of the current connection (`proxy-pool`).
   *
   * @param {any} message
   * @param {string} proxyId - The proxy that owns this tunnel connection.
   * @param {import("ws").WebSocket} socket
   * @param {import("./proxy-stores.js").StoreConnection} connection - The same tunnel as the stores know it.
   * @param {ReturnType<typeof createSender>} send - Sends on this tunnel.
   * @returns {void}
   */
  function onMessage(message, proxyId, socket, connection, send) {
    if (message.type === "server.sync" || message.type === "proxy.sync") {
      stores.receive(proxyId, connection, message);
      return;
    }

    if (connections.get(proxyId) !== socket) return;

    // Keepalive ping from the proxy, answered with a probe the proxy echoes at
    // once: the echo measures the tunnel round trip on this server's own clock,
    // with no timer of its own. A message and not a WebSocket ping frame: on
    // the field path (Cloudflare, nginx) a ping frame's pong never came back.
    if (message.type === "link.ping") {
      send("link.probe", source, { sentAt: Date.now() });
      return;
    }

    // The proxy's echo of that probe.
    if (message.type === "link.echo") {
      const { sentAt } = message.data;
      if (sentAt !== undefined && sentAt <= Date.now()) {
        roundTrips.set(proxyId, Date.now() - sentAt);
      }
    }
  }

  return {
    source,
    hasRoom,
    refuseFull: (socket) => refuseFull(socket),
    beginChallenge,
    endChallenge(socket) { challenged.delete(socket); },

    /**
     * Register a WebSocket connection for the given proxy ID.
     * If a previous connection exists it is closed and replaced, unless it
     * is verified and the new one is not: then the new one is closed. So is
     * one of a proxy there is no room for.
     *
     * @param {string} proxyId
     * @param {import("ws").WebSocket} socket
     * @param {{ followsMoves?: boolean, verified?: boolean, drops?: ReturnType<typeof createTunnelDropLog> }} [options]
     * @returns {void}
     */
    registerConnection(proxyId, socket, { followsMoves = false, verified = false, drops } = {}) {
      const previousSocket = connections.get(proxyId);
      const previousOpen = previousSocket && previousSocket.readyState < 2 /* CLOSING */;
      if (previousOpen && !verified && verifiedSockets.has(previousSocket)) {
        closeSocket(socket, 1008, "identity proof failed");
        return;
      }
      if (!hasRoom(proxyId)) {
        refuseFull(socket);
        return;
      }
      if (previousOpen) {
        const stateOf = (isVerified) => (isVerified ? "key proved" : "no proof");
        console.log(`[tunnel] Proxy ${loggedProxyId(proxyId)} replaced its connection (previous: ${stateOf(verifiedSockets.has(previousSocket))}, new: ${stateOf(verified)})`);
      }
      if (previousSocket) closeSocket(previousSocket, 1000, "replaced");
      departures.delete(proxyId);
      connections.set(proxyId, socket);
      if (verified) {
        verifiedSockets.add(socket);
      }
      if (followsMoves) {
        followingMoves.add(socket);
      }
      const send = createSender({
        socket, limit: MAX_QUEUED_BYTES, name: `[tunnel] Proxy ${loggedProxyId(proxyId)}`, log: (line) => console.log(line)
      });
      const connection = {
        send({ type, subject, data }) { send(type, source, data, { subject }); },
        isOpen: () => socket.readyState === 1 /* OPEN */,
        close(reason = "bad store") { closeSocket(socket, 1008, reason); }
      };
      const dropLog = drops ?? createTunnelDropLog(proxyId);
      if (!drops) socket.on("close", () => dropLog.close());
      const take = withFailureLogged({
        name: `[tunnel] ${loggedProxyId(proxyId)}`,
        handle: (message) => onMessage(message, proxyId, socket, connection, send)
      });
      socket.on("message", (rawData) => {
        const result = readFromProxy(rawData, proxyId, TUNNEL_EVENTS);
        if (result.event) take(result.event);
        else dropLog.dropped(result);
      });
      stores.registered(proxyId, connection);
      socket.on("close", (code, reason) => {
        stores.closed(proxyId, connection);
        if (connections.get(proxyId) === socket) {
          connections.delete(proxyId);
          roundTrips.delete(proxyId);
          departures.set(proxyId, { code, ownStop: isProxyOwnStop(code, reason.toString()) });
          onConnectionChange?.(proxyId, false);
          pages.proxyChanged(proxyId);
        }
      });
      onConnectionChange?.(proxyId, true);
      for (const resolve of [...firstConnectionWaiters]) resolve();
      pages.proxyChanged(proxyId);
    },

    connectedProxies() {
      return connectedProxies();
    },

    departed(isKnown) {
      if (isKnown) {
        for (const id of departures.keys()) {
          if (!isKnown(id)) departures.delete(id);
        }
      }
      return [...departures].map(([id, departure]) => ({ id, ...departure }));
    },

    waitForFirstConnection({ signal } = {}) {
      if (connectedProxies().length > 0) return Promise.resolve();
      if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return new Promise((resolve, reject) => {
        const cleanup = () => {
          firstConnectionWaiters.delete(onConnected);
          signal?.removeEventListener("abort", onAbort);
        };
        const onConnected = () => {
          cleanup();
          resolve();
        };
        const onAbort = () => {
          cleanup();
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        firstConnectionWaiters.add(onConnected);
        signal?.addEventListener("abort", onAbort, { once: true });
        // Close the race between the initial check and registering the waiter.
        if (connectedProxies().length > 0) onConnected();
      });
    },

    leave() {
      stores.leave();
    },

    stay() {
      stores.stay();
    },

    closeAll(code, reason) {
      for (const socket of connections.values()) closeSocket(socket, code, reason);
    },

    setConnectionHandler(handler) {
      onConnectionChange = handler;
    },

    setRefusalHandler(handler) {
      onRefusedFull = handler;
    },

    /**
     * Return whether the proxy currently has an open tunnel connection.
     *
     * @param {string} proxyId
     * @returns {boolean}
     */
    isConnected(proxyId) {
      return isConnected(proxyId);
    },

    setPageStores(value) {
      pages = value;
    },

    offersChanged(proxyId) {
      stores.offersChanged(proxyId);
    },

    noteStores,

    /**
     * Wire up the callback told each address of a proxy that can be used.
     * Called once during server bootstrap.
     *
     * @param {(proxyId: string, endpoint: { externalIp: string | null, externalPort: number, protocol: string }) => void} handler
     * @returns {void}
     */
    setEndpointHandler(handler) {
      onEndpointFromProxy = handler;
    },

    endpointWatch(proxyId, endpoint) {
      const store = stores.storeOf(proxyId);
      return () => store !== null && isConnected(proxyId) && stores.storeOf(proxyId) === store &&
        isDeepStrictEqual(stores.acceptedEndpoint(proxyId) ?? endpoint, endpoint);
    },

    /**
     * What a proxy says about itself now, and the tunnel round trip last
     * measured to it. `null` while its store has no state here yet: the first
     * synchronization follows the registration at once.
     *
     * @param {string} proxyId
     * @returns {ProxyState | null}
     */
    stateOf(proxyId) {
      const state = stores.valuesOf(proxyId)?.state;
      return state ? { ...state, rttMs: roundTrips.get(proxyId) ?? null } : null;
    },

    ask: (proxyId, mediaInfo) => stores.ask(proxyId, mediaInfo)
  };
}
