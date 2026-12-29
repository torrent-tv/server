# websocket-messages — delta spec

## ADDED Requirements

### Requirement: The largest torrent a proxy takes is checked and kept

Beside the metrics of `proxy-state` named in "Every message received on a WebSocket is checked before its use", the server
SHALL keep `metrics.takesBodyBytes` and `metrics.takesListedFiles`, each a number or absent. A message with another type in
one of them SHALL be dropped whole, with the line that requirement states. A metric named in neither requirement SHALL
still not be kept.

#### Scenario: Both numbers, one or none
- **WHEN** a proxy sends a valid `proxy-state` with both numbers, with one of them or with neither
- **THEN** the message is taken, and what was sent of the two is kept beside the other metrics

#### Scenario: A wrong type
- **WHEN** one of the two is null, a text, an array, an object, a boolean or a number that is not finite
- **THEN** nothing of the message is stored, the line names the field, and the connection stays open
