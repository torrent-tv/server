import { observeDelivery } from "./delivery-trace.js";

/** The `code` of the error of a file the browser cannot play; no error made from an answer of a proxy has it. */
export const MEDIA_UNSUPPORTED = "MEDIA_UNSUPPORTED";

/**
 * The caller's statement that the browser cannot play this file, written for
 * the viewer (torrent-tv/meta#73).
 *
 * @param {string} message
 * @returns {Error}
 */
function unsupported(message) {
  return Object.assign(new Error(message), { viewerFacing: true, code: MEDIA_UNSUPPORTED });
}

/** Observe loaded media without starting playback or assigning a time limit. */
export function waitForMediaReady(media, { signal, requirePicture = true, unsupportedMessage, onObservation } = {}) {
  return new Promise((resolve, reject) => {
    const events = ["loadedmetadata", "loadeddata", "canplay", "error"];
    const cleanup = () => {
      for (const event of events) media.removeEventListener(event, check);
      signal?.removeEventListener("abort", abort);
    };
    const finish = (error) => {
      cleanup();
      if (onObservation) observeDelivery(() => onObservation(error));
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(signal?.reason instanceof Error ? signal.reason :
      new DOMException("Media preparation cancelled", "AbortError"));
    const check = () => {
      if (signal?.aborted) return abort();
      if (media.error) {
        if (media.error.code === 1) return abort();
        if (media.error.code === 2) {
          return finish(Object.assign(new Error("Media connection failed"), { canRetry: true }));
        }
        return finish(unsupported(unsupportedMessage));
      }
      if (media.readyState < 1) return;
      if (!requirePicture) return finish();
      if (!(media.videoWidth > 0 && media.videoHeight > 0)) {
        return finish(unsupported(unsupportedMessage));
      }
      // HAVE_CURRENT_DATA proves a decoded frame while playback remains paused.
      if (media.readyState >= 2) finish();
    };
    for (const event of events) media.addEventListener(event, check);
    signal?.addEventListener("abort", abort, { once: true });
    check();
  });
}
