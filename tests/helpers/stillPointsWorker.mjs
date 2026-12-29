// Thread for tests/node/stillPoints.test.js (E-720). Real spatial workers run one scripted world whose still types say so
// (`static isStatic`, kept in their cells) or not (every entity looked at on every frame, as before), and post a checksum
// of every frame: each cell's count and ids, the poses, each neighbour row in its order, the entries past the caps and the
// sprites without a body. Each thread has its own Grid statics. The script writes the columns and marks the change as the
// setters, the spawns and the despawns do (staticSceneryChangedAt); that they do is setterWorld's test.
import { parentPort, workerData } from 'node:worker_threads';

import { Transform } from '../../src/components/transform.js';
import { LINK_COUNT } from '../../src/components/transformLayout.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Grid } from '../../src/core/grid.js';
import { newLivingFrame } from '../../src/core/livingList.js';
import { Messages } from '../../src/core/messages.js';
import { staticSceneryChangedAt } from '../../src/core/staticScenery.js';
import { setDevChecks } from '../../src/core/debug/devChecks.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { OWN_SEQ } from '../../src/util/spatialOwnership.js';
import { bindMovedBodies, createMovedBodiesSab, publishMovedBodies } from '../../src/box2d/box2dMovedBodies.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { variantClass } from '../bench/methodVariant.mjs';
import { setupSpatialKernel } from '../bench/spatialWorkerMicrobench.mjs';
import { StillPoints } from '../../src/workers/stillPoints.js';

// What StillPoints' methods read from their module, for a variant compiled from its source.
const SCOPE = {
  Transform, Collider, SpriteRenderer, Grid, LINK_COUNT, entityIdNone: 0xffff, HIDDEN: -1, NO_PLACE: -2, UNPLACED: 0xffff,
  writePose(pos, e, x, y) {
    const changed = pos[e * 4] !== Math.fround(x) || pos[e * 4 + 1] !== Math.fround(y) || pos[e * 4 + 2] !== 0;
    pos.set([x, y, 0], e * 4);
    return changed;
  },
};

// layout, a letter a type in id order: S still points, M sprites and circles that move (B with a body), C a static type with
// a collider, N a type the grid never holds. still: whether the static types say so. mode: SpatialWorker._gridMoversMode.
const {
  layout = 'SM', still = true, mode = 0, workers: workerCount = 1, seed = 1, idWidth = 16, physics = false, frames = 70,
  patch = null, link = false, movers = 0.5, crowd = 0.33, cap = 6,
} = workerData;

const COMPONENTS = {
  S: ['Transform', 'SpriteRenderer'],
  M: ['Transform', 'SpriteRenderer', 'Collider'],
  B: ['Transform', 'SpriteRenderer', 'Collider', 'RigidBody'],
  C: ['Transform', 'SpriteRenderer', 'Collider'],
  N: ['Transform'],
};
const POOL = 230; // not a multiple of a block of ids, so two types share one
const n = layout.length * POOL;
const kindOf = (i) => layout[(i / POOL) | 0];
const classes = [...layout].map((kind, t) => ({
  name: `${kind}${t}`, startIndex: t * POOL, endIndex: (t + 1) * POOL, poolSize: POOL, entityType: t, components: COMPONENTS[kind],
  isStatic: still && (kind === 'S' || kind === 'C'), tickInterval: 1, ticks: false, engineProvided: true,
}));
const W = 1280;
const H = 1280;
const k = await setupSpatialKernel({
  n, workers: workerCount, classes, idWidth, noPhysics: !physics, ownership: workerCount > 1, publishMemory: 'product', wasm: {},
  spatial: {
    worldWidth: W, worldHeight: H, cellSize: 128, maxNeighbors: 24, maxEntitiesPerCell: cap, rowsPerBlock: 1,
    neighborReuseSkin: 0, neighborTickInterval: 2,
  },
});
const { workers } = k;
setDevChecks(false);
const versions = (GameObject.typeListVersions = new Int32Array(new SharedArrayBuffer(4 * classes.length)));
for (const w of workers) {
  w._gridMoversMode = mode;
  w.collectDetailedStats = true;
}
const kept = workers.map((w) => w._stills !== null);
if (patch) {
  const Patched = variantClass(StillPoints, [{ method: patch.method, edits: patch.edits }], SCOPE);
  for (const w of workers) if (w._stills) Object.setPrototypeOf(w._stills, Patched.prototype);
}
if (physics) bindMovedBodies(createMovedBodiesSab(n));

const rng = mulberry32(seed);
const present = new Uint8Array(n);
const vx = new Float32Array(n);
const vy = new Float32Array(n);
let moved = [];
/** In physics' list when it moves, comes, goes or changes shape: a collider alone has a body too. */
const hasBody = (i) => kindOf(i) === 'B' || kindOf(i) === 'C';

function place(i) {
  // `crowd` of them in one corner, whose cells go past their caps; a few outside the world; one now and then nowhere.
  const r = rng();
  const inCrowd = r < crowd;
  Transform.x[i] = inCrowd ? 300 + rng() * 160 : rng() * (W + 200) - 100;
  Transform.y[i] = inCrowd ? 500 + rng() * 160 : r > 0.99 ? NaN : rng() * (H + 200) - 100;
}
function spawn(i) {
  const kind = kindOf(i);
  Messages.reserveGeneration(i);
  place(i);
  Transform.rotC[i] = 1;
  Transform.rotS[i] = 0;
  Transform.active[i] = 1;
  SpriteRenderer.active[i] = kind === 'N' || rng() < 0.05 ? 0 : 1;
  Collider.active[i] = (kind === 'M' && i % 2 === 0) || kind === 'B' || kind === 'C' ? 1 : 0;
  Collider.shapeType[i] = ShapeType.Circle;
  Collider.radius[i] = 2 + rng() * 60;
  Collider.offsetX[i] = 0;
  Collider.offsetY[i] = 0;
  Collider.visualRange[i] = kind === 'M' || kind === 'B' || (kind === 'C' && i % 3 === 0) ? 60 + rng() * 120 : 0;
  RigidBody.active[i] = kind === 'B' ? 1 : 0;
  vx[i] = (rng() - 0.5) * 60;
  vy[i] = (rng() - 0.5) * 60;
  present[i] = 1;
  if (hasBody(i)) moved.push(i);
  Messages.activateGeneration(i);
  staticSceneryChangedAt(i);
}
function despawn(i) {
  Transform.active[i] = 0;
  Messages.releaseGeneration(i);
  Collider.active[i] = 0;
  RigidBody.active[i] = 0;
  SpriteRenderer.active[i] = 0;
  present[i] = 0;
  if (hasBody(i)) moved.push(i);
  staticSceneryChangedAt(i);
}
/** Somebody was born, died, was hidden or shown: the types tell it, as the spawns, the despawns and entity.active do. */
function tellTypes() {
  for (let t = 0; t < classes.length; t++) Atomics.add(versions, t, 1);
}
const pick = (want) => {
  for (let t = 0; t < 200; t++) {
    const i = (rng() * n) | 0;
    if (want(i)) return i;
  }
  return -1;
};
const isStillKind = (i) => kindOf(i) === 'S';

for (let i = 0; i < n; i++) {
  Transform.active[i] = SpriteRenderer.active[i] = Collider.active[i] = RigidBody.active[i] = 0;
  if (rng() < 0.7) spawn(i);
}
tellTypes();

function script(f) {
  let population = false;
  // Nobody moves for a while, then few, then most: every path of the choice.
  const share = f < 10 ? 0 : f < 30 ? 0.06 : movers;
  for (let i = 0; i < n; i++) {
    const kind = kindOf(i);
    if (!present[i] || (kind !== 'M' && kind !== 'B') || rng() >= share) continue;
    Transform.x[i] += vx[i];
    Transform.y[i] += vy[i];
    if (kind === 'B') moved.push(i);
  }
  // Births and deaths on two frames in three, now and then a rush (also as rows change owner: handOver), once all of the
  // still ones.
  if (f % 3 !== 0) {
    const times = f % 20 === 19 || f === 20 || f === 50 ? 80 : 4;
    for (let t = 0; t < times; t++) {
      const dead = pick((i) => present[i]);
      if (dead >= 0) despawn(dead);
      const born = pick((i) => !present[i]);
      if (born >= 0) spawn(born);
      population = true;
    }
  }
  if (f === 40) {
    for (let i = 0; i < n; i++) if (isStillKind(i) && present[i]) despawn(i);
    population = true;
  }
  if (f === 43) {
    for (let i = 0; i < n; i++) if (isStillKind(i) && rng() < 0.8) spawn(i);
    population = true;
  }
  // A still one moved by a setter; shown and hidden; hidden whole (entity.active) and back; to NaN and back.
  for (let t = 0; t < 3; t++) {
    const i = pick((e) => present[e] && isStillKind(e));
    if (i < 0) break;
    const what = (f + t) % 4;
    if (what === 0) place(i);
    else if (what === 1) SpriteRenderer.active[i] ^= 1;
    else if (what === 2) {
      Transform.active[i] ^= 1;
      population = true;
    }
    else Transform.x[i] += 3;
    staticSceneryChangedAt(i);
  }
  // A slot whose entity died and another was born in it between two looks.
  if (f % 7 === 2) {
    const i = pick((e) => present[e]);
    despawn(i);
    spawn(i);
    population = true;
  }
  // A collider grown on a static type that has one: no mark says so (physics lists its body).
  if (f % 5 === 4) {
    const i = pick((e) => present[e] && kindOf(e) === 'C');
    if (i >= 0) Collider.radius[i] += 25;
    if (i >= 0) Collider.visualRange[i] = 100;
    if (i >= 0) moved.push(i);
  }
  if (link && f === 25) {
    // Linked to a parent, as Transform.writeLink does, and from then on moved by nobody's setter.
    const i = pick((e) => present[e] && isStillKind(e) && SpriteRenderer.active[e]);
    Transform.links[LINK_COUNT] = 1;
    Transform.parent[i] = pick((e) => kindOf(e) === 'M' && present[e]);
    staticSceneryChangedAt(i);
    script.child = i;
  }
  if (link && f > 25 && present[script.child]) Transform.x[script.child] += 9;
  if (population) tellTypes();
  if (physics) publishMovedBodies(Int32Array.from(new Set(moved)), null, new Set(moved).size, null, 0, null);
  moved = [];
}

/** E-586: the rows' owners change at two frames, by the workers' own hand-over (worker 0 weighs nothing by the clock). */
function handOver(f) {
  if (workerCount < 2) return;
  for (const w of workers) w._ownFrames = -1e9;
  if (f !== 20 && f !== 50) return;
  const w = workers[0];
  w._ownCommitted.set(w._ownProposal);
  const rows = w.gridHeight;
  const edge = f === 20 ? 0.7 : 0.35;
  for (let r = 0; r < rows; r++) {
    w._ownProposal[r] = r < rows * edge ? 0 : 1 + Math.min(workerCount - 2, ((((r / rows) - edge) / (1 - edge)) * (workerCount - 1)) | 0);
  }
  Atomics.add(w._ownCtl, OWN_SEQ, 1);
}

const mix = (h, v) => Math.imul(h ^ v, 16777619) >>> 0;
const bits = new Uint32Array(workers[0].entityPosData.buffer, workers[0].entityPosData.byteOffset, n * 4);
function sums() {
  let cells = 2166136261;
  for (let c = 0; c < k.gridMetadata.totalCells; c++) {
    const count = Grid._gridCounts[c * Grid.cellByteSize];
    cells = mix(cells, count);
    const at = c * Grid._cellIdStride + Grid._headerIds;
    for (let e = 0; e < count; e++) cells = mix(cells, Grid._gridEntities[at + e]);
  }
  let poses = 2166136261;
  let rows = 2166136261;
  const stride = Grid._stride;
  for (let i = 0; i < n; i++) {
    if (!present[i]) continue;
    for (let c = 0; c < 3; c++) poses = mix(poses, bits[i * 4 + c]);
    const count = Grid.neighborData[i * stride];
    rows = mix(rows, count);
    for (let e = 1; e <= count; e++) rows = mix(rows, Grid.neighborData[i * stride + e]);
  }
  return {
    cells, poses, rows,
    overflow: workers.reduce((s, w) => s + w._cellOverflow, 0),
    noBody: workers[0]._noBodyCount + (workers[0]._stills ? workers[0]._stills.shown : 0),
  };
}

const out = [];
const paths = [];
const processed = [];
for (let f = 0; f < frames; f++) {
  script(f);
  handOver(f);
  newLivingFrame();
  for (const w of workers) w.update(16.67, 1, false);
  out.push(sums());
  paths.push(workers[0]._gridMoversThisFrame);
  processed.push(workers.reduce((s, w) => s + w.entitiesProcessedThisFrame, 0));
}
parentPort.postMessage({
  sums: out, paths, processed, kept, keptAtEnd: workers.map((w) => w._stills !== null), rows: workers.map((w) => w.ownedRowCount),
});
