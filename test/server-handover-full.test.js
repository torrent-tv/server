/**
 * @file A release when the new instance has no place for every proxy (torrent-tv/meta#574, AC 5.1; `server-handover`,
 * `server-limits`). Two `server.js` processes on 127.0.0.1: the old one holds as many proxies as a server takes, and one more
 * takes a place at the new one first, where nginx sends it while the old one refuses tunnels. The proxies are `ws` clients
 * that move when the test says so. No torrent.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { eventFrom, isEvent, proxySource } from "./fixtures/contract-events.js";
import { silentPeer, startServerProcess } from "./fixtures/server-process.js";
import { clientOf, readBy, until } from "./fixtures/signalling-wire.js";

const BOUND = { timeout: 60_000 };
/** The most proxies of one server (`server-limits`). */
const MOST_PROXIES = 100;
const HOST = "webauth.courses";
const FULL = [1013, "server full"];

function startSlot(t, { slot, peer, ready }) {
  const env = { ...process.env, SERVER_SLOT: slot, SERVER_PEER: peer, SERVER_PUBLIC_HOST: HOST, SERVER_CACHE_DIR: "", TMDB_READ_TOKEN: "" };
  for (const name of ["PROXY_TOKEN", "STATIC_VOLUME_DIR", "STATIC_RELEASE"]) delete env[name];
  return startServerProcess(t, { env, ready });
}

async function stateOf({ port }) {
  return (await (await fetch(`http://127.0.0.1:${port}/healthz`)).json()).instance.state;
}

/** A proxy without a key. */
const legacy = (id) => ({ id });

/** A proxy with a key. */
function keyed() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const id = `k1-${createHash("sha256").update(raw).digest("hex")}`;
  return { id, proof(challenge) {
    const text = `torrent-tv proxy tunnel v1\n${challenge.data.nonce}\n${HOST}`;
    return eventFrom(proxySource(id), "identity.proof", {
      publicKey: raw.toString("base64url"), signature: sign(null, Buffer.from(text), privateKey).toString("base64url")
    }, { causationid: challenge.id });
  } };
}

/**
 * A tunnel of this proxy. For a proxy with a key, `challenged` resolves with the challenge, and `proves` answers it and waits
 * until the server has read the answer.
 */
async function tunnel(t, { port }, proxy) {
  const challenge = Promise.withResolvers();
  const client = await clientOf(t, `ws://127.0.0.1:${port}/ws/proxy-tunnel`, {
    headers: { "x-proxy-id": proxy.id, "x-proxy-follows-moves": "1" },
    stores: { uses: (socket) => { socket.on("message", (data) => {
      const message = JSON.parse(String(data));
      if (isEvent(message, "identity.challenge")) challenge.resolve(message);
    }); } }
  });
  client.challenged = challenge.promise;
  client.proves = async () => {
    client.send(JSON.stringify(proxy.proof(await challenge.promise)));
    await readBy(client);
  };
  return client;
}

for (const [when, last] of [["before the challenge", () => legacy("the-last-mover")], ["after its proof", keyed]]) {
  test(`a release ends when the new instance refuses the last proxy that moves ${when}`, { ...BOUND }, async (t) => {
    const isKeyed = when === "after its proof";
    const a = await startSlot(t, { slot: "a", peer: await silentPeer(t) });
    const movers = [...Array.from({ length: MOST_PROXIES - 1 }, (_, n) => legacy(`mover-${n}`)), last()];
    const atA = await Promise.all(movers.map((proxy) => tunnel(t, a, proxy)));
    if (isKeyed) await atA.at(-1).proves();
    await readBy(...atA);

    // A full instance that serves takes over from nobody, and says nothing of its refusals to a peer.
    const said = [];
    const link = await clientOf(t, `ws://127.0.0.1:${a.port}/internal/hand-over`,
      { stores: { uses: (socket) => { socket.on("message", (data) => { said.push(JSON.parse(String(data)).type); }); } } });
    link.send(JSON.stringify({ type: "hello", slot: "x", version: "0.0.0" }));
    await until(() => said.length === 1, "the state of slot a");
    const newcomer = legacy("the-newcomer");
    assert.deepEqual(await (await tunnel(t, a, newcomer)).ended, FULL);
    await readBy(link);
    assert.deepEqual(said, ["state"]);
    link.close();

    const b = await startSlot(t, { slot: "b", peer: `127.0.0.1:${a.port}`, ready: /^\[server\] Token validation/m });
    const states = async () => [await stateOf(b), await stateOf(a)].join();
    const output = () => `${b.output()}\n${a.output()}`;
    await until(async () => await states() === "taking-over,handing-over", "the hand-over", output);

    const move = async () => {
      await readBy(...await Promise.all(movers.slice(0, -1).map((proxy) => tunnel(t, b, proxy))));
    };
    const arrive = async (proxy) => {
      const client = await tunnel(t, b, proxy);
      await readBy(client);
      return client;
    };
    let first, mover;
    if (isKeyed) {
      // The last mover has its challenge while a place is free, and the newcomer takes it before the proof.
      await move();
      mover = await tunnel(t, b, movers.at(-1));
      await mover.challenged;
      first = await arrive(newcomer);
    } else {
      first = await arrive(newcomer);
      await move();
    }
    // The new instance is full and has refused nothing, and one proxy still waits.
    assert.equal(await states(), "taking-over,handing-over");

    if (isKeyed) await mover.proves();
    else mover = await tunnel(t, b, movers.at(-1));
    assert.deepEqual(await mover.ended, FULL);
    await until(async () => await states() === "serving,standby", "the end of the release", output);
    assert.deepEqual(await atA.at(-1).ended, [1012, "server restart"]);
    assert.equal(first.readyState, 1);
    const listed = await (await fetch(`http://127.0.0.1:${b.port}/api/proxy-clients/health`)).json();
    assert.ok(JSON.stringify(listed).includes(newcomer.id));
  });
}
