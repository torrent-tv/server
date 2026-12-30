## REMOVED Requirements

### Requirement: The page follows the proxy's advice from its messages

**Reason**: The advice is a fact of the proxy's store.
**Migration**: "The page follows the proxy's advice from its store".

### Requirement: The page rebuilds a session the proxy says is gone

**Reason**: The live sessions are a fact of the proxy's store.
**Migration**: "The page rebuilds a session that has left the proxy's store".

## ADDED Requirements

### Requirement: The page follows the proxy's advice from its store

The page SHALL read `advice` from the `viewing.sync` replica of the connection in use, once that replica is synchronized and names the open file's store, and SHALL give a changed one to the code that follows the proxy's quality request
(`#noteEffectiveQuality`). It SHALL ignore the advice for a session it does not hold.

#### Scenario: The proxy asks for a lower height (AC 4.1)
- **GIVEN** a playing session in automatic quality
- **WHEN** `advice` for that session has `requestedHeight: 720`
- **THEN** the page prepares the 720 variant as it does for the same value read from a progress answer
- **WHEN** `advice` has `requestedHeight: 0`
- **THEN** the page drops the move it was preparing

#### Scenario: The advice changes while the page is away (AC 4.1)
- **WHEN** the control connection is lost, `advice` changes, and the connection is made again
- **THEN** the page follows the present advice, with no request of its own for it

#### Scenario: Another session (AC 4.1)
- **WHEN** `advice` names a session the page does not hold
- **THEN** nothing changes

### Requirement: The page rebuilds a session that has left the proxy's store

The page SHALL take a session for ended when one value of `sessions` has its id and a later value of the same store has not. For a session it holds it SHALL then forget it and rebuild playback at the same position. A store with another id SHALL
conclude nothing about the sessions of the one before. A session the page released itself SHALL not be taken for ended.

#### Scenario: The proxy disposes the session (AC 4.1)
- **WHEN** the held session leaves `sessions`
- **THEN** `SESSION_EVENTS.GONE` is dispatched once and the held session is forgotten

#### Scenario: It ends while the page is away (AC 4.1)
- **WHEN** the control connection is lost, the proxy disposes the session, and the connection is made again
- **THEN** the same happens at the synchronization

#### Scenario: A restarted proxy (AC 4.1)
- **WHEN** a new store has `sessions` without the held one
- **THEN** nothing is concluded from it, and the page's request for the session's progress decides

#### Scenario: Released and started again (AC 4.1)
- **WHEN** the page releases a session and starts one that gets the same id
- **THEN** a value of `sessions` without the id that arrives late ends nothing

#### Scenario: An unchanged value after a release (AC 4.1)
- **WHEN** the page releases a session, and `sessions` is read again unchanged, after another fact changed or the control connection was made again
- **THEN** the released id is not held again by what the page reads, and its later absence ends nothing

#### Scenario: Limit, started again with no value between
- **WHEN** an id is released and started again with no value of `sessions` between, and then ends
- **THEN** `sessions` does not tell it; the 404 of its next piece finds it
