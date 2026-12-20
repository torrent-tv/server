/**
 * @file The page asks the server whether it still lists the proxy the page
 * watches through, and tells the proxy when it does not (torrent-tv/meta#541).
 *
 * Driven by two events only, the tab becoming visible and the network coming
 * back; there is no timer, so a viewer who only watches asks nothing. It never
 * touches the player, the playback session or the transport: the question is a
 * plain request made by `ask`, and the hint is one method of the connection.
 */

/** How many characters of a proxy id a log line names. */
const ID_LOG_LENGTH = 8;

/**
 * @param {{
 *   getProxy: () => ({ proxyId: string, isOpen: boolean, reportTunnelUnseen: () => void } | null),
 *   ask: (id: string, signal: AbortSignal) => Promise<{ seen?: unknown } | null>,
 *   env?: { document: Document, window: Window },
 *   log: (...parts: unknown[]) => void
 * }} deps
 * @returns {{ start: () => void, stop: () => void }}
 */
export function createTunnelWatch({
  getProxy,
  ask,
  env = { document: globalThis.document, window: globalThis.window },
  log
}) {
  const { document, window } = env;
  let started = false;
  /** The question in flight, if any: its `AbortController`. */
  let pending = null;
  /** What the server last said about the proxy in hand: "seen", "unseen" or "failed". */
  let state = null;
  let stateId = null;
  let stateSince = 0;

  /** Record what the server said and log it when it differs from the previous state. */
  function settle(id, next, detail) {
    const now = Date.now();
    const previous = id === stateId ? state : null;
    const since = stateSince;
    if (previous === next) return;
    state = next;
    stateId = id;
    stateSince = now;
    const name = id.slice(0, ID_LOG_LENGTH);
    if (next === "unseen") {
      log(`[tunnel-watch] the server does not see proxy ${name}; told the proxy`);
    } else if (next === "seen") {
      if (previous !== null) log(`[tunnel-watch] the server sees proxy ${name} again after ${now - since}ms`);
    } else {
      log(`[tunnel-watch] could not ask whether the server sees proxy ${name}: ${detail}`);
    }
  }

  async function check() {
    const proxy = getProxy();
    if (!proxy?.isOpen) return;
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const id = proxy.proxyId;
    let answer;
    try {
      answer = await ask(id, controller.signal);
    } catch (error) {
      if (controller.signal.aborted || getProxy() !== proxy) return;
      settle(id, "failed", error instanceof Error ? error.message : String(error));
      return;
    }
    if (controller.signal.aborted || getProxy() !== proxy) return;
    const seen = answer?.seen;
    if (typeof seen !== "boolean") {
      settle(id, "failed", "the answer has no boolean seen");
      return;
    }
    if (seen) {
      settle(id, "seen");
      return;
    }
    settle(id, "unseen");
    if (!proxy.isOpen) return;
    try {
      proxy.reportTunnelUnseen();
    } catch (error) {
      console.debug(`[tunnel-watch] could not tell proxy ${id.slice(0, ID_LOG_LENGTH)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function onVisibility() {
    if (document.visibilityState === "visible") void check();
  }

  function onOnline() {
    void check();
  }

  return {
    start() {
      if (started) return;
      started = true;
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("online", onOnline);
    },
    stop() {
      if (!started) return;
      started = false;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
    }
  };
}
