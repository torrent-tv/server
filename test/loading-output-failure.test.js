import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import { PlaybackTasks } from "../public/domain/playback-tasks.js";
import { WaitTrace, waitTrace } from "../public/domain/wait-trace.js";
import { waitForMediaReady } from "../public/domain/media-ready.js";
import { describeFailure, VIEWER_FAILURE_MESSAGES, viewerError } from "../public/domain/viewer-failure.js";

// When the proxy answers that an output cannot be made while the page is still
// preparing playback, the viewer is told so at that answer, naming the file
// (torrent-tv/meta#504, AC-4).
//
// The production methods run without a browser, transport or media player. The
// harness declares the private members the methods use; a private member or
// method the source adds later is found by name and added here, so the harness
// does not decide how the page keeps its state.
const source = readFileSync(new URL("../public/components/loading/loading.js", import.meta.url), "utf8");
function method(name) {
  const header = new RegExp(`^  (?:async )?${name}\\(`, "m").exec(source);
  if (!header) return null;
  const start = header.index;
  return source.slice(start, source.indexOf("\n  }", start) + 4);
}
const messagesStart = source.indexOf("static MESSAGES = ") + "static MESSAGES = ".length;
const MESSAGES = new Function(`return (${source.slice(messagesStart, source.indexOf("\n  };", messagesStart) + 4)});`)();

const SOURCE_METHODS = ["#runPlaybackTask", "#beginPlaybackAttempt", "#resetSourceState", "#failWith", "#failPlayback",
  "#isAbortError", "#assertTranscodeProgress", "#startTranscodeProgressPoll", "#onPlayerUnrecoverable", "#waitForStart",
  "#throwIfCancelled", "#moveToAnotherProxy"];

const HARNESS_FIELDS = `
    #playbackEpoch = 0;
    #playbackTasks = new PlaybackTasks();
    #cancelRequested = false;
    #openingFileIndex = null; #browserBufferLimitSeconds; #hasPlayedOnce;
    #qualityPreparation; #audioPreparation;
    #audioMetadataRefreshSeq = 0;
    #activeFileIndex = -1; #activeSourceKey; #resumeState; #selectedAudioTrackIndex; #rememberedAudio;
    #playingHeight; #sourceVideoWidth; #sourceVideoHeight; #audioTracks; #audioRequired;
    #isProcessing = false; #playbackLive = false; #videoElement = null;
    #waitingModel = { reset() {} };
    #refusedProxiesForThisOpen = new Set();
    #hlsPlayer = { clear() {} };
    #closeViewing() {}
    #subtitlePlayback = { clear() {}, reset() {}, startSelection() {} };
    #progressPollFailing = false;
    #anotherProxyMayServe = true;
    // The move to another proxy runs as in the source. Only its edges are fakes:
    // the pool's answer (poolAnswer), the connection (#proxy) and the page's
    // restriction of the next transport to the proxies found.
    #proxy = { proxyId: "refuser" };
    #mediaInfoForOffer = null;
    #debug() {}
    #canRebuildAtPosition() { return true; }
    async #proxiesThatCanServe() { this.reached.push("move"); return await this.poolAnswer(); }
    #restrictProxiesToPool(proxyIds) { this.reopenedOn = proxyIds; this.#proxy = null; }
    poolAnswer = async () => [];
    reopenedOn = null;
    #lastProgressEstimateTraceKey = null;
    #session;
    #logEvt(line) { logged.push(line); }
    #clearBuffering() {}
    #renderTranscodeProgress(progress) { this.#assertTranscodeProgress(progress); }
    #firstSegmentReady = false;
    reached = [];
    // A refusal (no-capacity) that the first segment's wait throws once.
    refuseStart = null;
    // Called at the moment the first segment's wait is aborted.
    onFirstSegmentAbort = null;
    // Phase 1 of the start's wait: waits until the media is ready, which never
    // happens here, so only an abort or a failure ends it.
    async #ensureVideoReady({ signal }) {
      this.reached.push("first segment");
      if (this.refuseStart) { const refusal = this.refuseStart; this.refuseStart = null; throw refusal; }
      if (this.#firstSegmentReady) return;
      signal.addEventListener("abort", () => this.onFirstSegmentAbort?.(), { once: true });
      await waitForMediaReady(Object.assign(new EventTarget(), { readyState: 0, error: null }), { signal });
    }
    // Phase 2 of the start's wait. The real pre-buffer loop ends at the page's
    // cancel check (the epoch, the viewer's cancel and the answer that the output
    // cannot be made), at a media error, at a progress read that fails or is
    // refused (no-capacity) when another proxy may serve, at a readiness verdict
    // "fail" and at the release. It is a stand-in here because the real one reads
    // the page's buffer and the proxy's readiness; this one ends only at the
    // cancel check, which the real loop makes at each turn. (Private names are not
    // written in this block: the harness reads them as declared here.)
    async #waitForPrebuffer(_videoElement, epoch) {
      this.reached.push("pre-buffer");
      while (true) {
        this.#throwIfCancelled(epoch);
        await new Promise(resolve => setImmediate(resolve));
      }
    }
    constructor(session) { this.#session = session; }
    // The preparing flow as #playVideoFile leaves it: the file is the one being
    // opened and the real wait for the output's start runs. The moment the
    // player can report in:
    // - by default the first segment's production (phase 1 of the start's wait);
    // - prebuffering: phase 1 is over and the pre-buffer runs;
    // - gate: the gap before the start's wait, which begins when the promise
    //   resolves (the manifest is in the player, nothing awaits the output yet).
    preparing(fileIndex, { prebuffering = false, gate = null } = {}) {
      return this.#runPlaybackTask(async () => {
        this.#resetSourceState();
        this.#isProcessing = true;
        this.#openingFileIndex = fileIndex;
        this.#activeFileIndex = fileIndex;
        this.#firstSegmentReady = prebuffering;
        // Captured when the attempt starts, as the page does for its player.
        const epoch = this.#playbackEpoch;
        if (gate) {
          this.reached.push("gap");
          await gate;
        }
        await this.#waitForStart(epoch);
      });
    }
    // The opening and the start's wait as #playVideoFile runs them, with the move
    // to another proxy that follows a refusal (no-capacity) of either: at the
    // "opening" or at the "start" of the output.
    moving(fileIndex, { refusedAt }) {
      return this.#runPlaybackTask(async () => {
        this.#resetSourceState();
        this.#isProcessing = true;
        this.#openingFileIndex = fileIndex;
        this.#activeFileIndex = fileIndex;
        const epoch = this.#playbackEpoch;
        const refusal = Object.assign(new Error("no capacity"), { outcome: "no-capacity", reason: "no capacity", figures: null });
        if (refusedAt === "opening") {
          await this.#moveToAnotherProxy(refusal);
          this.#throwIfCancelled(epoch);
          return;
        }
        this.refuseStart = refusal;
        try {
          await this.#waitForStart(epoch);
        } catch (error) {
          if (error?.outcome !== "no-capacity") throw error;
          const result = await this.#moveToAnotherProxy(error);
          this.#throwIfCancelled(epoch);
          if (result === "moved") { this.#hlsPlayer.clear(); return; }
          await this.#waitForStart(epoch);
        }
      });
    }
    // The state once playback has started.
    playing(fileIndex) {
      this.#isProcessing = false;
      this.#openingFileIndex = null;
      this.#activeFileIndex = fileIndex;
      this.#playbackLive = true;
    }
    playerCannotContinue(details, ...rest) { this.#onPlayerUnrecoverable(details, this.#playbackEpoch, ...rest); }
    // A player of an attempt that was replaced: it reports with its own epoch.
    stalePlayerCannotContinue(details, ...rest) { this.#onPlayerUnrecoverable(details, this.#playbackEpoch - 1, ...rest); }
    cancel() { this.#cancelRequested = true; this.#session.abortController.abort(); }
`;

function classSource() {
  const declared = new Set(HARNESS_FIELDS.match(/(?<![\w.])#\w+/g));
  const included = new Map();
  const queue = [...SOURCE_METHODS];
  const fields = [];
  while (queue.length > 0) {
    const name = queue.shift();
    if (included.has(name) || declared.has(name)) continue;
    const text = method(name);
    if (text === null) { fields.push(name); declared.add(name); continue; }
    included.set(name, text);
    for (const [, ref] of text.matchAll(/this\.(#\w+)/g)) queue.push(ref);
  }
  for (const name of SOURCE_METHODS) declared.add(name);
  return `return class {
    ${HARNESS_FIELDS}
    ${fields.map(name => `${name};`).join("\n")}
    ${[...included.values()].join("\n")}
  }`;
}

const create = new Function("PlaybackTasks", "document", "CustomEvent", "LOADING_EVENTS", "PLAYER_EVENTS",
  "waitForMediaReady", "describeFailure", "lastProxyRefusal", "logged", "waitTrace", "Loading", "viewerError",
  "HTMLVideoElement", "readUrlState", "location", "SeekRefusedError", classSource());

const FILES = [
  { index: 0, name: "Trailer.mkv" },
  { index: 1, name: "Your A Mother Fuck3r.mov" },
  { index: 2, name: "" }
];

function loading({ progress = () => new Promise(() => {}), files = FILES, trace = waitTrace } = {}) {
  const events = [];
  const logged = [];
  const session = {
    abortController: new AbortController(),
    abortPendingRequests() {},
    releaseActiveTranscodeSessions() {},
    fetchActiveTranscodeProgress: progress,
    current: { files }
  };
  class Video {}
  const Component = create(PlaybackTasks, { dispatchEvent: event => { events.push(event); } }, CustomEvent,
    { PLAYBACK_FAILED: "failed" }, {}, waitForMediaReady, describeFailure, () => "", logged, trace,
    { MESSAGES }, viewerError, Video, () => ({ currentTime: 0 }), { search: "" }, class extends Error {});
  const component = new Component(session);
  const failures = () => events.filter(event => event.type === "failed").map(event => event.detail);
  return { component, failures, logged };
}

// One turn of the event loop: everything already resolved has run. It is the
// moment "at that answer", not a wait for a time to pass.
const settle = () => new Promise(resolve => setImmediate(resolve));

const TERMINAL = { outputTerminal: true };

test("a terminal fatal while preparing tells the viewer at once, naming the file",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading();
    const flow = component.preparing(1);
    try {
      await settle();
      assert.deepEqual(failures(), []);
      component.playerCannotContinue("fragLoadError", TERMINAL);
      await settle();
      assert.equal(failures().length, 1, "the viewer was shown nothing at the proxy's answer");
      assert.ok(failures()[0].description.includes("Your A Mother Fuck3r.mov"), failures()[0].description);
      assert.equal(failures()[0].canRetry, false);
    } finally {
      component.cancel();
      await flow;
    }
  });

test("a terminal fatal does not show the player's technical reason to the viewer",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading();
    const flow = component.preparing(1);
    try {
      await settle();
      component.playerCannotContinue("fragLoadError", TERMINAL);
      await settle();
      assert.equal(failures().length, 1, "the viewer was shown nothing at the proxy's answer");
      assert.ok(!failures()[0].description.includes("fragLoadError"), failures()[0].description);
    } finally {
      component.cancel();
      await flow;
    }
  });

test("a terminal fatal keeps the player's reason in the log",
  { timeout: 5000 }, async () => {
    const { component, failures, logged } = loading();
    const flow = component.preparing(1);
    try {
      await settle();
      component.playerCannotContinue("fragLoadError", TERMINAL);
      await settle();
      assert.equal(failures().length, 1, "the viewer was shown nothing at the proxy's answer");
      assert.ok(logged.some(line => line.includes("fragLoadError")), logged.join(" | "));
    } finally {
      component.cancel();
      await flow;
    }
  });

test("a terminal fatal for a file whose name is not known keeps the general message",
  { timeout: 5000 }, async () => {
    for (const [fileIndex, files] of [[7, FILES], [2, FILES]]) {
      const { component, failures } = loading({ files });
      const flow = component.preparing(fileIndex);
      try {
        await settle();
        component.playerCannotContinue("fragLoadError", TERMINAL);
        await settle();
        assert.deepEqual(failures(), [{ description: VIEWER_FAILURE_MESSAGES.final, canRetry: false }],
          `file index ${fileIndex}`);
      } finally {
        component.cancel();
        await flow;
      }
    }
  });

test("a file name with markup is shown as the text it is, not as markup",
  { timeout: 5000 }, async () => {
    // The error dialog writes the description with textContent, so the name
    // must reach it unchanged: an entity-escaped name would show as "&lt;".
    const name = "<img src=x onerror=alert(1)> & \"film\".mov";
    const { component, failures } = loading({ files: [{ index: 0, name }] });
    const flow = component.preparing(0);
    try {
      await settle();
      component.playerCannotContinue("fragLoadError", TERMINAL);
      await settle();
      assert.equal(failures().length, 1, "the viewer was shown nothing at the proxy's answer");
      assert.ok(failures()[0].description.includes(name), failures()[0].description);
    } finally {
      component.cancel();
      await flow;
    }
  });

test("a fatal the proxy says can be retried keeps today's behaviour while preparing: the flow reports, not the handler",
  { timeout: 5000 }, async () => {
    const { component, failures, logged } = loading();
    const flow = component.preparing(1);
    try {
      await settle();
      component.playerCannotContinue("fragLoadError", { outputTerminal: false });
      component.playerCannotContinue("fragLoadError");
      await settle();
      assert.deepEqual(failures(), []);
      assert.ok(logged.some(line => line.includes("the loading flow will report it")), logged.join(" | "));
    } finally {
      component.cancel();
      await flow;
    }
  });

test("a terminal fatal after playback started is not turned into a preparation failure",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading();
    component.playing(1);
    component.playerCannotContinue("fragLoadError", TERMINAL);
    assert.deepEqual(failures(), [{ description: MESSAGES.playerCannotContinue, canRetry: true }]);
  });

// The moments of the preparing flow, after the first segment's production, in
// which the player can report a fatal error. The first of them (the first
// segment's production) is the default of `preparing`.
const LATER_PHASES = ["gap", "pre-buffer"];

// Starts the flow in `phase` and returns once it is there. `release` lets the
// flow leave the gap; it does nothing in the other phases.
async function preparingIn(phase, component, fileIndex) {
  let release = () => {};
  const gate = phase === "gap" ? new Promise(resolve => { release = resolve; }) : null;
  const flow = component.preparing(fileIndex, { prebuffering: phase === "pre-buffer", gate });
  await settle();
  assert.ok(component.reached.includes(phase), `the flow did not reach the ${phase}: ${component.reached}`);
  return { flow, release };
}

// Whether the flow has ended once everything already resolved has run.
async function endedAfterOneTurn(flow) {
  let ended = false;
  flow.then(() => { ended = true; });
  await settle();
  return ended;
}

for (const phase of LATER_PHASES) {
  test(`a terminal fatal in the ${phase} tells the viewer at once, naming the file`,
    { timeout: 5000 }, async () => {
      const { component, failures } = loading();
      const { flow, release } = await preparingIn(phase, component, 1);
      try {
        component.playerCannotContinue("fragLoadError", TERMINAL);
        await settle();
        assert.equal(failures().length, 1, "the viewer was shown nothing at the proxy's answer");
        assert.ok(failures()[0].description.includes("Your A Mother Fuck3r.mov"), failures()[0].description);
        assert.equal(failures()[0].canRetry, false);
      } finally {
        release();
        component.cancel();
        await flow;
      }
      assert.equal(failures().length, 1, "the viewer was told more than once");
    });

  test(`a terminal fatal in the ${phase} shows the viewer no technical reason and keeps it in the log`,
    { timeout: 5000 }, async () => {
      const { component, failures, logged } = loading();
      const { flow, release } = await preparingIn(phase, component, 1);
      try {
        component.playerCannotContinue("fragLoadError", TERMINAL);
        await settle();
        assert.equal(failures().length, 1, "the viewer was shown nothing at the proxy's answer");
        assert.ok(!failures()[0].description.includes("fragLoadError"), failures()[0].description);
        assert.ok(logged.some(line => line.includes("fragLoadError")), logged.join(" | "));
      } finally {
        release();
        component.cancel();
        await flow;
      }
    });

  test(`a fatal the proxy says can be retried in the ${phase} is left to the loading flow`,
    { timeout: 5000 }, async () => {
      const { component, failures, logged } = loading();
      const { flow, release } = await preparingIn(phase, component, 1);
      try {
        component.playerCannotContinue("fragLoadError", { outputTerminal: false });
        component.playerCannotContinue("fragLoadError");
        await settle();
        release();
        await settle();
        assert.deepEqual(failures(), []);
        assert.ok(logged.some(line => line.includes("the loading flow will report it")), logged.join(" | "));
        assert.equal(await endedAfterOneTurn(flow), false, "the flow was ended by a fatal that can be retried");
      } finally {
        component.cancel();
        await flow;
      }
    });
}

test("a terminal fatal in the gap ends the loading flow at that answer, not when it is cancelled",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading();
    const { flow, release } = await preparingIn("gap", component, 1);
    try {
      component.playerCannotContinue("fragLoadError", TERMINAL);
      await settle();
      assert.equal(failures().length, 1, "the viewer was shown nothing at the proxy's answer");
      release();
      assert.equal(await endedAfterOneTurn(flow), true,
        "the flow waits for the output the viewer was told cannot be made");
      assert.equal(failures().length, 1, "the viewer was told more than once");
    } finally {
      release();
      component.cancel();
      await flow;
    }
  });

// The player of an attempt that was replaced reports with its own epoch. Its
// fault must not end the attempt that is live (the epoch guard of `#failPlayback`,
// which the failure path applied before it ended a running preparation itself).
test("a terminal fatal of a replaced attempt's player in the first segment's production changes nothing",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading();
    const { flow } = await preparingIn("first segment", component, 1);
    try {
      component.stalePlayerCannotContinue("fragLoadError", TERMINAL);
      await settle();
      assert.deepEqual(failures(), [], "a replaced attempt's fatal ended the live preparation");
      assert.equal(await endedAfterOneTurn(flow), false, "a replaced attempt's fatal ended the live flow");
    } finally {
      component.cancel();
      await flow;
    }
  });

for (const phase of LATER_PHASES) {
  test(`a terminal fatal of a replaced attempt's player in the ${phase} changes nothing`,
    { timeout: 5000 }, async () => {
      const { component, failures } = loading();
      const { flow, release } = await preparingIn(phase, component, 1);
      try {
        component.stalePlayerCannotContinue("fragLoadError", TERMINAL);
        await settle();
        release();
        await settle();
        assert.deepEqual(failures(), [], "a replaced attempt's fatal ended the live preparation");
        assert.equal(await endedAfterOneTurn(flow), false, "a replaced attempt's fatal ended the live flow");
      } finally {
        component.cancel();
        await flow;
      }
    });
}

// The viewer is being moved to another proxy after a refusal. The proxy being
// left is not the one the attempt is on: while the move is open its terminal
// answer ends nothing and shows nothing, so a viewer another proxy can serve is
// not told the file cannot be prepared (the viewer must see playback without
// interruption). The player reports a terminal fatal once, so an answer that
// falls into the move's window is held: when the move ends without moving the
// viewer it tells then, when the viewer is moved it is discarded.

// Starts the flow, lets the proxy refuse it and returns once the flow awaits the
// pool's answer, which `answer` gives.
async function movingFrom(refusedAt, component) {
  let answer = () => {};
  component.poolAnswer = () => new Promise(resolve => { answer = resolve; });
  const flow = component.moving(1, { refusedAt });
  await settle();
  assert.ok(component.reached.includes("move"), `the flow did not start the move: ${component.reached}`);
  return { flow, answer: proxyIds => answer(proxyIds) };
}

for (const refusedAt of ["opening", "start"]) {
  test(`a terminal fatal of the proxy being left, in the move after a refusal at the ${refusedAt}, shows nothing and the move goes on to the proxy found`,
    { timeout: 5000 }, async () => {
      const { component, failures } = loading();
      const { flow, answer } = await movingFrom(refusedAt, component);
      try {
        component.playerCannotContinue("fragLoadError", TERMINAL);
        await settle();
        assert.deepEqual(failures(), [], "the viewer was told the file cannot be prepared by the proxy being left");
        answer(["other"]);
        await flow;
        await settle();
        assert.deepEqual(failures(), [], "the viewer was moved, and was told after it");
        assert.deepEqual(component.reopenedOn, ["other"], "the move to the other proxy was ended by the proxy being left");
      } finally {
        answer([]);
        component.cancel();
        await flow;
      }
    });

  test(`one terminal fatal during the move after a refusal at the ${refusedAt}, then no other proxy: the viewer is told once, naming the file`,
    { timeout: 5000 }, async () => {
      const { component, failures } = loading();
      const { flow, answer } = await movingFrom(refusedAt, component);
      try {
        component.playerCannotContinue("fragLoadError", TERMINAL);
        await settle();
        assert.deepEqual(failures(), [], "the viewer was told during the move, by the proxy being left");
        answer([]);
        await settle();
        assert.equal(failures().length, 1, "the proxy's one answer was dropped: the viewer was shown nothing");
        assert.ok(failures()[0].description.includes("Your A Mother Fuck3r.mov"), failures()[0].description);
        assert.equal(failures()[0].canRetry, false);
        assert.equal(await endedAfterOneTurn(flow), true, "the flow waits for an output the viewer was told cannot be made");
        assert.equal(failures().length, 1, "the viewer was told more than once");
      } finally {
        answer([]);
        component.cancel();
        await flow;
      }
    });
}

// A move that a new attempt replaced ends with "moved on" at the pool's answer.
// What it held is not the new attempt's: the new attempt is told only by what its
// own player reports.
async function replacedWhileMoving(component, replacement) {
  const first = await movingFrom("start", component);
  component.playerCannotContinue("fragLoadError", TERMINAL);
  const second = replacement();
  first.answer(["other"]);
  await first.flow;
  await settle();
  return { first, second };
}

test("a terminal answer held in a move that a new attempt replaced is not told when the new attempt's own move finds no other proxy",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading();
    let secondAnswer = () => {};
    let second = null;
    try {
      ({ second } = await replacedWhileMoving(component, () => {
        component.poolAnswer = () => new Promise(resolve => { secondAnswer = resolve; });
        return component.moving(1, { refusedAt: "start" });
      }));
      assert.equal(component.reached.filter(phase => phase === "move").length, 2,
        `the new attempt did not start its move: ${component.reached}`);
      secondAnswer([]);
      await settle();
      assert.equal(component.reached.filter(phase => phase === "first segment").length, 3,
        `the new attempt's wait for the start did not go on: ${component.reached}`);
      assert.deepEqual(failures(), [], "the replaced attempt's held answer was told in the new attempt");
    } finally {
      secondAnswer([]);
      component.cancel();
      await second;
    }
  });

test("a terminal answer held in a move that a new attempt replaced does not hold back the new attempt's own terminal fatal",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading();
    let second = null;
    try {
      ({ second } = await replacedWhileMoving(component, () => component.preparing(0)));
      assert.equal(component.reached.filter(phase => phase === "first segment").length, 2,
        `the new attempt did not reach its first segment: ${component.reached}`);
      component.playerCannotContinue("fragLoadError", TERMINAL);
      await settle();
      assert.equal(failures().length, 1, "the new attempt's terminal fatal was held as if its move were open");
      assert.ok(failures()[0].description.includes("Trailer.mkv"), failures()[0].description);
    } finally {
      component.cancel();
      await second;
    }
  });

test("a terminal fatal after the move found no other proxy tells the viewer: the attempt is then on the proxy that stays",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading();
    const { flow, answer } = await movingFrom("start", component);
    try {
      answer([]);
      await settle();
      assert.equal(component.reached.filter(phase => phase === "first segment").length, 2,
        `the wait for the start did not go on: ${component.reached}`);
      component.playerCannotContinue("fragLoadError", TERMINAL);
      await settle();
      assert.equal(failures().length, 1, "the viewer was shown nothing at the proxy's answer");
      assert.ok(failures()[0].description.includes("Your A Mother Fuck3r.mov"), failures()[0].description);
      assert.equal(failures()[0].canRetry, false);
    } finally {
      component.cancel();
      await flow;
    }
  });

// The viewer is told once. The player reports a terminal fatal once; the other
// way the proxy's failure reaches the page is a failed progress answer, which the
// loading flow reports. When both fall into the first segment's wait, the flow's
// report is the one the viewer sees.
test("a terminal fatal while a failed progress answer is ending the first segment's wait does not tell the viewer twice",
  { timeout: 5000 }, async () => {
    const { component, failures } = loading({ progress: async () => ({ state: "failed", error: "x" }) });
    let fatalsAtTheAbort = 0;
    component.onFirstSegmentAbort = () => {
      fatalsAtTheAbort += 1;
      component.playerCannotContinue("fragLoadError", TERMINAL);
    };
    await component.preparing(1);
    assert.equal(fatalsAtTheAbort, 1, "the fatal was not reported at the abort");
    assert.equal(failures().length, 1, "the viewer was told twice");
    assert.ok(failures()[0].description.includes("Your A Mother Fuck3r.mov"), failures()[0].description);
  });

test("progress state failed while preparing tells the viewer at that answer, naming the file",
  { timeout: 5000 }, async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const answers = [{ state: "preparing" }, { state: "preparing" },
        { state: "failed", error: "Error submitting a packet to the muxer: Not yet implemented in FFmpeg" }];
      const { component, failures } = loading({ progress: async () => answers.shift() });
      const flow = component.preparing(1);
      await settle();
      for (let poll = 1; poll <= 2; poll += 1) {
        assert.deepEqual(failures(), [], `after answer ${poll}`);
        mock.timers.tick(1000);
        await settle();
      }
      await flow;
      assert.equal(failures().length, 1);
      assert.ok(failures()[0].description.includes("Your A Mother Fuck3r.mov"), failures()[0].description);
      assert.equal(failures()[0].canRetry, false);
    } finally { mock.timers.reset(); }
  });

test("progress state failed shows the viewer no ffmpeg text and keeps it in the log",
  { timeout: 5000 }, async () => {
    const error = "Error submitting a packet to the muxer: Not yet implemented in FFmpeg";
    const { component, failures, logged } = loading({ progress: async () => ({ state: "failed", error }) });
    await component.preparing(1);
    assert.equal(failures().length, 1);
    assert.ok(failures()[0].description.includes("Your A Mother Fuck3r.mov"), failures()[0].description);
    assert.ok(!failures()[0].description.includes("FFmpeg"), failures()[0].description);
    assert.ok(logged.some(line => line.includes(error)), logged.join(" | "));
  });

test("progress state failed for a file whose name is not known keeps the general message",
  { timeout: 5000 }, async () => {
    for (const fileIndex of [7, 2]) {
      const { component, failures } = loading({ progress: async () => ({ state: "failed", error: "x" }) });
      await component.preparing(fileIndex);
      assert.deepEqual(failures(), [{ description: VIEWER_FAILURE_MESSAGES.final, canRetry: false }],
        `file index ${fileIndex}`);
    }
  });

// The wait trace records how a wait and the spans inside it ended. When the proxy
// says the output cannot be made the outcome is `output-failed` on the wait and on
// every span the failure ends, never `cancelled`, which is the viewer's own end.
function traced() {
  const events = [];
  const trace = new WaitTrace({ enabled: true, emit: event => events.push(event) });
  trace.begin("torrent-file");
  // How the span `name` ended: the outcome of its end event.
  const spanOutcome = name => events.find(event => event.event === "end" && event.name === name)?.outcome;
  const waitOutcome = () => events.find(event => event.event === "outcome")?.outcome;
  return { trace, spanOutcome, waitOutcome };
}

for (const phase of ["first segment", ...LATER_PHASES]) {
  test(`a terminal fatal in the ${phase} ends the wait in the trace as output-failed`,
    { timeout: 5000 }, async () => {
      const { trace, waitOutcome } = traced();
      const { component } = loading({ trace });
      const { flow, release } = await preparingIn(phase, component, 1);
      try {
        component.playerCannotContinue("fragLoadError", TERMINAL);
        release();
        assert.equal(await endedAfterOneTurn(flow), true, "the flow did not end at the answer");
        assert.equal(waitOutcome(), "output-failed");
      } finally {
        component.cancel();
        await flow;
      }
    });
}

test("a terminal fatal in the first segment's wait ends the span of that wait as output-failed, not cancelled",
  { timeout: 5000 }, async () => {
    const { trace, spanOutcome } = traced();
    const { component } = loading({ trace });
    const { flow } = await preparingIn("first segment", component, 1);
    try {
      component.playerCannotContinue("fragLoadError", TERMINAL);
      assert.equal(await endedAfterOneTurn(flow), true, "the flow did not end at the answer");
      assert.equal(spanOutcome("B11.metadata"), "output-failed");
    } finally {
      component.cancel();
      await flow;
    }
  });

test("a terminal fatal in the pre-buffer ends the pre-buffer span as output-failed, not cancelled",
  { timeout: 5000 }, async () => {
    const { trace, spanOutcome } = traced();
    const { component } = loading({ trace });
    const { flow } = await preparingIn("pre-buffer", component, 1);
    try {
      component.playerCannotContinue("fragLoadError", TERMINAL);
      assert.equal(await endedAfterOneTurn(flow), true, "the flow did not end at the answer");
      assert.equal(spanOutcome("C1.prebuffer"), "output-failed");
    } finally {
      component.cancel();
      await flow;
    }
  });

test("progress state failed ends the span of the first segment's wait as output-failed",
  { timeout: 5000 }, async () => {
    const { trace, spanOutcome } = traced();
    const { component } = loading({ trace, progress: async () => ({ state: "failed", error: "x" }) });
    await component.preparing(1);
    assert.equal(spanOutcome("B11.metadata"), "output-failed");
  });

for (const phase of ["first segment", "pre-buffer"]) {
  test(`the viewer's cancel in the ${phase} still ends its span as cancelled`,
    { timeout: 5000 }, async () => {
      const { trace, spanOutcome } = traced();
      const { component } = loading({ trace });
      const { flow } = await preparingIn(phase, component, 1);
      component.cancel();
      await flow;
      assert.equal(spanOutcome(phase === "pre-buffer" ? "C1.prebuffer" : "B11.metadata"), "cancelled");
    });
}
