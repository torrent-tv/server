## ADDED Requirements

### Requirement: A chosen soundtrack is kept when the file is opened again

The page SHALL remember a chosen soundtrack by its language and releaser. At an opening it SHALL keep the selected track when that track matches the remembered choice, also when others match it too. When the selected track does
not match, it SHALL select the first track that does; when none does, the selection SHALL stay as it is.

#### Scenario: The second of two soundtracks of one language (AC 3.7)
- **GIVEN** a film with one Russian and two English soundtracks without a releaser, and a player that cannot switch between them in place
- **WHEN** the viewer chooses the second English one, and the session is opened again for it
- **THEN** the session is started with the second English soundtrack

#### Scenario: The choice in the next episode (AC 3.7)
- **GIVEN** a viewer who chose an English soundtrack
- **WHEN** the next episode is opened, whose selected track is Russian and whose second track is English
- **THEN** the session is started with the English one
