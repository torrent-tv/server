/**
 * @file Dial-back reachability probe.
 *
 * When a proxy reports the port it opened on its home router (via UPnP/NAT-PMP),
 * the server connects to that public endpoint **from the droplet** — the same
 * external vantage a real viewer has — and checks `GET /healthz` returns 200.
 * Only then is the endpoint considered usable from the internet.
 *
 * This is the automated version of the manual check
 * (`curl http://<proxy-ip>:<port>/healthz` from the server). A router can accept
 * a UPnP mapping that is still not reachable (CGNAT, double NAT), so the report
 * alone is not enough — the dial-back is the source of truth.
 *
 * Only a public address is connected to; any other one cannot be reached from
 * the internet and is recorded as such (`openspec/specs/proxy-reachability`).
 */

import { BlockList, isIPv4 } from "node:net";
import { loggedProxyId } from "../utils/proxy-id.js";
import { nowIso } from "../utils/time.js";

/** How long to wait for the proxy's /healthz before declaring it unreachable. */
const PROBE_TIMEOUT_MS = 5_000;
/** Re-probe connected proxies on this interval (IP/lease can change silently). */
const REPROBE_INTERVAL_MS = 5 * 60_000;

/** The IPv6 addresses given out for the internet; no other one is public. */
const GLOBAL_UNICAST = new BlockList();
GLOBAL_UNICAST.addSubnet("2000::", 3, "ipv6");

/** The IPv4 addresses, and those of `GLOBAL_UNICAST`, that are not public. */
const NOT_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // unspecified and reserved
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // reserved
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // reserved
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4] // reserved
]) {
  NOT_PUBLIC.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["2001::", 23], // reserved
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // IPv4 in IPv6
  ["3fff::", 20] // documentation
]) {
  NOT_PUBLIC.addSubnet(network, prefix, "ipv6");
}

/**
 * Whether an address is one of the internet.
 *
 * @param {string} ip - An address `node:net` `isIP` accepts, without a zone.
 * @returns {boolean}
 */
function isPublicAddress(ip) {
  if (isIPv4(ip)) {
    return !NOT_PUBLIC.check(ip, "ipv4");
  }
  return GLOBAL_UNICAST.check(ip, "ipv6") && !NOT_PUBLIC.check(ip, "ipv6");
}

/**
 * @typedef {Object} ProxyEndpoint
 * @property {string | null} externalIp
 * @property {number}        externalPort
 * @property {"TCP" | "UDP"} protocol
 */

/**
 * Build the dial-back URL for an endpoint, or null if it cannot be probed
 * over HTTP (no external IP, or a UDP-only mapping).
 *
 * @param {ProxyEndpoint} endpoint
 * @returns {string | null}
 */
function buildProbeUrl(endpoint) {
  if (!endpoint.externalIp) {
    return null;
  }
  if (endpoint.protocol === "UDP") {
    return null;
  }
  // IPv6 literals must be bracketed in a URL.
  const host = endpoint.externalIp.includes(":") ? `[${endpoint.externalIp}]` : endpoint.externalIp;
  return `http://${host}:${endpoint.externalPort}/healthz`;
}

/**
 * Create the reachability prober.
 *
 * @param {object} deps
 * @param {import("../store/proxy-clients-store.js").ProxyClientsStore} deps.clientsStore
 * @param {import("./proxy-tunnel-server.js").ProxyTunnelServer} deps.tunnelServer
 * @returns {{ probe: (proxyId: string, endpoint: ProxyEndpoint) => Promise<void>, start: () => void, stop: () => void }}
 */
export function createReachabilityProber({ clientsStore, tunnelServer }) {
  /** @type {ReturnType<typeof setInterval> | null} */
  let reprobeTimer = null;

  /**
   * Dial back to a proxy's reported endpoint and record the result. An
   * endpoint that is not a public address is recorded without a connection.
   * The result is recorded only while the proxy is connected and the store the
   * check was started for and the endpoint are its current ones
   * (`proxy-reachability`).
   *
   * @param {string} proxyId
   * @param {ProxyEndpoint} endpoint
   * @returns {Promise<void>}
   */
  async function check(proxyId, endpoint) {
    const isCurrent = tunnelServer.endpointWatch(proxyId, endpoint);
    const record = (reachable, result) => {
      const current = isCurrent();
      if (current) {
        clientsStore.setReachability(proxyId, { endpoint, reachable, lastProbedAt: nowIso() });
      }
      console.log(`[reachability] ${loggedProxyId(proxyId)}: ${result}${current ? "" : "; not stored, the store or the address is no longer current"}`);
    };

    if (endpoint.externalIp && !isPublicAddress(endpoint.externalIp)) {
      record(false, `${endpoint.externalIp} is not a public address; reachable=false`);
      return;
    }

    const url = buildProbeUrl(endpoint);
    if (!url) {
      // Endpoint cannot be probed over HTTP (no public IP yet, or UDP-only).
      // Record the endpoint but leave reachability unknown.
      record(null, `endpoint not HTTP-probeable (${JSON.stringify(endpoint)}); reachable=unknown`);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    const startedAt = Date.now();
    let reachable = false;
    try {
      const response = await fetch(url, { method: "GET", signal: controller.signal, redirect: "manual" });
      reachable = response.status === 200;
    } catch {
      reachable = false;
    } finally {
      clearTimeout(timer);
    }

    const ms = Date.now() - startedAt;
    record(reachable, `${url} → ${reachable ? "reachable" : "unreachable"} (${ms}ms)`);
  }

  /**
   * Check a proxy's endpoint. A check that fails is logged and never rejects:
   * the checks of other proxies go on.
   *
   * @param {string} proxyId
   * @param {ProxyEndpoint} endpoint
   * @returns {Promise<void>}
   */
  async function probe(proxyId, endpoint) {
    try {
      await check(proxyId, endpoint);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`[reachability] ${loggedProxyId(proxyId)}: check failed (${JSON.stringify(message)})`);
    }
  }

  /**
   * Re-probe every connected proxy that has a stored endpoint. Disconnected
   * proxies are skipped (they cannot serve a viewer anyway).
   *
   * @returns {Promise<void>}
   */
  async function reprobeAll() {
    const candidates = clientsStore
      .listClients()
      .filter((client) => client.endpoint && tunnelServer.isConnected(client.id));
    await Promise.all(candidates.map((client) => probe(client.id, client.endpoint)));
  }

  return {
    probe,

    /**
     * Start the periodic re-probe loop. Idempotent.
     *
     * @returns {void}
     */
    start() {
      if (reprobeTimer) {
        return;
      }
      reprobeTimer = setInterval(() => {
        void reprobeAll().catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          console.log(`[reachability] re-probe sweep failed: ${message}`);
        });
      }, REPROBE_INTERVAL_MS);
      reprobeTimer.unref?.();
    },

    /**
     * Stop the periodic re-probe loop.
     *
     * @returns {void}
     */
    stop() {
      if (reprobeTimer) {
        clearInterval(reprobeTimer);
        reprobeTimer = null;
      }
    }
  };
}
