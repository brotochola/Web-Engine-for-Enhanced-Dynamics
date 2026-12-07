import WEED from '/src/index.js';
import { Dot } from './dot.js';

const { CustomWorker, Scene } = WEED;

// How long each request works, on purpose: far longer than a frame.
const WORK_MS = 100;

/**
 * Answers dots' requests. The scene declares it with `count: 2`: two copies, each a worker of its own. It has no
 * update(), so it runs no frames: it wakes only when a message arrives.
 *
 * `SlowMathWorker.send({ dot, n })` with no copy named goes to the copy with the fewest unfinished messages;
 * `SlowMathWorker.send(data, 1)` goes to copy 1. Either way the game stays at 60 fps while a copy works.
 */
export class SlowMathWorker extends CustomWorker {
  onMessage({ dot, n }) {
    const result = slowSum(n, WORK_MS);
    // The way back: the dot gets this copy's number (sendFast carries numbers, through its logic worker's inbox) and
    // flashes in this copy's colour; the scene on the page gets an object (Scene.send) for its HTML line.
    Dot.sendFast(this.workerIndex, dot);
    Scene.send({ answeredBy: this.workerIndex, dot, result });
  }
}

/** Sums sin(n + k) for `ms` milliseconds: a stand-in for real slow work (a path search, a level generator). */
function slowSum(n, ms) {
  const until = performance.now() + ms;
  let sum = 0;
  let k = 0;
  while (performance.now() < until) {
    for (let j = 0; j < 1000; j++, k++) sum += Math.sin(n + k);
  }
  return sum;
}
