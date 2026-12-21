// WS-7: pre-render's children passes in WebAssembly (wasm/childPlace.c): _composeChildren and _placeChildren
// (preRenderWorker.js) hand their walks to place_compose and place_rows, which read and write the engine block: Transform's
// columns and its child list, the held logic frame's local poses (logicCapture.js, its captureLocals region), the bodies'
// latched poses, the main collector's rows, and their own region (childPlaceLayout.js). The table is written each frame:
// the compose's before it (Transform's pose columns are the held frame's copy while one is held), the rows' and the sort
// line's before the placement. A frame whose columns are not all in the kernel's memory composes no child: they are
// drawn at their live pose, as logic composed them. The JavaScript the kernel replaced is tests/reference/childPlaceJs.mjs.

import { loadWasmKernel } from '../util/wasmKernel.js';
import { putColumn } from '../util/wasmColumnTable.js';
import { engineWasmUrl } from '../wasm/engine.js';
import { CHILD_PLACE_SLOTS } from '../wasm/kernelTables.js';
import { childPlaceViews } from '../core/childPlaceLayout.js';

/** The kernel's mode bits (wasm/childPlace.c MODE_*): 32-bit entity ids, the bodies' latched poses, the sort key. */
export const PLACE_MODE_WIDE = 1;
export const PLACE_MODE_BODIES = 2;
export const PLACE_MODE_SORT_Y = 4;
const SLOT = Object.fromEntries(CHILD_PLACE_SLOTS.map((name, k) => [name, k]));
/** The slots the region's own columns fill, written once. */
const REGION_SLOTS = ['poseX', 'poseY', 'poseC', 'poseS', 'turn', 'cos', 'sin', 'locX', 'locY', 'locZ', 'mark', 'marked',
  'back', 'results'];

/**
 * The kernel on the engine block's memory, its region at collect.childPlaceByte (renderQueueMemory.js collectLayout); null
 * without one (a scene without the collect's regions).
 * @param {WebAssembly.Memory | null} memory
 * @param {{ childPlaceByte?: number, entities: number } | null} collect
 */
export async function bindChildPlace(memory, collect) {
  if (!memory || !collect || !(collect.childPlaceByte > 0)) return null;
  const k = await loadWasmKernel('childPlace', engineWasmUrl, memory, ['place_compose', 'place_rows']);
  return childPlaceKernelOf(k, memory, collect.childPlaceByte, collect.entities | 0);
}

/**
 * The kernel on an instance's exports in `memory` (bindChildPlace's, or one a test makes), its region at `byte` for
 * `entities` entities. The region starts clean: a block of Box2D's memory may hold a last scene's marks and turns.
 * @param {Record<string, Function>} k
 * @param {WebAssembly.Memory} memory
 * @param {number} byte
 * @param {number} entities
 */
export function childPlaceKernelOf(k, memory, byte, entities) {
  const region = childPlaceViews(memory.buffer, byte, entities);
  region.mark.fill(0);
  region.zeros.fill(0);
  region.turn.fill(NaN);
  region.results.fill(0);
  const t = region.table;
  t.fill(0);
  for (const name of REGION_SLOTS) t[SLOT[name]] = region[name].byteOffset;
  t[SLOT.entities] = entities;
  return {
    buffer: memory.buffer,
    compose: k.place_compose,
    place: k.place_rows,
    region,
    table: t,
    tableByte: region.tableByte,
    results: region.results,
    entities,
    // The compose's mode bits this frame (writeComposeColumns), the placement's (writeRowColumns).
    composeMode: 0,
    placeMode: 0,
  };
}

/**
 * The compose's columns for this frame, and b.composeMode. False when one is not in the kernel's memory (the frame composes
 * no child). `worker`: the pre-render worker (its bodies' poses, the held frame and its local poses).
 */
export function writeComposeColumns(b, worker, Transform) {
  const t = b.table;
  const buffer = b.buffer;
  const n = b.entities;
  let ok = 1;
  ok &= fits(t, SLOT.list, Transform.childList, buffer, 0);
  ok &= fits(t, SLOT.parent, Transform.parent, buffer, n);
  ok &= fits(t, SLOT.active, Transform.active, buffer, n);
  ok &= fits(t, SLOT.x, Transform.x, buffer, n);
  ok &= fits(t, SLOT.y, Transform.y, buffer, n);
  ok &= fits(t, SLOT.rotC, Transform.rotC, buffer, n);
  ok &= fits(t, SLOT.rotS, Transform.rotS, buffer, n);
  ok &= fits(t, SLOT.z, Transform.z, buffer, n);
  ok &= fits(t, SLOT.localX, Transform.localX, buffer, n);
  ok &= fits(t, SLOT.localY, Transform.localY, buffer, n);
  ok &= fits(t, SLOT.localRot, Transform.localRotation, buffer, n);
  ok &= fits(t, SLOT.localZ, Transform.localZ, buffer, n);
  const rb = worker._rbActive;
  const bound = worker._captureBound;
  ok &= fits(t, SLOT.drawnApart, bound ? (rb || b.region.mark) : Transform.active, buffer, n);
  // N-714: the held frame's local poses where it has them; else the live ones twice, whichever the kernel picks.
  const at = worker._heldLocalFrame;
  if (bound && at.length >= n && at.buffer === buffer) {
    ok &= fits(t, SLOT.heldX, worker._heldLocalX, buffer, n);
    ok &= fits(t, SLOT.heldY, worker._heldLocalY, buffer, n);
    ok &= fits(t, SLOT.heldRot, worker._heldLocalRot, buffer, n);
    ok &= fits(t, SLOT.heldZ, worker._heldLocalZ, buffer, n);
    t[SLOT.heldAt] = at.byteOffset;
    t[SLOT.held] = worker._heldFrame | 0;
  } else {
    t[SLOT.heldX] = t[SLOT.localX];
    t[SLOT.heldY] = t[SLOT.localY];
    t[SLOT.heldRot] = t[SLOT.localRot];
    t[SLOT.heldZ] = t[SLOT.localZ];
    t[SLOT.heldAt] = b.region.marked.byteOffset;
    t[SLOT.held] = 0;
  }
  ok &= fits(t, SLOT.body, rb || b.region.zeros, buffer, n);
  const bodies = !!rb && !!worker._poseX;
  if (bodies) {
    ok &= fits(t, SLOT.pX, worker._poseX, buffer, n);
    ok &= fits(t, SLOT.pY, worker._poseY, buffer, n);
    ok &= fits(t, SLOT.pRotC, worker._poseRotC, buffer, n);
    ok &= fits(t, SLOT.pRotS, worker._poseRotS, buffer, n);
  }
  const lerp = bodies && worker.interpolatePhysicsPose && !!worker._prevPoseX;
  if (lerp) {
    ok &= fits(t, SLOT.qX, worker._prevPoseX, buffer, n);
    ok &= fits(t, SLOT.qY, worker._prevPoseY, buffer, n);
    ok &= fits(t, SLOT.qRotC, worker._prevPoseRotC, buffer, n);
    ok &= fits(t, SLOT.qRotS, worker._prevPoseRotS, buffer, n);
  }
  t[SLOT.interpolate] = lerp ? 1 : 0;
  b.composeMode = (Transform.parent.BYTES_PER_ELEMENT === 4 ? PLACE_MODE_WIDE : 0) | (bodies ? PLACE_MODE_BODIES : 0);
  return ok === 1;
}

/**
 * The placement's columns for this frame (the main collector's rows, the row index, the sort line's), and b.placeMode.
 * False when one is not in the kernel's memory (the frame places no child).
 */
export function writeRowColumns(b, worker, SpriteRenderer) {
  const t = b.table;
  const buffer = b.buffer;
  let ok = 1;
  ok &= putColumn(t, SLOT.oX, worker._collectPx, true, buffer);
  ok &= putColumn(t, SLOT.oPy, worker._collectPy, true, buffer);
  ok &= putColumn(t, SLOT.oRotC, worker._collectRotC, true, buffer);
  ok &= putColumn(t, SLOT.oRotS, worker._collectRotS, true, buffer);
  ok &= putColumn(t, SLOT.oZ, worker._collectZ, true, buffer);
  ok &= putColumn(t, SLOT.oIndex, worker._renderableIndex, true, buffer);
  ok &= putColumn(t, SLOT.oType, worker._renderableType, true, buffer);
  ok &= putColumn(t, SLOT.oY, worker._renderableY, true, buffer);
  ok &= fits(t, SLOT.rowOf, worker._spriteRowOf, buffer, b.entities);
  t[SLOT.rows] = worker._renderableCount | 0;
  const sortY = !!worker._entitySortY;
  const emit = sortY ? worker._emitWasm : null;
  if (sortY) {
    if (!emit) return false;
    ok &= putColumn(t, SLOT.sAnchorX, SpriteRenderer.anchorX, true, buffer);
    ok &= putColumn(t, SLOT.sAnchorY, SpriteRenderer.anchorY, true, buffer);
    ok &= putColumn(t, SLOT.sScaleX, SpriteRenderer.scaleX, true, buffer);
    ok &= putColumn(t, SLOT.sScaleY, SpriteRenderer.scaleY, true, buffer);
    const inherit = SpriteRenderer.inheritTransformRotation;
    ok &= putColumn(t, SLOT.sInherit, inherit, false, buffer);
    ok &= putColumn(t, SLOT.sFaceC, inherit ? SpriteRenderer.spriteRotC : null, !!inherit, buffer);
    ok &= putColumn(t, SLOT.sFaceS, inherit ? SpriteRenderer.spriteRotS : null, !!inherit, buffer);
    ok &= putColumn(t, SLOT.eLastTexture, worker.entityLastTextureId, true, buffer);
    t[SLOT.eFrameW] = emit.frameWidthByte;
    t[SLOT.eFrameH] = emit.frameHeightByte;
    t[SLOT.eFrames] = emit.frames;
  }
  b.placeMode = (b.composeMode & (PLACE_MODE_WIDE | PLACE_MODE_BODIES)) | (sortY ? PLACE_MODE_SORT_Y : 0);
  return ok === 1;
}

/** Column `a` at `slot` when it is in `buffer` with `n` entries at least: 1; else 0 (and the slot 0). */
function fits(t, slot, a, buffer, n) {
  if (!a || a.buffer !== buffer || a.length < n) {
    t[slot] = 0;
    return 0;
  }
  t[slot] = a.byteOffset;
  return 1;
}
