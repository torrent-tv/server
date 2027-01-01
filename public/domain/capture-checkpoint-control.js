import { readCaptureCheckpointRequest, readCaptureCheckpointReceipt } from "@torrent-tv/contract/envelope.js";
import { actualTraceRecordKey } from "@torrent-tv/contract/actual-trace.js";

const MAX_LEASE_MS = 600_000;
const MAX_CHECKPOINTS = 64;
const RESPONSE_BACKSTOP_MS = 10_000;

// 32 bytes in canonical unpadded base64url: the last sextet has two zero bits.
export const captureTokenValid = token => typeof token === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(token);
// The response is byte-bounded by the raw transport before this check. Reject
// duplicate keys, including escaped spellings, before JSON.parse erases them.
export function parseCaptureReceiptJson(text) {
  try {
    const value = JSON.parse(text);
    const tokens = text.match(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/g) ?? [];
    let cursor = 0;
    function scan() {
      const token = tokens[cursor++];
      if (token === "{") {
        const keys = new Set();
        while (tokens[cursor] !== "}") {
          const key = JSON.parse(tokens[cursor++]);
          if (keys.has(key)) throw new Error("duplicate");
          keys.add(key);
          cursor++;
          scan();
          if (tokens[cursor] !== ",") break;
          cursor++;
        }
        cursor++;
      } else if (token === "[") {
        while (tokens[cursor] !== "]") {
          scan();
          if (tokens[cursor] !== ",") break;
          cursor++;
        }
        cursor++;
      }
    }
    scan();
    return value;
  } catch {
    // silent-ok: malformed authorization replies are not logged.
    return undefined;
  }
}

export function exactCaptureReceipt(request, raw) {
  const receipt = readCaptureCheckpointReceipt(raw);
  if (!receipt) return;
  const { worker: _worker, proxy: _proxy, ...echo } = receipt;
  if (actualTraceRecordKey(request) === actualTraceRecordKey(echo)) return receipt;
}

export function createCaptureCheckpointControl({ actual, transportOf, transportGenerationOf = () => 0, logger, enabled }) {
  let lease, busy = false, ended, closed = false;
  const currentTransport = () => {
    const transport = transportOf();
    return transport?.isOpen ? transport : undefined;
  };
  const page = () => !closed && enabled() ? actual.capturePage() : undefined;
  const current = active => page() === active.page && lease === active &&
    active.transport === currentTransport() && active.transport.connection === active.connection &&
    active.transport.captureConnectionGeneration === active.generation && transportGenerationOf() === active.loadingGeneration && performance.now() < active.expires;
  const ownerMatches = (a, b) => a.owner === b.owner && a.epoch === b.epoch;
  return {
    page,
    async checkpoint(body, { signal } = {}) {
      const request = readCaptureCheckpointRequest(body?.request);
      if (!request || !captureTokenValid(body?.token) || Object.keys(body).length !== 2 ||
          request.page !== page() || busy || ended || signal?.aborted) return;
      const transport = currentTransport();
      if (!transport) return;
      let active = lease;
      if (!active && request.phase === "start") {
        active = { page: request.page, capture: request.capture, transport, connection: transport.connection,
          generation: transport.captureConnectionGeneration, loadingGeneration: transportGenerationOf(), expires: performance.now() + MAX_LEASE_MS, nonces: new Set() };
        lease = active;
      }
      if (!active || active.capture !== request.capture || !current(active) || active.nonces.has(request.checkpoint) ||
          active.nonces.size >= MAX_CHECKPOINTS || (active.nonces.size === 0) !== (request.phase === "start") ||
          active.nonces.size === MAX_CHECKPOINTS - 1 && request.phase !== "end") return;
      const scopeCurrent = request.phase === "sample" ? actual.captureCheckpointScope(request.scope) : () => true;
      if (!scopeCurrent?.()) return;
      busy = true;
      active.nonces.add(request.checkpoint);
      const abort = new AbortController();
      const cancel = () => abort.abort();
      signal?.addEventListener("abort", cancel, { once: true });
      if (typeof window === "object") window.addEventListener("pagehide", cancel, { once: true });
      const timer = setTimeout(cancel, RESPONSE_BACKSTOP_MS);
      let stop;
      try {
        const aborted = new Promise(resolve => {
          stop = () => resolve(undefined);
          abort.signal.addEventListener("abort", stop, { once: true });
        });
        if (signal?.aborted) cancel();
        const raw = await Promise.race([transport.captureCheckpoint(request, body.token, { signal: abort.signal }), aborted]);
        const receipt = exactCaptureReceipt(request, raw);
        if (!receipt || abort.signal.aborted || !current(active) || !scopeCurrent() ||
            active.worker && (!ownerMatches(active.worker, receipt.worker) || !ownerMatches(active.proxy, receipt.proxy) ||
              receipt.worker.sequence <= active.worker.sequence || receipt.proxy.sequence <= active.proxy.sequence)) {
          lease = undefined;
          closed = true;
          return;
        }
        const record = actual.checkpointReceipt(request, receipt);
        if (!record) { lease = undefined; closed = true; return; }
        active.worker = receipt.worker;
        active.proxy = receipt.proxy;
        if (request.phase === "end") ended = record;
        return record;
      } catch {
        // silent-ok: never expose the authorization token or raw response.
        lease = undefined;
        closed = true;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (typeof window === "object") window.removeEventListener("pagehide", cancel);
        if (stop) abort.signal.removeEventListener("abort", stop);
        busy = false;
      }
    },
    async close({ signal } = {}) {
      if (!ended || busy || !lease || !current(lease) || signal?.aborted || closed) return;
      closed = true;
      const end = actual.closeCaptureTrace();
      if (!end || end.incarnation !== ended.incarnation || !logger?.flushCaptureEnd) return;
      try {
        const accepted = await logger.flushCaptureEnd(end, { signal });
        if (!signal?.aborted && accepted && ["proxy", "server"].includes(accepted.route) &&
            Number.isSafeInteger(accepted.batchSeq) && accepted.owner === end.incarnation &&
            accepted.sequence === end.sequence && accepted.highWater === end.highWater) return { end, accepted };
      } catch {
        // silent-ok: a missing batch acknowledgement cannot establish proof.
        return undefined;
      }
    }
  };
}
