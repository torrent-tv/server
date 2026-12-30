/**
 * Which proxy this viewer should connect to (torrent-tv/meta#36).
 *
 * POST /api/proxy-clients/choose
 * body: { infoHash?: string, torrent?: { bodyBytes: number, values: number }, tried?: { id: string, error: string }[],
 *   onlyIds?: string[], current?: string }
 *
 * Answered from the table every proxy keeps current over its tunnel, so nothing
 * is asked of a proxy and nothing is waited for. The page names the film it is
 * about to open by its infohash, states the size of its `.torrent` in `torrent`
 * (a proxy whose memory is below it would refuse it) and is told ONE proxy. When the page cannot
 * connect to the proxy it was given, or that proxy refuses the torrent, it asks
 * again with that proxy and the error in `tried` and is given the next. `tried`
 * applies to that request only: one page reporting failures does not take a
 * proxy out of the pool for anybody else.
 *
 * Answers `{ chosen, move, candidates }`: `chosen` is the proxy (`null` when no
 * proxy is left), `move` whether the page should leave `current` for it,
 * `candidates` the pool it was chosen from, best first, for the page's own debug
 * view. Each proxy is its contact data only (`contactOf`): what it measured or
 * holds is not stated, though `move` and the order of `candidates` follow from
 * it. Why the pool was narrowed, and the torrent's size beside what the chosen
 * proxy takes, go to the server's log.
 */

import { chooseProxy, isTorrentSize } from "../../../../services/proxy-choice.js";
import { contactOf, proxyCandidates, requesterPublicIp } from "../../../../services/proxy-candidates.js";
import { MAX_PROXY_ID_LENGTH } from "../../../../utils/proxy-id.js";
import { replyProblem } from "../../../../utils/reply-problem.js";

const INFO_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu;

/** Most proxies a page may name as tried or allowed in one request. */
const MAX_IDS = 64;

/** How much of a tried proxy's id and error a log line holds (`log-lines`). */
const LOGGED_ID_LENGTH = 8;
const LOGGED_ERROR_LENGTH = 300;

/**
 * The end of a choice's line when a torrent was stated: its size, rounded up to
 * KiB, and what the proxy takes, rounded down.
 *
 * @param {{ bodyBytes: number, values: number }} torrent
 * @param {{ takesBodyBytes?: number, takesValues?: number } | null} metrics - The chosen proxy's.
 * @returns {string}
 */
function loggedSizes({ bodyBytes, values }, metrics) {
  const { takesBodyBytes, takesValues } = metrics ?? {};
  const takenKiB = takesBodyBytes === undefined ? "not stated" : Math.floor(takesBodyBytes / 1024);
  return `; torrent ${Math.ceil(bodyBytes / 1024)} KiB, ${values} value(s); it takes ${takenKiB} KiB, ${takesValues ?? "not stated"} value(s)`;
}

/**
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 * @param {{ clientsStore: import("../../../../store/proxy-clients-store.js").ProxyClientsStore, tunnelServer: import("../../../../services/proxy-tunnel-server.js").ProxyTunnelServer }} deps
 * @returns {Promise<void>}
 */
export async function handleApiProxyClientsChoosePost(req, reply, { clientsStore, tunnelServer }) {
  const body = req.body ?? {};
  const infoHash = typeof body.infoHash === "string" ? body.infoHash.trim() : "";
  if (infoHash !== "" && !INFO_HASH.test(infoHash)) {
    return replyProblem(reply, 400, { detail: "infoHash must be 40 or 64 hex digits." });
  }
  const tried = Array.isArray(body.tried) ? body.tried : [];
  const onlyIds = Array.isArray(body.onlyIds) ? body.onlyIds : null;
  if (tried.length > MAX_IDS || (onlyIds?.length ?? 0) > MAX_IDS ||
      !tried.every((one) => typeof one?.id === "string" && one.id.length <= MAX_PROXY_ID_LENGTH && typeof (one.error ?? "") === "string") ||
      !(onlyIds ?? []).every((id) => typeof id === "string" && id.length <= MAX_PROXY_ID_LENGTH) ||
      (body.current != null && typeof body.current !== "string")) {
    return replyProblem(reply, 400, { detail: `tried must be { id, error } and onlyIds ids, at most ${MAX_IDS} each.` });
  }
  const torrent = body.torrent ?? null;
  if (torrent !== null && !isTorrentSize(torrent)) {
    return replyProblem(reply, 400, { detail: "torrent must be { bodyBytes, values }, integers from 0." });
  }
  for (const { id, error } of tried) {
    // Which proxy a viewer could not use, and why: the only record here of a
    // proxy that is connected to this server and unusable from outside, or that
    // refused a torrent.
    console.log(`[proxy-choice] a viewer could not use proxy ${JSON.stringify(id.slice(0, LOGGED_ID_LENGTH))}: ${JSON.stringify((error ?? "").slice(0, LOGGED_ERROR_LENGTH))}`);
  }
  const select = () => {
    const candidates = proxyCandidates({ clientsStore, tunnelServer, requesterIp: requesterPublicIp(req), infoHash });
    return { candidates, ...chooseProxy(candidates, {
      tried: tried.map((one) => one.id),
      onlyIds,
      current: typeof body.current === "string" ? body.current : null,
      torrent
    }) };
  };
  let selection = select();
  if (!selection.chosen && body.waitForConnection === true && tunnelServer.connectedProxies().length === 0) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const onReplyClose = () => {
      if (!reply.raw.writableEnded) abort();
    };
    req.raw.once("aborted", abort);
    reply.raw.once("close", onReplyClose);
    try {
      while (!selection.chosen && tunnelServer.connectedProxies().length === 0) {
        await tunnelServer.waitForFirstConnection({ signal: controller.signal });
        if (reply.raw.destroyed) return;
        selection = select();
      }
    } catch (error) {
      if (controller.signal.aborted || error?.name === "AbortError") return;
      throw error;
    } finally {
      req.raw.removeListener("aborted", abort);
      reply.raw.removeListener("close", onReplyClose);
    }
  }
  const { chosen, move, pool, narrowedBy } = selection;
  if (chosen && (narrowedBy || torrent)) {
    const narrowed = narrowedBy ? `, narrowed by ${narrowedBy}` : "";
    const sizes = torrent ? loggedSizes(torrent, chosen.metrics) : "";
    console.log(`[proxy-choice] chose ${JSON.stringify(chosen.id.slice(0, LOGGED_ID_LENGTH))} of ${pool.length}${narrowed}${sizes}`);
  }
  return reply.send({
    chosen: chosen ? contactOf(chosen) : null,
    move,
    candidates: pool.map(contactOf)
  });
}
