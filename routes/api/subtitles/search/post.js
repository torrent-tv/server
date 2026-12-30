import { validateSubtitleQuery } from "../../../../services/subtitles/SubtitleService.js";
import { signalOfRequest } from "../../metadata/request-signal.js";
import { withProviderContext } from "../../../../services/metadata/provider-diagnostics.js";
import { replyProblem } from "../../../../utils/reply-problem.js";

export async function handleApiSubtitlesSearchPost(req, reply, { subtitles }) {
  const query = validateSubtitleQuery(req.body);
  if (!query) return replyProblem(reply, 400, { detail: "A work ID or a valid file fingerprint is required." });
  reply.header("Cache-Control", "no-store");
  return reply.send(await withProviderContext(req, () => subtitles.search(query, signalOfRequest(reply))));
}
