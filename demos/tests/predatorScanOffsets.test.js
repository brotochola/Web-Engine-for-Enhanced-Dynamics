// E-588: Predator's soldiers scan their neighbour list for a civilian by the people's positions alone. The scans used to
// add each one's Collider offset (Transform.x + Collider.offsetX), which no person has: the engine's spawn sets both
// offsets to 0 and neither Person, MySoldier nor Civilian sets one. Leaving the read out must change nothing: these run
// the real soldier states on random worlds and compare the target and the squared distance each one stores with what
// the scans as they were (kept here as the reference, offset reads and all) would have stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../../tests/helpers/registerWebRoot.mjs';

const SOLDIERS = 150;
const CIVILIANS = 350;
const N = SOLDIERS + CIVILIANS;
const MAX_NEIGHBORS = 64;
const SHOOT_LOS_CANDIDATE_K = 4;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function load() {
  const WEED = (await import('../../src/index.js')).default;
  const { MySoldier } = await import('../predatorScene/gameObjects/mySoldier.js');
  const { Civilian } = await import('../predatorScene/gameObjects/civilian.js');
  const { SoldierBehaviorFSM, advanceSoldierFrame } = await import('../predatorScene/fsm/soldierBehaviorFsm.js');
  const { PersonComponent } = await import('../predatorScene/components/personComponent.js');
  const { LootableComponent } = await import('../predatorScene/components/lootableComponent.js');
  return { WEED, MySoldier, Civilian, SoldierBehaviorFSM, PersonComponent, LootableComponent, advanceSoldierFrame };
}

/** A line of sight that is clear or blocked by the pair alone, the same for the states and the reference. */
function sightOf(a, b) {
  return (Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 7, 0x85ebca6b)) >>> 29 !== 0;
}

/**
 * Soldiers (indices below SOLDIERS) and civilians at random places in a 1 200 px square (as float32, the columns'
 * type), random neighbour lists of both sides, some civilians dead, some soldiers unarmed, collider offsets of 0 (as
 * every person spawns). The squared distances go to a Float64Array, so the comparison is of the doubles themselves.
 */
function buildWorld(m, seed) {
  const { WEED, MySoldier, Civilian, SoldierBehaviorFSM, PersonComponent, LootableComponent } = m;
  const { Transform, Collider, RigidBody, Grid, GameObject, NeighborAggregates } = WEED;
  const rng = mulberry32(seed);
  MySoldier.entityType = 1;
  Civilian.entityType = 2;
  GameObject.classByType[1] = MySoldier;
  GameObject.classByType[2] = Civilian;

  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.active = new Uint8Array(N).fill(1);
  Transform.entityType = new Uint8Array(N);
  Collider.offsetX = new Float32Array(N);
  Collider.offsetY = new Float32Array(N);
  Collider.radius = new Float32Array(N).fill(10);
  RigidBody.ax = new Float32Array(N);
  RigidBody.ay = new Float32Array(N);
  RigidBody.vx = new Float32Array(N);
  RigidBody.vy = new Float32Array(N);
  PersonComponent.closestEnemyIndex = new Int32Array(N).fill(-1);
  PersonComponent.closestEnemyDistanceSq = new Float64Array(N);
  PersonComponent.dead = new Uint8Array(N);
  LootableComponent.health = new Float32Array(N);
  LootableComponent.dropMachineGun = new Float32Array(N);
  LootableComponent.dropPistol = new Float32Array(N);
  SoldierBehaviorFSM._linkStates();
  SoldierBehaviorFSM.state = new Uint8Array(N);
  SoldierBehaviorFSM.nextState = new Int16Array(N).fill(-1);
  SoldierBehaviorFSM.time = new Float32Array(N);

  const stride = 1 + MAX_NEIGHBORS;
  Grid.maxNeighbors = MAX_NEIGHBORS;
  Grid.neighborStride = stride;
  Grid._stride = stride;
  Grid._neighborData = new Uint16Array(N * stride);
  // Every list walked: the sight skip (E-582) has its own test.
  NeighborAggregates.nearestCount = new Uint16Array(N).fill(1);
  for (let i = 0; i < N; i++) {
    const soldier = i < SOLDIERS;
    Transform.entityType[i] = soldier ? 1 : 2;
    Transform.x[i] = 100 + rng() * 1200;
    Transform.y[i] = 100 + rng() * 1200;
    LootableComponent.health[i] = rng() < 0.15 ? 0 : 1;
    if (soldier) {
      const arms = rng();
      if (arms < 0.5) LootableComponent.dropMachineGun[i] = 1;
      else if (arms < 0.75) LootableComponent.dropPistol[i] = 1;
    }
    const count = (rng() * MAX_NEIGHBORS) | 0;
    const row = i * stride;
    Grid._neighborData[row] = count;
    for (let k = 1; k <= count; k++) {
      Grid._neighborData[row + k] = rng() < 0.4 ? (rng() * SOLDIERS) | 0 : SOLDIERS + ((rng() * CIVILIANS) | 0);
    }
  }
}

/** The closest living civilian's index and squared distance, as findClosestCivilian found them before E-588. */
function referenceClosest(m, i) {
  const { Transform, Collider, Grid } = m.WEED;
  const civilianType = m.Civilian.entityType;
  let bestIndex = -1;
  let bestDistSq = Infinity;
  const ownerX = Transform.x[i] + (Collider.offsetX[i] || 0);
  const ownerY = Transform.y[i] + (Collider.offsetY[i] || 0);
  const rows = Grid.neighborData;
  const row = Grid.getNeighborOffset(i);
  for (let n = 1; n <= rows[row]; n++) {
    const j = rows[row + n];
    if (Transform.entityType[j] !== civilianType) continue;
    if (m.LootableComponent.health[j] <= 0) continue;
    const dx = Transform.x[j] + (Collider.offsetX[j] || 0) - ownerX;
    const dy = Transform.y[j] + (Collider.offsetY[j] || 0) - ownerY;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIndex = j;
    }
  }
  return { index: bestIndex, distSq: bestDistSq };
}

/** The closest civilian in sight of the K nearest living ones, as findACivilianToShoot found it before E-588. */
function referenceToShoot(m, i) {
  const { Transform, Collider, Grid } = m.WEED;
  const civilianType = m.Civilian.entityType;
  const candIndex = [];
  const candDistSq = [];
  const ownerX = Transform.x[i] + (Collider.offsetX[i] || 0);
  const ownerY = Transform.y[i] + (Collider.offsetY[i] || 0);
  const rows = Grid.neighborData;
  const row = Grid.getNeighborOffset(i);
  for (let n = 1; n <= rows[row]; n++) {
    const j = rows[row + n];
    if (Transform.entityType[j] !== civilianType) continue;
    if (m.LootableComponent.health[j] <= 0) continue;
    const dx = Transform.x[j] + (Collider.offsetX[j] || 0) - ownerX;
    const dy = Transform.y[j] + (Collider.offsetY[j] || 0) - ownerY;
    const distSq = dx * dx + dy * dy;
    if (candIndex.length < SHOOT_LOS_CANDIDATE_K) {
      let slot = candIndex.length;
      candIndex.push(j);
      candDistSq.push(distSq);
      while (slot > 0 && distSq < candDistSq[slot - 1]) {
        candDistSq[slot] = candDistSq[slot - 1];
        candIndex[slot] = candIndex[slot - 1];
        slot--;
      }
      candDistSq[slot] = distSq;
      candIndex[slot] = j;
    } else if (distSq < candDistSq[SHOOT_LOS_CANDIDATE_K - 1]) {
      let slot = SHOOT_LOS_CANDIDATE_K - 1;
      while (slot > 0 && distSq < candDistSq[slot - 1]) {
        candDistSq[slot] = candDistSq[slot - 1];
        candIndex[slot] = candIndex[slot - 1];
        slot--;
      }
      candDistSq[slot] = distSq;
      candIndex[slot] = j;
    }
  }
  for (let k = 0; k < candIndex.length; k++) {
    if (sightOf(i, candIndex[k])) return { index: candIndex[k], distSq: candDistSq[k] };
  }
  return { index: -1, distSq: NaN };
}

/**
 * Runs a soldier state's onUpdate for every soldier and returns what each stored: its target and squared distance.
 * `prepare` changes the world first, if given.
 */
function runState(m, seed, stateName, prepare = null) {
  buildWorld(m, seed);
  if (prepare) prepare(m);
  // The soldiers' caches (an idle soldier's rescan wait, a line of sight's answer) last a few frames: past them, every
  // run starts alike.
  for (let f = 0; f < 100; f++) m.advanceSoldierFrame();
  const State = m.SoldierBehaviorFSM.states[stateName];
  for (let i = 0; i < SOLDIERS; i++) State.onUpdate(i, 1, 1000);
  return {
    target: Array.from(m.PersonComponent.closestEnemyIndex.subarray(0, SOLDIERS)),
    distSq: Array.from(m.PersonComponent.closestEnemyDistanceSq.subarray(0, SOLDIERS)),
  };
}

test('the soldiers\' scans store the target and distance the scans with collider offsets found', async () => {
  const m = await load();
  const Ray = m.WEED.Ray;
  const realSight = Ray.hasLineOfSight;
  Ray.hasLineOfSight = (a, b) => sightOf(a, b);
  try {
    for (const seed of [11, 12, 13]) {
      // IDLE: an armed soldier asks findACivilianToShoot, an unarmed one findClosestCivilian.
      const idle = runState(m, seed, 'IDLE');
      buildWorld(m, seed);
      let armed = 0;
      let found = 0;
      for (let i = 0; i < SOLDIERS; i++) {
        const isArmed = m.LootableComponent.dropMachineGun[i] > 0 || m.LootableComponent.dropPistol[i] > 0;
        if (isArmed) armed++;
        const want = isArmed ? referenceToShoot(m, i) : referenceClosest(m, i);
        if (want.index < 0) {
          // Nobody found: the idle state stores nothing.
          assert.equal(idle.target[i], -1, `seed ${seed}, idle soldier ${i}`);
          continue;
        }
        found++;
        assert.equal(idle.target[i], want.index, `seed ${seed}, idle soldier ${i}: target`);
        assert.ok(Object.is(idle.distSq[i], want.distSq), `seed ${seed}, idle soldier ${i}: ${idle.distSq[i]} against ${want.distSq}`);
      }
      assert.ok(armed > SOLDIERS / 3 && armed < SOLDIERS, `seed ${seed}: ${armed} armed`);
      assert.ok(found > SOLDIERS / 2, `seed ${seed}: ${found} soldiers found a target`);

      // GOING_TO_ENEMY with no stored target: the rescan, findClosestCivilian.
      const chase = runState(m, seed, 'GOING_TO_ENEMY');
      buildWorld(m, seed);
      for (let i = 0; i < SOLDIERS; i++) {
        const want = referenceClosest(m, i);
        assert.equal(chase.target[i], want.index, `seed ${seed}, chasing soldier ${i}: target`);
        if (want.index >= 0) {
          assert.ok(Object.is(chase.distSq[i], want.distSq), `seed ${seed}, chasing soldier ${i}: distance`);
        }
      }
    }
  } finally {
    Ray.hasLineOfSight = realSight;
  }
});

test('the reference sees offsets: with them set, its distances differ from the states\', which read none', async () => {
  const m = await load();
  const Ray = m.WEED.Ray;
  const realSight = Ray.hasLineOfSight;
  Ray.hasLineOfSight = () => true;
  // Offsets no person has: the states run on the same world as the reference.
  const offsets = (mm) => {
    mm.WEED.Collider.offsetX.fill(3);
    mm.WEED.Collider.offsetY.fill(-5);
    for (let i = SOLDIERS; i < N; i++) mm.WEED.Collider.offsetX[i] = 40;
  };
  try {
    const chase = runState(m, 21, 'GOING_TO_ENEMY', offsets);
    buildWorld(m, 21);
    offsets(m);
    let differ = 0;
    for (let i = 0; i < SOLDIERS; i++) {
      const want = referenceClosest(m, i);
      if (want.index >= 0 && (want.index !== chase.target[i] || !Object.is(want.distSq, chase.distSq[i]))) differ++;
    }
    assert.ok(differ > SOLDIERS / 4, `${differ} of ${SOLDIERS} soldiers`);
  } finally {
    Ray.hasLineOfSight = realSight;
  }
});
