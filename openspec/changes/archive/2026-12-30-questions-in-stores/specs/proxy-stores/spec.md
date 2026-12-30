## ADDED Requirements

### Requirement: A question is an entry that ends

The server SHALL ask a proxy whether it could serve a file by an entry in `questions`, with `width`, `height`, `fps`, `bitrateKbps`, `codec`, `bitDepth`, `sourceKey` and `fileIndex` and nothing else. The entry SHALL leave when its verdict has come, when the proxy's
last tunnel closes, or after 2 000 ms with one line.

#### Scenario: Many questions (AC 5.1)
- **WHEN** 10 000 questions have been answered
- **THEN** the merge content of each of the two stores is at most 1 byte longer than after one

#### Scenario: The tunnel is renewed (AC 5.1)
- **WHEN** the tunnel is replaced while a question is open
- **THEN** the question ends with the verdict that comes over the other tunnel

#### Scenario: The proxy leaves
- **WHEN** its last tunnel closes with a question open
- **THEN** the question ends at once without an answer

### Requirement: The open questions of a proxy are bounded

A proxy SHALL have at most 32 open questions (chosen), each of at most 4 000 bytes. One more SHALL be refused with a line, and that proxy SHALL count as one that did not answer. The route SHALL answer 503 when no proxy was asked and at least one of them was at that bound.

#### Scenario: Every proxy is at its bound (AC 5.1)
- **WHEN** the only proxy has 32 open questions and the page asks
- **THEN** the route answers 503

### Requirement: Nothing of the old form is read on the tunnel

Every message of a tunnel SHALL be an event of the contract. A text without `specversion` SHALL be dropped with one `[contract] dropped` line.

#### Scenario: An old message (AC 5.5)
- **WHEN** a proxy sends `{ "type": "proxy-state" }`
- **THEN** it is dropped with `reason=type`
