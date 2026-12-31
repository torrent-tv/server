
import { initialOpenSeason, playlistRows } from "../../domain/playlist-groups.js";
import { playlistNaming } from "../../domain/media-info.js";
import { APP_EVENTS, ERROR_EVENTS, LOADING_EVENTS, MEDIA_INFO_EVENTS, PLAYER_EVENTS } from "../../shared/events.js";
import { pageFacts } from "../../shared/page-facts.js";

/**
 * Playlist overlay view.
 */
export class Playlist {

  static SELECTOR = {
    root: "#playlist",
    // The first thing a viewer can reach: a row, or a folder's summary when the
    // list is grouped (the rows inside a closed group cannot take focus).
    firstFocusable: ":is(summary, button)",
    fileButton: "button[data-file-index]",
  };

  static CLASSES = {
    
  };

  static MESSAGES = {
    missingDomNodes: "Playlist component DOM nodes are missing."
  };

  #root;
  #facts = pageFacts();
  /**
   * The file of the row the viewer chose, until the page says which file it opens
   * (`chosenFile`) or the list changes. `null` when there is none.
   *
   * @type {number | null}
   */
  #requestedFileIndex = null;
  /** Which rows and folders are on the page, in their order. */
  #drawnRows = "";
  /** Each group's summary, by folder, so a name can change without a rebuild. @type {Map<string, HTMLElement>} */
  #summaries = new Map();


  /** The file asked for last: it is being opened, plays or has failed. */
  get #highlightedFileIndex() {
    return this.#requestedFileIndex ?? this.#facts.get("chosenFile");
  }

  /** @returns {ReturnType<typeof playlistRows>} The rows and folders of the list, by what is known of the release now. */
  #rows() {
    return playlistRows(this.#facts.get("files").video, playlistNaming(this.#facts.get("mediaInfo")));
  }

  #onFiles = () => {
    this.#requestedFileIndex = null;
    this.#renderList(this.#rows());
  };

  /**
   * Names from the metadata service arrived or changed. Applied to the rows
   * already on screen rather than by rebuilding them, so a group the viewer
   * opened stays open.
   */
  #onMediaInfo = () => {
    const rows = this.#rows();
    if (orderOf(rows) === this.#drawnRows) this.#applyNames(rows);
    else this.#renderList(rows);
  };

  #onChosenFile = () => {
    this.#requestedFileIndex = null;
    this.#markRows();
  };


  constructor() {
    this.#root = document.querySelector(Playlist.SELECTOR.root);

    if (!this.#root) {
      throw new Error(Playlist.MESSAGES.missingDomNodes);
    }

    this.#setupEventHandlers();
  }


  #setupEventHandlers() {
    this.#facts.listen(["files"], this.#onFiles);
    this.#facts.listen(["mediaInfo"], this.#onMediaInfo);
    this.#facts.listen(["chosenFile"], this.#onChosenFile);
    this.#facts.listen(["activeFile"], () => this.#markRows());
    document.addEventListener(APP_EVENTS.RESET_TO_PICKER, this.#onPlaylistClose);
    document.addEventListener(PLAYER_EVENTS.PANEL_CHANGED, this.#onPanelChanged);
    document.addEventListener(LOADING_EVENTS.SHOW, this.#onPlaylistClose);
    // On error only CLOSE the drawer — do not clear the file list: the error
    // screen's "Choose File" action returns the user to this playlist.
    document.addEventListener(ERROR_EVENTS.SHOW, this.#onPlaylistClose);
    this.#root.addEventListener("click", this.#onListClick);
  }

  #onPanelChanged = (event) => {
    const panel = event instanceof CustomEvent ? event.detail?.panel : null;
    if (panel !== "playlist") {
      this.#disablePlaylistMode();
      return;
    }
    if (this.#facts.get("files").video.length < 2) return;
    this.#root.hidden = false;
    this.#root.inert = false;
    this.#root.dataset.open = "true";
    const first = this.#root.querySelector(Playlist.SELECTOR.firstFocusable);
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
  };

  #onPlaylistClose = () => this.#disablePlaylistMode();

  #disablePlaylistMode() {
    this.#root.hidden = true;
    this.#root.inert = true;
    this.#root.dataset.open = "false";
  }

  /** @param {MouseEvent} event */
  #onListClick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const button = target.closest(Playlist.SELECTOR.fileButton);
    if (!(button instanceof HTMLButtonElement)) {
      return;
    }
    const fileIndex = Number(button.dataset.fileIndex);
    if (!Number.isInteger(fileIndex)) {
      return;
    }
    // Picking the highlighted file, which plays or is being opened, means
    // nothing, so the list just closes — EXCEPT when that file is the one that failed. Then re-picking it
    // is the only way to ask for it again, and swallowing the click left the
    // viewer looking at an empty player with nothing happening: "Choose File"
    // on the error screen reveals the player and opens this list, and the file
    // it highlights is precisely the one that did not load.
    const isPlayingOrOpening = this.#facts.get("activeFile") >= 0 || this.#facts.get("state") === "OPENING";
    if (fileIndex === this.#highlightedFileIndex && isPlayingOrOpening) {
      document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.CLOSE_PLAYLIST));
      return;
    }
    this.#requestedFileIndex = fileIndex;
    this.#markRows(); // immediate feedback; the file plays later
    document.dispatchEvent(
      new CustomEvent(PLAYER_EVENTS.SELECT_MEDIA_FILE, {
        detail: { fileIndex }
      })
    );
    document.dispatchEvent(new CustomEvent(PLAYER_EVENTS.CLOSE_PLAYLIST));
  };

  /** @param {ReturnType<typeof playlistRows>} rows */
  #renderList(rows) {
    this.#root.textContent = "";
    this.#drawnRows = orderOf(rows);
    this.#summaries = new Map();
    /** Rows a viewer sees without opening anything. @type {number[]} */
    const inView = [];
    const singleSeason = rows.filter(r => r.kind === "group" && r.folder.startsWith("season:")).length === 1;
    const initiallyOpenSeason = initialOpenSeason(rows, this.#highlightedFileIndex);
    for (const row of rows) {
      if (row.kind === "file") {
        this.#root.append(this.#fileItem(row.file, row.label));
        inView.push(Number(row.file?.index));
        continue;
      }
      const item = document.createElement("li");
      const fixed = singleSeason && row.folder.startsWith("season:");
      const group = document.createElement(fixed ? "section" : "details");
      const initiallyOpen = row.folder === initiallyOpenSeason;
      if (initiallyOpen) group.open = true;
      const summary = document.createElement(fixed ? "h2" : "summary");
      summary.textContent = row.label;
      this.#summaries.set(row.folder, summary);
      const files = document.createElement("ul");
      for (const member of row.files) {
        files.append(this.#fileItem(member.file, member.label));
      }
      // The episode names of a folder are wanted when it is opened, whether by
      // the viewer or because it holds what is playing.
      const memberIndexes = row.files.map((member) => Number(member.file?.index));
      group.addEventListener("toggle", () => {
        if (group.open) {
          this.#wantNames(memberIndexes);
        }
      });
      if (fixed || initiallyOpen) {
        for (const index of memberIndexes) inView.push(index);
      }
      group.append(summary, files);
      item.append(group);
      this.#root.append(item);
    }
    this.#wantNames(inView);
    this.#markRows();
  }

  /**
   * Put the names known now on the rows already built.
   *
   * @param {ReturnType<typeof playlistRows>} rows
   */
  #applyNames(rows) {
    const labels = new Map();
    for (const row of rows) {
      if (row.kind === "file") {
        labels.set(Number(row.file?.index), row.label);
        continue;
      }
      const summary = this.#summaries.get(row.folder);
      if (summary) {
        summary.textContent = row.label;
      }
      for (const member of row.files) {
        labels.set(Number(member.file?.index), member.label);
      }
    }
    for (const button of this.#root.querySelectorAll(Playlist.SELECTOR.fileButton)) {
      const label = labels.get(Number(button.dataset.fileIndex));
      if (typeof label === "string") {
        button.textContent = label;
      }
    }
  }

  /**
   * @param {number[]} fileIndexes
   */
  #wantNames(fileIndexes) {
    const wanted = fileIndexes.filter(Number.isInteger);
    if (wanted.length > 0) {
      document.dispatchEvent(new CustomEvent(MEDIA_INFO_EVENTS.WANT_FILES, { detail: { fileIndexes: wanted } }));
    }
  }

  /**
   * One row of the list.
   *
   * @param {{ index?: number }} file
   * @param {string} label - What `playlistRows` decided the row is called: the
   *   release's own repeated furniture taken off, and the folder left out inside
   *   a group.
   * @returns {HTMLLIElement}
   */
  #fileItem(file, label) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.fileIndex = String(file?.index ?? -1);
    button.textContent = label;
    item.append(button);
    return item;
  }

  /**
   * Say which row is the file that plays (`aria-current`) and highlight the one
   * asked for last (`data-highlighted`).
   */
  #markRows() {
    const activeFile = this.#facts.get("activeFile");
    const highlightedFile = this.#highlightedFileIndex;
    for (const button of this.#root.querySelectorAll(Playlist.SELECTOR.fileButton)) {
      const fileIndex = Number(button.dataset.fileIndex);
      if (fileIndex >= 0 && fileIndex === activeFile) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      const isHighlighted = fileIndex >= 0 && fileIndex === highlightedFile;
      button.toggleAttribute("data-highlighted", isHighlighted);
      // The folder holding it is opened, so the highlight is in view the next
      // time the list is. Folders the viewer opened stay open.
      const group = isHighlighted ? button.closest("details") : null;
      if (group !== null) group.open = true;
    }
  }
}

/** @param {ReturnType<typeof playlistRows>} rows */
function orderOf(rows) {
  return rows.map((row) => row.folder ?? row.file?.index).join("|");
}

function bootstrapPlaylist() {
  new Playlist();
}

if (document.readyState !== "loading") {
  bootstrapPlaylist();
} else {
  document.addEventListener("DOMContentLoaded", bootstrapPlaylist, { once: true });
}
