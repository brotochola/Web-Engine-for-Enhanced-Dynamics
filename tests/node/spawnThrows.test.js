// A spawn that throws before it is set up (a setter of the game's, its FSM's first onEnter, its class's constructor): the
// game hears the error and the slot goes back to its pool. It was taken for good, so a spawner with such a bug emptied
// its pool. And one the page put on the spawn ring stayed there: logic0 read it again and threw at the start of every
// frame, before any tick.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaveWorld, liveIndicesOf } from '../helpers/saveWorld.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Scene } from '../../src/core/scene.js';
import { FSM } from '../../src/core/fsm.js';
import { FSMState } from '../../src/core/fsmState.js';
import { Transform } from '../../src/components/transform.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';

const POOL = 4;

const buildWorld = (entries) => buildSaveWorld(entries, { config: { logic: { numberOfLogicWorkers: 1 } } });

/** Run fn with what the worker reports collected, and console.error silenced. */
function reportsOf(fn) {
  const { error } = console;
  const post = globalThis.self.postMessage;
  const reports = [];
  console.error = () => {};
  globalThis.self.postMessage = (m) => reports.push(m);
  try {
    fn();
  } finally {
    console.error = error;
    globalThis.self.postMessage = post;
  }
  return reports;
}

/** A class whose FSM's first state throws for the entities spawned left of 0. */
function brainClass() {
  class Wake extends FSMState {
    static onEnter(i) {
      if (Transform.x[i] < 0) throw new Error('no path from here');
    }
  }
  class Brain extends FSM {
    static states = { WAKE: Wake };
    static initial = this.states.WAKE;
  }
  class Enemy extends GameObject {
    static components = [Brain];
  }
  return Enemy;
}

test('a setter that throws: the spawn throws as it did, and its slot goes back', async () => {
  class Enemy extends GameObject {
    static components = [LightEmitter];
    get rank() {
      return 1;
    }
    set rank(v) {
      throw new Error(`no rank ${v}`);
    }
  }
  await buildWorld([{ class: Enemy, pool: POOL, live: 1 }]);
  for (let k = 0; k < POOL + 2; k++) {
    assert.throws(() => GameObject._spawnAt(Enemy, { x: 5, y: 5, rank: 9 }, -1, true), /no rank 9/);
  }
  assert.equal(GameObject.getPoolStats(Enemy).available, POOL - 1);
  const i = GameObject._spawnAt(Enemy, { x: 5, y: 5 }, -1, false);
  assert.equal(Transform.active[i], 1, 'the next spawn has a slot');
  assert.equal(LightEmitter.active.reduce((n, on) => n + on, 0), 2, 'and no light of a spawn that threw');
});

test('a constructor that throws: its slot goes back too', async () => {
  class Enemy extends GameObject {
    hp = Enemy.stats.hp;
  }
  Enemy.stats = { hp: 1 };
  await buildWorld([{ class: Enemy, pool: POOL, live: 0 }]);
  delete Enemy.stats;
  for (let k = 0; k < POOL + 2; k++) {
    assert.throws(() => GameObject._spawnAt(Enemy, { x: 5, y: 5 }, -1, true), TypeError);
  }
  assert.equal(GameObject.getPoolStats(Enemy).available, POOL);
});

test("a page's spawn({ x, y }) that throws is told once, and logic0 goes on with the ones after it", async () => {
  const Enemy = brainClass();
  const { scene, logic } = await buildWorld([{ class: Enemy, pool: POOL, live: 0 }]);
  scene._warnedNotInScene = new Set();
  scene._spawnBatchOpen = false;
  const [bad, good] = [-5, 5].map((x) => Scene.prototype._spawnFromPage.call(scene, Enemy, { x, y: 1 }));

  const reports = reportsOf(() => {
    logic._drainSpawnCommandRing(); // frame 1
    logic._drainSpawnCommandRing(); // frame 2
  });
  logic.processListUpdates();

  const told = reports.filter((m) => JSON.stringify(m).includes('no path from here'));
  assert.equal(told.length, 1);
  assert.equal(Transform.active[bad], 0);
  assert.deepEqual(liveIndicesOf(Enemy), [good]);
  assert.equal(GameObject.getPoolStats(Enemy).available, POOL - 1);
});
