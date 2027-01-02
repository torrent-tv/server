import { ACTUAL_TRACE_HEADER, createActualTrace, isOpeningId, OPENING_MAX_OPERATIONS, readActualContext, readCaptureCheckpointRequest, readOpeningGeneration, readTraceClock } from "@torrent-tv/contract/envelope.js";
import { actualTraceRecordKey } from "@torrent-tv/contract/actual-trace.js";
import { exactCaptureReceipt } from "./capture-checkpoint-control.js";
import { actualSnapshotAge } from "./progress-snapshot-age.js";
import { DeliveryTrace } from "./delivery-trace.js";
import { writeFramePrediction } from "./frame-prediction-trace.js";
import { VIEWER_ID } from "./viewer-id.js";

const OPENING_REQUEST_ROWS = new Set(["A4", "A6", "A11", "A12"]);
const predictionScopeFields = ["page", "action", "revision", "consumer", "seekId"];

const samePredictionScope = (left, right) => predictionScopeFields.every(key => left[key] === right[key]);

function openingScope({ page, action, revision, consumer, generation }) {
  return { page, action, revision, consumer, generation };
}

/** The opening observations share the existing stream, request IDs and monotonic clock.
 * Operation handles belong to the physical owner; a captured demand belongs to a requester. */
class OpeningTrace {
  #stream;
  #scope;
  #attempt;
  #predictionDemand = null;
  #live = new Set();
  #owners = new Map();
  #inputs = new WeakMap();
  #picker;

  constructor(stream, scope, now, response) {
    this.#stream = stream;
    this.#scope = scope;
    this.now = now;
    this.response = response;
  }

  // These short-lived owner handles are handed along the existing product
  // boundaries. A resource from a different owner cannot reattach its work.
  owner() {
    if (this.#owners.size >= 64) {
      this.write("loss", { reason: "overflow", count: 1 });
      return null;
    }
    const resource = crypto.randomUUID();
    const operations = new Set();
    const placeholders = new Map();
    let currentDemand;
    const owner = {
      resource,
      track: operation => {
        if (operations.size >= OPENING_MAX_OPERATIONS) {
          this.write("loss", { reason: "overflow", count: 1 });
          return;
        }
        // Real work supersedes an earlier diagnosis of missing owner work.
        if (placeholders.has(operation.row)) {
          placeholders.get(operation.row).end("superseded", "stale-result");
          placeholders.delete(operation.row);
        }
        operations.add(operation);
        if (this.isCurrent(currentDemand)) operation.associate(currentDemand);
      },
      adopt: demand => {
        if (!demand) return;
        currentDemand = demand;
        for (const operation of operations) operation.associate(demand);
      },
      retain: demand => {
        // A successful direct branch may use existing effects, but a prior
        // preparation blocker does not become work required by that branch.
        for (const operation of operations) {
          if (operation.held || operation.available && ["optional", "competing"].includes(operation.role)) {
            operation.associate(demand);
          }
        }
      },
      hasObserved: row => [...operations].some(operation => operation.row === row && placeholders.get(row) !== operation),
      missing: (row, reason, demand) => {
        if (!demand || [...operations].some(operation => operation.row === row && operation.available)) return;
        const placeholder = this.blocked(row, reason, demand, resource);
        if (placeholder) placeholders.set(row, placeholder);
      },
      retirePeer: (peer, control) => {
        for (const operation of operations) {
          if (operation.peer === peer || control && ["A2.J", "A2.3"].includes(operation.row)) {
            operation.retire();
            operations.delete(operation);
            if (placeholders.get(operation.row) === operation) placeholders.delete(operation.row);
          }
        }
      },
      resetTransport: () => {
        for (const operation of operations) {
          if (operation.row === "A2.1" || operation.row.startsWith("A2.2") ||
              operation.row === "A2.3" || operation.row === "A2.J") {
            operation.retire();
            operations.delete(operation);
            if (placeholders.get(operation.row) === operation) placeholders.delete(operation.row);
          }
        }
        currentDemand = undefined;
      },
      retire: () => {
        for (const operation of operations) operation.retire();
        operations.clear();
        placeholders.clear();
        this.#owners.delete(resource);
      }
    };
    this.#owners.set(resource, owner);
    return owner;
  }

  retirePeer(resource, peer, control = false) {
    this.#owners.get(resource)?.retirePeer(peer, control);
  }

  beginPicker() {
    this.#picker?.retire();
    this.#picker = this.owner();
    return this.#picker;
  }

  picker() { return this.#picker; }

  acceptedInput(meta, owner) {
    if (!owner || this.#picker !== owner) return;
    this.#inputs.set(meta, owner);
    this.#picker = null;
  }

  inputOwner(meta) { return this.#inputs.get(meta); }

  blocked(row, reason, demand, resource, suspended = false) {
    if (!demand) return null;
    const operation = this.op(row, { resource, demand, phase: suspended ? "suspend" : "demand", reason });
    if (operation) this.state(row, suspended ? "blocked" : "not-released", reason, demand, { op: operation.op, resource: operation.resource });
    return operation;
  }

  branch(row, reason, demand, resource, state = "inapplicable") {
    const operation = this.op(row, { resource, demand, phase: "milestone", reason });
    if (!operation) return null;
    operation.mark("milestone", { mark: "branch-selected", reason });
    operation.branchReason = reason;
    operation.branchState = state;
    operation.end("success", reason);
    if (demand) this.state(row, state, reason, demand, { op: operation.op, resource: operation.resource });
    return operation;
  }

  intent(originAt) {
    this.#attempt = { id: crypto.randomUUID(), originAt, cuts: new Set() };
    this.cut("intent");
  }

  retry() {
    if (!this.#attempt) return null;
    const previous = this.#attempt.id;
    this.#attempt = { id: crypto.randomUUID(), originAt: this.#attempt.originAt, cuts: new Set() };
    return previous;
  }

  capture(scope = this.#scope()) {
    if (!scope || !this.#attempt) return null;
    const generation = scope.generation;
    if (!(typeof generation === "string" || typeof generation === "number") ||
        readOpeningGeneration(JSON.stringify(generation)) === null) return null;
    const attempt = this.#attempt;
    const { page, action, revision, consumer, seekId } = scope;
    return Object.freeze({ scope: Object.freeze(openingScope(scope)),
      legacyScope: Object.freeze({ page, action, revision, consumer, seekId }), attempt });
  }

  recapture(demand) {
    return demand && this.#attempt ? Object.freeze({ ...demand, attempt: this.#attempt }) : null;
  }

  // Only an exact, qualified native opening request send is prediction
  // custody. Local adoption, attach/state/cut and earlier revisions are not.
  predictionDemand(scope) {
    const demand = this.#predictionDemand?.demand;
    const current = this.capture(scope);
    return demand && current && demand.attempt === current.attempt &&
      demand.scope.generation === current.scope.generation &&
      samePredictionScope(demand.legacyScope, current.legacyScope) ? demand : null;
  }

  // Revisions may advance within one actual opening. They do not authorize a
  // different viewer, input, physical attempt or local generation.
  sameOpeningDemand(previous, current) {
    return Boolean(previous && current && previous.attempt === current.attempt &&
      ["page", "action", "consumer", "generation"].every(key => previous.scope[key] === current.scope[key]) &&
      previous.legacyScope.seekId === current.legacyScope.seekId &&
      previous.scope.revision <= current.scope.revision);
  }

  isCurrent(demand, { sameGeneration = true } = {}) {
    const current = this.#scope();
    const scope = demand?.scope;
    return Boolean(current && scope && demand.attempt === this.#attempt &&
      current.page === scope.page && current.action === scope.action && current.revision === scope.revision &&
      current.consumer === scope.consumer && current.seekId === demand.legacyScope?.seekId &&
      (!sameGeneration || current.generation === scope.generation));
  }

  write(event, fields, at) {
    this.#stream.write(event, fields, at);
  }

  scoped(demand) {
    return { scope: demand.scope, attempt: demand.attempt.id };
  }

  state(row, state, reason, demand = this.capture(), extra = {}) {
    if (demand) this.write("opening-state", { row, ...this.scoped(demand), state, reason, ...extra });
  }

  #cutKey(kind, { scope }) {
    return `${scope.action}:${scope.revision}:${scope.generation}:${kind}`;
  }

  hasCut(kind, demand) {
    return demand.attempt.cuts.has(this.#cutKey(kind, demand));
  }

  cut(kind, demand = this.capture(), fields = {}) {
    if (!demand) return;
    const key = this.#cutKey(kind, demand);
    const { cuts, originAt } = demand.attempt;
    if (cuts.has(key)) return;
    if (cuts.size >= 64) {
      this.write("loss", { reason: "overflow", count: 1 });
      return;
    }
    cuts.add(key);
    this.write("opening-cut", { ...this.scoped(demand), kind, originAt, ...fields });
  }

  op(row, { resource = crypto.randomUUID(), phase = "start", demand = this.capture(),
    reason, ...dimensions } = {}) {
    if (this.#live.size >= OPENING_MAX_OPERATIONS) {
      this.write("loss", { reason: "overflow", count: 1 });
      return null;
    }
    const identity = { row, resource, op: crypto.randomUUID() };
    const physical = { ...identity, ...dimensions };
    const edges = new Map();
    let active = true;
    let terminal;
    let retired = false;
    let signal;
    const signalAttempts = new Set();
    const edgeKey = atDemand => JSON.stringify([atDemand.scope, atDemand.attempt.id]);
    const mark = (phase, fields = {}) => {
      if (!active) return;
      this.write("opening-op", { ...physical, phase, ...fields });
    };
    const link = (phase, atDemand, edge = crypto.randomUUID(), fields = {}) => {
      if (!atDemand) return null;
      const { peer, role } = dimensions;
      this.write("opening-link", { ...identity, edge, phase, ...this.scoped(atDemand),
        ...(peer ? { peer } : {}), ...(role ? { role } : {}), ...fields });
      return edge;
    };
    const settle = entry => {
      const current = this.isCurrent(entry.demand) && !["cancelled", "superseded"].includes(terminal);
      // A refused or pending result still belongs to this current requester.
      // It neither satisfied that demand nor detached it as a different one.
      if (current && terminal === "success") link("satisfy", entry.demand, entry.edge);
      else if (!current) link("detach", entry.demand, entry.edge, { reason: "stale-result" });
      entry.detached = !current;
    };
    const emitSignal = atDemand => {
      if (!signal || !atDemand || signalAttempts.has(atDemand.attempt.id)) return;
      signalAttempts.add(atDemand.attempt.id);
      this.write("opening-witness", { row: "Signal", phase: "signal-accept",
        link: signal, peer: dimensions.peer, op: identity.op, resource, attempt: atDemand.attempt.id });
    };
    const end = (outcome, reason, phase = "end") => {
      if (!active) return;
      mark(phase, { outcome, ...(reason ? { reason } : {}) });
      terminal = outcome;
      active = false;
      this.#live.delete(end);
      for (const entry of edges.values()) {
        if (!entry.pending) continue;
        settle(entry);
        entry.pending = false;
        if (outcome === "success" && this.isCurrent(entry.demand)) emitSignal(entry.demand);
      }
    };
    const operation = {
      ...identity, peer: dimensions.peer, role: dimensions.role, mark, end, link,
      get available() { return !retired && (active || terminal === "success"); },
      get held() { return !retired && terminal === "success"; },
      associate: atDemand => {
        if (!atDemand || !operation.available) return;
        const key = edgeKey(atDemand);
        if (edges.has(key)) return;
        if (edges.size >= 64) {
          this.write("loss", { reason: "overflow", count: 1 });
          return;
        }
        const edge = link("attach", atDemand);
        if (!active) link("retain", atDemand, edge);
        edges.set(key, { edge, demand: atDemand, pending: active });
        if (!active && operation.branchReason) {
          this.state(row, operation.branchState, operation.branchReason, atDemand, { op: identity.op, resource });
        }
        if (!active) emitSignal(atDemand);
      },
      signal: nonce => {
        signal = nonce;
        const current = [...edges.values()].find(entry => this.isCurrent(entry.demand));
        if (current) emitSignal(current.demand);
        else this.write("opening-witness", { row: "Signal", phase: "signal-accept",
          link: nonce, peer: dimensions.peer, op: identity.op, resource });
      },
      retire: () => {
        if (retired) return;
        retired = true;
        if (active) end("cancelled", "stale-result");
        for (const entry of edges.values()) {
          if (!entry.detached) link("detach", entry.demand, entry.edge, { reason: "stale-result" });
          entry.detached = true;
        }
      },
      work: (unit, fields) => this.write("opening-work", { ...identity, unit, ...fields }),
      retry: (phase, reason, fields = {}) =>
        this.write("opening-retry", { ...identity, phase, reason, ...fields })
    };
    mark(phase, reason ? { reason } : {});
    this.#live.add(end);
    operation.associate(demand);
    if (row !== "A2") this.#owners.get(resource)?.track(operation);
    return operation;
  }

  close() {
    for (const end of this.#live) end("cancelled", "stale-result");
  }

  request(row, context, captured) {
    if (!OPENING_REQUEST_ROWS.has(row) || !captured) return null;
    const demand = captured;
    const op = this.op(row, { phase: "demand", demand: null, resource: context.request });
    if (!op) return null;
    const fields = { row, op: op.op, resource: op.resource,
      link: context.request, request: context.request, ...this.scoped(demand) };
    const edge = op.link("attach", demand, undefined, { request: context.request });
    const waiting = row === "A12" ? this.op("PlanWait", { resource: context.request, phase: "suspend", demand: null }) : null;
    const waitEdge = waiting?.link("attach", demand, undefined, { request: context.request });
    let dispatched = false;
    let settled = false;
    return {
      row, demand, request: context.request, operation: op,
      dispatch: lane => {
        if (settled || dispatched) return false;
        dispatched = true;
        op.mark("dispatch", { lane });
        // For HTTP the observed boundary is a handoff to Fetch, not a wire send.
        this.write("opening-witness", { ...fields, phase: "send", ...(lane === "direct" ? { reason: "not-observed" } : {}) });
        if (lane === "transport" && this.isCurrent(demand)) this.#predictionDemand = { demand, request: context.request };
        this.cut("first-dispatch", demand, { request: context.request, link: context.request });
        return this.isCurrent(demand);
      },
      bodyAccepted: row === "A4" ? (done, total) => {
        if (dispatched && !settled) op.work("bytes", { provenance: "measured", total, done, remaining: total - done });
      } : undefined,
      finish: (outcome, reason, cut, { body = true } = {}) => {
        if (settled) return;
        settled = true;
        if (dispatched && body) this.write("opening-witness", { ...fields, phase: "receipt" });
        if (outcome !== "success" || dispatched) {
          this.write("opening-witness", { ...fields, phase: outcome === "success" ? "adopt" : "reject", ...(reason ? { reason } : {}) });
        }
        if (outcome !== "success" && this.#predictionDemand?.request === context.request) this.#predictionDemand = null;
        op.end(outcome, reason);
        waiting?.end(outcome, reason);
        if (waitEdge) waiting.link(outcome === "success" ? "satisfy" : "detach", demand, waitEdge,
          { request: context.request });
        if (edge && (outcome === "success" || !this.isCurrent(demand) || outcome === "cancelled")) {
          op.link(outcome === "success" ? "satisfy" : "detach", demand, edge, { request: context.request });
        }
        if (dispatched && cut === "plan") this.state("A15", "not-released", "not-reached", demand);
        if (dispatched && cut) this.cut(cut, demand, { request: context.request, link: context.request });
      }
    };
  }
}

/** Observation-only bridge between existing frame, wait and request owners. */
export class ActualActionTrace {
  #enabled;
  #stream;
  #opening;
  #delivery;
  #now;
  #input = null;
  #inputProductOrigin;
  #actionProductOrigin;
  #predictionSeek = null;
  #predictionRequest = null;
  #lastActionProductOrigin;
  #priorInput = null;
  #sourceInput = null;
  #action = null;
  #overlay = null;
  #bound = new Map();
  #lastAction = null;
  #lastActionViewer = null;
  #manualRetry = null;
  #requestSequence = 0;
  #pendingRequests = new Set();
  #closed = false;
  #sourceKey = null;
  #sourceAlias = null;
  #responses = new WeakMap();
  #readinessAnswers = new WeakMap();
  #checkpointScopes = new Map();
  #captureEnd;
  #viewer = () => ({ consumer: VIEWER_ID, seekId: null });

  constructor({ enabled, now, emit }) {
    this.#enabled = enabled;
    this.#now = now;
    this.#stream = createActualTrace({ producer: "browser", now, emit: record => {
      emit(record);
      if (record.event === "stream" && record.phase === "end") this.#captureEnd = record;
    } });
  }

  capturePage() {
    return this.#enabled() && !this.#closed ? this.#stream.incarnation : undefined;
  }

  captureCheckpointScope(scope) {
    if (!this.capturePage() || !scope) return;
    const request = scope.request;
    const witness = this.#checkpointScopes.get(request);
    if (!witness || actualTraceRecordKey(scope) !== actualTraceRecordKey(witness.scope) || !witness.current()) return;
    return () => !!this.capturePage() && this.#checkpointScopes.get(request) === witness && witness.current();
  }

  checkpointReceipt(expected, raw) {
    const request = readCaptureCheckpointRequest(expected);
    if (!request || request.page !== this.capturePage()) return;
    const receipt = exactCaptureReceipt(request, raw);
    if (receipt) return this.#stream.checkpoint(receipt);
  }

  closeCaptureTrace() {
    if (!this.capturePage()) return;
    this.close();
    return this.#captureEnd;
  }

  get opening() {
    if (!this.#enabled() || this.#closed) return null;
    return this.#opening ??= new OpeningTrace(this.#stream, () => this.capture(), this.#now,
      response => this.#responses.get(response)?.opening);
  }

  get delivery() {
    if (!this.#enabled() || this.#closed) return null;
    return this.#delivery ??= new DeliveryTrace(
      (event, fields) => this.#enabled() && !this.#closed ? this.#stream.write(event, fields) : undefined,
      () => {
        const captured = this.capture() ?? (this.#lastAction && { ...this.#lastAction, ...this.#viewer() });
        if (!captured) return null;
        return { ...captured, originAt: this.#input?.originAt ?? captured.originAt };
      },
      this.#now);
  }

  setViewer(readViewer) {
    this.#viewer = readViewer;
  }

  input(kind, originAt, { distinct = false, openingOriginAt = originAt } = {}) {
    if (!this.#enabled()) return;
    if (!distinct && ((this.#input && this.#inputProductOrigin === originAt && this.#input.kind === kind) ||
        (this.#action && this.#actionProductOrigin === originAt && this.#action.kind === kind))) return;
    this.#checkpointScopes.clear();
    if (kind === "playlist") this.#priorInput = this.#sourceInput;
    else this.#priorInput = null;
    this.finishInput(kind === "playlist" ? "success" : "superseded");
    this.#bound.clear();
    // URL entry can precede the form submit by a measurable interval. Keep
    // the viewer's original trace anchor without changing the product clock.
    this.#inputProductOrigin = originAt;
    this.#input = { input: crypto.randomUUID(), originAt: openingOriginAt, kind };
    if (kind === "open") this.#sourceInput = this.#input.input;
    this.#stream.write("input", { page: this.#stream.incarnation, ...this.#input, phase: "begin" });
    if (kind === "open" || kind === "playlist") this.opening?.intent(openingOriginAt);
  }

  finishInput(outcome, endedAt = this.#now()) {
    if (!this.#enabled() || !this.#input) return;
    this.#stream.write("input", { page: this.#stream.incarnation, ...this.#input, phase: "end", outcome, endedAt });
    this.#input = null;
    this.#inputProductOrigin = undefined;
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
        this.#lastActionProductOrigin !== frame.startedAt ||
        !["failed", "timeout", "no-frame"].includes(this.#lastAction.outcome)) return;
    this.#manualRetry = this.#lastAction;
  }

  frame(frame, wait = null, kind = frame.kind, awaitingSeek = false) {
    if (!this.#enabled()) return;
    const previous = this.#action ?? this.#lastAction;
    const previousProductOrigin = this.#action ? this.#actionProductOrigin : this.#lastActionProductOrigin;
    const sameAction = previous?.action === frame.id;
    const reopening = sameAction && !this.#action && this.#manualRetry === previous &&
      frame.revision > previous.revision && frame.startedAt === previousProductOrigin;
    if (sameAction && (!this.#action && !reopening || frame.revision <= previous.revision)) return;
    this.#checkpointScopes.clear();
    this.#predictionRequest = null;
    const phase = sameAction ? "revise" : "begin";
    if (phase === "begin") this.finish("superseded");
    this.#manualRetry = null;
    if (reopening) this.opening?.retry();
    const actionKind = reopening ? "retry" : phase === "revise" ? previous.kind : this.#input?.kind === "playlist" ? "playlist" : kind;
    const traceOrigin = sameAction && frame.startedAt === previousProductOrigin ? previous.originAt
      : this.#input && this.#inputProductOrigin === frame.startedAt ? this.#input.originAt : frame.startedAt;
    this.#actionProductOrigin = frame.startedAt;
    this.#action = { page: this.#stream.incarnation, action: frame.id, revision: frame.revision,
      originAt: traceOrigin, kind: actionKind };
    if (awaitingSeek) this.#predictionSeek = { id: undefined };
    else if (!sameAction) this.#predictionSeek = null;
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
    this.#checkpointScopes.clear();
    this.#action = null;
    this.#lastAction = { ...action, outcome };
    this.#lastActionViewer = this.#viewer();
    this.#lastActionProductOrigin = this.#actionProductOrigin;
    this.#actionProductOrigin = undefined;
    this.#manualRetry = null;
    this.#stream.write("action", { ...action, phase: "end", outcome, endedAt }, endedAt);
  }

  capture() {
    if (!this.#enabled()) return null;
    const scope = this.#input ? { page: this.#stream.incarnation, action: this.#input.input, revision: 0 } : this.#action;
    if (!scope) return null;
    return { ...scope, ...this.#viewer() };
  }

  observationScope(frame = null) {
    if (!this.#enabled() || this.#closed) return null;
    const captured = this.capture();
    if (!frame && !captured) return null;
    const matches = scope => scope?.action === frame?.id && scope?.revision === frame?.revision;
    const viewer = matches(captured) ? captured : matches(this.#lastAction) ? this.#lastActionViewer : null;
    return frame ? { consumer: viewer?.consumer, seekId: viewer?.seekId,
      page: this.#stream.incarnation, action: frame.id, revision: frame.revision } : captured;
  }

  #currentPredictionScope(frame) {
    const scope = this.capture();
    if (!frame || !scope || scope.page !== this.#stream.incarnation || scope.action !== frame.id ||
        scope.revision !== frame.revision || this.#actionProductOrigin !== frame.startedAt) return null;
    if (this.#predictionSeek && scope.seekId !== this.#predictionSeek.id) return { ...scope, seekId: undefined };
    return scope;
  }

  /** Called only when the forecast reader has admitted the response under this exact request. */
  predictionContext(response, frame) {
    if (!this.#enabled() || this.#closed || !frame) return null;
    const prediction = this.#responses.get(response)?.prediction;
    if (!prediction || prediction.frameRequest !== String(frame.requestRevision)) return null;
    const scope = this.#currentPredictionScope(frame.action);
    const { context } = prediction;
    return scope && context.seekId === frame.seekId && samePredictionScope(context, scope) ? context : null;
  }

  framePrediction({ action, receipt, ...prediction }) {
    if (!this.#enabled() || this.#closed) return;
    const captured = this.#currentPredictionScope(action);
    if (!captured) return;
    const { page, action: id, revision, consumer, seekId } = captured;
    const received = receipt && samePredictionScope(receipt, captured) ? receipt : null;
    const claimed = received || (this.#predictionRequest && samePredictionScope(this.#predictionRequest, captured));
    const opening = claimed ? this.#opening?.predictionDemand(captured) : null;
    const scope = { page, action: id, revision,
      ...(claimed ? { consumer, seekId } : {}),
      ...(opening ? { generation: opening.scope.generation, attempt: opening.attempt.id } : {}),
      ...(received ? { request: received.request } : {})
    };
    writeFramePrediction(this.#stream, { ...prediction, action, scope, epoch: String(performance.timeOrigin) });
  }

  observe(event, phase, fields = {}, frame = null, at = this.#now()) {
    this.observeCaptured(event, phase, fields, this.observationScope(frame), at);
  }

  observeCaptured(event, phase, fields, scope, at = this.#now()) {
    if (!this.#enabled() || this.#closed || !scope) return;
    const { page, action, revision, consumer, seekId } = scope;
    // The control publishes before the viewer's new seek is written. Only
    // the exact report owner's dispatch can associate that new seek to this
    // prediction action; a prior value in the store is not evidence.
    if (this.#predictionSeek && event === "frame-observation" && phase === "report-dispatched" &&
        this.#action?.page === page && this.#action.action === action && this.#action.revision === revision &&
        isOpeningId(fields.seekId) && seekId === fields.seekId && this.#viewer().seekId === seekId) {
      this.#predictionSeek = { id: seekId };
    }
    const details = Object.fromEntries(Object.entries(fields).filter(([field, value]) => field === "seekId" || value != null));
    this.#stream.write(event, { page, action, revision, ...(consumer ? { consumer } : {}),
      seekId: seekId ?? null, phase, ...details }, at);
  }

  readinessAnswer(response, progress, timing, outcome, receivedAt) {
    if (!this.#enabled() || this.#closed) return;
    const receipt = this.#responses.get(response);
    if (!receipt) return;
    const { context, sentAt } = receipt;
    const { proxyMs, statedAgeRangeMs } = timing ?? {};
    const transitMs = Number.isFinite(proxyMs) ? receivedAt - sentAt - proxyMs : null;
    const readiness = progress?.playbackReadiness;
    const fields = { ...context, requestedAt: sentAt, receivedAt, outcome,
      ...(typeof readiness?.ready === "boolean" ? { ready: readiness.ready } : {}),
      ...(typeof readiness?.stored === "boolean" ? { stored: readiness.stored } : {}),
      ...(Number.isFinite(readiness?.delaySeconds) && readiness.delaySeconds >= 0 ? { delaySeconds: readiness.delaySeconds } : {}),
      ...(typeof readiness?.reason === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(readiness.reason)
        ? { reason: readiness.reason } : {}),
      ...(Number.isFinite(proxyMs) && proxyMs >= 0 ? { proxyMs } : {}),
      ...(Number.isFinite(transitMs) && transitMs >= 0 ? { transitMs } : {}),
      ...(statedAgeRangeMs ? { statedAgeMinMs: statedAgeRangeMs.minimumAgeMs, statedAgeMaxMs: statedAgeRangeMs.maximumAgeMs } : {})
    };
    this.#stream.write("readiness-observation", { ...fields, phase: "received" }, receivedAt);
    if (outcome === "accepted" && progress) this.#readinessAnswers.set(progress, fields);
  }

  readinessEvaluation(progress, gate, verdict, reason, evaluatedAt) {
    const answer = this.#readinessAnswers.get(progress);
    if (!this.#enabled() || this.#closed || !answer) return;
    const { page, action, revision, consumer, seekId, request } = answer;
    this.#stream.write("readiness-observation", { page, action, revision, consumer, seekId, request, gate,
      phase: "evaluated", verdict, ...(/^[a-z][a-z0-9-]{0,63}$/.test(reason ?? "") ? { reason } : {}),
      evaluatedAt }, evaluatedAt);
    return { page, action, revision, consumer, seekId, request };
  }

  request(path, scope, process = "request", captured) {
    if (!this.#enabled() || this.#closed) return null;
    if (scope === undefined) scope = captured?.legacyScope ?? this.capture();
    if (!scope) return null;
    if (captured === undefined) captured = this.opening?.capture(scope);
    let params;
    try {
      params = new URL(path, "http://request.invalid").searchParams;
    } catch {
      // silent-ok: the loss record reports the unreadable request without exposing its URL.
      this.#stream.write("loss", { reason: "invalid-request", count: 1 });
      return null;
    }
    const context = {
      page: scope.page, action: scope.action, revision: scope.revision,
      consumer: params.get("consumer") ?? params.get("consumerId") ?? scope.consumer,
      seekId: scope.seekId,
      request: `request-${++this.#requestSequence}`
    };
    const typed = readActualContext(context);
    if (!typed) {
      this.#stream.write("loss", { reason: "invalid-context", count: 1 });
      return null;
    }
    this.#stream.write("identity", context);
    const current = this.capture();
    if (this.#action && current && samePredictionScope(typed, current) &&
        typed.action === this.#action.action && typed.revision === this.#action.revision &&
        (!this.#predictionSeek || this.#predictionSeek.id === typed.seekId)) {
      this.#predictionRequest = Object.freeze(typed);
    }
    const frameRequest = params.get("frameRequest");
    const frameRevision = params.get("frameRevision");
    const scopedFrameRequest = params.get("frameAction") === context.action && frameRevision !== null &&
      Number(frameRevision) === context.revision && frameRequest !== null && /^\d+$/.test(frameRequest);
    const prediction = scopedFrameRequest ? { frameRequest, context: Object.freeze(typed) } : null;
    if (scopedFrameRequest) {
      this.#stream.write("identity", { ...context, frameScope: context.request });
    }
    const job = { job: context.request, process, resource: "proxy-transport" };
    const dependency = { page: context.page, action: context.action, revision: context.revision,
      jobOwner: this.#stream.incarnation, job: context.request };
    this.#stream.write("job", { ...job, phase: "begin" });
    this.#stream.write("dependency", { ...dependency, phase: "attach" });
    // The local generation has no authority over the product seek. Only an
    // immutable demand whose original legacy request matches may bridge it.
    const bridge = captured && ["page", "action", "revision", "consumer", "seekId"]
      .every(key => captured.legacyScope[key] === context[key]) ? captured : null;
    const opening = this.opening?.request(process, context, bridge);
    const sentAt = this.#now();
    const isReadiness = path.split("?")[0].endsWith("/progress");
    if (isReadiness) {
      this.#stream.write("readiness-observation", { ...context, phase: "requested", requestedAt: sentAt }, sentAt);
    }
    const end = (outcome, response) => {
      if (!this.#pendingRequests.delete(end)) return;
      this.#stream.write("job", { ...job, phase: "end", outcome });
      this.#stream.write("dependency", { ...dependency, phase: outcome === "success" ? "satisfy" : "detach" });
      if (response && typeof response === "object") this.#responses.set(response, { context, sentAt, opening, prediction });
      else {
        if (isReadiness) this.#stream.write("readiness-observation", { ...context,
          phase: "ended", requestedAt: sentAt, outcome });
        opening?.finish(outcome, outcome === "cancelled" ? "stale-result" : "connect-failed", undefined, { body: false });
      }
    };
    this.#pendingRequests.add(end);
    return {
      context, opening, openingGeneration: bridge?.scope.generation,
      admitCheckpoint: () => {
        if (!bridge || !opening || !this.opening?.isCurrent(bridge)) return;
        const { page: _page, ...scope } = context;
        for (const [key, witness] of this.#checkpointScopes) if (!witness.current()) this.#checkpointScopes.delete(key);
        if (this.#checkpointScopes.size >= 64) this.#checkpointScopes.delete(this.#checkpointScopes.keys().next().value);
        this.#checkpointScopes.set(context.request, {
          scope: Object.freeze({ ...scope, generation: bridge.scope.generation }),
          current: () => !!this.capturePage() && this.opening?.isCurrent(bridge) === true
        });
      },
      header: { [ACTUAL_TRACE_HEADER]: JSON.stringify(context) },
      wire: transport => {
        if (!this.#closed) this.#stream.write("identity", { ...context, transport });
      },
      end
    };
  }

  /** Read the transport's own captured scope; a late sample cannot be relabelled as the new action. */
  clock(response, timing, frameRequest, forecast, { current = true } = {}) {
    if (!this.#enabled() || this.#closed) return;
    const receipt = this.#responses.get(response);
    if (!receipt || receipt.clockObserved) return;
    receipt.clockObserved = true;
    const { context, sentAt } = receipt;
    const receiptAt = this.#now();
    const matchedFrame = frameRequest && forecast && context.action === frameRequest.action.id &&
      context.revision === frameRequest.action.revision && forecast.action?.id === frameRequest.action.id &&
      forecast.action?.revision === frameRequest.action.revision;
    const matchesSeek = context.seekId === frameRequest?.seekId && context.seekId === forecast?.seekId;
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
    const echo = readTraceClock(timing?.traceClock);
    const remote = echo && knownEpoch && echo.epoch === epoch &&
      Object.keys(context).every(key => echo[key] === context[key]) ? echo : null;
    const validBrowserBoundaries = Number.isFinite(sentAt) && sentAt >= 0 &&
      Number.isFinite(receiptAt) && receiptAt >= sentAt;
    const reason = !current ? "stale-revision" : !matchesSeek ? "request-mismatch" : age.reason ??
      (!knownEpoch ? "clock-epoch" : !remote ? "missing-identity" : undefined);
    // The remote identity is first known here. Publish the exact earlier send
    // boundary now, without retiming the independent opening witness.
    if (remote && validBrowserBoundaries) {
      this.#stream.write("clock-witness", { ...remote, phase: "send", boundaryAt: sentAt });
      this.#stream.write("clock-witness", { ...remote, phase: "receipt", boundaryAt: receiptAt });
    }
    this.#stream.write("clock", {
      ...context,
      epoch: knownEpoch ? epoch : "unknown",
      owner: remote?.owner ?? "unknown",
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
    this.#checkpointScopes.clear();
    // The browser is leaving: retire its outstanding observations, not the proxy work.
    for (const end of this.#pendingRequests) end("cancelled");
    this.finishInput("cancelled");
    this.finish("cancelled");
    this.#opening?.close();
    this.#stream.close();
  }
}
