/**
 * WebSocket route handler for browser-side WebRTC signalling.
 *
 * The browser connects here to exchange SDP offers/answers and ICE
 * candidates with a proxy. The server acts as a pure relay — it checks the
 * type of each field (`services/signal-hub.js`), never reads the WebRTC
 * payloads, and routes them by sessionId.
 *
 * Flow:
 *   1. Browser connects → server sends { type: "session", sessionId }
 *   2. Browser sends   { type: "offer",     proxyId, sdp }
 *   3. Server forwards to proxy via tunnel: { type: "signal", sessionId, signal: { type: "offer", sdp } }
 *   4. Proxy replies via tunnel:            { type: "signal", sessionId, signal: { type: "answer", sdp } }
 *   5. Server forwards to browser:          { type: "answer", sdp }
 *   6. ICE candidates flow the same way in both directions.
 *
 * A proxy without an open tunnel (a restart: it measures for tens of seconds
 * before it connects) gets nothing, and the server keeps nothing the browser
 * sent (torrent-tv/meta#247 item 11 step 6):
 *   - An `offer` for it is answered { type: "proxy-offline", waiting }, with
 *     the offer's `connectionId` when it has one. `waiting` is true when
 *     the server recorded that proxy leaving, and then the socket has one
 *     listener for the proxy's next registration; a later offer on the socket
 *     replaces it and the socket's close removes it.
 *   - A `candidate` for it is dropped with no reply.
 *   - When the proxy's tunnel registers, each waiting browser gets
 *     { type: "proxy-connected" } once; the page sends its offer and its
 *     candidates again within the same attempt.
 * Log line: `[signal] session <id8> told proxy <id8> connected <ms> ms after
 * its offer found no tunnel`.
 *
 * @param {import("ws").WebSocket} socket
 * @param {import("fastify").FastifyRequest} _req
 * @param {{ signalHub: import("../../../services/signal-hub.js").SignalHub, tunnelServer: import("../../../services/proxy-tunnel-server.js").ProxyTunnelServer }} deps
 * @returns {void}
 */
export function handleWsBrowserSignal(socket, _req, { signalHub, tunnelServer }) {
  /** Ends this socket's wait for a proxy's tunnel; `null` when it waits for none. @type {(() => void) | null} */
  let stopWaiting = null;
  signalHub.registerBrowser(socket, (sessionId, proxyId, signal, openingTrace) => {
    if (tunnelServer.sendSignal(proxyId, sessionId, signal, openingTrace ? socket : undefined) || signal.type !== "offer") return;
    const { connectionId } = signal;
    const offeredAt = Date.now();
    stopWaiting?.();
    stopWaiting = tunnelServer.whenConnected(proxyId, () => {
      stopWaiting = null;
      signalHub.forwardToBrowser(sessionId, { type: "proxy-connected", connectionId });
      console.log(`[signal] session ${JSON.stringify(sessionId.slice(0, 8))} told proxy ${JSON.stringify(proxyId.slice(0, 8))} connected ${Date.now() - offeredAt} ms after its offer found no tunnel`);
    });
    signalHub.forwardToBrowser(sessionId, { type: "proxy-offline", waiting: stopWaiting !== null, connectionId });
  });
  socket.on("close", () => {
    stopWaiting?.();
    stopWaiting = null;
    tunnelServer.retireOpeningSignals?.(socket);
  });
}
