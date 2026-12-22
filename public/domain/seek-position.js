/** The chosen destination survives metadata waits and asynchronous proxy replies. */
export class SeekPosition {
  value = null;
  #revision = 0;
  #restatingRevision = null;

  /**
   * True between a seek's `stopLoad()` and its end (`startLoad()` ran, the
   * report failed, or a later move or reset took over): the report says the
   * stopped streams wait for the proxy's seek answer.
   *
   * @returns {boolean}
   */
  get restating() {
    return this.#restatingRevision === this.#revision;
  }

  reset(position = null) {
    this.value = position;
    this.#revision += 1;
  }

  /**
   * Moves to `position`: stops loading, has the proxy answer the seek, then
   * resumes loading. `announced(position)` is optional and runs once in the same
   * synchronous step that hands the seek to `reportSeek`, before the answer is
   * awaited, still inside the restating window: the page states the demand of the
   * new viewing there, so the proxy reads it before any request of it. It runs for
   * every move, also one that a later move supersedes, and when `reportSeek` then
   * fails. `restated(position)` is optional and runs once between the answer and
   * `startLoad`, still inside the restating window, only for a move that is still
   * the latest: the page states its demand there too, with the state after the
   * answer.
   */
  async move(position, { stopLoad, reportSeek, announced, restated, startLoad }) {
    if (!Number.isFinite(position) || position < 0) return;
    this.value = position;
    const revision = ++this.#revision;
    stopLoad();
    this.#restatingRevision = revision;
    try {
      const answered = Promise.resolve(reportSeek(position));
      // `announced` may throw before the answer is awaited: the answer is then not unhandled.
      answered.catch(() => {});
      announced?.(position);
      await answered;
    } catch (error) {
      if (revision !== this.#revision) return;
      this.#restatingRevision = null;
      throw error;
    }
    if (revision !== this.#revision) return;
    try {
      restated?.(position);
      startLoad(position);
    } finally {
      this.#restatingRevision = null;
    }
  }
}
