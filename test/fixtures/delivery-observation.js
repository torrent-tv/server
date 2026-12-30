import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createReader, createWriter } from "@torrent-tv/contract/replica.js";
import { VIEWER_ID } from "../../public/domain/viewer-id.js";
import { createViewingStore } from "../../public/domain/viewing-store.js";
import { eventFrom } from "./contract-events.js";
import { ViewingProcess } from "./viewing-proxy.js";
import { waitTrace } from "../../public/domain/wait-trace.js";

export const settled = () => new Promise(resolve => setImmediate(resolve));

export function globals(t, values) {
  const before = Object.getOwnPropertyDescriptors(globalThis);
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  t.after(() => {
    for (const name of Object.keys(values)) {
      if (before[name]) Object.defineProperty(globalThis, name, before[name]);
      else delete globalThis[name];
    }
  });
}

/** Records only what the real browser trace publishes. The fake host can hold a due timer before invoking its callback. */
export function delivery(t, { enabled = true, readViewer, installTimers = false } = {}) {
  const before = { ...waitTrace };
  let now = 10;
  let timerId = 0;
  const records = [], traceClock = [], pending = new Map();
  const viewing = { consumer: "fixture-viewer", seekId: "fixture-seek", generation: 1 };
  const host = {
    now: () => now,
    setTimeout(run, ms = 0, ...args) {
      const id = ++timerId;
      pending.set(id, { run, args, ms, due: now + ms });
      return id;
    },
    clearTimeout: id => pending.delete(id),
    setInterval() { return ++timerId; },
    clearInterval() {}
  };
  t.after(() => Object.assign(waitTrace, before));
  t.mock.method(performance, "now", host.now);
  t.mock.method(Date, "now", () => 1_800_000_000_000 + now);
  if (installTimers) globals(t, Object.fromEntries(["setTimeout", "clearTimeout", "setInterval", "clearInterval"].map(name => [name, host[name]])));
  Object.assign(waitTrace, { enabled, now: () => { traceClock.push(now); return now; },
    emit: record => records.push(structuredClone(record)), current: null, sequence: 0,
    manifestParseEnds: new Map(), hlsObservers: new Map() });
  waitTrace.actual.setViewer(readViewer ?? (() => viewing));
  waitTrace.begin("torrent-file", now, 6);
  return {
    host, viewing, records, traceClock, pending,
    at(ms) { assert.ok(ms >= now, "fake monotonic clock does not decrease"); now = ms; },
    run(delay) {
      const next = [...pending].find(([, timer]) => timer.ms === delay);
      assert.ok(next, `the product armed a ${delay} ms callback`);
      const [id, timer] = next;
      assert.ok(timer.due <= now, "the host cannot invoke an early timer");
      pending.delete(id);
      timer.run(...timer.args);
    },
    edges(row, kind) {
      return records.filter(record => record.version === 2 && record.producer === "browser" && record.event === "delivery-edge" &&
        (!row || record.row === row) && (!kind || record.kind === kind));
    },
    tape(event) { return records.filter(record => record.version === 2 && record.producer === "browser" && record.event === event); },
    action(id = "fixture-action", revision = 1, startedAt = 10, kind = "open") {
      waitTrace.actual.frame({ id, revision, startedAt, kind });
      return waitTrace.actual.capture();
    }
  };
}

export function witnessed(records, match, description) {
  const record = records.find(match);
  assert.ok(record, description);
  return record;
}

export function references(predecessor, prior) {
  return predecessor?.owner === prior.incarnation && predecessor?.op === prior.op &&
    predecessor?.phase === prior.phase && predecessor?.sequence === prior.sequence;
}

/** A real viewing-store exchange over its in-process replica peer. */
export function openViewing(t, host, sourceKey) {
  const process = new ViewingProcess({ now: Date.now });
  const viewing = createViewingStore({ createWriter, createReader, log: () => {},
    createMaterialReplicas: () => ({ named() {}, receive() {}, disconnected() {}, use() {}, closeFile() {} }),
    now: Date.now, randomUUID, setTimer: host.setTimeout, clearTimer: host.clearTimeout });
  let connected = true;
  const page = {
    send: ({ type, subject, data }) => setImmediate(() => {
      if (connected) process.receive(proxy, eventFrom(`/viewers/${VIEWER_ID}`, type, data, { subject }));
    }),
    messagesWaiting: async () => false,
    close() {}
  };
  const proxy = { send: event => setImmediate(() => { if (connected) viewing.receive(page, event); }), close() {} };
  process.connected(proxy);
  viewing.connected(page, { mediaReplaced: true });
  viewing.openFile({ sourceKey, fileIndex: 4, positionSeconds: 5, paused: false });
  t.after(() => { connected = false; process.close(); });
  return { process, viewing };
}
