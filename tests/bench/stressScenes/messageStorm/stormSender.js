import WEED from '/src/index.js';

const { GameObject, SharedResource } = WEED;

/**
 * What the storm's receivers counted, for the scene's probe: delivered[w] the messages logic worker w delivered before
 * its last ticks, road[0] the way they were sent (ROAD_*). Plain writes: a probe, read by the page now and then.
 */
export class StormStats extends SharedResource {}

export const ROAD_SEND_TO = 0;
export const ROAD_SEND_FAST = 1;
export const ROAD_SEND = 2;

const params = WEED.params;
const KIND = params?.get('kind') === 'send' ? 'send' : 'fast';
/** Messages each sender sends a frame (?k=). */
export const MESSAGES_PER_SENDER = Math.max(1, parseInt(params?.get('k') ?? '', 10) || 8);

/**
 * The road this engine offers: records of any length (StormSender.sendFast) or structured clones (StormSender.send)
 * on an engine with DX-MESSAGES, today's sendTo with a name and four numbers before it (the A side of an ABAB).
 */
const HAS_SEND_FAST = typeof GameObject.sendFast === 'function';
export const ROAD = !HAS_SEND_FAST ? ROAD_SEND_TO : KIND === 'send' ? ROAD_SEND : ROAD_SEND_FAST;

// Per logic worker (each has its own copy of this module). The checksum and the generator's state live in typed
// arrays: a double or a full 32-bit integer in a module variable is a heap number made at every write, and the
// heap sample of the receivers would show the scene's garbage instead of the engine's.
let delivered = 0;
const checksum = new Float64Array(1);
const rngState = new Int32Array(1);
/** The four numbers every message carries: made once, reused by every send. */
const payload = new Float64Array(4);

/** xorshift32: the same targets on both sides of a sitting. */
function nextRandom() {
  let x = rngState[0];
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  rngState[0] = x;
  return x & 0x3fffffff;
}

/**
 * One of the storm's entities: each frame it sends MESSAGES_PER_SENDER messages of four numbers to random entities of
 * its type, and counts the ones it gets. Static hooks only: no instance is made to tick or to deliver.
 */
export class StormSender extends GameObject {
  static components = [];

  static tickAll(list, n) {
    const worker = self.logicWorker;
    const w = worker ? worker.workerIndex | 0 : 0;
    if (rngState[0] === 0) rngState[0] = 0x9e3779b9 ^ ((w + 1) * 0x85ebca6b);
    // What arrived before these ticks: last frame's sends.
    StormStats.delivered[w] = delivered;
    delivered = 0;
    if (w === 0) StormStats.road[0] = ROAD;
    const first = StormSender.startIndex;
    const pool = StormSender.poolSize;
    const k = MESSAGES_PER_SENDER;
    for (let e = 0; e < n; e++) {
      const from = list[e];
      for (let m = 0; m < k; m++) {
        const to = first + (nextRandom() % pool);
        payload[0] = from;
        payload[1] = m;
        payload[2] = 1;
        payload[3] = 2;
        if (ROAD === ROAD_SEND_FAST) StormSender.sendFast(payload, to);
        else if (ROAD === ROAD_SEND) StormSender.send(payload, to);
        else GameObject.sendTo(from, to, 'storm', from, m, 1, 2);
      }
    }
  }

  /** With DX-MESSAGES (i, data); before it (i, name, from, a, b, c, d): the first number either way. */
  static onMessage(i, data, from, a) {
    delivered++;
    checksum[0] += typeof data === 'string' ? a : data[0];
  }
}
