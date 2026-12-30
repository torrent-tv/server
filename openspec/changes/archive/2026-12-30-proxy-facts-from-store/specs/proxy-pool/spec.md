## REMOVED Requirements

### Requirement: What a proxy says of itself is taken only from its current tunnel

**Reason**: The proxy's facts are in one store that every tunnel of it carries, so an event of an older tunnel is as good as one of the newer (`proxy-stores`). The round trip is still that of the newest tunnel.
**Migration**: None. A `signal` and a `can-serve-response` are taken from an older tunnel until `signalling-in-stores` and `questions-in-stores` replace them.

## ADDED Requirements

### Requirement: The round trip is that of the newest tunnel

The server SHALL take a `link.ping` and a `link.echo` only from the newest registered tunnel of a proxy.

#### Scenario: An echo on the older tunnel (AC 5.2)
- **WHEN** a `link.echo` arrives on the earlier connection after the newer one registered
- **THEN** the round trip stays what the newer connection gave, and no line is written
