/**
 * @file The lines of one text track, changed by what differs (torrent-tv/meta#574, stage 4). `track.cues` is not read: it
 * is null while the track's mode is `disabled`, which is when most tracks get their lines.
 */

/** What makes a line the same line: its start in whole milliseconds and its text. */
export const identityOf = ({ start, text }) => `${Math.round(start * 1000)} ${text}`;

export class TrackCues {
  #track;
  /** The cue of each line the track holds, by the line's identity. */
  #cues = new Map();

  /** @param {TextTrack} track */
  constructor(track) {
    this.#track = track;
  }

  /**
   * Make the track hold these lines and no others. A cue that stays is not taken off the track.
   *
   * @param {{ start: number, end: number, text: string }[]} lines
   * @param {(identity: string) => void} [onApplied] - A line added or updated successfully on this track.
   * @returns {{ added: number, removed: number, changed: number }}
   */
  show(lines, onApplied) {
    const wanted = new Map(lines.map((line) => [identityOf(line), line]));
    let added = 0;
    let removed = 0;
    let changed = 0;
    for (const [identity, cue] of this.#cues) {
      if (wanted.has(identity)) continue;
      this.#track.removeCue(cue);
      this.#cues.delete(identity);
      removed += 1;
    }
    for (const [identity, { start, end, text }] of wanted) {
      const held = this.#cues.get(identity);
      if (held) {
        if (held.endTime !== end) {
          held.endTime = end;
          changed += 1;
          onApplied?.(identity);
        }
        continue;
      }
      try {
        const cue = new VTTCue(start, end, text);
        this.#track.addCue(cue);
        this.#cues.set(identity, cue);
        added += 1;
      } catch (error) {
        // silent-ok: a cue the browser refuses is one line of dialogue; it is not counted in `added`, so the line about
        // the track shows the shortfall, and the other lines are shown.
        void error;
        continue;
      }
      onApplied?.(identity);
    }
    return { added, removed, changed };
  }
}
