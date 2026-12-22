/**
 * @file The page's request ledger for the net report (#ttv-259).
 *
 * Every request of the page passes `ProxyTransport.fetch`; the ledger records
 * when each was released, its link, bytes so far and outcome, so the proxy can
 * tell requests the browser has released from work it has only planned. The
 * proxy reads the report as untrusted input: sizes are capped here too.
 */

import { SAMPLE_WINDOW_MS } from "./fragment-service.js";

// chosen: memory and wire bound only; a cut is counted in `cut`, never hidden.
export const MAX_ENTRIES = 64;
const MAX_PATH_LENGTH = 200;
const OUTCOMES = new Set(["completed", "cancelled", "failed", "replaced"]);
// The hls.js stream states the wire names; any other is reported as `OTHER`.
// WAITING_INIT_PTS and WAITING_TRACK are the audio stream's waits.
const WIRE_STATES = new Set(["STOPPED", "IDLE", "FRAG_LOADING", "PARSING", "PARSED", "ENDED", "ERROR", "WAITING_LEVEL",
  "WAITING_INIT_PTS", "WAITING_TRACK"]);
// Why the page stopped loading; the proxy reads the same closed set, any other value is dropped.
export const STOPPED_FOR_SEEK = "seek-restatement";
const STOPPED_FOR = new Set([STOPPED_FOR_SEEK]);
const noStreams = () => ({ forwardLimitSeconds: null, streams: { video: null, audio: null } });

/**
 * The request path as the ledger and the proxy name it: without `consumer`
 * (it differs per viewer, not per request), with `generation`, capped.
 *
 * @param {string} path
 * @returns {string}
 */
export function demandPathOf(path) {
  const text = String(path);
  const at = text.indexOf("?");
  if (at === -1) return text.slice(0, MAX_PATH_LENGTH);
  const query = text.slice(at + 1).split("&").filter(part => part.split("=")[0] !== "consumer");
  return (query.length > 0 ? `${text.slice(0, at)}?${query.join("&")}` : text.slice(0, at)).slice(0, MAX_PATH_LENGTH);
}

export class RequestDemand {
  #records = [];
  #attempts = new Map();
  // The cut said last, so a log line is written on the edge and not per report.
  #said = { open: false, closed: false };

  /** Start a new reporter epoch: nothing of the earlier one is reported. */
  reset() {
    this.#records = [];
    this.#attempts = new Map();
    this.#said = { open: false, closed: false };
  }

  /**
   * Record a request released at `now`.
   *
   * @param {{ method: string, path: string, now: number }} request
   * @returns {{ id: string, demand: { bytes: number, link: string|null } }}
   *   The handle `close` takes; `demand` is filled by `WebRtcProxy` while the request runs.
   */
  open({ method, path, now }) {
    this.#forget(now);
    const demandPath = demandPathOf(path);
    const key = `${method} ${demandPath}`;
    const attempt = (this.#attempts.get(key) ?? 0) + 1;
    this.#attempts.set(key, attempt);
    const handle = { id: `${key} #${attempt}`, demand: { bytes: 0, link: null } };
    this.#records.push({ handle, key, method, path: demandPath, attempt, openedAt: now, closedAt: null, outcome: null,
      bytes: 0, link: null });
    return handle;
  }

  /**
   * Record how a request ended. Closing twice, or a handle of an earlier epoch
   * or never opened, changes nothing.
   *
   * @param {{ id: string, demand: object }} handle - What `open` returned.
   * @param {"completed"|"cancelled"|"failed"|"replaced"} outcome
   * @param {number} now
   */
  close(handle, outcome, now) {
    if (!OUTCOMES.has(outcome)) return;
    const record = this.#records.find(item => item.handle === handle);
    if (!record || record.closedAt !== null) return;
    record.closedAt = now;
    record.outcome = outcome;
    record.bytes = handle.demand.bytes;
    record.link = handle.demand.link;
    this.#forget(now);
  }

  /**
   * The open requests and those closed in the last `SAMPLE_WINDOW_MS`, each in
   * the order they were opened. `open` keeps the first `MAX_ENTRIES` opened,
   * `closed` the `MAX_ENTRIES` closed most recently; `cut` counts what each
   * list dropped.
   *
   * @param {number} now
   * @returns {{ open: object[], closed: object[], cut: { open: number, closed: number } }}
   */
  snapshot(now) {
    this.#forget(now);
    const open = [];
    const closed = [];
    for (const record of this.#records) {
      const base = { id: record.handle.id, path: record.path, method: record.method, attempt: record.attempt,
        releasedAgeMs: now - record.openedAt };
      if (record.closedAt === null) {
        open.push({ ...base, link: record.handle.demand.link, receivedBytes: record.handle.demand.bytes });
      } else {
        closed.push({ ...base, link: record.link, receivedBytes: record.bytes, outcome: record.outcome,
          closedAgeMs: now - record.closedAt });
      }
    }
    const cut = {
      open: Math.max(0, open.length - MAX_ENTRIES),
      closed: Math.max(0, closed.length - MAX_ENTRIES)
    };
    // The kept ones are the most recently closed; they stay listed in opening order.
    const kept = new Set([...closed].sort((a, b) => a.closedAgeMs - b.closedAgeMs).slice(0, MAX_ENTRIES));
    this.#sayCut(cut);
    return { open: open.slice(0, MAX_ENTRIES), closed: closed.filter(entry => kept.has(entry)), cut };
  }

  // Log the cut on its edges: reports come every 1.5 s.
  #sayCut(cut) {
    const said = this.#said;
    if (cut.closed > 0 && !said.closed) {
      console.debug(`[torrent-tv][demand] closed list cut: dropped=${cut.closed} kept=${MAX_ENTRIES} window=${SAMPLE_WINDOW_MS}ms`);
    } else if (cut.closed === 0 && said.closed) {
      console.debug("[torrent-tv][demand] closed list no longer cut");
    }
    if (cut.open > 0 && !said.open) console.warn(`[torrent-tv][demand] open list cut: dropped=${cut.open}`);
    said.closed = cut.closed > 0;
    said.open = cut.open > 0;
  }

  // Closed records leave when they are older than the window; a key lives as long as a record of it does, so
  // `#attempts` is bounded by the records and no number is chosen for it.
  #forget(now) {
    this.#records = this.#records.filter(record => record.closedAt === null || now - record.closedAt <= SAMPLE_WINDOW_MS);
    const live = new Set(this.#records.map(record => record.key));
    for (const key of this.#attempts.keys()) {
      if (!live.has(key)) this.#attempts.delete(key);
    }
  }
}

export const requestDemand = new RequestDemand();

let streamsUnreadable = false;
const finite = value => typeof value === "number" && Number.isFinite(value);

function streamOf(entry, now, stoppedFor) {
  if (!entry || typeof entry !== "object") return null;
  const frag = entry.frag;
  const start = frag?.stats?.loading?.start;
  const state = WIRE_STATES.has(entry.state) ? entry.state : "OTHER";
  return {
    state,
    sn: Number.isSafeInteger(frag?.sn) ? frag.sn : null,
    releasedAgeMs: finite(start) && now - start > 0 ? now - start : null,
    ...(state === "STOPPED" && STOPPED_FOR.has(stoppedFor) ? { stoppedFor } : {})
  };
}

/**
 * The state of each hls.js stream and the forward limit it gates on.
 *
 * @param {object} hls - The hls.js instance.
 * @param {number} [now] - Same clock as `frag.stats.loading.start`.
 * @param {string | null} [stoppedFor] - Why the page stopped loading
 *   (`STOPPED_FOR_SEEK`); carried by each `STOPPED` stream entry; any value
 *   outside `STOPPED_FOR` is dropped.
 * @returns {{ forwardLimitSeconds: number|null, streams: { video: object|null, audio: object|null } }}
 */
export function inFlightStreamsOf(hls, now = performance.now(), stoppedFor = null) {
  let read;
  try {
    const inFlight = hls?.inFlightFragments;
    if (!inFlight || typeof inFlight !== "object") {
      read = noStreams();
    } else {
      const limit = hls.maxBufferLength;
      read = {
        forwardLimitSeconds: finite(limit) && limit > 0 ? limit : null,
        streams: { video: streamOf(inFlight.main, now, stoppedFor), audio: streamOf(inFlight.audio, now, stoppedFor) }
      };
    }
  } catch (error) {
    // Unknown stays unknown, said once per outage: reports come every 1.5 s.
    if (!streamsUnreadable) console.warn("[torrent-tv][demand] hls.js streams could not be read", error);
    streamsUnreadable = true;
    return noStreams();
  }
  streamsUnreadable = false; // the outage ends only when a whole read completed
  return read;
}
