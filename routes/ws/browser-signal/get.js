/**
 * WebSocket route handler for the signalling of a page that connects to a proxy.
 *
 * The socket carries two stores (`services/page-stores.js`): the page's, with
 * its offer, and the server's, with the answer of the proxy and whether that
 * proxy has a tunnel. The server never reads the WebRTC payloads.
 *
 * @param {import("ws").WebSocket} socket
 * @param {import("fastify").FastifyRequest} _req
 * @param {{ pageStores: import("../../../services/page-stores.js").PageStores }} deps
 * @returns {void}
 */
export function handleWsBrowserSignal(socket, _req, { pageStores }) {
  pageStores.opened(socket);
  socket.on("close", () => { pageStores.closed(socket); });
}
