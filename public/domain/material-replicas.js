/**
 * @file The one reader of the stores of the open file, `material.sync` (torrent-tv/meta#574, stage 4): one replica for each
 * store that a proxy names. No content is copied: what is shown is read from the replica.
 *
 * The chapters and every track are places of the file. What the connection in use names takes a place once it is
 * synchronized, and until then what is shown there stays. A name that is missing empties nothing, so a restarted proxy that
 * has not named its stores yet leaves the chapters and the lines on screen.
 *
 * A track shows two stores while a new one has read less of the file than the one before: the lines of both, until the new
 * one has read at least one cluster and at least as many as the old one.
 *
 * The wait for a named store has a line when it begins and one when it ends, with its milliseconds and why it ended. No
 * timer measures it. A store that was synchronized or refused is not waited for again in its file.
 */

import { cueRecordStamps } from "@torrent-tv/contract/replica.js";
import { identityOf } from "./track-cues.js";

/** The place of the chapters; every other place is a track's number. */
const CHAPTERS = "chapters";
/** The states of a store of chapters that has nothing to keep. */
const UNREAD = ["pending", "error"];

const nameOf = (place) => (place === CHAPTERS ? CHAPTERS : `track=${place}`);

/** The id of the store for each place that a value of `material` names. */
const placesNamedBy = ({ chapters, tracks }) => new Map([
  ...(chapters === undefined ? [] : [[CHAPTERS, chapters]]),
  ...Object.entries(tracks).map(([track, subject]) => [Number(track), subject])
]);

/**
 * @param {{
 *   createReader: Function, log: (line: string) => void, now: () => number,
 *   onChapters: (snapshot: { state: string, complete?: boolean, reason?: string, sections: object[] } | null) => void,
 *   onTrack: (trackIndex: number) => void
 * }} options - `onChapters` gets null when the file is closed.
 */
export function createMaterialReplicas({ createReader, log, now, onChapters, onTrack }) {
  /**
   * The replicas of the open file by the id of their store: `{ subject, place, reader, connections, isSynchronized,
   * isRefused, waitsSince }`. `connections` are those that name it. `waitsSince` is null while no wait for it runs.
   */
  const replicas = new Map();
  /** The stores of the open file that were synchronized or refused; none of them is waited for again. */
  const arrived = new Set();
  /** What each open connection names, the id of the store by place. */
  const names = new Map();
  /**
   * `{ shown, next }` by place. `shown` are the replicas whose content is on screen, the newest last: one, or two of a
   * track. `next` is the one that is to take the place over, or null.
   */
  const places = new Map();
  let inUse = null;
  /** The chapters last told, as JSON, or null. */
  let toldChapters = null;

  function beginWait(replica) {
    if (replica.waitsSince !== null || arrived.has(replica.subject)) return;
    replica.waitsSince = now();
    log(`[material] waits store=${replica.subject} ${nameOf(replica.place)}`);
  }

  function endWait(replica, ended) {
    if (replica.waitsSince === null) return;
    const ms = Math.round(now() - replica.waitsSince);
    replica.waitsSince = null;
    log(`[material] wait store=${replica.subject} ${nameOf(replica.place)} ended=${ended} ms=${ms}`);
  }

  /** The store has come, or has been refused: its wait is over for good. */
  function arrive(replica, ended) {
    arrived.add(replica.subject);
    endWait(replica, ended);
  }

  function replicaOf(subject, place) {
    let replica = replicas.get(subject);
    if (replica) return replica;
    replica = { subject, place, reader: null, connections: new Set(), isSynchronized: false, isRefused: false,
      waitsSince: null };
    replica.reader = createReader({
      type: "material.sync", subject, log, now,
      onChange: () => { changed(replica); },
      onSynchronized: () => {
        replica.isSynchronized = true;
        arrive(replica, "synchronized");
        changed(replica);
      },
      onRefused: () => {
        replica.isRefused = true;
        arrive(replica, "refused");
        changed(replica);
      }
    });
    replicas.set(subject, replica);
    return replica;
  }

  /** A replica has news. One that neither is shown nor waits for its place changes nothing on screen. */
  function changed(replica) {
    const place = places.get(replica.place);
    if (place?.shown.includes(replica) || place?.next === replica) update(replica.place);
  }

  const stateOf = (replica) => (replica.isRefused ? "error" : replica.reader.replica.getValue("state")?.state);

  /** Whether the reading of the chapters of this store has ended with an answer. */
  function hasAnswer(replica) {
    const state = stateOf(replica);
    return state !== undefined && !UNREAD.includes(state);
  }

  function takeOver(key, place) {
    const { shown, next } = place;
    if (!next || !(next.isSynchronized || next.isRefused)) return;
    if (shown.length > 0 && next.isRefused) return;
    if (key === CHAPTERS) {
      if (shown.length > 0 && hasAnswer(shown.at(-1)) && !hasAnswer(next)) return;
      place.shown = [next];
    } else {
      // The newest store with lines stays beside the one that takes over; the one before it goes.
      const before = shown.findLast((replica) => replica !== next && !replica.isRefused);
      place.shown = before ? [before, next] : [next];
    }
    place.next = null;
  }

  const clustersOf = (replica) => replica.reader.replica?.getValue("track")?.clusters ?? 0;

  /** The lines of one store by identity; of two records of one identity, the one that ends later. */
  function linesIn(replica, evidence) {
    const lines = new Map();
    const store = replica.reader.replica;
    const stamps = evidence && store ? cueRecordStamps(store) : null;
    for (const key of store?.getRowIds("cues") ?? []) {
      const cue = store.getCell("cues", key, "cue");
      if (cue.withdrawn) continue;
      const identity = identityOf(cue);
      if (!(lines.get(identity)?.end >= cue.end)) {
        lines.set(identity, cue);
        if (evidence) {
          const row = Number(key);
          const stamp = stamps?.get(row);
          if (stamp) evidence.set(identity, [replica.subject, row, stamp]);
          else evidence.delete(identity);
        }
      }
    }
    return lines;
  }

  /** A track's new store that has read as much of the file as the one before shows its lines alone. */
  function replaceTrack(track, place) {
    // A refused store has no lines to keep beside another one's.
    if (place.shown.length > 1) place.shown = place.shown.filter((replica) => !replica.isRefused);
    if (place.shown.length < 2) return;
    const [old, newest] = place.shown;
    const clusters = clustersOf(newest);
    if (clusters < 1 || clusters < clustersOf(old)) return;
    place.shown = [newest];
    log(`[material] replaced track=${track} lines=${linesIn(newest).size} clusters=${clusters}`);
  }

  function chaptersOf(replica) {
    if (replica.isRefused) return { state: "error", sections: [] };
    const store = replica.reader.replica;
    const sections = store.getRowIds("chapters").sort((a, b) => a - b)
      .map((key) => store.getCell("chapters", key, "chapter"))
      .filter((section) => !section.withdrawn);
    return { ...store.getValue("state"), sections };
  }

  function tellChapters(replica) {
    const snapshot = chaptersOf(replica);
    const json = JSON.stringify(snapshot);
    if (json === toldChapters) return;
    toldChapters = json;
    log(`[material] chapters state=${snapshot.state} sections=${snapshot.sections.length}`);
    onChapters(snapshot);
  }

  function update(key) {
    const place = places.get(key);
    takeOver(key, place);
    if (key !== CHAPTERS) replaceTrack(key, place);
    if (place.shown.length > 0) {
      if (key === CHAPTERS) tellChapters(place.shown[0]);
      else onTrack(key);
    }
    closeUnused();
  }

  /** What the connection in use names is to take each place over, unless it is what is shown there. */
  function follow() {
    const named = names.get(inUse) ?? new Map();
    for (const [key, place] of places) {
      if (!named.has(key)) place.next = null;
    }
    for (const [key, subject] of named) {
      const place = places.get(key) ?? { shown: [], next: null };
      places.set(key, place);
      const replica = replicas.get(subject);
      place.next = replica === place.shown.at(-1) ? null : replica;
      if (place.next) update(key);
    }
    closeUnused();
  }

  /** Close what no connection names and no place shows. A refused one is kept, so that it is not asked for again. */
  function closeUnused() {
    const shown = new Set([...places.values()].flatMap((place) => place.shown));
    for (const [subject, replica] of replicas) {
      if (replica.connections.size > 0 || replica.isRefused || shown.has(replica)) continue;
      replicas.delete(subject);
      replica.reader.close();
    }
  }

  function leave(subject, connection, ended) {
    const replica = replicas.get(subject);
    if (!replica) return;
    replica.connections.delete(connection);
    replica.reader.disconnected(connection);
    if (replica.connections.size === 0) endWait(replica, ended);
  }

  return {
    /**
     * What the proxy of a connection names now. The connection is given to the replicas of those stores and taken from the
     * others.
     *
     * @param {object} connection
     * @param {{ chapters?: string, tracks: Record<string, string> }} material
     * @param {boolean} isInUse - Whether the page plays over this connection.
     */
    named(connection, material, isInUse) {
      if (isInUse) inUse = connection;
      const before = names.get(connection) ?? new Map();
      const named = placesNamedBy(material);
      names.set(connection, named);
      for (const [key, subject] of named) {
        const replica = replicaOf(subject, key);
        if (replica.connections.has(connection)) continue;
        replica.connections.add(connection);
        beginWait(replica);
        replica.reader.connected(connection);
      }
      const subjects = new Set(named.values());
      for (const subject of before.values()) {
        if (!subjects.has(subject)) leave(subject, connection, "unnamed");
      }
      if (connection === inUse) follow();
      else closeUnused();
    },

    /** A checked `material.sync` event. One of a store that the connection does not name is ignored. */
    receive(connection, event) {
      const replica = replicas.get(event.subject);
      if (replica?.connections.has(connection)) replica.reader.receive(connection, event);
    },

    /** A channel has ended. What is shown stays. */
    disconnected(connection) {
      for (const subject of names.get(connection)?.values() ?? []) leave(subject, connection, "connection-lost");
      names.delete(connection);
      if (connection === inUse) inUse = null;
      follow();
    },

    /** From now on the names of this connection, or of none, are those shown. */
    use(connection) {
      inUse = connection;
      follow();
    },

    /**
     * The lines shown for a track now, read from its stores. `isCut`, the language and the clusters are those of the newest
     * store.
     *
     * @param {number} trackIndex
     * @param {Map<string, [string, number, string]>} [evidence] - Native record locators for the effective winners.
     * @returns {{ lines: { start: number, end: number, text: string }[], isCut: boolean,
     *   detectedLanguage: { code: string, name: string } | null, clusters: number }}
     */
    linesOf(trackIndex, evidence) {
      const shown = places.get(trackIndex)?.shown ?? [];
      // Of one line in two stores the newer one's record is taken.
      const lines = new Map();
      evidence?.clear();
      for (const replica of shown) {
        const local = evidence ? new Map() : undefined;
        for (const [identity, line] of linesIn(replica, local)) {
          lines.set(identity, line);
          if (evidence) {
            const locator = local.get(identity);
            if (locator) evidence.set(identity, locator);
            else evidence.delete(identity);
          }
        }
      }
      const track = shown.at(-1)?.reader.replica?.getValue("track");
      return {
        lines: [...lines.values()],
        isCut: track?.cut === true,
        detectedLanguage: track?.detectedLanguage ?? null,
        clusters: track?.clusters ?? 0
      };
    },

    closeFile() {
      const closed = [...replicas.values()];
      for (const replica of closed) endWait(replica, "file-closed");
      arrived.clear();
      replicas.clear();
      names.clear();
      places.clear();
      toldChapters = null;
      for (const { reader } of closed) reader.close();
      onChapters(null);
    }
  };
}
