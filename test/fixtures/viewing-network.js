/**
 * @file Peers, channels and signalling for the tests that let the page connect by itself (torrent-tv/meta#574, stage 3): what a
 * browser gives the page, joined to one fake proxy process in memory. No socket is opened and nothing reaches a torrent.
 */

import { bodyFrame, eventFrames, eventFrom, proxySource, readFrame } from "./contract-events.js";
import { pageSocketClass } from "./page-socket.js";
import { problemAnswer } from "./problems.js";
import { later } from "./turns.js";
import { ViewingProcess } from "./viewing-proxy.js";

export const PROXY_ID = "fake-proxy";
const PROBE_EVERY_MS = 500;
const MAX_MESSAGE_BYTES = 262_144;

/** One data channel of the page. What arrives while the page sleeps is counted as received and is handled when it wakes. */
class Channel extends EventTarget {
  readyState = "connecting";
  bufferedAmount = 0;
  sent = [];
  received = 0;
  #held = [];
  constructor(label, network) { super(); Object.assign(this, { label, network }); }
  send(raw) {
    if (this.readyState !== "open") throw new Error("Fake channel is closed");
    this.sent.push(raw);
    const { process } = this;
    setImmediate(() => { if (this.readyState === "open") process.receive(this, raw); });
  }
  open(process) {
    if (this.readyState !== "connecting") return;
    this.process = process;
    this.readyState = "open";
    this.dispatchEvent(new Event("open"));
    process.channelOpened(this);
  }
  deliver(data) {
    setImmediate(() => {
      if (this.readyState !== "open" || this.isSilent) return;
      this.received += 1;
      if (this.network.isAsleep) this.#held.push(data);
      else this.#handle(data);
    });
  }
  handleHeld() { for (const data of this.#held.splice(0)) this.#handle(data); }
  #handle(data) { this.dispatchEvent(new MessageEvent("message", { data })); }
  /** The end of the channel. */
  close() {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.process?.channelClosed(this);
    this.dispatchEvent(new Event("close"));
  }
}

function peerClass(network) {
  return class Peer extends EventTarget {
    channels = [];
    connectionState = "new";
    iceConnectionState = "new";
    iceGatheringState = "complete";
    localDescription = null;
    closed = 0;
    constructor() {
      super();
      network.peers.push(this);
      this.offer = `a=peer:${network.peers.length}\r\n`;
    }
    createDataChannel(label) {
      const channel = new Channel(label, network);
      this.channels.push(channel);
      return channel;
    }
    async createOffer() { return { type: "offer", sdp: this.offer }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async setRemoteDescription() {}
    async addIceCandidate() {}
    async getStats() {
      return new Map(this.channels.map((channel, at) => [`${at}`,
        { type: "data-channel", label: channel.label, messagesReceived: channel.received }]));
    }
    establish(process) {
      if (this.closed) return;
      this.connectionState = "connected";
      this.iceConnectionState = "connected";
      this.dispatchEvent(new Event("connectionstatechange"));
      for (const channel of this.channels) channel.open(process);
    }
    close() {
      if (this.closed) return;
      this.closed += 1;
      this.connectionState = "closed";
      for (const channel of this.channels) channel.close();
    }
  };
}

/** Turns in which the page applies an answer and makes what follows from it. */
const APPLYING_TURNS = 2;

function socketClass(network) {
  const taken = new Set();
  /** Takes an offer once: `give` sends the answer, `refuse` closes the socket. */
  const offered = ({ isControl, proxyId, sdp, give, refuse }) => {
    network.offeredTo.push(proxyId);
    if (isControl) network.controlAttempts.push(Date.now());
    if (network.isServerFull || network.process?.isFull) {
      later(() => { refuse(1013, network.isServerFull ? "server full" : "proxy full"); });
      return;
    }
    if (isControl && !network.opensControl) {
      later(() => { refuse(1008, "attempt over"); });
      return;
    }
    const answer = (process) => {
      const establish = (turns) => {
        if (turns > 0) later(() => { establish(turns - 1); });
        else network.peers.find((peer) => peer.offer === sdp)?.establish(process);
      };
      later(() => {
        give();
        establish(APPLYING_TURNS);
      });
    };
    if (network.process) answer(network.process);
    else network.waiting.push(Object.assign(answer, { give, refuse }));
  };
  return class Socket extends pageSocketClass([], { onOffer: (socket, { id, proxyId, role, description }) => {
    if (taken.has(id)) return;
    taken.add(id);
    socket.says({ proxyConnected: network.process !== null });
    offered({
      isControl: role === "control", proxyId, sdp: description.sdp,
      give: (sdp = "answer") => { if (socket.readyState === 1) socket.answers(sdp, [], id); },
      refuse: (code, reason) => { socket.drops(code, reason); }
    });
  } }) {};
}

/** What lies between the page and the proxies. */
export class Network {
  peers = [];
  /** The process that answers an offer; null while no proxy can be reached. */
  process = null;
  /** Whether a control connection asked for now opens; one that does not fails at once. */
  opensControl = true;
  /** Whether the server has no place for another page. */
  isServerFull = false;
  /** The proxy each offer was made to, in order. */
  offeredTo = [];
  /** When each control connection was asked for. */
  controlAttempts = [];
  /** The offers no process has answered yet: each is called with a process that answers it, and has `give(sdp)` and `refuse(code, reason)`. */
  waiting = [];
  isAsleep = false;
  RTCPeerConnection = peerClass(this);
  WebSocket = socketClass(this);

  /** A process comes to the network and answers the offers that wait for one. */
  arrive(process) {
    this.process = process;
    for (const answer of this.waiting.splice(0)) answer(process);
  }

  /** The open channels, media or control ones, the newest last. */
  open(kind) {
    const label = kind === "control" ? "proxy-control" : "proxy";
    return this.peers.flatMap(({ channels }) => channels).filter((channel) => channel.label === label && channel.readyState === "open");
  }
  /** Ends the newest control channel, and leaves the media one. */
  loseControl() { this.open("control").at(-1).close(); }
  /** Ends every connection. */
  lose() { for (const channel of [...this.open("media"), ...this.open("control")]) channel.close(); }
  wake() {
    this.isAsleep = false;
    for (const { channels } of this.peers) for (const channel of channels) channel.handleHeld();
  }
}

/** The answers a proxy with one prepared film gives; a test replaces or holds single ones. */
function filmAnswers(process) {
  const json = (body) => ({ status: 200, body: JSON.stringify(body) });
  return [
    [/^POST \/api\/sources$/, () => json({ playbackMapVersion: 1, sourceKey: "torrent:abc" })],
    [/^GET \/api\/sources\/[^/]+\/files$/, () => json({ name: "Film", infoHash: "a".repeat(40), files: process.film.files,
      items: process.film.files.map(({ fileIndex }) => ({ fileIndex })) })],
    [/^GET \/api\/sources\/[^/]+\/stats$/, () => json({})],
    [/^POST \/api\/playback-plan$/, () => json({ mode: "hls", audioCodec: process.film.audioTracks[0].codec, videoCodec: "h264", container: "matroska",
      durationSeconds: process.film.durationSeconds, videoWidth: 1280, videoHeight: 720, audioTracks: process.film.audioTracks,
      subtitleTracks: process.film.subtitleTracks, sidecarSubtitles: [] })],
    [/^POST \/api\/transcode-sessions$/, ({ body }) => {
      const { fileIndex } = JSON.parse(body);
      process.sessions.add(process.sessionId);
      process.tellSessions();
      const root = `/transcode/${process.sessionId}`;
      return json({ sessionId: process.sessionId, playlistPath: `${root}/v/720/index.m3u8`, masterPath: `${root}/master.m3u8`,
        variantHeight: 720, offeredHeights: [720], lookaheadSeconds: 30, fileIndex, tracks: { video: true, audio: true } });
    }],
    [/^POST \/api\/transcode-sessions\/[^/]+\/release$/, ({ path }) => {
      if (process.sessions.delete(path.split("/")[3])) process.tellSessions();
      return json({ ok: true });
    }],
    [/^GET \/api\/transcode-sessions\/[^/]+\/progress$/, ({ path, seekId }) => (process.sessions.has(path.split("/")[3])
      ? json({ state: "running", playlistReady: true, ...process.progress, ...(process.namesSeek && { seekId }) })
      : problemAnswer(404, null, { detail: "no such session" }))],
    [/^GET \/api\/link-probe$/, () => ({ status: 200, body: "0".repeat(1_000) })],
    [/^GET \/transcode\/.*\/warm$/, () => ({ status: 204, body: "" })],
    [/^GET \/transcode\/.*\.m3u8$/, () => ({ status: 200, body: "#EXTM3U\n#EXT-X-VERSION:7\n#EXTINF:4,\nsegment-0.m4s\n" })],
    [/^GET \/transcode\//, () => ({ status: 200, body: "media" })],
    [/^POST /, () => json({ ok: true })],
    [/^GET /, () => problemAnswer(404, null, { detail: "nothing here" })]
  ];
}

/** One proxy process on the network. A restarted proxy is a new one. */
export class ProxyProcess {
  /** Every request, in the order of arrival: `{ method, path, query, body, channel, seekId, at }`. */
  requests = [];
  /** Every request and every change of the viewer's facts, as their names in the order of arrival. */
  journal = [];
  /** The answers a test holds back, by `hold`. */
  held = [];
  /** The events that are neither a request nor part of a store. */
  events = [];
  sessions = new Set();
  sessionId = "e79bbd3ac3a5bcba";
  progress = { playbackReadiness: { version: 1, ready: true, reason: "trajectory-safe-now", delaySeconds: 0, reserveSeconds: 6,
    preparedSegments: 10, subtitles: null } };
  /** Whether a progress answer names a seek: the one this process had when the request came. */
  namesSeek = true;
  /** Whether its store says at once which sessions it has. */
  tellsSessions = true;
  /** Whether the server closes the socket of each offer to it because it has no place. */
  isFull = false;
  /** Whether the server says that it is on the viewer's own network. */
  sameNetwork = false;
  /** Whether it sends probes. */
  probes = true;
  film = {
    durationSeconds: 7_200,
    files: [2, 3].map((fileIndex) => ({ fileIndex, name: `Film.E0${fileIndex}.mkv`, kind: "video", length: 1e9 })),
    audioTracks: [{ index: 0, codec: "aac", language: "eng" }, { index: 1, codec: "aac", language: "rus" }],
    subtitleTracks: []
  };
  #holds = [];
  #unanswered = [];
  #overrides = [];
  #answers = filmAnswers(this);
  #probing = new Map();
  #sequence = 0;

  /**
   * @param {{ answers?: boolean, id?: string, now?: () => number }} [options] - `answers`: whether it adopts each seek as it
   *   arrives; `id`: the id the server names it by; `now`: its clock.
   */
  constructor({ answers = true, id = PROXY_ID, now } = {}) {
    this.id = id;
    this.viewing = new ViewingProcess({ id, answers, now, onChange: (facts) => { this.journal.push(...facts); } });
  }

  /** Requests whose method and path, without the query, match. */
  asked(pattern) { return this.requests.filter(({ method, path }) => pattern.test(`${method} ${path}`)); }
  /** Requests that name a place of the film: playlists, segments and what prepares a soundtrack or a quality. */
  get media() { return this.asked(/^GET \/(transcode|stream)/); }
  /** What it was asked to prepare, as `{ output, position }`: the output's part of the path (`a/1`, `v/480`) and the seconds. */
  get preparations() {
    return this.asked(/^GET \/transcode\/.*\/warm$/).map(({ path, query }) => ({
      output: path.split("/").slice(3, 5).join("/"), position: Number(new URLSearchParams(query).get("position"))
    }));
  }
  /** The numbers of the segments it was asked for, in order. */
  get segments() { return this.media.map(({ path }) => /segment-(\d+)\./.exec(path)?.[1]).filter(Boolean).map(Number); }
  /** What only the page before the viewer's stores sent: a seek, a report, a viewer or a choice as a message of its own. */
  get oldForms() {
    return [...this.asked(/^POST .*\/(seek|net-report|viewer)$|^POST \/api\/subtitles$/).map(({ method, path }) => `${method} ${path}`),
      ...this.events.filter(({ type }) => type === "viewer").map(({ type }) => type)];
  }
  get sessionStarts() { return this.asked(/^POST \/api\/transcode-sessions$/); }
  get progressReads() { return this.asked(/^GET \/api\/transcode-sessions\/[^/]+\/progress$/); }

  /** Holds the answers to requests like this back until `release`. */
  hold(pattern) { this.#holds.push(pattern); }
  release() {
    this.#holds = [];
    for (const answer of this.held.splice(0)) answer();
  }
  /** Leaves requests like this without an answer for ever, also after `release`. */
  neverAnswers(pattern) { this.#unanswered.push(pattern); }
  /** Gives requests like this another answer: `({ method, path, body }) => ({ status, headers, body, takesMs })`, until what it returns is called. */
  answerWith(pattern, answer) {
    const override = [pattern, answer];
    this.#overrides.unshift(override);
    return () => { this.#overrides = this.#overrides.filter((one) => one !== override); };
  }

  /** Answers each question for bytes to measure with a transfer of that many bytes in `takesMs`. */
  measuresLinkIn(takesMs) {
    this.answerWith(/^GET \/api\/link-probe$/, ({ query }) =>
      ({ status: 200, body: "0".repeat(Number(new URLSearchParams(query).get("bytes"))), takesMs }));
  }
  /** What it was asked to send for a measurement, and the measurements the page then told it of. */
  get linkProbes() { return this.asked(/^GET \/api\/link-probe$/); }
  get linkSamples() { return this.events.filter(({ type }) => type === "link.sample").map(({ data }) => data); }

  channelOpened(channel) {
    if (channel.label === "proxy-control") {
      const connection = { send: (event) => {
        const text = JSON.stringify(event);
        if (Buffer.byteLength(text) <= MAX_MESSAGE_BYTES) channel.deliver(text);
        else for (const frame of eventFrames(event)) channel.deliver(frame);
      }, close: () => {} };
      channel.viewingEnd = connection;
      this.viewing.connected(connection);
    }
    this.#probing.set(channel, setInterval(() => {
      this.#sequence += 1;
      if (this.probes) this.#send(channel, "link.probe", { seq: this.#sequence, sentAt: Date.now() });
    }, PROBE_EVERY_MS));
  }

  /** Writes the sessions it has into its store. */
  tellSessions() {
    if (this.tellsSessions) this.viewing.write({ sessions: [...this.sessions] });
  }

  /** Ends every session it has. */
  dropSessions() {
    this.sessions.clear();
    this.tellSessions();
  }

  /** Asks the page to move to another quality at once, as a proxy does by itself; 0 takes the question back. */
  asksForHeight(requestedHeight, sessionId = this.sessionId) {
    this.viewing.write({ advice: { sessionId, requestedHeight, requestedUrgent: true, minimumBufferSeconds: 0, servingVerdict: { verdict: "fits" } } });
  }

  channelClosed(channel) {
    clearInterval(this.#probing.get(channel));
    this.#probing.delete(channel);
    if (channel.viewingEnd) this.viewing.disconnected(channel.viewingEnd);
  }

  receive(channel, raw) {
    if (typeof raw !== "string") {
      const { flags, id, payload } = readFrame(raw.buffer ?? raw);
      this.#bodies.set(id, (this.#bodies.get(id) ?? "") + new TextDecoder().decode(payload));
      if (flags & 1) this.#bodyEnded.get(id)?.();
      return;
    }
    const event = JSON.parse(raw);
    const type = String(event.type).replace("courses.webauth.", "");
    if (type === "http.request") void this.#request(channel, event);
    else if (type === "viewer.sync" || type === "viewing.sync" || type === "material.sync") this.viewing.receive(channel.viewingEnd, event);
    else if (type === "link.ping") this.#send(channel, "link.echo", {}, { causationid: event.id });
    else this.events.push({ type, data: event.data, channel });
  }

  #bodies = new Map();
  #bodyEnded = new Map();

  async #request(channel, { id, data }) {
    if (data.bodyBytes > 0) await new Promise((resolve) => { this.#bodyEnded.set(id, resolve); });
    const { path } = data;
    const request = { method: data.method, path, query: data.query, body: this.#bodies.get(id) ?? "", at: Date.now() };
    // Not listed when a failed assertion prints the request: a channel knows the whole network.
    Object.defineProperty(request, "channel", { value: channel });
    Object.defineProperty(request, "seekId", { value: this.viewing.facts.seek?.id ?? null });
    Object.defineProperty(request, "headers", { value: data.headers });
    this.requests.push(request);
    const name = `${request.method} ${path}`;
    this.journal.push(name);
    if (this.#unanswered.some((pattern) => pattern.test(name))) return;
    const answer = () => {
      const [, make] = [...this.#overrides, ...this.#answers].find(([pattern]) => pattern.test(name));
      const { status, headers = {}, body, takesMs = 0 } = make(request);
      this.#send(channel, "http.response", { status, headers }, { causationid: id });
      if (takesMs === 0) {
        channel.deliver(bodyFrame(1, id, body));
        return;
      }
      channel.deliver(bodyFrame(0, id, body.slice(1)));
      setTimeout(() => { channel.deliver(bodyFrame(1, id, body.slice(0, 1))); }, takesMs);
    };
    if (this.#holds.some((pattern) => pattern.test(name))) this.held.push(answer);
    else answer();
  }

  #send(channel, type, data, about) { channel.deliver(JSON.stringify(eventFrom(proxySource(this.id), type, data, about))); }
}
