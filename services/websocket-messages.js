/**
 * @file How a WebSocket of this server takes a message: the text is read, its
 * fields are checked against the table of its socket, and only then is it
 * handed on (`openspec/specs/websocket-messages`). The handover between two
 * instances (`instance-role.js`) holds its own tables. The page's signalling
 * socket (`page-stores.js`) and the proxy tunnel (`proxy-tunnel-server.js`)
 * read by the contract and share only what happens when a handler fails.
 */

/** How much of an unknown type a log line holds (`openspec/specs/websocket-messages`). */
const LOGGED_TYPE_LENGTH = 64;

/**
 * A field as the log names it, and whether the message it is in may hold what
 * it holds. The checks of one message run in order and stop at the first that
 * fails, so a check may rely on the ones before it.
 *
 * @typedef {[field: string, accepts: (message: any) => boolean]} FieldCheck
 */

/** @param {unknown} value */
export const isText = (value) => typeof value === "string";

/**
 * The same check for a field that may be absent.
 *
 * @param {(value: unknown) => boolean} accepts
 * @returns {(value: unknown) => boolean}
 */
export const optional = (accepts) => (value) => value === undefined || accepts(value);

/**
 * The first field that holds what it may not, or `null` when there is none.
 *
 * @param {FieldCheck[]} checks
 * @param {unknown} message
 * @returns {string | null}
 */
function wrongField(checks, message) {
  return checks.find(([, accepts]) => !accepts(message))?.[0] ?? null;
}

/** @param {{ type: string }} message */
const loggedType = ({ type }) => JSON.stringify(type.slice(0, LOGGED_TYPE_LENGTH));

/**
 * Read a text as a JSON object with a text `type`.
 *
 * @param {Buffer | string} rawData
 * @returns {{ type: string } | null}
 */
function readMessage(rawData) {
  try {
    const message = JSON.parse(rawData.toString());
    return isText(message?.type) ? message : null;
  } catch {
    // silent-ok: the caller logs a text that is no message.
    return null;
  }
}

/**
 * A handler whose error ends with its message, so that no message ends the
 * process. The first one that fails writes a line, later ones nothing.
 *
 * @param {object} options
 * @param {string} options.name - How the log lines of this socket begin.
 * @param {(message: any) => void} options.handle
 * @returns {(message: { type: string }) => void}
 */
export function withFailureLogged({ name, handle }) {
  let isLogged = false;
  return (message) => {
    try {
      handle(message);
    } catch (error) {
      if (isLogged) return;
      isLogged = true;
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`${name}: message failed (${loggedType(message)}: ${JSON.stringify(reason)})`);
    }
  };
}

/**
 * How the messages of one socket end. `take` hands a message that passes the
 * checks to `handle`; any other is dropped whole. The first message dropped
 * writes one line, later ones nothing.
 *
 * @param {object} options
 * @param {string} options.name - How the log lines of this socket begin.
 * @param {(message: any) => void} options.handle
 * @returns {{ drop: (reason: string) => void, take: (message: { type: string }, checks: FieldCheck[]) => void }}
 */
function createMessageHandling({ name, handle }) {
  const give = withFailureLogged({ name, handle });
  let dropLogged = false;

  const drop = (reason) => {
    if (dropLogged) return;
    dropLogged = true;
    console.log(`${name}: message dropped (${reason})`);
  };

  const take = (message, checks) => {
    const field = wrongField(checks, message);
    if (field === null) give(message);
    else drop(`${loggedType(message)}: ${field}`);
  };

  return { drop, take };
}

/**
 * Hand every accepted message of a socket to `handle`. The socket stays open
 * whatever it receives.
 *
 * @param {import("ws").WebSocket} socket
 * @param {object} options
 * @param {string} options.name - How the log lines of this socket begin.
 * @param {Map<string, FieldCheck[]>} options.types - The types the socket takes, with their checks.
 * @param {(message: any) => void} options.handle
 * @returns {void}
 */
export function onCheckedMessage(socket, { name, types, handle }) {
  const { drop, take } = createMessageHandling({ name, handle });
  socket.on("message", (rawData) => {
    const message = readMessage(rawData);
    if (!message) {
      drop("no type");
      return;
    }
    const checks = types.get(message.type);
    if (!checks) {
      drop(`${loggedType(message)}: unknown type`);
      return;
    }
    take(message, checks);
  });
}
