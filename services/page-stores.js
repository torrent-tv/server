/**
 * @file What each connecting page says, read from the page's store, and what this server says to it, written to a store
 * of its own (`openspec/specs/signalling-stores`).
 *
 * The page is the only writer of `connecting.sync`: its `offer`, and `{}` once it is connected. This server process is
 * the only writer of `signalling.sync`, one store for each page socket: whether the proxy of the offer has a tunnel, and
 * that proxy's answer. Both stores of a socket live as long as the socket.
 *
 * ONE SOCKET HAS ONE `connecting.sync`: its first event fixes the `subject` and the `source`, and an event with another
 * one closes the socket before the replica sees it.
 *
 * ONE SOCKET HAS ONE OFFER, to one proxy, for the time of one attempt to connect. So a page has one place at one proxy,
 * whatever it sends, and gives it back by itself or by the clock.
 *
 * The offers of a proxy are calculated from the open sockets at each use and kept nowhere else.
 */

import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { MAX_OPEN, MAX_SIGNAL_BYTES } from "@torrent-tv/contract/bounds.js";
import { bytesOf, createActualTrace, createDropLog, read, sourceOf } from "@torrent-tv/contract/envelope.js";
import { CONNECT_TIMEOUT_MS } from "../public/domain/connect-deadline.js";
import { shortProxyId } from "../utils/proxy-id.js";
import { closeSocket, createSender, MAX_PAGE_SOCKETS } from "./store-socket.js";
import { withFailureLogged } from "./websocket-messages.js";

/** The events a page sends: its own store, and what its replica asks of the server's. */
const PAGE_EVENTS = ["connecting.sync", "signalling.sync"];
/**
 * The most bytes a page socket may have queued when the server sends to it. Chosen: sixteen answers of the largest size
 * (`MAX_SIGNAL_BYTES`), and a proxy adds to its answer only as it finds candidates.
 */
const MAX_QUEUED_BYTES = 65_536;

/**
 * @typedef {{ id: string, proxyId: string, role: "media" | "control", description: { type: "offer", sdp: string },
 *   candidates: { candidate: string, sdpMid: string | null }[], openingTrace?: true }} Offer
 * @typedef {{ offerId: string, description: { type: "answer", sdp: string }, candidates: object[] }} Answer
 */

/**
 * @typedef {object} PageStores
 * @property {(socket: import("ws").WebSocket) => void} opened - A page has opened a signalling socket; closed at once when
 *   the server has no place for it.
 * @property {(socket: import("ws").WebSocket) => void} closed - It has closed.
 * @property {(proxyId: string) => Map<string, Offer>} offersFor - The open offers to this proxy by id, the oldest first.
 * @property {(proxyId: string, offerIds: Iterable<string>) => void} offered - These offers stand in the store the proxy reads.
 * @property {(proxyId: string, offerId: string, open: number) => void} full - The proxy has no place for this offer beside `open` others.
 * @property {(proxyId: string, answers: Record<string, Answer>) => void} answered - What the proxy has answered so far,
 *   said only while an open tunnel carries the store it is in.
 * @property {(proxyId: string) => void} proxyChanged - The proxy has its first tunnel now, or has lost the last one.
 * @property {() => { sockets: number, offers: number }} count
 * @property {() => number | null} latestOpenedAt - When the newest open socket was opened, or null.
 * @property {(code: number, reason: string) => void} closeAll
 */

/**
 * @param {{
 *   createReader: typeof import("@torrent-tv/contract/replica.js").createReader,
 *   createWriter: typeof import("@torrent-tv/contract/replica.js").createWriter,
 *   log: (line: string) => void,
 *   now: () => number,
 *   isConnected: (proxyId: string) => boolean,
 *   onOffersChanged: (proxyId: string) => void,
 *   onSocketsChanged: () => void
 * }} parts - `isConnected`: whether the proxy has an open tunnel. `onSocketsChanged`: another number of sockets is open.
 * @returns {PageStores}
 */
export function createPageStores({ createReader, createWriter, log, now, isConnected, onOffersChanged, onSocketsChanged }) {
  /** The `source` of every event this server process sends to a page. */
  const source = sourceOf("servers", randomUUID());
  /**
   * @typedef {object} Page
   * @property {string} resource - A random id of the socket, for its lines; the page never learns it.
   * @property {number} openedAt
   * @property {import("ws").WebSocket} socket
   * @property {{ send: (event: object) => void, close: () => void }} connection
   * @property {ReturnType<typeof createWriter>} writer
   * @property {ReturnType<typeof createReader>} reader
   * @property {ReturnType<typeof createDropLog>} drops
   * @property {{ id: string, proxyId: string } | null} first - What the first offer of the socket has fixed.
   * @property {{ subject: string | undefined, source: string } | null} store - That of the socket's first `connecting.sync`.
   * @property {Offer | null} offer - The open one.
   * @property {ReturnType<typeof setTimeout> | null} deadline
   * @property {{ offer: boolean, answer: boolean }} isTraced - The two rows of the opening trace that were written.
   */
  /** The open sockets, the oldest first. @type {Map<import("ws").WebSocket, Page>} */
  const pages = new Map();
  /** Made when the first page asks to be observed. */
  let trace = null;

  const withOfferTo = (proxyId) => [...pages.values()].filter(({ offer }) => offer?.proxyId === proxyId);

  function noteOpening(page, phase) {
    trace ??= createActualTrace({
      producer: "relay",
      emit: (record) => { console.debug(`[actual-action-trace] ${JSON.stringify(record)}`); }
    });
    trace.write("opening-witness", { row: "Signal", resource: page.resource, link: page.offer.id, phase });
  }

  /** The socket is over for the stores, whether or not its close has arrived. */
  function end(page) {
    if (!pages.delete(page.socket)) return;
    clearTimeout(page.deadline);
    page.writer.detach(page.connection);
    page.reader.close();
    page.drops.close();
    onSocketsChanged();
    if (page.offer) onOffersChanged(page.offer.proxyId);
  }

  function endWith(page, code, reason) {
    end(page);
    closeSocket(page.socket, code, reason);
  }

  /** The page has written its offer, or has taken it back. */
  function takeOffer(page, value) {
    const offer = value.id === undefined ? null : value;
    if (!offer) {
      takeBack(page);
      return;
    }
    if (page.first && (page.first.id !== offer.id || page.first.proxyId !== offer.proxyId)) {
      endWith(page, 1008, "another offer");
      return;
    }
    if (bytesOf(JSON.stringify(offer)) > MAX_SIGNAL_BYTES) {
      endWith(page, 1008, "offer too large");
      return;
    }
    const isNew = page.offer === null;
    page.first ??= { id: offer.id, proxyId: offer.proxyId };
    page.offer = offer;
    if (isNew) {
      // A page that keeps its socket and does nothing sends no event; its own deadline began before this one.
      page.deadline = setTimeout(() => { attemptOver(page); }, CONNECT_TIMEOUT_MS);
      page.writer.set("proxyConnected", isConnected(offer.proxyId));
    }
    onOffersChanged(offer.proxyId);
  }

  function takeBack(page) {
    if (!page.offer) return;
    const { proxyId } = page.offer;
    clearTimeout(page.deadline);
    page.offer = null;
    onOffersChanged(proxyId);
  }

  function attemptOver(page) {
    log(`[signal] attempt over proxy=${shortProxyId(page.first.proxyId)}`);
    endWith(page, 1008, "attempt over");
  }

  return {
    opened(socket) {
      if (pages.size >= MAX_PAGE_SOCKETS) {
        log(`[signal] refused: full open=${pages.size} limit=${MAX_PAGE_SOCKETS}`);
        closeSocket(socket, 1013, "server full");
        return;
      }
      const resource = randomUUID();
      const name = `[signal] page-${resource.slice(0, 8)}`;
      // The library would catch an error too, and write its message as it is.
      const take = withFailureLogged({ name, handle: () => { takeOffer(page, page.reader.replica.getValue("offer")); } });
      const send = createSender({ socket, limit: MAX_QUEUED_BYTES, name, log });
      /** @type {Page} */
      const page = {
        resource, socket, openedAt: now(), first: null, store: null, offer: null, deadline: null,
        isTraced: { offer: false, answer: false },
        connection: {
          send({ type, subject, data }) { send(type, source, data, { subject }); },
          close() { endWith(page, 1008, "bad store"); }
        },
        writer: createWriter({ type: "signalling.sync", log, now }),
        reader: createReader({ type: "connecting.sync", log, now, onChange() { take({ type: "connecting.sync" }); } }),
        drops: createDropLog({ from: `page-${resource.slice(0, 8)}`, warn: (line) => { console.warn(line); } })
      };
      pages.set(socket, page);
      const give = withFailureLogged({
        name,
        handle: (event) => { (event.type === "connecting.sync" ? page.reader : page.writer).receive(page.connection, event); }
      });
      socket.on("message", (data) => {
        if (!pages.has(socket)) return;
        const { event, ...refusal } = read(data.toString(), { source: "/viewers/", types: PAGE_EVENTS });
        if (!event) {
          page.drops.dropped(refusal);
          return;
        }
        if (event.type === "connecting.sync") {
          page.store ??= { subject: event.subject, source: event.source };
          if (page.store.subject !== event.subject || page.store.source !== event.source) {
            endWith(page, 1008, "another store");
            return;
          }
        }
        give(event);
      });
      page.reader.connected(page.connection);
      page.writer.attach(page.connection);
      onSocketsChanged();
    },

    closed(socket) {
      const page = pages.get(socket);
      if (page) end(page);
    },

    offersFor(proxyId) {
      const offers = new Map();
      // Of two sockets of one attempt, the old one and the new one, the newer has the offer, at the place of the older.
      for (const { offer } of withOfferTo(proxyId)) offers.set(offer.id, offer);
      return offers;
    },

    offered(proxyId, offerIds) {
      const ids = new Set(offerIds);
      for (const page of withOfferTo(proxyId)) {
        if (!page.offer.openingTrace || page.isTraced.offer || !ids.has(page.offer.id)) continue;
        page.isTraced.offer = true;
        noteOpening(page, "signal-forward");
      }
    },

    full(proxyId, offerId, open) {
      log(`[signal] refused: proxy full proxy=${shortProxyId(proxyId)} open=${open} limit=${MAX_OPEN}`);
      for (const page of withOfferTo(proxyId)) if (page.offer.id === offerId) endWith(page, 1013, "proxy full");
    },

    answered(proxyId, answers) {
      for (const page of withOfferTo(proxyId)) {
        const { id, openingTrace } = page.offer;
        if (!Object.hasOwn(answers, id) || isDeepStrictEqual(page.writer.store.getValue("answer"), answers[id])) continue;
        if (!page.writer.set("answer", answers[id]) || !openingTrace || page.isTraced.answer) continue;
        page.isTraced.answer = true;
        noteOpening(page, "signal-answer");
      }
    },

    proxyChanged(proxyId) {
      for (const page of withOfferTo(proxyId)) page.writer.set("proxyConnected", isConnected(proxyId));
    },

    count: () => ({ sockets: pages.size, offers: [...pages.values()].filter(({ offer }) => offer !== null).length }),

    latestOpenedAt() {
      const latest = [...pages.values()].at(-1);
      return latest ? latest.openedAt : null;
    },

    closeAll(code, reason) {
      for (const page of [...pages.values()]) endWith(page, code, reason);
    }
  };
}
