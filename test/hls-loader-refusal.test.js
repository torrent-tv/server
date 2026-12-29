import assert from "node:assert/strict";
import test from "node:test";
import Hls from "hls.js";
import { fixedOutputErrorController } from "../public/domain/hls-load-control.js";
import { lastProxyRefusal } from "../public/domain/proxy-refusal.js";
import { waitTrace } from "../public/domain/wait-trace.js";
import { createWebRtcHlsLoader } from "../public/domain/webrtc-hls-loader.js";
import { fragment, initSegment, listedFragment } from "./fixtures/mp4-fragment.js";

// The loader every playlist and fragment passes checks the body before hls.js gets it (torrent-tv/meta#588). A refused
// body ends that load: hls.js is told once that asking again is of no use, and the log says what the body states.
// What hls.js reads of a page and Node lacks: its global by this name, and the page's address.
globalThis.self ??= globalThis;
globalThis.location ??= { href: "http://localhost/" };
const PLAYLIST = "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n" +
  "#EXTINF:4.000000,\nsegment-00000.ts\n#EXT-X-ENDLIST\n";
const MASTER = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=400000,AVERAGE-BANDWIDTH=400000,RESOLUTION=640x360\nv/360/index.m3u8\n";
const skipping = text => text.replace("#EXT-X-VERSION", "#EXT-X-SKIP:SKIPPED-SEGMENTS=9\n#EXT-X-VERSION");
const LISTS_ONE = fragment({ runs: [{ flags: 0xf01, rows: [[3750, 16, 0, 0]], count: 100_000 }] }, Buffer.alloc(16));
const bufferOf = bytes => new Uint8Array(bytes).buffer;

const settled = () => new Promise(resolve => setImmediate(resolve));
const answerWith = body => ({ ok: true, status: 200, transferMs: 100, text: async () => body, arrayBuffer: async () => body });

/** Every line the page writes to the console. */
function recordLog(t) {
  const lines = [];
  for (const level of ["debug", "info", "log", "warn", "error"]) {
    t.mock.method(console, level, (...args) => { lines.push(args.map(String).join(" ")); });
  }
  return lines;
}

/** One load through the loader, with every callback hls.js would get. */
async function load(t, body, path = "/transcode/a/v/360/segment-00000.mp4") {
  const lines = recordLog(t);
  const calls = [];
  const context = { url: `http://webrtc-proxy${path}`, responseType: typeof body === "string" ? "text" : "arraybuffer" };
  const linkSamples = [];
  const transport = { fetch: async () => answerWith(body), sendLinkSample: sample => { linkSamples.push(sample); } };
  const Loader = createWebRtcHlsLoader(transport, "viewer", { present: { id: "seek-2" }, untilAnswered: async () => {} });
  new Loader().load(context, {}, {
    onSuccess: (response, ...rest) => calls.push({ kind: "success", response, rest }),
    onError: (error, given, details) => calls.push({ kind: "error", error, context: given, details }),
    onTimeout: () => calls.push({ kind: "timeout" })
  });
  await settled();
  return { calls, context, linkSamples, refusedLines: lines.filter(line => line.includes("refused")) };
}

const REFUSED = [
  ["a playlist with a tag the proxy does not write", skipping(PLAYLIST), "/transcode/a/v/360/index.m3u8", ["#EXT-X-SKIP"]],
  ["a playlist with a duration no timer holds", PLAYLIST.replace("DURATION:4", "DURATION:2147484"), "/transcode/a/v/360/index.m3u8",
    ["2147484", "2147483"]],
  ["a fragment that states more samples than it lists", bufferOf(LISTS_ONE), "/transcode/a/v/360/segment-00000.mp4",
    ["trun states 100000 samples; its box holds 1"]]
];

for (const [name, body, path, said] of REFUSED) {
  test(`${name} never reaches hls.js, which is told once that asking again is of no use`, async t => {
    const { calls, context } = await load(t, body, path);
    assert.deepEqual(calls.map(call => call.kind), ["error"]);
    const [{ error, details }] = calls;
    assert.equal(calls[0].context, context);
    assert.equal(error.code, 0);
    assert.equal(details.canRetry, false);
    assert.equal(details.status, 200);
    assert.equal(details.reason, error.text);
    for (const part of said) assert.ok(error.text.includes(part), `${part} in ${error.text}`);
  });

  test(`${name} writes one log line with its path and what it states`, async t => {
    const { calls, refusedLines } = await load(t, body, path);
    assert.equal(refusedLines.length, 1, refusedLines.join("\n"));
    assert.ok(refusedLines[0].startsWith(`[torrent-tv][hls-loader] refused ${path}`), refusedLines[0]);
    for (const part of said) assert.ok(refusedLines[0].includes(part), `${part} in ${refusedLines[0]}`);
    assert.equal(lastProxyRefusal(), calls[0].error?.text, "the failure's own log line repeats the reason");
  });
}

test("a refused fragment is no measurement of the link, and an accepted one is", async t => {
  assert.equal((await load(t, bufferOf(LISTS_ONE))).linkSamples.length, 0);
  assert.equal((await load(t, bufferOf(listedFragment(4, 16)))).linkSamples.length, 1);
});

test("the wait trace of a refused body ends as refused", async t => {
  const saved = { ...waitTrace };
  const records = [];
  try {
    Object.assign(waitTrace, { enabled: true, current: null, id: () => "opening", emit: record => records.push(record) });
    waitTrace.begin("file");
    await load(t, bufferOf(LISTS_ONE));
    assert.deepEqual(records.filter(record => record.phase === "end").map(({ outcome, status }) => [outcome, status]), [["refused", 200]]);
  } finally { Object.assign(waitTrace, saved); }
});

for (const [name, body] of [
  ["a media playlist", PLAYLIST],
  ["a master playlist", MASTER],
  ["an init segment", bufferOf(initSegment())],
  ["a fragment", bufferOf(listedFragment(4, 16))]
]) {
  test(`${name} the proxy writes reaches hls.js as it came`, async t => {
    const copy = typeof body === "string" ? body : body.slice(0);
    const { calls, context, refusedLines } = await load(t, body);
    assert.deepEqual(calls.map(call => call.kind), ["success"]);
    assert.equal(calls[0].response.data, body);
    assert.deepEqual(body, copy);
    assert.equal(calls[0].response.url, context.url);
    assert.deepEqual(refusedLines, []);
  });
}

test("a body that would be refused, of a load hls.js has given up, is neither reported nor logged", async t => {
  const lines = recordLog(t);
  let arrive;
  const Loader = createWebRtcHlsLoader({ fetch: async () => ({ ok: true, status: 200,
    arrayBuffer: () => new Promise(resolve => { arrive = resolve; }) }) });
  const loader = new Loader();
  const calls = [];
  loader.load({ url: "http://webrtc-proxy/segment.mp4", responseType: "arraybuffer" }, {},
    { onSuccess: () => calls.push("success"), onError: () => calls.push("error") });
  await settled();
  loader.abort();
  arrive(bufferOf(LISTS_ONE));
  await settled();
  assert.deepEqual(calls, []);
  assert.deepEqual(lines.filter(line => line.includes("refused")), []);
});

// The installed hls.js over the loader. No media is attached: this is about what it asks for.
for (const [name, bodies, refusedPath, details] of [
  ["master", { "/a/index.m3u8": skipping(MASTER), "/a/v/360/index.m3u8": PLAYLIST }, "/a/index.m3u8", "manifestLoadError"],
  ["variant", { "/a/index.m3u8": MASTER, "/a/v/360/index.m3u8": skipping(PLAYLIST) }, "/a/v/360/index.m3u8", "levelLoadError"]
]) {
  test(`hls.js ends on a refused ${name} playlist and does not ask for it again`, { timeout: 10_000 }, async t => {
    recordLog(t);
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const asked = [];
    const loader = createWebRtcHlsLoader({ fetch: async path => { asked.push(path); return answerWith(bodies[path]); } });
    const hls = new Hls({ enableWorker: false, loader, errorController: fixedOutputErrorController(Hls.DefaultConfig.errorController) });
    try {
      const errors = [];
      hls.on(Hls.Events.ERROR, (_event, data) => errors.push([data.details, data.fatal, data.outputTerminal]));
      hls.loadSource("http://webrtc-proxy/a/index.m3u8");
      // Two minutes of the player's own waits, a second at a time.
      for (let second = 0; second < 120; second += 1) {
        await settled();
        t.mock.timers.tick(1000);
      }
      assert.deepEqual(errors, [[details, true, true]]);
      assert.equal(asked.filter(path => path === refusedPath).length, 1);
    } finally { hls.destroy(); }
  });
}
