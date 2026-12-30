/**
 * @file The page's side of the two stores of a signalling socket, for the tests of the server (torrent-tv/meta#574, stage 5):
 * a store of `connecting.sync` and a replica of `signalling.sync`. One object is one attempt of one page to connect, whatever
 * number of sockets it opens. It makes no peer connection.
 */

import { randomUUID } from "node:crypto";
import { StoreEnd } from "./store-end.js";

/** An offer as a page writes it. `fields` replaces or adds members. */
export function offerTo(proxyId, fields = {}) {
  return { id: randomUUID(), proxyId, role: "media", description: { type: "offer", sdp: "v=0 offer" }, candidates: [], ...fields };
}

export class ConnectingPage extends StoreEnd {
  constructor({ now, onChange } = {}) {
    super({ source: `/viewers/${randomUUID()}`, writes: "connecting.sync", reads: "signalling.sync", now, onChange });
  }

  /** Makes an offer to this proxy and gives its id. */
  offersTo(proxyId, fields) {
    const offer = offerTo(proxyId, fields);
    this.write({ offer });
    return offer.id;
  }

  /** The text of the answer the page has, or null. */
  get answer() { return this.facts.answer?.description.sdp ?? null; }
}
