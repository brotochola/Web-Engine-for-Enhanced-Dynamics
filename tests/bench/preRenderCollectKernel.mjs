/**
 * The sprite collect kernel (E-76 W4b, wasm/preRenderCollect.c), shared by its test and its bench.
 *
 * `collectMemory` lays every column the sprite collect reads and writes in one shared WebAssembly.Memory, binds
 * them where the shipped PreRenderWorker.collectVisibleEntities reads them (Transform, SpriteRenderer, Collider,
 * the worker's main collector), and leaves room for the kernel's list, table and results, as the render-queue
 * memory's collect regions do. `bindCollect` binds the worker's kernel there; with `pre._collectWasm` set the
 * shipped collect takes it (the JS loop it replaced is tests/reference/preRenderCollectJs.mjs). The bodies' columns (RigidBody.active, two pose
 * generations) and the sort line's (scale, own facing, last texture, the frame sizes) are laid too: `useBodies`
 * and `useSortY` point the worker at them, as its pose latch and Y-sort do.
 */
import { AdobeAnimComponent } from '../../src/components/adobeAnimComponent.js';
import { LINK_WORDS, Transform } from '../../src/components/transform.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { ShadowCaster } from '../../src/components/shadowCaster.js';
import { COLLECT_TABLE_SLOTS, layoutRegions } from '../../src/util/wasmMemoryMap.js';
import { laySchema } from '../../src/util/schemaLayout.js';
import {
  CAPTURE_HEADER_BYTES, CAPTURE_SLOTS, bindCapture, bindCaptureLocals, captureLocalBytes, captureSlotBytes,
} from '../../src/util/logicCapture.js';
import { bindPreRenderCollect } from '../../src/workers/preRenderCollectClient.js';
import { bindChildPlace } from '../../src/workers/childPlaceClient.js';
import { childPlaceBytes } from '../../src/core/childPlaceLayout.js';

/**
 * E-691: where a scene keeps each column (the `engine` layout). Columns of one block: a component's (laySchema lays
 * them), the queue's (renderQueueLayout's rule, a line past a line), a capture slot's or a published pose slot's (packed:
 * logicCapture.js and the pose publish lay them, their layouts not the tree's column rule). A column not named here is a
 * region of its own.
 */
const ENGINE_BLOCKS = {
  capture: ['x', 'y', 'rotC', 'rotS', 'z', 'tActive'],
  spriteRenderer: ['sActive', 'sVisible', 'halfW', 'halfH', 'sheet', 'mask', 'anchorX', 'anchorY', 'scaleX', 'scaleY', 'inherit', 'faceC', 'faceS'],
  collider: ['visualRange'],
  textures: ['frameW', 'frameH'],
  pose: ['px', 'py', 'pc', 'ps'],
  prevPose: ['qx', 'qy', 'qc', 'qs'],
  queue: ['oX', 'oPy', 'oRc', 'oRs', 'oZ'],
  adobeAnim: ['rActive', 'rVisible', 'rHalfW', 'rHalfH', 'rScaleX', 'rScaleY', 'rMask'],
};
const PACKED_BLOCKS = new Set(['capture', 'pose', 'prevPose']);

/**
 * E-691: the parts' offsets as a scene lays them, by the tree's own rules: each block a region of layoutRegions after a
 * guard line, a component's columns by laySchema. The capture slot (x, y, rotC, rotS, z, its life, active: each 8-aligned,
 * captureSlotBytes's) and the pose slots stay packed; the queue's columns take renderQueueLayout's line past a line.
 */
function engineOffsets(parts) {
  const blockOf = {};
  for (const [block, names] of Object.entries(ENGINE_BLOCKS)) for (const name of names) blockOf[name] = block;
  const blocks = new Map();
  for (const part of parts) {
    const block = blockOf[part[0]] ?? part[0];
    if (!blocks.has(block)) blocks.set(block, []);
    blocks.get(block).push(part);
  }
  const rel = {};
  const regions = [{ name: '_guard', owner: 'bench', bytes: 64 }];
  for (const [block, cols] of blocks) {
    let end = 0;
    if (PACKED_BLOCKS.has(block)) {
      for (const [name, Ctor, len] of cols) {
        end = (end + 7) & ~7;
        if (name === 'tActive') end += (cols[0][2] * 4 + 7) & ~7; // the capture slot's life, then active
        rel[name] = end;
        end += len * Ctor.BYTES_PER_ELEMENT;
      }
    } else if (block === 'queue') {
      for (const [name, Ctor, len] of cols) {
        if (end > 0) end = ((end + 63) & ~63) + 64;
        rel[name] = end;
        end += len * Ctor.BYTES_PER_ELEMENT;
      }
    } else {
      const schema = {};
      for (const [name, Ctor, len] of cols) schema[name] = { type: Ctor, length: len };
      end = laySchema(schema, (spec) => spec, 1, 0, null, null);
      laySchema(schema, (spec) => spec, 1, 0, new ArrayBuffer(end), (name, view) => { rel[name] = view.byteOffset; });
    }
    regions.push({ name: block, owner: 'bench', bytes: end });
  }
  const map = layoutRegions(regions);
  const offsets = {};
  for (const [block, cols] of blocks) for (const [name] of cols) offsets[name] = map.regions[block].byte + rel[name];
  return { offsets, top: map.bytes };
}

/**
 * One memory with every collect column for `n` entities and a `maxItems` collector, bound on the components
 * and on `pre`. `mask`: SpriteRenderer.layerMask exists; `visualRange`: Collider.visualRange exists. `skew`:
 * each column starts one cache line past its 64-byte boundary (E-113's queue layout), else on the boundary (at a count
 * that is a multiple of 1 024, a multiple of 4 KB apart). `engine` (E-691): each where a scene lays it, by this tree's
 * layout (engineOffsets). `capture` (N-714): Transform.life and the logic frames' capture (logicCapture.js: its header
 * and slots) last, as `capture`, with its children's local poses (bindCaptureLocals) in a region of the memory, as the
 * scene's buffers.captureLocals (WS-7). After every other column, WS-7's: Transform's link columns (parent, at the width
 * `wide` says, none; the local pose; the child list; Transform.links a plain array) and the children passes' region
 * (bindChildren binds their kernel there).
 */
export function collectMemory(pre, n, maxItems, { mask = true, visualRange = true, frames = 64, skew = false, engine = false, capture = false, wide = false } = {}) {
  const parts = [
    ['tActive', Uint8Array, n], ['x', Float32Array, n], ['y', Float32Array, n],
    ['rotC', Float32Array, n], ['rotS', Float32Array, n], ['z', Float32Array, n],
    ['sActive', Uint8Array, n], ['sVisible', Uint8Array, n], ['halfW', Float32Array, n], ['halfH', Float32Array, n],
    ['sheet', SpriteRenderer.ARRAY_SCHEMA.spritesheetId, n], ['mask', Uint16Array, mask ? n : 0], ['visualRange', Float32Array, visualRange ? n : 0],
    ['anchorX', Float32Array, n], ['anchorY', Float32Array, n],
    ['scaleX', Float32Array, n], ['scaleY', Float32Array, n], ['inherit', Uint8Array, n],
    ['faceC', Float32Array, n], ['faceS', Float32Array, n], ['lastTexture', Uint32Array, n],
    ['frameW', Uint16Array, frames], ['frameH', Uint16Array, frames],
    ['rb', Uint8Array, n],
    ['px', Float32Array, n], ['py', Float32Array, n], ['pc', Float32Array, n], ['ps', Float32Array, n],
    ['qx', Float32Array, n], ['qy', Float32Array, n], ['qc', Float32Array, n], ['qs', Float32Array, n],
    ['casts', Uint8Array, n],
    ['list', Uint32Array, n],
    ['oY', Float32Array, maxItems], ['oType', Uint8Array, maxItems], ['oIndex', Int32Array, maxItems],
    ['oX', Float32Array, maxItems], ['oPy', Float32Array, maxItems], ['oRc', Float32Array, maxItems], ['oRs', Float32Array, maxItems],
    ['oZ', Float32Array, maxItems],
    ['results', Int32Array, 4], ['table', Uint32Array, COLLECT_TABLE_SLOTS],
    // A piece component's columns (rootComponent), after the rest, whose places the sprites' bench times.
    ['rActive', Uint8Array, n], ['rVisible', Uint8Array, n], ['rHalfW', Float32Array, n], ['rHalfH', Float32Array, n],
    ['rScaleX', Float32Array, n], ['rScaleY', Float32Array, n], ['rMask', Uint16Array, n],
    // The ids the cull's screen keeps (E-618), last for the same reason.
    ['kept', Uint32Array, n],
    // N-714: the logic frames' capture, which pre-render points Transform at while it holds a frame.
    ['life', Int32Array, capture ? n : 0], ['captureHeader', Uint8Array, capture ? CAPTURE_HEADER_BYTES : 0],
    ...Array.from({ length: CAPTURE_SLOTS }, (_, s) => [`captureSlot${s}`, Uint8Array, capture ? captureSlotBytes(n) : 0]),
    // E-702: the row index the collect writes beside each row (the collectRowOf region), last: the others keep their places.
    ['rowOf', Int32Array, n],
    // WS-7: the children passes' columns and region, after it.
    ['parent', wide ? Uint32Array : Uint16Array, n], ['localX', Float32Array, n], ['localY', Float32Array, n],
    ['localRotation', Float32Array, n], ['localZ', Float32Array, n], ['childList', Int32Array, n],
    ['captureLocals', Uint8Array, capture ? captureLocalBytes(n) : 0], ['childPlace', Uint8Array, childPlaceBytes(n)],
    // How tall a caster stands and the frame it casts of its own (castShadows), after them.
    ['castH', Float32Array, n], ['castFrame', Uint32Array, n], ['castScaleX', Float32Array, n], ['castScaleY', Float32Array, n],
    ['castAnchorX', Float32Array, n], ['castAnchorY', Float32Array, n],
  ];
  let top = 64;
  let offsets = {};
  if (engine) {
    ({ offsets, top } = engineOffsets(parts));
    for (const [name, , len] of parts) if (len === 0) offsets[name] = 0;
  } else {
    for (const [name, Ctor, len] of parts) {
      top = ((top + 63) & ~63) + (skew ? 64 : 0);
      offsets[name] = len > 0 ? top : 0;
      top += len * Ctor.BYTES_PER_ELEMENT;
    }
  }
  const pages = Math.ceil(top / 65536) + 1;
  const memory = new WebAssembly.Memory({ initial: pages, maximum: pages, shared: true });
  const v = {};
  for (const [name, Ctor, len] of parts) v[name] = len > 0 ? new Ctor(memory.buffer, offsets[name], len) : null;

  Transform.active = v.tActive;
  Transform.x = v.x;
  Transform.y = v.y;
  Transform.rotC = v.rotC;
  Transform.rotS = v.rotS;
  Transform.z = v.z;
  Transform.parent = v.parent.fill(wide ? 0xffffffff : 0xffff);
  Transform.localX = v.localX;
  Transform.localY = v.localY;
  Transform.localRotation = v.localRotation;
  Transform.localZ = v.localZ;
  Transform.childList = v.childList;
  Transform.links = new Int32Array(LINK_WORDS);
  SpriteRenderer.active = v.sActive;
  SpriteRenderer.renderVisible = v.sVisible;
  SpriteRenderer.boundsHalfW = v.halfW;
  SpriteRenderer.boundsHalfH = v.halfH;
  SpriteRenderer.spritesheetId = v.sheet;
  SpriteRenderer.layerMask = v.mask;
  SpriteRenderer.anchorX = v.anchorX;
  SpriteRenderer.anchorY = v.anchorY;
  SpriteRenderer.scaleX = v.scaleX;
  SpriteRenderer.scaleY = v.scaleY;
  SpriteRenderer.inheritTransformRotation = v.inherit;
  SpriteRenderer.spriteRotC = v.faceC;
  SpriteRenderer.spriteRotS = v.faceS;
  RigidBody.active = v.rb;
  pre._spriteSortArrays = null;
  Collider.visualRange = v.visualRange;
  Object.assign(ShadowCaster, {
    active: v.casts, heightMultiplier: v.castH, textureId: v.castFrame, textureScaleX: v.castScaleX, textureScaleY: v.castScaleY,
    textureAnchorX: v.castAnchorX, textureAnchorY: v.castAnchorY,
  });
  pre._renderableY = v.oY;
  pre._renderableType = v.oType;
  pre._renderableIndex = v.oIndex;
  pre._collectPx = v.oX;
  pre._collectPy = v.oPy;
  pre._collectRotC = v.oRc;
  pre._collectRotS = v.oRs;
  pre._collectZ = v.oZ;
  pre._spriteRowOf = v.rowOf;
  pre.renderQueueMaxItems = maxItems;
  pre.globalEntityCount = n;
  let ring = null;
  if (capture) {
    Transform.life = v.life;
    ring = bindCapture(memory.buffer, offsets.captureHeader, Array.from({ length: CAPTURE_SLOTS }, (_, s) => offsets[`captureSlot${s}`]), n);
    bindCaptureLocals(ring, v.captureLocals);
  }
  return { memory, views: v, offsets, capture: ring, layout: { entities: n, listByte: offsets.list, keptByte: offsets.kept, rowOfByte: offsets.rowOf, tableByte: offsets.table, resultsByte: offsets.results, childPlaceByte: offsets.childPlace } };
}

/** AdobeAnimComponent with the columns the roots' collect reads on that memory. */
export function rootComponent({ views: v }) {
  return Object.assign(AdobeAnimComponent, {
    active: v.rActive, renderVisible: v.rVisible, boundsHalfW: v.rHalfW, boundsHalfH: v.rHalfH,
    scaleX: v.rScaleX, scaleY: v.rScaleY, layerMask: v.rMask,
  });
}

/** The worker's collect kernel on that memory, as its init binds it from the render-queue layout. */
export function bindCollect(m) {
  return bindPreRenderCollect(m.memory, m.layout);
}

/** WS-7: the worker's children passes' kernel on that memory and its region, as its init binds them. */
export async function bindChildren(pre, m) {
  pre._bindChildPlace(await bindChildPlace(m.memory, m.layout));
}

/**
 * Point the worker at the bodies' columns as _latchPose leaves them: the latched generation, the one before it
 * (`prev` false: the first publish), and RigidBody.active.
 */
export function useBodies(pre, m, { prev = true, interpolate = false, alpha = 1 } = {}) {
  const v = m.views;
  pre._rbActive = v.rb;
  pre._poseX = v.px;
  pre._poseY = v.py;
  pre._poseRotC = v.pc;
  pre._poseRotS = v.ps;
  pre._prevPoseX = prev ? v.qx : null;
  pre._prevPoseY = prev ? v.qy : null;
  pre._prevPoseRotC = prev ? v.qc : null;
  pre._prevPoseRotS = prev ? v.qs : null;
  pre.interpolatePhysicsPose = interpolate;
  pre._poseAlpha = alpha;
}

/**
 * Y-sort on, with the frame sizes the JS reads (pre.frameWidth/frameHeight) where the emit kernel's copy is: the
 * same arrays, so the kernel and the JS read one table. `resolve` stands in for the frame an unresolved sprite
 * gets from its animation state.
 */
export function useSortY(pre, m, resolve) {
  const v = m.views;
  pre._entitySortY = true;
  pre.entityLastTextureId = v.lastTexture;
  useFrameSizes(pre, m);
  pre._resolveEntitySpriteTextureId = resolve;
  pre._spriteSortArrays = null;
}

/** The frames' sizes where the worker and its kernels read them, as its init leaves them. */
export function useFrameSizes(pre, m) {
  const v = m.views;
  pre.frameWidth = v.frameW;
  pre.frameHeight = v.frameH;
  pre._emitWasm = {
    texturesReady: true,
    // The frame sizes' bytes where either tree reads them: the binding's own (DX-ONEPATH decision 2), the layout's before.
    frameWidthByte: m.offsets.frameW,
    frameHeightByte: m.offsets.frameH,
    layout: { frameWidthByte: m.offsets.frameW, frameHeightByte: m.offsets.frameH },
    frames: v.frameW.length,
  };
}

/** A frame whose shadows land by `land` (pre-render's _land, by LAND: the terms left out are 0), or one that casts none. */
export function castShadows(pre, land) {
  pre._shadowsLand = land !== undefined;
  pre._land.fill(0);
  if (land) pre._land.set(land);
}

/**
 * Casters of every kind, by `rng`: most stand as tall as their sprites, some taller, shorter or not at all, and one in four casts
 * a frame of its own (one past the table now and then), at its own scale and anchor or the sprite's.
 */
export function fillCasters(m, rng) {
  const v = m.views;
  const frames = v.frameW.length;
  const n = v.casts.length;
  for (let i = 0; i < n; i++) {
    v.casts[i] = i % 5 ? 1 : 0;
    const p = rng();
    v.castH[i] = p < 0.6 ? 1 : p < 0.65 ? 0 : p * 2.4;
    v.castFrame[i] = rng() < 0.25 ? 1 + ((rng() * (frames + 2)) | 0) : 0;
    v.castScaleX[i] = rng() < 0.5 ? 0 : rng() * 2 - 0.4;
    v.castScaleY[i] = rng() < 0.5 ? 0 : rng() * 2 - 0.4;
    v.castAnchorX[i] = rng() < 0.5 ? NaN : rng() * 1.4 - 0.2;
    v.castAnchorY[i] = rng() < 0.5 ? NaN : rng() * 1.4 - 0.2;
  }
}

/**
 * E-702: the row index as an earlier frame leaves it: each entity's entry a row of the collector (`rows` of them), mostly
 * someone else's. A row this frame writes for an entity replaces its entry; one it does not must not be read as its own.
 */
export function staleRowIndex(pre, rows) {
  const rowOf = pre._spriteRowOf;
  for (let e = 0; e < rowOf.length; e++) rowOf[e] = (e * 7919 + 13) % rows;
}

/**
 * E-702: where the worker's row index (_spriteRowOf) and its drawn poses (_drawnPose) disagree with the main collector's
 * rows [0, _renderableCount), for entities 0 .. entities - 1. In a frame the collect kernel indexed (_rowIndexByKernel),
 * each entity of a sprite or piece-root row (type 0, 6) must be at its last such row already (the kernel's store beside
 * the row, _writeRenderable's beside the JS's: what N-678's _indexRows built from the rows), before any drawn pose is
 * asked; in any frame, such an entity is drawn at that row's pose, to the bit, and any other at its display pose and
 * Transform.z. Returns the first five disagreements.
 */
export function rowIndexMismatches(pre, entities) {
  const n = pre._renderableCount;
  const last = new Map();
  for (let r = 0; r < n; r++) {
    const t = pre._renderableType[r];
    if (t === 0 || t === 6) last.set(pre._renderableIndex[r], r);
  }
  const bad = [];
  if (pre._rowIndexByKernel) {
    for (const [e, r] of last) {
      if (pre._spriteRowOf[e] !== r && bad.length < 5) bad.push(`entity ${e}: indexed at row ${pre._spriteRowOf[e]}, its row is ${r}`);
    }
  }
  const got = new Float64Array(5);
  const want = new Float64Array(5);
  for (let e = 0; e < entities && bad.length < 5; e++) {
    const r = last.get(e);
    if (r !== undefined) {
      want.set([pre._collectPx[r], pre._collectPy[r], pre._collectRotC[r], pre._collectRotS[r], pre._collectZ[r]]);
    } else {
      pre._displayPose(e, want);
      want[4] = Transform.z[e];
    }
    pre._drawnPose(e, got);
    for (let k = 0; k < 5; k++) {
      if (!Object.is(got[k], want[k])) {
        bad.push(`entity ${e} (${r === undefined ? 'no row' : `row ${r}`}): drawn pose [${k}] ${got[k]}, not ${want[k]}`);
        break;
      }
    }
  }
  return bad;
}
