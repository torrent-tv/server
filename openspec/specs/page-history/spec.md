# page-history Specification

## Purpose

What the browser's Back and Forward do on the page.

## Requirements

### Requirement: Back and Forward go to what the address names while a file is being opened

When the viewer presses Back or Forward while a file of a release is being opened, the page SHALL give that opening up and go to what the address then names: a file of the release at the place of the address, the list of its files when the address names none, or the picker when it names no release. The file given up SHALL NOT play. The page SHALL add no entry to the browser's history by it, and the address SHALL go on with the file that plays. Of several presses in a row the last one SHALL decide. A release of one film has no list, so its opening SHALL go on when the address names no file. Such a release SHALL have one entry: the address of its film SHALL take the place of the one written before its files were known.

#### Scenario: Back to the file that played (AC 7)
- **WHEN** file 3 played to 105 s, file 2 is being opened and the viewer presses Back
- **THEN** file 3 plays from 105 s, file 2 never does, and the address names file 3

#### Scenario: Back to the list (AC 7)
- **WHEN** the first file chosen from the list is being opened and the viewer presses Back
- **THEN** the list is shown, no file plays, no row has `aria-current`, and a click on the row of that file opens it

#### Scenario: Back from the file of a link (AC 7)
- **WHEN** the file of a link opened from the picker is being opened and the viewer presses Back
- **THEN** the picker is shown and the file does not play

#### Scenario: Back from a release of one film (AC 7)
- **WHEN** a release of one film was opened from the picker, its film is being opened, plays or has failed, and the viewer presses Back once
- **THEN** the picker is shown and nothing plays, and Forward opens the film at the place of its address

#### Scenario: Back before the files of the release are known (AC 7)
- **WHEN** a release is being opened with a file, its files are not known yet, and Back leads to its address without one
- **THEN** the release is opened with its list, and the file does not play

#### Scenario: Back twice (AC 7)
- **WHEN** the viewer presses Back twice at once while a file is being opened
- **THEN** the page goes to the entry two before: to the list, or to the place of a file, also when that file is the one being opened

#### Scenario: Forward after Back (AC 7)
- **WHEN** the viewer presses Forward after such a Back, at once or once the file before plays
- **THEN** the file that was given up is opened and plays
