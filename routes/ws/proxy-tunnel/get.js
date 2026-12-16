import { isTokenValid } from "../../../utils/token.js";
import { isKeyId, makeNonce, proofFailure } from "../../../services/proxy-identity-proof.js";

/** How long a `k1-` proxy has to answer the challenge (owner's figure, torrent-tv/meta#475 "How" 2). */
const IDENTITY_PROOF_TIMEOUT_MS = 10_000;

/**
 * Read a header that may be absent or repeated as one string.
 *
 * @param {import("fastify").FastifyRequest} req
 * @param {string} name
 * @returns {string}
 */
function headerOf(req, name) {
  const value = req.headers[name];
  return typeof value === "string" ? value : "";
}

/**
 * WebSocket route handler for the proxy tunnel endpoint.
 * Each proxy client connects here once on startup and keeps the
 * connection open for the lifetime of the process.
 *
 * A proxy that sends its name with the connection is registered from the
 * connection itself, after it proves its key when its id is a `k1-` id. During a server release its separate registration
 * request may reach the other server instance, and the instance that holds
 * the tunnel must know the proxy without it.
 *
 * @param {import("ws").WebSocket} socket - The WebSocket connection from the proxy.
 * @param {import("fastify").FastifyRequest} req
 * @param {{ tunnelServer: import("../../../services/proxy-tunnel-server.js").ProxyTunnelServer, clientsStore: import("../../../store/proxy-clients-store.js").ProxyClientsStore, serverToken: string }} deps
 * @returns {void}
 */
export function handleWsProxyTunnel(socket, req, { tunnelServer, clientsStore, serverToken }) {
  const clientToken = headerOf(req, "x-proxy-token");

  if (!isTokenValid(serverToken, clientToken)) {
    socket.close(1008, "Unauthorized");
    return;
  }

  const trimmedProxyId = headerOf(req, "x-proxy-id").trim();
  if (trimmedProxyId.length === 0) {
    socket.close(1008, "x-proxy-id header required");
    return;
  }

  const followsMoves = headerOf(req, "x-proxy-follows-moves") === "1";

  const register = (verified) => {
    const encodedName = headerOf(req, "x-proxy-name");
    if (encodedName) {
      let name = encodedName;
      try {
        name = decodeURIComponent(encodedName);
      } catch {
        // silent-ok: a name that is not valid percent-encoding is shown as sent.
      }
      clientsStore.upsertClient({ id: trimmedProxyId, name, baseUrl: headerOf(req, "x-proxy-base-url") });
    }
    console.log(`[tunnel] Proxy connected: ${trimmedProxyId}${followsMoves ? " (follows moves)" : ""}${verified ? " (key proved)" : " (legacy, no proof)"}`);
    tunnelServer.registerConnection(trimmedProxyId, socket, { followsMoves, verified });
  };

  socket.on("close", () => {
    console.log(`[tunnel] Proxy disconnected: ${trimmedProxyId}`);
  });

  if (!isKeyId(trimmedProxyId)) {
    register(false);
    return;
  }

  // A `k1-` id is registered only after a valid proof of its key. Until then
  // nothing is stored and nothing is relayed: messages other than the proof
  // are discarded here and never reach the tunnel server.
  const nonce = makeNonce();
  const host = headerOf(req, "host").trim().toLowerCase();
  let timer = null;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    socket.off("message", onProofMessage);
  };
  const onProofMessage = (rawData) => {
    let message;
    try {
      message = JSON.parse(rawData.toString());
    } catch {
      return;
    }
    if (!message || typeof message !== "object" || message.type !== "identity-proof") return;
    stop();
    const failure = proofFailure({
      proxyId: trimmedProxyId,
      publicKey: message.publicKey,
      signature: message.signature,
      nonce,
      host
    });
    if (failure !== null) {
      console.warn(`[tunnel] Identity proof failed for ${trimmedProxyId}: ${failure}, expected host "${host}"`);
      socket.close(1008, "identity proof failed");
      return;
    }
    register(true);
  };
  socket.on("message", onProofMessage);
  socket.on("close", stop);
  timer = setTimeout(() => {
    timer = null;
    console.warn(`[tunnel] No identity proof from ${trimmedProxyId} within ${IDENTITY_PROOF_TIMEOUT_MS} ms, expected host "${host}"`);
    socket.off("message", onProofMessage);
    if (socket.readyState < 2 /* CLOSING */) socket.close(1008, "identity proof required");
  }, IDENTITY_PROOF_TIMEOUT_MS);
  socket.send(JSON.stringify({ type: "identity-challenge", nonce }));
}
