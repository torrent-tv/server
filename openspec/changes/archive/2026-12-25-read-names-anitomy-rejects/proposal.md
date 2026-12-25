# Proposal: Read a name that anitomy cannot

Issue: torrent-tv/meta#583, AC6.

## Why

`anitomy` 0.0.35 throws `TypeError` on some names that begin with `&` or `+`
and one more character, such as `&a` (`appendTokenTo`, its
`dist/index.mjs:1601`). `parseReleaseName` lets it through, so one such file
name or AniList title fails the whole request.

## What changes

A name on which `anitomy` throws is read from the other evidence, as if
`anitomy` had stated nothing.
