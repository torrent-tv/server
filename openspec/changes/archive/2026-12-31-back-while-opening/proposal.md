# Proposal: Back while a file is being opened

Issue torrent-tv/meta#574, stage 7 "Inside the programs", the server repository's part.

## Why

The address names a file from the moment the viewer chooses it, but Back is weighed against the file that plays. While file 2 is being opened after file 3, Back to file 3 is taken for a move within file 3: file 2 goes on opening and plays at the place of file 3. While the first file chosen from the list is being opened nothing plays, so Back to the list does nothing and the file plays. A release of one film leaves two entries, one without its file, and Back to that one is undone by the film's own address, so no single press reaches the picker.

## What Changes

- Back and Forward give up the file that is being opened and go to what the address names.
- Of several presses in a row the last one decides.
- A release of one film has one entry, and Back leaves it, also from its error screen.

## Impact

`public/components/loading/loading.js`, `public/domain/url-state.js`. The rule that going on to the next file ends the one before does not change: Back to it plays it from its start.
