import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import Fastify from "fastify";
import fastifyCors from "@fastify/cors";
import fastifyHelmet from "@fastify/helmet";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { MAX_MESSAGE_BYTES } from "@torrent-tv/contract/envelope.js";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import getPort from "get-port";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProxyClientsStore } from "./store/proxy-clients-store.js";
import { createProxyTunnelServer } from "./services/proxy-tunnel-server.js";
import { createReachabilityProber } from "./services/reachability-prober.js";
import { handleApiProxyClientsHealthGet } from "./routes/api/proxy-clients/health/get.js";
import { handleApiProxyClientsChoosePost } from "./routes/api/proxy-clients/choose/post.js";
import { handleApiProxyClientsSeenPost } from "./routes/api/proxy-clients/seen/post.js";
import { handleApiProxyClientsCanServePost } from "./routes/api/proxy-clients/can-serve/post.js";
import { handleApiClientLogsPost } from "./routes/api/client-logs/post.js";
import { handleWsProxyTunnel, judgePublicHost, publicHostProblem } from "./routes/ws/proxy-tunnel/get.js";
import { handleWsBrowserSignal } from "./routes/ws/browser-signal/get.js";
import { createPageStores } from "./services/page-stores.js";
import { createInstanceRole } from "./services/instance-role.js";
import { publishRelease } from "./services/static-release.js";
import { CONNECT_TIMEOUT_MS } from "./public/domain/connect-deadline.js";
import { ExclusiveCache } from "./services/cache/ExclusiveCache.js";
import { handleHealthGet } from "./routes/health/get.js";
import { handleHealthzGet } from "./routes/healthz/get.js";
import { handleEnvGet } from "./routes/env/get.js";
import { handleVendorHlsGet } from "./routes/vendor/hls/get.js";
import { boundUnitReads } from "./utils/hls-js-file.js";
import { replyError, replyNotFound, replyProblem } from "./utils/reply-problem.js";
import { createMetadata } from "./services/metadata/create-metadata.js";
import { DiskCache } from "./services/cache/DiskCache.js";
import { MetadataCache } from "./services/metadata/MetadataCache.js";
import { createSubtitles } from "./services/subtitles/create-subtitles.js";
import { handleApiSubtitlesSearchPost } from "./routes/api/subtitles/search/post.js";
import { handleApiSubtitlesFilePost } from "./routes/api/subtitles/file/post.js";
import {
  IDENTIFY_BODY_LIMIT,
  handleApiMetadataIdentifyPost
} from "./routes/api/metadata/identify/post.js";
import { CONTAINER_BODY_LIMIT, handleApiMetadataContainerPost } from "./routes/api/metadata/container/post.js";
import {
  EPISODES_BODY_LIMIT,
  handleApiMetadataEpisodesPost
} from "./routes/api/metadata/episodes/post.js";
import { handleApiMetadataImageGet } from "./routes/api/metadata/image/get.js";
import { handleApiMetadataCoverGet } from "./routes/api/metadata/cover/get.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);
const { version } = require("./package.json");
const publicRoot = path.resolve(__dirname, "./public");
const vendorRoot = path.resolve(__dirname, "./node_modules/hls.js/dist");
// Changed before anything else starts: a file of hls.js that cannot be changed ends the start, and `--check` with it.
const hlsJs = boundUnitReads(readFileSync(path.join(vendorRoot, "hls.min.js"), "utf8"));
const hlsJsEtag = `"${createHash("sha256").update(hlsJs).digest("base64url")}"`;
const mediaChromeRoot = path.resolve(__dirname, "./node_modules/media-chrome/dist");
const contractRoot = path.resolve(__dirname, "./node_modules/@torrent-tv/contract");
const tinybaseRoot = path.resolve(__dirname, "./node_modules/tinybase/min");

const preferredPort = Number(process.env.PORT ?? 8080);
const serverToken = process.env.PROXY_TOKEN ?? "";
// The host a proxy signs its identity proof over; the tunnel route compares it with the proof.
const publicHost = process.env.SERVER_PUBLIC_HOST ?? "";

const app = Fastify({
  bodyLimit: 10 * 1024 * 1024,
  // An address that cannot be decoded reaches no route and not the error handler below.
  frameworkErrors: replyError,
  // While it closes, Fastify would answer every request itself, health too, in a form of its own; the hook below answers instead.
  return503OnClosing: false
});
app.setErrorHandler(replyError);
app.setNotFoundHandler(replyNotFound);
const shutdownTimeoutMs = 10_000;
const shutdownState = {
  isShuttingDown: false
};

const clientsStore = createProxyClientsStore();
const tunnelServer = createProxyTunnelServer();
// The stores of the pages that connect, and between them and the proxies the tunnels' stores.
const pageStores = createPageStores({
  createReader,
  createWriter,
  log: (line) => console.log(line),
  now: () => Date.now(),
  isConnected: (proxyId) => tunnelServer.isConnected(proxyId),
  onOffersChanged: (proxyId) => tunnelServer.offersChanged(proxyId),
  onSocketsChanged: () => tunnelServer.noteStores()
});
tunnelServer.setPageStores(pageStores);
const cacheMiB = Number(process.env.SERVER_CACHE_MIB ?? 1024);
if (!Number.isSafeInteger(cacheMiB) || cacheMiB < 16 || cacheMiB > 16384) throw new Error("SERVER_CACHE_MIB must be an integer from 16 to 16384");
const reserveMiB = Number(process.env.SERVER_CACHE_RESERVE_MIB ?? 256);
if (!Number.isSafeInteger(reserveMiB) || reserveMiB < 0 || reserveMiB > 16384) throw new Error("SERVER_CACHE_RESERVE_MIB must be an integer from 0 to 16384");
// Opened only while this instance serves: the other slot shares the directory.
const diskCache = process.env.SERVER_CACHE_DIR
  ? new ExclusiveCache(() => new DiskCache({ directory: process.env.SERVER_CACHE_DIR, budgetBytes: cacheMiB * 1024 ** 2, reserveBytes: reserveMiB * 1024 ** 2 }))
  : null;
const subtitleCache = diskCache?.namespace("subtitles") ?? new MetadataCache({ budgetBytes: 8 * 1024 ** 2, maxEntryBytes: 4 * 1024 ** 2 });
const subtitles = createSubtitles(subtitleCache);
const { service: metadata, images: metadataImages, covers: adultCovers, containers: containerRecords } = createMetadata({
  token: process.env.TMDB_READ_TOKEN?.trim() || null,
  theporndbKey: process.env.THEPORNDB_API_KEY?.trim() || null,
  stashdbKey: process.env.STASHDB_API_KEY?.trim() || null,
  cache: diskCache?.namespace("tmdb"),
  animeCache: diskCache?.namespace("anilist"),
  containerCache: diskCache?.namespace("container")
});
app.addHook("onClose", async () => { await diskCache?.stop(); });

// Which of the two slots serves, and the handover between them at a release
// (services/instance-role.js). Without SERVER_PEER this instance serves alone.
const slot = process.env.SERVER_SLOT ?? "solo";
const role = createInstanceRole({
  slot,
  version,
  peerUrl: process.env.SERVER_PEER ? `ws://${process.env.SERVER_PEER}/internal/hand-over` : null,
  tunnelServer,
  signalHub: pageStores,
  connectDeadlineMs: CONNECT_TIMEOUT_MS,
  async onServe() {
    await diskCache?.start();
    if (process.env.STATIC_VOLUME_DIR && process.env.STATIC_RELEASE) {
      try {
        await publishRelease({ volumeDir: process.env.STATIC_VOLUME_DIR, release: process.env.STATIC_RELEASE });
      } catch (error) {
        console.error(`[static] could not publish release ${process.env.STATIC_RELEASE}: ${error?.message ?? error}`);
      }
    }
  },
  async onLeave() {
    await diskCache?.stop();
  }
});
tunnelServer.setConnectionHandler((proxyId, connected) => {
  role.onProxyConnection(proxyId, connected);
});
tunnelServer.setRefusalHandler(() => {
  role.onTunnelRefused();
});

// Dial-back reachability probe: when a proxy writes its UPnP-mapped endpoint,
// connect to it from the droplet to verify it is reachable from the internet.
const reachabilityProber = createReachabilityProber({ clientsStore, tunnelServer });
tunnelServer.setEndpointHandler((proxyId, endpoint) => {
  void reachabilityProber.probe(proxyId, endpoint);
});
reachabilityProber.start();
app.addHook("onClose", async () => {
  reachabilityProber.stop();
});

await app.register(fastifyWebsocket, {
  options: {
    // `ws` closes the socket of a larger message with 1009 before it is parsed.
    maxPayload: MAX_MESSAGE_BYTES,
    // It keeps a buffer for each piece of a message it has not read whole, and closes a socket with more of them with 1008.
    // Fragments: the largest message in pieces of 1 KiB (chosen).
    maxFragments: MAX_MESSAGE_BYTES / 1024,
    // Reads: in pieces of 512 bytes, below the 536 of the default TCP segment over IPv4 (RFC 9293, 3.7.1).
    maxBufferedChunks: MAX_MESSAGE_BYTES / 512
  },
  // The errors of every WebSocket route: one its handler throws and one `ws`
  // raises for a frame it does not take. For the second `ws` has already begun
  // to close with the code of the error; the plugin's own handler would end
  // the connection at once, and the close frame could be lost with it.
  errorHandler(error, socket, req) {
    req.log.error(error);
    if (socket.readyState < 2 /* CLOSING */) {
      socket.terminate();
    }
  }
});

// An instance that does not serve answers 503, and nginx sends the request to
// the other slot. Health and the handover itself are always answered; proxy
// tunnels are accepted by the instance taking over before it serves pages.
// The route the router matched decides, never the text of the request target:
// one route can be written in several ways (`server-handover`). A path no route
// has leaves it undefined and is treated as a page.
app.addHook("onRequest", (req, reply, done) => {
  const route = req.routeOptions.url;
  if (route === "/health" || route === "/healthz") {
    done();
    return;
  }
  // The handover is for the peer slot alone, which connects directly. nginx
  // marks everything it forwards with the client's address, and an instance
  // without a peer expects no handover at all.
  if (route === "/internal/hand-over") {
    if (process.env.SERVER_PEER && !req.headers["x-forwarded-for"] && !req.headers["x-real-ip"]) {
      done();
      return;
    }
    replyNotFound(req, reply);
    return;
  }
  if (shutdownState.isShuttingDown) {
    replyProblem(reply, 503, { detail: "This server is shutting down." });
    return;
  }
  const accepted = route === "/ws/proxy-tunnel" ? role.acceptsTunnels() : role.acceptsPages();
  if (accepted) {
    done();
    return;
  }
  replyProblem(reply, 503, { detail: "This server instance is not serving." });
});

// A route of a WebSocket. Asked without an upgrade it is no route, which the plugin would answer without a problem.
const webSocketRoute = (url, wsHandler) => app.route({ method: "GET", url, wsHandler, handler: replyNotFound });

webSocketRoute("/internal/hand-over", (socket) => role.acceptPeer(socket));

await app.register(fastifyHelmet, {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "https://cdn.jsdelivr.net", "'unsafe-inline'", "'unsafe-eval'"],
      // `blob:` for the cover a video file carries inside it, which the page
      // receives from its proxy and shows from memory (meta#139).
      imgSrc: ["'self'", "data:", "blob:", "https://cdn.jsdelivr.net"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'", "data:"],
      workerSrc: ["'self'", "blob:"],
      connectSrc: ["'self'", "http:", "https:"],
      mediaSrc: ["'self'", "http:", "https:", "blob:"]
    }
  }
});
// OPTIONS without both headers of a preflight is none (Fetch, "CORS-preflight request"): it goes on to the plugin's own route,
// which answers it as an address without a route. The plugin's `strictPreflight` would answer it 400 as plain text.
await app.register(fastifyCors, {
  delegator: (req, done) => done(null, {
    origin: true,
    methods: ["GET", "POST", "OPTIONS"],
    preflight: Boolean(req.headers.origin && req.headers["access-control-request-method"])
  })
});

webSocketRoute("/ws/proxy-tunnel", (socket, req) =>
  handleWsProxyTunnel(socket, req, { tunnelServer, clientsStore, serverToken, publicHost })
);

webSocketRoute("/ws/browser-signal", (socket, req) =>
  handleWsBrowserSignal(socket, req, { pageStores })
);

app.get("/api/proxy-clients/health", async (req, reply) =>
  handleApiProxyClientsHealthGet(req, reply, { clientsStore, tunnelServer })
);
// Which proxy a viewer should connect to, chosen here from the table every
// proxy keeps current over its tunnel; the page names its film and is told
// one proxy (torrent-tv/meta#36).
app.post("/api/proxy-clients/choose", async (req, reply) =>
  handleApiProxyClientsChoosePost(req, reply, { clientsStore, tunnelServer })
);
// Whether this server holds a tunnel for a proxy id, asked by a page that watches
// through that proxy (torrent-tv/meta#541).
app.post("/api/proxy-clients/seen", async (req, reply) =>
  handleApiProxyClientsSeenPost(req, reply, { tunnelServer })
);
// Which proxies could sustain a file the browser already has a description of.
// Asked only after one has refused it, so the viewer is sent somewhere that
// works instead of being shown an error on the one they happened to land on.
app.post("/api/proxy-clients/can-serve", async (req, reply) =>
  handleApiProxyClientsCanServePost(req, reply, { clientsStore, tunnelServer })
);

// Browser console-log forwarder (debugging aid; writes client logs to the
// server container log so iPhone/eruda logs need not be copy-pasted).
app.post("/api/client-logs", async (req, reply) => handleApiClientLogsPost(req, reply));

// What a release is — poster, title, episode names — from TMDB, through this
// server so that the browser never talks to a third party and the token stays
// here. Never on the playback path: every answer may be late, absent or refused.
app.post("/api/metadata/identify", { bodyLimit: IDENTIFY_BODY_LIMIT }, async (req, reply) =>
  handleApiMetadataIdentifyPost(req, reply, { metadata, containerRecords })
);
app.post("/api/metadata/container", { bodyLimit: CONTAINER_BODY_LIMIT }, async (req, reply) =>
  handleApiMetadataContainerPost(req, reply, { containerRecords })
);
app.post("/api/metadata/episodes", { bodyLimit: EPISODES_BODY_LIMIT }, async (req, reply) =>
  handleApiMetadataEpisodesPost(req, reply, { metadata })
);
app.get("/api/metadata/image/:size/:file", async (req, reply) =>
  handleApiMetadataImageGet(req, reply, { images: metadataImages })
);
app.get("/api/metadata/cover/:source/:id", async (req, reply) =>
  handleApiMetadataCoverGet(req, reply, { covers: adultCovers })
);
app.post("/api/subtitles/search", { bodyLimit: 4096 }, async (req, reply) => handleApiSubtitlesSearchPost(req, reply, { subtitles }));
app.post("/api/subtitles/file", { bodyLimit: 8192 }, async (req, reply) => handleApiSubtitlesFilePost(req, reply, { subtitles }));

app.get("/health", async (req, reply) =>
  handleHealthGet(req, reply, { shutdownState, version, role, diskDirectory: diskCache ? process.env.SERVER_CACHE_DIR : null, diskReserveBytes: reserveMiB * 1024 ** 2 })
);
app.get("/healthz", async (req, reply) => handleHealthzGet(req, reply, { shutdownState, version, role }));

app.get("/about", (_req, reply) => reply.sendFile("about.html"));

app.get("/env.js", async (req, reply) => handleEnvGet(req, reply, { version }));

// Taken by the router before the static folder of the other files of hls.js below.
app.get("/vendor/hls.min.js", async (req, reply) => handleVendorHlsGet(req, reply, { hlsJs, etag: hlsJsEtag }));

await app.register(fastifyStatic, {
  root: publicRoot,
  prefix: "/",
  serveDotFiles: true,
  // Force browsers to revalidate cached assets on every request via
  // ETag/If-None-Match (ETag is enabled by @fastify/static by default).
  // Without this, ES modules were cached for hours, making deploys invisible
  // on returning devices. Unchanged files still return a cheap 304.
  cacheControl: false,
  // @fastify/static v10 changed the setHeaders callback to receive the Fastify
  // reply (was the raw ServerResponse in v9), so use reply.header(), not
  // res.setHeader().
  setHeaders: (reply) => {
    reply.header("Cache-Control", "no-cache, must-revalidate");
  }
});
await app.register(fastifyStatic, {
  root: vendorRoot,
  prefix: "/vendor/",
  decorateReply: false
});
await app.register(fastifyStatic, {
  root: mediaChromeRoot,
  prefix: "/vendor/media-chrome/",
  decorateReply: false
});
// The import map of index.html leads to these two.
await app.register(fastifyStatic, {
  root: contractRoot,
  prefix: "/vendor/contract/",
  decorateReply: false
});
await app.register(fastifyStatic, {
  root: tinybaseRoot,
  prefix: "/vendor/tinybase/",
  decorateReply: false
});

async function shutdown(signal) {
  if (shutdownState.isShuttingDown) {
    return;
  }
  shutdownState.isShuttingDown = true;
  console.log(`[server] Received ${signal}, shutting down...`);

  const forceTimer = setTimeout(() => {
    console.error("[server] Graceful shutdown timeout exceeded, forcing exit.");
    process.exit(1);
  }, shutdownTimeoutMs);
  forceTimer.unref();

  try {
    await app.close();
    clearTimeout(forceTimer);
    console.log("[server] Graceful shutdown complete.");
    process.exit(0);
  } catch (error) {
    clearTimeout(forceTimer);
    app.log.error(error);
    process.exit(1);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});

function buildPortCandidates(startPort, maxAttempts = 51) {
  const ports = [];
  for (let index = 0; index < maxAttempts; index += 1) {
    ports.push(startPort + index);
  }
  return ports;
}

// `--check` (the image's build check): every module is loaded and every
// plugin and route registered, then the process exits without picking a port,
// listening or taking the instance role.
if (process.argv.includes("--check")) {
  await app.ready();
  console.log("[server] check: every module loaded; not listening");
  await app.close();
  process.exit(0);
}

try {
  const port = await getPort({
    port: buildPortCandidates(preferredPort)
  });
  await app.listen({ port, host: "0.0.0.0" });
  console.log(`[server] Listening on http://localhost:${port}`);
  const judgedPublicHost = judgePublicHost(publicHost);
  if (judgedPublicHost.state !== "host") {
    console.warn(`[server] ${publicHostProblem(judgedPublicHost)}: every proxy with a k1- id is refused at the tunnel`);
  }
  console.log(`[server] Token validation: ${serverToken ? "enabled" : "disabled (PROXY_TOKEN not set)"}`);
  // After listening, so a peer that starts at the same moment always reaches
  // whichever of the two listened first.
  await role.start();
} catch (error) {
  console.error(error);
  process.exit(1);
}
