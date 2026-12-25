/**
 * @file The viewer's id: one for each page load. It names the viewer in the
 * page's requests (`TorrentSession.consumerId`) and is the sender of every event the
 * page sends to a proxy, so a reconnect stays the same viewer.
 */

/** @type {string} */
export const VIEWER_ID = crypto.randomUUID();
