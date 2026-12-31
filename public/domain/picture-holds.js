/**
 * @file Who holds the picture while the stream is made ready for a change the
 * viewer asked for, and when a seek's hold may end (torrent-tv/meta#178).
 *
 * Two changes hold the picture today: a soundtrack published as its own
 * rendition, and a seek the proxy does not yet forecast it can play on from.
 * Both are one hold to the state machine (`SWITCHING`); this decides when that
 * hold begins and ends. The picture moves again only when no owner holds it,
 * so a seek finishing cannot release a soundtrack still being prepared, nor
 * the other way round, and a later seek takes the hold over from an earlier
 * one: the earlier seek's late answer releases nothing.
 */

export class PictureHolds {
  /** @type {Set<string>} */
  #owners = new Set();
  #seekSeq = 0;
  #signal;
  #observe;

  /**
   * @param {{ held: () => void, released: () => void }} signal - Called when
   *   the hold is raised (every time an owner takes it — the machine's
   *   self-transition) and when the last owner lets it go.
   */
  constructor(signal, observe = null) {
    this.#signal = signal;
    this.#observe = observe;
  }

  /** @param {string} owner */
  take(owner) {
    this.#owners.add(owner);
    this.#observe?.("taken", owner, this.#owners);
    this.#signal.held();
  }

  /** @param {string} owner */
  release(owner) {
    if (!this.#owners.delete(owner)) return;
    this.#observe?.("released", owner, this.#owners);
    if (this.#owners.size > 0) return;
    this.#signal.released();
  }

  /**
   * A seek takes the hold, in the place of any earlier seek.
   *
   * @returns {number} Which seek holds the picture now.
   */
  beginSeek() {
    const seq = ++this.#seekSeq;
    for (const owner of [...this.#owners]) {
      if (!owner.startsWith("seek:")) continue;
      this.#owners.delete(owner);
      this.#observe?.("superseded", owner, this.#owners);
    }
    this.take(seekOwner(seq));
    return seq;
  }

  /** Whether this seek still holds the picture. @param {number} seq */
  holdsSeek(seq) {
    return seq === this.#seekSeq && this.#owners.has(seekOwner(seq));
  }

  /** @param {number} seq */
  releaseSeek(seq) {
    this.release(seekOwner(seq));
  }

  /** Whether another owner, not the current seek gate, holds release. */
  get heldBeyondSeek() {
    return [...this.#owners].some(owner => !owner.startsWith("seek:"));
  }

  get owners() { return [...this.#owners]; }

  get held() {
    return this.#owners.size > 0;
  }
}

/** @param {number} seq */
function seekOwner(seq) {
  return `seek:${seq}`;
}

/**
 * How long the hold waits before it asks the forecast again: until the moment
 * the forecast says the position may be ready, when that comes before the
 * start's own cadence, and the cadence otherwise. Asked only every 1.5 s, the
 * hold ended up to a cadence after the delay the forecast had stated: 2.5 s and
 * 1.0 s at two seeks of r30 (torrent-tv/meta#178). What releases the picture is
 * the answer to that next question, never the delay itself.
 *
 * @param {{ delaySeconds?: number } | null | undefined} readiness
 * @param {number} cadenceMs - The start's own cadence for the same forecast.
 * @returns {number} Milliseconds.
 */
export function nextSeekHoldAsk(readiness, cadenceMs) {
  const delay = Number(readiness?.delaySeconds);
  return Number.isFinite(delay) && delay > 0 ? Math.min(cadenceMs, delay * 1000) : cadenceMs;
}
