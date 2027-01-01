import { MAX_ACTUAL_TRACE_BYTES } from "@torrent-tv/contract/envelope.js";
import { deliveryId, fragmentCoordinates, observeDelivery, ordinal, reference, sameDeliveryScope as sameScope } from "./delivery-trace.js";

const tracks = ["video", "audio", "audiovideo"];
const activeLane = frag => frag?.type === "audio" ? "alt-audio" : "main";
const byAudio = type => type === "audio" ? "a" : "v";
const anchorKey = chunk => JSON.stringify([chunk.level, chunk.sn, chunk.part, chunk.id]);

// Called only from the corresponding hls.js owners in the pinned asset.
// Weak maps bind native, fragment and queue lifetimes without storing bytes.
export function createHlsDeliveryObserver(trace, activeCapture = () => null) {
  const player = deliveryId();
  const selections = new Map(), chosen = new Map();
  const items = new WeakMap(), accepted = new WeakMap(), playlists = new WeakMap();
  const parsedPlaylists = new WeakMap();
  let installedPlaylist, playlistObservation;
  const chunks = new WeakMap(), transmuxes = new WeakMap(), priorChunks = new WeakMap(), appendOps = new WeakMap();
  const initializations = new WeakSet(), observedAppends = new WeakSet();
  const membership = new WeakMap();
  const currentBuffers = new Map(), clocks = new WeakMap(), mainClocks = new WeakMap();
  const waiting = new WeakMap(), consumed = new WeakMap(), parserEpochs = new WeakMap(), parserTracks = new WeakMap();
  const encoder = new TextEncoder();
  let retired = false, hls, presented, mainInput, media, lastRetention, inventory;
  const trackAlias = (buffer, selection, type) => {
    if (buffer.selection !== selection) {
      buffer.selection = selection;
      buffer.tracks.clear();
    }
    if (!buffer.tracks.has(type)) buffer.tracks.set(type, deliveryId());
    return buffer.tracks.get(type);
  };
  const getSelection = (stream, identity) => {
    const previous = selections.get(stream);
    if (previous && (previous.identity === identity || identity === null)) return previous.id;
    const id = deliveryId();
    if (previous && (stream === "main" || stream === "alt-audio")) installedPlaylist = undefined;
    selections.set(stream, { identity, id });
    return id;
  };
  const coordinates = (frag, part, stream = activeLane(frag), presentation) => {
    const key = part || frag;
    const isPast = chosen.has(stream) && ordinal(frag?.level) !== undefined && chosen.get(stream) !== frag.level;
    let item = key && items.get(key);
    const selection = presentation?.id ?? (isPast ? item?.selection ?? deliveryId()
      : selections.get(stream)?.id ?? getSelection(stream, frag?.level ?? null));
    if (!item || item.selection !== selection) {
      item = { selection, item: deliveryId() };
      if (key) items.set(key, item);
    }
    return { player, stream, ...item, ...fragmentCoordinates(frag, part) };
  };
  const cut = (op, kind, coords) => op.cut(kind, { player, selection: coords.selection, ...(coords.item ? { item: coords.item } : {}) });
  const body = (frag, part) => accepted.get(part || frag);
  const currentSelection = coords => !chosen.has(coords.stream) || selections.get(coords.stream)?.id === coords.selection;
  const select = (stream, index, value) => {
    if (ordinal(index) === undefined || !value || typeof value !== "object") return;
    chosen.set(stream, index);
    return { player, selection: getSelection(stream, value) };
  };
  const applied = (stream, index) => {
    const audio = stream === "alt-audio";
    if ((audio ? hls?.audioTrack : hls?.currentLevel) !== index) return;
    const value = (audio ? hls.audioTracks : hls.levels)?.[index];
    if (!value) return;
    if (audio) return select(stream, index, value);
    const presentation = picturePresentation();
    if (presentation) return { player, selection: presentation.id };
  };
  // The actual selected native Level owns the playlist, not its URL or
  // the separately parsed MediaPlaylist details. A retained read can happen
  // on a later frame revision without another loader or idle tick.
  const currentPlaylist = () => {
    const controller = hls?.audioStreamController;
    const index = hls?.audioTrack;
    const selected = hls?.audioTracks?.[index];
    const level = controller?.levels?.[index];
    const main = controller?.mainDetails;
    const rendition = hls?.loadLevelObj;
    if (!controller || controller.trackId !== index || !selected?.url || selected.id !== index || !level || !main ||
        main.expired || level.details?.expired || !rendition || rendition.details !== main) return null;
    return { controller, levels: controller.levels, level, details: level.details, selected, index, group: selected.groupId, main, rendition };
  };
  const sameInstallation = (native, install) => Boolean(native && install &&
    ["controller", "levels", "level", "details", "selected", "index", "group", "main", "rendition"].every(key => native[key] === install[key]) &&
    install.selection === selections.get("alt-audio")?.id);
  const observePlaylist = (selectedAudio, native = currentPlaylist()) => {
    // DeliveryTrace's default capture explicitly permits historical callbacks;
    // a current retention assertion must never use that fallback.
    const active = activeCapture();
    const current = active && trace.capture(active);
    if (installedPlaylist && !sameInstallation(native, installedPlaylist)) installedPlaylist = undefined;
    if (!current || !selectedAudio || retired || typeof current.scope.consumer !== "string" ||
        typeof current.scope.action !== "string" || !Number.isSafeInteger(current.scope.revision)) return;
    const install = installedPlaylist;
    const parsed = install && parsedPlaylists.get(install.details);
    const proven = parsed && parsed.payload === install.payload && parsed.stats === install.payload.stats &&
      playlists.get(parsed.stats) === parsed.load && install.payload.details === install.details &&
      install.payload.track === install.selected && install.payload.id === install.index && install.payload.groupId === install.group &&
      parsed.track === install.selected && parsed.edge.selection === selectedAudio.selection &&
      parsed.edge.player === player && parsed.edge.item && parsed.edge.incarnation === current.scope.page;
    const fresh = proven && sameScope(parsed.load.operation.captured, current);
    const previousCurrent = sameScope(playlistObservation?.current, current) &&
      playlistObservation.selection === selectedAudio.selection;
    // A real fresh install is not retained work. If it replaces a retained
    // association already observed in this scope, withdraw that evidence at
    // this actual read so later cuts cannot select the old item.
    if (fresh && !(previousCurrent && playlistObservation.positive && playlistObservation.install !== install)) return;
    const positive = Boolean(proven && !fresh);
    if (sameScope(playlistObservation?.current, current) &&
        playlistObservation.selection === selectedAudio.selection &&
        playlistObservation.positive === positive && (!positive || playlistObservation.install === install)) return;
    const op = trace.op("B6.a.p", "playlist-retained", current,
      { player, selection: selectedAudio.selection, stream: "alt-audio", ...(positive ? { item: parsed.edge.item } : {}) });
    const edge = positive ? op?.edge("end", { outcome: "success", reason: "retained-page", predecessor: reference(parsed.edge) })
      : op?.edge("observe", { reason: fresh ? "unobserved" : native?.details ? "missing-predecessor" : "missing-bound" });
    if (edge) playlistObservation = { current, selection: selectedAudio.selection, positive, install };
  };
  const readInventory = () => {
    const selected = hls?.audioTracks?.[hls.audioTrack];
    const levelIndex = chosen.get("main") ?? hls?.currentLevel;
    const level = hls?.levels?.[levelIndex];
    const selectedAudio = selected?.url ? applied("alt-audio", hls.audioTrack) : null;
    const codecs = level?.attrs?.CODECS;
    const muxed = currentBuffers.get("audiovideo");
    const audioState = selectedAudio ? "separate"
      : muxed && (muxed.selection ?? muxed.coords.selection) === selections.get("main")?.id && level?.audioCodec ? "muxed"
      : typeof codecs === "string" && codecs.trim() === level.videoCodec && codecs.trim() &&
        !level.audioCodec && !level.audioGroups?.length ? "absent"
      : "unknown";
    const current = trace.capture();
    const signature = [audioState, selectedAudio?.selection, level, currentBuffers.get("audiovideo")];
    if (!current) return;
    if (sameScope(current, inventory?.current) && signature.every((v, i) => v === inventory.signature[i])) {
      observePlaylist(selectedAudio);
      return;
    }
    inventory = { signature, current };
    const op = trace.op("AudioList", "inventory", current, { player, ...selectedAudio });
    op?.edge(audioState === "unknown" ? "observe" : "end", {
      audioState,
      ...(audioState === "unknown" ? { reason: "audio-unknown" } : { outcome: "success", trackCount: audioState === "absent" ? 0 : 1 })
    });
    observePlaylist(selectedAudio);
  };
  // Hls.loadLevel selects what to fetch next, not what is already playing.
  // A direct buffer operation can have a current presentation owner even
  // without a loader/parser predecessor. Never use that to relabel a loaded
  // attempt, and check the same presentation lifetime again at native ack.
  const picturePresentation = () => {
    const level = ordinal(hls?.currentLevel);
    if (level === undefined) {
      presented = null;
    } else if (presented?.level !== level || presented.value !== hls?.levels?.[level]) {
      const loading = selections.get("main");
      const value = hls?.levels?.[level];
      presented = { level, value, id: loading && (loading.identity === value || loading.identity === level) ? loading.id : deliveryId() };
    }
    return presented;
  };
  const currentAppendSelection = ({ coords, presentation, presentedOnly }) =>
    (!presentation || picturePresentation() === presentation) && (presentedOnly || currentSelection(coords));
  const sample = (buffer, operation, coord, phase, attempt, targetPosition) => observeDelivery(() => {
    const ranges = buffer.native.buffered;
    if (ordinal(ranges?.length) === undefined || ranges.length > 128) return;
    const pairs = Array.from({ length: ranges.length }, (_, i) => [ranges.start(i), ranges.end(i)]);
    if (pairs.some(([a, b], i) => !Number.isFinite(a) || a < 0 || !Number.isFinite(b) || b <= a ||
      (i > 0 && a < pairs[i - 1][1]))) return;
    const fields = { scope: operation.captured.scope, op: operation.op, ...coord,
      buffer: buffer.id, snapshot: deliveryId(), phase,
      ...(attempt === undefined ? {} : { attempt }),
      ...(targetPosition === undefined ? {} : { targetPosition }) };
    // Include the largest possible actual envelope numbers and slice indices
    // when checking size. Number serialization is the writer's own format.
    const budget = samples => encoder.encode(JSON.stringify({
      version: 2, producer: "browser", incarnation: fields.scope.page, sequence: Number.MAX_SAFE_INTEGER,
      at: Number.MAX_VALUE, event: "delivery-range", ...fields, slice: 127, slices: 128, ranges: samples
    })).length <= MAX_ACTUAL_TRACE_BYTES;
    const parts = [[]];
    for (const pair of pairs) {
      const last = parts.at(-1);
      if (last.length === 32 || !budget([...last, pair])) {
        if (!budget([pair])) return;
        parts.push([pair]);
      } else last.push(pair);
    }
    for (const [slice, part] of parts.entries()) {
      if (!trace.write("delivery-range", { ...fields, ranges: part, ...(parts.length > 1 ? { slice, slices: parts.length } : {}) })) return;
    }
    return pairs;
  });
  const addBuffer = (type, native, phase, trackStream) => {
    if (currentBuffers.get(type)?.native === native) return currentBuffers.get(type);
    const selection = selections.get(trackStream)?.id ?? getSelection(trackStream, null);
    const coords = { player, selection, trackType: type };
    const operation = trace.op("B9", phase === "created" ? "buffer-created" : "buffer-attached", undefined, coords);
    if (!operation) return;
    const buffer = { id: deliveryId(), type, native, operation, coords, tracks: new Map() };
    currentBuffers.set(type, buffer);
    buffer.edge = operation.edge("end", { buffer: buffer.id, outcome: "success" });
    if (phase === "created") sample(buffer, operation, coords, "created");
    readInventory();
    return buffer;
  };
  const retire = (type, native) => {
    const buffer = currentBuffers.get(type);
    if (!buffer || buffer.native !== native) return;
    currentBuffers.delete(type);
    buffer.operation.edge("discard", { buffer: buffer.id, outcome: "superseded", reason: "replaced" }, "buffer-retired");
    for (const relation of membership.get(native)?.relations ?? []) {
      relation.op.edge("discard", { buffer: buffer.id, outcome: "superseded", reason: "replaced" }, "buffer-retired");
    }
    membership.delete(native);
  };
  const liveClock = (clock, controller, current) => {
    const main = clock?.main;
    if (!main || clock.edge.phase !== "ready" || !sameScope(main.op.captured, current) || !currentSelection(main.coord) ||
        controller !== clock.controller || controller.mainAnchor !== main.frag ||
        parserEpochs.get(main.parser) !== main.epoch || hls?.streamController?.transmuxer !== main.parser) return false;
    return !mainInput || mainInput.frag.cc === main.frag.cc &&
      (mainInput.frag.sn !== main.frag.sn || mainInput.frag === main.frag && mainInput.part === main.part);
  };
  const consumeClock = (clock, controller, frag, part, blocked) => {
    const current = trace.capture();
    const loaded = body(frag, part);
    if (!loaded || !sameScope(loaded.operation.captured, current) || !currentSelection(loaded.coords)) return;
    const coords = loaded.coords;
    if (!liveClock(clock, controller, current) || frag.cc !== clock.main.frag.cc) {
      const kind = blocked ? "clock-consumed" : "clock-retained";
      const op = blocked?.op ?? trace.op("AudioClock", kind, current, coords);
      if (!op) return;
      const readable = clock && !clock.main && sameScope(clock.captured, current) && clock.controller === controller;
      const edge = op.edge("observe", { reason: readable ? "missing-predecessor" : "clock-mismatch",
        ...(readable ? { predecessor: reference(clock.edge) } : {}) }, kind);
      if (readable && edge) consumed.set(part || frag, { edge, proven: false });
      return;
    }
    let ready = clock.edge;
    if (!blocked) {
      // A warm use verifies the retained MAIN owner before recording the
      // distinct alternate-audio dependency; it has no pending-cache take.
      const main = clock.main;
      const retained = trace.op("AudioClock", "clock-retained", current, { ...main.coord, track: main.track });
      ready = retained?.edge("ready", { predecessor: reference(ready) });
    }
    if (!ready) return;
    const kind = "clock-consumed";
    const op = blocked?.op ?? trace.op("AudioClock", kind, current, coords);
    const predecessor = reference(ready);
    const edge = op?.edge("release", { predecessor }, kind);
    if (edge) {
      op.edge("end", { predecessor: reference(edge), outcome: "success" }, kind);
      consumed.set(part || frag, { edge, proven: true });
    }
  };
  const startParse = (parser, frag, part, meta, anchor, flush) => {
    if (frag?.type !== "main" && frag?.type !== "audio") return;
    const loaded = body(frag, part);
    const current = trace.capture();
    if (loaded && (!sameScope(loaded.operation.captured, current) || !currentSelection(loaded.coords))) return;
    const coord = { ...(loaded?.coords ?? coordinates(frag, part)), chunk: deliveryId() };
    const op = trace.op(frag.type === "audio" ? "B8.a" : "B8.v", "parse-dispatch", current, {
      ...coord, ...(loaded?.edge?.request !== undefined ? { request: loaded.edge.request } : {}),
      ...(loaded?.edge?.wire ? { wire: loaded.edge.wire } : {})
    });
    if (!op) return;
    let clock = consumed.get(part || frag);
    if (!clock && frag.type === "audio" && anchor) {
      consumeClock(clocks.get(anchor), hls?.audioStreamController, frag, part);
      clock = consumed.get(part || frag);
    }
    if (clock) consumed.delete(part || frag);
    const predecessor = reference(clock?.edge ?? loaded?.edge);
    const startedAt = trace.now();
    op.edge("dispatch", { startedAt,
      ...(predecessor ? { predecessor } : {}),
      ...(!predecessor || frag.type === "audio" && (clock && !clock.proven || anchor && !clock) ? { reason: "missing-predecessor" } : {}) });
    // A worker clones chunkMeta. Join only to an exact, unique tuple on
    // this still-live interface and its current reset generation.
    let pending = transmuxes.get(parser);
    if (!pending) transmuxes.set(parser, pending = new Map());
    const key = anchorKey(meta);
    let recent = priorChunks.get(parser);
    if (!recent) priorChunks.set(parser, recent = new Set());
    const repeated = recent.has(key);
    if (!repeated) {
      if (recent.size === 128) recent.delete(recent.values().next().value);
      recent.add(key);
    }
    if (pending.size >= 128) {
      const oldest = pending.keys().next().value;
      pending.get(oldest)?.op.edge("discard", { outcome: "failed", reason: "overflow" });
      pending.delete(oldest);
    }
    if (repeated || pending.has(key)) {
      pending.get(key)?.op.edge("discard", { outcome: "failed", reason: "missing-identity" });
      op.edge("discard", { outcome: "failed", reason: "missing-identity" });
      pending.set(key, null);
    } else {
      pending.set(key, { op, coord, startedAt, frag, part, parser, flush,
        instance: parser.instanceNo, epoch: parserEpochs.get(parser) });
    }
  };
  const parseEntry = (parser, meta) => {
    if (!meta) return;
    const pending = transmuxes.get(parser);
    const key = anchorKey(meta), active = pending?.get(key);
    if (active && active.instance === parser.instanceNo && active.epoch === parserEpochs.get(parser)) {
      return { active, pending, key };
    }
  };
  const finishParse = (active, fields) => active.op.edge("end", { startedAt: active.startedAt, endedAt: trace.now(),
    ...fields }, "parse-result");
  const hooks = {
    playlistInstalled(controller, level, details, payload, main) {
      const native = currentPlaylist();
      if (installedPlaylist?.controller === controller && installedPlaylist.level === level &&
          !sameInstallation(native, installedPlaylist)) installedPlaylist = undefined;
      if (!native || native.controller !== controller || native.level !== level || native.details !== details ||
          native.main !== main || controller.levelLastLoaded !== level || payload?.details !== details ||
          payload.track !== native.selected || payload.id !== native.index || payload.groupId !== native.selected.groupId ||
          !payload.stats || typeof payload.stats !== "object") return;
      const selection = selections.get("alt-audio")?.id;
      if (selection) installedPlaylist = { ...native, payload, selection };
    },
    playlistRead(controller, level, details, index) {
      const native = currentPlaylist();
      if (native?.controller !== controller || native.level !== level || native.details !== details || native.index !== index) return;
      readInventory();
    },
    selection(stream, index, value) {
      select(stream, index, value);
      readInventory();
    },
    init(data) { initializations.add(data); },
    hold(_controller, data) {
      if (waiting.has(data)) return;
      const loaded = body(data.frag, data.part);
      if (!loaded?.edge || !sameScope(loaded.operation.captured, trace.capture())) return;
      const op = trace.op("AudioClock", "missing-picture-clock", loaded.operation.captured, loaded.coords);
      const edge = op?.edge("block", { reason: "clock-pending", predecessor: reference(loaded.edge) });
      if (edge) {
        waiting.set(data, { op });
        cut(op, "page-blocked", loaded.coords);
      }
    },
    mainClock(controller, frag, part, meta, anchor) {
      const result = chunks.get(meta);
      if (result?.result && result.frag === frag && (result.part ?? null) === (part ?? null) &&
          result.parser === controller.transmuxer && anchor && typeof anchor === "object") {
        let aliases = parserTracks.get(result.parser);
        if (!aliases) parserTracks.set(result.parser, aliases = new Map());
        if (ordinal(anchor.trackId) === undefined) return;
        if (!aliases.has(anchor.trackId)) aliases.set(anchor.trackId, deliveryId());
        mainClocks.set(anchor, { ...result, track: aliases.get(anchor.trackId) });
      }
    },
    available(controller, frag, anchor) {
      if (!anchor || typeof anchor !== "object") return;
      const current = trace.capture();
      const main = mainClocks.get(anchor);
      const exact = main && sameScope(main.op.captured, current) && currentSelection(main.coord);
      const coords = exact ? { ...main.coord, track: main.track } : { player, stream: "main", ...fragmentCoordinates(frag) };
      const op = trace.op("AudioClock", "clock-available", current, coords);
      const edge = op?.edge(exact ? "ready" : "observe", exact
        ? { predecessor: reference(main.result) } : { reason: "missing-predecessor" });
      if (edge) clocks.set(anchor, { edge, captured: current, controller, main });
    },
    consume(controller, data, anchor) {
      const blocked = waiting.get(data);
      if (!blocked) return;
      waiting.delete(data);
      consumeClock(clocks.get(anchor), controller, data.frag, data.part, blocked);
    },
    abandon(data) {
      const blocked = waiting.get(data);
      if (blocked) {
        waiting.delete(data);
        blocked.op.edge("discard", { outcome: "cancelled", reason: "clock-mismatch" });
      }
    },
    retainedInit(frag, map) {
      const loaded = body(map);
      if (!loaded?.edge || !sameScope(loaded.operation.captured, trace.capture())) return;
      const op = trace.op(loaded.coords.stream === "alt-audio" ? "B6.a.i" : "B6.v", "page-retained", undefined, loaded.coords);
      op?.edge("end", { initMode: "page-retained", outcome: "success", reason: "retained-page", sizeBytes: map.data.byteLength,
        predecessor: reference(loaded.edge) });
    },
    parse(parser, frag, part, meta, anchor) {
      startParse(parser, frag, part, meta, anchor, false);
    },
    flush(parser, meta) {
      const { frag, part } = parser;
      if (frag?.level === meta.level && frag.sn === meta.sn && (part?.index ?? -1) === meta.part) {
        startParse(parser, frag, part, meta, undefined, true);
      } else {
        trace.op(parser.id === "audio" ? "B8.a" : "B8.v", "parse-bound", undefined, { player })
          ?.edge("observe", { reason: "missing-identity" });
      }
    },
    resetParser(parser) {
      for (const previous of transmuxes.get(parser)?.values() ?? []) {
        if (previous && !previous.result) previous.op.edge("discard", { outcome: "superseded", reason: "restart" }, "parse-result");
      }
      transmuxes.delete(parser);
      priorChunks.delete(parser);
      parserTracks.delete(parser);
      parserEpochs.set(parser, (parserEpochs.get(parser) ?? 0) + 1);
    },
    parseFailed(parser, meta) {
      const entry = parseEntry(parser, meta);
      if (!entry) return;
      entry.pending.delete(entry.key);
      finishParse(entry.active, { outcome: "failed", reason: "failed" });
    },
    flushed(parser, meta) {
      const entry = parseEntry(parser, meta);
      if (!entry?.active.flush) return;
      entry.pending.delete(entry.key);
      if (!entry.active.result) finishParse(entry.active, { outcome: "no-change", reason: "no-output" });
    },
    parsed(parser, meta, output) {
      const entry = parseEntry(parser, meta);
      if (!entry) return;
      const { active, pending, key } = entry;
      const { op, coord } = active;
      if (!active.flush) pending.delete(key);
      if (!sameScope(op.captured, trace.capture()) || !currentSelection(coord)) {
        op.edge("discard", { outcome: "superseded", reason: "stale" }, "parse-result");
        pending.delete(key);
        return;
      }
      if (!output || !["audio", "video", "initSegment", "text", "id3"].some(track => output[track])) {
        if (!active.flush) finishParse(active, { outcome: "no-change", reason: "no-output" });
        return;
      }
      if (!active.result) {
        active.result = finishParse(active, { outcome: "success" });
        if (active.result) cut(op, "parsed", coord);
      }
      chunks.set(meta, active);
    },
    created(type, native, id) { addBuffer(type, native, "created", id === "audio" ? "alt-audio" : "main"); },
    attached(type, native, id) { addBuffer(type, native, "attached", id === "audio" ? "alt-audio" : "main"); },
    retired: retire,
    queue(nativeOp, data, videoBlocked, hasEarlier, pendingSetup) {
      observedAppends.add(data);
      const { frag, part, type, chunkMeta } = data;
      const parsed = chunks.get(chunkMeta);
      const loaded = body(frag, part);
      const init = initializations.has(data) || frag.sn === "initSegment";
      const coordinated = (init ? loaded?.coords : parsed?.coord) ?? loaded?.coords;
      const picture = activeLane(frag) === "main" ? picturePresentation() : null;
      const presentation = picture?.level === frag.level ? picture : null;
      const presentedOnly = !coordinated && !!presentation;
      const coords = { ...(coordinated ?? coordinates(frag, part, activeLane(frag), presentation)),
        chunk: parsed?.coord.chunk ?? deliveryId(), trackType: type };
      const selection = { coords, presentation, presentedOnly };
      const current = trace.capture();
      const previous = (init ? loaded?.operation : parsed?.op) ?? loaded?.operation;
      if (previous && !sameScope(previous.captured, current) || !currentAppendSelection(selection)) return;
      const op = trace.op(`B${init ? "10" : "12"}.${byAudio(type)}`, init ? "append-init" : "append-media", current, coords);
      if (!op) return;
      const prerequisite = parsed?.result ?? loaded?.edge;
      const queued = op.edge("queue", { sizeBytes: data.data.byteLength,
        ...(prerequisite ? { predecessor: reference(prerequisite) } : { reason: "missing-predecessor" }) });
      const buffer = currentBuffers.get(type);
      const reason = videoBlocked ? "video-append" : pendingSetup || !buffer ? "buffer-pending"
        : hasEarlier ? "preceding-append" : null;
      if (reason) op.edge("block", { reason });
      appendOps.set(nativeOp, { op, ...selection, init, attempt: -1, queued });
      if (queued) cut(op, "append-queued", coords);
    },
    execute(nativeOp, type, native) {
      const entry = appendOps.get(nativeOp), buffer = currentBuffers.get(type);
      if (!entry || !buffer || buffer.native !== native) return;
      const { op, queued } = entry;
      if (!sameScope(op.captured, trace.capture()) || !currentAppendSelection(entry)) {
        op.edge("discard", { outcome: "superseded", reason: "stale", buffer: buffer.id });
        appendOps.delete(nativeOp);
        return;
      }
      entry.attempt++;
      entry.buffer = buffer;
      entry.failed = false;
      const { selection, item, stream } = entry.coords;
      const bind = (trackType, logicalStream, predecessor) => {
        const coords = { player, selection, item, trackType, stream: logicalStream,
          track: trackAlias(buffer, selection, trackType), buffer: buffer.id };
        const attach = trace.op("B9", "buffer-attached", op.captured, coords);
        const edge = attach?.edge("end", { outcome: "success", ...(predecessor ? { predecessor: reference(predecessor) } : {}) });
        if (edge) return { op: attach, edge, coords };
      };
      const physical = bind(type, stream, buffer.edge);
      const relations = physical ? [physical] : [];
      if (physical && type === "audiovideo") {
        // This one native A/V buffer binds both logical tracks. The item,
        // physical lifetime and transfer are shared, never split or charged again.
        for (const type of ["video", "audio"]) {
          const logical = bind(type, "muxed", physical.edge);
          if (logical) relations.push(logical);
        }
      }
      entry.relations = relations;
      entry.track = physical?.coords.track;
      if (type === "audiovideo") readInventory();
      const fields = { buffer: buffer.id, attempt: entry.attempt,
        ...(entry.track ? { track: entry.track } : {}) };
      const wake = op.edge("release", { ...fields, ...(queued ? { predecessor: reference(queued) } : {}) });
      op.edge("dispatch", { ...fields, ...(wake ? { predecessor: reference(wake) } : {}) });
    },
    error(nativeOp, quota) {
      const entry = appendOps.get(nativeOp);
      if (!entry || entry.failed) return;
      const { op, attempt, buffer } = entry;
      entry.failed = true;
      const reason = quota ? "quota-retry" : "append-error";
      op.edge("end", { outcome: "failed", reason,
        ...(buffer ? { buffer: buffer.id, attempt } : {}) });
      if (quota && buffer) entry.queued = op.edge("queue", { reason, attempt: attempt + 1, buffer: buffer.id });
    },
    remove(nativeOp, type, native) {
      const buffer = currentBuffers.get(type);
      if (!nativeOp || !buffer || buffer.native !== native) return;
      const relation = membership.get(native)?.relations[0];
      const { item: _item, stream: _stream, ...physical } = relation?.coords ?? buffer.coords;
      const coords = { ...physical, buffer: buffer.id };
      const op = trace.op(type === "audio" ? "B12.a" : "B12.v", "append-flush", undefined, coords);
      if (op) {
        op.edge("dispatch", { attempt: 0 });
        appendOps.set(nativeOp, { op, coords, buffer, attempt: 0, flush: true });
      }
    },
    ack(nativeOp) {
      const entry = appendOps.get(nativeOp);
      if (!entry || !entry.buffer || entry.failed) return;
      const { op, coords, attempt, buffer } = entry;
      appendOps.delete(nativeOp);
      if (currentBuffers.get(buffer.type) !== buffer || !sameScope(op.captured, trace.capture()) || !entry.flush && !currentAppendSelection(entry)) {
        op.edge("discard", { outcome: "superseded", reason: "stale", buffer: buffer.id, attempt });
        return;
      }
      const track = entry.track ?? coords.track;
      const edge = op.edge("ack", { outcome: "success", buffer: buffer.id, attempt, ...(track ? { track } : {}) });
      const { player, selection, item, chunk, trackType } = coords;
      if (entry.flush) {
        if (edge && !sample(buffer, op, { player, selection, trackType, ...(track ? { track } : {}) }, "removed", attempt)) {
          op.edge("observe", { buffer: buffer.id, attempt, reason: "missing-bound" });
        }
        return;
      }
      if (edge && sample(buffer, op, { player, selection, item, chunk, trackType, ...(track ? { track } : {}) }, "ack", attempt)) {
        if (entry.relations?.length && !entry.init) {
          membership.set(buffer.native, { entry, relations: entry.relations });
        }
        if (!entry.init) readInventory();
        cut(op, "buffer-observed", coords);
      } else op.edge("observe", { buffer: buffer.id, attempt, reason: "missing-bound" });
    }
  };

  const retain = targetPosition => {
    const current = trace.capture();
    if (!current || retired || lastRetention?.targetPosition === targetPosition && sameScope(lastRetention.current, current)) return;
    const knownTarget = Number.isFinite(targetPosition) && targetPosition >= 0;
    if (knownTarget) lastRetention = { current, targetPosition };
    for (const buffer of currentBuffers.values()) {
      const proof = membership.get(buffer.native);
      if (!proof || !currentAppendSelection(proof.entry)) continue;
      for (const { coords, edge: earlier } of proof.relations) {
        const op = trace.op("B9", "buffer-attached", current, coords);
        if (!op) continue;
        const edge = op.edge("end", { outcome: "success", reason: "retained-page", predecessor: reference(earlier) });
        if (!edge) continue;
        const { player, selection, item, track, trackType } = coords;
        const ranges = sample(buffer, op, { player, selection, item, track, trackType }, "retained", undefined,
          knownTarget ? targetPosition : undefined);
        if (!ranges || !knownTarget) op.edge("observe", { reason: "missing-bound" });
        else if (ranges.some(([start, end]) => targetPosition >= start && targetPosition < end)) {
          readInventory();
          cut(op, "buffer-observed", coords);
        }
      }
    }
  };
  const seeked = () => observeDelivery(() => retain(media?.currentTime));
  const detachMedia = () => {
    media?.removeEventListener("seeked", seeked);
    media = null;
  };

  return {
    player,
    selection: applied,
    audioSwitched(data) {
      const track = hls?.audioTracks?.[data?.id];
      // The pinned event carries the group of the track that switched, not
      // necessarily the owner of that numeric slot when it is delivered.
      if (!track || data.id !== hls.audioTrack || data.id !== track.id || data.groupId !== track.groupId) return;
      return applied("alt-audio", data.id);
    },
    retain,
    load(context, audio, retryOf) {
      const stream = audio ? "alt-audio" : "main";
      if (context.frag) return coordinates(context.frag, context.part, stream);
      const selection = selections.get(stream)?.id ?? getSelection(stream, context.level ?? context.id ?? null);
      const item = retryOf?.player === player && retryOf.selection === selection ? retryOf.item : deliveryId();
      return { player, selection, stream, item };
    },
    accept(context, stats, operation, edge, coords) {
      const source = context.part || context.frag;
      if (source) {
        accepted.set(source, { operation, edge, coords });
        if (coords.stream === "main" && context.frag?.sn !== "initSegment" && currentSelection(coords) &&
            sameScope(operation.captured, trace.capture())) {
          mainInput = { frag: context.frag, part: context.part ?? null };
        }
      } else {
        const prior = playlists.get(stats);
        if (prior && prior.edge !== edge) playlists.set(stats, { disputed: true });
        else if (!prior) playlists.set(stats, { operation, edge, coords, context, type: context.type,
          track: context.levelOrTrack, index: context.id, group: context.groupId });
      }
    },
    attach(instance, events) {
      hls = instance;
      // The third-party code can only call this read-only observation port.
      // Never let an observer exception change the library's error handling.
      hls.__ttvDelivery = (name, ...args) => {
        if (!retired) {
          try { hooks[name]?.(...args); } catch {
            // silent-ok: lack of this owner evidence stays a gap in replay.
          }
        }
      };
      const on = (name, listener) => {
        if (events[name]) hls.on(events[name], (_event, data) => observeDelivery(() => listener(data)));
      };
      for (const name of ["MANIFEST_LOADED", "LEVEL_LOADED", "AUDIO_TRACK_LOADED"]) on(name, data => {
        const load = playlists.get(data?.stats);
        if (!load?.edge) return;
        const { start, end } = data.stats.parsing ?? {};
        const observedInterval = Number.isFinite(start) && start > 0 && Number.isFinite(end) && end >= start && end <= trace.now();
        const edge = load.operation.edge("end", { outcome: "success", predecessor: reference(load.edge),
          ...(observedInterval ? { startedAt: start, endedAt: end } : { reason: "native-internals" }) }, "parse-playlist");
        if (name !== "AUDIO_TRACK_LOADED" || !edge || !data.details || typeof data.details !== "object") return;
        const before = parsedPlaylists.get(data.details);
        if (before) {
          if (before.payload !== data || before.stats !== data.stats || before.load !== load) parsedPlaylists.set(data.details, { disputed: true });
          return;
        }
        if (load.type === "audioTrack" && load.context === data.context && load.track === data.track && load.index === data.id &&
            load.group === data.groupId && load.edge.outcome === "success" && load.edge.row === "B6.a.p" &&
            load.edge.kind === "body-validated" && load.edge.phase === "end" && edge.row === "B6.a.p" &&
            edge.op === load.edge.op && edge.incarnation === load.edge.incarnation && edge.sequence > load.edge.sequence) parsedPlaylists.set(data.details, { payload: data, stats: data.stats, track: data.track, load, edge });
      });
      on("LEVEL_LOADED", () => {
        if (installedPlaylist && !sameInstallation(currentPlaylist(), installedPlaylist)) installedPlaylist = undefined;
      });
      on("MANIFEST_LOADING", () => { installedPlaylist = undefined; });
      on("AUDIO_TRACKS_UPDATED", () => { installedPlaylist = undefined; });
      on("MANIFEST_PARSED", readInventory);
      on("AUDIO_TRACK_SWITCHING", data => {
        const track = hls.audioTracks?.[data?.id];
        if (track && track.groupId === data.groupId) select("alt-audio", data.id, track);
        readInventory();
      });
      on("LEVEL_SWITCHING", data => {
        select("main", data?.level, hls.levels?.[data?.level]);
        readInventory();
      });
      on("LEVEL_SWITCHED", () => {
        picturePresentation();
        readInventory();
      });
      on("MEDIA_ATTACHED", data => {
        detachMedia();
        media = data?.media;
        media?.addEventListener("seeked", seeked);
      });
      on("BUFFER_CODECS", data => {
        const count = tracks.filter(type => data?.[type]).length;
        if (count) trace.op("B9", "codec-announced", undefined, { player })?.edge("observe", { codecTrackCount: count });
      });
      on("BUFFER_APPENDING", data => {
        if (observedAppends.has(data)) return;
        const { frag, part, type } = data ?? {};
        if (!frag || !tracks.includes(type)) return;
        const init = frag.sn === "initSegment";
        const coords = { ...coordinates(frag, part), trackType: type };
        if (!init) trace.op(`B8.${byAudio(type)}`, "parse-bound", undefined, coords)
          ?.edge("observe", { reason: "native-internals" });
        trace.op(`B${init ? "10" : "12"}.${byAudio(type)}`, init ? "append-init" : "append-media",
          undefined, coords)?.edge("observe", { reason: "native-internals" });
      });
      on("MEDIA_DETACHING", () => {
        installedPlaylist = undefined;
        detachMedia();
        for (const [type, buffer] of currentBuffers) retire(type, buffer.native);
      });
      on("DESTROYING", () => {
        installedPlaylist = undefined;
        detachMedia();
        for (const [type, buffer] of currentBuffers) retire(type, buffer.native);
        retired = true;
      });
    }
  };
}
