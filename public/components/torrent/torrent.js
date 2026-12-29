import { TORRENT_EVENTS } from "../../shared/events.js";
import { parseTorrentBytes } from "../../domain/torrent-parser.js";
import { waitTrace } from "../../domain/wait-trace.js";
import { APP_VIEW, viewForState } from "../../domain/app-state.js";
import { StateDerivedView } from "../../shared/state-derived-view.js";

/**
 * Torrent input view.
 *
 * Responsibilities:
 * - Validate selected files.
 * - Emit a process event for the first valid .torrent file.
 * - Hide itself when loading, player, or error views are shown.
 */
export class Torrent extends StateDerivedView {
  static SELECTOR = {
    dialog: "#torrent",
    form: "#torrent form",
    input: "#torrent__input",
    magnetInput: "#torrent__magnet",
    demoButton: "#torrent__demo"
  };

  /**
   * Demo content for the picker button: Sintel (2010), an open movie by the
   * Blender Foundation, Creative Commons — legal to stream and to screenshot.
   * The magnet carries a webseed (webtorrent.io), so it starts even when the
   * swarm has few peers. Dead trackers trimmed from the canonical URI.
   */
  static DEMO_MAGNET =
    "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel" +
    "&tr=udp%3A%2F%2Fexplodie.org%3A6969" +
    "&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337" +
    "&tr=wss%3A%2F%2Ftracker.btorrent.xyz" +
    "&tr=wss%3A%2F%2Ftracker.openwebtorrent.com" +
    "&ws=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2F" +
    "&xs=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2Fsintel.torrent";

  static MESSAGES = {
    missingDomNodes: "Torrent component DOM nodes are missing.",
    wrongFileType: "Only .torrent files are accepted.",
    parseFailed: "Could not parse torrent file.",
    badAddressTorrent: "Could not decode torrent from URL.",
    invalidMagnet: "That does not look like a magnet link."
  };

  /**
   * A COMPLETE magnet URI: requires the xt=urn:btih/btmh hash, so partial
   * manual typing ("magnet:?") never auto-starts the flow with garbage.
   */
  static MAGNET_RE = /^magnet:\?.*xt=urn:bt(?:ih|mh):[a-z0-9]{16,}/i;

  #dialog;
  #form;
  #input;
  #magnetInput;
  #demoButton;
  /**
   * Playback position (seconds) parsed from a shared `?…&currentTime=<sec>`
   * URL, consumed by the next source dispatch so the receiver seeks there once
   * playback starts. Null when the URL carried no `currentTime`. Named to match
   * `video.currentTime` — the same name is used across every layer. See
   * #loadFromUrl.
   * @type {number | null}
   */
  #pendingCurrentTime = null;

  /**
   * File index parsed from a shared `?…&fileIndex=<n>` URL — which file of a
   * multi-file torrent to open — consumed by the next source dispatch. Null
   * when the URL carried no `fileIndex`. See #loadFromUrl.
   * @type {number | null}
   */
  #pendingFileIndex = null;
  #urlMagnetOrigin;

  /**
   * Demo button: route the demo magnet through the field + form — the single
   * magnet entry point (same path as paste/URL), so validation, field
   * clearing and the start flow stay identical.
   */
  #onDemoClick = () => {
    this.#clearFileError();
    this.#magnetInput.setCustomValidity("");
    this.#magnetInput.value = Torrent.DEMO_MAGNET;
    this.#form.requestSubmit();
  };

  /** @param {SubmitEvent} event */
  #onFormSubmit = (event) => {
    event.preventDefault();
    const origin = this.#urlMagnetOrigin;
    this.#urlMagnetOrigin = undefined;
    this.#submitMagnetField(performance.now(), origin);
  };

  /**
   * Auto-start on paste/typing: as soon as the field holds a COMPLETE magnet
   * URI, submit through the form (single entry point). Also clears a stale
   * custom-validity message from a previous failed attempt.
   */
  #onMagnetInput = () => {
    this.#clearFileError();
    this.#magnetInput.setCustomValidity("");
    if (Torrent.MAGNET_RE.test(this.#magnetInput.value.trim())) {
      this.#form.requestSubmit();
    }
  };

  /** Start the magnet flow from the text field (button, Enter or auto-start). */
  #submitMagnetField(startedAt = performance.now(), openingOriginAt) {
    const value = this.#magnetInput.value.trim();
    if (value.length === 0) {
      return;
    }
    if (!Torrent.MAGNET_RE.test(value)) {
      // Inline field message (Validation API) — a wrong paste must not rip
      // the user out of the picker into a full error screen.
      this.#magnetInput.setCustomValidity(Torrent.MESSAGES.invalidMagnet);
      this.#magnetInput.reportValidity();
      return;
    }
    this.#magnetInput.setCustomValidity("");
    // Consistent with the file input: the field clears once the flow starts
    // (an instant retry would not help a no-peers failure anyway).
    this.#magnetInput.value = "";
    this.#processMagnet(value, startedAt, openingOriginAt);
  }

  /** @param {string} magnetUri @param {number} startedAt */
  #processMagnet(magnetUri, startedAt = performance.now(), openingOriginAt) {
    waitTrace.begin("magnet", startedAt, openingOriginAt);
    // Consume any pending position/file from a shared URL (one-shot).
    const currentTime = this.#pendingCurrentTime;
    const fileIndex = this.#pendingFileIndex;
    this.#pendingCurrentTime = null;
    this.#pendingFileIndex = null;
    document.dispatchEvent(
      new CustomEvent(TORRENT_EVENTS.MAGNET_READY, {
        detail: { magnetUri, currentTime, fileIndex, startedAt }
      })
    );
  }

  /** @param {MouseEvent} event */
  #onInputClick = (event) => {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) {
      return;
    }
    this.#clearFileError();
    // Allow selecting the same file again after cancel/reopen cycles.
    input.value = "";
  };

  /** @param {Event} event */
  #onInputChange = (event) => {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) {
      return;
    }
    if (!input.files || input.files.length === 0) {
      return;
    }
    void this.#processIncomingFiles(input.files);
    input.value = "";
  };

  /** @param {DragEvent} event */
  #onDocumentDragOver = (event) => {
    if (!this.#isPickerOpen()) {
      return;
    }
    event.preventDefault();
  };

  /** @param {DragEvent} event */
  #onDocumentDrop = (event) => {
    if (!this.#isPickerOpen()) {
      return;
    }
    event.preventDefault();
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) {
      return;
    }
    void this.#processIncomingFiles(files);
  };

  /** @param {ClipboardEvent} event */
  #onDocumentPaste = (event) => {
    if (!this.#isPickerOpen()) {
      return;
    }
    const files = event.clipboardData?.files;
    if (files && files.length > 0) {
      void this.#processIncomingFiles(files);
      return;
    }
    // Paste INTO the field: let the native paste land and the input handler
    // auto-start. Everywhere else: react ONLY to text recognised as a magnet
    // (people paste all sorts of things — silence otherwise) by routing it
    // through the field + form, so the user sees what was accepted.
    if (event.target === this.#magnetInput) {
      return;
    }
    const text = (event.clipboardData?.getData("text") ?? "").trim();
    if (Torrent.MAGNET_RE.test(text)) {
      event.preventDefault();
      this.#magnetInput.value = text;
      this.#clearFileError();
      this.#form.requestSubmit();
    }
  };

  constructor() {
    super((state) => viewForState(state) === APP_VIEW.PICKER);
    this.#setupElements();
    this.#setupEventHandlers();
    this.visible = true;
    // Module scripts finish before DOMContentLoaded. A timer can run while
    // another module is still loading and lose the source event entirely.
    const loadFromUrl = () => { void this.#loadFromUrl(); };
    if (document.readyState === "complete") {
      queueMicrotask(loadFromUrl);
    } else {
      document.addEventListener("DOMContentLoaded", loadFromUrl, { once: true });
    }
  }

  async #loadFromUrl() {
    const startedAt = performance.now();
    const params = new URLSearchParams(location.search);

    // Optional playback position (`&currentTime=<seconds>`) and file index
    // (`&fileIndex=<n>`) from a shared link, consumed by the next source
    // dispatch so the receiver opens the right file and seeks there.
    //
    // NEITHER IS DELETED FROM THE ADDRESS. They are state, exactly as the
    // magnet is — the note below records why the magnet stopped being wiped,
    // and the same reasoning was never applied to these two. Deleting them left
    // a window between the load and the first playhead write in which the
    // address named a torrent and nothing else: a refresh landing there found
    // no file to open and showed the playlist instead of resuming, and with a
    // single-file torrent it still demanded a choice. Reported from the field
    // 2026-08-09. The writer replaces these values as playback proceeds, so
    // keeping them costs nothing and closes the window.
    const currentTimeRaw = Number.parseInt(params.get("currentTime") ?? "", 10);
    this.#pendingCurrentTime = Number.isFinite(currentTimeRaw) && currentTimeRaw > 0 ? currentTimeRaw : null;

    const fileIndexRaw = Number.parseInt(params.get("fileIndex") ?? "", 10);
    this.#pendingFileIndex = Number.isFinite(fileIndexRaw) && fileIndexRaw >= 0 ? fileIndexRaw : null;

    // Magnet link in the URL: ?magnet=<encoded magnet URI>. Routed through
    // the field + form like every other magnet entry point (the user sees
    // what arrived; garbage gets the inline validity message).
    const magnet = (params.get("magnet") ?? "").trim();
    if (magnet.length > 0) {
      // The address is NOT wiped any more. It used to be, because the magnet
      // was treated as a one-shot input from a shared link — but the address
      // now carries the application's state, and blanking it meant a refresh
      // showed an empty address bar until playback started and put the magnet
      // back. Anything done in that window — a second refresh, a bookmark —
      // lost the torrent entirely.
      this.#magnetInput.value = magnet;
      this.#clearFileError();
      if (waitTrace.enabled) this.#urlMagnetOrigin = startedAt;
      this.#form.requestSubmit();
      this.#urlMagnetOrigin = undefined;
      return;
    }

    const torrentBase64 = params.get("torrent");
    if (!torrentBase64) {
      return;
    }

    // Remove the parameter from the URL immediately, before any async work.
    params.delete("torrent");
    const newSearch = params.toString();
    history.replaceState(null, "", newSearch ? `?${newSearch}` : location.pathname);

    let bytes;
    let decode;
    try {
      waitTrace.begin("torrent-address", startedAt);
      const opening = waitTrace.opening;
      const owner = opening?.beginPicker();
      decode = opening?.op("A0.0", { resource: owner?.resource });
      bytes = waitTrace.run("A0.0.decode-address", () => {
        const binary = atob(torrentBase64);
        const decoded = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index++) decoded[index] = binary.charCodeAt(index);
        return decoded;
      }, { process: "A0.0" });
      decode?.work("items", { provenance: "measured", total: torrentBase64.length, done: torrentBase64.length, remaining: 0 });
      decode?.work("bytes", { provenance: "measured", total: bytes.byteLength, done: bytes.byteLength, remaining: 0 });
      decode?.end("success");
    } catch {
      decode?.end("failed", "invalid-result");
      // silent-ok: the file input reports it to the viewer (constraint
      // validation, like the magnet field); the app is in IDLE, which cannot
      // show the error view.
      waitTrace.finish("error", { phase: "torrent-address" });
      this.#reportFileError(Torrent.MESSAGES.badAddressTorrent);
      return;
    }

    const file = new File([bytes], "from-url.torrent", { type: "application/x-bittorrent" });
    await this.#processIncomingFiles([file], startedAt);
  }

  #setupElements() {
    this.#dialog = document.querySelector(Torrent.SELECTOR.dialog);
    this.#form = document.querySelector(Torrent.SELECTOR.form);
    this.#input = document.querySelector(Torrent.SELECTOR.input);
    this.#magnetInput = document.querySelector(Torrent.SELECTOR.magnetInput);
    this.#demoButton = document.querySelector(Torrent.SELECTOR.demoButton);

    if (!this.#dialog || !this.#form || !this.#input || !this.#magnetInput || !this.#demoButton) {
      throw new Error(Torrent.MESSAGES.missingDomNodes);
    }

    // Every programmatic submit (paste, demo, ?magnet=, Enter) goes through
    // here: an invalid file input would make the browser refuse it, so drop
    // the file error first.
    const submit = this.#form.requestSubmit.bind(this.#form);
    this.#form.requestSubmit = (...args) => {
      this.#clearFileError();
      submit(...args);
    };

    // iOS don't allow to select torrent file by with accept=".torrent,application/x-bittorrent"
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
    if (isIOS) {
      this.#input.removeAttribute('accept');
    }
  }

  #setupEventHandlers() {
    this.#form.addEventListener("submit", this.#onFormSubmit);
    this.#magnetInput.addEventListener("input", this.#onMagnetInput);
    // Enter needs the field focused; a click runs before the form validates.
    this.#magnetInput.addEventListener("focus", this.#clearFileError);
    this.#form.addEventListener("click", this.#onFormClick);
    this.#demoButton.addEventListener("click", this.#onDemoClick);
    this.#input.addEventListener("click", this.#onInputClick);
    this.#input.addEventListener("change", this.#onInputChange);
    document.addEventListener("dragover", this.#onDocumentDragOver);
    document.addEventListener("drop", this.#onDocumentDrop);
    document.addEventListener("paste", this.#onDocumentPaste);
  }


  /**
   * @param {File} file
   * @returns {boolean}
   */
  #isTorrentFile(file) {
    const lowerName = file.name.toLowerCase();
    return lowerName.endsWith(".torrent") || file.type === "application/x-bittorrent";
  }

  /**
   * @param {FileList} files
   * @returns {File | null}
   */
  #pickFirstTorrentFile(files) {
    for (const file of files) {
      if (this.#isTorrentFile(file)) {
        return file;
      }
    }
    return null;
  }

  /** Inline message on the file input (Validation API), as the magnet field does. @param {string} message */
  #reportFileError(message) {
    this.#input.setCustomValidity(message);
    this.#input.reportValidity();
  }

  /**
   * Drop the file input's message when the viewer moves to another way to
   * start: an invalid control blocks form.requestSubmit(), so a stale message
   * would keep the magnet field and the demo button from starting anything.
   */
  #clearFileError = () => {
    this.#input.setCustomValidity("");
  };

  /** @param {Event} event */
  #onFormClick = (event) => {
    if (event.target instanceof Element && event.target.closest("button")) {
      this.#clearFileError();
    }
  };

  /**
   * @param {FileList | File[]} files
   * @returns {Promise<void>}
   */
  async #processIncomingFiles(files, startedAt = performance.now()) {
    const torrentFile = this.#pickFirstTorrentFile(files);
    if (!torrentFile) {
      this.#reportFileError(Torrent.MESSAGES.wrongFileType);
      return;
    }
    this.#clearFileError();

    let read, parse;
    try {
      const opening = waitTrace.opening;
      let owner = opening?.picker();
      if (waitTrace.current?.startedAt !== startedAt) {
        waitTrace.begin("torrent-file", startedAt);
        owner = opening?.beginPicker();
        if (owner) opening.branch("A0.0", "route-not-used", opening.capture(), owner.resource);
      }
      const demand = opening?.capture();
      read = opening?.op("A0.1", { demand, resource: owner?.resource });
      if (read && Number.isSafeInteger(torrentFile.size) && torrentFile.size >= 0) {
        read.work("bytes", { provenance: "measured", total: torrentFile.size, reason: "device-service-unobserved" });
      }
      const torrentBytes = new Uint8Array(await waitTrace.run("A0.1.read-file", () => torrentFile.arrayBuffer(),
        { process: "A0.1" }));
      read?.work("bytes", { provenance: "measured", total: torrentBytes.byteLength, done: torrentBytes.byteLength, remaining: 0 });
      read?.end("success");
      parse = opening?.op("A0.2", { demand, resource: owner?.resource });
      const meta = await waitTrace.run("A0.2.parse-and-hash", () => parseTorrentBytes(torrentBytes, parse, opening?.now),
        { process: "A0.2" });
      parse?.end("success");
      if (owner) opening.acceptedInput(meta, owner);
      // Consume any pending position/file from a shared URL (one-shot).
      const currentTime = this.#pendingCurrentTime;
      const fileIndex = this.#pendingFileIndex;
      this.#pendingCurrentTime = null;
      this.#pendingFileIndex = null;
      this.visible = false;
      document.dispatchEvent(
        new CustomEvent(TORRENT_EVENTS.FILE_DETAILS_READY, {
          detail: {
            file: torrentFile,
            torrentBytes,
            meta,
            startedAt,
            currentTime,
            fileIndex
          }
        })
      );
    } catch (_error) {
      read?.end("failed", "invalid-result");
      parse?.end("failed", "invalid-result");
      waitTrace.finish("error", { phase: "torrent-parse", error: String(_error?.message ?? _error) });
      // silent-ok: as above — the file input reports the failure to the viewer.
      this.#reportFileError(Torrent.MESSAGES.parseFailed);
      return;
    }
  }

  /**
   * @returns {boolean}
   */
  #isPickerOpen() {
    return this.#dialog.hasAttribute("open");
  }

  /** @param {boolean} value */
  set visible(value) {
    if (value) {
      this.#dialog.inert = false;
      if (!this.#dialog.open) {
        this.#dialog.showModal();
      }
      return;
    }
    if (this.#dialog.open) {
      this.#dialog.close();
    }
    this.#dialog.inert = true;
  }
}

function bootstrapTorrent() {
  new Torrent();
}

if (document.readyState !== "loading") {
  bootstrapTorrent();
} else {
  document.addEventListener("DOMContentLoaded", bootstrapTorrent, { once: true });
}
