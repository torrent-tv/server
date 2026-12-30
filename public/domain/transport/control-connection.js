import { CONNECT_TIMEOUT_MS } from "../connect-deadline.js";
import { PAGE_PARTS, SignallingSession } from "./signalling-session.js";
import { silenceVerdict } from "./delivery-deadline.js";

/** An attempt that did not succeed: to a request that waited for it, the connection is lost. */
function attemptFailed(message) {
  return Object.assign(new Error(message), { code: "TRANSPORT_LOST" });
}

/** A control-only SCTP association with independently renewable signalling. */
export class ControlConnection {
  #current = null;
  #closed = false;
  #options;
  #attemptStartedAt = -Infinity;
  #attempts = 0;

  constructor(options) {
    this.#options = options;
  }

  get channel() { return this.#current?.channel ?? null; }
  get peer() { return this.#current?.pc ?? null; }
  get signalSessionId() { return this.#current?.signalling.offerId ?? null; }
  /**
   * When the last attempt to build the association again started, by `performance.now()`; `-Infinity` while the first
   * one, which builds it, is the only one there was.
   */
  get rebuildStartedAt() { return this.#attempts > 1 ? this.#attemptStartedAt : -Infinity; }

  /**
   * @param {AbortSignal} [signal]
   * @param {Promise<void> | null} [held] - An attempt is not to start before this resolves.
   */
  wait(signal, held = null) {
    if (signal?.aborted) return Promise.reject(new DOMException("Control wait cancelled.", "AbortError"));
    const ready = held ? held.then(() => this.open()) : this.open();
    if (!signal) return ready;
    return new Promise((resolve, reject) => {
      const aborted = () => reject(new DOMException("Control wait cancelled.", "AbortError"));
      signal.addEventListener("abort", aborted, { once: true });
      ready.then(channel => {
        signal.removeEventListener("abort", aborted);
        resolve(channel);
      }, error => {
        signal.removeEventListener("abort", aborted);
        reject(error);
      });
    });
  }

  open() {
    if (this.#closed) return Promise.reject(new DOMException("Control connection closed.", "AbortError"));
    if (this.#current) return this.#current.ready;
    this.#attemptStartedAt = performance.now();
    this.#attempts += 1;
    // The first attempt is part of the connect, whose caller reads the error's own code (`PROXY_FULL`).
    const isRebuild = this.#attempts > 1;
    const failure = error => isRebuild ? attemptFailed(error.message) : error;
    const openFailed = error => {
      const failed = failure(error);
      this.#options.onOpenFailed(failed);
      return Promise.reject(failed);
    };
    let pc;
    let channel;
    try {
      pc = new RTCPeerConnection({ iceServers: this.#options.iceServers });
      channel = pc.createDataChannel("proxy-control", { ordered: true });
      channel.binaryType = "arraybuffer";
    } catch (error) {
      console.warn(`[ice-control] the peer connection could not be made: ${error.message}`);
      channel?.close();
      pc?.close();
      return openFailed(error);
    }
    let resolve;
    let rejectReady;
    const ready = new Promise((yes, no) => { resolve = yes; rejectReady = no; });
    const current = {
      pc, channel, signalling: null, ready, resolve, reject: rejectReady,
      opened: false, timer: null, deliveryTimer: null, arrivalAt: performance.now(), handled: 0, candidateRefusals: 0
    };
    const opening = this.#options.opening;
    const openingPeer = opening ? crypto.randomUUID() : undefined;
    if (opening) {
      current.openingPeer = openingPeer;
      current.opening = opening.op("A2.2c", { resource: this.#options.openingResource,
        demand: null, peer: openingPeer });
    }
    const reject = (error) => this.#reject(current, error);
    current.signalling = new SignallingSession({
      ...PAGE_PARTS,
      role: "control",
      proxyId: this.#options.proxyId,
      opening, openingPeer, openingResource: this.#options.openingResource,
      createPeer: offerId => {
        console.debug(`[ice-control] offer=${offerId}`);
        return pc;
      },
      acceptCandidate: candidate => this.#options.acceptCandidate(candidate),
      onCandidateRefused: error => {
        // Cap the diagnostic and omit the candidate's private address.
        if (++current.candidateRefusals <= 3) console.debug(`[ice-control] candidate refused (${error.name})`);
      },
      onFail: error => reject(failure(error))
    });
    try {
      current.signalling.open();
    } catch (error) {
      console.warn(`[ice-control] the signalling could not be opened: ${error.message}`);
      current.opening?.end("failed", "connect-failed");
      channel.close();
      pc.close();
      return openFailed(error);
    }
    this.#current = current;
    current.timer = setTimeout(() => reject(attemptFailed("Control connection timed out.")), CONNECT_TIMEOUT_MS);
    channel.addEventListener("open", () => {
      if (this.#current !== current) return;
      clearTimeout(current.timer);
      current.opened = true;
      current.signalling.connected();
      // A silence is counted from the moment there was something to deliver on.
      current.arrivalAt = performance.now();
      this.#armDeliveryCheck(current);
      current.opening?.mark("milestone", { mark: "control-open" });
      current.opening?.end("success");
      this.#options.onOpen(channel);
      resolve(channel);
    });
    channel.addEventListener("message", event => {
      if (this.#current !== current) return;
      current.arrivalAt = performance.now();
      current.handled++;
      this.#options.onMessage(event.data, channel);
      this.#armDeliveryCheck(current);
    });
    channel.addEventListener("close", () => reject(attemptFailed("Control data channel closed.")));
    channel.addEventListener("error", () => reject(attemptFailed("Control data channel failed.")));
    pc.addEventListener("connectionstatechange", () => {
      console.debug(`[ice-control] ${current.signalling.offerId} state=${pc.connectionState}`);
      if (pc.connectionState === "failed" || pc.connectionState === "closed") reject(attemptFailed("Control peer connection failed."));
    });
    pc.addEventListener("icecandidate", event => {
      if (this.#current !== current) return;
      if (opening && !current.openingGatherDone) {
        current.openingGather ??= opening.op("A2.2.5", { resource: this.#options.openingResource,
          demand: null, peer: openingPeer,
          phase: event.candidate ? "start" : "milestone",
          ...(event.candidate ? {} : { reason: "before-opt-in" })
        });
        if (event.candidate) {
          if (!current.openingGatherCount) current.openingGather?.mark("milestone", { mark: "gathering-start" });
          current.openingGatherCount = (current.openingGatherCount ?? 0) + 1;
        } else {
          current.openingGather?.mark("milestone", { mark: "gathering-end", count: current.openingGatherCount ?? 0 });
          current.openingGather?.end("success");
          current.openingGatherDone = true;
        }
      }
      current.signalling.addLocalCandidate(event.candidate);
    });
    return ready;
  }

  /**
   * Keep silence detection separate from the association carrying the film.
   *
   * One check is pending from the opening on, due at the end of the silence
   * window. A check that an arrival has overtaken only arms the next one.
   */
  #armDeliveryCheck(current) {
    if (this.#current !== current || !current.opened || current.deliveryTimer !== null) return;
    const dueAt = current.arrivalAt + this.#options.silenceWindowMs;
    current.deliveryTimer = setTimeout(() => {
      current.deliveryTimer = null;
      void this.#checkDelivery(current);
    }, Math.max(0, dueAt - performance.now()) + 1);
  }

  /**
   * @param {RTCDataChannel} channel
   * @returns {Promise<boolean>} Whether the transport of this channel has received messages the page has not handled;
   *   false without a receive counter, and for a channel that has ended.
   */
  async messagesWaiting(channel) {
    const current = this.#current;
    return current?.channel === channel && await this.#holdsMessages(current) && this.#current === current;
  }

  async #holdsMessages(current) {
    let received = null;
    try {
      const stats = await current.pc.getStats();
      stats.forEach(report => {
        if (report.type === "data-channel" && Number.isFinite(report.messagesReceived)) {
          received = (received ?? 0) + report.messagesReceived;
        }
      });
    } catch {
      // silent-ok: without a receive counter the verdict uses observed arrivals.
    }
    return received !== null && received > current.handled;
  }

  async #checkDelivery(current) {
    if (this.#current !== current) return;
    const messagesWaiting = await this.#holdsMessages(current);
    if (this.#current !== current) return;
    const verdict = silenceVerdict({
      silentMs: performance.now() - current.arrivalAt,
      // No rhythm of this connection is kept: only the window judges it.
      dueWithinMs: null,
      outstanding: 0,
      channelOpen: current.channel.readyState === "open",
      messagesWaiting,
      stalledAlready: false,
      requestTimeoutMs: this.#options.silenceWindowMs
    });
    if (verdict.state === "lost") {
      this.#reject(current, new Error(`Control delivery lost: ${verdict.reason}`));
      return;
    }
    // The next of the waiting messages arms the check as it is handled.
    if (!messagesWaiting) this.#armDeliveryCheck(current);
  }

  #reject(current, error) {
    if (this.#current !== current) return;
    this.#current = null;
    current.opening?.end(error?.name === "AbortError" ? "cancelled" : "failed", "connect-failed");
    current.openingGather?.end("cancelled", "stale-result");
    if (current.openingPeer) this.#options.opening?.retirePeer(this.#options.openingResource, current.openingPeer, true);
    clearTimeout(current.timer);
    clearTimeout(current.deliveryTimer);
    current.reject(error);
    current.signalling.close();
    current.channel.close();
    current.pc.close();
    this.#options.onClosed(current.channel, error, current.opened);
  }

  close() {
    this.#closed = true;
    if (this.#current) this.#reject(this.#current, new DOMException("Control connection closed.", "AbortError"));
  }
}
