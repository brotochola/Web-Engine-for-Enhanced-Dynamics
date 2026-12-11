// The bullet tick in WASM (E-76 W19, wasm/bulletTick.c): loads it onto the engine block, where the scene keeps the
// bullets, Transform, Collider with its fixtures and chain points, and the spatial grid, and points its column table at
// them each frame.

import { loadWasmKernel } from '../util/wasmKernel.js';
import { entityIdBytes } from '../util/entityIdWidth.js';
import { ShapeType } from '../box2d/box2dConstants.js';
import { BULLET_TABLE_SLOTS } from '../util/wasmMemoryMap.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { putColumn } from '../util/wasmColumnTable.js';


/** The shipped tick (hoisted, no ray stamps); its other variants are a test module (tests/bench/bulletTickKernel.mjs). */
export const BULLET_TICK_VARIANT = 'bullet_tick_lean';

/** wasm/bulletTick.c's column table, slot for slot. */
export const BULLET_TICK_SLOTS = [
  'bActive', 'bX', 'bY', 'bPrevX', 'bPrevY', 'bVx', 'bVy', 'bSpeed', 'bRotC', 'bRotS', 'bDamage', 'bOwner', 'bShooter',
  'bOwnerLife',
  'oActive', 'oImpacts', 'oReturned', 'results',
  'tActive', 'tX', 'tY', 'tRotC', 'tRotS', 'tLife',
  'cActive', 'cShape', 'cLayer', 'cOffX', 'cOffY', 'cRadius', 'cWidth', 'cHeight',
  'cPolyCount', 'cFixtureCount', 'cPvx', 'cPvy', 'cPnx', 'cPny', 'cTrigger',
  'gGrid', 'gStamp', 'gGen',
  'fActive', 'fNext', 'fVertCount', 'fVx', 'fVy', 'fNx', 'fNy', 'fHead', 'fMax',
  'pXY', 'pBegin', 'pCount', 'pLoop',
];
const SLOT = Object.fromEntries(BULLET_TICK_SLOTS.map((name, k) => [name, k]));
if (BULLET_TICK_SLOTS.length > BULLET_TABLE_SLOTS) throw new Error('bulletTick: the column table outgrew its region');

// The kernel's shape numbers.
if (ShapeType.Box !== 0 || ShapeType.Circle !== 1 || ShapeType.Polygon !== 2 || ShapeType.Chain !== 3) {
  throw new Error('bulletTick: ShapeType changed; update wasm/bulletTick.c');
}

/**
 * @param {WebAssembly.Memory} memory
 * @param {{ tableByte: number, resultsByte: number, returnedByte: number, stampByte?: number, activeByte: number,
 *   impactsByte: number, bullets: number, entities: number, impacts: number }} layout the kernel's regions in that
 *   memory: the active list and the impact records it writes (the pool copies them out), its returned list, results
 *   and table; the ray stamps only for a test variant that keeps them
 * @param {string} [variant] the export: the engine takes the default; tests and benches pick another with `wasmUrl`
 * @param {string|URL} [wasmUrl] the module (tests/fixtures/wasm/bulletTick.wasm holds every variant)
 */
export async function bindBulletTick(memory, layout, variant = BULLET_TICK_VARIANT, wasmUrl = engineWasmUrl) {
  // 32-bit entity ids (the grid's ids, the owners) and a pool past 65 535 bullets (the active list) take the lean
  // tick's 32-bit forms; the other variants are 16-bit (benches).
  const wideIds = entityIdBytes() === 4;
  const wideSlots = (layout.bullets | 0) > 65535;
  let name = variant;
  if (wideIds || wideSlots) {
    if (variant !== 'bullet_tick_lean') throw new Error(`bulletTick: ${variant} has no 32-bit form`);
    name = wideIds && wideSlots ? 'bullet_tick_lean_u32' : wideIds ? 'bullet_tick_lean_ids32' : 'bullet_tick_lean_slots32';
  }
  const k = await loadWasmKernel('bulletTick', wasmUrl, memory, [name]);
  const buffer = memory.buffer;
  const table = new Uint32Array(buffer, layout.tableByte, BULLET_TICK_SLOTS.length);
  table[SLOT.results] = layout.resultsByte;
  table[SLOT.oReturned] = layout.returnedByte;
  table[SLOT.oActive] = layout.activeByte;
  table[SLOT.oImpacts] = layout.impactsByte;
  table[SLOT.gStamp] = layout.stampByte | 0;
  table[SLOT.gGen] = 0;
  return {
    buffer,
    tick: k[name],
    wideIds,
    table,
    tableByte: layout.tableByte,
    results: new Int32Array(buffer, layout.resultsByte, 4),
    returned: new Uint32Array(buffer, layout.returnedByte, layout.bullets),
    stamp: layout.stampByte ? new Uint32Array(buffer, layout.stampByte, layout.entities) : new Uint32Array(0),
    // The active list ([0] unused here: the count is results[0] - 1) and the impacts, 6 floats each.
    activeOut: new (wideSlots ? Uint32Array : Uint16Array)(buffer, layout.activeByte, layout.bullets + 1),
    impacts: new Float32Array(buffer, layout.impactsByte, layout.impacts * 6),
    impactCap: layout.impacts | 0,
    // The grid's size as the tick takes it: no cells while the memory holds no grid (writeBulletColumns).
    gridCols: 0,
    gridRows: 0,
  };
}

/**
 * The column table for this frame. False when a column the tick reads or writes is not in the memory, or the owners are
 * not at the bound width. A grid that is not there (a scene without spatial workers) is one of no cells.
 */
export function writeBulletColumns(b, BulletComponent, Transform, Collider, Grid, ColliderFixture, ChainPoints) {
  const t = b.table;
  const buffer = b.buffer;
  // A column the scene has must be in the memory; one it lacks is 0, which the kernel reads as absent.
  let ok = 1;
  const bc = BulletComponent;
  ok &= putColumn(t, SLOT.bActive, bc.active, true, buffer);
  ok &= putColumn(t, SLOT.bX, bc.x, true, buffer);
  ok &= putColumn(t, SLOT.bY, bc.y, true, buffer);
  ok &= putColumn(t, SLOT.bPrevX, bc.prevX, true, buffer);
  ok &= putColumn(t, SLOT.bPrevY, bc.prevY, true, buffer);
  ok &= putColumn(t, SLOT.bVx, bc.vx, true, buffer);
  ok &= putColumn(t, SLOT.bVy, bc.vy, true, buffer);
  ok &= putColumn(t, SLOT.bSpeed, bc.speed, true, buffer);
  ok &= putColumn(t, SLOT.bRotC, bc.bulletRotC, true, buffer);
  ok &= putColumn(t, SLOT.bRotS, bc.bulletRotS, true, buffer);
  ok &= putColumn(t, SLOT.bDamage, bc.damage, true, buffer);
  ok &= putColumn(t, SLOT.bOwner, bc.ownerId, true, buffer);
  ok &= putColumn(t, SLOT.bShooter, bc.shooterEntityType, true, buffer);
  ok &= putColumn(t, SLOT.bOwnerLife, bc.ownerLife, true, buffer);
  const Ids = b.wideIds ? Uint32Array : Uint16Array;
  if (!(bc.ownerId instanceof Ids)) ok = 0;
  ok &= putColumn(t, SLOT.tActive, Transform.active, true, buffer);
  ok &= putColumn(t, SLOT.tX, Transform.x, true, buffer);
  ok &= putColumn(t, SLOT.tY, Transform.y, true, buffer);
  ok &= putColumn(t, SLOT.tRotC, Transform.rotC, false, buffer);
  ok &= putColumn(t, SLOT.tRotS, Transform.rotS, false, buffer);
  ok &= putColumn(t, SLOT.tLife, Transform.life, true, buffer);
  ok &= putColumn(t, SLOT.cActive, Collider.active, true, buffer);
  ok &= putColumn(t, SLOT.cShape, Collider.shapeType, true, buffer);
  ok &= putColumn(t, SLOT.cLayer, Collider.collisionLayer, true, buffer);
  ok &= putColumn(t, SLOT.cOffX, Collider.offsetX, true, buffer);
  ok &= putColumn(t, SLOT.cOffY, Collider.offsetY, true, buffer);
  ok &= putColumn(t, SLOT.cRadius, Collider.radius, true, buffer);
  ok &= putColumn(t, SLOT.cWidth, Collider.width, true, buffer);
  ok &= putColumn(t, SLOT.cHeight, Collider.height, true, buffer);
  ok &= putColumn(t, SLOT.cPolyCount, Collider.polyCount, true, buffer);
  ok &= putColumn(t, SLOT.cFixtureCount, Collider.fixtureCount, false, buffer);
  ok &= putColumn(t, SLOT.cPvx, Collider.polyVertexX, true, buffer);
  ok &= putColumn(t, SLOT.cPvy, Collider.polyVertexY, true, buffer);
  ok &= putColumn(t, SLOT.cPnx, Collider.polyNormalX, true, buffer);
  ok &= putColumn(t, SLOT.cPny, Collider.polyNormalY, true, buffer);
  ok &= putColumn(t, SLOT.cTrigger, Collider.isTrigger, true, buffer);
  const fx = ColliderFixture;
  ok &= putColumn(t, SLOT.fActive, fx.active, false, buffer);
  ok &= putColumn(t, SLOT.fNext, fx.next, false, buffer);
  ok &= putColumn(t, SLOT.fVertCount, fx.vertCount, false, buffer);
  ok &= putColumn(t, SLOT.fVx, fx.vertexX, false, buffer);
  ok &= putColumn(t, SLOT.fVy, fx.vertexY, false, buffer);
  ok &= putColumn(t, SLOT.fNx, fx.normalX, false, buffer);
  ok &= putColumn(t, SLOT.fNy, fx.normalY, false, buffer);
  ok &= putColumn(t, SLOT.fHead, fx.head, false, buffer);
  t[SLOT.fMax] = fx.maxCount;
  const ch = ChainPoints;
  ok &= putColumn(t, SLOT.pXY, ch.xy, false, buffer);
  ok &= putColumn(t, SLOT.pBegin, ch.begin, false, buffer);
  ok &= putColumn(t, SLOT.pCount, ch.count, false, buffer);
  ok &= putColumn(t, SLOT.pLoop, ch.loop, false, buffer);
  const counts = Grid._gridCounts;
  const gridHere = Boolean(counts) && counts.buffer === buffer && Grid._gridEntities instanceof Ids;
  t[SLOT.gGrid] = gridHere ? counts.byteOffset : 0;
  b.gridCols = gridHere ? Grid.gridWidth : 0;
  b.gridRows = gridHere ? Grid.gridHeight : 0;
  return ok === 1;
}
