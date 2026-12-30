/**
 * @file `server.js` as a child process of a test, on a port of its own.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const serverEntry = fileURLToPath(new URL("../../server.js", import.meta.url));
const systemPort = new URL("./listen-on-system-port.js", import.meta.url).href;
const problemWatch = new URL("./problem-watch.js", import.meta.url).href;

/** The servers that run now. A cleanup that fails ends the cleanups after it, so the one that fails stops every server first. */
const running = new Set();

/**
 * Start `server.js` and wait until its output matches `ready`. A server that
 * ends before that rejects with its output. The server is killed when the test
 * ends, and an error answer of it that is not a problem fails the test.
 *
 * @param {{ after: (stop: () => Promise<void>) => void }} t
 * @param {object} options
 * @param {NodeJS.ProcessEnv} options.env - The whole environment, without `PORT`.
 * @param {RegExp} [options.ready]
 * @param {string[]} [options.preload] - Modules loaded before `server.js`.
 * @returns {Promise<{ port: number, child: import("node:child_process").ChildProcess, exited: Promise<unknown>, output: () => string }>}
 *   `port` is the one this server said it listens on; `output` what it has written so far.
 */
export async function startServerProcess(t, { env, ready = /^\[instance .*\] serving v/m, preload = [] }) {
  const child = spawn(process.execPath, [...[systemPort, problemWatch, ...preload].flatMap((module) => ["--import", module]), serverEntry],
    { env, stdio: ["ignore", "pipe", "pipe"] });
  running.add(child);
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill("SIGKILL");
    await exited;
    running.delete(child);
    const others = output.match(/^\[test\] not a problem: .*$/gm) ?? [];
    if (others.length > 0) for (const other of running) other.kill("SIGKILL");
    assert.deepEqual(others, [], "error answers that are not a problem");
  });
  let output = "";
  await new Promise((resolve, reject) => {
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        output += chunk;
        if (ready.test(output)) resolve();
      });
    }
    child.once("error", reject);
    child.once("close", (code, signal) => reject(new Error(`the server ended with ${code ?? signal} before it was ready\n${output}`)));
  });
  const port = Number(/^\[test\] listening on port (\d+)$/m.exec(output)?.[1]);
  if (!port) throw new Error(`the server did not say its port\n${output}`);
  return { port, child, exited, output: () => output };
}

/**
 * A peer instance that does not answer: its port is held for the whole test, so
 * no other server is there, and it ends every connection.
 *
 * @param {{ after: (stop: () => void) => void }} t
 * @returns {Promise<string>} Its address, as `SERVER_PEER` takes it.
 */
export async function silentPeer(t) {
  const peer = createServer((socket) => { socket.destroy(); });
  t.after(() => { peer.close(); });
  peer.listen(0, "127.0.0.1");
  await once(peer, "listening");
  return `127.0.0.1:${peer.address().port}`;
}

/** A peer that serves the version `version` and answers nothing after its state. */
export async function startPeer(t, version) {
  const peer = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  t.after(() => {
    for (const client of peer.clients) client.terminate();
    peer.close();
  });
  peer.on("connection", (socket) => {
    socket.on("message", (data) => {
      if (JSON.parse(String(data)).type === "hello") {
        socket.send(JSON.stringify({ type: "state", state: "serving", slot: "a", version }));
      }
    });
  });
  await once(peer, "listening");
  return `127.0.0.1:${peer.address().port}`;
}
