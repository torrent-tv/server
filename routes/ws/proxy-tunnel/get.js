import { write } from "@torrent-tv/contract/envelope.js";
import { loggedProxyId } from "../../../utils/proxy-id.js";
import { isTokenValid } from "../../../utils/token.js";
import { isKeyId, makeNonce, proofFailure } from "../../../services/proxy-identity-proof.js";
import { createTunnelDropLog, readFromProxy } from "../../../services/proxy-tunnel-server.js";
import { closeSocket } from "../../../services/store-socket.js";

/** How long a `k1-` proxy has to answer the challenge (owner's figure, torrent-tv/meta#475 "How" 2). */
const IDENTITY_PROOF_TIMEOUT_MS = 10_000;

/**
 * Judge `SERVER_PUBLIC_HOST`: unset, invalid, or the host a proof must be
 * signed over (`URL.host` form, lower case). Used by the tunnel route and by
 * the startup warning in `server.js`, so the two never disagree.
 *
 * @param {string | undefined} publicHost
 * @returns {{ state: "unset" } | { state: "invalid", value: string } | { state: "host", host: string }}
 */
export function judgePublicHost(publicHost) {
  if (typeof publicHost !== "string" || publicHost.trim().length === 0) return { state: "unset" };
  const value = publicHost.trim();
  if (/[\s/\\?#@]/.test(value)) return { state: "invalid", value: publicHost };
  try {
    return { state: "host", host: new URL(`https://${value}`).host };
  } catch {
    // silent-ok: a value that is not a host is reported as invalid.
    return { state: "invalid", value: publicHost };
  }
}

/**
 * The warning text naming `SERVER_PUBLIC_HOST` for an unusable judgement.
 *
 * @param {{ state: "unset" } | { state: "invalid", value: string }} judged
 * @returns {string}
 */
export function publicHostProblem(judged) {
  return judged.state === "invalid"
    ? `SERVER_PUBLIC_HOST is invalid: ${JSON.stringify(judged.value)}`
    : "SERVER_PUBLIC_HOST is not set";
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
 * A proxy is stored and registered from its tunnel connection alone. A proxy
 * whose id starts with `k1-` is stored and registered only after a valid proof
 * of its key over `publicHost`; any other id is accepted as legacy without a
 * proof.
 *
 * @param {import("ws").WebSocket} socket - The WebSocket connection from the proxy.
 * @param {import("fastify").FastifyRequest} req
 * @param {{ tunnelServer: import("../../../services/proxy-tunnel-server.js").ProxyTunnelServer, clientsStore: import("../../../store/proxy-clients-store.js").ProxyClientsStore, serverToken: string, publicHost?: string }} deps
 * @returns {void}
 */
export function handleWsProxyTunnel(socket, req, { tunnelServer, clientsStore, serverToken, publicHost = "" }) {
  const clientToken = headerOf(req, "x-proxy-token");

  if (!isTokenValid(serverToken, clientToken)) {
    closeSocket(socket, 1008, "Unauthorized");
    return;
  }

  const trimmedProxyId = headerOf(req, "x-proxy-id").trim();
  if (trimmedProxyId.length === 0) {
    closeSocket(socket, 1008, "x-proxy-id header required");
    return;
  }

  // Before the challenge: a full server asks for no proof.
  if (!tunnelServer.hasRoom(trimmedProxyId)) {
    tunnelServer.refuseFull(socket);
    return;
  }

  const followsMoves = headerOf(req, "x-proxy-follows-moves") === "1";

  // One log for the whole connection, so the proof does not start its limit again.
  const drops = createTunnelDropLog(trimmedProxyId);
  socket.on("close", () => drops.close());

  const register = (verified) => {
    clientsStore.upsertClient({ id: trimmedProxyId, baseUrl: headerOf(req, "x-proxy-base-url") });
    console.log(`[tunnel] Proxy connected: ${loggedProxyId(trimmedProxyId)}${followsMoves ? " (follows moves)" : ""}${verified ? " (key proved)" : " (legacy, no proof)"}`);
    tunnelServer.registerConnection(trimmedProxyId, socket, { followsMoves, verified, drops });
    socket.on("close", (code, reason) => {
      console.log(`[tunnel] Proxy disconnected: ${loggedProxyId(trimmedProxyId)} (code ${code}, ${JSON.stringify(reason.toString())})`);
    });
  };

  if (!isKeyId(trimmedProxyId)) {
    register(false);
    return;
  }

  // A `k1-` id is registered only after a valid proof of its key. Until then
  // nothing is stored, nothing is relayed and no store of this server is on the
  // tunnel: messages other than the proof are discarded here and never reach
  // the tunnel server.
  if (!tunnelServer.beginChallenge(socket)) return;
  const nonce = makeNonce();
  const judged = judgePublicHost(publicHost);
  const host = judged.state === "host" ? judged.host : "";
  const expected = judged.state === "host" ? `expected host ${JSON.stringify(host)}` : publicHostProblem(judged);
  let timer = null;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    socket.off("message", onProofMessage);
    tunnelServer.endChallenge(socket);
  };
  const onProofMessage = (rawData) => {
    const result = readFromProxy(rawData, trimmedProxyId, ["identity.proof"]);
    if (!result.event) {
      drops.dropped(result);
      return;
    }
    stop();
    const failure = host === "" ? "no-public-host" : proofFailure({
      proxyId: trimmedProxyId,
      publicKey: result.event.data.publicKey,
      signature: result.event.data.signature,
      nonce,
      host
    });
    if (failure !== null) {
      console.warn(`[tunnel] Identity proof failed for ${loggedProxyId(trimmedProxyId)}: ${failure}, ${expected}`);
      closeSocket(socket, 1008, "identity proof failed");
      return;
    }
    // Another proxy may have taken the last place meanwhile.
    if (!tunnelServer.hasRoom(trimmedProxyId)) {
      tunnelServer.refuseFull(socket);
      return;
    }
    register(true);
  };
  socket.on("message", onProofMessage);
  socket.on("close", stop);
  timer = setTimeout(() => {
    stop();
    console.warn(`[tunnel] No identity proof from ${loggedProxyId(trimmedProxyId)} within ${IDENTITY_PROOF_TIMEOUT_MS} ms, ${expected}`);
    closeSocket(socket, 1008, "identity proof required");
  }, IDENTITY_PROOF_TIMEOUT_MS);
  socket.send(write("identity.challenge", tunnelServer.source, { nonce }).text);
}
