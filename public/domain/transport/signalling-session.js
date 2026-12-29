/**
 * @file The browser's side of one WebRTC signalling handshake.
 *
 * One session owns one signalling socket: it waits for the server's `session`
 * message, sends the offer, applies the answer, and buffers remote candidates
 * until the answer is in. The media peer and the control peer each run their
 * own session, so their sockets never depend on each other.
 *
 * A peer supplies what differs between them:
 * - `createPeer(sessionId)` returns the RTCPeerConnection to negotiate;
 * - `acceptCandidate(candidate, disposition)` is its remote-candidate filter;
 * - `trace(step, info)` records a step and may return a function that ends it;
 *
 * The server keeps no signal for a proxy without an open tunnel: it answers the
 * offer `proxy-offline` and, when the proxy's tunnel registers, `proxy-connected`
 * (torrent-tv/meta#247, item 11 step 6). The session owns what it sent, so it
 * keeps its offer and its candidates until the answer is applied and sends them
 * again on `proxy-connected`, in order, on the same socket and peer connection.
 *
 * `answered` is a promise the owner may wait on: it resolves once the answer and
 * the buffered candidates are applied, and never settles when the session fails
 * or closes first.
 */

import { isOpeningId } from "@torrent-tv/contract/envelope.js";

export class SignallingSession {
  #options;
  #socket = null;
  #pc = null;
  #closed = false;
  #remoteSet = false;
  #candidates = [];
  /** The SDP the offer message carried, until the answer is applied; `null` before it was sent. */
  #sentOffer = null;
  /** Every candidate message sent, in order, until the answer is applied. */
  #sentCandidates = [];
  /** `performance.now()` at the last `proxy-offline` of this attempt; `null` when none came. */
  #offlineAt = null;
  #sessionId = null;
  #resolveAnswered;
  #opening;
  #openingSession;
  #openingExchange;
  #openingOfferVersion = 0;
  #openingAccepted = false;
  #openingAnswers = 0;
  #openingAmbiguous = false;
  #openingCandidates;

  #observe(row, options) {
    return this.#opening?.op(row, {
      resource: this.#options.openingResource, demand: null, peer: this.#options.openingPeer, ...options
    });
  }

  #retireOpening(reason) {
    this.#openingSession?.end("cancelled", reason);
    this.#openingExchange?.end("cancelled", reason);
    if (!this.#openingCandidates) return;
    for (const candidate of this.#candidates) this.#openingCandidates.get(candidate)?.end("cancelled", reason);
  }
  #answered = new Promise(resolve => { this.#resolveAnswered = resolve; });

  /**
   * @param {{
   *   proxyId: string,
   *   connectionId?: string,
   *   createPeer: (sessionId: string) => RTCPeerConnection,
   *   acceptCandidate: (candidate: object, disposition: "apply" | "buffer") => boolean,
   *   trace?: (step: string, info?: object) => ((result: object) => void) | void,
   *   onCandidateRefused?: (error: unknown, candidate: object, disposition: "buffered" | "trickled") => void,
   *   onUnreadable?: (error: unknown, raw: unknown) => void,
   *   onFail: (error: Error) => void,
   *   onSocketClosed?: () => void,
   *   onSocketError?: () => void,
   *   onProxyTunnel?: (state: { state: "offline", waiting: boolean }
   *     | { state: "connected", resent: number, waitedMs: number | null }
   *     | { state: "socket-closed" }) => void
   * }} options `connectionId`, when given, is sent with every message and required on every one received.
   */
  constructor(options) {
    this.#options = options;
    this.#opening = options.opening;
  }

  get sessionId() { return this.#sessionId; }

  /** Resolves with no value once the answer and the buffered candidates are applied. */
  get answered() { return this.#answered; }

  /** Open the socket. Throws when the browser refuses to create it. */
  open() {
    this.#openingSession = this.#observe("A2.2.1");
    const socket = new WebSocket(`${location.protocol.replace("http", "ws")}//${location.host}/ws/browser-signal`);
    this.#socket = socket;
    socket.addEventListener("message", event => { void this.#onMessage(event.data); });
    socket.addEventListener("close", () => {
      this.#retireOpening("connect-failed");
      this.#options.onSocketClosed?.();
    });
    socket.addEventListener("error", () => this.#options.onSocketError?.());
  }

  /** Send a local candidate; false when the socket is not open, which is not an error for a late candidate. */
  sendCandidate(candidate) {
    if (this.#socket?.readyState !== WebSocket.OPEN) return false;
    const message = { type: "candidate", candidate: candidate.candidate, mid: candidate.sdpMid ?? "0" };
    this.#send(message);
    if (!this.#remoteSet) this.#sentCandidates.push(message);
    return true;
  }

  close() {
    this.#closed = true;
    this.#retireOpening("stale-result");
    this.#socket?.close();
    this.#socket = null;
  }

  #send(message) {
    if (this.#socket?.readyState !== WebSocket.OPEN) throw new Error("Signalling is not open.");
    const { connectionId, proxyId } = this.#options;
    if (this.#opening && message.type === "offer") {
      this.#socket.send(JSON.stringify({ ...message, ...(connectionId && { connectionId }), proxyId, openingTrace: true }));
      ++this.#openingOfferVersion;
      this.#openingExchange?.mark("milestone", { mark: "offer-sent" });
    } else {
      this.#socket.send(JSON.stringify({ ...message, ...(connectionId && { connectionId }), proxyId }));
    }
  }

  #fail(error) {
    this.#options.onFail(error instanceof Error ? error : new Error(String(error)));
  }

  async #onMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch (error) {
      // silent-ok: the peer's onUnreadable hook reports it.
      this.#options.onUnreadable?.(error, raw);
      return;
    }
    if (this.#closed) return;
    if (message.type === "session") {
      if (this.#sessionId !== null) return;
      this.#sessionId = message.sessionId;
      this.#openingSession?.end("success");
      this.#openingExchange = this.#observe("A2.2", { role: "envelope" });
      try {
        this.#pc = this.#options.createPeer(message.sessionId);
        await this.#sendOffer(this.#pc);
      } catch (error) {
        // silent-ok: the failure goes to the peer's onFail hook.
        this.#fail(error);
      }
      return;
    }
    if (!this.#pc) return;
    if (this.#options.connectionId && message.connectionId !== this.#options.connectionId) return;
    if (message.type === "answer") await this.#applyAnswer(message);
    else if (message.type === "candidate") await this.#onCandidate(message);
    else if (message.type === "proxy-offline") this.#onProxyOffline(message);
    else if (message.type === "proxy-connected") this.#onProxyConnected();
  }

  /** The server has no tunnel for the proxy; `waiting` says whether it tells us when one registers. */
  #onProxyOffline(message) {
    this.#offlineAt = performance.now();
    this.#options.onProxyTunnel?.({ state: "offline", waiting: message.waiting === true });
  }

  /** The proxy's tunnel registered: send the offer and every candidate again, unless the answer is in. */
  #onProxyConnected() {
    if (this.#remoteSet || this.#sentOffer === null) return;
    if (this.#socket?.readyState !== WebSocket.OPEN) {
      this.#options.onProxyTunnel?.({ state: "socket-closed" });
      return;
    }
    const waitedMs = this.#offlineAt === null ? null : Math.round(performance.now() - this.#offlineAt);
    this.#offlineAt = null;
    this.#send({ type: "offer", sdp: this.#sentOffer });
    for (const candidate of this.#sentCandidates) this.#send(candidate);
    this.#options.onProxyTunnel?.({ state: "connected", resent: 1 + this.#sentCandidates.length, waitedMs });
  }

  async #sendOffer(pc) {
    const end = this.#options.trace?.("offer");
    const opening = this.#observe("A2.2.2");
    try {
      const offer = await pc.createOffer();
      opening?.mark("milestone", { mark: "offer-created" });
      if (this.#closed) {
        opening?.end("cancelled", "stale-result");
        end?.({ outcome: "closed" });
        return;
      }
      await pc.setLocalDescription(offer);
      opening?.mark("milestone", { mark: "local-installed" });
      if (this.#closed) {
        opening?.end("cancelled", "stale-result");
        end?.({ outcome: "closed" });
        return;
      }
      // Chromium 152+ puts its SCTP INIT in the offer (zero-RTT association).
      // libdatachannel does not know the attribute and echoes it in its answer,
      // so the browser believes an association exists that never touched the
      // wire and the channel dies seconds after DTLS. Without it in the copy we
      // send, the browser falls back to the in-band handshake. The local
      // description keeps it.
      const sent = offer.sdp.replace(/a=sctp-init:[^\r\n]*\r\n/g, "");
      this.#send({ type: "offer", sdp: sent });
      opening?.mark("milestone", { mark: "offer-sent" });
      opening?.end("success");
      this.#sentOffer = sent;
      end?.({ outcome: "sent" });
    } catch (error) {
      opening?.end("failed", "connect-failed");
      end?.({ outcome: "error", error: String(error?.message ?? error) });
      throw error;
    }
  }

  async #applyAnswer(message) {
    const pc = this.#pc;
    let end = this.#options.trace?.("answer");
    const opening = this.#observe("A2.2.3");
    opening?.mark("milestone", { mark: "answer-received" });
    const version = this.#openingOfferVersion;
    const link = message.openingTraceId;
    if (this.#opening && ++this.#openingAnswers > 1) this.#openingAmbiguous = true;
    try {
      await pc.setRemoteDescription({ type: "answer", sdp: message.sdp });
      end?.({ outcome: "applied" });
      end = null;
      if (this.#closed) {
        opening?.end("cancelled", "stale-result");
        return;
      }
      opening?.mark("milestone", { mark: "remote-installed" });
      if (this.#opening && !this.#openingAccepted && !this.#remoteSet) {
        const { openingPeer: peer, openingResource: resource } = this.#options;
        if (!this.#openingAmbiguous && version > 0 && version === this.#openingOfferVersion && isOpeningId(link)) {
          this.#openingAccepted = true;
          if (opening) opening.signal(link);
          else this.#opening.write("opening-witness", { row: "Signal", phase: "signal-accept", link, peer, resource });
        } else {
          this.#opening.write("opening-witness", { row: "Signal", phase: "reject", link: peer, peer, resource,
            reason: "ambiguous-signal" });
        }
      }
      opening?.end("success");
      this.#remoteSet = true;
      this.#sentOffer = null;
      this.#sentCandidates = [];
      for (const candidate of this.#candidates) await this.#applyCandidate(candidate, "buffered");
      if (this.#closed) return;
      this.#candidates = [];
      this.#openingExchange?.end("success");
      this.#resolveAnswered();
    } catch (error) {
      opening?.end("failed", "invalid-result");
      end?.({ outcome: "error", error: String(error?.message ?? error) });
      // silent-ok: the failure goes to the peer's onFail hook.
      this.#fail(error);
    } finally {
      if (this.#opening) --this.#openingAnswers;
    }
  }

  async #onCandidate(message) {
    if (typeof message.candidate !== "string") return;
    const candidate = { candidate: message.candidate, sdpMid: message.mid ?? "0", sdpMLineIndex: 0 };
    const opening = this.#observe("A2.2.4");
    opening?.mark("milestone", { mark: "candidate-received" });
    if (!this.#options.acceptCandidate(candidate, this.#remoteSet ? "apply" : "buffer")) {
      opening?.mark("milestone", { mark: "candidate-filtered" });
      opening?.end("skipped", "route-not-used");
      return;
    }
    if (opening) (this.#openingCandidates ??= new WeakMap()).set(candidate, opening);
    if (this.#remoteSet) await this.#applyCandidate(candidate, "trickled");
    else this.#candidates.push(candidate);
  }

  async #applyCandidate(candidate, disposition) {
    if (this.#closed) return;
    const end = this.#options.trace?.("candidate", { disposition });
    const opening = this.#openingCandidates?.get(candidate);
    opening?.mark("dispatch");
    try {
      await this.#pc.addIceCandidate(candidate);
      if (!this.#closed) opening?.mark("milestone", { mark: "candidate-applied" });
      opening?.end(this.#closed ? "cancelled" : "success", this.#closed ? "stale-result" : undefined);
      end?.({ outcome: "applied" });
    } catch (error) {
      opening?.end("failed", "invalid-result");
      end?.({ outcome: "rejected", error: String(error?.message ?? error) });
      // silent-ok: the peer's onCandidateRefused hook logs it; one refused candidate does not invalidate the other paths.
      this.#options.onCandidateRefused?.(error, candidate, disposition);
    }
  }
}
