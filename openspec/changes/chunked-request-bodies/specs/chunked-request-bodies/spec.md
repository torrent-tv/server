# chunked-request-bodies — delta spec (client)

## ADDED Requirements

### Requirement: Large request bodies are sent in chunks

The browser SHALL send a request as one `http.request` followed by its body in
binary frames of at most 64 KiB (the response frame layout mirrored), applying
backpressure via the channel's buffered amount when the body takes more than one
frame. A request without a body SHALL be the `http.request` alone.

#### Scenario: Multi-season torrent registers
- **WHEN** the user picks a file from a torrent whose base64 source body is
  ~560 KB
- **THEN** registration succeeds via chunked frames and playback proceeds;
  no "message larger than max-message-size" error exists on this path

#### Scenario: Small requests
- **WHEN** a request's body fits one frame, or is absent
- **THEN** the `http.request` and its one last frame go out in the same call, or
  the `http.request` alone

#### Scenario: Abort mid-send
- **WHEN** the request's AbortSignal fires while body frames remain
- **THEN** the writer stops, one `http.cancel` is sent best-effort, and the
  promise rejects with the AbortError as today
