/**
 * @file The turns of the event loop in which the messages of the fakes arrive (torrent-tv/meta#574, stage 5): one message in
 * one turn, as on a socket. The functions are those of Node itself also in a test that mocks its timers.
 */

/** Taken here, before a test mocks it. */
const nextTurn = setImmediate;
/** Turns without a message under way after which nothing more comes: what a side puts off to the end of its turn is done by then. */
const QUIET_TURNS = 3;
let underWay = 0;

/** Does this in a turn of its own. */
export function later(act) {
  underWay += 1;
  nextTurn(() => {
    underWay -= 1;
    act();
  });
}

/** Every message has arrived on both sides, the answers to them too. */
export async function settled() {
  for (let quiet = 0; quiet < QUIET_TURNS;) {
    await new Promise((resolve) => { nextTurn(resolve); });
    quiet = underWay === 0 ? quiet + 1 : 0;
  }
}

/** Every message under way has arrived; it takes no turn when there is none. */
export async function delivered() {
  while (underWay > 0) await new Promise((resolve) => { nextTurn(resolve); });
}
