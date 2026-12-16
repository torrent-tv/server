import { isTokenValid } from "../../../utils/token.js";
import { isKeyId, makeNonce, proofFailure } from "../../../services/proxy-identity-proof.js";

/** How long a `k1-` proxy has to answer the challenge (owner's figure, torrent-tv/meta#475 "How" 2). */
const IDENTITY_PROOF_TIMEOUT_MS = 10_000;

/**
 * The host a proof must be signed over, in `URL.host` form and lower case:
 * the server's public host from `SERVER_PUBLIC_HOST`.
 *
 * @param {string | undefined} publicHost
 * @returns {string} Empty when unset or not a host.
 */
function expectedHostOf(publicHost) {
  if (typeof publicHost !== "string" || publicHost.trim().length === 0) return "";
  try {
    return new URL(`https://${publicHost.trim()}`).host;
  } catch {
    // silent-ok: a value that is not a host is the same as an unset one.
    return "";
  }
}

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
 * A proxy is stored and registered from its tunnel connection alone (the
 * register route writes nothing). A proxy whose id starts with `k1-` is
 * stored and registered only after a valid proof of its key over
 * `publicHost`; any other id is accepted as legacy without a proof.
 *
 * @param {import("ws").WebSocket} socket - The WebSocket connection from the proxy.
 * @param {import("fastify").FastifyRequest} req
 * @param {{ tunnelServer: import("../../../services/proxy-tunnel-server.js").ProxyTunnelServer, clientsStore: import("../../../store/proxy-clients-store.js").ProxyClientsStore, serverToken: string, publicHost?: string }} deps
 * @returns {void}
 */
export function handleWsProxyTunnel(socket, req, { tunnelServer, clientsStore, serverToken, publicHost = "" }) {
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
    console.log(`[tunnel] Proxy connected: ${JSON.stringify(trimmedProxyId)}${followsMoves ? " (follows moves)" : ""}${verified ? " (key proved)" : " (legacy, no proof)"}`);
    tunnelServer.registerConnection(trimmedProxyId, socket, { followsMoves, verified });
    socket.on("close", () => {
      console.log(`[tunnel] Proxy disconnected: ${JSON.stringify(trimmedProxyId)}`);
    });
  };

  if (!isKeyId(trimmedProxyId)) {
    register(false);
    return;
  }

  // A `k1-` id is registered only after a valid proof of its key. Until then
  // nothing is stored and nothing is relayed: messages other than the proof
  // are discarded here and never reach the tunnel server.
  const nonce = makeNonce();
  const host = expectedHostOf(publicHost);
  const expected = host === "" ? "SERVER_PUBLIC_HOST is not set" : `expected host ${JSON.stringify(host)}`;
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
    const failure = host === "" ? "no-public-host" : proofFailure({
      proxyId: trimmedProxyId,
      publicKey: message.publicKey,
      signature: message.signature,
      nonce,
      host
    });
    if (failure !== null) {
      console.warn(`[tunnel] Identity proof failed for ${JSON.stringify(trimmedProxyId)}: ${failure}, ${expected}`);
      socket.close(1008, "identity proof failed");
      return;
    }
    register(true);
  };
  socket.on("message", onProofMessage);
  socket.on("close", stop);
  timer = setTimeout(() => {
    timer = null;
    console.warn(`[tunnel] No identity proof from ${JSON.stringify(trimmedProxyId)} within ${IDENTITY_PROOF_TIMEOUT_MS} ms, ${expected}`);
    socket.off("message", onProofMessage);
    if (socket.readyState < 2 /* CLOSING */) socket.close(1008, "identity proof required");
  }, IDENTITY_PROOF_TIMEOUT_MS);
  socket.send(JSON.stringify({ type: "identity-challenge", nonce }));
}
