// The WASM visibility gather (E-76 W2b): loads visibilityGather.wasm onto the render-queue memory (Phase 4: Box2D's
// block), where the scene keeps every column one light's neighbour walk reads (Transform, Collider, LightOccluder,
// RigidBody and the published poses, Grid's neighbour rows) and the lighting worker's visibility regions it packs into
// (visibilityMemory.js, placed there). gather_light does _buildVisibilityPolygonsSwept's neighbour loop for one
// light; the compound solids come back as event records, in neighbour order, for the JS (the W1 raster). The kernel
// can also send an event a packed occluder (the old fan pass's self-lit candidates, `selfLit`): the walls' sweep no longer
// asks for them (OL-15), and the branch goes with the kernel's next build.

import { loadWasmKernel } from '../../util/wasmKernel.js';
import { GATHER_EVENT_BYTES, GATHER_TABLE_SLOTS } from '../../util/wasmMemoryMap.js';
import { ShapeType } from '../../box2d/box2dConstants.js';
import { engineWasmUrl } from '../../wasm/engine.js';
import { putColumn } from '../../util/wasmColumnTable.js';

/** wasm/visibilityGather.c's column table, slot for slot. */
export const GATHER_SLOTS = [
  'nRows', 'nStride',
  'tActive', 'tX', 'tY', 'tRotC', 'tRotS',
  'oActive', 'oBlock',
  'cActive', 'cShape', 'cRadius', 'cWidth', 'cHeight', 'cOffX', 'cOffY', 'cPolyCount', 'cPolyX', 'cPolyY',
  'cCentroidX', 'cCentroidY', 'cFixtures',
  'fHeads',
  'bActive', 'pX', 'pY', 'pRotC', 'pRotS', 'qX', 'qY', 'qRotC', 'qRotS', 'bInterpolate',
  'vKind', 'vCx', 'vCy', 'vCr', 'vVertStart', 'vVertCount', 'vVertsX', 'vVertsY', 'vMaxOccluders',
  'eEvents', 'eSelfLit', 'results',
  // OL-12: where each packed occluder's code for the walls' rows goes (0: not asked for).
  'vOccCode',
];
/**
 * N-158: where the light's doubles go in the table (wasm/visibilityGather.c GATHER_ARGS_SLOT): lx, ly, radius, alpha, then
 * a cone's edges e1x, e1y, e2x, e2y, written before each gather call (the calls take integers only: E-85).
 */
const GATHER_ARGS_SLOT = 48;
export const GATHER_ARGS = 8;
if (GATHER_SLOTS.length > GATHER_ARGS_SLOT || GATHER_ARGS_SLOT + GATHER_ARGS * 2 > GATHER_TABLE_SLOTS) {
  throw new Error('visibilityGather: the column table outgrew its region');
}
const SLOT = Object.fromEntries(GATHER_SLOTS.map((name, k) => [name, k]));

// The kernel's shape codes (visibilityGather.c) are ShapeType's.
if (ShapeType.Box !== 0 || ShapeType.Circle !== 1 || ShapeType.Polygon !== 2 || ShapeType.Chain !== 3) {
  throw new Error('visibilityGather: ShapeType changed; wasm/visibilityGather.c holds the old codes');
}

export const GATHER_EV_SOLID = 1;
/** An event record in i32 words and in doubles (the pose starts at double 2). */
export const GATHER_EVENT_I32 = GATHER_EVENT_BYTES >> 2;
export const GATHER_EVENT_F64 = GATHER_EVENT_BYTES >> 3;

/**
 * Bind the kernel to the render-queue memory: the gather's regions there (renderQueueMemoryRegions' collect
 * visibility part) and the visibility memory placed in it (createVisibilityMemory's place), whose scratch it fills.
 * @param {WebAssembly.Memory} memory
 * @param {{ tableByte: number, resultsByte: number, eventsByte: number, events: number }} v
 * @param {{ layout: Record<string, number> }} vm
 */
export async function bindVisibilityGather(memory, v, vm) {
  const k = await loadWasmKernel('visibilityGather', engineWasmUrl, memory, [
    'gather_light', 'gather_light_u32', 'gather_light_cone', 'gather_light_cone_u32',
  ]);
  const buffer = memory.buffer;
  if ((v.tableByte & 7) !== 0) throw new Error('visibilityGather: the column table must start on 8 bytes (its args are doubles)');
  const table = new Uint32Array(buffer, v.tableByte, GATHER_SLOTS.length);
  table.fill(0);
  const L = vm.layout;
  table[SLOT.vKind] = L.kindByte;
  table[SLOT.vCx] = L.cxByte;
  table[SLOT.vCy] = L.cyByte;
  table[SLOT.vCr] = L.crByte;
  table[SLOT.vVertStart] = L.vertStartByte;
  table[SLOT.vVertCount] = L.vertCountByte;
  table[SLOT.vVertsX] = L.vertsXByte;
  table[SLOT.vVertsY] = L.vertsYByte;
  table[SLOT.vMaxOccluders] = L.maxOccluders;
  table[SLOT.eEvents] = v.eventsByte;
  table[SLOT.results] = v.resultsByte;
  return {
    buffer,
    gather16: k.gather_light,
    gather32: k.gather_light_u32,
    /** gather_light(tableByte, light), the light's doubles in args first: the occluders packed. The export for the rows' width. */
    gather: k.gather_light,
    gatherCone16: k.gather_light_cone,
    gatherCone32: k.gather_light_cone_u32,
    /**
     * DX-SPOT: gather_light_cone(tableByte, light, wideCone), args[0..7] written first (lx, ly, radius, alpha, e1x, e1y,
     * e2x, e2y): a cone light's gather, which also drops what lies wholly outside its wedge (edges e1 to e2
     * counter-clockwise, unit, world space).
     */
    gatherCone: k.gather_light_cone,
    table,
    /** N-158: the light's doubles for the next gather call (the table's args block). */
    args: new Float64Array(buffer, v.tableByte + GATHER_ARGS_SLOT * 4, GATHER_ARGS),
    tableByte: v.tableByte,
    /** [0] occluders, [1] vertices, [2] events, [3] 1 when the occluder cap stopped the walk. */
    results: new Int32Array(buffer, v.resultsByte, 4),
    eventsI32: new Int32Array(buffer, v.eventsByte, v.events * GATHER_EVENT_I32),
    eventsF64: new Float64Array(buffer, v.eventsByte, v.events * GATHER_EVENT_F64),
    events: v.events,
  };
}

/**
 * The column table for this frame (the published pose generations move each frame) and b.gather for the
 * neighbour rows' width. False when a column the gather reads is not in the memory, or a row could hold more
 * neighbours than the event records: no wall stops a lamp that frame, and the lighting worker says so once (CR-38: there is
 * no JS gather; its twin for the tests is tests/reference/visibilityGatherJs.mjs).
 */
export function writeGatherColumns(b, worker, Grid, Transform, Collider, LightOccluder, ColliderFixture, selfLit, occCodeByte = 0) {
  const t = b.table;
  const buffer = b.buffer;
  // A column the scene has must be in the memory; one it lacks is 0, which the kernel reads as absent.
  let ok = 1;
  const rows = Grid.neighborData;
  const stride = Grid._stride | 0;
  ok &= putColumn(t, SLOT.nRows, rows, true, buffer);
  if (!(stride > 0) || stride - 1 > b.events) ok = 0;
  t[SLOT.nStride] = stride;
  b.gather = rows instanceof Uint32Array ? b.gather32 : b.gather16;
  b.gatherCone = rows instanceof Uint32Array ? b.gatherCone32 : b.gatherCone16;
  ok &= putColumn(t, SLOT.tActive, Transform.active, true, buffer);
  ok &= putColumn(t, SLOT.tX, Transform.x, true, buffer);
  ok &= putColumn(t, SLOT.tY, Transform.y, true, buffer);
  ok &= putColumn(t, SLOT.tRotC, Transform.rotC, false, buffer);
  ok &= putColumn(t, SLOT.tRotS, Transform.rotS, false, buffer);
  ok &= putColumn(t, SLOT.oActive, LightOccluder.active, true, buffer);
  ok &= putColumn(t, SLOT.oBlock, LightOccluder.block, false, buffer);
  ok &= putColumn(t, SLOT.cActive, Collider.active, true, buffer);
  ok &= putColumn(t, SLOT.cShape, Collider.shapeType, true, buffer);
  ok &= putColumn(t, SLOT.cRadius, Collider.radius, true, buffer);
  ok &= putColumn(t, SLOT.cWidth, Collider.width, true, buffer);
  ok &= putColumn(t, SLOT.cHeight, Collider.height, true, buffer);
  ok &= putColumn(t, SLOT.cOffX, Collider.offsetX, true, buffer);
  ok &= putColumn(t, SLOT.cOffY, Collider.offsetY, true, buffer);
  ok &= putColumn(t, SLOT.cPolyCount, Collider.polyCount, true, buffer);
  ok &= putColumn(t, SLOT.cPolyX, Collider.polyVertexX, true, buffer);
  ok &= putColumn(t, SLOT.cPolyY, Collider.polyVertexY, true, buffer);
  ok &= putColumn(t, SLOT.cCentroidX, Collider.polyCentroidX, false, buffer);
  ok &= putColumn(t, SLOT.cCentroidY, Collider.polyCentroidY, false, buffer);
  // The fixture counts and the pool's head list's length: the JS takes a collider for a compound solid only
  // with both; the kernel reads the counts, and the heads only for their length.
  const heads = ColliderFixture.head;
  ok &= putColumn(t, SLOT.cFixtures, heads ? Collider.fixtureCount : null, false, buffer);
  t[SLOT.fHeads] = heads ? heads.length : 0;
  // LW-6: the pose source's columns are empty without physics or before its first publish (wallPoseLatch.js).
  const bodies = worker._poseX.length !== 0 && worker._rbActive.length !== 0 ? worker._rbActive : null;
  const live = bodies !== null;
  ok &= putColumn(t, SLOT.bActive, bodies, false, buffer);
  ok &= putColumn(t, SLOT.pX, live ? worker._poseX : null, live, buffer);
  ok &= putColumn(t, SLOT.pY, live ? worker._poseY : null, live, buffer);
  ok &= putColumn(t, SLOT.pRotC, live ? worker._poseRotC : null, live, buffer);
  ok &= putColumn(t, SLOT.pRotS, live ? worker._poseRotS : null, live, buffer);
  // The generation before it: none until the second publish (0, and the kernel does not interpolate).
  const prev = live && worker._prevPoseX.length !== 0;
  ok &= putColumn(t, SLOT.qX, prev ? worker._prevPoseX : null, false, buffer);
  ok &= putColumn(t, SLOT.qY, prev ? worker._prevPoseY : null, prev, buffer);
  ok &= putColumn(t, SLOT.qRotC, prev ? worker._prevPoseRotC : null, prev, buffer);
  ok &= putColumn(t, SLOT.qRotS, prev ? worker._prevPoseRotS : null, prev, buffer);
  t[SLOT.bInterpolate] = worker.interpolatePhysicsPose ? 1 : 0;
  t[SLOT.eSelfLit] = selfLit ? 1 : 0;
  // OL-12: the walls' rows: the kernel writes each packed occluder's code there and sends no event for it.
  t[SLOT.vOccCode] = occCodeByte;
  return ok === 1;
}
