# Use the measured episode to identify a series

Issue: torrent-tv/meta#624.

A file from a series can be measured against the runtime of an unrelated work
with a similar name. In the reproduced LostFilm opening, the first series card
was correct until the runtime arrived; the provider's runtime for the numbered
episode was never considered. The paired fixture uses the provider episode
lengths of 62 and 44 minutes with synthetic show aggregates, not a reconstruction
of a historical provider response.

## Requirements

- Send the duration and exact ordinary episode marker of the same file when
  available. Do not treat a single file as a season pack or infer a scope
  from an ambiguous marker.
- Within the existing identification deadline, add at most five season reads
  for competing series. Use the exact episode runtime if valid; otherwise
  retain the existing aggregate or leave runtime unknown. Direct catalogue
  lookups of a series with a measured episode use the same exact runtime before
  checking compatibility. Share the versioned cache with episode matching and
  keep that response's schema.
- Score a series work year only when the container supplies its own series
  title and valid season and episode numbers with separate work and item dates.
  Do not treat an unscoped container date, episode year or filename year as
  the premiere. A descriptor date only resolves tied known
  years on either side of it. Keep the existing weights and runtime threshold.
- Keep episode matches, artwork and address on the accepted catalogue work.
  Reject stale matches and name fallback as proof of a hash identity. A hash
  lookup must still refer to the active file and not conflict with the current
  explicit container ID, even before the container lookup resolves. Keep
  legitimate later corrections and emit one bounded switch record without
  raw evidence values.
