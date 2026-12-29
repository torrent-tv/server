/**
 * @file Receive forwarded browser console logs and write them to the server
 * log, so they are readable without copy-pasting eruda output off a phone.
 *
 * Strictly a debugging aid: best-effort, size-capped, no storage of its own.
 * Each line is prefixed with `[client `, the client's device/browser tag and
 * short session id. Where the lines are kept is the host's business: on the
 * droplet the server logs to the host journal and rsyslog writes these lines to
 * `/var/log/torrent-tv/client.log`, choosing them by that `[client ` prefix
 * (`infra/host/logs/30-torrent-tv.conf`, `infra` README "Logs"). Changing the
 * prefix moves them into `server.log`.
 */

import { validateActualTrace } from "@torrent-tv/contract/envelope.js";

const MAX_LINES = 50;
const MAX_MSG_LEN = 2000;
const MAX_TAG_LEN = 40;
const MAX_SID_LEN = 16;
const MAX_SIGNAL_SID_LEN = 36;
const MAX_TS_LEN = 16;
const MAX_LEVEL_LEN = 8;

/**
 * @param {unknown} value
 * @param {number} maxLen
 * @returns {string}
 */
function safeString(value, maxLen) {
  const s = typeof value === "string" ? value : "";
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * Replace control characters (newlines, escapes, etc.) with spaces so a
 * forwarded line cannot inject fake log lines or terminal escape sequences.
 *
 * @param {string} s
 * @returns {string}
 */
function sanitizeLine(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? " " : s[i];
  }
  return out;
}

/** Retain a validated v2 record whole; never echo an invalid trace payload. */
function traceMessage(value) {
  const marker = "[wait-trace]";
  const prefix = marker + " ";
  if (typeof value !== "string" || !value.includes(marker)) return safeString(value, MAX_MSG_LEN);
  if (!value.startsWith(prefix) || value.indexOf(marker, prefix.length) !== -1) return "[wait-trace-loss] reason=invalid-record";
  if (value.length > MAX_MSG_LEN) return "[wait-trace-loss] reason=size";
  try {
    const record = JSON.parse(value.slice(prefix.length));
    if (record?.version === 1) return safeString(value, MAX_MSG_LEN);
    return validateActualTrace(record) || record.producer !== "browser" ||
      record.page !== undefined && record.page !== record.incarnation
      ? "[wait-trace-loss] reason=invalid-record" : prefix + JSON.stringify(record);
  } catch {
    return "[wait-trace-loss] reason=invalid-json";
  }
}

/**
 * POST /api/client-logs
 *
 * Body: { sessionId, tag, userAgent, signalSessionId, seq, lines: [{ level, ts, msg }] }
 *
 * `signalSessionId` is the WebRTC signalling session id — the same id the
 * proxy prints as `[webrtc] Session <id>` — so a proxy-side session id greps
 * straight to this client's lines. Absent until the page opens a WebRTC
 * session (and it changes on reconnect).
 *
 * `seq` numbers the page's sends and is printed as `batch=<seq>`. The proxy
 * prints the same number, so a batch that reached neither side shows as a gap,
 * and one the proxy took without being able to acknowledge shows on both.
 *
 * @param {import("fastify").FastifyRequest} req
 * @param {import("fastify").FastifyReply} reply
 * @returns {Promise<void>}
 */
export async function handleApiClientLogsPost(req, reply) {
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
  const tag = safeString(body.tag, MAX_TAG_LEN) || "Unknown/Unknown";
  const sessionId = safeString(body.sessionId, MAX_SID_LEN) || "????????";
  const signalSessionId = safeString(body.signalSessionId, MAX_SIGNAL_SID_LEN);
  const lines = Array.isArray(body.lines) ? body.lines.slice(0, MAX_LINES) : [];
  const batch = Number.isSafeInteger(body.seq) && body.seq > 0 ? ` batch=${body.seq}` : "";

  const prefix = signalSessionId
    ? `[client ${sanitizeLine(tag)} ${sanitizeLine(sessionId)} sig=${sanitizeLine(signalSessionId)}${batch}]`
    : `[client ${sanitizeLine(tag)} ${sanitizeLine(sessionId)}${batch}]`;
  for (const line of lines) {
    const entry = line && typeof line === "object" ? line : {};
    const level = sanitizeLine(safeString(entry.level, MAX_LEVEL_LEN)) || "log";
    const ts = sanitizeLine(safeString(entry.ts, MAX_TS_LEN));
    const msg = sanitizeLine(traceMessage(entry.msg));
    console.log(`${prefix} ${ts} ${level}: ${msg}`);
  }

  return reply.code(204).send();
}
