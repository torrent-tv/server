/**
 * @file The address-bar state machine, exhaustively.
 *
 * These rules are easy to state and easy to get wrong in combination: an entry
 * per episode but not per second, a Back button that walks history instead of
 * burying it, and a position that survives a deliberate jump but not the end of
 * an episode. Each of those is one line of code and a dozen cases.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  buildUrlSearch,
  decideHistoryWrite,
  decideNavigation,
  isAdvanceToNext,
  fileOpenState,
  playbackStateToRecord,
  positionToRecord,
  readUrlState,
  resumePositionFor
} from "../public/domain/url-state.js";

const MAGNET_A = "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const MAGNET_B = "magnet:?xt=urn:btih:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const state = (magnet = "", fileIndex = -1, currentTime = 0) => ({ magnet, fileIndex, currentTime });

test("file intent survives reload and previous element events during opening", () => {
  const previous = state(MAGNET_A, 24, 410);
  const intent = fileOpenState(previous, MAGNET_A, 25, 0);
  assert.deepEqual(readUrlState(buildUrlSearch(intent)), state(MAGNET_A, 25, 0));
  for (const element of [{ readyState: 4, currentTime: 410 }, { readyState: 0, currentTime: 0 }]) {
    assert.deepEqual(playbackStateToRecord(intent, {
      magnet: MAGNET_A, fileIndex: 24, opening: true, element
    }), intent);
  }
  assert.equal(decideHistoryWrite(previous, intent), "push");
});

test("resume and history targets keep their position before media becomes active", () => {
  const address = state(MAGNET_A, 25, 410);
  assert.deepEqual(fileOpenState(address, MAGNET_A, 25), address);
  assert.deepEqual(fileOpenState(address, MAGNET_A, 25, 0), state(MAGNET_A, 25, 0));
  assert.deepEqual(fileOpenState(address, MAGNET_B, 25), state(MAGNET_B, 25, 0));
  assert.deepEqual(fileOpenState(address, MAGNET_A, 24, 120), state(MAGNET_A, 24, 120));
});

test("settled playback updates only the active file's position", () => {
  assert.deepEqual(playbackStateToRecord(state(MAGNET_A, 24, 410), {
    magnet: MAGNET_A, fileIndex: 25, opening: false, element: { readyState: 4, currentTime: 410 }
  }), state(MAGNET_A, 25, 0));
  assert.equal(playbackStateToRecord(state(MAGNET_A, 25, 0), {
    magnet: MAGNET_A, fileIndex: 25, opening: false, element: { readyState: 4, currentTime: 2 }
  }).currentTime, 2);
});

test("a query string reads back as the state it names", () => {
  assert.deepEqual(readUrlState(""), state());
  assert.deepEqual(readUrlState("?magnet=" + encodeURIComponent(MAGNET_A)), state(MAGNET_A));
  assert.deepEqual(
    readUrlState(`?magnet=${encodeURIComponent(MAGNET_A)}&fileIndex=3&currentTime=1245`),
    state(MAGNET_A, 3, 1245)
  );
  assert.deepEqual(
    readUrlState(`?magnet=${encodeURIComponent(MAGNET_A)}&fileIndex=0&currentTime=0`),
    state(MAGNET_A, 0, 0),
    "a zero position is no position"
  );
  assert.deepEqual(
    readUrlState("?fileIndex=2&currentTime=5"),
    state("", 2, 5),
    "a file index without a torrent is meaningless but must not throw"
  );
});

test("an address round-trips through build and read", () => {
  for (const original of [
    state(),
    state(MAGNET_A),
    state(MAGNET_A, 0),
    state(MAGNET_A, 12, 3600)
  ]) {
    assert.deepEqual(readUrlState(buildUrlSearch(original)), original);
  }
});

test("one entry per thing watched, never per moment of watching", () => {
  // The same file, further on — the film must not bury the viewer's history.
  assert.equal(
    decideHistoryWrite(state(MAGNET_A, 2, 100), state(MAGNET_A, 2, 105)),
    "replace"
  );
  // Another episode — Back has to return to the previous one.
  assert.equal(
    decideHistoryWrite(state(MAGNET_A, 2, 100), state(MAGNET_A, 3, 0)),
    "push"
  );
  // Another torrent.
  assert.equal(
    decideHistoryWrite(state(MAGNET_A, 2, 100), state(MAGNET_B, 0, 0)),
    "push"
  );
  // Opening the file list of the torrent that is playing, and opening a file
  // from the list, are each a move between states.
  assert.equal(decideHistoryWrite(state(MAGNET_A, 2, 100), state(MAGNET_A)), "push");
  assert.equal(decideHistoryWrite(state(MAGNET_A), state(MAGNET_A, 0)), "push");
  // From the picker to a torrent.
  assert.equal(decideHistoryWrite(state(), state(MAGNET_A)), "push");
});

test("the film of a release without a list takes over the entry written before its files were known, and no other one", () => {
  assert.equal(decideHistoryWrite(state(MAGNET_A), state(MAGNET_A, 0), false), "replace");
  assert.equal(decideHistoryWrite(state(MAGNET_A), state(MAGNET_A), false), "none");
  assert.equal(decideHistoryWrite(state(MAGNET_A, 0, 100), state(MAGNET_A, 1), false), "push");
  assert.equal(decideHistoryWrite(state(MAGNET_A, 2, 100), state(MAGNET_A, 3), false), "push");
  assert.equal(decideHistoryWrite(state(), state(MAGNET_A, 0), false), "push");
});

test("writing the state the address already names never adds an entry", () => {
  // This is what makes Back safe: the browser restores an entry, the app writes
  // its state, and the write replaces rather than pushes.
  const restored = state(MAGNET_A, 4, 900);
  assert.equal(
    decideHistoryWrite(restored, restored),
    "none",
    "an identical state has nothing to write at all"
  );
  assert.equal(
    decideHistoryWrite(restored, state(MAGNET_A, 4, 902)),
    "replace",
    "the position moving on is still the same entry"
  );
});

test("moving on to the next episode means finished; jumping elsewhere does not", () => {
  const videos = [0, 1, 2, 3];
  assert.equal(isAdvanceToNext(1, 2, videos), true, "episode 2 to episode 3");
  assert.equal(isAdvanceToNext(1, 3, videos), false, "a jump forward keeps the place");
  assert.equal(isAdvanceToNext(2, 1, videos), false, "going back keeps the place");
  assert.equal(isAdvanceToNext(3, 3, videos), false, "the same file is not a move");
  assert.equal(isAdvanceToNext(3, 4, videos), false, "there is no next after the last");
});

test("the next VIDEO file, not the next file", () => {
  // A pack interleaves subtitles, samples and artwork; only playable files are
  // in the playlist the viewer sees, so "next" means next in that list.
  const videos = [2, 5, 9];
  assert.equal(isAdvanceToNext(2, 5, videos), true);
  assert.equal(isAdvanceToNext(2, 3, videos), false, "index 3 is not in the playlist");
  assert.equal(isAdvanceToNext(5, 9, videos), true);
});

test("Back and Forward take the cheapest correct route into the target state", () => {
  const playing = state(MAGNET_A, 2, 600);

  assert.deepEqual(
    decideNavigation(playing, state(MAGNET_A, 2, 600)),
    { action: "none", fileIndex: 2, currentTime: 600 },
    "already there"
  );
  assert.equal(
    decideNavigation(playing, state(MAGNET_A, 2, 601)).action,
    "none",
    "a second of drift is not a navigation"
  );
  assert.equal(
    decideNavigation(playing, state(MAGNET_A, 2, 60)).action,
    "seek",
    "the same file elsewhere only needs a seek"
  );
  assert.equal(
    decideNavigation(playing, state(MAGNET_A, 3, 0)).action,
    "open-file",
    "another file of the same torrent does not reload the torrent"
  );
  assert.equal(
    decideNavigation(playing, state(MAGNET_A)).action,
    "playlist",
    "the torrent's own entry shows its file list"
  );
  assert.equal(
    decideNavigation(playing, state(MAGNET_B, 0, 0)).action,
    "load-source",
    "another torrent has to be loaded"
  );
  assert.equal(
    decideNavigation(playing, state()).action,
    "picker",
    "no torrent means the picker"
  );
});

test("navigation from the file list, and from the picker", () => {
  const listing = state(MAGNET_A);
  assert.equal(decideNavigation(listing, state(MAGNET_A)).action, "none");
  assert.equal(decideNavigation(listing, state(MAGNET_A, 1, 0)).action, "open-file");
  assert.equal(decideNavigation(listing, state(MAGNET_B)).action, "load-source");
  assert.equal(decideNavigation(listing, state()).action, "picker");

  const picker = state();
  assert.equal(decideNavigation(picker, state()).action, "none");
  assert.equal(decideNavigation(picker, state(MAGNET_A)).action, "load-source");
  assert.equal(decideNavigation(picker, state(MAGNET_A, 2, 30)).action, "load-source");
});

test("the target's position is carried to whoever performs the action", () => {
  const decision = decideNavigation(state(MAGNET_A, 1, 10), state(MAGNET_A, 4, 1800));
  assert.equal(decision.action, "open-file");
  assert.equal(decision.fileIndex, 4);
  assert.equal(decision.currentTime, 1800, "the file has to open where the entry says");
});

test("an empty state clears the address instead of leaving the old torrent in it", () => {
  // Choosing "New Torrent" on the error screen used to leave `?magnet=…`
  // behind, so a reload reopened the torrent that had just been abandoned.
  assert.equal(buildUrlSearch({ magnet: "", fileIndex: -1, currentTime: 0 }), "");
  assert.equal(
    decideHistoryWrite(
      { magnet: "magnet:?xt=urn:btih:aaa", fileIndex: 2, currentTime: 90 },
      { magnet: "", fileIndex: -1, currentTime: 0 }
    ),
    "push",
    "leaving a torrent for the picker is navigation and earns an entry"
  );
});

test("arriving at an already-empty address writes nothing", () => {
  assert.equal(
    decideHistoryWrite(
      { magnet: "", fileIndex: -1, currentTime: 0 },
      { magnet: "", fileIndex: -1, currentTime: 0 }
    ),
    "none"
  );
});

test("the address bar's position belongs to the file it was written for", () => {
  // Picking the next episode: the address still describes the previous file,
  // because it is rewritten from the active file index and that does not become
  // the new file until the load finishes. Taking the position regardless is
  // what started episode 4 at the 22 minutes episode 3 had reached
  // (field-reported 2026-08-11).
  const address = { magnet: "magnet:?xt=urn:btih:abc", fileIndex: 2, currentTime: 1320 };

  assert.equal(resumePositionFor(address, 3), 0, "another file resumes at its own beginning");
  assert.equal(resumePositionFor(address, 2), 1320, "the file it was written for keeps its position");
});

test("a position is offered only when there is one and a file to apply it to", () => {
  assert.equal(resumePositionFor({ fileIndex: 1, currentTime: 0 }, 1), 0);
  assert.equal(resumePositionFor({ fileIndex: -1, currentTime: 90 }, -1), 0, "no file is open");
  assert.equal(resumePositionFor(null, 1), 0);
});

// ------------------------------------- the position a torn-down player reports

test("a player holding nothing does not erase the position in the address", () => {
  // Field case 2026-08-14: an append failure ended the MediaSource, the element
  // reset to currentTime=0 readyState=0, `timeupdate`/`pause` fired, the zero
  // was written, and `buildUrlSearch` omits a zero — so the parameter vanished
  // and the viewer's refresh started the film from the beginning.
  assert.equal(positionToRecord({ readyState: 0, currentTime: 0 }, 1590), 1590);
});

test("a player that IS holding media may say the viewer is at the beginning", () => {
  assert.equal(positionToRecord({ readyState: 4, currentTime: 0 }, 1590), 0);
});

test("a real position always wins", () => {
  assert.equal(positionToRecord({ readyState: 4, currentTime: 12.7 }, 1590), 12);
  assert.equal(positionToRecord({ readyState: 1, currentTime: 4.2 }, 0), 4);
});

test("nothing to read from keeps what the address has", () => {
  assert.equal(positionToRecord(null, 42), 42);
  assert.equal(positionToRecord({ readyState: Number.NaN, currentTime: 0 }, 42), 42);
  assert.equal(positionToRecord({ readyState: 0, currentTime: 0 }, 0), 0);
});

test("the work a file is travels in the address and reads back", () => {
  const record = { type: "tmdb", id: "67075", kind: "tv", category: "anime", season: 1, episode: 3 };
  const state = { magnet: "magnet:?xt=urn:btih:84acab5f03b1477337d989d05578c84519585af7", fileIndex: 27, currentTime: 61, record };
  const search = buildUrlSearch(state);
  assert.match(search, /&type=tmdb&id=67075&kind=tv&category=anime&season=1&episode=3$/u);
  assert.deepEqual(readUrlState(search), state);
  // A TMDB number without its kind names two works, and is not read.
  assert.equal(readUrlState(search.replace("&kind=tv", "")).record, undefined);
  assert.deepEqual(readUrlState(`?magnet=m&type=anilist&id=21662`).record, { type: "anilist", id: "21662", kind: null, category: null, season: null, episode: null });
});

test("the record belongs to its file: kept while it stays open, dropped for another, replaced not pushed", () => {
  const record = { type: "imdb", id: "tt0083944", kind: null, category: null, season: null, episode: null };
  const current = { magnet: "m", fileIndex: 2, currentTime: 30, record };
  assert.deepEqual(fileOpenState(current, "m", 2).record, record);
  assert.equal(fileOpenState(current, "m", 3).record, undefined);
  assert.equal(decideHistoryWrite({ magnet: "m", fileIndex: 2, currentTime: 30 }, current), "replace");
});
