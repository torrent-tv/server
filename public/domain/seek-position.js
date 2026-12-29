/** The chosen destination survives metadata waits and asynchronous proxy replies. */
export class SeekPosition {
  value = null;
  /** The id of the present move's seek, null before it is written; undefined once the move has ended or a reset forgot it. */
  #seekId = undefined;

  /**
   * True between a seek's `stopLoad()` and its end (`startLoad()` ran, the
   * wait for the answer ended without one, or a later move or reset took over):
   * the report says the stopped streams wait for the proxy's seek answer.
   *
   * @returns {boolean}
   */
  get restating() {
    return this.#seekId !== undefined;
  }

  /** Sets the position without a seek, and forgets the present move: its answer starts nothing. */
  reset(position = null) {
    this.value = position;
    this.#seekId = undefined;
  }

  /**
   * Moves to `position`: stops loading, writes the seek, then resumes loading
   * once the proxy has adopted it. `reportSeek(position)` gives the seek's `id`
   * and `ended`, the end of its wait (`viewing-store.js`).
   * `announced(position)` is optional and runs once in the same synchronous step
   * that writes the seek, still inside the restating window: the page states the
   * demand of the new place there, so the proxy reads it before any request of
   * it. It runs for every move, also one that a later move supersedes, and when
   * the seek is then refused. `restated(position)` is optional and runs once
   * between the answer and `startLoad`, still inside the restating window, only
   * for a move that is still the present one: the page states its demand there
   * too, with the state after the answer.
   *
   * @returns {Promise<void>} Rejects with the error of a refused seek. A wait
   *   that ends `superseded` or `connection-lost` starts nothing and is no error.
   */
  async move(position, { stopLoad, reportSeek, announced, restated, startLoad }) {
    if (!Number.isFinite(position) || position < 0) return;
    this.value = position;
    this.#seekId = undefined;
    stopLoad();
    this.#seekId = null;
    let id = null;
    try {
      const seek = reportSeek(position);
      id = this.#seekId = seek.id;
      // `announced` may throw before the end of the wait is awaited, which is then not unhandled.
      seek.ended.catch(() => {});
      announced?.(position);
      if (await seek.ended !== "adopted" || this.#seekId !== id) return;
      restated?.(position);
      startLoad(position);
    } catch (error) {
      if (this.#seekId === id) throw error;
    } finally {
      if (this.#seekId === id) this.#seekId = undefined;
    }
  }
}
