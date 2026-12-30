/**
 * Which proxies could sustain a file they are only told ABOUT.
 *
 * Asked when the proxy a viewer landed on has refused their file — it measured
 * itself against this source and found no height it can hold, not even copying
 * the picture, which costs it no encoder at all. Starting anyway would give the
 * viewer a slideshow and take the swarm and the processor from whoever is
 * already watching there.
 *
 * **Why this is cheap.** The expensive half of the question is finding out what
 * the file IS — the torrent has to be added, its metadata awaited, its header
 * pieces fetched and ffmpeg run over them. That has already happened once, on
 * the proxy that refused. Its answer is a handful of numbers, and those travel
 * here: every other proxy answers by arithmetic against its own startup
 * benchmarks, without adding the torrent, fetching a byte or running ffmpeg. So
 * the whole pool can be asked in the time one round trip takes.
 *
 * The viewer is picked a proxy before the file is described — the choice reads
 * what a proxy states about its machine and the size of the torrent, none of
 * which says whether it can play a particular picture. This route is where that
 * ordering is repaired. The page also asks it with what a file's name says.
 *
 * A proxy that states less memory than the torrent needs would refuse the
 * torrent, so it is neither asked nor named. The proxy the page is connected to,
 * `current`, is not judged so: it holds this torrent already, which lowers what
 * it states, and is not sent it again. When that leaves every proxy out, the
 * answer is empty.
 *
 * POST /api/proxy-clients/can-serve
 * body: { mediaInfo: { width, height, fps, bitrateKbps, ... }, exclude?: string,
 *   current?: string, torrent?: { bodyBytes: number, values: number } }
 *
 * Answers `{ asked, clients: [{ id }] }`: the proxies that can serve the file.
 * What each offers and measured stays on this server. Answers 400 without a
 * numeric width and height, of which no proxy can say anything, and 503 when it
 * could ask nobody and at least one proxy had as many open questions as it may.
 */

import { isTorrentSize, refusesTorrent } from "../../../../services/proxy-choice.js";
import { MAX_PROXY_ID_LENGTH } from "../../../../utils/proxy-id.js";
import { replyProblem } from "../../../../utils/reply-problem.js";

/**
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 * @param {{ clientsStore: import("../../../../store/proxy-clients-store.js").ProxyClientsStore, tunnelServer: import("../../../../services/proxy-tunnel-server.js").ProxyTunnelServer }} deps
 * @returns {Promise<void>}
 */
export async function handleApiProxyClientsCanServePost(req, reply, { clientsStore, tunnelServer }) {
  const mediaInfo = req.body?.mediaInfo;
  if (!Number.isFinite(mediaInfo?.width) || !Number.isFinite(mediaInfo?.height)) {
    return replyProblem(reply, 400, { detail: "mediaInfo is required, with a numeric width and height." });
  }
  const torrent = req.body?.torrent ?? null;
  if (torrent !== null && !isTorrentSize(torrent)) {
    return replyProblem(reply, 400, { detail: "torrent must be { bodyBytes, values }, integers from 0." });
  }
  const current = req.body?.current ?? null;
  if (current !== null && (typeof current !== "string" || current.length > MAX_PROXY_ID_LENGTH)) {
    return replyProblem(reply, 400, { detail: "current must be a proxy id." });
  }
  // The one that refused. Asking it again would cost a round trip to be told
  // what we already know.
  const exclude = typeof req.body?.exclude === "string" ? req.body.exclude : "";

  const connected = clientsStore
    .listClients()
    .filter((client) => client.id !== exclude && tunnelServer.isConnected(client.id));

  const takers = connected.filter(
    (client) => client.id === current || !refusesTorrent(tunnelServer.stateOf(client.id), torrent)
  );
  if (takers.length < connected.length) {
    console.log(`[proxy-choice] can serve: ${connected.length - takers.length} of ${connected.length} left out for memory; torrent ${Math.ceil(torrent.bodyBytes / 1024)} KiB, ${torrent.values} value(s)`);
  }

  const clients = await Promise.all(
    takers.map(async (client) => {
      try {
        const verdict = await tunnelServer.ask(client.id, mediaInfo);
        const heights = [...(verdict?.copy ?? []), ...(verdict?.transcode ?? [])];
        return {
          id: client.id,
          isAsked: true,
          // Both lists empty is the same answer the refusing proxy gave about
          // itself: no height works here either.
          canServe: heights.length > 0
        };
      } catch (error) {
        // A proxy that did not answer in time, before its last tunnel closed, or
        // that could not be asked is not a proxy to send a viewer to. Reported
        // rather than dropped, so the browser can say how many were asked.
        return { id: client.id, isAsked: error.isAsked !== false, isFull: error.isFull === true, canServe: false };
      }
    })
  );

  // Nobody has said anything of the file, and a moment later somebody might.
  if (clients.every((client) => !client.isAsked) && clients.some((client) => client.isFull)) {
    return replyProblem(reply, 503, { detail: "Every proxy has too many open questions." });
  }

  return reply.send({
    asked: clients.length,
    clients: clients.filter((client) => client.canServe).map(({ id }) => ({ id }))
  });
}
