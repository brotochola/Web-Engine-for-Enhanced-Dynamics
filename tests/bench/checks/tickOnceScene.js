/**
 * tickOnceCheck's scene (E-726): does every living entity get one tick a frame while others of its type are born and die,
 * with the logic workers sharing them? The walkers with ids from YOUNG up live for the whole run. The Churner despawns
 * `?churn=` of the younger ones in one frame and spawns as many in the next, so what comes after them in the type's list
 * moves down and up. A walker's tick adds one to its own count and marks the worker it ran on; a Clock pinned to each
 * worker counts that worker's frames, and tells the walkers' code there which worker it is.
 *
 * `?n=` (default 100 000) walkers, `?churn=` (40), `?logic=` (2) logic workers, `?mode=tickAll|tick` (tickAll).
 */
const { Scene, Camera, GameObject, Component, SpriteRenderer, rng } = WEED;

const param = (name, fallback) => {
  const n = Number(WEED.params?.get(name));
  return n > 0 || WEED.params?.get(name) === '0' ? Math.round(n) : fallback;
};

const YOUNG = 4000;
const WALKERS = Math.max(2 * YOUNG, param('n', 100_000));
const CHURN = Math.min(YOUNG, param('churn', 40));
const LOGIC = Math.max(1, param('logic', 2));
const TICK = WEED.params?.get('mode') === 'tick';

/** This thread's logic worker, as its Clock told (-1 before its first tick). */
let here = -1;

export class TickCount extends Component {
  static ARRAY_SCHEMA = {
    ticks: Int32Array, // since the page last cleared them
    workers: Int32Array, // a bit for each logic worker that ran one of them
  };
}

/** Pinned to one logic worker each (its spawn's forceProcessOnLogicWorker): its ticks are that worker's frames. */
export class Clock extends GameObject {
  static components = [TickCount];

  onSpawned({ worker = 0 } = {}) {
    this.worker = worker;
  }

  tick() {
    here = this.worker;
    TickCount.ticks[this.index]++;
  }
}

/** Two workers may run one walker's ticks at the same moment: that is what is looked for, so no count may be lost. */
function countTick(i) {
  Atomics.add(TickCount.ticks, i, 1);
  Atomics.or(TickCount.workers, i, 1 << here);
}

export class Walker extends GameObject {
  static components = [SpriteRenderer, TickCount];

  static onSpawned(i) {
    SpriteRenderer.renderVisible[i] = 0;
  }
}
if (TICK) {
  Walker.prototype.tick = function tick() {
    countTick(this.index);
  };
} else {
  Walker.tickAll = function tickAll(list, count) {
    for (let k = 0; k < count; k++) countTick(list[k]);
  };
}

export class Churner extends GameObject {
  onSpawned({ young = [] } = {}) {
    this.young = young;
    this.dead = 0;
    this.frame = 0;
  }

  tick() {
    const young = this.young;
    if (this.frame++ % 2 === 0) {
      for (; this.dead < CHURN && young.length > 0; this.dead++) {
        const at = Math.floor(rng() * young.length);
        Walker.despawn(young[at]);
        young[at] = young[young.length - 1];
        young.pop();
      }
    } else {
      for (; this.dead > 0; this.dead--) young.push(Walker.spawnIndex({ x: 100, y: 100 }));
    }
  }
}

export class TickOnceScene extends Scene {
  static config = {
    worldWidth: 4096,
    worldHeight: 4096,
    seed: 5,
    entityIdWidth: 32,
    spatial: { numberOfSpatialWorkers: 0, cellSize: 512, maxNeighbors: 0 },
    logic: { numberOfLogicWorkers: LOGIC },
    physics: { enabled: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    decoration: { maxDecorations: 0 },
    renderer: { backend: 'webgl', maxVisibleRenderables: 256, ySort: false },
    lighting: { enabled: false },
  };

  static assets = { textures: {} };
  // Clock first: a worker's Clock ticks before its walkers.
  static entities = [
    [Clock, LOGIC],
    [Walker, WALKERS],
    [Churner, 1],
  ];

  create() {
    this.clocks = [];
    for (let w = 0; w < LOGIC; w++) this.clocks.push(Clock.spawnIndex({ worker: w, forceProcessOnLogicWorker: w }));
    const young = [];
    for (let k = 0; k < WALKERS; k++) {
      const i = Walker.spawnIndex({ x: 100, y: 100 });
      if (i - Walker.startIndex < YOUNG) young.push(i);
    }
    Churner.spawn({ young });
    Camera.centerOn(2048, 2048);
  }

  /**
   * The walkers' ticks over `ms` of play, between two moments with every worker stopped.
   * @param {number} ms
   */
  async countTicks(ms) {
    const { ticks, workers } = TickCount;
    await this.pauseAndSettle();
    ticks.fill(0);
    workers.fill(0);
    this.resume();
    await new Promise((resolve) => setTimeout(resolve, ms));
    await this.pauseAndSettle();
    const frames = this.clocks.map((i) => ticks[i]);
    const fewestFrames = Math.min(...frames);
    const mostFrames = Math.max(...frames);
    const byWorker = frames.map(() => 0);
    let off = 0;
    let moved = 0;
    let fewest = Infinity;
    let most = 0;
    const first = Walker.startIndex + YOUNG;
    for (let i = first; i < Walker.endIndex; i++) {
      const n = ticks[i];
      if (n < fewest) fewest = n;
      if (n > most) most = n;
      const w = 31 - Math.clz32(workers[i]);
      if (workers[i] === 1 << w) {
        byWorker[w]++;
        if (n !== frames[w]) off++; // one worker's: each of its frames ticked it once
      } else {
        moved++;
        if (n < fewestFrames || n > mostFrames) off++; // several workers': no count between theirs explains it
      }
    }
    this.resume();
    return { walkers: Walker.endIndex - first, frames, off, moved, fewest, most, byWorker };
  }
}
