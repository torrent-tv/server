import { MEDIA_INFO_EVENTS } from "../../shared/events.js";
import { pageFacts } from "../../shared/page-facts.js";
import { filterSubtitleOffers, providerSubtitleQuery } from "../../domain/provider-subtitles.js";

/** Provider discovery follows the active picture without delaying playback. */
export class ProviderSubtitles {
  #facts = pageFacts();
  #file = null;
  #key = null;
  #abort = null;
  #identityKey = null;
  #identityAbort = null;
  #onItems;

  constructor(onItems) {
    this.#onItems = onItems;
    this.#facts.listen(["mediaInfo"], () => {
      if (this.#state === null) this.clear();
      else void this.#search();
    });
  }

  /** What is known of the release. */
  get #state() {
    return this.#facts.get("mediaInfo");
  }

  clear() {
    this.#abort?.abort();
    this.#identityAbort?.abort();
    this.#abort = null;
    this.#identityAbort = null;
    this.#file = null;
    this.#key = null;
    this.#identityKey = null;
  }
  start(fileIndex) { this.clear(); this.#file = fileIndex; void this.#search(); }
  retry() { this.#key = null; this.#identityKey = null; void this.#search(); }

  async #search() {
    if (this.#file === null) return;
    const state = this.#state;
    const file = this.#facts.get("files").all.find(one => one.index === this.#file);
    const query = providerSubtitleQuery({ ...state, files: { [this.#file]: file } }, this.#file);
    if (!query) {
      if (this.#key !== null) {
        this.#abort?.abort();
        this.#abort = null;
        this.#key = null;
        this.#onItems([], []);
      }
      return;
    }
    const tmdb = state?.work?.sources?.tmdb;
    const uncertainWork = tmdb?.identification === "scored" || state?.work?.identification === "scored";
    if (uncertainWork && query.fingerprint && (query.tmdbId || query.imdbId)) this.#identifyByHash(query);
    const key = JSON.stringify(query);
    if (key === this.#key) return;
    this.#abort?.abort();
    const abort = new AbortController();
    this.#abort = abort;
    this.#key = key;
    try {
      const response = await fetch("/api/subtitles/search", {
        method: "POST", headers: requestHeaders(), body: key,
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(35_000)])
      });
      if (!response.ok) throw new Error(`subtitle search returned ${response.status}`);
      const data = await response.json();
      if (this.#abort !== abort || abort.signal.aborted) return;
      const offers = filterSubtitleOffers((data.providers ?? []).flatMap(p => p.items ?? []));
      if (!query.tmdbId && !query.imdbId) this.#publishHashIdentity(offers.items, this.#state?.selection, this.#file, abort, false);
      const statuses = [...(data.providers ?? [])];
      if (offers.excludedLanguages.length) statuses.push({ provider: "Subtitle matching", status: "no-suitable", languages: offers.excludedLanguages });
      this.#onItems(offers.items, statuses);
    } catch (error) {
      if (abort.signal.aborted) return;
      console.warn("[subtitles] provider discovery unavailable", error);
      this.#onItems([], [{ provider: "Provider search", status: "unavailable" }]);
    }
  }

  #identifyByHash(query) {
    const selection = this.#state?.selection;
    const fileIndex = this.#file;
    const fingerprint = query.fingerprint;
    const key = `${selection}|${fileIndex}|${fingerprint.hash}|${fingerprint.size}`;
    if (key === this.#identityKey) return;
    this.#identityAbort?.abort();
    const abort = new AbortController();
    this.#identityAbort = abort;
    this.#identityKey = key;
    const body = { fingerprint, ...(query.query ? { query: query.query } : {}) };
    void fetch("/api/subtitles/search", {
      method: "POST", headers: requestHeaders(), body: JSON.stringify(body),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(35_000)])
    }).then(async response => {
      if (!response.ok) throw new Error(`hash identity search returned ${response.status}`);
      const data = await response.json();
      const items = (data.providers ?? []).flatMap(provider => provider.items ?? []);
      this.#publishHashIdentity(items, selection, fileIndex, abort, true);
    }).catch(error => {
      if (abort.signal.aborted) return;
      console.warn("[subtitles] hash identity search unavailable", error);
    });
  }

  #publishHashIdentity(items, selection, fileIndex, abort, independent) {
    const active = independent ? this.#identityAbort === abort : this.#abort === abort;
    if (!active || abort.signal.aborted || selection !== this.#state?.selection || fileIndex !== this.#file) return;
    const match = items.find(item => item.provider === "opensubtitles" && item.hashMatch === true && item.identity);
    if (!match) return;
    document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.HASH_IDENTITY, { detail: { selection, fileIndex, identity: match.identity } }));
  }

  async load(item, signal) {
    const request = token => fetch("/api/subtitles/file", {
      method: "POST", headers: requestHeaders(), body: JSON.stringify({ token }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(50_000)])
    });
    let response = await request(item.token);
    if (response.status === 410 && this.#key) {
      await response.body?.cancel();
      // A restart rotates selection permits. Refresh discovery once; a refused
      // permit has not consumed a download, so this cannot double-charge one.
      const refreshed = await fetch("/api/subtitles/search", {
        method: "POST", headers: requestHeaders(), body: this.#key,
        signal: AbortSignal.any([signal, AbortSignal.timeout(35_000)])
      });
      if (refreshed.ok) {
        const data = await refreshed.json();
        const current = (data.providers ?? []).flatMap(p => p.items ?? []).find(candidate => candidate.provider === item.provider && candidate.id === item.id);
        if (current) { item.token = current.token; response = await request(current.token); }
      }
    }
    if (!response.ok) throw new Error(`subtitle download returned ${response.status}`);
    const text = await response.text();
    if (!text.startsWith("WEBVTT")) throw new Error("invalid subtitle document");
    return text;
  }
}
import { requestHeaders } from "../../shared/request-headers.js";
