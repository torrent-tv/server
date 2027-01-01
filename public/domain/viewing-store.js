/**
 * @file What the viewer wants, as one store the page writes and every proxy reads, and the wait for the proxy's answer to a
 * seek (torrent-tv/meta#574, stage 3).
 *
 * One open file is one store of the type `viewer.sync`. It is attached to every control connection the page has, so a new
 * connection brings the proxy the present file, seek, report and choices, however it came to be. The proxy answers a seek in
 * its own store, `viewing.sync`, which is read apart on each connection: the answer of a second connection that is still
 * being tried says nothing about the one in use.
 *
 * A seek is `waiting` until the connection in use has the answer with its id, then `answered` until the media connection is
 * replaced, `refused` by an answer that says so or when the store leaves the seek out, and `given-up` once the reconnects
 * have ended without an answer.
 *
 * The proxy's store also holds its quality advice and the sessions it has. The page is told of both from the connection in
 * use: a changed advice, and the ids that a value of `sessions` no longer has. And it names the stores of the open file,
 * which `material-replicas.js` reads over every connection that names them.
 */

import { logText } from "@torrent-tv/contract/envelope.js";

/**
 * The longest a connection may leave a seek unanswered. Chosen equal to `TRANSPORT_SILENCE_WINDOW_MS` of `webrtc-proxy.js`:
 * a connection has the same time for everything it owes.
 */
const SEEK_ANSWER_WINDOW_MS = 60_000;

/** The proxy did not take the seek, or the store left it out. Retry writes a new one. */
export class SeekRefusedError extends Error {
  name = "SeekRefusedError";
  canRetry = true;

  /** @param {string} reason */
  constructor(reason) {
    super(`The seek was refused: ${reason}.`);
    this.reason = reason;
  }
}

/** The connection that was to bring the answer has ended, or there is none. */
function connectionLost() {
  return Object.assign(new Error("The proxy connection was lost before the seek was answered."), { code: "TRANSPORT_LOST" });
}

const cancelled = () => new DOMException("The wait for the seek's answer was cancelled.", "AbortError");

/**
 * One control channel, as its owner gives it. Neither `send` nor `close` throws.
 *
 * @typedef {Object} ViewingConnection
 * @property {(message: { type: string, subject: string, data: unknown }) => void} send
 * @property {() => void} close
 * @property {() => Promise<boolean>} messagesWaiting - Whether the transport holds messages the page has not handled.
 */

/**
 * @param {{
 *   createWriter: Function, createReader: Function, createMaterialReplicas: Function, log: (line: string) => void,
 *   now: () => number, randomUUID: () => string, setTimer: (run: () => void, ms: number) => unknown,
 *   clearTimer: (timer: unknown) => void
 * }} options
 */
export function createViewingStore({ createWriter, createReader, createMaterialReplicas, log, now, randomUUID, setTimer, clearTimer }) {
  const material = createMaterialReplicas({
    createReader, log, now,
    onChapters: (snapshot) => { store.onChapters(snapshot && { sourceKey: file.sourceKey, fileIndex: file.fileIndex, ...snapshot }); },
    onTrack: (trackIndex) => { store.onTrack(trackIndex); }
  });
  /** The open file: `{ sourceKey, fileIndex, writer, seek }`, or null. */
  let file = null;
  /** Whether the reconnects have ended without a connection; the next opening of the file ends that. */
  let hasGivenUp = false;
  /**
   * The open connections as wholes, each `{ connection, reader, openedAt, answeredId, refusal, timer, isOverdue, isFailed }`.
   * `connection` is its newest control channel; `reader` is null while that one is away.
   */
  const links = new Set();
  /** The one the page plays over; the others are tried beside it. */
  let inUse = null;
  /** Who waits for an answer: `{ verdict, settle }`. */
  const asks = new Set();
  /** The advice last told, as `{ subject, json }` with the id of the proxy's store, or null. */
  let toldAdvice = null;
  /**
   * The sessions of the proxy's store last read, as `{ subject, json, ids }`, or null. `ids` are those whose end is still to
   * be told. A lost connection leaves it, so that an end during the loss is seen at the next synchronization.
   */
  let heardSessions = null;

  const linkOf = (connection) => [...links].find((link) => link.connection === connection) ?? null;

  // --- the wait of the present seek ---------------------------------------------------------------------------------

  function beginWait(seek) {
    seek.state = "waiting";
    seek.waitsSince = now();
    log(`[seek] waits id=${seek.id} position=${seek.positionSeconds} for=${inUse ? "answer" : "connection"}`);
  }

  function endWait(seek, state, ended, reason) {
    const ms = seek.waitsSince === null ? 0 : Math.round(now() - seek.waitsSince);
    seek.state = state;
    seek.waitsSince = null;
    log(`[seek] wait id=${seek.id} ended=${ended} ms=${ms}${reason === undefined ? "" : ` reason=${logText(reason)}`}`);
    if (reason === undefined) {
      seek.end(ended);
    } else {
      seek.refusal = new SeekRefusedError(reason);
      seek.fail(seek.refusal);
    }
  }

  /** Let everyone go who has what they waited for. */
  function settleAsks() {
    for (const ask of [...asks]) ask.look();
  }

  /**
   * @param {() => true | Error | null} verdict - True for the answer, an error for a wait that failed, null to go on.
   * @param {AbortSignal} [signal]
   * @returns {Promise<void>}
   */
  function untilVerdict(verdict, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(cancelled());
        return;
      }
      const leave = () => {
        asks.delete(ask);
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        leave();
        reject(cancelled());
      };
      const ask = {
        look() {
          const reached = verdict();
          if (reached === null) return;
          leave();
          if (reached === true) resolve();
          else reject(reached);
        }
      };
      asks.add(ask);
      signal?.addEventListener("abort", onAbort, { once: true });
      ask.look();
    });
  }

  // --- the answers of the connections --------------------------------------------------------------------------------

  /** The replica of a connection once it has caught up and speaks of the open file's store, or null. */
  function trusted(link) {
    const reader = link?.reader;
    if (!file || !reader?.synchronized || reader.replica?.getValue("viewing") !== file.writer.id) return null;
    return reader.replica;
  }

  /** The answer this connection has to the present seek, or null. */
  function answerOn(link) {
    const answer = trusted(link)?.getValue("seekAnswer");
    return answer?.id === file.seek.id ? answer : null;
  }

  /**
   * Tell the page what has changed in the proxy's facts. A session has ended when one value of `sessions` has its id and a
   * later value of the same store has not; another store says nothing about the sessions of the one before. An unchanged
   * value is not read again, so an id the page released does not come back.
   */
  function tellFacts(link) {
    const replica = trusted(link);
    if (!replica) return;
    const { subject } = link.reader;
    const ids = replica.getValue("sessions");
    const sessionsJson = JSON.stringify(ids);
    if (ids !== undefined && (heardSessions?.subject !== subject || heardSessions.json !== sessionsJson)) {
      const ended = heardSessions?.subject === subject ? heardSessions.ids.filter((id) => !ids.includes(id)) : [];
      heardSessions = { subject, json: sessionsJson, ids };
      if (ended.length > 0) store.onSessionsEnded(ended);
    }
    const advice = replica.getValue("advice");
    const adviceJson = JSON.stringify(advice);
    if (advice !== undefined && (toldAdvice?.subject !== subject || toldAdvice.json !== adviceJson)) {
      toldAdvice = { subject, json: adviceJson };
      store.onAdvice(advice);
    }
  }

  /** The stores of the open file that the proxy of this connection names. */
  function readMaterial(link) {
    const named = trusted(link)?.getValue("material");
    if (named) material.named(link.connection, named, link === inUse);
  }

  /** Take what a connection has to say: about the present seek, the file's stores, and the proxy's facts when it is the one in use. */
  function look(link) {
    if (!file || !links.has(link)) return;
    const { seek } = file;
    const answer = answerOn(link);
    if (answer?.adopted) link.answeredId = seek.id;
    link.refusal = answer && !answer.adopted ? new SeekRefusedError(answer.reason ?? "") : null;
    if (link === inUse && seek.state === "waiting" && answer) {
      if (answer.adopted) endWait(seek, "answered", "adopted");
      else endWait(seek, "refused", "failed", answer.reason ?? "");
    }
    arm(link);
    settleAsks();
    readMaterial(link);
    if (link === inUse) tellFacts(link);
  }

  function fail(link, reason) {
    if (link.isFailed) return;
    link.isFailed = true;
    disarm(link);
    store.onConnectionFailed(link.connection, reason);
  }

  // --- the 60 s of a connection --------------------------------------------------------------------------------------

  const isOwed = (link) => file !== null && links.has(link) && !link.isFailed && !link.refusal && link.answeredId !== file.seek.id &&
    (file.seek.state === "waiting" || file.seek.state === "answered");

  function disarm(link) {
    clearTimer(link.timer);
    link.timer = null;
    link.isOverdue = false;
  }

  /** Judge a connection once the present seek has waited on it for the window. */
  function arm(link) {
    if (link.isOverdue && isOwed(link)) return;
    disarm(link);
    if (!isOwed(link)) return;
    const owedSince = Math.max(file.seek.madeAt, link.openedAt);
    link.timer = setTimer(() => { void judge(link, file.seek); }, Math.max(0, owedSince + SEEK_ANSWER_WINDOW_MS - now()));
  }

  /**
   * A page that slept finds the answer among the messages its transport holds, so it is asked for those first. While there
   * are some the connection is judged again as each event of a store arrives, and after another window if none does.
   */
  async function judge(link, seek) {
    clearTimer(link.timer);
    link.timer = null;
    link.isOverdue = true;
    const holdsMessages = await link.connection.messagesWaiting();
    if (file?.seek !== seek || !isOwed(link)) return;
    if (holdsMessages) {
      clearTimer(link.timer);
      link.timer = setTimer(() => { void judge(link, seek); }, SEEK_ANSWER_WINDOW_MS);
      return;
    }
    log(`[seek] unanswered id=${seek.id} ms=${Math.round(now() - Math.max(seek.madeAt, link.openedAt))}`);
    fail(link, "the seek was not answered");
  }

  // --- the file and its facts ---------------------------------------------------------------------------------------

  /** Write a seek into the store of the open file, in the place of the one before it. */
  function writeSeek(positionSeconds) {
    if (file.seek?.state === "waiting") endWait(file.seek, "superseded", "superseded");
    const { promise: ended, resolve: end, reject } = Promise.withResolvers();
    // Whoever made the seek hears of a refusal, and so does whoever waits for the answer; an opening's own seek has no other listener.
    ended.catch(() => {});
    const seek = { id: randomUUID(), positionSeconds, madeAt: now(), waitsSince: null, isLeftOut: false, refusal: null, ended, end, fail: reject };
    file.seek = seek;
    if (!file.writer.set("seek", { id: seek.id, positionSeconds })) {
      seek.isLeftOut = true;
      endWait(seek, "refused", "failed", "left-out");
    } else {
      beginWait(seek);
      if (hasGivenUp) endWait(seek, "given-up", "connection-lost");
    }
    for (const link of links) {
      link.refusal = null;
      disarm(link);
      arm(link);
    }
    settleAsks();
    return seek;
  }

  const store = {
    /**
     * Open a file with its first seek. The file that is already open keeps its store, and its seek unless that was
     * refused: Retry goes on with both.
     *
     * @param {{ sourceKey: string, fileIndex: number, positionSeconds: number, paused: boolean }} opening
     */
    openFile({ sourceKey, fileIndex, positionSeconds, paused }) {
      const isOpen = file?.sourceKey === sourceKey && file.fileIndex === fileIndex && !file.seek.isLeftOut;
      hasGivenUp = false;
      if (isOpen) {
        file.writer.set("paused", paused);
        if (file.seek.state === "refused") {
          writeSeek(positionSeconds);
        } else if (file.seek.state === "given-up") {
          beginWait(file.seek);
          for (const link of links) look(link);
        }
        return;
      }
      store.closeFile();
      const writer = createWriter({ type: "viewer.sync", log, now });
      file = { sourceKey, fileIndex, writer, seek: null };
      writer.together(() => {
        writer.set("file", { sourceKey, fileIndex });
        writer.set("paused", paused);
        writeSeek(positionSeconds);
      });
      for (const { reader, connection } of links) if (reader) writer.attach(connection);
    },

    /**
     * @param {number} positionSeconds
     * @returns {{ id: string, ended: Promise<"adopted" | "superseded" | "connection-lost"> }} `ended` rejects with
     *   `SeekRefusedError`. A file without a store has nothing to wait for.
     */
    seek(positionSeconds) {
      if (!file) return { id: randomUUID(), ended: Promise.resolve("adopted") };
      const { id, ended } = writeSeek(positionSeconds);
      return { id, ended };
    },

    /** Write one of the other facts. @returns {boolean} False when it was left out, or no file is open. */
    set: (fact, value) => file?.writer.set(fact, value) ?? false,

    /** The actual replica subject used for this open file's published report. */
    get reportReplicaOwner() {
      return file?.writer.id;
    },

    /** Write several facts as one change. */
    together(write) {
      if (file) file.writer.together(write);
      else write();
    },

    /** The index of the open file, or null. */
    get openFileIndex() {
      return file?.fileIndex ?? null;
    },

    /** @returns {{ id: string, positionSeconds: number, state: "waiting" | "answered" | "refused" | "given-up" } | null} */
    get present() {
      if (!file) return null;
      const { id, positionSeconds, state } = file.seek;
      return { id, positionSeconds, state };
    },

    /**
     * The soundtrack the viewer listens to in the open file, and whether this browser plays it as it is.
     *
     * @returns {{ trackIndex: number, browserPlays: boolean } | null} Null until it is written.
     */
    get soundtrack() {
      return file?.writer.store.getValue("soundtrack") ?? null;
    },

    /** The advice the connection in use has for the open file, or null. */
    get advice() {
      return trusted(inUse)?.getValue("advice") ?? null;
    },

    /** The lines shown for a track of the open file, as `material-replicas.js` reads them. */
    linesOf: (trackIndex, evidence) => material.linesOf(trackIndex, evidence),

    /** The page has let go of its sessions itself: their leaving the proxy's store is no end to tell. */
    sessionsReleased() {
      if (heardSessions) heardSessions.ids = [];
    },

    /** Where the viewer is in this file: the last report's place once it names the present seek, that seek's until then. */
    place(fileIndex) {
      if (!file || file.fileIndex !== fileIndex) return null;
      const report = file.writer.store.getValue("report");
      return report?.seekId === file.seek.id ? report.positionSeconds : file.seek.positionSeconds;
    },

    /**
     * For a start or an attempt of a reconnect: the answer to the present seek, on the connection in use or on the one named.
     * Rejects with `SeekRefusedError`, with `code` `TRANSPORT_LOST` when that connection is lost or there is none, and with an
     * `AbortError` when `signal` aborts or the file is closed.
     *
     * @param {AbortSignal} [signal]
     * @param {{ connection?: ViewingConnection | null }} [options] - Null names a connection that has ended.
     */
    whenAnswered(signal, { connection } = {}) {
      const asked = file;
      const verdict = () => {
        if (!asked) return true;
        if (file !== asked) return cancelled();
        const { seek } = file;
        if (seek.state === "refused") return seek.refusal;
        const link = connection === undefined ? inUse : linkOf(connection);
        if (!link) return connectionLost();
        if (connection === undefined) return seek.state === "answered" ? true : null;
        return link.refusal ?? (link.answeredId === seek.id ? true : null);
      };
      return untilVerdict(verdict, signal);
    },

    /** For the player's loader: the answer to the present seek, waited for over a refusal and over lost connections. */
    untilAnswered: (signal) => untilVerdict(() => (!file || file.seek.state === "answered" ? true : null), signal),

    /**
     * A control channel has opened.
     *
     * @param {ViewingConnection} connection
     * @param {{ mediaReplaced: boolean, beside?: boolean }} options - `mediaReplaced`: the page plays over this connection from
     *   now on. `beside`: it is raised beside the one in use, which stays. With neither, the channel takes the place of the
     *   one that ended in the connection in use; while that one is still open it can only be one raised beside it.
     */
    connected(connection, { mediaReplaced, beside = false }) {
      let link = inUse;
      if (mediaReplaced || beside || !inUse || inUse.reader) {
        link = { connection, reader: null, openedAt: now(), answeredId: null, refusal: null, timer: null, isOverdue: false, isFailed: false };
        links.add(link);
        if (mediaReplaced || (!beside && !inUse)) useLink(link);
      }
      link.connection = connection;
      const { reader } = Object.assign(link, { reader: createReader({
        type: "viewing.sync", log, now,
        onChange: () => { if (link.reader === reader) look(link); },
        onSynchronized: () => { if (link.reader === reader) look(link); },
        // The proxy's store is one for all its connections. `replica.js` closes this one after the call, so the whole is
        // given up before anything could build its control channel again.
        onRefused: () => { for (const open of [...links]) fail(open, "the proxy's store was refused"); }
      }) });
      reader.connected(connection);
      file?.writer.attach(connection);
      arm(link);
      settleAsks();
    },

    /**
     * A control channel has ended, alone or with the whole connection it belonged to. The end of the whole is told also when
     * its control channel had ended before.
     *
     * @param {ViewingConnection} connection
     * @param {{ whole: boolean }} options
     */
    disconnected(connection, { whole }) {
      const link = linkOf(connection);
      if (!link) return;
      link.reader?.disconnected(connection);
      link.reader = null;
      file?.writer.detach(connection);
      material.disconnected(connection);
      if (!whole) return;
      disarm(link);
      links.delete(link);
      if (link === inUse) useLink(null);
      settleAsks();
    },

    /** A checked event of a store. */
    receive(connection, event) {
      const link = linkOf(connection);
      if (!link) return;
      if (event.type.endsWith("viewer.sync")) file?.writer.receive(connection, event);
      else if (event.type.endsWith("material.sync")) material.receive(connection, event);
      else if (event.type.endsWith("viewing.sync")) link.reader?.receive(connection, event);
      if (link.isOverdue && isOwed(link)) void judge(link, file.seek);
    },

    /** The page has moved to this connection, which was raised beside the one in use. */
    adopted(connection) {
      const link = linkOf(connection);
      if (!link || link === inUse) return;
      useLink(link);
      look(link);
    },

    /** The reconnects have given up: a wait ends, and a seek made now ends at once. The store stays for Retry. */
    giveUp() {
      if (!file) return;
      hasGivenUp = true;
      if (file.seek.state === "waiting") endWait(file.seek, "given-up", "connection-lost");
      for (const link of links) arm(link);
      settleAsks();
    },

    closeFile() {
      hasGivenUp = false;
      if (!file) return;
      const { seek, writer } = file;
      if (seek?.state === "waiting") endWait(seek, "superseded", "superseded");
      file = null;
      toldAdvice = null;
      heardSessions = null;
      for (const link of links) {
        disarm(link);
        writer.detach(link.connection);
        link.answeredId = null;
        link.refusal = null;
      }
      material.closeFile();
      settleAsks();
    },

    /**
     * A connection has not answered in time or its store was refused: its owner reports the loss of the whole.
     *
     * @type {(connection: ViewingConnection, reason: string) => void}
     */
    onConnectionFailed: () => {},

    /**
     * The proxy's advice on the output of a session has changed.
     *
     * @type {(advice: { sessionId: string, requestedHeight: number, requestedUrgent: boolean,
     *   minimumBufferSeconds?: number, servingVerdict?: object }) => void}
     */
    onAdvice: () => {},

    /**
     * Sessions have left the proxy's store.
     *
     * @type {(ids: string[]) => void}
     */
    onSessionsEnded: () => {},

    /**
     * The chapters shown for the open file have changed; null when the file is closed.
     *
     * @type {(snapshot: { sourceKey: string, fileIndex: number, state: string, complete?: boolean, reason?: string,
     *   sections: object[] } | null) => void}
     */
    onChapters: () => {},

    /**
     * The lines, the language or the cut of a track of the open file may have changed; `linesOf` reads them.
     *
     * @type {(trackIndex: number) => void}
     */
    onTrack: () => {}
  };

  /** The page plays over this connection, or over none. An answer another connection gave does not count for it. */
  function useLink(link) {
    inUse = link;
    material.use(link?.connection ?? null);
    if (file?.seek.state === "answered" && link?.answeredId !== file.seek.id) beginWait(file.seek);
    tellFacts(link);
  }

  return store;
}
