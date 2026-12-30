import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createActualTrace, createDropLog, isOpeningId, MAX_MESSAGE_BYTES, OPENING_MAX_OPERATIONS, read, sourceOf } from "@torrent-tv/contract/envelope.js";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { loggedProxyId } from "../utils/proxy-id.js";
import { createProxyStores } from "./proxy-stores.js";
import { closeSocket, createSender } from "./store-socket.js";
import { createMessageHandling, isObject, isText, optional } from "./websocket-messages.js";

const isNumbers = (value) => Array.isArray(value) && value.every(Number.isFinite);

/** The events a registered proxy sends; the contract checks them whole. */
const TUNNEL_EVENTS = ["link.ping", "link.echo", "server.sync", "proxy.sync"];
/**
 * The most bytes a tunnel may have queued when the server sends to it. Chosen: one message of the largest size may still
 * be on its way when the next one is made, and a proxy that has two of them waiting does not take them in time.
 */
const MAX_QUEUED_BYTES = 2 * MAX_MESSAGE_BYTES;

/**
 * The messages a proxy still sends in the form without `specversion`, with the
 * check of each field the server uses (`openspec/specs/websocket-messages`):
 * the contract has no schema for them.
 *
 * @type {Map<string, import("./websocket-messages.js").FieldCheck[]>}
 */
const TUNNEL_MESSAGES = new Map([
  ["can-serve-response", [
    ["requestId", ({ requestId }) => isText(requestId)],
    ["offer", ({ offer }) => offer === null || optional(isObject)(offer)],
    ["offer.copy", ({ offer }) => !offer || isNumbers(offer.copy)],
    ["offer.transcode", ({ offer }) => !offer || isNumbers(offer.transcode)]
  ]],
  ["signal", [
    ["sessionId", ({ sessionId }) => isText(sessionId)],
    ["signal", ({ signal }) => isObject(signal)],
    ["signal.type", ({ signal }) => isText(signal.type)],
    ["signal.sdp", ({ signal }) => (signal.type === "answer" ? isText : optional(isText))(signal.sdp)],
    ["signal.candidate", ({ signal }) => (signal.type === "candidate" ? isText : optional(isText))(signal.candidate)],
    ["signal.mid", ({ signal }) => optional(isText)(signal.mid)],
    ["signal.connectionId", ({ signal }) => optional(isText)(signal.connectionId)]
  ]]
]);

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
 * Read a message of a proxy's tunnel. An event is then checked whole; of a kind
 * in the form without `specversion` only the type is known, and its fields are
 * checked by `TUNNEL_MESSAGES`.
 *
 * @param {Buffer | string} rawData
 * @param {string} proxyId - The proxy the tunnel belongs to, and so the only accepted sender.
 * @param {string[]} types - The events accepted now.
 * @returns {ReturnType<typeof read>}
 */
export function readFromProxy(rawData, proxyId, types) {
  return read(rawData.toString(), { source: sourceOf("proxies", proxyId), types, legacy: [...TUNNEL_MESSAGES.keys()] });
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
 * A WebRTC signal object forwarded between browser and proxy.
 *
 * @typedef {{ type: string, sdp?: string, candidate?: string, mid?: string }} WebRtcSignal
 */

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
 * @property {(socket: import("ws").WebSocket) => void} retireOpeningSignals
 * @property {(handler: (sessionId: string, signal: WebRtcSignal) => void) => void} setSignalHandler
 *   Wire up the callback that receives WebRTC signals from proxies.
 *   Called once during server bootstrap.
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
 * @property {(proxyId: string, mediaInfo: object, timeoutMs?: number) => Promise<{ offer: { copy: number[], transcode: number[] } | null, rttMs: number }>} requestCanServe
 *   Ask a proxy whether it could sustain a file it is only told about. Rejects
 *   when the time runs out or the connection it was asked on closes.
 * @property {(proxyId: string, sessionId: string, signal: WebRtcSignal, browser?: import("ws").WebSocket) => boolean} sendSignal
 *   Forward a WebRTC signal from the browser to a proxy. Returns `true` when it
 *   was sent and `false` when the proxy has no open tunnel; nothing is kept then.
 * @property {(proxyId: string, listener: () => void) => (() => void) | null} whenConnected
 *   Call `listener` once when the tunnel of a proxy that has left registers
 *   again. Returns the function that removes the listener, or `null` when
 *   `departures` has no entry for `proxyId` (the id is the browser's, so the
 *   server keeps a record only for an id it recorded itself). One listener for
 *   each waiting browser socket; no signal content is kept (torrent-tv/meta#247
 *   step 6).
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
 * carries the stores of the proxy and this server (`proxy-stores.js`), WebRTC
 * signalling and can-serve questions.
 *
 * @returns {ProxyTunnelServer}
 */
export function createProxyTunnelServer() {
  const source = sourceOf("servers", randomUUID());
  /** @type {Map<string, import("ws").WebSocket>} */
  const connections = new Map();
  // Created only after an opted-in offer reaches an open tunnel.
  let openingSignals;

  function forgetOpeningSignal(link, flow) {
    openingSignals.flows.delete(link);
    const byRole = openingSignals.sessions.get(flow.sessionId);
    if (byRole?.get(flow.connectionId) !== link) return;
    byRole.delete(flow.connectionId);
    if (!byRole.size) openingSignals.sessions.delete(flow.sessionId);
  }

  function retireOpeningSignals(socket) {
    if (!openingSignals?.touched.has(socket)) return;
    for (const [link, flow] of openingSignals.flows) {
      if (flow.browser !== socket && flow.tunnel !== socket) continue;
      forgetOpeningSignal(link, flow);
      openingSignals.stream.write("opening-witness", { row: "Signal", resource: flow.resource, link, phase: "reject", reason: "stale-result" });
    }
  }

  function openingAnswer(sessionId, signal, proxyId, tunnel) {
    const hasCarrier = Object.hasOwn(signal, "openingTraceId");
    let product = signal;
    if (hasCarrier) {
      const { openingTraceId: _untrusted, ...ordinary } = signal;
      product = ordinary;
    }
    if (!openingSignals?.flows.size || signal.type !== "answer") return product;
    const { flows, sessions, stream } = openingSignals;
    const openingTraceId = signal.openingTraceId;
    const flow = isOpeningId(openingTraceId) ? flows.get(openingTraceId) : undefined;
    if (flow && flow.sessionId === sessionId && flow.tunnel === tunnel && connections.get(proxyId) === tunnel &&
        flow.browser.readyState === 1 && flow.connectionId === signal.connectionId) {
      forgetOpeningSignal(openingTraceId, flow);
      stream.write("opening-witness", { row: "Signal", resource: flow.resource, link: openingTraceId, phase: "signal-answer" });
      return { ...product, openingTraceId };
    }
    const pendingLink = sessions.get(sessionId)?.get(signal.connectionId);
    if (pendingLink !== undefined) {
      stream.write("opening-witness", { row: "Signal", resource: flows.get(pendingLink).resource,
        link: pendingLink, phase: "reject", reason: "ambiguous-signal" });
    }
    return product;
  }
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
   * Who waits for a departed proxy's tunnel to register again (`whenConnected`):
   * one listener for each waiting browser socket, so at most one for each open
   * socket. A key is added only for an id that is in `departures`, which the
   * server recorded when a tunnel closed, never for an id a browser chose. It
   * holds no signal content: the page keeps its offer and candidates and sends
   * them again (torrent-tv/meta#247 step 6). A set is removed when its
   * listeners are called and when its last listener is removed.
   *
   * @type {Map<string, Set<() => void>>}
   */
  const connectWaiters = new Map();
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

  /** @type {Set<() => void>} */
  const firstConnectionWaiters = new Set();

  /**
   * @typedef {Object} PendingHealthRequest
   * @property {(result: { offer: object | null, rttMs: number }) => void} resolve
   * @property {(error: Error) => void} reject
   * @property {number} sentAt - `Date.now()` at the time the request was sent.
   * @property {import("ws").WebSocket} socket - The connection it was asked on; its close ends the request.
   */

  /**
   * In-flight "could you serve this file" questions, by request id.
   *
   * Separate from the health ones because they answer a different question:
   * health is about the machine, this is about the machine AND one file. A
   * proxy can be idle and still unable to sustain a 4K HEVC source, and busy
   * yet perfectly able to copy a 480p one.
   *
   * @type {Map<string, PendingHealthRequest>}
   */
  const pendingCanServeRequests = new Map();

  /**
   * Called when a signal arrives from the proxy side.
   * Set this from the outside (e.g. server.js) to wire up the signal hub.
   *
   * @type {((sessionId: string, signal: object) => void) | null}
   */
  let onSignalFromProxy = null;

  /**
   * Called when a proxy has written an address that can be used.
   * Set from the outside (server.js) to trigger the dial-back probe.
   *
   * @type {((proxyId: string, endpoint: { externalIp: string | null, externalPort: number, protocol: string }) => void) | null}
   */
  let onEndpointFromProxy = null;

  const stores = createProxyStores({
    createReader,
    createWriter,
    log: (line) => console.log(line),
    debug: (line) => console.debug(line),
    now: () => Date.now(),
    onEndpoint: (proxyId, endpoint) => onEndpointFromProxy?.(proxyId, endpoint)
  });

  const isConnected = (proxyId) => connections.get(proxyId)?.readyState === 1 /* OPEN */;

  /**
   * Process a single message received from a proxy, already checked by the
   * contract or against `TUNNEL_MESSAGES`.
   * Gives an event of a store to the stores, an answer to the pending request
   * of its requestId, and a WebRTC signal to its handler.
   * A replaced connection gives on messages until it has closed. Its stores,
   * answers and signals are taken: the stores are the proxy's and not the
   * connection's, and a proxy answers on the connection a request came in on.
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

    const isAnswer = message.type === "signal" || message.type === "can-serve-response";
    if (!isAnswer && connections.get(proxyId) !== socket) return;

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
      return;
    }

    // Answer to "could you sustain this file", asked of every proxy when the
    // one a viewer landed on has refused it.
    if (message.type === "can-serve-response") {
      const pending = pendingCanServeRequests.get(message.requestId);
      if (pending) {
        pendingCanServeRequests.delete(message.requestId);
        const offer = message.offer ? { copy: message.offer.copy, transcode: message.offer.transcode } : null;
        pending.resolve({ offer, rttMs: Date.now() - pending.sentAt });
      }
      return;
    }

    // WebRTC signalling: forward proxy → browser via signal hub.
    if (message.type === "signal") {
      onSignalFromProxy?.(message.sessionId, openingAnswer(message.sessionId, message.signal, proxyId, socket));
    }
  }

  return {
    source,

    /**
     * Register a WebSocket connection for the given proxy ID.
     * If a previous connection exists it is closed and replaced, unless it
     * is verified and the new one is not: then the new one is closed.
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
      if (previousOpen) {
        const stateOf = (isVerified) => (isVerified ? "key proved" : "no proof");
        console.log(`[tunnel] Proxy ${loggedProxyId(proxyId)} replaced its connection (previous: ${stateOf(verifiedSockets.has(previousSocket))}, new: ${stateOf(verified)})`);
        retireOpeningSignals(previousSocket);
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
        close(reason = "bad store") { closeSocket(socket, 1008, reason); }
      };
      const dropLog = drops ?? createTunnelDropLog(proxyId);
      if (!drops) socket.on("close", () => dropLog.close());
      const { take } = createMessageHandling({
        name: `[tunnel] ${loggedProxyId(proxyId)}`,
        handle: (message) => onMessage(message, proxyId, socket, connection, send)
      });
      socket.on("message", (rawData) => {
        const result = readFromProxy(rawData, proxyId, TUNNEL_EVENTS);
        if (result.reason) {
          dropLog.dropped(result);
        } else if (result.event) {
          take(result.event, []);
        } else {
          take(result.legacy, TUNNEL_MESSAGES.get(result.legacy.type));
        }
      });
      stores.registered(proxyId, connection);
      socket.on("close", (code, reason) => {
        retireOpeningSignals(socket);
        stores.closed(proxyId, connection);
        for (const [requestId, pending] of pendingCanServeRequests) {
          if (pending.socket === socket) {
            pendingCanServeRequests.delete(requestId);
            pending.reject(new Error("Proxy tunnel closed."));
          }
        }
        if (connections.get(proxyId) === socket) {
          connections.delete(proxyId);
          roundTrips.delete(proxyId);
          departures.set(proxyId, { code, ownStop: isProxyOwnStop(code, reason.toString()) });
          onConnectionChange?.(proxyId, false);
        }
      });
      onConnectionChange?.(proxyId, true);
      for (const resolve of [...firstConnectionWaiters]) resolve();
      if (socket.readyState === 1 /* OPEN */) {
        const waiting = connectWaiters.get(proxyId);
        connectWaiters.delete(proxyId);
        for (const listener of waiting ?? []) {
          try {
            listener();
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.log(`[signal] waiting listener for proxy ${JSON.stringify(proxyId.slice(0, 8))} failed: ${message}`);
          }
        }
      }
    },

    whenConnected(proxyId, listener) {
      if (!departures.has(proxyId)) return null;
      let waiting = connectWaiters.get(proxyId);
      if (!waiting) {
        waiting = new Set();
        connectWaiters.set(proxyId, waiting);
      }
      waiting.add(listener);
      return () => {
        waiting.delete(listener);
        if (waiting.size === 0 && connectWaiters.get(proxyId) === waiting) connectWaiters.delete(proxyId);
      };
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

    /**
     * Return whether the proxy currently has an open tunnel connection.
     *
     * @param {string} proxyId
     * @returns {boolean}
     */
    isConnected(proxyId) {
      return isConnected(proxyId);
    },

    /**
     * Wire up the callback that receives WebRTC signals from proxies.
     * Called once during server bootstrap.
     *
     * @param {(sessionId: string, signal: object) => void} handler
     * @returns {void}
     */
    setSignalHandler(handler) {
      onSignalFromProxy = handler;
    },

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

    /**
     * Ask a proxy whether it could sustain a file it is only told ABOUT.
     *
     * The description comes from the proxy that already probed the file, so
     * nobody else adds the torrent, fetches a byte or runs ffmpeg: the answer
     * is arithmetic against that host's own startup benchmarks and comes back
     * in milliseconds. That is what makes it affordable to ask everyone.
     *
     * @param {string} proxyId
     * @param {object} mediaInfo - Height, width, rate, bitrate, codec.
     * @param {number} [timeoutMs]
     * @returns {Promise<{ offer: { copy: number[], transcode: number[] } | null, rttMs: number }>}
     */
    requestCanServe(proxyId, mediaInfo, timeoutMs = 2_000) {
      const socket = connections.get(proxyId);
      if (!socket || socket.readyState !== 1 /* OPEN */) {
        return Promise.reject(new Error("Proxy tunnel is not connected."));
      }

      const requestId = randomUUID();
      const sentAt = Date.now();

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingCanServeRequests.delete(requestId);
          reject(new Error("Capability request timed out."));
        }, timeoutMs);

        pendingCanServeRequests.set(requestId, {
          resolve: (result) => { clearTimeout(timer); resolve(result); },
          reject: (err) => { clearTimeout(timer); reject(err); },
          sentAt,
          socket
        });

        socket.send(JSON.stringify({ type: "can-serve-request", requestId, mediaInfo }));
      });
    },

    /**
     * Send a WebRTC signal to a proxy via its tunnel connection.
     * Used to forward SDP offers and ICE candidates from the browser.
     *
     * @param {string} proxyId
     * @param {string} sessionId
     * @param {object} signal
     * @param {import("ws").WebSocket} [browser] opted-in browser socket for an offer
     * @returns {boolean} `true` when it was sent, `false` when the proxy has no
     *   open tunnel and nothing was kept.
     */
    retireOpeningSignals,

    sendSignal(proxyId, sessionId, signal, browser) {
      // The hub validates and binds an offer to its browser session before
      // calling here. Replacing it retires the prior role's diagnostic lease
      // even when the new offer is untraced or cannot reach its tunnel.
      if (openingSignals && signal.type === "offer") {
        const { flows, sessions, stream } = openingSignals;
        const previous = sessions.get(sessionId)?.get(signal.connectionId);
        if (previous !== undefined) {
          const flow = flows.get(previous);
          forgetOpeningSignal(previous, flow);
          stream.write("opening-witness", { row: "Signal", resource: flow.resource, link: previous,
            phase: "reject", reason: "stale-result" });
        }
      }
      const socket = connections.get(proxyId);
      if (!socket || socket.readyState !== 1 /* OPEN */) return false;
      if (!browser) {
        socket.send(JSON.stringify({ type: "signal", sessionId, signal }));
        return true;
      }
      openingSignals ??= {
        flows: new Map(),
        sessions: new Map(),
        aliases: new WeakMap(),
        touched: new WeakSet(),
        stream: createActualTrace({ producer: "relay", emit: record => console.debug(`[actual-action-trace] ${JSON.stringify(record)}`) })
      };
      const { stream, flows, sessions, aliases, touched } = openingSignals;
      if (flows.size >= OPENING_MAX_OPERATIONS) {
        stream.write("loss", { reason: "overflow", count: 1 });
        socket.send(JSON.stringify({ type: "signal", sessionId, signal }));
        return true;
      }
      const link = randomUUID();
      const resource = aliases.get(browser) ?? randomUUID();
      aliases.set(browser, resource);
      touched.add(browser);
      touched.add(socket);
      socket.send(JSON.stringify({ type: "signal", sessionId, signal: { ...signal, openingTraceId: link } }));
      flows.set(link, { browser, tunnel: socket, sessionId, resource, connectionId: signal.connectionId });
      const byRole = sessions.get(sessionId) ?? new Map();
      byRole.set(signal.connectionId, link);
      sessions.set(sessionId, byRole);
      stream.write("opening-witness", { row: "Signal", resource, link, phase: "signal-forward" });
      return true;
    }
  };
}
