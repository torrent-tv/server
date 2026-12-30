/**
 * Whether this server holds an open tunnel for a proxy id (torrent-tv/meta#541).
 *
 * POST /api/proxy-clients/seen
 * body: { id: string }  (1 to 200 characters)
 *
 * Answers `{ seen }`: `true` exactly when the tunnel server has an open tunnel
 * connection for that id. Nothing else is stated, no store record is read and
 * nothing is kept per caller or per id. A viewer can already learn this fact
 * from the proxy list and from the signalling socket.
 */

import { replyProblem } from "../../../../utils/reply-problem.js";

/** Longest id accepted, as in the choice route. */
const MAX_ID_LENGTH = 200;

/**
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 * @param {{ tunnelServer: import("../../../../services/proxy-tunnel-server.js").ProxyTunnelServer }} deps
 * @returns {Promise<void>}
 */
export async function handleApiProxyClientsSeenPost(req, reply, { tunnelServer }) {
  const id = req.body?.id;
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_ID_LENGTH) {
    return replyProblem(reply, 400, { detail: `id must be a string of 1 to ${MAX_ID_LENGTH} characters.` });
  }
  return reply.send({ seen: tunnelServer.isConnected(id) });
}
