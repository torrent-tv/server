## ADDED Requirements

### Requirement: Optional opening diagnostics do not change signalling routing

The relay MAY assign an opaque opening nonce on a forwarded offer whose browser sets `openingTrace: true`. The relay SHALL strip malformed or browser-assigned diagnostics and SHALL send the nonce in the answer only after matching the exact browser socket, current tunnel and connection role. The old offer SHALL NOT be queued when a proxy is offline. The diagnostic match SHALL NOT decide whether to route the ordinary offer or answer.

#### Scenario: A browser resends after proxy recovery

- **WHEN** the browser sends a new offer after the existing reconnection notification
- **THEN** the actual forward gets a new nonce and the preceding offline attempt is not a forward

#### Scenario: An answer carries a crossed, stale or already consumed nonce

- **WHEN** the sender does not own that nonce's current browser, tunnel and connection role
- **THEN** the ordinary answer follows the existing route without the nonce or a diagnostic match

#### Scenario: An untraced offer replaces the current traced offer

- **WHEN** the relay accepts a replacement offer for the same browser session and role, even if its target is offline
- **THEN** the old diagnostic association SHALL be retired without changing the ordinary routing, and invalid messages SHALL NOT retire an association.
