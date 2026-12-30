import { signalOfRequest } from "../../metadata/request-signal.js";
import { withProviderContext } from "../../../../services/metadata/provider-diagnostics.js";
import { replyProblem } from "../../../../utils/reply-problem.js";

export async function handleApiSubtitlesFilePost(req, reply, { subtitles }) {
  if (typeof req.body?.token !== "string" || req.body.token.length > 6000) return replyProblem(reply, 400, { detail: "A subtitle selection token is required." });
  reply.header("Cache-Control", "no-store");
  const result = await withProviderContext(req, () => subtitles.file(req.body.token, signalOfRequest(reply)));
  if (result.status !== "ready") return replyProblem(reply, result.status === "expired" ? 410 : 503, { detail: "This subtitle is unavailable. Choose it again after refreshing the list." });
  return reply.type("text/vtt; charset=utf-8").send(result.vtt);
}
