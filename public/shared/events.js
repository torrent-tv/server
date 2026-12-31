/** Torrent domain events. */
export const TORRENT_EVENTS = {
  FILE_DETAILS_READY: "TORRENT:FILE_DETAILS_READY",
  MAGNET_READY: "TORRENT:MAGNET_READY"
};

/** Loading view events. */
/**
 * Facts about a wait, for the overlay that shows it.
 *
 * Deliberately NOT "show this text": the overlay is told what was measured and
 * which step began, and decides for itself what that adds up to on screen. The
 * shape it replaces — handing it finished text — produced the same defect three
 * times, a caller feeding back what the overlay had just rendered until the
 * line grew off the screen.
 */
export const WAITING_EVENTS = {
  /** Detail: `{ value }` — the name of the step the pipeline has reached. */
  STEP: "WAITING:STEP"
};

export const LOADING_EVENTS = {
  SHOW: "LOADING:SHOW",
  SET_STATUS: "LOADING:SET_STATUS",
  PROCESS_PLAYBACK: "LOADING:PROCESS_PLAYBACK",
  PROCESS_MAGNET: "LOADING:PROCESS_MAGNET",
  FILE_CHOICE_READY: "LOADING:FILE_CHOICE_READY",
  PLAYBACK_READY: "LOADING:PLAYBACK_READY",
  /** `{ fileIndex }` — this picture is being loaded; nothing about it is ready yet. */
  FILE_CHOSEN: "LOADING:FILE_CHOSEN",
  PLAYBACK_FAILED: "LOADING:PLAYBACK_FAILED"
};

/**
 * What a release is — work, poster, episode names — as the metadata service
 * answered it. Never on the playback path: every one of these may come late or
 * not at all, and nothing that plays waits for them.
 */
export const MEDIA_INFO_EVENTS = {
  /** Selected-file chapter snapshot, or null on close/source change. */
  CHAPTERS: "MEDIA_INFO:CHAPTERS",
  /** `{ selection, names }` — a release was chosen; `names` is what is known of it yet. */
  SELECTED: "MEDIA_INFO:SELECTED",
  /** `{ selection, contents, files }` — the proxy said what is in the release. */
  CONTENTS: "MEDIA_INFO:CONTENTS",
  /** `{ fileIndexes }` — these pictures are on screen, so their names are wanted. */
  WANT_FILES: "MEDIA_INFO:WANT_FILES",
  /** A snapshot of everything known, or `null` when nothing is. See `MediaInfoState`. */
  SUBTITLE_EVIDENCE: "MEDIA_INFO:SUBTITLE_EVIDENCE",
  /** `{ selection, fileIndex, fingerprint: { hash, size } }` — the OpenSubtitles hash of a file, from the proxy. */
  FINGERPRINT: "MEDIA_INFO:FINGERPRINT",
  /** `{ selection, fileIndex, identity }` — catalogue IDs from an exact OpenSubtitles file-hash match. */
  HASH_IDENTITY: "MEDIA_INFO:HASH_IDENTITY",
  /** `{ selection, fileIndex, container }` — what a file states about its work, read by the proxy. */
  CONTAINER: "MEDIA_INFO:CONTAINER",
  /** `{ selection, fileIndex, cover: Blob }` — the cover image a file carries inside it. */
  CONTAINER_COVER: "MEDIA_INFO:CONTAINER_COVER",
  /** `{ selection, fileIndex, durationSeconds }` — measured source duration. */
  PROBED: "MEDIA_INFO:PROBED",
  CHANGED: "MEDIA_INFO:CHANGED"
};

/** Error view events. */
export const ERROR_EVENTS = {
  SHOW: "ERROR:SHOW"
};

/** Player view events. */
export const PLAYER_EVENTS = {
  /**
   * `{ bufferedAhead, fillRate }` — what the element itself holds, measured by
   * the component that owns it. Nobody else may read `video.buffered`: one
   * owner per fact.
   */
  BUFFER: "PLAYER:BUFFER",
  /** Canonical advancing audio-ready frame of the current action. */
  FIRST_FRAME: "PLAYER:FIRST_FRAME",
  FRAME_ENDPOINT: "PLAYER:FRAME_ENDPOINT",
  FRAME_SAMPLE: "PLAYER:FRAME_SAMPLE",
  PLAY_PERMISSION: "PLAYER:PLAY_PERMISSION",
  /** `{ attemptId, ceilingSeconds }` — the active HLS playback attempt's buffer ceiling. */
  BUFFER_CEILING: "PLAYER:BUFFER_CEILING",
  /** `{ video, audio }`, true or false: which tracks the proxy said the output of this session carries. */
  DECLARED_TRACKS: "PLAYER:DECLARED_TRACKS",
  SET_MEDIA_FILES: "PLAYER:SET_MEDIA_FILES",
  SET_ACTIVE_MEDIA_FILE: "PLAYER:SET_ACTIVE_MEDIA_FILE",
  SELECT_MEDIA_FILE: "PLAYER:SELECT_MEDIA_FILE",
  READY: "PLAYER:READY",
  REQUEST_READY: "PLAYER:REQUEST_READY",
  OPEN_PLAYLIST: "PLAYER:OPEN_PLAYLIST",
  CLOSE_PLAYLIST: "PLAYER:CLOSE_PLAYLIST",
  /** `{ panel: "playlist" | "chapters" | null }` — the one visible player side panel. */
  SET_PANEL: "PLAYER:SET_PANEL",
  /** `{ panel: "playlist" | "chapters" | null }` — applied side-panel state. */
  PANEL_CHANGED: "PLAYER:PANEL_CHANGED",
  /** `{ positionSeconds }` — a request to seek through the existing media path. */
  REQUEST_SEEK: "PLAYER:REQUEST_SEEK",
  /** `{ currentTime }` — the media element's playback position. */
  POSITION_CHANGED: "PLAYER:POSITION_CHANGED",
  SET_AUDIO_TRACKS: "PLAYER:SET_AUDIO_TRACKS",
  SELECT_AUDIO_TRACK: "PLAYER:SELECT_AUDIO_TRACK",
  /** `{ items: SubtitleMenuItem[] }` — the subtitle menu, keyed by track. */
  SET_SUBTITLE_TRACKS: "PLAYER:SET_SUBTITLE_TRACKS",
  /** `{ key }` — the viewer chose a subtitle track; "" turns them off. */
  SELECT_SUBTITLE_TRACK: "PLAYER:SELECT_SUBTITLE_TRACK",
  /** The subtitles key: off if on, otherwise on. */
  TOGGLE_SUBTITLES: "PLAYER:TOGGLE_SUBTITLES",
  SET_SHARE_LINK: "PLAYER:SET_SHARE_LINK",
};

/** Application-wide events. */
export const APP_EVENTS = {
  RESET_TO_PICKER: "APP:RESET_TO_PICKER",
  BACK_TO_PLAYLIST: "APP:BACK_TO_PLAYLIST",
  RETRY_PLAYBACK: "APP:RETRY_PLAYBACK",
  /**
   * The application's state machine moved. Carries `{ state }` — one of
   * `TorrentTV.STATE`. Components that must behave differently depending on
   * where the app is (the playlist, when nothing is playing) listen for this
   * rather than each inferring it from the events they happen to see.
   */
  STATE_CHANGED: "APP:STATE_CHANGED",
  /**
   * The single way anything feeds the state machine something it did not
   * already learn from a domain event. Carries
   * `{ event, context }` — `event` one of `APP_EVENT` in
   * `domain/app-state.js`, `context` the extended state a guard may need.
   *
   * One channel rather than one DOM event per machine event: the machine has a
   * single entry point, so "who can move the app" is answerable by grepping for
   * one name.
   */
  SIGNAL: "APP:SIGNAL",
  /**
   * A question the machine asks on the `SIGNAL` channel, not an event type:
   * `{ ask: APP_EVENTS.PLAY_AWAITS_FORECAST, answer: false }`, carrying no
   * `event`. The page owns the fact and sets `answer` to true when a play now
   * would start from a position whose seek hold ended on its frame, which no
   * forecast has cleared (torrent-tv/meta#247). Asked on the channel the page
   * already listens to, so the machine keeps no copy of the fact.
   */
  PLAY_AWAITS_FORECAST: "APP:PLAY_AWAITS_FORECAST"
};

/**
 * Feed the state machine an event.
 *
 * @param {string} event - One of `APP_EVENT` in `domain/app-state.js`.
 * @param {object} [context] - Extended state for guards (`viewerWantsPlayback`).
 * @returns {void}
 */
export function signalApp(event, context = {}) {
  document.dispatchEvent(
    new CustomEvent(APP_EVENTS.SIGNAL, { detail: { event, context } })
  );
}

/**
 * The proxy no longer has the transcode session the player is using — it was
 * disposed after the browser was away, or the proxy stopped it. The session then
 * leaves `sessions` of the proxy's store. The player rebuilds a session for the
 * same file and continues from where it was.
 */
export const SESSION_EVENTS = {
  GONE: "session:gone"
};

/**
 * Raw answers from the proxy, published as they arrive. Facts, not decisions:
 * whoever needs them interprets them itself. This is what lets the waiting
 * overlay work its own figures out instead of being handed conclusions.
 */
export const PROXY_EVENTS = {
  /** `{ downloadStats, transcodeProgress }` — the two poll answers. */
  MEASURED: "PROXY:MEASURED"
};
