/** Convert standalone provider text; no video, ffmpeg or torrent is involved. */
export function subtitleVtt(bytes, filename, language = "und") {
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch {
    const encodings = { ru: "windows-1251", uk: "windows-1251", bg: "windows-1251", ja: "shift_jis", zh: "gb18030", el: "windows-1253", tr: "windows-1254", he: "windows-1255", ar: "windows-1256" };
    text = new TextDecoder(encodings[language] ?? "windows-1252").decode(bytes);
  }
  text = text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  if (text.trimStart().startsWith("WEBVTT")) return text.trimStart();
  const ass = /\.(ass|ssa)$/iu.test(filename) || /^\[Events\]/imu.test(text);
  const cues = [];
  if (ass) {
    let columns = null;
    let startAt = -1;
    let endAt = -1;
    let events = false;
    for (const line of text.split("\n")) {
      if (/^\s*\[.*\]\s*$/u.test(line)) { events = /^\s*\[Events\]\s*$/iu.test(line); continue; }
      if (!events) continue;
      if (/^\s*Format:/iu.test(line)) {
        columns = line.split(":").slice(1).join(":").split(",").map(c => c.trim().toLowerCase());
        startAt = columns.indexOf("start");
        endAt = columns.indexOf("end");
        continue;
      }
      if (!columns || !/^\s*Dialogue:/iu.test(line) || columns.at(-1) !== "text") continue;
      const fields = line.replace(/^\s*Dialogue:/iu, "").split(",");
      const start = fields[startAt]?.trim();
      const end = fields[endAt]?.trim();
      if (!/^\d+:\d{2}:\d{2}\.\d{1,2}$/u.test(start ?? "") || !/^\d+:\d{2}:\d{2}\.\d{1,2}$/u.test(end ?? "")) continue;
      const stamp = t => { const [h, m, s] = t.split(":"); return `${h.padStart(2, "0")}:${m}:${s.padEnd(6, "0")}`; };
      // ASS drawing events are not dialogue; positioning and styles cannot be
      // represented completely in the existing native WebVTT renderer.
      const raw = fields.slice(columns.length - 1).join(",");
      if (isDrawing(raw)) continue;
      // Override blocks end at a `}`, so none reaches past the last one.
      const cut = raw.lastIndexOf("}") + 1;
      const clean = (raw.slice(0, cut).replace(/\{[^}]*\}/gu, "") + raw.slice(cut)).replace(/\\[Nn]/gu, "\n").replace(/\\h/gu, " ");
      if (clean.trim()) cues.push(`${stamp(start)} --> ${stamp(end)}\n${escapeText(clean)}`);
    }
  } else {
    for (const block of text.split(/\n\s*\n/gu)) {
      const lines = block.split("\n");
      const at = lines.findIndex(line => /^\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}/u.test(line));
      if (at < 0 || !lines.slice(at + 1).join("\n").trim()) continue;
      const timing = lines[at].match(/^(\d{1,2}:\d{2}:\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2})[,.](\d{3})/u);
      cues.push(`${timing[1].padStart(8, "0")}.${timing[2]} --> ${timing[3].padStart(8, "0")}.${timing[4]}\n${escapeText(lines.slice(at + 1).join("\n"))}`);
    }
  }
  if (!cues.length) throw new Error("subtitle file contains no supported text cues");
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

/** Whether a `{` is followed by a drawing command (`\p1` to `\p9`) before the next `}`. */
function isDrawing(raw) {
  for (let from = 0; from < raw.length;) {
    const close = raw.indexOf("}", from);
    const to = close < 0 ? raw.length : close;
    const part = raw.slice(from, to);
    const open = part.indexOf("{");
    if (open >= 0 && /\\p[1-9]/u.test(part.slice(open + 1))) return true;
    from = to + 1;
  }
  return false;
}

function escapeText(text) {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}
