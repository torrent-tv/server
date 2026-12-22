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

  async move(position, { stopLoad, reportSeek, startLoad }) {
    if (!Number.isFinite(position) || position < 0) return;
    this.value = position;
    const revision = ++this.#revision;
    stopLoad();
    this.#restatingRevision = revision;
    try {
      await reportSeek(position);
    } catch (error) {
      if (revision !== this.#revision) return;
      this.#restatingRevision = null;
      throw error;
    }
    if (revision !== this.#revision) return;
    try {
      startLoad(position);
    } finally {
      this.#restatingRevision = null;
    }
  }
}
