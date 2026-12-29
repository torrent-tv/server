/**
 * The connected proxies, each as its contact data, and how the tunnel of each
 * proxy that has left closed.
 *
 * GET /api/proxy-clients/health
 *
 * Answered from the table each proxy keeps current over its tunnel
 * (torrent-tv/meta#36): nothing is asked of a proxy and nothing is waited for.
 * What a proxy measured or holds is not listed: it stays on this server, and a
 * page asks `POST /api/proxy-clients/choose` with the film it is opening.
 * `left` is `[{ id, code, ownStop }]`: the close code of that proxy's last
 * tunnel and whether it was a close a proxy sends for its own stop. It lists
 * only proxies the pool knows by record (the store forgets a proxy that stays
 * away), and an entry goes when that proxy connects again. The close reason is
 * not in the answer.
 * Read by the deploy checks (`infra/scripts/verify-site.mjs`) to see that the
 * pool is not empty.
 *
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 * @param {{ clientsStore: import("../../../../store/proxy-clients-store.js").ProxyClientsStore, tunnelServer: import("../../../../services/proxy-tunnel-server.js").ProxyTunnelServer }} deps
 * @returns {Promise<void>}
 */

import { contactOf, proxyCandidates, requesterPublicIp } from "../../../../services/proxy-candidates.js";

export async function handleApiProxyClientsHealthGet(req, reply, { clientsStore, tunnelServer }) {
  const clients = proxyCandidates({ clientsStore, tunnelServer, requesterIp: requesterPublicIp(req) })
    .map(contactOf);
  // After `clients`: `proxyCandidates` prunes the store first.
  const left = tunnelServer.departed((id) => clientsStore.listClients().some((client) => client.id === id));
  return reply.send({ clients, left });
}
