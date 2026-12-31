import { Worker } from "node:worker_threads";
import { createDropLog } from "@torrent-tv/contract/envelope.js";
import { readObject, writeObject } from "@torrent-tv/contract/inside.js";

const MAIN_THREAD = "/threads/main";
const CACHE_THREAD = "/threads/cache";

/**
 * Shared, persistent cache; the index and values remain on disk. The worker is
 * asked and answers with the `cache.*` events of the contract. Whatever goes
 * wrong is a miss or a value that is not kept: no caller is refused for it.
 */
export class DiskCache {
  #worker;
  /** The requests without an answer, by the id of their event. @type {Map<string, { resolve: (result: any) => void, bytes: number }>} */
  #pending = new Map();
  #drops = createDropLog({ from: CACHE_THREAD, warn: (line) => console.warn(line) });
  #failed = false;
  #reported = false;
  #queuedBytes = 0;
  #now;
  #closing = false;

  constructor({ directory, budgetBytes = 1024 ** 3, reserveBytes = 256 * 1024 ** 2, maxEntryBytes = 8 * 1024 ** 2, now = Date.now }) {
    this.#now = now;
    this.#worker = new Worker(new URL("./cache-worker.js", import.meta.url), {
      workerData: { directory, budgetBytes, reserveBytes, maxEntryBytes }
    });
    this.#worker.on("message", (message) => this.#onAnswer(message));
    this.#worker.on("error", error => { this.#report(error.code ?? "worker-failed"); this.#stop("worker-failed"); });
    this.#worker.on("exit", () => {
      if (!this.#closing) this.#report("worker-exited");
      this.#stop("worker-exited");
      this.#drops.close();
    });
  }

  #onAnswer(message) {
    const { event, ...refusal } = readObject(message, { source: CACHE_THREAD, types: ["cache.result"] });
    if (!event) {
      this.#drops.dropped(refusal);
      // The request it names gets no other answer.
      this.#settle(message?.causationid, undefined);
      return;
    }
    if (event.data.error !== undefined) this.#report(event.data.error);
    this.#settle(event.causationid, event.data.result);
  }

  #settle(id, result) {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    this.#queuedBytes -= pending.bytes;
    pending.resolve(result);
  }

  #report(reason) {
    if (this.#reported) return;
    this.#reported = true;
    console.warn(`[cache] disk cache unavailable: ${reason}`);
  }

  #stop(reason) {
    this.#failed = true;
    if (this.#pending.size) this.#report(reason);
    for (const { resolve } of this.#pending.values()) resolve(undefined);
    this.#pending.clear();
    this.#queuedBytes = 0;
  }

  #ask(type, data, bytes = 0) {
    // Bound queued values too: the disk budget is not a RAM budget.
    if (this.#failed || this.#pending.size >= 16 || bytes > 8 * 1024 ** 2 || this.#queuedBytes + bytes > 16 * 1024 ** 2) return Promise.resolve(undefined);
    return new Promise(resolve => {
      const event = writeObject(type, MAIN_THREAD, data);
      this.#pending.set(event.id, { resolve, bytes });
      this.#queuedBytes += bytes;
      try {
        this.#worker.postMessage(event);
      } catch (error) {
        console.warn(`[cache] not sent: ${error.name}`);
        this.#settle(event.id, undefined);
      }
    });
  }

  #set(key, value, ttlMs) {
    let text;
    try {
      text = JSON.stringify(value);
    } catch (error) {
      console.warn(`[cache] not kept, no JSON: ${error.name}`);
    }
    if (text === undefined) return Promise.resolve(undefined);
    return this.#ask("cache.set", { key, value, ttlMs, now: this.#now() }, Buffer.byteLength(text));
  }

  namespace(prefix) {
    return {
      get: key => this.#ask("cache.get", { key: `${prefix}|${key}`, now: this.#now() }),
      set: (key, value, ttlMs) => this.#set(`${prefix}|${key}`, value, ttlMs)
    };
  }

  async close() {
    this.#closing = true;
    await this.#ask("cache.close", {});
    await this.#worker.terminate();
  }
}
