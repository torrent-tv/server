import assert from "node:assert/strict";
import test from "node:test";
import * as intent from "../public/domain/playback-intent.js";

// "A seek of a stopped picture is done" is owned by the page (torrent-tv/meta#247, item 9): the proxy gives no forecast to
// a viewer who has paused, so the seek hold of a stopped picture ends on its frame. `pausedSeekDone` is that fact. Node
// has no media element: these stand in for the two classes the predicate reads, with the constants a browser defines.
class HTMLMediaElement extends EventTarget {
  static HAVE_NOTHING = 0;
  static HAVE_METADATA = 1;
  static HAVE_CURRENT_DATA = 2;
  static HAVE_FUTURE_DATA = 3;
  static HAVE_ENOUGH_DATA = 4;
}
for (const name of ["HAVE_NOTHING", "HAVE_METADATA", "HAVE_CURRENT_DATA", "HAVE_FUTURE_DATA", "HAVE_ENOUGH_DATA"]) {
  Object.defineProperty(HTMLMediaElement.prototype, name, { value: HTMLMediaElement[name] });
}
class HTMLVideoElement extends HTMLMediaElement {
  paused = true;
  seeking = false;
  readyState = HTMLMediaElement.HAVE_CURRENT_DATA;
}
globalThis.HTMLMediaElement = HTMLMediaElement;
globalThis.HTMLVideoElement = HTMLVideoElement;

/** An element the viewer stopped, showing the frame at its position, with `changes` applied. */
function stopped(changes = {}) {
  const video = Object.assign(new HTMLVideoElement(), changes);
  intent.noteViewerStopped(video, true);
  return video;
}

for (const readyState of [HTMLMediaElement.HAVE_CURRENT_DATA, HTMLMediaElement.HAVE_FUTURE_DATA, HTMLMediaElement.HAVE_ENOUGH_DATA]) {
  test(`a seek of an element the viewer stopped is done when it is not seeking and its readyState is ${readyState}`,
    () => {
      assert.equal(intent.pausedSeekDone(stopped({ readyState })), true);
    });
}

test("a seek of an element the viewer did not stop is not done", () => {
  assert.equal(intent.pausedSeekDone(new HTMLVideoElement()), false);
});

test("a seek of an element the viewer stopped and then played is not done", () => {
  const video = stopped();
  intent.noteViewerStopped(video, false);
  assert.equal(intent.pausedSeekDone(video), false);
});

test("a seek of an element the viewer stopped is not done while the element is seeking", () => {
  assert.equal(intent.pausedSeekDone(stopped({ seeking: true })), false);
});

for (const readyState of [HTMLMediaElement.HAVE_NOTHING, HTMLMediaElement.HAVE_METADATA]) {
  test(`a seek of an element the viewer stopped is not done while its readyState is ${readyState}`, () => {
    assert.equal(intent.pausedSeekDone(stopped({ readyState })), false);
  });
}

for (const [name, value] of [
  ["null", null],
  ["undefined", undefined],
  ["a plain object that looks like a stopped element", { paused: true, seeking: false, readyState: 4 }],
  ["a media element that is not a video element", Object.assign(new HTMLMediaElement(), { paused: true, seeking: false, readyState: 4 })]
]) {
  test(`a seek is not done for ${name}`, () => {
    assert.equal(intent.pausedSeekDone(value), false);
  });
}
