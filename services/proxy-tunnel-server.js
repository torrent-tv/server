import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { createActualTrace, createDropLog, isOpeningId, OPENING_MAX_OPERATIONS, read, sourceOf, write } from "@torrent-tv/contract/envelope.js";
import { loggedProxyId } from "../utils/proxy-id.js";
import { createMessageHandling, isObject, isText, optional, wrongField } from "./websocket-messages.js";

const isNumbers = (value) => Array.isArray(value) && value.every(Number.isFinite);

/** The metrics of a `proxy-state` a proxy choice reads; no other is kept. */
const KEPT_METRICS = ["cpuLoad", "memFree", "encodeSpeedX", "encodeOccupiedCostSec", "takesBodyBytes", "takesValues"];

/** The events a registered proxy sends; the contract checks them whole. */
const TUNNEL_EVENTS = ["link.ping", "link.echo"];

/**
 * The messages a proxy still sends in the form without `specversion`, with the
 * check of each field the server uses (`openspec/specs/websocket-messages`):
 * the contract has no schema for them. The address in `proxy-endpoint` is
 * checked by `ENDPOINT_CHECKS`: a refused one has its own log line.
 *
 * @type {Map<string, import("./websocket-messages.js").FieldCheck[]>}
 */
const TUNNEL_MESSAGES = new Map([
  ["proxy-state", [
    ["metrics", ({ metrics }) => isObject(metrics)],
    ["metrics.cpuLoad", ({ metrics }) => optional(Number.isFinite)(metrics.cpuLoad)],
    ["metrics.memFree", ({ metrics }) => optional(Number.isFinite)(metrics.memFree)],
    ["metrics.encodeSpeedX", ({ metrics }) => metrics.encodeSpeedX === null || optional(Number.isFinite)(metrics.encodeSpeedX)],
    ["metrics.encodeOccupiedCostSec", ({ metrics }) => optional(Number.isFinite)(metrics.encodeOccupiedCostSec)],
    ["metrics.takesBodyBytes", ({ metrics }) => optional(Number.isFinite)(metrics.takesBodyBytes)],
    ["metrics.takesValues", ({ metrics }) => optional(Number.isFinite)(metrics.takesValues)],
    ["holds", ({ holds }) => Array.isArray(holds) && holds.every(isObject)],
    ["holds.infoHash", ({ holds }) => holds.every(({ infoHash }) => isText(infoHash))]
  ]],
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
  ]],
  ["proxy-endpoint", []]
]);

/**
 * The form of the address a proxy reports (`openspec/specs/proxy-reachability`).
 * `isIP` accepts an IPv6 zone (`%en0`), which names an interface of one machine
 * and never an address of the internet.
 *
 * @type {import("./websocket-messages.js").FieldCheck[]}
 */
const ENDPOINT_CHECKS = [
  ["endpoint", isObject],
  ["externalIp", ({ externalIp }) => externalIp === null || (isText(externalIp) && !externalIp.includes("%") && isIP(externalIp) !== 0)],
  ["externalPort", ({ externalPort }) => Number.isInteger(externalPort) && externalPort >= 1 && externalPort <= 65535],
  ["protocol", ({ protocol }) => protocol === "TCP" || protocol === "UDP"]
];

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
 * @property {(proxyId: string) => void} askToMove
 *   Ask a proxy to open a connection to the server instance that replaces this one.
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
 *   Wire up the callback that receives `proxy-endpoint` reports (the UPnP-mapped
 *   external endpoint). Called once during server bootstrap.
 * @property {(proxyId: string, endpoint: { externalIp: string | null, externalPort: number, protocol: string }) => () => boolean} endpointWatch
 *   Returns a function that says whether the proxy's connection of this moment
 *   is still its current one and `endpoint` still the last address it reported.
 *   An address counts as the last one until the connection reports another.
 * @property {(proxyId: string) => ProxyState | null} stateOf
 *   What a connected proxy last said about itself (`proxy-state`), with the
 *   tunnel round trip last measured; `null` before it has said anything.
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
 * What a proxy said about itself (`proxy-state`).
 *
 * @typedef {Object} ProxyState
 * @property {{ cpuLoad?: number, memFree?: number, encodeSpeedX?: number | null, encodeOccupiedCostSec?: number,
 *   takesBodyBytes?: number, takesValues?: number }} metrics - `takes*`: the longest body and the most values it takes now.
 * @property {{ infoHash: string, progress: number | null, bytes: number, wholeFiles?: number[] }[]} holds - The films it holds.
 * @property {number} receivedAt - When it said it.
 * @property {number | null} rttMs - The tunnel round trip last measured.
 */

/**
 * Create the server-side WebSocket tunnel manager.
 *
 * Maintains one persistent WebSocket connection per proxy client, which
 * carries WebRTC signalling, can-serve questions and the proxy's state.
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
  /**
   * What each connected proxy last said about itself: its load and free
   * memory, its room for one more encode, the largest torrent it takes, and
   * the films it holds. The proxy
   * sends it when it changes (proxy `transport/proxy-state.js`), so a proxy
   * choice reads it here instead of asking every proxy and waiting
   * (torrent-tv/meta#36). Forgotten with the proxy's connection.
   *
   * @type {Map<string, ProxyState>}
   */
  const states = new Map();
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
  /** Sockets on which a refused address was logged. @type {WeakSet<import("ws").WebSocket>} */
  const refusedEndpointLogged = new WeakSet();
  /** The last address taken on each connection. @type {WeakMap<import("ws").WebSocket, object>} */
  const reportedEndpoints = new WeakMap();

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
   * Called when a proxy reports its UPnP-mapped external endpoint.
   * Set from the outside (server.js) to trigger the dial-back probe.
   *
   * @type {((proxyId: string, endpoint: { externalIp: string | null, externalPort: number, protocol: string }) => void) | null}
   */
  let onEndpointFromProxy = null;

  /**
   * Take the address a proxy reports: only in the form of `ENDPOINT_CHECKS`,
   * and of it only the three fields. The first one refused on a connection is
   * logged.
   *
   * @param {unknown} endpoint
   * @param {string} proxyId
   * @param {import("ws").WebSocket} socket
   * @returns {void}
   */
  function onEndpoint(endpoint, proxyId, socket) {
    const refused = wrongField(ENDPOINT_CHECKS, endpoint);
    if (refused === null) {
      const { externalIp, externalPort, protocol } = endpoint;
      const reported = { externalIp, externalPort, protocol };
      reportedEndpoints.set(socket, reported);
      onEndpointFromProxy?.(proxyId, reported);
    } else if (!refusedEndpointLogged.has(socket)) {
      refusedEndpointLogged.add(socket);
      console.log(`[reachability] ${loggedProxyId(proxyId)}: endpoint refused (${refused})`);
    }
  }

  /**
   * Process a single message received from a proxy, already checked by the
   * contract or against `TUNNEL_MESSAGES`.
   * Routes the message to the correct pending request by requestId,
   * or forwards WebRTC signal / endpoint messages to their handlers.
   * A replaced connection gives on messages until it has closed. Its answers
   * and signals are taken, because a proxy answers on the connection a request
   * came in on; what the proxy says of itself is taken only from its current
   * connection (`proxy-pool`).
   *
   * @param {any} message
   * @param {string} proxyId - The proxy that owns this tunnel connection.
   * @param {import("ws").WebSocket} socket
   * @returns {void}
   */
  function onMessage(message, proxyId, socket) {
    const isAnswer = message.type === "signal" || message.type === "can-serve-response";
    if (!isAnswer && connections.get(proxyId) !== socket) return;

    // Keepalive ping from the proxy, answered with a probe the proxy echoes at
    // once: the echo measures the tunnel round trip on this server's own clock,
    // with no timer of its own. A message and not a WebSocket ping frame: on
    // the field path (Cloudflare, nginx) a ping frame's pong never came back.
    if (message.type === "link.ping") {
      if (socket.readyState === 1 /* OPEN */) {
        socket.send(write("link.probe", source, { sentAt: Date.now() }).text);
      }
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

    // What the proxy says about itself, sent when it changes.
    if (message.type === "proxy-state") {
      const kept = KEPT_METRICS.filter((name) => message.metrics[name] !== undefined);
      states.set(proxyId, {
        metrics: Object.fromEntries(kept.map((name) => [name, message.metrics[name]])),
        holds: message.holds,
        receivedAt: Date.now()
      });
      return;
    }

    // Endpoint report from proxy (UPnP-mapped external endpoint).
    if (message.type === "proxy-endpoint") {
      onEndpoint(message.endpoint, proxyId, socket);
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
        socket.close(1008, "identity proof failed");
        return;
      }
      if (previousOpen) {
        const stateOf = (isVerified) => (isVerified ? "key proved" : "no proof");
        console.log(`[tunnel] Proxy ${loggedProxyId(proxyId)} replaced its connection (previous: ${stateOf(verifiedSockets.has(previousSocket))}, new: ${stateOf(verified)})`);
        retireOpeningSignals(previousSocket);
        previousSocket.close(1000, "replaced");
      }
      departures.delete(proxyId);
      connections.set(proxyId, socket);
      if (verified) {
        verifiedSockets.add(socket);
      }
      if (followsMoves) {
        followingMoves.add(socket);
      }
      const dropLog = drops ?? createTunnelDropLog(proxyId);
      if (!drops) socket.on("close", () => dropLog.close());
      const { take } = createMessageHandling({
        name: `[tunnel] ${loggedProxyId(proxyId)}`,
        handle: (message) => onMessage(message, proxyId, socket)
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
      socket.on("close", (code, reason) => {
        retireOpeningSignals(socket);
        for (const [requestId, pending] of pendingCanServeRequests) {
          if (pending.socket === socket) {
            pendingCanServeRequests.delete(requestId);
            pending.reject(new Error("Proxy tunnel closed."));
          }
        }
        if (connections.get(proxyId) === socket) {
          connections.delete(proxyId);
          states.delete(proxyId);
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

    askToMove(proxyId) {
      const socket = connections.get(proxyId);
      if (socket && socket.readyState === 1 /* OPEN */) {
        socket.send(JSON.stringify({ type: "server-moving" }));
      }
    },

    closeAll(code, reason) {
      for (const socket of connections.values()) {
        if (socket.readyState < 2 /* CLOSING */) {
          socket.close(code, reason);
        }
      }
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
      const socket = connections.get(proxyId);
      return socket != null && socket.readyState === 1 /* OPEN */;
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
     * Wire up the callback that receives `proxy-endpoint` reports.
     * Called once during server bootstrap.
     *
     * @param {(proxyId: string, endpoint: { externalIp: string | null, externalPort: number, protocol: string }) => void} handler
     * @returns {void}
     */
    setEndpointHandler(handler) {
      onEndpointFromProxy = handler;
    },

    endpointWatch(proxyId, endpoint) {
      const socket = connections.get(proxyId);
      return () => socket !== undefined && connections.get(proxyId) === socket &&
        isDeepStrictEqual(reportedEndpoints.get(socket) ?? endpoint, endpoint);
    },

    /**
     * What a connected proxy last said about itself, and the tunnel round trip
     * last measured to it. `null` while it has said nothing yet — a proxy that
     * has just connected sends its state at once.
     *
     * @param {string} proxyId
     * @returns {ProxyState | null}
     */
    stateOf(proxyId) {
      const state = states.get(proxyId);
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
