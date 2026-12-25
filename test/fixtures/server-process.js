/**
 * @file `server.js` as a child process of a test, on a port of its own.
 */

import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const serverEntry = fileURLToPath(new URL("../../server.js", import.meta.url));
const systemPort = new URL("./listen-on-system-port.js", import.meta.url).href;

/**
 * Start `server.js` and wait until its output matches `ready`. A server that
 * ends before that rejects with its output. The server is killed when the test
 * ends.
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
  const child = spawn(process.execPath, [...[systemPort, ...preload].flatMap((module) => ["--import", module]), serverEntry],
    { env, stdio: ["ignore", "pipe", "pipe"] });
  const exited = once(child, "exit");
  t.after(async () => {
    child.kill("SIGKILL");
    await exited;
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
