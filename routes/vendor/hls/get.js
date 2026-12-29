/**
 * Serve hls.js as this server changes it (`utils/hls-js-file.js`), with the headers the static folder gives the other
 * files of `/vendor/`.
 *
 * GET /vendor/hls.min.js
 *
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 * @param {{ hlsJs: string, etag: string }} deps - The text, and its strong ETag, quotes included.
 * @returns {Promise<void>}
 */
export async function handleVendorHlsGet(req, reply, { hlsJs, etag }) {
  reply.header("Cache-Control", "public, max-age=0");
  reply.header("ETag", etag);
  // The weak comparison of RFC 9110, 13.1.2: nginx compresses the answer and makes its ETag weak.
  const known = (req.headers["if-none-match"] ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
  if (known.includes(etag) || known.includes("*")) {
    return reply.code(304).send();
  }
  reply.header("Content-Type", "application/javascript; charset=utf-8");
  return reply.send(hlsJs);
}
