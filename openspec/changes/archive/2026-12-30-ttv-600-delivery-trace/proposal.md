# Observe the browser's delivery and buffer lifetimes

Issue torrent-tv/meta#600; paired proxy change extends the existing shared
actual-evidence contract. The page will record the real loader gate, validated
body, selected stream, timing dependency, parsing and buffer queue/execute/ack
boundaries. A browser is the owner of this observation, not of proxy production
or wire internals. Distinguish trial operations and original viewer intent
without changing when to fetch, retry, release, play, or forecast.
