// E-726: the entity classes of tests/node/tickOnce.test.js, one for each road a logic worker ticks a type by, imported by
// the page (the test) and by each logic worker's thread (logicThreads.mjs). Every tick writes a record in memory all of
// them share: the entity, which of its slot's lives (Transform.life) and the logic worker.
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { CameraInOutListener } from '../../src/components/cameraInOutListener.js';
import { mulberry32 } from '../bench/benchMath.js';

/** Words of a record. The log's first word is how many it holds. */
export const RECORD = 3;

/** This realm's logic worker, its log and its random numbers (its own sequence: the frames' order does not move it). */
const here = { worker: -1, workers: 1, log: new Int32Array(1), random: mulberry32(1) };

export function bindWorld(log, { workerIndex, totalLogicWorkers }) {
  here.worker = workerIndex;
  here.workers = totalLogicWorkers;
  here.log = new Int32Array(log);
  here.random = mulberry32(1000 + workerIndex);
}

function noteTick(i) {
  const log = here.log;
  const at = 1 + Atomics.add(log, 0, 1) * RECORD;
  log[at] = i;
  log[at + 1] = Transform.life[i];
  log[at + 2] = here.worker;
}

function noteTicks(list, count) {
  for (let k = 0; k < count; k++) noteTick(list[k]);
}

/** tick(). */
export class Walker extends GameObject {
  tick() {
    noteTick(this.index);
  }
}

/** tick() of a type with bodies, whose loop clears each one's accelerations first. */
export class Body extends GameObject {
  static components = [RigidBody];

  tick() {
    noteTick(this.index);
  }
}

/** A static tickAll. */
export class Herd extends GameObject {
  static tickAll(list, count) {
    noteTicks(list, count);
  }
}

/** tick() every third frame. */
export class SlowWalker extends GameObject {
  static tickInterval = 3;

  tick() {
    noteTick(this.index);
  }
}

/** A static tickAll every third frame. */
export class SlowHerd extends GameObject {
  static tickInterval = 3;

  static tickAll(list, count) {
    noteTicks(list, count);
  }
}

/** tick() every third frame, by each entity's own countdown: its class hears onScreenEnter. */
export class SlowWatcher extends GameObject {
  static components = [CameraInOutListener];
  static tickInterval = 3;

  tick() {
    noteTick(this.index);
  }
}

/** The classes whose entities are born and die. */
export const MORTALS = [Walker, Body, Herd, SlowWalker, SlowHerd, SlowWatcher];

/** Slots of each class one Churner's tick draws: it despawns the entities that live in them. */
const DRAWN = 4;

/**
 * One on each logic worker (its spawn pins it there): every tick it despawns some entities of each class and spawns as
 * many, half of them pinned to a worker drawn at random. The free list gives the last freed slot first, so a slot often
 * dies and is born again in one frame, on another worker as often as not.
 */
export class Churner extends GameObject {
  tick() {
    const random = here.random;
    for (const C of MORTALS) {
      let died = 0;
      for (let k = 0; k < DRAWN; k++) if (C.despawn(C.startIndex + Math.floor(random() * C.poolSize))) died++;
      for (let k = 0; k < died; k++) {
        const pin = random() < 0.5 ? -1 : Math.floor(random() * here.workers);
        C.spawnIndex({ x: 10, y: 10, forceProcessOnLogicWorker: pin });
      }
    }
  }
}

/** Every class a worker's realm finds by name (the scene module's exports on self). */
export const WORLD_CLASSES = { Walker, Body, Herd, SlowWalker, SlowHerd, SlowWatcher, Churner };
