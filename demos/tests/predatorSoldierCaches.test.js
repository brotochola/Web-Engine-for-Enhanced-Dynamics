// E-588: a Predator soldier ticks every 6 frames (MySoldier.tickInterval), and its two caches are counted in its
// ticks: a line-of-sight answer to one target holds for the tick that cast the ray and the next (LOS_CACHE_TICKS), and
// an idle soldier whose scan found nobody skips one tick before it scans again (IDLE_RESCAN_TICKS). Both were 4 frames,
// under a tick, so neither ever acted. These run the real states tick by tick and count the rays they cast.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../../tests/helpers/registerWebRoot.mjs';

const N = 8;
const SOLDIER = 0;
const MAX_NEIGHBORS = 8;

async function load() {
  const WEED = (await import('../../src/index.js')).default;
  const { MySoldier } = await import('../predatorScene/gameObjects/mySoldier.js');
  const { Civilian } = await import('../predatorScene/gameObjects/civilian.js');
  const { SoldierBehaviorFSM, advanceSoldierFrame } = await import('../predatorScene/fsm/soldierBehaviorFsm.js');
  const { PersonComponent } = await import('../predatorScene/components/personComponent.js');
  const { LootableComponent } = await import('../predatorScene/components/lootableComponent.js');
  return { WEED, MySoldier, Civilian, SoldierBehaviorFSM, PersonComponent, LootableComponent, advanceSoldierFrame };
}

/**
 * One soldier with a machine gun at (100, 100) and civilians 1..N-1 in its neighbour list, 40 px apart along x (all in
 * range). Ray.hasLineOfSight is replaced by `sight`, which counts the rays.
 */
function buildWorld(m, sight) {
  const { WEED, MySoldier, Civilian, SoldierBehaviorFSM, PersonComponent, LootableComponent } = m;
  const { Transform, RigidBody, Grid, GameObject, NeighborAggregates, Ray } = WEED;
  MySoldier.entityType = 1;
  Civilian.entityType = 2;
  GameObject.classByType[1] = MySoldier;
  GameObject.classByType[2] = Civilian;
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N).fill(100);
  Transform.entityType = new Uint8Array(N).fill(2);
  Transform.entityType[SOLDIER] = 1;
  RigidBody.vx = new Float32Array(N);
  RigidBody.vy = new Float32Array(N);
  RigidBody.ax = new Float32Array(N);
  RigidBody.ay = new Float32Array(N);
  RigidBody.setVelocity = () => {};
  PersonComponent.closestEnemyIndex = new Int32Array(N).fill(-1);
  PersonComponent.closestEnemyDistanceSq = new Float64Array(N);
  PersonComponent.dead = new Uint8Array(N);
  LootableComponent.health = new Float32Array(N).fill(1);
  LootableComponent.dropMachineGun = new Float32Array(N);
  LootableComponent.dropPistol = new Float32Array(N);
  LootableComponent.dropMachineGun[SOLDIER] = 1;
  SoldierBehaviorFSM._linkStates();
  SoldierBehaviorFSM.state = new Uint8Array(N);
  SoldierBehaviorFSM.nextState = new Int16Array(N).fill(-1);
  SoldierBehaviorFSM.time = new Float32Array(N);
  const stride = 1 + MAX_NEIGHBORS;
  Grid.maxNeighbors = MAX_NEIGHBORS;
  Grid.neighborStride = stride;
  Grid._stride = stride;
  Grid._neighborData = new Uint16Array(N * stride);
  Grid._neighborData[SOLDIER * stride] = N - 1;
  for (let j = 1; j < N; j++) {
    Transform.x[j] = 100 + 40 * j;
    Grid._neighborData[SOLDIER * stride + j] = j;
  }
  Transform.x[SOLDIER] = 100;
  NeighborAggregates.nearestCount = new Uint16Array(N).fill(1);
  const rays = { count: 0, to: [] };
  Ray.hasLineOfSight = (a, b) => {
    rays.count++;
    rays.to.push(b);
    return sight(a, b);
  };
  // The shot itself (bullet, flash, sound) is not what these count.
  MySoldier.shoot = () => true;
  return rays;
}

/** The frames up to the soldier's next tick (MySoldier.tickInterval of them), then its state's onUpdate. */
function tick(m, stateName, timeInState = 100) {
  for (let f = 0; f < m.MySoldier.tickInterval; f++) m.advanceSoldierFrame();
  m.SoldierBehaviorFSM.states[stateName].onUpdate(SOLDIER, 1, timeInState);
}

/** Past every cache: a test starts with none of the soldier's answers. */
function forgetCaches(m) {
  for (let f = 0; f < 40; f++) m.advanceSoldierFrame();
}

test('the scan\'s answer serves the shot check, and an answer holds for one more tick', async () => {
  const m = await load();
  const realRay = m.WEED.Ray.hasLineOfSight;
  const realShoot = Object.getOwnPropertyDescriptor(m.MySoldier, 'shoot');
  const realSetVelocity = m.WEED.RigidBody.setVelocity;
  try {
    const rays = buildWorld(m, () => true);
    forgetCaches(m);
    m.SoldierBehaviorFSM.states.IDLE.onEnter(SOLDIER, null);
    tick(m, 'IDLE');
    // The nearest civilian, in sight: one ray, and the shot check reuses it.
    assert.equal(rays.count, 1, 'the idle tick');
    assert.equal(m.PersonComponent.closestEnemyIndex[SOLDIER], 1);
    assert.equal(m.SoldierBehaviorFSM.nextState[SOLDIER], m.SoldierBehaviorFSM.states.RANGED_ATTACKING.stateIndex);
    // Shooting: the scan's answer holds for this tick, a new ray the next, reused the one after.
    tick(m, 'RANGED_ATTACKING');
    assert.equal(rays.count, 1, 'first shooting tick: the scan\'s answer');
    tick(m, 'RANGED_ATTACKING');
    assert.equal(rays.count, 2, 'second shooting tick: a new ray');
    tick(m, 'RANGED_ATTACKING');
    assert.equal(rays.count, 2, 'third shooting tick: that ray\'s answer');
    tick(m, 'RANGED_ATTACKING');
    assert.equal(rays.count, 3, 'fourth shooting tick: a new ray');

    // Another target is asked anew, at once.
    m.PersonComponent.closestEnemyIndex[SOLDIER] = 2;
    tick(m, 'RANGED_ATTACKING');
    assert.equal(rays.count, 4, 'a new target');
    assert.equal(rays.to[3], 2);
  } finally {
    m.WEED.Ray.hasLineOfSight = realRay;
    if (realShoot) Object.defineProperty(m.MySoldier, 'shoot', realShoot);
    else delete m.MySoldier.shoot;
    m.WEED.RigidBody.setVelocity = realSetVelocity;
  }
});

test('a blocked answer holds for the next tick too: the scan passes over that civilian once', async () => {
  const m = await load();
  const realRay = m.WEED.Ray.hasLineOfSight;
  const realShoot = Object.getOwnPropertyDescriptor(m.MySoldier, 'shoot');
  const realSetVelocity = m.WEED.RigidBody.setVelocity;
  try {
    let clear = false;
    const rays = buildWorld(m, () => clear);
    forgetCaches(m);
    m.PersonComponent.closestEnemyIndex[SOLDIER] = 1;
    tick(m, 'RANGED_ATTACKING');
    assert.equal(rays.count, 1);
    assert.equal(m.SoldierBehaviorFSM.nextState[SOLDIER], m.SoldierBehaviorFSM.states.IDLE.stateIndex, 'blocked: back to idle');
    // The comrade steps aside. The next tick's scan still counts civilian 1 blocked and takes the next in sight.
    clear = true;
    m.SoldierBehaviorFSM.states.IDLE.onEnter(SOLDIER, null);
    tick(m, 'IDLE');
    assert.equal(rays.count, 2, 'one ray, to civilian 2');
    assert.deepEqual(rays.to, [1, 2]);
    assert.equal(m.PersonComponent.closestEnemyIndex[SOLDIER], 2);
    // A tick later the answer for civilian 1 has run out: a scan sees it.
    m.SoldierBehaviorFSM.states.IDLE.onEnter(SOLDIER, null);
    tick(m, 'IDLE');
    assert.equal(m.PersonComponent.closestEnemyIndex[SOLDIER], 1);
    assert.deepEqual(rays.to, [1, 2, 1]);
  } finally {
    m.WEED.Ray.hasLineOfSight = realRay;
    if (realShoot) Object.defineProperty(m.MySoldier, 'shoot', realShoot);
    else delete m.MySoldier.shoot;
    m.WEED.RigidBody.setVelocity = realSetVelocity;
  }
});

test('an idle soldier whose scan found nobody skips one tick, then scans again', async () => {
  const m = await load();
  const realRay = m.WEED.Ray.hasLineOfSight;
  try {
    // Every civilian behind a comrade: the scan casts its K rays and finds nobody.
    const rays = buildWorld(m, () => false);
    forgetCaches(m);
    m.SoldierBehaviorFSM.states.IDLE.onEnter(SOLDIER, null);
    tick(m, 'IDLE');
    assert.equal(rays.count, 4, 'the first scan: the four nearest');
    assert.equal(m.SoldierBehaviorFSM.nextState[SOLDIER], -1, 'nobody found: it stays idle');
    tick(m, 'IDLE');
    assert.equal(rays.count, 4, 'the next tick: no scan');
    tick(m, 'IDLE');
    assert.equal(rays.count, 8, 'the tick after: a new scan');
    tick(m, 'IDLE');
    assert.equal(rays.count, 8, 'and a tick skipped again');
    // Entering IDLE (from a shot, a chase) scans at once.
    m.SoldierBehaviorFSM.states.IDLE.onEnter(SOLDIER, null);
    tick(m, 'IDLE');
    assert.equal(rays.count, 12, 'a soldier that just became idle');
  } finally {
    m.WEED.Ray.hasLineOfSight = realRay;
  }
});
