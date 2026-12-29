/**
 * @file Browser-side WebRTC signalling hub.
 *
 * Each browser that wants to establish a WebRTC connection to a proxy
 * opens a WebSocket to /ws/browser-signal and receives a sessionId.
 * The hub routes signals between that WebSocket and the proxy tunnel.
 */

import { randomUUID } from "node:crypto";
import { isText, onCheckedMessage, optional } from "./websocket-messages.js";

/** @type {import("./websocket-messages.js").FieldCheck} */
const PROXY_ID = ["proxyId", ({ proxyId }) => isText(proxyId) && proxyId !== ""];
/** @type {import("./websocket-messages.js").FieldCheck} */
const CONNECTION_ID = ["connectionId", ({ connectionId }) => optional(isText)(connectionId)];

/**
 * The messages a page sends, with the check of each field
 * (`openspec/specs/websocket-messages`).
 *
 * @type {Map<string, import("./websocket-messages.js").FieldCheck[]>}
 */
const PAGE_MESSAGES = new Map([
  ["offer", [PROXY_ID, ["sdp", ({ sdp }) => isText(sdp)], CONNECTION_ID]],
  ["candidate", [
    PROXY_ID,
    ["candidate", ({ candidate }) => isText(candidate)],
    ["mid", ({ mid }) => optional(isText)(mid)],
    CONNECTION_ID
  ]]
]);

/**
 * @typedef {Object} SignalHub
 * @property {(socket: import("ws").WebSocket, onSignal: (sessionId: string, proxyId: string, signal: object, openingTrace?: boolean) => void) => string} registerBrowser
 * @property {(sessionId: string, signal: object) => void} forwardToBrowser
 * @property {() => number | null} latestOpenedAt
 *   When the newest open browser socket was opened (`Date.now()`), or null.
 * @property {(code: number, reason: string) => void} closeAll
 *   Close every browser socket.
 */

/**
 * Create the signal hub that manages browser WebSocket connections.
 *
 * @returns {SignalHub}
 */
export function createSignalHub() {
  /** @type {Map<string, import("ws").WebSocket>} sessionId → browser socket */
  const sessions = new Map();
  /** @type {Map<string, number>} sessionId → when its socket was opened */
  const openedAt = new Map();

  return {
    /**
     * Register a new browser WebSocket for signalling.
     * Returns the session ID assigned to this connection.
     *
     * @param {import("ws").WebSocket} socket
     * @param {(sessionId: string, proxyId: string, signal: object) => void} onSignal
     *   Called when the browser sends a signal that should be forwarded to a proxy.
     * @returns {string} sessionId
     */
    registerBrowser(socket, onSignal) {
      const sessionId = randomUUID();
      sessions.set(sessionId, socket);
      openedAt.set(sessionId, Date.now());

      // Send the session ID to the browser immediately so it can include it in signals.
      socket.send(JSON.stringify({ type: "session", sessionId }));

      // Forward offer / candidate from browser to proxy.
      onCheckedMessage(socket, {
        name: `[signal] session ${JSON.stringify(sessionId.slice(0, 8))}`,
        types: PAGE_MESSAGES,
        handle: (message) => {
          if (!Object.hasOwn(message, "openingTrace") && !Object.hasOwn(message, "openingTraceId")) {
            onSignal(sessionId, message.proxyId, message);
            return;
          }
          const { openingTrace, openingTraceId: _untrusted, ...signal } = message;
          onSignal(sessionId, signal.proxyId, signal, signal.type === "offer" && openingTrace === true);
        }
      });

      socket.on("close", () => {
        sessions.delete(sessionId);
        openedAt.delete(sessionId);
      });

      return sessionId;
    },

    /**
     * Forward a signal from the proxy to the waiting browser session.
     *
     * @param {string} sessionId
     * @param {object} signal
     * @returns {void}
     */
    forwardToBrowser(sessionId, signal) {
      const socket = sessions.get(sessionId);
      if (socket && socket.readyState === 1 /* OPEN */) {
        socket.send(JSON.stringify(signal));
      }
    },

    latestOpenedAt() {
      let latest = null;
      for (const at of openedAt.values()) {
        if (latest === null || at > latest) {
          latest = at;
        }
      }
      return latest;
    },

    closeAll(code, reason) {
      for (const socket of sessions.values()) {
        if (socket.readyState < 2 /* CLOSING */) {
          socket.close(code, reason);
        }
      }
    }
  };
}
