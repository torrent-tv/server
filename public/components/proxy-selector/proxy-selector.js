/** @import { WebRtcProxy } from '../../domain/webrtc-proxy.js' */

import { getDebugState } from "../../shared/debug-state.js";
import { requestHeaders } from "../../shared/request-headers.js";
import { viewerError } from "../../domain/viewer-failure.js";
import { waitTrace } from "../../domain/wait-trace.js";
import { WebRtcProxy } from "../../domain/webrtc-proxy.js";

// Same-LAN public-only connect budget. When the browser and proxy share a
// public IP, the public-only attempt can only succeed via router hairpin,
// which connects within a couple of seconds or never — so the full connect
// timeout is dead time the viewer stares at before the local-network
// permission walkthrough even appears. Cap it there so we fall through fast.
// Remote viewers (different networks) keep the caller's full timeout, since
// their srflx / port-prediction path genuinely needs it.
const SAME_NETWORK_PUBLIC_CONNECT_TIMEOUT_MS = 5000;

/** The code of the error of a proxy that has no place for another connection (`transport/signalling-session.js`). */
const PROXY_FULL = "PROXY_FULL";

/**
 * A proxy that is not to be chosen again, with its error; `code` when it was full.
 *
 * @typedef {{ id: string, error: string, code?: "PROXY_FULL" }} TriedProxy
 */

/**
 * A proxy as `POST /api/proxy-clients/choose` names it.
 *
 * @typedef {Object} ChosenProxy
 * @property {string}  id            - Stable proxy identifier.
 * @property {string}  baseUrl       - Advertised HTTP base URL; its port is the LAN port.
 * @property {boolean} sameNetwork   - Shares a public IP with this viewer.
 */

/**
 * Which proxy to connect to, and the connection to it.
 *
 * The SERVER chooses (torrent-tv/meta#36): it keeps a table of the proxies,
 * which each proxy keeps current over its tunnel, and answers one request with
 * one proxy. The page names the film it is about to open and, for a `.torrent`,
 * the size of its torrent; no answer states which films a proxy holds, though
 * `move` and the order of `candidates` follow from it. When a proxy cannot be
 * connected to, or refuses the torrent, the page asks again naming it and the
 * error, and is given the next.
 */
export class ProxySelector {
  /** What every connection made here is given of the page; see `WebRtcProxy`. */
  #page;

  /** @param {{ viewing?: object | null, insideAttempt?: (proxy: WebRtcProxy) => boolean }} [page] */
  constructor({ viewing = null, insideAttempt = () => false } = {}) {
    this.#page = { viewing, insideAttempt };
  }

  #openingPingFailures;

  openingLivenessFailed(error) {
    return this.#openingPingFailures?.has(error) ?? false;
  }
  /**
   * Ask the server which proxy to connect to.
   *
   * @param {{ infoHash?: string, torrent?: { bodyBytes: number, values: number } | null, onlyIds?: string[] | null,
   *   tried?: Array<{ id: string, error: string }>, current?: string }} about
   * @returns {Promise<{ chosen: ChosenProxy | null, move: boolean, candidates: ChosenProxy[] }>}
   */
  async #choose({ infoHash = "", torrent = null, onlyIds = null, tried = [], current = "", process = "A2.1",
    waitForConnection = false, signal = null, openingResource } = {}) {
    const traceContext = process === "A2.1" ? waitTrace.contextForOperation("A2") : null;
    const choice = process === "A2.1" ? waitTrace.opening?.op("A2.1", {
      ...(openingResource ? { resource: openingResource } : {}), demand: null }) : null;
    try {
      const response = await waitTrace.run(`${process}.choose`, () => waitTrace.fetch("/api/proxy-clients/choose", {
        method: "POST",
        headers: requestHeaders(),
        ...(signal ? { signal } : {}),
        body: JSON.stringify({
          ...(infoHash ? { infoHash } : {}),
          ...(torrent ? { torrent } : {}),
          ...(Array.isArray(onlyIds) && onlyIds.length > 0 ? { onlyIds } : {}),
          ...(tried.length > 0 ? { tried } : {}),
          ...(current ? { current } : {}),
          ...(waitForConnection ? { waitForConnection: true } : {})
        })
      }, process), { process, traceContext });
      if (!response.ok) {
        throw new Error(`Proxy choice request failed (${response.status}).`);
      }
      const answer = await response.json();
      const debugState = getDebugState();
      debugState.proxies = {
        fetchedAt: new Date().toISOString(),
        candidates: Array.isArray(answer.candidates) ? answer.candidates : [],
        tried: tried.map((one) => one.id),
        selectedId: answer.chosen?.id ?? ""
      };
      choice?.work("items", { provenance: "measured", total: debugState.proxies.candidates.length,
        done: debugState.proxies.candidates.length, remaining: 0 });
      choice?.end("success", answer.chosen ? undefined : "no-proxy");
      return { chosen: answer.chosen ?? null, move: answer.move === true, candidates: debugState.proxies.candidates };
    } catch (error) {
      choice?.end(error?.name === "AbortError" ? "cancelled" : "failed", "invalid-result");
      throw error;
    }
  }

  /**
   * Whether the proxy in hand should be left for another one, once the film
   * is known.
   *
   * A proxy is taken the moment the page opens — before any film may exist —
   * so the choice can be made with no film in hand. Field 2026-09-13: two
   * viewers of one film, 76 seconds apart, on two different proxies, each
   * downloading and encoding it separately. The server keeps the current proxy
   * whenever it is among the best — holding the film when a proxy with room
   * does — and says `move` only for a proxy that holds this film and has room
   * while the one in hand does not, or for one that would take the torrent the
   * one in hand would refuse.
   *
   * @param {{ infoHash?: string, torrent?: { bodyBytes: number, values: number } | null, onlyIds?: string[] | null,
   *   current?: string }} about
   * @returns {Promise<string>} The id to move to, or "" to stay.
   */
  async betterProxyIdFor(about = {}, openingResult) {
    try {
      const { chosen, move } = await this.#choose({ ...about, process: "A3" });
      openingResult?.(chosen ? "success" : "empty");
      return move ? chosen?.id ?? "" : "";
    } catch {
      openingResult?.("failed");
      // silent-ok: a question that cannot be answered leaves the connection in
      // hand alone — it is a preference, not a requirement, and the empty
      // answer IS the result the caller acts on.
      return "";
    }
  }

  /**
   * Connect to the proxy the server chooses, and to the next one when that
   * fails.
   *
   * Throws when no proxy is left or a connection failure needs the caller: a
   * proxy on the viewer's own network that cannot be reached by public
   * addresses is not a reason to try another proxy, it is the cue for the
   * local-network permission flow, so its error (with `error.lanProbeUrl`) is
   * thrown as it was. A proxy that is full was reached, so another is asked for
   * on every network. A server that is full (`SERVER_FULL`) takes the page to no
   * proxy, so that error is thrown at once.
   *
   * @param {{ allowPrivateCandidates?: boolean, connectTimeoutMs?: number, onConnecting?: (proxyId: string) => void, infoHash?: string, torrent?: { bodyBytes: number, values: number } | null, onlyIds?: string[] | null, tried?: TriedProxy[], onUnreachable?: (proxy: TriedProxy) => void, signal?: AbortSignal }} [options]
   *   `allowPrivateCandidates: false` = public-only attempt: the proxy's
   *   local-address candidates are dropped, so the browser never asks for the
   *   local-network permission (same-LAN connects via router hairpin when
   *   supported). `onConnecting` fires once a proxy is chosen and the WebRTC
   *   connect is about to begin. `infoHash` is the film about to be opened,
   *   when known; `torrent` the size of its `.torrent`, when the page has one;
   *   `onlyIds` the proxies that said they could sustain it, after another
   *   refused it or by what its name says; `tried` the proxies not to be chosen,
   *   each with its error, named from the first question; `onUnreachable` is told
   *   each proxy this call could not connect to and asks another in place of.
   * @returns {Promise<WebRtcProxy>} An open, ready-to-use `WebRtcProxy` instance.
   */
  async chooseBestProxy({
    allowPrivateCandidates = true,
    connectTimeoutMs,
    onConnecting,
    infoHash = "",
    torrent = null,
    onlyIds = null,
    tried: triedBefore = [],
    onUnreachable,
    signal = null,
    openingResource,
    openingRetry
  } = {}) {
    /** @type {TriedProxy[]} */
    const tried = [...triedBefore];
    for (;;) {
      const { chosen } = await this.#choose({ infoHash, torrent, onlyIds, tried, waitForConnection: true, signal, openingResource });
      if (!chosen) {
        // Said to the viewer: no proxy is connected to the pool at all, none of
        // them could be reached from here, or one had no place for another
        // connection — a fact about now and not about the film.
        const error = tried.some((one) => one.code === PROXY_FULL)
          ? viewerError("Every video source is busy right now. Try again.", { canRetry: true })
          : viewerError("No video source is available right now. Try again later.");
        error.code = "NO_PROXY_AVAILABLE";
        throw error;
      }
      try {
        return await this.#connect(chosen, { allowPrivateCandidates, connectTimeoutMs, onConnecting, openingResource });
      } catch (error) {
        const isFull = error?.code === PROXY_FULL;
        if (error?.code === "SERVER_FULL" || (chosen.sameNetwork && !isFull)) {
          throw error;
        }
        tried.push({ id: chosen.id, error: error instanceof Error ? error.message : String(error), ...(isFull && { code: PROXY_FULL }) });
        onUnreachable?.(tried.at(-1));
        openingRetry?.();
        console.warn(`[proxy-selector] could not connect to ${chosen.id}; asking for another (${tried.at(-1).error})`);
      }
    }
  }

  /**
   * Connect to one chosen proxy and prove the channel carries data.
   *
   * @param {ChosenProxy} chosen
   * @param {{ allowPrivateCandidates: boolean, connectTimeoutMs?: number, onConnecting?: (proxyId: string) => void }} options
   * @returns {Promise<WebRtcProxy>}
   */
  async #connect(chosen, { allowPrivateCandidates, connectTimeoutMs, onConnecting, openingResource }) {
    // The proxy's local HTTP port (from baseUrl) — used to fire a Local Network
    // Access preflight to the proxy's LAN address, so the browser grants the
    // permission that lets WebRTC data flow to a same-LAN private candidate.
    let proxyLocalPort = null;
    try {
      const u = new URL(chosen.baseUrl);
      const p = parseInt(u.port, 10);
      if (p > 0 && p <= 65535) proxyLocalPort = p;
    } catch (error) {
      // Skipping the preflight is not free: it is what prompts Chromium for
      // the local-network permission, and without the permission a same-LAN
      // pair opens a data channel that carries nothing and dies in five
      // seconds. So the address that could not be read is named.
      console.warn(
        `[torrent-tv] no local port for the preflight — the proxy's address could not be read ` +
        `(${error instanceof Error ? error.message : String(error)})`
      );
    }

    // Same-LAN public-only attempts get a short connect budget (hairpin
    // connects fast or never); everyone else keeps the caller's timeout.
    const effectiveConnectTimeoutMs =
      allowPrivateCandidates === false && chosen.sameNetwork
        ? Math.min(connectTimeoutMs ?? SAME_NETWORK_PUBLIC_CONNECT_TIMEOUT_MS, SAME_NETWORK_PUBLIC_CONNECT_TIMEOUT_MS)
        : connectTimeoutMs;
    if (effectiveConnectTimeoutMs !== connectTimeoutMs) {
      console.debug(
        `[proxy-selector] same-network public-only attempt; connect timeout capped to ${effectiveConnectTimeoutMs}ms`
      );
    }

    // The pick is done; what follows (WebRTC connect + liveness ping) is the
    // round-trip cost. Let the caller relabel from "selecting" to "connecting".
    if (typeof onConnecting === "function") {
      onConnecting(chosen.id);
    }

    const proxy = new WebRtcProxy(chosen.id, proxyLocalPort, allowPrivateCandidates, this.#page);
    try {
      await proxy.connect(effectiveConnectTimeoutMs, openingResource ? { openingResource } : undefined);
    } catch (error) {
      // Attach the LAN probe URL (when a private candidate was seen) so the
      // caller can run the local-network permission flow and retry, then make
      // sure the failed attempt does not linger.
      if (error instanceof Error) {
        error.lanProbeUrl = proxy.lanProbeUrl;
      }
      proxy.close();
      throw error;
    }

    // Liveness gate. A bare "data channel open" is NOT proof the channel can
    // carry data. On a same-LAN pair the browser can nominate a local path
    // (host ↔ peer-reflexive) even in public-only mode — the proxy's LAN
    // address leaks in as a peer-reflexive candidate — and Chromium then blocks
    // the SCTP DATA to that local address without the Local Network permission:
    // the channel opens and dies within milliseconds (observed: a same-LAN
    // Mac/Chrome, "Data channel closed" right after connect). A ping round-trip
    // proves the channel actually moves bytes. On failure this attempt is dead;
    // attach the LAN probe URL so the caller runs the local-network permission
    // flow and retries with local candidates (where the permission makes SCTP
    // flow) instead of surfacing a non-retryable error.
    try {
      const channelRttMs = await proxy.ping();
      getDebugState().proxies.channelRttMs = channelRttMs;
    } catch (pingError) {
      const error = pingError instanceof Error ? pingError : new Error(String(pingError));
      error.lanProbeUrl = proxy.lanProbeUrl;
      if (waitTrace.opening) (this.#openingPingFailures ??= new WeakSet()).add(error);
      proxy.close();
      throw error;
    }

    return proxy;
  }

  /**
   * Rebuild a connection to a specific proxy that was working moments ago
   * (auto-reconnect, same-proxy path). No choice, no permission flow — reuse
   * the exact descriptor (id, LAN port, candidate policy) of the connection
   * that just dropped and dial it again.
   *
   * @param {{ proxyId: string, proxyLocalPort: number | null, allowPrivateCandidates: boolean }} descriptor
   * @param {{ connectTimeoutMs?: number, signal?: AbortSignal, beside?: boolean }} [options]
   *   `beside`: the connection in use stays, and this one is tried beside it.
   * @returns {Promise<WebRtcProxy>} An open, ready-to-use `WebRtcProxy`.
   */
  async reconnectTo({ proxyId, proxyLocalPort, allowPrivateCandidates }, { connectTimeoutMs, signal, beside = false } = {}) {
    const proxy = new WebRtcProxy(proxyId, proxyLocalPort ?? null, allowPrivateCandidates !== false, { ...this.#page, beside });
    const opening = waitTrace.opening;
    const owner = opening?.owner();
    const operation = owner ? opening.op("A2", { resource: owner.resource, demand: null }) : null;
    if (operation) proxy.observeOpeningReconnect(owner, operation);
    try {
      await proxy.connect(connectTimeoutMs, { signal, ...(owner ? { openingResource: owner.resource } : {}) });
      if (owner) {
        operation?.end("success");
        // This helper dials the existing descriptor directly. It runs no
        // chooser, separate ping, or interactive permission flow.
        for (const row of ["A2.1", "A2.3", "A2.4.1", "A2.4.2", "A2.4.3", "A2.4.4", "A2.4.5"]) {
          opening.branch(row, "route-not-used", null, owner.resource);
        }
      }
    } catch (error) {
      operation?.end(error?.name === "AbortError" ? "cancelled" : "failed", "connect-failed");
      owner?.retire();
      proxy.close();
      throw error;
    }
    return proxy;
  }
}
