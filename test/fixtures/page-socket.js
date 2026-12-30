/**
 * @file The server's end of a page's signalling socket, for the tests of the page (torrent-tv/meta#574, stage 5): a fake
 * `WebSocket` of the browser, behind which stand a store of `signalling.sync` and a replica of the page's `connecting.sync`,
 * both made by the contract. Nothing is connected; what one side sends arrives at the other in a turn of its own.
 */

import { randomUUID } from "node:crypto";
import { StoreEnd } from "./store-end.js";
import { later } from "./turns.js";

/** An ICE candidate as the stores hold it. */
export const candidateOf = (candidate, sdpMid = "0") => ({ candidate, sdpMid });

/**
 * @param {object[]} sockets - Gets each socket the page opens, in order.
 * @param {{ accepts?: () => boolean, onOffer?: (socket: object, offer: object) => void }} [options] - `accepts`: whether the
 *   server takes the next socket; `onOffer`: called at each change of a page's offer.
 */
export function pageSocketClass(sockets, { accepts = () => true, onOffer = () => {} } = {}) {
  return class PageSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    /** What the page sent, parsed. */
    sent = [];
    /** How the page closed it: `[code, reason]` of each call. */
    closes = [];
    #end;
    #connection;

    constructor(url) {
      super();
      this.url = url;
      this.#end = new StoreEnd({ source: `/servers/${randomUUID()}`, writes: "signalling.sync", reads: "connecting.sync",
        onChange: () => { if (this.offer) onOffer(this, this.offer); } });
      const isAccepted = accepts();
      sockets.push(this);
      later(() => {
        if (this.readyState !== 0) return;
        if (!isAccepted) {
          this.dispatchEvent(new Event("error"));
          this.drops(1006);
          return;
        }
        this.readyState = 1;
        this.#connection = this.#end.opened((text) => { this.receiveText(text); }, () => { this.drops(1008, "bad store"); });
        this.dispatchEvent(new Event("open"));
      });
    }

    /** The page's offer as the server has it; null before the first and after it was taken back. */
    get offer() { return this.#end.facts.offer?.id ? this.#end.facts.offer : null; }
    /** Whether the page has taken its offer back. */
    get isTakenBack() { return JSON.stringify(this.#end.facts.offer) === "{}"; }
    /** Each form the offer had, in order. */
    get offers() { return this.#end.valuesOf("offer").filter((offer) => offer?.id); }

    send(text) {
      if (this.readyState === 0) throw new DOMException("Still in CONNECTING state.", "InvalidStateError");
      this.sent.push(JSON.parse(text));
      if (this.readyState === 1) later(() => { if (this.#connection) this.#end.receive(this.#connection, JSON.parse(text)); });
    }

    /** Give the page a text, in a turn of its own. */
    receiveText(text) {
      later(() => { if (this.readyState === 1) this.dispatchEvent(new MessageEvent("message", { data: text })); });
    }

    /** The server writes facts of its store for this page. */
    says(facts) { this.#end.write(facts); }

    /** The server writes the answer of the proxy to the offer it has. */
    answers(sdp, candidates = [], offerId = this.offer?.id) {
      if (!offerId) throw new Error(`the page has made no offer on this socket; it sent ${JSON.stringify(this.sent).slice(0, 500)}`);
      this.says({ answer: { offerId, description: { type: "answer", sdp }, candidates } });
    }

    /** The server writes a fact of a form the contract refuses; `valid` is one it takes. */
    forges(fact, valid, value) { this.#end.forges(fact, valid, value); }

    /** The connection ends, from the server or on the way. */
    drops(code = 1006, reason = "") {
      if (this.readyState === 3) return;
      this.readyState = 3;
      if (this.#connection) this.#end.closed(this.#connection);
      this.#connection = null;
      this.dispatchEvent(Object.assign(new Event("close"), { code, reason, wasClean: code !== 1006 }));
    }

    close(code, reason) {
      if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) {
        throw new DOMException("A page closes with 1000 or 3000 to 4999.", "InvalidAccessError");
      }
      this.closes.push([code, reason]);
      if (this.readyState >= 2) return;
      this.readyState = 2;
      later(() => { this.drops(code ?? 1005, reason); });
    }
  };
}
