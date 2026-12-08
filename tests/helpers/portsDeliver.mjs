// N-517: a test that posts on a MessagePort and reads what arrived cannot wait a fixed time for it. A fixed 20 ms was
// too short on a loaded or ARM VM (Windows ARM and Linux ARM, measure:all of v0.17.0), and a longer one makes every
// run slow. This waits for the arrival itself, with a deadline, so the test's own assertions say what is missing.

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Let the MessagePorts (or a worker's async work) deliver what was posted: until `arrived()` holds (at most `limitMs`,
 * 5 s), then `settleMs` more (20 ms), for a message that should not arrive, or one too many, to show itself. When the
 * deadline passes `arrived()` is still false and the caller's assertions fail on what is missing.
 * @param {() => boolean} arrived whether everything the test expects has come
 * @param {number} [settleMs] the wait after it holds
 * @param {number} [limitMs] the deadline
 */
export async function portsDeliver(arrived, settleMs = 20, limitMs = 5000) {
  const end = Date.now() + limitMs;
  while (!arrived() && Date.now() < end) await delay(5);
  await delay(settleMs);
}
