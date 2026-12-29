/** @file A text of hls.min.js as the page's own module, with the browser's names a test gives it. No browser. */

/**
 * @param {string} text - The whole file.
 * @param {Record<string, unknown>} [names] - What `self` holds beside or in place of Node's globals.
 * @returns {typeof import("hls.js").default}
 */
export function hlsModule(text, names = {}) {
  const self = Object.assign(Object.create(globalThis), { location: { href: "http://localhost/" }, ...names });
  const module = { exports: {} };
  new Function("module", "exports", "self", ...Object.keys(names), text)(module, module.exports, self, ...Object.values(names));
  return module.exports;
}

const noTimes = () => ({ start: 0, first: 0, end: 0 });

/**
 * A loader for hls.js whose answers come at once.
 *
 * @param {(url: string) => string | null} answer - The text of a playlist; null leaves the request without an answer.
 * @param {() => number} now
 */
export const answeringLoader = (answer, now) => class {
  stats = { aborted: false, loaded: 0, retry: 0, total: 0, chunkCount: 0, bwEstimate: 0, loading: noTimes(), parsing: noTimes(), buffering: noTimes() };
  load(context, _config, callbacks) {
    this.stats.loading.start = now();
    const data = answer(context.url);
    if (data === null) return;
    setImmediate(() => {
      this.stats.loading.first = this.stats.loading.end = now();
      callbacks.onSuccess({ url: context.url, data, code: 200 }, this.stats, context, null);
    });
  }
  abort() {}
  destroy() {}
};
