## ADDED Requirements

### Requirement: A reconnect that keeps the player restates the file and the subtitle choice

After each reconnect that keeps the player, the page SHALL name the viewer's file and position to the proxy, and, once that is
answered, the subtitle choice last told in this file, off included. Until the choice of an embedded track is answered the page SHALL
treat it as unanswered. While another file is being opened it SHALL restate nothing. A failure of either SHALL NOT fail the reconnect and SHALL NOT leave a gate waiting.

#### Scenario: An embedded track after a seamless reconnect (AC5)
- **GIVEN** a playing viewer at 600 s with an embedded track the proxy recorded
- **WHEN** the connection is lost and the seamless reconnect keeps the player
- **THEN** the page posts `/api/playback-plan` with the file, the viewer and position 600, without `wantsToPlay` and `waitForReady`,
  and after its answer posts the embedded track to `/api/subtitles`
- **AND** a seek made before that answer is held with `subtitles-pending`

#### Scenario: A seek while the source is being registered (AC5)
- **GIVEN** a reconnect at 600 s whose source registration is unanswered
- **WHEN** the viewer seeks to 1200 s and the registration is then answered
- **THEN** the page posts `/api/playback-plan` with position 1200

#### Scenario: The other two paths (AC5)
- **WHEN** the page moves to a second connection, or starts the session again under the kept player
- **THEN** the same two requests follow, on the new connection

#### Scenario: A choice replaced before it was sent (AC5)
- **GIVEN** two choices made one after the other while an earlier request is unanswered
- **THEN** only the last one is posted

#### Scenario: Subtitles are off, or a downloaded file is shown (AC5)
- **GIVEN** a viewer whose subtitles are off, or who watches a downloaded file
- **WHEN** a reconnect keeps the player
- **THEN** the file is named, `off: true` is posted once it is answered, and no gate waits for it

#### Scenario: No subtitle choice was told in this file (AC5)
- **GIVEN** no subtitle choice was told in the open file
- **WHEN** a reconnect keeps the player
- **THEN** the file is named, no subtitle choice is posted, and the log names the choice as `none`

#### Scenario: Another file is being opened (AC5)
- **GIVEN** another file is being opened while the one before is on screen
- **WHEN** a reconnect keeps the player
- **THEN** the reconnect names neither the file on screen before nor its subtitle choice

#### Scenario: The proxy refuses (AC5)
- **WHEN** either request is refused or fails
- **THEN** the reconnect stands, no gate waits for the choice, and the log names what was refused: the file, the choice or both

#### Scenario: The viewer chooses another track meanwhile (AC5)
- **GIVEN** the file's statement is unanswered
- **WHEN** the viewer chooses another embedded track
- **THEN** only the new choice is posted, after the file is named, the old one's answer changes nothing, and the log names the
  restated choice as `replaced`
