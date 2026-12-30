# Proposal: What a proxy says of itself is read from its store (server)

Issue: torrent-tv/meta#574, stage 5, acceptance criteria 5.1, 5.2 and 5.3. The proxy is the change `server-stores-own-facts` in the proxy repository; its `design.md` holds the stores of the whole
stage and the order of releases.

## Why

The server keeps what a proxy says in maps of its own, fed by messages: `states`, `reportedEndpoints` (`services/proxy-tunnel-server.js:259, 293, 414-428`). They belong to one connection, so a message that
came before the registration, or on the connection that was just replaced, is lost or is taken by a rule of its own.

What the viewer gets: the server chooses their proxy by what the proxy says now, also right after a release of the server or a renewal of the tunnel.

## What changes

- `services/proxy-stores.js`, new: one pair of stores for each proxy with a registered tunnel, read by everything that reads the state or the address today.
- A proxy is connected as long as one of its registered tunnels is open.
- `server-moving` becomes the fact `leaving`.

## Impact

- Code: `services/`, `routes/ws/proxy-tunnel/get.js`, `server.js`, `package.json` (contract). Alone this commit builds and passes, but offers and questions still go in their old form, which the proxy of this contract does not take:
  the commits of the stage are merged and released together.
- The first three commits here (`proxy-facts-from-store`, `signalling-in-stores`, `questions-in-stores`) can be dropped only newest first, each with its counterpart in the proxy repository, because each reads or writes a store that the other side has only with its commit.
