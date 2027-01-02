## ADDED Requirements

### Requirement: Browser prediction observations retain their original scope

The browser SHALL emit bounded immutable records of its changed first-frame prediction and component facts with exact original action, revision, owner clock, and forecast revision, without changing its playback decisions. Existing current-request validation SHALL remain authoritative.

#### Scenario: A prediction is unknown or replaced before frame confirmation
- **WHEN** a required component is unavailable, an action or prediction is replaced, or a frame is not reached
- **THEN** recorded outcomes SHALL preserve that state and any earlier prediction's exact scope without inventing a numeric point.
- **AND** a later valid confirmation SHALL join a pre-frame cut through its exact action and action revision; a display event SHALL join through its exact action revision, forecast revision and overlay sequence. Confirmation time SHALL NOT replace the canonical frame timestamp, and paint uncertainty SHALL remain separate.

#### Scenario: An action or request has no applicable typed identity yet
- **WHEN** a new or revised seek is published before its exact seek association, a direct local path has no same-revision typed request, an unrelated or earlier-revision opening remains in memory, or a matched current response lacks usable timing
- **THEN** the cut SHALL include optional consumer and seek identities only with an exact current-viewer typed same-action/revision request claim, and opening generation and attempt only with an applicable qualified native same-revision opening send. Local adoption, attachment, state or direct Fetch handoff SHALL NOT authorize those opening identities.
- **AND** absent typed custody SHALL NOT replace or erase the actual local action, opening or frame observations. An independently validated admitted request SHALL retain its identity even when its capture age is unavailable; a stale, mismatched or foreign-viewer receipt SHALL NOT authorize it, and later association SHALL NOT rewrite an older cut.
