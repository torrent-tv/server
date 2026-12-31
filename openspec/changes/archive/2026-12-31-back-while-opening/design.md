# Design: Back while a file is being opened

`#onHistoryNavigate` of `public/components/loading/loading.js` weighs the address against what the page shows (`decideNavigation`, `public/domain/url-state.js`). A file counts as shown only in a state of `LIVE`, where it plays or stands. While one is being opened, in the list and after a failure, none is, so a file of the address is always opened. That also holds for the second of two presses in one turn: the first has led to `OPENING`, though the file it asked for is not begun.

- **A file.** It is opened as by a click in the list: `#runPlaybackTask` ends the opening under way, and an opening asked for but not begun never begins.
- **The list, in `OPENING`.** `#giveUpOpening` closes the viewer's store for the file, stops playback with the release and its connection kept, and sends `LOADING:FILE_CHOICE_READY`, which already leads to `CHOOSING_FILE`. Then it ends `activeFile`: the file that played before lost its source when the opening began. `chosenFile` stays, so the row stays highlighted and a click on it asks for the file again.
- **The list, while a film plays or after a failure.** As before.
- **The files are not known yet.** There is no list to show and no file to go to, so the release is opened again by the new address, with `TORRENT:MAGNET_READY`, as for another release.
- **A release of one film.** Its address without a file, written before its files are known, names no list. The address of its film takes that entry over (`decideHistoryWrite`), so one press of Back leads to what was before the release. Pushed instead, the entry came back after every Back: the film went on and wrote its own address again. Where such an entry is met all the same, the opening goes on.
- **The picker.** It is shown from every state but `IDLE`. The failure of a release of one film lets the release go, so the release alone does not tell that a failure's screen stands.

No entry is added: the address is not written while playback is given up, and an opening by Back writes none (`#navigatingHistory`).

The link to share and the work in the address take `chosenFile`. It is the file the address names from the moment it is opened, and the one that failed after a failure.

## Test plan

- **Scope and risk.** What the page does on `popstate` while a file of the open release is being opened. High risk: a file given up that plays after all, and an entry added to the history, which takes Forward away. Out of scope: Back to another release (`page-facts`), and the order of the list.
- **Level and command.** Integration, the whole page over fakes: `env -C <worktree> timeout 60 node --test test/back-while-opening.test.js`. `test/fixtures/viewing-page.js` keeps the entries of the history, with Back and Forward.
- **Positive.** Back to the file that played, for an opening that waits for its plan, its session and its playlist. Back from the next file to the one before it, which plays from its start. Forward after Back, once the file before plays.
- **Negative.** Back to the list and to the picker: the file given up is let go on by the proxy and does not play in 10 s; the connection stays, and no report of the file is sent. Back before the files of the release are known: its list comes, and no file is asked for.
- **A release of one film.** One Back at each of the three stages, while the film plays and after it failed leads to the picker, and Forward opens the film at the place of its address. Back to an entry without the file, where there is one, lets the film open and adds no entry. A release of several films keeps the entry of its list. `test/url-state.test.js` holds `decideHistoryWrite` for a release without a list.
- **Boundaries.** Back twice at once: to the list, and to an earlier place of the same file. Forward at once after Back. Back over several entries at once, of which the page is told once: from the picker to the picker, and to another place of the file that plays. Files numbered from 0. Retry after the file that Back opened is refused, when another one had failed before.
- **In each case** no other file is said to play, no entry is added, and the address goes on with the film.
- **Exit.** The tests of the file pass, and those of `test/page-facts-readers.test.js` with them.
