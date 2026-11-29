// E-582: Predator's civilians and soldiers skip reading their neighbour list when the spatial publish found none of the
// other side in it (NeighborAggregates.nearestCount, from Civilian's and MySoldier's neighborAggregates). The skip must
// change nothing: these run the real behaviour states on random lists twice, once with the counts as the publish writes
// them (0 for a list without the other side) and once with every count set (no state skips: the walks as they were),
// and compare everything the states write.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../../tests/helpers/registerWebRoot.mjs';

const SOLDIERS = 120;
const CIVILIANS = 280;
const N = SOLDIERS + CIVILIANS;
const MAX_NEIGHBORS = 64;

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
  const { CivilianBehaviorFSM } = await import('../predatorScene/fsm/civilianBehaviorFsm.js');
  const { PersonComponent } = await import('../predatorScene/components/personComponent.js');
  const { LootableComponent } = await import('../predatorScene/components/lootableComponent.js');
  const { CivilianComponent } = await import('../predatorScene/components/civilianComponent.js');
  return {
    WEED, MySoldier, Civilian, SoldierBehaviorFSM, CivilianBehaviorFSM, PersonComponent, LootableComponent, CivilianComponent,
    advanceSoldierFrame,
  };
}

/**
 * A world of soldiers (indices below SOLDIERS) and civilians: random places in a 1500 px square, every list random
 * (some with none of the other side), an empty grid (every line of sight clear), some soldiers unarmed, some
 * civilians dead. Returns the publish's nearest counts for it.
 */
function buildWorld(m, seed) {
  const { WEED, MySoldier, Civilian, SoldierBehaviorFSM, CivilianBehaviorFSM, PersonComponent, LootableComponent, CivilianComponent } = m;
  const { Transform, Collider, RigidBody, Grid, GameObject } = WEED;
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
  Collider.active = new Uint8Array(N).fill(1);
  Collider.shapeType = new Uint8Array(N);
  Collider.collisionLayer = new Uint8Array(N);
  RigidBody.ax = new Float32Array(N);
  RigidBody.ay = new Float32Array(N);
  RigidBody.vx = new Float32Array(N);
  RigidBody.vy = new Float32Array(N);
  PersonComponent.closestEnemyIndex = new Int32Array(N).fill(-1);
  PersonComponent.closestEnemyDistanceSq = new Float32Array(N);
  PersonComponent.dead = new Uint8Array(N);
  LootableComponent.health = new Float32Array(N);
  LootableComponent.dropMachineGun = new Float32Array(N);
  LootableComponent.dropPistol = new Float32Array(N);
  CivilianComponent.panicOriginX = new Float32Array(N);
  CivilianComponent.panicOriginY = new Float32Array(N);
  for (const F of [SoldierBehaviorFSM, CivilianBehaviorFSM]) {
    F._linkStates();
    F.state = new Uint8Array(N);
    F.nextState = new Int16Array(N).fill(-1);
    F.time = new Float32Array(N);
  }

  // An empty grid: Ray finds no blocker.
  Grid.cellSize = 128;
  Grid.invCellSize = 1 / 128;
  Grid.gridWidth = 16;
  Grid.gridHeight = 16;
  Grid.totalCells = 256;
  Grid.maxEntitiesPerCell = 8;
  Grid.cellByteSize = 4 + 8 * 2;
  Grid._cellIdStride = Grid.cellByteSize / 2;
  Grid._headerIds = 2;
  const cells = new ArrayBuffer(Grid.totalCells * Grid.cellByteSize);
  Grid._gridCounts = new Uint8Array(cells);
  Grid._gridEntities = new Uint16Array(cells);

  const stride = 1 + MAX_NEIGHBORS;
  Grid.maxNeighbors = MAX_NEIGHBORS;
  Grid.neighborStride = stride;
  Grid._stride = stride;
  Grid._neighborData = new Uint16Array(N * stride);
  const nearest = new Uint16Array(N);
  for (let i = 0; i < N; i++) {
    const soldier = i < SOLDIERS;
    Transform.entityType[i] = soldier ? 1 : 2;
    Transform.x[i] = 100 + rng() * 1500;
    Transform.y[i] = 100 + rng() * 1500;
    RigidBody.vx[i] = (rng() - 0.5) * 50;
    RigidBody.vy[i] = (rng() - 0.5) * 50;
    LootableComponent.health[i] = rng() < 0.15 ? 0 : 1;
    if (soldier && rng() < 0.7) LootableComponent.dropMachineGun[i] = 1;
    // A list of its own side only (a third of them), or of both sides.
    const mixed = rng() < 0.66;
    const count = (rng() * MAX_NEIGHBORS) | 0;
    let other = 0;
    const row = i * stride;
    Grid._neighborData[row] = count;
    for (let k = 1; k <= count; k++) {
      const sameSide = !mixed || rng() < 0.6;
      const j = soldier === sameSide ? (rng() * SOLDIERS) | 0 : SOLDIERS + ((rng() * CIVILIANS) | 0);
      Grid._neighborData[row + k] = j;
      if ((j < SOLDIERS) !== soldier) other++;
    }
    nearest[i] = other > 0 ? 1 : 0;
  }
  return nearest;
}

/** Every column the states write, copied. */
function writes(m) {
  const { WEED, SoldierBehaviorFSM, CivilianBehaviorFSM, PersonComponent, CivilianComponent } = m;
  const { RigidBody } = WEED;
  return {
    soldierNext: Array.from(SoldierBehaviorFSM.nextState),
    civilianNext: Array.from(CivilianBehaviorFSM.nextState),
    ax: Array.from(RigidBody.ax),
    ay: Array.from(RigidBody.ay),
    target: Array.from(PersonComponent.closestEnemyIndex),
    targetD2: Array.from(PersonComponent.closestEnemyDistanceSq),
    panicX: Array.from(CivilianComponent.panicOriginX),
    panicY: Array.from(CivilianComponent.panicOriginY),
  };
}

/** Each state's onUpdate for every entity of its side, from the same world. */
function runStates(m, seed, nearestCount) {
  const { WEED, SoldierBehaviorFSM, CivilianBehaviorFSM } = m;
  const out = {};
  const S = SoldierBehaviorFSM.states;
  const C = CivilianBehaviorFSM.states;
  const runs = [
    ['soldier IDLE', S.IDLE, 0, SOLDIERS],
    ['soldier GOING_TO_ENEMY', S.GOING_TO_ENEMY, 0, SOLDIERS],
    ['civilian IDLE', C.IDLE, SOLDIERS, N],
    ['civilian FLEEING', C.FLEEING, SOLDIERS, N],
    ['civilian PANIC', C.PANIC, SOLDIERS, N],
  ];
  for (const [name, State, from, to] of runs) {
    buildWorld(m, seed);
    WEED.NeighborAggregates.nearestCount = nearestCount;
    // The soldiers' caches (an idle soldier's rescan wait, a line of sight's answer) last two of their ticks (12
    // frames): past them, every run starts alike.
    for (let f = 0; f < 30; f++) m.advanceSoldierFrame();
    for (let i = from; i < to; i++) State.onUpdate(i, 1, 1000);
    out[name] = writes(m);
  }
  return out;
}

test('the sight skips change no state transition, force, target or panic origin', async () => {
  const m = await load();
  for (const seed of [1, 2, 3]) {
    const exact = buildWorld(m, seed);
    const skipped = exact.filter((c) => c === 0).length;
    assert.ok(skipped > N / 5 && skipped < N - N / 5, `seed ${seed}: ${skipped} of ${N} lists hold none of the other side`);
    const withSkips = runStates(m, seed, exact);
    const walked = runStates(m, seed, new Uint16Array(N).fill(1));
    for (const name of Object.keys(walked)) assert.deepEqual(withSkips[name], walked[name], `seed ${seed}, ${name}`);
    // The states did something: transitions and forces, so the comparison is not of two empty runs.
    const any = (w) => w.soldierNext.some((s) => s >= 0) || w.civilianNext.some((s) => s >= 0) || w.ax.some((a) => a !== 0);
    for (const name of Object.keys(walked)) assert.ok(any(walked[name]), `seed ${seed}, ${name} wrote nothing`);
  }
});

test('a wrong count would be seen: a list with a soldier and a count of 0 changes what the civilian does', async () => {
  const m = await load();
  const exact = buildWorld(m, 4);
  const wrong = new Uint16Array(N);
  const withSkips = runStates(m, 4, wrong);
  const walked = runStates(m, 4, exact);
  assert.notDeepEqual(withSkips['civilian IDLE'], walked['civilian IDLE']);
});
