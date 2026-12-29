import { ACTUAL_TRACE_HEADER, createActualTrace, readActualContext } from "@torrent-tv/contract/envelope.js";
import { actualSnapshotAge } from "./progress-snapshot-age.js";
import { VIEWER_ID } from "./viewer-id.js";

/** Observation-only bridge between existing frame, wait and request owners. */
export class ActualActionTrace {
  #enabled;
  #stream;
  #now;
  #input = null;
  #priorInput = null;
  #action = null;
  #overlay = null;
  #bound = new Map();
  #lastAction = null;
  #manualRetry = null;
  #requestSequence = 0;
  #pendingRequests = new Set();
  #closed = false;
  #sourceKey = null;
  #sourceAlias = null;
  #responses = new WeakMap();
  #viewer = () => ({ consumer: VIEWER_ID, generation: 0 });

  constructor({ enabled, now, emit }) {
    this.#enabled = enabled;
    this.#now = now;
    this.#stream = createActualTrace({ producer: "browser", now, emit });
  }

  setViewer(readViewer) {
    this.#viewer = readViewer;
  }

  input(kind, originAt, { distinct = false } = {}) {
    if (!this.#enabled()) return;
    if (!distinct && ((this.#input?.originAt === originAt && this.#input.kind === kind) ||
        (this.#action?.originAt === originAt && this.#action.kind === kind))) return;
    if (this.#input && kind === "playlist") this.#priorInput = this.#input.input;
    else this.#priorInput = null;
    this.finishInput(kind === "playlist" ? "success" : "superseded");
    this.#bound.clear();
    this.#input = { input: crypto.randomUUID(), originAt, kind };
    this.#stream.write("input", { page: this.#stream.incarnation, ...this.#input, phase: "begin" });
  }

  finishInput(outcome, endedAt = this.#now()) {
    if (!this.#enabled() || !this.#input) return;
    this.#stream.write("input", { page: this.#stream.incarnation, ...this.#input, phase: "end", outcome, endedAt });
    this.#input = null;
  }

  overlay(sequence) {
    if (!this.#enabled()) return;
    const scope = this.capture();
    this.#overlay = scope ? { sequence, action: scope.action } : null;
    this.bind({ overlaySequence: sequence }, scope);
  }

  /** A Retry chosen by the viewer can reopen only the exact failed action.
   * Merely seeing a later callback or revision is not evidence of Retry. */
  manualRetry(frame) {
    if (!this.#enabled() || this.#action || !this.#lastAction ||
        this.#lastAction.action !== frame?.id || this.#lastAction.revision !== frame.revision ||
        this.#lastAction.originAt !== frame.startedAt ||
        !["failed", "timeout", "no-frame"].includes(this.#lastAction.outcome)) return;
    this.#manualRetry = this.#lastAction;
  }

  frame(frame, wait = null, kind = frame.kind) {
    if (!this.#enabled()) return;
    const previous = this.#action ?? this.#lastAction;
    const sameAction = previous?.action === frame.id;
    const reopening = sameAction && !this.#action && this.#manualRetry === previous &&
      frame.revision > previous.revision && frame.startedAt === previous.originAt;
    if (sameAction && (!this.#action && !reopening || frame.revision <= previous.revision)) return;
    const phase = sameAction ? "revise" : "begin";
    if (phase === "begin") this.finish("superseded");
    this.#manualRetry = null;
    const actionKind = reopening ? "retry" : phase === "revise" ? previous.kind : this.#input?.kind === "playlist" ? "playlist" : kind;
    this.#action = { page: this.#stream.incarnation, action: frame.id, revision: frame.revision,
      originAt: frame.startedAt, kind: actionKind };
    this.#bound.clear();
    this.#stream.write("action", { ...this.#action, phase });
    const input = this.#input;
    if (input !== null) {
      this.finishInput("success");
      this.bind({ input: input.input });
    }
    if (this.#priorInput !== null) {
      this.bind({ input: this.#priorInput });
      this.#priorInput = null;
    }
    if (this.#overlay && (this.#overlay.action === frame.id || this.#overlay.action === input?.input)) {
      this.bind({ overlaySequence: this.#overlay.sequence });
      this.#overlay.action = frame.id;
    }
    if (wait) this.bind({ wait: wait.wait, attempt: wait.attempt });
  }

  /** The browser observes source selection, not the proxy's resource identity.
   * Keep only the currently selected source alias and link by the request;
   * never serialize the underlying torrent key or its infohash. */
  source(sourceKey) {
    if (!this.#enabled()) return;
    if (typeof sourceKey !== "string" || !sourceKey) {
      this.#sourceKey = null;
      this.#sourceAlias = null;
      return;
    }
    if (this.#sourceKey !== sourceKey) {
      this.#sourceKey = sourceKey;
      this.#sourceAlias = crypto.randomUUID();
    }
    this.bind({ source: this.#sourceAlias });
  }

  bind(fields, scope = this.capture()) {
    if (!this.#enabled() || !scope) return;
    const { page, action, revision } = scope;
    const fresh = {};
    for (const [relation, value] of Object.entries(fields)) {
      const key = JSON.stringify([action, revision, relation, value]);
      if (this.#bound.get(relation) === key) continue;
      this.#bound.set(relation, key);
      fresh[relation] = value;
    }
    if (Object.keys(fresh).length) this.#stream.write("identity", { page, action, revision, ...fresh });
  }

  finish(outcome, endedAt = this.#now()) {
    if (!this.#enabled() || !this.#action) return;
    const action = this.#action;
    this.#action = null;
    this.#lastAction = { ...action, outcome };
    this.#manualRetry = null;
    this.#stream.write("action", { ...action, phase: "end", outcome, endedAt }, endedAt);
  }

  capture() {
    if (!this.#enabled()) return null;
    const scope = this.#input ? { page: this.#stream.incarnation, action: this.#input.input, revision: 0 } : this.#action;
    if (!scope) return null;
    return { ...scope, ...this.#viewer() };
  }

  request(path, scope = this.capture(), process = "request") {
    if (!this.#enabled() || this.#closed || !scope) return null;
    let params;
    try {
      params = new URL(path, "http://request.invalid").searchParams;
    } catch {
      // silent-ok: the loss record reports the unreadable request without exposing its URL.
      this.#stream.write("loss", { reason: "invalid-request", count: 1 });
      return null;
    }
    const generation = params.get("generation");
    const context = {
      page: scope.page, action: scope.action, revision: scope.revision,
      consumer: params.get("consumer") ?? params.get("consumerId") ?? scope.consumer,
      generation: generation === null ? scope.generation : /^\d+$/.test(generation) && Number.isSafeInteger(Number(generation))
        ? Number(generation) : generation,
      request: `request-${++this.#requestSequence}`
    };
    if (!readActualContext(context)) {
      this.#stream.write("loss", { reason: "invalid-context", count: 1 });
      return null;
    }
    this.#stream.write("identity", context);
    const frameRequest = params.get("frameRequest");
    const frameRevision = params.get("frameRevision");
    if (params.get("frameAction") === context.action && frameRevision !== null && Number(frameRevision) === context.revision &&
        frameRequest !== null && /^\d+$/.test(frameRequest)) {
      this.#stream.write("identity", { ...context, frameScope: context.request });
    }
    const job = { job: context.request, process, resource: "proxy-transport" };
    const dependency = { page: context.page, action: context.action, revision: context.revision,
      jobOwner: this.#stream.incarnation, job: context.request };
    this.#stream.write("job", { ...job, phase: "begin" });
    this.#stream.write("dependency", { ...dependency, phase: "attach" });
    const sentAt = this.#now();
    const end = (outcome, response) => {
      if (!this.#pendingRequests.delete(end)) return;
      this.#stream.write("job", { ...job, phase: "end", outcome });
      this.#stream.write("dependency", { ...dependency, phase: outcome === "success" ? "satisfy" : "detach" });
      if (response && typeof response === "object") this.#responses.set(response, { context, sentAt });
    };
    this.#pendingRequests.add(end);
    return {
      context, header: { [ACTUAL_TRACE_HEADER]: JSON.stringify(context) },
      wire: transport => {
        if (!this.#closed) this.#stream.write("identity", { ...context, transport });
      },
      end
    };
  }

  /** Read the transport's own captured scope; a late sample cannot be relabelled as the new action. */
  clock(response, timing, frameRequest, forecast, { current = true } = {}) {
    if (!this.#enabled()) return;
    const receipt = this.#responses.get(response);
    if (!receipt) return;
    const { context, sentAt } = receipt;
    const receiptAt = this.#now();
    const matchedFrame = frameRequest && forecast && context.action === frameRequest.action.id &&
      context.revision === frameRequest.action.revision && forecast.action?.id === frameRequest.action.id &&
      forecast.action?.revision === frameRequest.action.revision;
    const matchedGeneration = context.generation === frameRequest?.generation && context.generation === forecast?.generation;
    const captureStart = timing?.snapshotStartedAtProxyMs ?? timing?.snapshotAtProxyMs;
    const captureEnd = timing?.snapshotCompletedAtProxyMs ?? timing?.snapshotAtProxyMs;
    const age = actualSnapshotAge({
      requestId: frameRequest?.requestRevision,
      snapshotRequestId: forecast?.requestRevision,
      revision: context.revision,
      snapshotRevision: matchedFrame ? forecast.action.revision : null,
      requestClockEpoch: timing?.clockEpoch, snapshotClockEpoch: timing?.snapshotClockEpoch,
      requestStartedAt: sentAt, responseReceivedAt: receiptAt,
      requestReceivedAtProxy: timing?.requestReceivedAtProxyMs,
      snapshotStartedAtProxy: captureStart,
      snapshotCompletedAtProxy: captureEnd,
      responsePreparedAtProxy: timing?.responsePreparedAtProxyMs
    });
    const epoch = Number.isFinite(timing?.clockEpoch) ? String(timing.clockEpoch) : "unknown";
    const knownEpoch = /^\d{1,16}(?:\.\d{1,6})?$/.test(epoch);
    const reason = !current ? "stale-revision" : !matchedGeneration ? "request-mismatch" : age.reason ?? (!knownEpoch ? "clock-epoch" : undefined);
    this.#stream.write("clock", {
      page: context.page, action: context.action, revision: context.revision, generation: context.generation, request: context.request,
      epoch: knownEpoch ? epoch : "unknown",
      owner: "proxy",
      ...(Number.isFinite(sentAt) && sentAt >= 0 ? { sentAt } : {}),
      ...(Number.isFinite(receiptAt) && receiptAt >= 0 ? { receiptAt } : {}),
      ...(reason ? { reason } : { ageMinMs: age.minimumAgeMs, ageMaxMs: age.maximumAgeMs,
        receivedAt: timing.requestReceivedAtProxyMs, captureStart,
        captureEnd, preparedAt: timing.responsePreparedAtProxyMs })
    });
  }

  close() {
    if (!this.#enabled() || this.#closed) return;
    this.#closed = true;
    // The browser is leaving: retire its outstanding observations, not the proxy work.
    for (const end of this.#pendingRequests) end("cancelled");
    this.finishInput("cancelled");
    this.finish("cancelled");
    this.#stream.close();
  }
}
