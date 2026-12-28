// N-471: the entity classes of tests/node/onSpawnedFieldsAcrossWorkers.test.js and onSpawnedFieldsWarning.test.js,
// imported by the page (the test) and by each logic worker's thread (logicThread.mjs). Each realm has its own copy of
// these classes and their instances; what the realms share is the scene's memory, and `seen`, a block of it where every
// onSpawned and tick writes what it did and read.
import { GameObject } from '../../src/core/gameObject.js';
import { Component } from '../../src/core/component.js';

/** A component column: shared memory, the same on every thread. */
export class TagState extends Component {
  static ARRAY_SCHEMA = { tag: Int32Array };
}

// The words `seen` holds per entity (slot), and its command word (after the rows).
export const ROW = 7;
export const SEEN = {
  SPAWNED_BY: 0, // the logic worker whose onSpawned set up the slot's current life
  TICKED_BY: 1, // the logic worker that ran its last tick
  FIELD: 2, // the declared plain field its last tick read
  LATE: 3, // the plain field onSpawned first writes (not declared); -1 when the tick read undefined
  COLUMN: 4, // the component column its last tick read
  TICKS: 5, // ticks in this life
  LIFE: 6, // the slot's spawns so far (its current life)
};

/** This realm's view of the shared rows, and which logic worker it is. */
export const seen = { rows: null, cmd: null, worker: -1 };

/** Each logic worker's thread: `sab` holds ROW words per entity, then one command word. */
export function bindWorld(sab, { workerIndex, globalEntityCount }) {
  seen.rows = new Int32Array(sab, 0, globalEntityCount * ROW);
  seen.cmd = new Int32Array(sab, globalEntityCount * ROW * 4, 1);
  seen.worker = workerIndex;
}

/** What onSpawned writes for slot i in its life `life` (1, 2, …): the declared field, the late one, the column. */
export const fieldOf = (i, life) => life * 1000 + i;
export const lateOf = (i, life) => life * 1000 + 500 + i;
export const columnOf = (i, life) => -(life * 1000 + i);

/** Unpinned: its tick runs on the logic worker whose block of the active list holds it. */
export class Tagger extends GameObject {
  static components = [TagState];
  field = -1; // declared in the constructor, as the guide asks; onSpawned gives it the entity's value

  onSpawned() {
    const i = this.index;
    const rows = seen.rows;
    if (rows === null) return;
    const r = i * ROW;
    const life = ++rows[r + SEEN.LIFE];
    rows[r + SEEN.SPAWNED_BY] = seen.worker;
    rows[r + SEEN.TICKED_BY] = -1;
    rows[r + SEEN.TICKS] = 0;
    this.field = fieldOf(i, life);
    this.late = lateOf(i, life);
    this.tagState.tag = columnOf(i, life);
  }

  tick() {
    const rows = seen.rows;
    if (rows === null) return;
    const r = this.index * ROW;
    rows[r + SEEN.TICKED_BY] = seen.worker;
    rows[r + SEEN.FIELD] = this.field;
    rows[r + SEEN.LATE] = this.late === undefined ? -1 : this.late;
    rows[r + SEEN.COLUMN] = this.tagState.tag;
    rows[r + SEEN.TICKS]++;
  }
}

/** Pinned to logic1: spawned there, ticked there. While the command word is above 0, its tick spawns a Tagger. */
export class Spawner extends GameObject {
  static forceProcessOnLogicWorker = 1;
  field = -1;

  onSpawned() {
    const rows = seen.rows;
    if (rows === null) return;
    const r = this.index * ROW;
    const life = ++rows[r + SEEN.LIFE];
    rows[r + SEEN.SPAWNED_BY] = seen.worker;
    this.field = fieldOf(this.index, life);
  }

  tick() {
    const rows = seen.rows;
    if (rows === null) return;
    const r = this.index * ROW;
    rows[r + SEEN.TICKED_BY] = seen.worker;
    rows[r + SEEN.FIELD] = this.field;
    rows[r + SEEN.TICKS]++;
    const cmd = seen.cmd;
    while (Atomics.load(cmd, 0) > 0) {
      Atomics.sub(cmd, 0, 1);
      Tagger.spawn({ x: 0, y: 0 });
    }
  }
}

// N-471's warning (onSpawnedFieldsWarning.test.js): classes whose spawn writes a field or a column, on which the check
// stays silent, each for its own reason.

/** Pinned to logic1: set up and ticked there, so its plain field holds. */
export class PinnedMarker extends GameObject {
  static forceProcessOnLogicWorker = 1;
  mark = -1;

  onSpawned() {
    this.mark = this.index;
  }
}

/** Registered with a pool of one: its one entity ticks on logic0. */
export class SoloMarker extends GameObject {
  mark = -1;

  onSpawned() {
    this.mark = this.index;
  }
}

/** Its state in a component column, which every worker reads; its plain field written back to the constructor's value. */
export class ColumnMarker extends GameObject {
  static components = [TagState];
  mark = -1;

  onSpawned() {
    this.tagState.tag = this.index;
    this.mark = -1;
  }
}

/** Every class a test may register, which each worker's realm finds by name (the scene module's exports on self). */
export const WORLD_CLASSES = { Tagger, Spawner, TagState, PinnedMarker, SoloMarker, ColumnMarker };
