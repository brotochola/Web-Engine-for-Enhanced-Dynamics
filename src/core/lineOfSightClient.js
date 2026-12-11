// Ray.hasLineOfSight in WASM (E-607, wasm/lineOfSight.c), in the workers that run a game's code: the logic workers and the
// custom workers. The kernel reads the pose, the colliders and the spatial grid where the scene keeps them, the engine
// block, from a table of their byte offsets: one for the scene, which every worker writes with the same values, once.
// Ray does not import this file, so the page does not carry it: a ray cast there takes Ray's linecast.

import { Transform } from '../components/transform.js';
import { Collider } from '../components/collider.js';
import { ShapeType } from '../box2d/box2dConstants.js';
import { putColliderColumns } from '../util/colliderColumns.js';
import { entityIdBytes } from '../util/entityIdWidth.js';
import { loadWasmKernel } from '../util/wasmKernel.js';
import { SIGHT_TABLE_SLOTS } from '../util/wasmMemoryMap.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { ChainPoints } from './chainPoints.js';
import { ColliderFixture } from './colliderFixture.js';
import { Grid } from './grid.js';
import { Ray } from './ray.js';

/** wasm/lineOfSight.c's column table, slot for slot. */
export const LINE_OF_SIGHT_SLOTS = [
  'gInvCell', 'gInvCellHigh', 'gCell', 'gCellHigh', 'gCols', 'gRows', 'gCellBytes', 'entities', 'gGrid',
  'tActive', 'tX', 'tY', 'tRotC', 'tRotS',
  'cActive', 'cShape', 'cLayer', 'cOffX', 'cOffY', 'cRadius', 'cWidth', 'cHeight',
  'cPolyCount', 'cFixtureCount', 'cPvx', 'cPvy', 'cPnx', 'cPny',
  'fActive', 'fNext', 'fVertCount', 'fVx', 'fVy', 'fNx', 'fNy', 'fHead', 'fMax',
  'pXY', 'pBegin', 'pCount', 'pLoop',
];
const SLOT = Object.fromEntries(LINE_OF_SIGHT_SLOTS.map((name, k) => [name, k]));
if (LINE_OF_SIGHT_SLOTS.length > SIGHT_TABLE_SLOTS) throw new Error('lineOfSight: the column table outgrew its region');

// The kernel's shape numbers.
if (ShapeType.Box !== 0 || ShapeType.Circle !== 1 || ShapeType.Polygon !== 2 || ShapeType.Chain !== 3) {
  throw new Error('lineOfSight: ShapeType changed; update wasm/rayShapes.h');
}

/** The kernel of this worker, its memory and its table there; null until it is loaded. */
let loaded = null;

/**
 * Load the kernel and hand it to Ray, at the end of a worker's init. With physics the pose is bound later, at box2dReady:
 * the worker calls connectLineOfSight after it.
 * @param {WebAssembly.Memory | null} memory the engine block's memory
 * @param {{ sightTableByte: number } | null} collect its layout (renderQueueMemory.js collectLayout); null: the scene has
 *   no colliders in it, and Ray keeps its linecast
 */
export async function loadLineOfSight(memory, collect) {
  loaded = null;
  Ray._sight = null;
  if (!memory || !collect) return;
  const name = entityIdBytes() === 4 ? 'line_of_sight_u32' : 'line_of_sight';
  const k = await loadWasmKernel('lineOfSight', engineWasmUrl, memory, [name]);
  loaded = { buffer: memory.buffer, sight: k[name], tableByte: collect.sightTableByte };
  connectLineOfSight();
}

/** Point the kernel at the columns and let Ray use it, once they are all bound; until then Ray keeps its linecast. */
export function connectLineOfSight() {
  // No pose before box2dReady; no grid in a scene without spatial workers, whose rays meet nothing.
  if (loaded === null || !Transform.x || !Grid._gridCounts) return;
  const table = columnTable(loaded.buffer);
  if (table === null) {
    console.warn('WeedJS: Ray.hasLineOfSight runs in JavaScript here: the scene\'s colliders or its grid are not in the engine block.');
    return;
  }
  // Whole, over the same values: another worker's ray may be reading it.
  new Uint32Array(loaded.buffer, loaded.tableByte, table.length).set(table);
  Ray._sightTable = loaded.tableByte;
  Ray._sight = loaded.sight;
}

/** The kernel's table for the columns as they are bound now; null when one of them is not in `buffer`. */
function columnTable(buffer) {
  const t = new Uint32Array(LINE_OF_SIGHT_SLOTS.length + 1); // whole doubles
  const Ids = entityIdBytes() === 4 ? Uint32Array : Uint16Array;
  if (Grid._gridCounts.buffer !== buffer || !(Grid._gridEntities instanceof Ids)) return null;
  if (!putColliderColumns(t, SLOT, buffer, Transform, Collider, ColliderFixture, ChainPoints)) return null;
  const doubles = new Float64Array(t.buffer);
  doubles[SLOT.gInvCell / 2] = Grid.invCellSize;
  doubles[SLOT.gCell / 2] = Grid.cellSize;
  t[SLOT.gCols] = Grid.gridWidth;
  t[SLOT.gRows] = Grid.gridHeight;
  t[SLOT.gCellBytes] = Grid.cellByteSize;
  t[SLOT.gGrid] = Grid._gridCounts.byteOffset;
  t[SLOT.entities] = Transform.active.length;
  return t;
}
