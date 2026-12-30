# Tasks: The tunnels in the identity challenge have a bound (server)

Issue torrent-tv/meta#574, stage 5. One commit (changeset: server `patch`); it builds, runs and passes the repository's full command.

- [x] 1.1 `services/proxy-tunnel-server.js`, called from `routes/ws/proxy-tunnel/get.js`: the count of the sockets in the challenge and the refusal of the next one, through `closeSocket` with 1013 `server full` and one line. AC 5.8.
- [x] 1.2 `README.md`: the limit beside the other limits of a tunnel.
- [x] 1.3 Archive this change in the same commit.

## Acceptance

| AC 5.8 | Check |
|---|---|
| 100 sockets wait and another connects | closed with 1013, one line |
| One of the 100 is registered, refused, timed out or closed | exactly one more is taken |
| 100 proxies connect at once and prove | all registered |
