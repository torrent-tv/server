## ADDED Requirements

### Requirement: A file opening from its web seed outlives the connection to the proxy

This requirement takes precedence over the automatic reconnect for an opening that can proceed directly from its web seed. When the proxy connection is lost while the element is loading the file being opened from its web seed, the page SHALL leave the ongoing media load in place. If an address for that file is available but has yet to attach, the page SHALL restart the opening of the same file at its requested start position without waiting for a proxy. The page SHALL log its decision, release the lost connection, and try to connect again in the background without showing a reconnect or connection-lost screen or asking for local-network permission.

If the direct opening then fails, the page SHALL try its proxy route. When no connection to a proxy can be made, the page SHALL show the existing no-source text and offer Retry for the same file and position. A reconnect after a further proxy loss in that opening, and Retry with a proxy available, SHALL open the file through the proxy while the direct source remains unavailable.

The automatic reconnect SHALL still apply when the opening has no direct web-seed address for the selected file or already needs the proxy because the browser cannot play it directly.

#### Scenario: An attached source completes without a proxy (AC 1)

- **WHEN** the proxy connection is lost after the selected file's web-seed address is attached and before playback starts, and no proxy comes for 400 s
- **THEN** the file plays as soon as the web seed gives it and the connection-lost screen does not appear

#### Scenario: A pending direct opening starts again (AC 1)

- **WHEN** the proxy connection is lost while the selected file's web-seed probe is pending
- **THEN** the page starts the same file directly without waiting for a proxy, even if the element holds the previous file's address

#### Scenario: A proxy comes during direct recovery (AC 2)

- **WHEN** a proxy comes 30 s after the loss
- **THEN** one media association and one control association are connected in the background and no reconnect or error screen comes

#### Scenario: The direct source fails (AC 3)

- **WHEN** the direct source fails during the opening after loss
- **THEN** the page opens the file through a proxy when one is available, or shows the no-source text with Retry when no connection can be made
- **AND** Retry with a proxy available opens the file through it while the seed still fails

#### Scenario: The opening already requires a proxy (AC 4)

- **WHEN** the connection is lost during an opening without a web-seed address for that file, or after the browser could not play the file from its address
- **THEN** the automatic reconnect takes its usual path for that opening
