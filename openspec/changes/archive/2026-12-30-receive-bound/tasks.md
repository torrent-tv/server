# Tasks: A message in very many pieces cannot take the server's memory (server)

Issue torrent-tv/meta#574, stage 5. One commit (changeset: server `patch`); it builds, runs and passes the repository's full command.

- [x] 1.1 `server.js`, the options of `fastifyWebsocket`: `maxFragments` 256 and `maxBufferedChunks` 512 beside `maxPayload`, each with the source of its number. AC 5.7.
- [x] 1.2 Archive this change in the same commit.

## Acceptance

| AC 5.7 | Check |
|---|---|
| A message of 262,144 bytes in 256 fragments, and one frame of that size in up to 512 pieces | taken |
| A message in 257 fragments | closed with 1008 |
| A frame whose bytes arrive one at a time | closed with 1008 |
