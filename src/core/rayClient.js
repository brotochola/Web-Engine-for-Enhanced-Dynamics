// Ray's casts in WASM (E-607 hasLineOfSight, E-614 the closest hit: wasm/rayCast.c), in the workers that run a game's code:
// the logic workers and the custom workers. The kernel reads the pose, the colliders and the spatial grid where the scene
// keeps them, the engine block, from a table of their byte offsets: one for the scene, which every worker writes with the
// same values, once. A ray and its hit's distance are doubles, so they go through memory too: a lane of each worker's own.
// Ray does not import this file, so the page does not carry it: a ray cast there takes Ray's walk in JavaScript.

import { Transform } from '../components/transform.js';
import { Collider } from '../components/collider.js';
import { ShapeType } from '../box2d/box2dConstants.js';
import { putColliderColumns } from '../util/colliderColumns.js';
import { entityIdBytes } from '../util/entityIdWidth.js';
import { loadWasmKernel } from '../util/wasmKernel.js';
import { putColumn } from '../util/wasmColumnTable.js';
import { RAY_LANES, RAY_LANE_DOUBLES, RAY_TABLE_SLOTS } from '../util/wasmMemoryMap.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { ChainPoints } from './chainPoints.js';
import { ColliderFixture } from './colliderFixture.js';
import { Grid } from './grid.js';
import { Ray } from './ray.js';
import { onSceneReset } from '../util/sceneReset.js';

/** wasm/rayCast.c's column table, slot for slot. */
export const RAY_TABLE_COLUMNS = [
  'gInvCell', 'gInvCellHigh', 'gCell', 'gCellHigh', 'gSkinSlop', 'gSkinSlopHigh', 'gCols', 'gRows', 'gCellBytes', 'entities',
  'gGrid',
  'tActive', 'tX', 'tY', 'tRotC', 'tRotS',
  'cActive', 'cShape', 'cLayer', 'cOffX', 'cOffY', 'cRadius', 'cWidth', 'cHeight',
  'cPolyCount', 'cFixtureCount', 'cPvx', 'cPvy', 'cPnx', 'cPny',
  'fActive', 'fNext', 'fVertCount', 'fVx', 'fVy', 'fNx', 'fNy', 'fHead', 'fMax',
  'pXY', 'pBegin', 'pCount', 'pLoop',
  'cMask',
];
const SLOT = Object.fromEntries(RAY_TABLE_COLUMNS.map((name, k) => [name, k]));
/** The table's last slot: how many workers took a lane. */
const LANES_TAKEN = RAY_TABLE_SLOTS - 1;
if (RAY_TABLE_COLUMNS.length > LANES_TAKEN) throw new Error('rayCast: the column table outgrew its region');

// The kernel's shape numbers.
if (ShapeType.Box !== 0 || ShapeType.Circle !== 1 || ShapeType.Polygon !== 2 || ShapeType.Chain !== 3) {
  throw new Error('rayCast: ShapeType changed; update wasm/rayShapes.h');
}

/** This worker's kernels, their memory, its table there and this worker's lane; null until they are loaded. */
let loaded = null;

/**
 * Load the kernels and hand them to Ray, at the end of a worker's init. With physics the pose is bound later, at box2dReady:
 * the worker calls connectRayKernel after it.
 * @param {WebAssembly.Memory | null} memory the engine block's memory
 * @param {{ rayTableByte: number } | null} collect its layout (renderQueueMemory.js collectLayout); null: the scene has
 *   no colliders in it, and Ray keeps its JavaScript
 */
export async function loadRayKernel(memory, collect) {
  loaded = null;
  Ray._sightKernel = null;
  Ray._castKernel = null;
  if (!memory || !collect) return;
  const names = entityIdBytes() === 4 ? ['line_of_sight_u32', 'ray_cast_u32'] : ['line_of_sight', 'ray_cast'];
  const k = await loadWasmKernel('rayCast', engineWasmUrl, memory, names);
  const { buffer } = memory;
  const tableByte = collect.rayTableByte;
  const lane = Atomics.add(new Int32Array(buffer, tableByte, RAY_TABLE_SLOTS), LANES_TAKEN, 1);
  if (lane >= RAY_LANES) return;
  const laneByte = tableByte + RAY_TABLE_SLOTS * 4 + lane * RAY_LANE_DOUBLES * 8;
  loaded = { buffer, sight: k[names[0]], cast: k[names[1]], tableByte, lane: new Float64Array(buffer, laneByte, RAY_LANE_DOUBLES) };
  connectRayKernel();
}

/** Point the kernels at the columns and let Ray use them, once they are all bound; until then Ray keeps its JavaScript. */
export function connectRayKernel() {
  // No pose before box2dReady; no grid in a scene without spatial workers, whose rays meet nothing.
  if (loaded === null || !Transform.x || !Grid._gridCounts) return;
  const table = columnTable(loaded.buffer);
  if (table === null) {
    console.warn('WeedJS: Ray casts in JavaScript here: the scene\'s colliders or its grid are not in the engine block.');
    return;
  }
  // Whole, over the same values: another worker's ray may be reading it.
  new Uint32Array(loaded.buffer, loaded.tableByte, table.length).set(table);
  Ray._kernelTable = loaded.tableByte;
  Ray._kernelLane = loaded.lane;
  Ray._sightKernel = loaded.sight;
  Ray._castKernel = loaded.cast;
}

/** The kernel's table for the columns as they are bound now; null when one of them is not in `buffer`. */
function columnTable(buffer) {
  const t = new Uint32Array((RAY_TABLE_COLUMNS.length + 1) & ~1); // whole doubles
  const Ids = entityIdBytes() === 4 ? Uint32Array : Uint16Array;
  if (Grid._gridCounts.buffer !== buffer || !(Grid._gridEntities instanceof Ids)) return null;
  if (!putColliderColumns(t, SLOT, buffer, Transform, Collider, ColliderFixture, ChainPoints)) return null;
  // N-689: the targets' collisionMask, which a hit must take the query's category in.
  if (!putColumn(t, SLOT.cMask, Collider.collisionMask, true, buffer)) return null;
  const doubles = new Float64Array(t.buffer);
  doubles[SLOT.gInvCell / 2] = Grid.invCellSize;
  doubles[SLOT.gCell / 2] = Grid.cellSize;
  doubles[SLOT.gSkinSlop / 2] = Ray._skinSlop;
  t[SLOT.gCols] = Grid.gridWidth;
  t[SLOT.gRows] = Grid.gridHeight;
  t[SLOT.gCellBytes] = Grid.cellByteSize;
  t[SLOT.gGrid] = Grid._gridCounts.byteOffset;
  t[SLOT.entities] = Transform.active.length;
  return t;
}

// N-666: the scene ends, and its kernels' memory goes with it (Ray's statics put back its own view of them).
onSceneReset(() => {
  loaded = null;
});
