/**
 * @file The page's side of one attempt to connect a peer to a proxy
 * (`openspec/specs/signalling-stores`).
 *
 * The attempt has one offer, kept in a store this session alone writes
 * (`connecting.sync`): its description, and the local candidates as the browser
 * finds them. The server says in a store of its own (`signalling.sync`) whether
 * the proxy has a tunnel and what it has answered. Both go over a socket, and
 * THE ATTEMPT OUTLIVES ITS SOCKET: another one gets the same offer for the same
 * peer, so a server that is replaced ends nothing. Only the owner's deadline
 * does, or an answer that says there is nothing to wait for.
 *
 * The media peer and the control peer each run their own session, so their
 * sockets never depend on each other. A peer supplies what differs between them:
 * - `createPeer(offerId)` returns the RTCPeerConnection to negotiate;
 * - `acceptCandidate(candidate, disposition)` is its remote-candidate filter;
 * - `trace(step, info)` records a step and may return a function that ends it.
 *
 * `answered` is a promise the owner may wait on: it resolves once the answer and
 * the candidates that came with it are applied, and never settles when the
 * session fails or closes first.
 */

import { fitSignal } from "@torrent-tv/contract/bounds.js";
import { createDropLog, logText, read, sourceOf, write } from "@torrent-tv/contract/envelope.js";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { viewerError } from "../viewer-failure.js";
import { RECONNECT_BACKOFF_MS } from "./delivery-deadline.js";

/** The events the server sends: its own store, and what its replica asks of the page's. */
const SERVER_EVENTS = ["connecting.sync", "signalling.sync"];
/** How much of a proxy's id a line holds. */
const LOGGED_ID_LENGTH = 8;

/** What a session takes from the browser and the contract, for its owners. */
export const PAGE_PARTS = {
  createReader,
  createWriter,
  log: (line) => { console.debug(line); },
  warn: (line) => { console.warn(line); },
  now: () => performance.now(),
  setTimer: (act, ms) => setTimeout(act, ms),
  clearTimer: (timer) => { clearTimeout(timer); }
};

/** A candidate of the page's own network is the first to be left out of an offer that is too large. */
const rankOf = ({ candidate }) => (/ typ host\b/.test(candidate) ? 1 : 0);

export class SignallingSession {
  #options;
  /** Another one for each session: the server must not learn which viewer connects. */
  #source = sourceOf("viewers", crypto.randomUUID());
  #writer = null;
  #reader = null;
  #drops;
  /** The open or opening socket with its connection of the stores. */
  #link = null;
  #retry = null;
  /** When the last open socket closed, until another one is open. */
  #closedAt = null;
  #pc = null;
  /** The attempt has ended: it failed, or its owner closed it. */
  #isOver = false;
  #isConnected = false;
  /** The description sent with the offer, and every local candidate the store has not refused; null before the first offer. */
  #description = null;
  #localCandidates = [];
  /** How many candidates of each rank did not fit into the offer. */
  #leftOut = [];
  /** The SDP of the answer that is applied, or is being applied. */
  #answerSdp = null;
  #remoteSet = false;
  /** The remote candidates taken so far, by what they say. */
  #taken = new Set();
  /** Those that wait for the peer, in order. */
  #waiting = [];
  #isApplying = false;
  /** When the server said that the proxy has no tunnel, until it says that there is one. */
  #offlineAt = null;
  #resolveAnswered;
  #answered = new Promise(resolve => { this.#resolveAnswered = resolve; });
  #opening;
  #openingSession;
  #openingExchange;
  #openingCandidates;

  /** The id of the offer, which names this connection in the logs of the page, the server and the proxy. */
  offerId = crypto.randomUUID();

  /**
   * @param {{
   *   proxyId: string,
   *   role: "media" | "control",
   *   createReader: typeof createReader,
   *   createWriter: typeof createWriter,
   *   log: (line: string) => void,
   *   warn: (line: string) => void,
   *   now: () => number,
   *   setTimer: (act: () => void, ms: number) => unknown,
   *   clearTimer: (timer: unknown) => void,
   *   createPeer: (offerId: string) => RTCPeerConnection,
   *   acceptCandidate: (candidate: object, disposition: "apply" | "buffer") => boolean,
   *   trace?: (step: string, info?: object) => ((result: object) => void) | void,
   *   onCandidateRefused?: (error: unknown, candidate: object, disposition: "buffered" | "trickled") => void,
   *   onFail: (error: Error) => void,
   *   opening?: object, openingPeer?: string, openingResource?: string
   * }} options `now` measures the times in the lines; the stores stamp their facts by the clock of the library.
   */
  constructor(options) {
    this.#options = options;
    this.#opening = options.opening;
    this.#drops = createDropLog({ from: "server", warn: options.warn });
  }

  /** Resolves with no value once the answer and the candidates that came with it are applied. */
  get answered() { return this.#answered; }

  /** Open the socket and make the peer and its offer. Throws when the browser refuses to create one of them. */
  open() {
    const { log } = this.#options;
    this.#openingSession = this.#observe("A2.2.1");
    this.#writer = this.#options.createWriter({ type: "connecting.sync", log });
    this.#reader = this.#options.createReader({
      type: "signalling.sync", log,
      onChange: facts => { this.#onFacts(facts); },
      onRefused: ({ fact, reason }) => { this.#fail(new Error(`The server wrote a bad fact (${logText(fact)}: ${reason}).`)); }
    });
    this.#openSocket();
    this.#openingExchange = this.#observe("A2.2", { role: "envelope" });
    this.#pc = this.#options.createPeer(this.offerId);
    void this.#makeOffer();
  }

  /**
   * Add a local candidate to the offer, or say with `null` that the browser has found all. One found after the
   * connection is made has no use any more.
   *
   * @param {{ candidate: string, sdpMid: string | null } | null} candidate
   */
  addLocalCandidate(candidate) {
    if (candidate === null) {
      const [other = 0, host = 0] = this.#leftOut;
      if (other + host > 0) this.#options.log(`[signal] candidates left out host=${host} other=${other}`);
      return;
    }
    this.#localCandidates.push({ candidate: candidate.candidate, sdpMid: candidate.sdpMid ?? "0" });
    if (this.#description === null || this.#isOver || this.#isConnected) return;
    if (!this.#writeOffer()) this.#localCandidates.pop();
  }

  /** The owner's data channel is open: the offer is taken back, and nothing depends on the socket any more. */
  connected() {
    if (this.#isOver || this.#isConnected) return;
    this.#isConnected = true;
    this.#stopRetry();
    this.#writer.set("offer", {});
  }

  close() {
    this.#isOver = true;
    this.#stopRetry();
    this.#retireOpening("stale-result");
    this.#reader?.close();
    const link = this.#link;
    if (link) {
      this.#unlink(link);
      link.socket.close();
    }
    this.#drops.close();
  }

  #fail(error) {
    if (this.#isOver || this.#isConnected) return;
    this.#isOver = true;
    this.#stopRetry();
    this.#retireOpening("connect-failed");
    this.#options.onFail(error instanceof Error ? error : new Error(String(error)));
  }

  // The socket.

  #openSocket() {
    const socket = new WebSocket(`${location.protocol.replace("http", "ws")}//${location.host}/ws/browser-signal`);
    const link = {
      socket,
      connection: {
        send: ({ type, subject, data }) => {
          if (socket.readyState === WebSocket.OPEN) socket.send(write(type, this.#source, data, { subject }).text);
        },
        close: () => { socket.close(); }
      }
    };
    this.#link = link;
    socket.addEventListener("open", () => { if (this.#link === link) this.#onSocketOpen(link); });
    socket.addEventListener("message", ({ data }) => { if (this.#link === link) this.#onMessage(link, data); });
    socket.addEventListener("close", ({ code, reason }) => {
      if (this.#link !== link) return;
      this.#unlink(link);
      this.#onSocketClosed(code, reason);
    });
  }

  #onSocketOpen({ connection }) {
    this.#openingSession?.end("success");
    this.#openingSession = null;
    if (this.#closedAt !== null) {
      this.#options.log(`[signal] socket open again ${this.#msSince(this.#closedAt)} ms after it closed`);
      this.#closedAt = null;
    }
    this.#reader.connected(connection);
    this.#writer.attach(connection);
  }

  #onMessage({ connection }, text) {
    const { event, ...refusal } = read(text, { source: "/servers/", types: SERVER_EVENTS });
    if (event) (event.type === "signalling.sync" ? this.#reader : this.#writer).receive(connection, event);
    else this.#drops.dropped(refusal);
  }

  #unlink({ connection }) {
    this.#link = null;
    this.#reader.disconnected(connection);
    this.#writer.detach(connection);
  }

  /**
   * The server has closed the socket, or is gone. 1012 is said by a server that another one has replaced and that
   * serves already, so another socket is opened at once. Without a word no event tells the page when a server accepts
   * sockets again, so it asks after the same wait again and again, until its owner ends the attempt.
   */
  #onSocketClosed(code, reason) {
    if (this.#isOver || this.#isConnected) return;
    if (code === 1013 || code === 1008) {
      this.#fail(refusalOf(code, reason));
      return;
    }
    const waitMs = code === 1012 ? 0 : RECONNECT_BACKOFF_MS;
    this.#closedAt ??= this.#options.now();
    this.#options.log(`[signal] socket closed code=${code}; another in ${waitMs} ms`);
    if (waitMs === 0) this.#openSocket();
    else {
      this.#retry = this.#options.setTimer(() => {
        this.#retry = null;
        this.#openSocket();
      }, waitMs);
    }
  }

  #msSince(at) { return Math.round(this.#options.now() - at); }

  #stopRetry() {
    if (this.#retry !== null) this.#options.clearTimer(this.#retry);
    this.#retry = null;
  }

  // The offer.

  async #makeOffer() {
    const pc = this.#pc;
    const end = this.#options.trace?.("offer");
    const opening = this.#observe("A2.2.2");
    const isStale = () => {
      if (!this.#isOver) return false;
      opening?.end("cancelled", "stale-result");
      end?.({ outcome: "closed" });
      return true;
    };
    try {
      const offer = await pc.createOffer();
      opening?.mark("milestone", { mark: "offer-created" });
      if (isStale()) return;
      await pc.setLocalDescription(offer);
      opening?.mark("milestone", { mark: "local-installed" });
      if (isStale()) return;
      // Chromium 152+ puts its SCTP INIT in the offer (zero-RTT association).
      // libdatachannel does not know the attribute and echoes it in its answer,
      // so the browser believes an association exists that never touched the
      // wire and the channel dies seconds after DTLS. Without it in the copy we
      // send, the browser falls back to the in-band handshake. The local
      // description keeps it.
      this.#description = { type: "offer", sdp: offer.sdp.replace(/a=sctp-init:[^\r\n]*\r\n/g, "") };
      if (!this.#writeOffer()) throw new Error("The offer could not be written.");
      opening?.mark("milestone", { mark: "offer-sent" });
      opening?.end("success");
      this.#openingExchange?.mark("milestone", { mark: "offer-sent" });
      end?.({ outcome: "sent" });
    } catch (error) {
      opening?.end("failed", "connect-failed");
      end?.({ outcome: "error", error: String(error?.message ?? error) });
      // silent-ok: the failure goes to the peer's onFail hook.
      this.#fail(error);
    }
  }

  /** Whether the store has taken the offer as it is now. */
  #writeOffer() {
    const { proxyId, role } = this.#options;
    const { signal, leftOut } = fitSignal({
      id: this.offerId, proxyId, role, description: this.#description, candidates: this.#localCandidates,
      ...(this.#opening && { openingTrace: true })
    }, rankOf);
    if (!this.#writer.set("offer", signal)) return false;
    this.#leftOut = leftOut;
    return true;
  }

  // What the server says.

  #onFacts(facts) {
    if (this.#isOver) return;
    const { replica } = this.#reader;
    if (facts.includes("proxyConnected")) this.#noteTunnel(replica.getValue("proxyConnected"));
    if (facts.includes("answer")) this.#takeAnswer(replica.getValue("answer"));
  }

  /** The offer waits in the store until the proxy has a tunnel, so nothing is sent again. */
  #noteTunnel(isThere) {
    const { proxyId, now, log } = this.#options;
    const id = logText(proxyId.slice(0, LOGGED_ID_LENGTH));
    if (!isThere && this.#offlineAt === null) {
      this.#offlineAt = now();
      log(`[signal] proxy ${id} has no tunnel`);
    } else if (isThere && this.#offlineAt !== null) {
      log(`[signal] proxy ${id} connected ${this.#msSince(this.#offlineAt)} ms after it had no tunnel`);
      this.#offlineAt = null;
    }
  }

  #takeAnswer({ offerId, description, candidates }) {
    if (offerId !== this.offerId) return;
    if (this.#answerSdp !== null && this.#answerSdp !== description.sdp) {
      // Another process of the proxy made it, and a peer takes one answer.
      this.#fail(new Error("The proxy restarted while connecting."));
      return;
    }
    const isFirst = this.#answerSdp === null;
    this.#answerSdp = description.sdp;
    for (const candidate of candidates) this.#takeCandidate(candidate);
    if (isFirst) void this.#applyAnswer(description);
    else if (this.#remoteSet) void this.#applyWaiting("trickled");
  }

  async #applyAnswer(description) {
    const pc = this.#pc;
    let end = this.#options.trace?.("answer");
    const opening = this.#observe("A2.2.3");
    opening?.mark("milestone", { mark: "answer-received" });
    try {
      await pc.setRemoteDescription(description);
      end?.({ outcome: "applied" });
      end = null;
      if (this.#isOver) {
        opening?.end("cancelled", "stale-result");
        return;
      }
      opening?.mark("milestone", { mark: "remote-installed" });
      if (opening) opening.signal(this.offerId);
      else this.#opening?.write("opening-witness", { row: "Signal", phase: "signal-accept", link: this.offerId,
        peer: this.#options.openingPeer, resource: this.#options.openingResource });
      opening?.end("success");
      this.#remoteSet = true;
      await this.#applyWaiting("buffered");
      if (this.#isOver) return;
      this.#openingExchange?.end("success");
      this.#resolveAnswered();
    } catch (error) {
      opening?.end("failed", "invalid-result");
      end?.({ outcome: "error", error: String(error?.message ?? error) });
      // silent-ok: the failure goes to the peer's onFail hook.
      this.#fail(error);
    }
  }

  /** Each answer holds the candidates of the ones before it; one is taken once. */
  #takeCandidate({ candidate, sdpMid }) {
    const key = JSON.stringify([candidate, sdpMid]);
    if (this.#taken.has(key)) return;
    this.#taken.add(key);
    const remote = { candidate, sdpMid: sdpMid ?? "0", sdpMLineIndex: 0 };
    const opening = this.#observe("A2.2.4");
    opening?.mark("milestone", { mark: "candidate-received" });
    if (!this.#options.acceptCandidate(remote, this.#remoteSet ? "apply" : "buffer")) {
      opening?.mark("milestone", { mark: "candidate-filtered" });
      opening?.end("skipped", "route-not-used");
      return;
    }
    if (opening) (this.#openingCandidates ??= new WeakMap()).set(remote, opening);
    this.#waiting.push(remote);
  }

  /** One after another, in the order they were taken. */
  async #applyWaiting(disposition) {
    if (this.#isApplying) return;
    this.#isApplying = true;
    while (this.#waiting.length > 0 && !this.#isOver) await this.#applyCandidate(this.#waiting.shift(), disposition);
    this.#isApplying = false;
  }

  async #applyCandidate(candidate, disposition) {
    const end = this.#options.trace?.("candidate", { disposition });
    const opening = this.#openingCandidates?.get(candidate);
    opening?.mark("dispatch");
    try {
      await this.#pc.addIceCandidate(candidate);
      if (!this.#isOver) opening?.mark("milestone", { mark: "candidate-applied" });
      opening?.end(this.#isOver ? "cancelled" : "success", this.#isOver ? "stale-result" : undefined);
      end?.({ outcome: "applied" });
    } catch (error) {
      opening?.end("failed", "invalid-result");
      end?.({ outcome: "rejected", error: String(error?.message ?? error) });
      // silent-ok: the peer's onCandidateRefused hook logs it; one refused candidate does not invalidate the other paths.
      this.#options.onCandidateRefused?.(error, candidate, disposition);
    }
  }

  // The opening trace.

  #observe(row, options) {
    return this.#opening?.op(row, {
      resource: this.#options.openingResource, demand: null, peer: this.#options.openingPeer, ...options
    });
  }

  #retireOpening(reason) {
    this.#openingSession?.end("cancelled", reason);
    this.#openingExchange?.end("cancelled", reason);
    for (const candidate of this.#waiting) this.#openingCandidates?.get(candidate)?.end("cancelled", reason);
  }
}

/** Why the server has ended the attempt with the socket. */
function refusalOf(code, reason) {
  if (code === 1013 && reason === "proxy full") {
    return Object.assign(new Error("The proxy has no place for another connection."), { code: "PROXY_FULL" });
  }
  if (code === 1013 && reason === "server full") {
    return Object.assign(viewerError("The server is full, try again.", { canRetry: true }), { code: "SERVER_FULL" });
  }
  return new Error(`The server ended the attempt to connect (${code} ${JSON.stringify(reason)}).`);
}
