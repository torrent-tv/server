/**
 * Extract a plain object from the request body, guarding against
 * non-object payloads (arrays, primitives, null).
 *
 * @param {unknown} body
 * @returns {Record<string, unknown>}
 */
function getPayload(body) {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    return body;
  }
  return {};
}

/**
 * Answer the registration request of a proxy released before the tunnel
 * registered proxies. Nothing is written: a proxy is stored only after its
 * tunnel connection (and for a `k1-` id its key proof). Fields of the body
 * other than `id` and `baseUrl` are ignored. The route stays so that those
 * proxies get an answer and keep running; it is removed when legacy
 * acceptance ends (torrent-tv/meta#475).
 *
 * POST /api/proxy-clients/register
 *
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 * @returns {Promise<void>}
 */
export async function handleApiProxyClientsRegisterPost(req, reply) {
  const { id, baseUrl } = getPayload(req.body);

  if (typeof id !== "string" || id.trim().length === 0) {
    return reply.code(400).send({ error: "Client id is required." });
  }
  if (typeof baseUrl !== "string" || baseUrl.trim().length === 0) {
    return reply.code(400).send({ error: "Client baseUrl is required." });
  }

  return reply.send({ client: { id } });
}
