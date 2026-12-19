/**
 * The connected proxies and what each last said about its machine, and how
 * the tunnel of each proxy that has left closed.
 *
 * GET /api/proxy-clients/health
 *
 * Answered from the table each proxy keeps current over its tunnel
 * (torrent-tv/meta#36): nothing is asked of a proxy and nothing is waited for.
 * A proxy that has not said anything yet is listed with `metrics: null`. The
 * films a proxy holds are not listed: they stay on this server, and a page
 * asks `POST /api/proxy-clients/choose` with the film it is opening instead.
 * `left` is `[{ id, code, cause }]`: the close code of that proxy's last
 * tunnel and who closed it, `cause`: `proxy` (its own stop), `server` (this
 * server process started the close) or `lost` (anything else). It lists
 * only proxies the pool knows by record (the store forgets a proxy that stays
 * away), and an entry goes when that proxy connects again. At a handover the
 * entries of the instance that stopped serving are listed too. The close
 * reason is not in the answer.
 * Read by the deploy checks (`infra/scripts/verify-site.mjs`) to see that the
 * pool is not empty.
 *
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 * @param {{ clientsStore: import("../../../../store/proxy-clients-store.js").ProxyClientsStore, tunnelServer: import("../../../../services/proxy-tunnel-server.js").ProxyTunnelServer }} deps
 * @returns {Promise<void>}
 */

import { proxyCandidates, requesterPublicIp } from "../../../../services/proxy-candidates.js";

export async function handleApiProxyClientsHealthGet(req, reply, { clientsStore, tunnelServer }) {
  const clients = proxyCandidates({ clientsStore, tunnelServer, requesterIp: requesterPublicIp(req) })
    .map(({ holdsThisFilm: _holdsThisFilm, ...client }) => client);
  // After `clients`: `proxyCandidates` prunes the store first.
  const left = tunnelServer.departed((id) => clientsStore.listClients().some((client) => client.id === id));
  return reply.send({ clients, left });
}
