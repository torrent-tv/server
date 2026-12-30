// One browser producer stream. Handles retain their captured scope: a late
// return may describe its old operation, never the replacement's demand.
// Diagnostics are not an input to native transport or media settlement.
export function observeDelivery(callback) {
  try {
    return callback();
  } catch {
    // silent-ok: an unreadable observation leaves a gap in the trace.
  }
}

export const deliveryId = () => crypto.randomUUID();
// Diagnostic resolution, chosen to keep a large SSE/RTC response from
// filling the existing log queue with one record for every native frame.
const RECEIVE_SAMPLE_BYTES = 256 * 1024;
export const sameDeliveryScope = (left, right) => Boolean(left && right &&
  ["page", "action", "revision", "consumer", "seekId", "generation"].every(key => left.scope[key] === right.scope[key]));
export const ordinal = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
export const reference = edge => edge && ({ owner: edge.incarnation, op: edge.op, phase: edge.phase, sequence: edge.sequence });

export class DeliveryTrace {
  #write;
  #capture;
  #now;
  #replica = new Map();
  #unpublished = new Map();

  constructor(write, capture, now) {
    this.#write = write;
    this.#capture = capture;
    this.#now = now;
  }

  capture(scope) {
    if (scope === undefined) scope = observeDelivery(() => this.#capture());
    if (!scope) return null;
    const { page, action, revision, consumer, seekId = null, generation, originAt } = scope;
    if (generation === undefined || !Number.isFinite(originAt)) return null;
    return { scope: { page, action, revision, consumer, seekId, generation }, originAt };
  }

  now() { return this.#now(); }

  write(event, fields) { return observeDelivery(() => this.#write(event, fields)); }

  op(row, kind, captured = this.capture(), base = {}) {
    if (!captured) return null;
    const { scope, originAt } = captured;
    const op = deliveryId();
    const fields = { op, scope, ...base };
    return {
      captured, op,
      edge: (phase, extra = {}, as = kind, on = row) =>
        this.write("delivery-edge", { ...fields, row: on, kind: as, phase, ...extra }),
      cut: (kind, extra = {}) => this.write("delivery-cut", { scope, op, originAt, cut: deliveryId(), kind, ...extra })
    };
  }

  // A report token is its exact local replica value, not a timestamp-based
  // candidate. A superseded capture will not acquire another value's wire ID.
  stageReport(owner, key, operation, mode) {
    if (!key || !operation) return;
    // A subscriber can send synchronously from within the writer. Hold only
    // the observation until that exact writer disposition is known.
    const staged = { owner, key, operation, mode, packets: [] };
    this.#unpublished.set(owner, staged);
    return () => this.#unpublished.delete(owner);
  }

  publishReport(owner, key, operation, mode, demand) {
    const staged = this.#unpublished.get(owner);
    if (!staged || staged.operation !== operation || staged.mode !== mode) return;
    operation.edge("end", { outcome: "success", reportMode: mode }, "report-published");
    if (demand?.available === true) operation.edge("end", { outcome: "success" }, "demand-snapshot", "Demand");
    else operation.edge("observe", { reason: demand ? "demand-unavailable" : "omitted-demand" }, "demand-snapshot", "Demand");
    const previous = this.#replica.get(owner);
    if (previous?.key === key) {
      // A byte-identical value does not identify which local capture a
      // later replica reader used. Do not assign its packet to either.
      this.#replica.set(owner, { ...staged, ambiguous: true });
      operation.edge("discard", { outcome: "superseded", reason: "missing-identity" }, "report-published");
      return;
    }
    if (previous && !previous.sent && !previous.ambiguous) {
      previous.operation.edge("discard", { outcome: "superseded", reason: "coalesced" }, "report-published");
    }
    this.#replica.delete(owner);
    if (this.#replica.size === 64) {
      const [oldest, report] = this.#replica.entries().next().value;
      report.operation.edge("discard", { outcome: "superseded", reason: "overflow" }, "report-published");
      this.#replica.delete(oldest);
    }
    this.#replica.set(owner, staged);
    for (const fields of staged.packets) this.#recordReportWire(staged, fields);
    staged.packets.length = 0;
  }

  wireReport(key, { replicaOwner: owner, ...fields }) {
    const staged = this.#unpublished.get(owner);
    if (staged?.key === key) {
      if (staged.packets.length < 64) staged.packets.push(fields);
      return;
    }
    const report = this.#replica.get(owner);
    if (report?.key === key && !report.ambiguous) this.#recordReportWire(report, fields);
  }

  #recordReportWire(report, fields) {
    report.sent = true;
    report.operation.edge("end", { ...fields, outcome: "success", reportMode: report.mode }, "replica-wire");
  }
}

// Follow the locator created for the existing authenticated request path.
// Only the native transport is allowed to add a wire and owner-local lanes.
export function observeDeliveryRequest(trace, actual, captured, describe, afterDispatch) {
  if (!trace || !actual?.context || !captured) return null;
  const { page, action, revision, consumer, seekId, request } = actual.context;
  if (!Object.entries({ page, action, revision, consumer, seekId }).every(([key, value]) => value === captured.scope[key])) return null;
  const { scope } = captured;
  const { row, kind, traffic, predecessor, ...coordinates } = describe;
  const operation = trace.op(row, kind, captured, { request, ...coordinates });
  const transfer = row === "Drain" ? operation : { edge: (phase, fields, as = "request-dispatch") => operation.edge(phase, fields, as, "Drain") };
  let native, received = 0, accepted = false, cancelled = false, done = false;
  let receiveCounter, nativeCounter, applicationBytes = 0, lastSample = 0, firstLate = true;
  let outboundCounter, outbound = 0, outboundFinished = false;
  let headerStatus, headerCount = 0;
  const upstream = (mark, bytes, fields = {}) => trace.write("delivery-counter", {
    scope, request, op: operation.op, traffic, ...native, direction: "up",
    layer: "application-admitted", counter: outboundCounter, mark, bytes, ...fields
  });
  const recordWatermark = (layer, mark, counter, bytes, extra) =>
    trace.write("delivery-counter", { scope, request, op: operation.op, traffic,
      ...native, layer, mark, counter, bytes, direction: "down", ...extra });
  const witness = {
    ...operation, request,
    edge: (phase, fields = {}, as, on) => operation.edge(phase, { ...native, ...fields }, as, on),
    dispatch(lane, sentBytes, hasBody = false) {
      native = lane;
      if (native) {
        transfer.edge("dispatch", { ...native, direction: "up", traffic });
        if (ordinal(sentBytes) !== undefined) {
          outboundCounter = deliveryId();
          upstream("first", 0);
          outbound = sentBytes;
          outboundFinished = !hasBody;
          upstream(hasBody ? "sample" : "terminal", outbound, hasBody ? {} : { totalBytes: outbound });
        }
      }
      if (!native || row !== "Drain") witness.edge("dispatch", { ...(predecessor ? { predecessor } : {}) });
      afterDispatch?.(witness);
    },
    upload(frameBytes, final) {
      if (!outboundCounter || outboundFinished) return;
      outboundFinished = final;
      outbound += frameBytes;
      upstream(final ? "terminal" : "sample", outbound, final ? { totalBytes: outbound } : {});
    },
    headers(frameBytes, status) {
      if (!native || done) return;
      headerCount++;
      headerStatus = status;
      const extra = cancelled ? { reason: "post-cancel" } : {};
      if (ordinal(frameBytes) !== undefined) {
        if (!nativeCounter) {
          nativeCounter = deliveryId();
          recordWatermark("application-received", "first", nativeCounter, 0, extra);
        }
        applicationBytes += frameBytes;
        recordWatermark("application-received", "sample", nativeCounter, applicationBytes, extra);
        transfer.edge("receive", { ...native, direction: "down", traffic, frameKind: "header",
          sizeBytes: frameBytes, status, ...extra }, "response-receive");
      }
    },
    bytes(size, frameBytes, final) {
      if (!native || done) return;
      const extra = cancelled ? { reason: "post-cancel" } : {};
      if (!nativeCounter) {
        nativeCounter = deliveryId();
        recordWatermark("application-received", "first", nativeCounter, 0, extra);
      }
      const firstFrame = !receiveCounter;
      if (firstFrame) {
        receiveCounter = deliveryId();
        recordWatermark("body-received", "first", receiveCounter, 0, extra);
      }
      received += size;
      applicationBytes += frameBytes;
      if (firstFrame || final || (cancelled && firstLate) || received - lastSample >= RECEIVE_SAMPLE_BYTES) {
        if (cancelled) firstLate = false;
        lastSample = received;
        const mark = final ? "terminal" : "sample";
        recordWatermark("application-received", mark, nativeCounter, applicationBytes,
          { ...extra, ...(final ? { totalBytes: applicationBytes } : {}) });
        recordWatermark("body-received", mark, receiveCounter, received, { ...extra, ...(final ? { totalBytes: received } : {}) });
        if (!final) transfer.edge("receive", { ...native, direction: "down", traffic, frameKind: "body",
          sizeBytes: frameBytes, ...extra }, "response-receive");
      }
      if (final) {
        done = true;
        transfer.edge("receive", { ...native, direction: "down", traffic, sizeBytes: received, ...extra }, "done-marker");
      }
    },
    cancel(reason = "aborted") {
      if (cancelled) return;
      cancelled = true;
      if (native && outboundCounter && !outboundFinished) upstream("last", outbound, { reason });
      if (native) transfer.edge("discard", { ...native, direction: "up", traffic, outcome: "cancelled", reason }, "transfer-cancelled");
    },
    lose() { trace.write("loss", { reason: "overflow", count: 1 }); },
    accept(size, status) {
      if (accepted || cancelled || !native || !done || headerCount !== 1 || headerStatus !== status || size !== received) return;
      accepted = true;
      const eligible = deliveryId();
      // The semantic body is accepted here as one whole value. A native
      // partial frame did not advance this counter.
      recordWatermark("body-accepted", "terminal", eligible, received, { totalBytes: received });
      return transfer.edge("end", { ...native, direction: "down", traffic, sizeBytes: received, outcome: "success" }, "transfer-accepted");
    }
  };
  return witness;
}

export function fragmentCoordinates(frag, part) {
  return {
    ...(frag?.sn === "initSegment" ? { sn: "init" } : ordinal(frag?.sn) === undefined ? {} : { sn: frag.sn }),
    ...(ordinal(frag?.level) === undefined ? {} : { level: frag.level }),
    ...(ordinal(frag?.cc) === undefined ? {} : { cc: frag.cc }),
    ...(ordinal(part?.index) === undefined ? {} : { part: part.index })
  };
}

// TinyBase's already pinned replica packet: the answer to a values question
// or a change containing stamped tables and values. Hashes/requests are not
// report transmissions. Decode only the declared report leaf of the packet.
export function replicaReportKey(message) {
  if (!Array.isArray(message)) return;
  const [, kind, payload] = message;
  const values = kind === 0 ? payload?.[0] : kind === 3 ? payload?.[1]?.[0] : null;
  const value = values?.report?.[0];
  if (typeof value !== "string" || !value.startsWith("\uFFFD")) return;
  return value;
}

export const reportKey = report => `�${JSON.stringify(report)}`;

// Reading/progress owners can consume the exact returned response without
// passing diagnostic state through the product response values.
let responseObservations;
export const rememberDeliveryResponse = (response, observation) => (responseObservations ??= new WeakMap()).set(response, observation);
export const deliveryObservationForResponse = response => responseObservations?.get(response);
