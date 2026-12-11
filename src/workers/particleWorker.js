// particle_worker.js - Dedicated worker for particle physics, navigation, and derived properties
// Handles: particle physics, blood decals, decoration sway, flowfields, A*, walkability, derived properties

import { ParticleComponent as ParticleComponentImport } from '../components/particleComponent.js';
import { ParticleEmitter as ParticleEmitterImport } from '../core/particleEmitter.js';
import { bindParticleIntegrate, integrateParticlesWasm } from './particleIntegrateClient.js';
import { bindParticleLists, buildActiveParticleListWasm, buildParticleListsWasm } from './particleListsClient.js';
import { DecorationComponent as DecorationComponentImport } from '../components/decorationComponent.js';
import { DecorationPool as DecorationPoolImport } from '../core/decorationPool.js';
import { DecorationSpatial as DecorationSpatialImport } from '../core/decorationSpatial.js';
import {
  SWAY_LOOP as SWAY_LOOPImport,
  SWAY_LOOP_SKEW as SWAY_LOOP_SKEWImport,
  SWAY_IMPULSE as SWAY_IMPULSEImport,
  SWAY_OFF as SWAY_OFFImport,
  SWAY_SKEW_C as SWAY_SKEW_CImport,
  SWAY_ANGLE_PER_MS as SWAY_ANGLE_PER_MSImport,
  IMPULSE_DONE as IMPULSE_DONEImport,
  advanceImpulsePhase as advanceImpulsePhaseImport,
  swayFrequencyForBucket as swayFrequencyForBucketImport,
} from '../util/decorationSway.js';
import { decorationZoomAlpha } from '../util/decorationZoom.js';
import { BulletPool as BulletPoolImport } from '../core/bulletPool.js';
import { BulletComponent as BulletComponentImport } from '../components/bulletComponent.js';
import { Transform as TransformImport } from '../components/transform.js';
import { RigidBody as RigidBodyImport } from '../components/rigidBody.js';
import { Collider as ColliderImport } from '../components/collider.js';
import { Camera as CameraImport } from '../core/camera.js';
import { SpriteRenderer as SpriteRendererImport } from '../components/spriteRenderer.js';
import { AbstractWorker } from './abstractWorker.js';
import { Query as QueryImport } from '../core/query.js';
import { Grid as GridImport } from '../core/grid.js';
import { NavGrid as NavGridImport } from '../core/navGrid.js';
import {
  calculateCameraScreenBounds,
  screenBoundsToWorldBounds,
} from '../util/utils.js';
import { Decal as DecalImport } from '../core/decal.js';
import { PoolSlotArray } from '../util/poolSlotWidth.js';
import { IMPACT_FLOATS, bindImpactRing, publishImpacts } from '../util/impactRing.js';
import { backPublishedList, publishList } from '../util/publishedList.js';
import { PARTICLE_STATS, createStatsWriter } from '../util/workersUtils.js';
import { NAVIGATION_DEFAULTS, PRE_RENDER_DEFAULTS, DECORATION_DEFAULTS } from '../util/configDefaults.js';
import { bindDecorationSway, swayingInMemory, writeSwayColumns } from './decorationSwayClient.js';
import { bindBulletTick } from '../core/bulletTickClient.js';
import { bindNavFlowfield } from './navFlowfieldClient.js';
import { bindNavRequestRings, drainNavRequests, NAV_REQUEST_FLOWFIELD } from '../util/navRequestRing.js';
import { bindDecalStamp, flushDecalStamps } from './decalStampClient.js';
import { GpuDecalStamps } from './gpuDecalStamps.js';
import { GpuParticles } from '../core/gpuParticles.js';
import {
  getColliderBounds as getColliderBoundsImport,
  getCellRange as getCellRangeImport,
  _boundsResult as _boundsResultImport,
  _cellRangeResult as _cellRangeResultImport,
} from '../util/colliderUtils.js';
import { cameraHeightScaleY } from '../util/cameraView.js';

// Hot code reads these as module consts, not imports. TurboFan folds a module
// const (and the typed arrays its class holds); an import is a cell it reads
// at run time. See HOW_WE_MEASURE, "Imports in hot code".
const ParticleComponent = ParticleComponentImport;
const ParticleEmitter = ParticleEmitterImport;
const DecorationComponent = DecorationComponentImport;
const DecorationPool = DecorationPoolImport;
const DecorationSpatial = DecorationSpatialImport;
const SWAY_LOOP = SWAY_LOOPImport;
const SWAY_LOOP_SKEW = SWAY_LOOP_SKEWImport;
const SWAY_IMPULSE = SWAY_IMPULSEImport;
const SWAY_OFF = SWAY_OFFImport;
const SWAY_SKEW_C = SWAY_SKEW_CImport;
const SWAY_ANGLE_PER_MS = SWAY_ANGLE_PER_MSImport;
const IMPULSE_DONE = IMPULSE_DONEImport;
const advanceImpulsePhase = advanceImpulsePhaseImport;
const swayFrequencyForBucket = swayFrequencyForBucketImport;
const BulletPool = BulletPoolImport;
const BulletComponent = BulletComponentImport;
const Transform = TransformImport;
const RigidBody = RigidBodyImport;
const Collider = ColliderImport;
const Camera = CameraImport;
const SpriteRenderer = SpriteRendererImport;
const Query = QueryImport;
const Grid = GridImport;
const NavGrid = NavGridImport;
const Decal = DecalImport;
const getColliderBounds = getColliderBoundsImport;
const getCellRange = getCellRangeImport;
const _boundsResult = _boundsResultImport;
const _cellRangeResult = _cellRangeResultImport;


const EMPTY_SLOT = 0;

/**
 * E-179: the decoration screen test's loops, each a function of its own that returns right after its loop. Called once
 * a frame, a loop runs on OSR code, and a statement after it that had no type feedback when that code was compiled
 * deopted on every call while V8 kept entering the cached OSR code: the shipped test did it at
 * `visibleData[0] = visibleCount` (bytecode 321) and ran 2.7 times slower in the kernel's slow runs.
 */
const DECORATION_FLIP_WINDOW = 512;

/**
 * The test without its branch: every candidate is stored and the count steps on the visible ones, into the worker's
 * scratch, not the shared list pre-render reads (copyDecorationScratch then copies the visible prefix there).
 */
function decorationScreenBranchless(activeData, activeCount, scratch, cameraBounds) {
  const x = DecorationComponent.x;
  const y = DecorationComponent.y;
  const active = DecorationComponent.active;
  const isItOnScreen = DecorationComponent.isItOnScreen;

  const camZoom = cameraBounds.zoom;
  const cameraOffsetX = cameraBounds.cameraOffsetX;
  const cameraOffsetY = cameraBounds.cameraOffsetY;
  const minX = cameraBounds.minX;
  const maxX = cameraBounds.maxX;
  const minY = cameraBounds.minY;
  const maxY = cameraBounds.maxY;

  let visibleCount = 0;
  for (let idx = 0; idx < activeCount; idx++) {
    const i = activeData[idx];
    if (!active[i]) continue;

    const screenXVal = x[i] * camZoom - cameraOffsetX;
    const screenYVal = y[i] * camZoom - cameraOffsetY;
    const onScreen = (screenXVal > minX) & (screenXVal < maxX) & (screenYVal > minY) & (screenYVal < maxY);

    isItOnScreen[i] = onScreen;
    scratch[visibleCount] = i;
    visibleCount += onScreen;
  }
  return visibleCount;
}

function copyDecorationScratch(visibleData, scratch, count) {
  for (let k = 0; k < count; k++) visibleData[1 + k] = scratch[k];
}

/** How often the test's outcome flips along `count` snapshot entries from `start`. */
function decorationScreenFlips(activeData, start, count, cameraBounds) {
  const x = DecorationComponent.x;
  const y = DecorationComponent.y;

  const camZoom = cameraBounds.zoom;
  const cameraOffsetX = cameraBounds.cameraOffsetX;
  const cameraOffsetY = cameraBounds.cameraOffsetY;
  const minX = cameraBounds.minX;
  const maxX = cameraBounds.maxX;
  const minY = cameraBounds.minY;
  const maxY = cameraBounds.maxY;

  let flips = 0;
  let prev = 0;
  const end = start + count;
  for (let idx = start; idx < end; idx++) {
    const i = activeData[idx];
    const screenXVal = x[i] * camZoom - cameraOffsetX;
    const screenYVal = y[i] * camZoom - cameraOffsetY;
    const onScreen = (screenXVal > minX) & (screenXVal < maxX) & (screenYVal > minY) & (screenYVal < maxY);
    flips += onScreen ^ prev;
    prev = onScreen;
  }
  return flips;
}

/**
 * E-335: the screen test through DecorationSpatial's grid, which holds the world-owned decorations by cell. The cells
 * under the bounds are walked, the ones outside the grid (attached, or off the world) tested from a list, and the
 * visible ones are marked by their row in the snapshot (a bit each, the high bit first) and emitted in snapshot order:
 * the visible list and the flags are the full test's. Each step is a function of its own that returns right after
 * its loop (E-179). GRID_RANGE holds the cells: minCol, maxCol, minRow, maxRow.
 */
const GRID_RANGE = new Int32Array(4);

/**
 * E-335: the cells a decoration on screen can be in, into GRID_RANGE: the ones under the bounds, a cell wider each way
 * than the cell index's rounding reaches (an empty range when the view is off the grid). 0 when there is no range (a
 * zoom that is not positive, bounds that are not finite) or it holds more than half the grid, where the full test is
 * cheaper; 1 otherwise.
 */
function decorationGridRange(cameraBounds) {
  const zoom = cameraBounds.zoom;
  if (!(zoom > 0)) return 0;
  const inv = DecorationSpatial.invCellSize;
  const gridW = DecorationSpatial.gridWidth;
  const gridH = DecorationSpatial.gridHeight;
  const c0 = Math.floor(((cameraBounds.minX + cameraBounds.cameraOffsetX) / zoom) * inv) - 1;
  const c1 = Math.floor(((cameraBounds.maxX + cameraBounds.cameraOffsetX) / zoom) * inv) + 1;
  const r0 = Math.floor(((cameraBounds.minY + cameraBounds.cameraOffsetY) / zoom) * inv) - 1;
  const r1 = Math.floor(((cameraBounds.maxY + cameraBounds.cameraOffsetY) / zoom) * inv) + 1;
  if (!(c0 <= c1 && r0 <= r1)) return 0;
  const minCol = c0 < 0 ? 0 : c0 > gridW ? gridW : c0;
  const maxCol = c1 > gridW - 1 ? gridW - 1 : c1 < -1 ? -1 : c1;
  const minRow = r0 < 0 ? 0 : r0 > gridH ? gridH : r0;
  const maxRow = r1 > gridH - 1 ? gridH - 1 : r1 < -1 ? -1 : r1;
  const cols = maxCol < minCol ? 0 : maxCol - minCol + 1;
  const rows = maxRow < minRow ? 0 : maxRow - minRow + 1;
  if (cols * rows * 2 > gridW * gridH) return 0;
  GRID_RANGE[0] = minCol;
  GRID_RANGE[1] = maxCol;
  GRID_RANGE[2] = minRow;
  GRID_RANGE[3] = maxRow;
  return 1;
}

/**
 * E-335: each snapshot decoration's row into snapPos, and the ones outside the grid into `outside` (snapshot order);
 * returns how many are outside.
 */
function indexDecorationSnapshot(snap, snapCount, snapPos, outside) {
  const cellOf = DecorationSpatial.cellOf;
  let n = 0;
  for (let k = 0; k < snapCount; k++) {
    const i = snap[k];
    snapPos[i] = k;
    if (cellOf[i] < 0) outside[n++] = i;
  }
  return n;
}

/** E-335: the last test's visible decorations off screen; the walk sets the ones still on screen again. */
function clearDecorationFlags(list, count) {
  const isItOnScreen = DecorationComponent.isItOnScreen;
  for (let k = 0; k < count; k++) isItOnScreen[list[k]] = 0;
}

/** E-335: the test on the snapshot's decorations outside the grid: each one's flag, its row's bit when on screen. */
function decorationScreenOutside(cameraBounds, outside, outsideCount, snapPos, bits) {
  const x = DecorationComponent.x;
  const y = DecorationComponent.y;
  const active = DecorationComponent.active;
  const isItOnScreen = DecorationComponent.isItOnScreen;
  const camZoom = cameraBounds.zoom;
  const cameraOffsetX = cameraBounds.cameraOffsetX;
  const cameraOffsetY = cameraBounds.cameraOffsetY;
  const minX = cameraBounds.minX;
  const maxX = cameraBounds.maxX;
  const minY = cameraBounds.minY;
  const maxY = cameraBounds.maxY;
  for (let k = 0; k < outsideCount; k++) {
    const i = outside[k];
    if (!active[i]) continue;
    const screenXVal = x[i] * camZoom - cameraOffsetX;
    const screenYVal = y[i] * camZoom - cameraOffsetY;
    if (screenXVal > minX && screenXVal < maxX && screenYVal > minY && screenYVal < maxY) {
      isItOnScreen[i] = 1;
      const pos = snapPos[i];
      bits[pos >> 5] |= 1 << (31 - (pos & 31));
    } else {
      isItOnScreen[i] = 0;
    }
  }
}

/**
 * E-335: the test on the decorations in GRID_RANGE's cells that the snapshot holds (snapPos finds their row; one
 * spawned since the copy is left alone, as the full test leaves it), under the grid's lock (its writers' protocol, as
 * queryCircle takes it): each one's flag, its row's bit when on screen.
 */
function decorationScreenGridCells(cameraBounds, snap, snapCount, snapPos, bits) {
  const x = DecorationComponent.x;
  const y = DecorationComponent.y;
  const active = DecorationComponent.active;
  const isItOnScreen = DecorationComponent.isItOnScreen;
  const camZoom = cameraBounds.zoom;
  const cameraOffsetX = cameraBounds.cameraOffsetX;
  const cameraOffsetY = cameraBounds.cameraOffsetY;
  const minX = cameraBounds.minX;
  const maxX = cameraBounds.maxX;
  const minY = cameraBounds.minY;
  const maxY = cameraBounds.maxY;
  const head = DecorationSpatial.head;
  const next = DecorationSpatial.next;
  const EMPTY = DecorationSpatial.empty;
  const gridW = DecorationSpatial.gridWidth;
  const minCol = GRID_RANGE[0];
  const maxCol = GRID_RANGE[1];
  const minRow = GRID_RANGE[2];
  const maxRow = GRID_RANGE[3];
  DecorationSpatial._lockSpatial();
  try {
    for (let row = minRow; row <= maxRow; row++) {
      const rowBase = row * gridW;
      for (let col = minCol; col <= maxCol; col++) {
        let i = head[rowBase + col];
        while (i !== EMPTY) {
          const pos = snapPos[i];
          if (pos < snapCount && snap[pos] === i && active[i]) {
            const screenXVal = x[i] * camZoom - cameraOffsetX;
            const screenYVal = y[i] * camZoom - cameraOffsetY;
            if (screenXVal > minX && screenXVal < maxX && screenYVal > minY && screenYVal < maxY) {
              isItOnScreen[i] = 1;
              bits[pos >> 5] |= 1 << (31 - (pos & 31));
            } else {
              isItOnScreen[i] = 0;
            }
          }
          i = next[i];
        }
      }
    }
  } finally {
    DecorationSpatial._unlockSpatial();
  }
}

/** E-335: the marked rows' decorations in snapshot order, into the visible list and `prev`; the bits cleared. */
function emitDecorationBits(bits, words, snap, visibleData, prev) {
  let count = 0;
  for (let w = 0; w < words; w++) {
    let word = bits[w];
    if (word === 0) continue;
    bits[w] = 0;
    const base = w << 5;
    while (word !== 0) {
      const b = Math.clz32(word);
      const i = snap[base + b];
      visibleData[1 + count] = i;
      prev[count] = i;
      count++;
      word ^= 1 << (31 - b);
    }
  }
  return count;
}

/** E-335: the full test's visible list, kept as the last test's (prev). */
function copyVisibleDecorations(prev, visibleData, count) {
  for (let k = 0; k < count; k++) prev[k] = visibleData[1 + k];
}
const OCCUPIED_SLOT = 1;
const TOMBSTONE_SLOT = 2;


function nextPowerOfTwo(value) {
  let n = 1;
  while (n < value) n <<= 1;
  return n;
}

// ========================================
// NAVIGATION REQUEST QUEUES
// ========================================

class Uint32SabRingBuffer {
  constructor(capacity) {
    this.capacity = Math.max(1, capacity | 0);
    this._sab = new SharedArrayBuffer(this.capacity * 4);
    this.values = new Uint32Array(this._sab);
    this.head = 0;
    this.tail = 0;
    this.count = 0;
  }

  enqueue(value) {
    if (this.count >= this.capacity) return false;
    this.values[this.tail] = value >>> 0;
    this.tail = (this.tail + 1) % this.capacity;
    this.count++;
    return true;
  }

  dequeue() {
    if (this.count === 0) return -1;
    const value = this.values[this.head];
    this.head = (this.head + 1) % this.capacity;
    this.count--;
    return value >>> 0;
  }

  get size() {
    return this.count;
  }
}

class FlowfieldRequestQueue {
  constructor(totalCells, capacity) {
    this.ring = new Uint32SabRingBuffer(capacity);
    this._pendingSab = new SharedArrayBuffer(totalCells);
    this.pending = new Uint8Array(this._pendingSab);
  }

  enqueue(targetCell) {
    if (this.pending[targetCell] === 1) return true;
    if (!this.ring.enqueue(targetCell)) return false;
    this.pending[targetCell] = 1;
    return true;
  }

  dequeue() {
    const cell = this.ring.dequeue();
    if (cell < 0) return -1;
    this.pending[cell] = 0;
    return cell;
  }

  get size() {
    return this.ring.size;
  }
}

class PathRequestQueue {
  constructor(totalCells, capacity) {
    this.totalCells = totalCells;
    this.capacity = Math.max(1, capacity | 0);

    this.keyRingSab = new SharedArrayBuffer(this.capacity * 4);
    this.fromRingSab = new SharedArrayBuffer(this.capacity * 4);
    this.toRingSab = new SharedArrayBuffer(this.capacity * 4);
    this.keyRing = new Uint32Array(this.keyRingSab);
    this.fromRing = new Uint32Array(this.fromRingSab);
    this.toRing = new Uint32Array(this.toRingSab);
    this.head = 0;
    this.tail = 0;
    this.count = 0;

    this.hashCapacity = nextPowerOfTwo(this.capacity * 4);
    this.hashMask = this.hashCapacity - 1;
    this.hashState = new Uint8Array(new SharedArrayBuffer(this.hashCapacity));
    this.hashKey = new Uint32Array(new SharedArrayBuffer(this.hashCapacity * 4));
    this.hashFrom = new Uint32Array(new SharedArrayBuffer(this.hashCapacity * 4));
    this.hashTo = new Uint32Array(new SharedArrayBuffer(this.hashCapacity * 4));
  }

  _packPathKey(fromCell, toCell) {
    if (this.totalCells <= 0xffff) {
      return ((fromCell << 16) | toCell) >>> 0;
    }
    return (((fromCell * 73856093) ^ (toCell * 19349663)) >>> 0);
  }

  _findSlot(key, fromCell, toCell) {
    let firstTombstone = -1;
    let idx = key & this.hashMask;
    for (let probe = 0; probe < this.hashCapacity; probe++) {
      const state = this.hashState[idx];
      if (state === EMPTY_SLOT) {
        return firstTombstone >= 0 ? firstTombstone : idx;
      }
      if (state === TOMBSTONE_SLOT) {
        if (firstTombstone < 0) firstTombstone = idx;
      } else if (
        this.hashKey[idx] === key &&
        this.hashFrom[idx] === fromCell &&
        this.hashTo[idx] === toCell
      ) {
        return idx;
      }
      idx = (idx + 1) & this.hashMask;
    }
    return firstTombstone;
  }

  enqueue(fromCell, toCell) {
    const key = this._packPathKey(fromCell, toCell);
    const slot = this._findSlot(key, fromCell, toCell);
    if (slot < 0) return false;

    if (this.hashState[slot] === OCCUPIED_SLOT) return true;
    if (this.count >= this.capacity) return false;

    this.keyRing[this.tail] = key;
    this.fromRing[this.tail] = fromCell >>> 0;
    this.toRing[this.tail] = toCell >>> 0;
    this.tail = (this.tail + 1) % this.capacity;
    this.count++;

    this.hashState[slot] = OCCUPIED_SLOT;
    this.hashKey[slot] = key;
    this.hashFrom[slot] = fromCell >>> 0;
    this.hashTo[slot] = toCell >>> 0;
    return true;
  }

  dequeue(out) {
    if (this.count === 0) return false;
    const key = this.keyRing[this.head];
    const fromCell = this.fromRing[this.head];
    const toCell = this.toRing[this.head];
    this.head = (this.head + 1) % this.capacity;
    this.count--;

    let slot = this._findSlot(key, fromCell, toCell);
    if (slot >= 0 && this.hashState[slot] === OCCUPIED_SLOT) {
      this.hashState[slot] = TOMBSTONE_SLOT;
      // Tombstones with nothing after them hold no probe chain: empty again, or they fill the table for good and
      // every new pair probes all of it.
      if (this.hashState[(slot + 1) & this.hashMask] === EMPTY_SLOT) {
        while (this.hashState[slot] === TOMBSTONE_SLOT) {
          this.hashState[slot] = EMPTY_SLOT;
          slot = (slot - 1) & this.hashMask;
        }
      }
    }

    out.key = key;
    out.fromCell = fromCell;
    out.toCell = toCell;
    return true;
  }

  get size() {
    return this.count;
  }
}

/**
 * ParticleWorker - Handles particle physics, navigation, and derived properties
 *
 * Responsibilities:
 * 1. Particle physics (movement, gravity, lifetime, ground collision)
 * 2. Blood decal stamping
 * 3. Decoration sway animation
 * 4. Navigation (flowfields, A*, walkability grid)
 * 5. Derived properties (speed) — sleeping owned by Box2D
 * 6. Cell sleeping state updates (reads RigidBody.sleeping from Box2D HEAP)
 */
class ParticleWorker extends AbstractWorker {
  constructor(selfRef) {
    super(selfRef);

    this.needsGameScripts = false;

    // Particle system
    this.maxParticles = 0;
    this.activeParticleCount = 0;
    this.particlesStampedThisFrame = 0;
    this.buildActiveVisibleTimeThisFrame = 0;
    this.particlePhysicsTimeThisFrame = 0;
    this.decalStampTimeThisFrame = 0;

    // Blood decals
    this.decalsEnabled = false;
    this.decalsTileSize = 256;
    this.decalsTilePixelSize = 256;
    this.decalsResolution = 1.0;
    this.decalsTilesX = 0;
    this.decalsTilesY = 0;
    this.decalsTotalTiles = 0;
    this.decalsTilesRGBA = null;
    this.decalsTilesDirty = null;
    // E-336: an empty list of the stamp list's class (initialize binds the integrate's, Uint32Array past 65 535
    // particles): from null V8 typed the field Any.
    this.particlesToStamp = new Uint16Array(0);
    this.particlesToStampCount = 0;
    this.decalTextures = {};

    // Decoration sway
    this.maxDecorations = 0;
    this.swayDecimation = DECORATION_DEFAULTS.swayDecimation;
    this._swayFrameCounter = 0;
    // E-645: the zooms pre-render fades and hides the decorations at (decorationZoom.js).
    this.decorationFadeStartZoom = PRE_RENDER_DEFAULTS.startFadingDecorationsAtZoom;
    this.decorationHideZoom = PRE_RENDER_DEFAULTS.hideDecorationsAtZoom;
    this._activeDecorationSnapshot = null;
    this._activeDecorationSnapshotCount = 0;
    // E-506: the snapshot's swaying decorations (sway not off), in its order, the list the sway kernels walk; its count,
    // and the snapshot copy and sway epoch it was made from.
    this._swayingDecorations = null;
    this._swayingCount = 0;
    this._swayingCopy = -1;
    this._swayingEpoch = -1;
    // E-334: the snapshot's decorations that have a parent, in its order, listed when it is copied (empty while the
    // pool's header counts none attached); the attached pass walks these, not the whole snapshot.
    this._attachedDecorationSnapshot = new Uint32Array(0);
    this._attachedDecorationSnapshotCount = 0;
    // E-179c: the list count (DecorationPool.listEpoch) the snapshot was copied at (-1: none); the screen test's last
    // inputs: the list and move counts and the camera bounds it ran with; and whether this frame's attached
    // decorations moved.
    this._decoSnapshotEpoch = -1;
    this._decoScreenListEpoch = -1;
    this._decoScreenMoveEpoch = -1;
    this._decoScreenBounds = new Float64Array(7).fill(NaN);
    // N-141: the decorations' screen test's bounds, padded by the pool's largest reach (_decorationCameraBounds).
    this._decoCullBounds = { zoom: NaN, cameraOffsetX: NaN, cameraOffsetY: NaN, minX: NaN, maxX: NaN, minY: NaN, maxY: NaN };
    this._decoAttachedMoved = true;
    // W22: the sway kernel on the render-queue memory, or null in a scene without decorations.
    this._swayWasm = null;
    // _swayRefused said its reason.
    this._swayRefusedWarned = false;
    // The bucket count the sway's frequency cache was filled for; -1 until it is (no k is -1).
    this._swayBucketCacheK = -1;

    // Navigation
    this.navEnabled = false;
    this.scratch = null;
    // W14: navFlowfield.wasm on the navigation memory, bound with navigation.
    this._flowWasm = null;
    // E-213: the logic workers' nav request rings, drained at the start of each nav step.
    this._navRings = [];
    this._onNavRingRecord = (a, b) => this._onNavRecord(a, b);
    this.flowfieldRequests = null;
    /** W26: the decal stamp kernel, on the decal memory the tiles live in; stamps queue as records. */
    this._decalWasm = null;
    /** The decals GPU particles leave where they land. */
    this._gpuDecalStamps = new GpuDecalStamps(this);
    this.pathRequests = null;
    this._pathRequestTmp = { key: 0, fromCell: 0, toCell: 0 };
    this.gridWidth = 0;
    this.gridHeight = 0;
    this.totalCells = 0;
    this.maxFlowfields = 0;
    this.maxPaths = 0;
    this.flowfieldsComputedThisFrame = 0;
    this.pathsComputedThisFrame = 0;
    // E-37. New: the denominator for the flowfield miss rate. Paired with the per-frame
    // reset below so a frame that services nothing publishes 0 rather than the last
    // frame's count.
    this.flowfieldsServicedThisFrame = 0;
    this.cachedFlowfieldsCount = 0;
    this.cachedPathsCount = 0;
    this.navigationMaxProcessingMsPerFrame = NAVIGATION_DEFAULTS.maxProcessingMsPerFrame;
    this._processFlowfieldsFirst = true;

    // GC OPTIMIZATION: Pre-allocated DataView for nav header reads (avoids creating Uint32Array views)
    this._navDataView = null;

    // Cell sleeping (RigidBody.speed is Box2D's to write: E-353)
    this.globalEntityCount = 0;
    this.cellSleeping = false;

    this._rbActive = null;

    // Active particle tracking
    this.activeParticleIndices = null;
    // The WASM integrate (E-79) and list build (E-80), bound in initialize on the particle memory.
    this._wasmIntegrate = null;
    this._wasmLists = null;

    // Screen visibility (camera bounds)
    this.canvasWidth = 0;
    this.canvasHeight = 0;
    this.cullingRatio = PRE_RENDER_DEFAULTS.cullingRatio;
    this._cameraBounds = {
      zoom: 0,
      cameraOffsetX: 0,
      cameraOffsetY: 0,
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
    };
    // PAR-CAM: one camera bounds compute per particle update()
    this._frameCamValid = false;
    /** Camera.resolveDrawnCamera scratch. */
    this._drawnCam = { zoom: 1, x: 0, y: 0, rotation: 0 };
    this._worldBounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    this._gridQueryResult = null;

    // Bullets
    this.maxBullets = 0;
    // N-129: the bullet tick writes a frame's impacts here ([0] their count, then IMPACT_FLOATS a record), and the
    // worker appends them to the ring the logic workers read (impactRing.js).
    this._impactHeader = null;
    this._impactData = null;
    this._maxImpactsPerFrame = 0;
    // DX-CONFIGCHECK: a frame filled the impact cap (said once: past it a hit still kills its bullet but loses its impact).
    this._impactCapWarned = false;
    this._impactRing = null;
    /** Decal textures the decal memory does not hold, warned about once each (stampParticleToTile). */
    this._decalTexturesMissing = new Set();
    // E-179: the screen test's flips at the last sample, scaled to the list (picks the loop); the frames since that
    // sample, and where the next one starts; the branchless copy's candidates, private to this worker (sized at init).
    // Declared last, so the worker's older fields keep their place in the object.
    this._decorationScreenFlips = 0;
    this._decorationScreenProbe = 0;
    this._decorationScreenWindow = 0;
    this._decorationScreenScratch = new Uint32Array(0);
    // E-335: the screen test through DecorationSpatial's grid. How many times the snapshot was copied, and the copy and
    // move count the index below was built at; each snapshot decoration's row (snapPos) and the snapshot's decorations
    // outside the grid; a bit a snapshot row for the visible ones; the last test's visible list, whose flags the next
    // walk clears, and whether it is known (a full test wrote every flag since boot). Sized at init.
    this._decoSnapshotCopies = 0;
    this._decoIndexedCopy = -1;
    this._decoIndexedMoveEpoch = -1;
    this._decoSnapPos = new Int32Array(0);
    this._decoOutside = new Uint32Array(0);
    this._decoOutsideCount = 0;
    this._decoVisibleBits = new Int32Array(0);
    this._decoPrevVisible = new Uint32Array(0);
    this._decoPrevVisibleCount = 0;
    this._decoPrevKnown = false;
    // N-112: the visible decorations' published list (header and three copies, bound at init). Empty when the worker
    // was handed one list (a kernel or a test): the screen test then writes visibleDecorationsData in place.
    this.visibleDecorationsCtl = new Int32Array(0);
    this.visibleDecorationsCopies = [];
    // N-112: the visible bullets' published list, the same way (tickAllBullets writes it each frame).
    this.visibleBulletsCtl = new Int32Array(0);
    this.visibleBulletsCopies = [];
    // N-113: the visible particles' published list, the same way (the list kernel writes a copy given its byte).
    this.visibleParticlesCtl = new Int32Array(0);
    this.visibleParticlesCopies = [];
    // N-136: the active particles' published list, the same way; the integrate reads the indices of the copy the kernel
    // wrote that frame (a view of each copy's indices, made at init).
    this.activeParticlesCtl = new Int32Array(0);
    this.activeParticlesCopies = [];
    this._activeIndexViews = [];
    // The fraction of a ms the particles' lives are behind the frames' time (updateParticlePhysics); -0 is a double.
    this._particleLifeCarry = -0;
  }

  /**
   * Initialize the particle worker
   */
  async initialize(data) {
    // console.log('[PARTICLE WORKER] Starting initialize()...');
    // The particle worker's ring in every GPU particle layer (the last one).
    GpuParticles.writerSlot = GpuParticles.particleWorkerSlot;

    // Initialize stats buffer
    if (data.buffers.particleStats) {
      this.stats = createStatsWriter(data.buffers.particleStats, PARTICLE_STATS);
    }

    // Get max particles from config
    this.maxParticles = data.maxParticles || 0;
    this.maxDecorations = data.maxDecorations || 0;
    this._decorationScreenScratch = new Uint32Array(this.maxDecorations);
    this._decoSnapPos = new Int32Array(this.maxDecorations);
    this._decoOutside = new Uint32Array(this.maxDecorations);
    this._decoVisibleBits = new Int32Array((this.maxDecorations + 31) >> 5);
    this._decoPrevVisible = new Uint32Array(this.maxDecorations);
    this.maxBullets = data.maxBullets || 0;
    this.globalEntityCount = data.globalEntityCount || 0;

    if (data.impactBuffer && this.maxBullets > 0) {
      // Sizes derive from config (buffer is allocated as 8 + maxImpactsPerFrame * 24)
      const maxImpacts = data.config?.bullet?.maxImpactsPerFrame ?? 64;
      this._maxImpactsPerFrame = maxImpacts;
      this._impactHeader = new Int32Array(2);
      this._impactData = new Float32Array(maxImpacts * IMPACT_FLOATS);
      this._impactRing = bindImpactRing(data.impactBuffer, maxImpacts);
    }

    // console.log(`[PARTICLE WORKER] Max particles: ${this.maxParticles}, Decorations: ${this.maxDecorations}, Entities: ${this.globalEntityCount}`);

    // SST-2: the kernels bind side by side (none needs another's), awaited together at the end of initialize; each
    // one's result is taken where it lands.
    const kernelBinds = [];

    // Initialize particle arrays
    if (this.maxParticles > 0 && data.buffers.componentData.ParticleComponent) {
      // E-129: slot ids are u32 past 65 535 particles, in every list.
      const ParticleSlots = PoolSlotArray(this.maxParticles);
      if (!data.particleMemory || !data.particleLayout) throw new Error('particles without the particle memory (createParticleMemory)');
      // E-80: the integrate's input is the published active list, which is in the particle memory.
      this.activeParticleIndices = new ParticleSlots(data.particleMemory.buffer, data.particleLayout.indicesByte, this.maxParticles);
      // N-136: each published copy's indices, after its count.
      const slotBytes = ParticleSlots.BYTES_PER_ELEMENT;
      this._activeIndexViews = this.activeParticlesCopies.map((c) => new ParticleSlots(c.buffer, c.byteOffset + slotBytes, this.maxParticles));
      // E-79: the integrate in WASM on the particle memory; its stamp list is a view of it.
      kernelBinds.push(bindParticleIntegrate(data.particleMemory, data.particleLayout, ParticleComponent, this.maxParticles).then((integrate) => {
        this._wasmIntegrate = integrate;
        this.particlesToStamp = integrate.stamp;
      }));
      // E-80: the active and visible lists built in WASM, with the kernel's float32 screen test.
      kernelBinds.push(bindParticleLists(data.particleMemory, data.particleLayout, ParticleComponent).then((lists) => {
        this._wasmLists = lists;
      }));
    }
    // W22: the sway kernel, bound below when the scene laid its regions out (a worker initialized again drops
    // the last one).
    this._swayWasm = null;
    if (this.maxDecorations > 0) {
      const buckets = this.config?.particle?.swayFrequencyBuckets | 0;
      this._swayBuckets = buckets > 1 ? buckets : 0;
      // W22: in the render-queue memory, where the sway kernel reads them, when the scene laid them out there.
      const swayLayout = this._swayRegions(data);
      const swayBuffer = swayLayout ? data.renderQueueMemory.buffer : null;
      const swayView = (Type, byte, length) => (swayLayout ? new Type(swayBuffer, byte, length) : new Type(length));
      // E-129: u32 past 65 535 decorations, as the sway regions and the kernel bound for them.
      this._activeDecorationSnapshot = swayView(PoolSlotArray(this.maxDecorations), swayLayout?.snapshotByte, this.maxDecorations);
      this._swayingDecorations = swayLayout && swayLayout.swayingByte !== undefined
        ? swayView(PoolSlotArray(this.maxDecorations), swayLayout.swayingByte, this.maxDecorations)
        : null;
      this._swayingCopy = -1;
      this._attachedDecorationSnapshot = new Uint32Array(this.maxDecorations);
      if (this._swayBuckets) {
        this._phaseSin = swayView(Float32Array, swayLayout?.phaseSinByte, this.maxDecorations);
        this._phaseCos = swayView(Float32Array, swayLayout?.phaseCosByte, this.maxDecorations);
        for (let i = 0; i < this.maxDecorations; i++) {
          const p = i * 0.1;
          this._phaseSin[i] = Math.sin(p);
          this._phaseCos[i] = Math.cos(p);
        }
        this._bucketSin = swayView(Float32Array, swayLayout?.bucketSinByte, this._swayBuckets);
        this._bucketCos = swayView(Float32Array, swayLayout?.bucketCosByte, this._swayBuckets);
        // Bucket cache for the sway hot loop. See `_updateDecorationSwayBuckets`.
        //
        // Deliberately self-validating rather than invalidated at the write
        // sites: `swayFrequency` is written from three places (decoration.js:218,
        // decoration.js:235, decorationPool.js:398) and an invalidation contract
        // spanning those files is the kind of thing that rots silently - a stale
        // bucket is a decoration swaying at the wrong frequency, which is nearly
        // invisible in a screenshot and impossible to notice in a benchmark.
        // Instead the cache stores the frequency it was derived from and
        // recomputes whenever that no longer matches, so correctness stays local.
        // Uint16, NOT Uint8: `swayFrequencyBuckets` is read straight from config with
        // no upper bound, so a grid above 256 would wrap a Uint8 cache and hand
        // back the wrong bucket - a decoration swaying at another decoration's
        // frequency. 65535 buckets is far past any sane grid and the cache still
        // costs two bytes per decoration.
        this._swayBucketOf = swayView(Uint16Array, swayLayout?.bucketOfByte, this.maxDecorations);
        this._swayBucketFreq = swayView(Float32Array, swayLayout?.bucketFreqByte, this.maxDecorations);
        // A sentinel no real frequency can equal, so the first read always misses.
        this._swayBucketFreq.fill(-1);
        // The bucket count the cache was populated for; k can be reconfigured.
        this._swayBucketCacheK = this._swayBuckets;
      }
      if (swayLayout) {
        kernelBinds.push(bindDecorationSway(data.renderQueueMemory, swayLayout).then((sway) => {
          this._swayWasm = sway;
        }));
      }
    }

    // W19: the bullet tick in WASM, where the pool, Transform, Collider and the grid share the engine block (the scene
    // lays the regions out whenever it has bullets).
    BulletPoolImport._wasm = null;
    const bulletLayout = data.renderQueueLayout?.collect?.bullets || null;
    if (bulletLayout && data.renderQueueMemory && this.maxBullets > 0) {
      // The block holds the grid unless the two pass 2 GB together (box2dBlockPlan).
      if (Grid._gridCounts && Grid._gridCounts.buffer !== data.renderQueueMemory.buffer) {
        console.error('WeedJS: the spatial grid does not fit the engine memory (2 GB with the physics), where the bullets '
          + 'read it: they will hit nothing. Lower spatial.maxNeighbors, physics.wasmMemoryMB or the entity pools.');
      }
      kernelBinds.push(bindBulletTick(data.renderQueueMemory, bulletLayout).then((tick) => {
        BulletPoolImport._wasm = tick;
      }));
    }

    // ========================================
    // BLOOD DECAL SPLAT GRID - Initialize SABs (not TileMap background)
    // ========================================
    if (data.decals && data.decals.enabled) {
      // console.log('[PARTICLE WORKER] Initializing decals system...');
      this.decalsEnabled = true;
      this.decalsTileSize = data.decals.tileSize;
      this.decalsTilePixelSize = data.decals.tilePixelSize;
      this.decalsResolution = data.decals.resolution;
      this.decalsTilesX = data.decals.tilesX;
      this.decalsTilesY = data.decals.tilesY;
      this.decalsTotalTiles = data.decals.totalTiles;

      // The tiles' bytes only: with W26 their buffer is the decal memory, the kernel's scratch after them.
      this.decalsTilesRGBA = new Uint8ClampedArray(
        data.decals.tilesRGBA, 0, data.decals.totalTiles * data.decals.tilePixelSize * data.decals.tilePixelSize * 4);
      this.decalsTilesDirty = new Uint8Array(data.decals.tilesDirty);
      Decal.bindStampRing(data.decals.stampRing || data.buffers?.decalStampRing || null);
      Decal.bindStampApply(this.stampParticleToTile.bind(this));
      this._gpuDecalStamps.bind(GpuParticles.layers);

      if (data.decals.textures) {
        for (const [textureId, textureData] of Object.entries(data.decals.textures)) {
          this.decalTextures[textureId] = {
            width: textureData.width,
            height: textureData.height,
            // W26: the texture's copy in the decal memory, -1 without one.
            wasmByte: -1,
          };
        }
      }
      // W26: the stamps through decalStamp.wasm, on the decal memory the tiles live in (installDecalMemory).
      if (!data.decals.memory || !data.decals.memoryLayout) throw new Error('decals without the decal memory (installDecalMemory)');
      kernelBinds.push(bindDecalStamp(data.decals.memory, data.decals.memoryLayout, this.decalsTilesX, this.decalsTilesY).then((stamp) => {
        this._decalWasm = stamp;
        for (const [textureId, placed] of Object.entries(stamp.textures)) {
          const texture = this.decalTextures[textureId];
          if (texture) texture.wasmByte = placed.byte;
        }
      }));
      // console.log('[PARTICLE WORKER] Decals system initialized');
    } else {
      Decal.bindStampApply(null);
    }

    // ========================================
    // NAVIGATION - Initialize
    // ========================================
    const navConfig = data.config?.navigation;
    if (navConfig?.enabled && data.buffers?.navigationData) {
      this.navEnabled = true;

      NavGrid.initialize(data.buffers.navigationData, {
        worldWidth: data.config.worldWidth,
        worldHeight: data.config.worldHeight,
      });

      const gridInfo = NavGrid.getGridInfo();
      this.gridWidth = gridInfo.width;
      this.gridHeight = gridInfo.height;
      this.totalCells = gridInfo.totalCells;
      this.maxFlowfields = navConfig.maxFlowfields || 16;
      this.maxPaths = navConfig.maxPaths || 64;
      this.navigationMaxProcessingMsPerFrame = Number.isFinite(navConfig.maxProcessingMsPerFrame) && navConfig.maxProcessingMsPerFrame > 0
        ? navConfig.maxProcessingMsPerFrame
        : NAVIGATION_DEFAULTS.maxProcessingMsPerFrame;

      // The flowfield's distance cap, which navFlowfield.wasm takes; both searches keep their columns in the
      // navigation memory (E-76 W14, E-207).
      this.scratch = { maxDistance: Math.min(65535, (this.gridWidth + this.gridHeight) * 14) };

      // W14: the flowfield search in navFlowfield.wasm, on the navigation memory the nav buffer lives in.
      if (!data.navigationMemory || !data.navigationLayout || data.navigationMemory.buffer !== data.buffers.navigationData) {
        throw new Error('navigation without its navigation memory (createNavigationMemory)');
      }
      kernelBinds.push(bindNavFlowfield(data.navigationMemory, data.navigationLayout, {
        walkability: NavGrid.getWalkabilityArray(),
        gridWidth: this.gridWidth,
        gridHeight: this.gridHeight,
        maxDistance: this.scratch.maxDistance,
        maxPathLength: navConfig.maxPathLength || 128,
      }).then((flow) => {
        this._flowWasm = flow;
      }));

      const flowfieldQueueCapacity = Math.max(32, this.maxFlowfields * 8);
      const pathQueueCapacity = Math.max(64, this.maxPaths * 8);
      this.flowfieldRequests = new FlowfieldRequestQueue(this.totalCells, flowfieldQueueCapacity);
      this.pathRequests = new PathRequestQueue(this.totalCells, pathQueueCapacity);
      if (data.buffers?.navRequestRings) this._navRings = bindNavRequestRings(data.buffers.navRequestRings);

      // GC OPTIMIZATION: Pre-allocate DataView for nav header reads
      this._navDataView = new DataView(NavGrid._sab);

      // console.log(`[PARTICLE WORKER] Navigation initialized: ${this.gridWidth}x${this.gridHeight} grid`);
    }

    // Sway decimation config
    this.swayDecimation = data.config?.decoration?.swayDecimation ?? DECORATION_DEFAULTS.swayDecimation;
    this.cellSleeping = data.config?.spatial?.cellSleeping === true;

    // Screen visibility config
    this.canvasWidth = this.config.canvasWidth || 800;
    this.canvasHeight = this.config.canvasHeight || 600;
    this.cullingRatio = this.config.preRender?.cullingRatio ?? PRE_RENDER_DEFAULTS.cullingRatio;
    this.decorationFadeStartZoom =
      this.config.preRender?.startFadingDecorationsAtZoom ?? PRE_RENDER_DEFAULTS.startFadingDecorationsAtZoom;
    this.decorationHideZoom = this.config.preRender?.hideDecorationsAtZoom ?? PRE_RENDER_DEFAULTS.hideDecorationsAtZoom;

    await Promise.all(kernelBinds);
    // console.log('[PARTICLE WORKER] ✅ Initialize() completed!');
  }

  /**
   * Handle messages from other workers (navigation requests)
   */
  handleWorkerMessage(fromWorker, data) {
    const { type } = data;
    // console.log(`[PARTICLE WORKER] Received message from ${fromWorker}: ${type}`);

    switch (type) {
      case 'REQUEST_FLOWFIELD': {
        this._requestFlowfieldCell(data.targetCell);
        break;
      }

      case 'REQUEST_PATH': {
        this._requestPathCells(data.fromCell, data.toCell);
        break;
      }

      case 'REBUILD_FROM_INDICES': {
        this.rebuildWalkabilityFromIndices(data.entityIndices || []);
        break;
      }
    }
  }

  /**
   * Update method called each frame
   */
  update(deltaTime, dtRatio) {
    // Reset stats
    this.particlesStampedThisFrame = 0;
    this.flowfieldsComputedThisFrame = 0;
    this.pathsComputedThisFrame = 0;
    // E-37. New: the denominator for the flowfield miss rate. Paired with the per-frame
    // reset below so a frame that services nothing publishes 0 rather than the last
    // frame's count.
    this.flowfieldsServicedThisFrame = 0;
    this.buildActiveVisibleTimeThisFrame = 0;
    this.particlePhysicsTimeThisFrame = 0;
    this.decalStampTimeThisFrame = 0;

    // Build active particle list AND calculate visibility in one fused pass
    // Writes to: activeParticlesData SAB, visibleParticlesData SAB, isItOnScreen flags
    const shouldProfile = this.collectDetailedStats;
    let startTime = shouldProfile ? performance.now() : 0;
    this._frameCamValid = false;
    this.buildActiveAndVisibleParticleLists();
    if (shouldProfile) {
      this.buildActiveVisibleTimeThisFrame += performance.now() - startTime;
    }

    // Parented decorations: world x/y/rotation (before culling uses x/y)
    this.refreshActiveDecorationSnapshot();
    this.resolveAttachedDecorations(deltaTime);

    // Update screen visibility for decorations (entities done in pre_render_worker)
    this.updateDecorationScreen();

    // Bullet physics + raycast + impact events
    if (this.maxBullets > 0) {
      this.tickAllBullets(deltaTime, dtRatio);
    }

    // Clear stamp collection
    this.clearParticleStampList();

    // Update particle physics and collect particles to stamp
    startTime = shouldProfile ? performance.now() : 0;
    this.activeParticleCount = this.updateParticlePhysics(deltaTime, dtRatio);
    if (shouldProfile) {
      this.particlePhysicsTimeThisFrame += performance.now() - startTime;
    }

    // Stamp collected particles onto blood decal tiles
    startTime = shouldProfile ? performance.now() : 0;
    this.stampCollectedParticles();
    this.particlesStampedThisFrame += this._gpuDecalStamps.update();
    // E-351: the method and this worker, not an arrow over them: that was a context and a closure every frame.
    const ringStamps = Decal.drainStampRing(this.stampParticleToTile, this);
    // W26: the frame's stamps, queued as records, in one kernel call.
    this.flushDecalStamps();
    this.particlesStampedThisFrame += ringStamps;
    if (shouldProfile) {
      this.decalStampTimeThisFrame += performance.now() - startTime;
    }

    // Update decoration sway (with decimation)
    this._swayFrameCounter++;
    if (this._swayFrameCounter >= this.swayDecimation) {
      const stepDt = deltaTime * this.swayDecimation;
      this._swayFrameCounter = 0;
      this.updateDecorationSway(stepDt);
    }

    // Process navigation requests
    this.processNavigationRequests();

    // RigidBody.speed and sleeping come from Box2D's exports (E-353).
    if (this.cellSleeping) this.updateCellSleepingStates();
  }

  // ========================================
  // PARTICLE PHYSICS
  // ========================================

  refreshActiveDecorationSnapshot() {
    if (!this._activeDecorationSnapshot) {
      this._activeDecorationSnapshotCount = 0;
      this._attachedDecorationSnapshotCount = 0;
      return 0;
    }
    // E-179c: an active list that has not changed since the last copy (its count holds) leaves the copy as it is.
    const epoch = DecorationPool.listEpoch();
    if (epoch >= 0 && epoch === this._decoSnapshotEpoch) return this._activeDecorationSnapshotCount;
    this._activeDecorationSnapshotCount = DecorationPool.copyActiveSnapshot(this._activeDecorationSnapshot);
    this._decoSnapshotEpoch = epoch;
    this._decoSnapshotCopies++;
    this._listAttachedDecorations();
    return this._activeDecorationSnapshotCount;
  }

  /**
   * E-334: the copied snapshot's decorations that have a parent, in its order, into _attachedDecorationSnapshot. A
   * decoration gets or loses its parent only when it spawns or despawns, which changes the list (and its epoch), so
   * the list holds until the next copy. None when the pool's header counts none attached (read after the copy: a
   * spawn the copy holds counted before it); the whole snapshot is read where the header has no such word.
   */
  _listAttachedDecorations() {
    const out = this._attachedDecorationSnapshot;
    const attached = DecorationPool.attachedCount();
    if (attached === 0 || out.length === 0 || !DecorationComponent.parentEntityIndex) {
      this._attachedDecorationSnapshotCount = 0;
      return;
    }
    const snap = this._activeDecorationSnapshot;
    const count = this._activeDecorationSnapshotCount;
    const parentEntityIndex = DecorationComponent.parentEntityIndex;
    const noParent = this._noParent;
    let n = 0;
    for (let k = 0; k < count; k++) {
      const i = snap[k];
      if (parentEntityIndex[i] !== noParent) out[n++] = i;
    }
    this._attachedDecorationSnapshotCount = n;
  }

  /**
   * PAR-CAM: calculateCameraScreenBounds once per update(); reuse for particles/decos/bullets.
   * Culls against the camera pre-render draws (followEntity snapped to the
   * latched pose), not the eased SAB x/y, or a fast follow culls the leading
   * edge while it is still on screen.
   */
  _frameCameraBounds() {
    if (!this.cameraData) return null;
    if (this._frameCamValid) return this._cameraBounds;
    this._latchPose();
    const cam = Camera.resolveDrawnCamera(this._poseX, this._poseY, this._drawnCam);
    this._frameCamValid = true;
    return calculateCameraScreenBounds(
      cam.zoom,
      cam.x,
      cam.y,
      this.canvasWidth,
      this.canvasHeight,
      this.cullingRatio,
      this._cameraBounds,
      cam.rotation
    );
  }

  /**
   * Build active particle list AND calculate screen visibility in a single fused pass.
   * Writes to:
   * - activeParticlesData SAB: [count, idx0, idx1, ...] - all active particles
   * - visibleParticlesData SAB: [count, idx0, idx1, ...] - active particles that are on-screen
   * - isItOnScreen[i] flags for each particle
   * - this.activeParticleIndices (local copy for physics update)
   *
   * Fused pass: one scan of maxParticles instead of separate active + visibility loops.
   */
  buildActiveAndVisibleParticleLists() {
    if (this.maxParticles === 0) return;

    // CPU emitter pool only. LiquidFun lives on its own render SAB.
    const maxParticles = this.maxParticles;

    // Camera not ready: the active list alone (no visibility to test), and an empty visible list.
    if (!this.cameraData) {
      const active = this._backActiveParticles();
      const copy = this._backVisibleParticles();
      this.activeParticleCount = buildActiveParticleListWasm(this._wasmLists, maxParticles);
      if (active >= 0) publishList(this.activeParticlesCtl, active);
      if (copy >= 0) publishList(this.visibleParticlesCtl, copy);
      return;
    }

    const cameraBounds = this._frameCameraBounds();
    if (!cameraBounds) return;

    // _frameCameraBounds filled _drawnCam this frame. A turned camera tests each
    // particle in view space, not in the box around the view (E-51b).
    const rotation = this._drawnCam.rotation;
    const active = this._backActiveParticles();
    const copy = this._backVisibleParticles();
    this.activeParticleCount = buildParticleListsWasm(
      this._wasmLists,
      maxParticles,
      cameraBounds,
      rotation,
      this.canvasWidth,
      this.canvasHeight,
      this.cullingRatio,
      cameraHeightScaleY(this.config),
    );
    if (active >= 0) publishList(this.activeParticlesCtl, active);
    if (copy >= 0) publishList(this.visibleParticlesCtl, copy);
    // if (activeCount !== this._lastLoggedActiveCount) {
    //   this._lastLoggedActiveCount = activeCount;
    //   const x0 = ParticleComponent.x ? ParticleComponent.x[0] : 0;
    //   const y0 = ParticleComponent.y ? ParticleComponent.y[0] : 0;
    //   console.log(`[particle_worker] Active particles: ${activeCount}, Visible: ${visibleData ? visibleData[0] : 0}, particle[0]=(${x0}, ${y0}), cam=(${cameraX.toFixed(1)}, ${cameraY.toFixed(1)}, z=${zoom.toFixed(2)})`);
    // }
  }

  /**
   * N-136: the active particle list's copy the kernel writes this frame, one Pixi does not hold, published once the
   * kernel returns; the integrate then reads that copy's indices. -1 when the worker was handed one list.
   */
  _backActiveParticles() {
    const ctl = this.activeParticlesCtl;
    if (ctl.length === 0) return -1;
    const copy = backPublishedList(ctl);
    const list = this.activeParticlesCopies[copy];
    const indices = this._activeIndexViews[copy];
    this.activeParticlesData = list;
    this.activeParticleIndices = indices;
    this._wasmLists.activeListByte = list.byteOffset;
    this._wasmIntegrate.indicesByte = indices.byteOffset;
    return copy;
  }

  /**
   * N-113: the visible particle list's copy the kernel writes this frame, one pre-render does not hold (the binding
   * told its byte), published once the kernel returns; -1 when the worker was handed one list.
   */
  _backVisibleParticles() {
    const ctl = this.visibleParticlesCtl;
    if (ctl.length === 0) return -1;
    const copy = backPublishedList(ctl);
    const list = this.visibleParticlesCopies[copy];
    this.visibleParticlesData = list;
    this._wasmLists.visibleListByte = list.byteOffset;
    return copy;
  }

  /**
   * Latch latest published pose for parent-follow (no consume — pre_render owns consumedFrame).
   */
  _latchPose() {
    super._latchPose(false);
    this._rbActive = RigidBody.active;
  }

  /**
   * Resolve world position/facing for decorations parented to entities.
   * Runs every frame before culling. Orphan parent → despawn.
   * One that was off screen last frame is placed but not swayed (E-196).
   */
  resolveAttachedDecorations(deltaTime = 0) {
    // E-179c: whether a decoration this pass places moved (the screen test runs again then).
    this._decoAttachedMoved = false;
    if (!this.maxDecorations || this.maxDecorations === 0 || !DecorationComponent.active) return;

    // E-334: the snapshot's attached decorations, listed when it was copied (none: no pass).
    const activeData = this._attachedDecorationSnapshot;
    const activeCount = this._attachedDecorationSnapshotCount;
    if (activeCount === 0) return;

    this._latchPose();

    const active = DecorationComponent.active;
    const parentEntityIndex = DecorationComponent.parentEntityIndex;
    const localX = DecorationComponent.localX;
    const localY = DecorationComponent.localY;
    const inherit = DecorationComponent.inheritParentRotation;
    const x = DecorationComponent.x;
    const y = DecorationComponent.y;
    const baseRotC = DecorationComponent.baseRotC;
    const baseRotS = DecorationComponent.baseRotS;
    const rotC = DecorationComponent.rotC;
    const rotS = DecorationComponent.rotS;
    const sway = DecorationComponent.sway;
    const swayAmplitude = DecorationComponent.swayAmplitude;
    const swayFrequency = DecorationComponent.swayFrequency;
    const swayPhase = DecorationComponent.swayPhase;
    const onScreen = DecorationComponent.isItOnScreen;
    const tx = Transform.x;
    const ty = Transform.y;
    const tActive = Transform.active;
    const tRotC = Transform.rotC;
    const tRotS = Transform.rotS;
    const rbActive = this._rbActive;
    const poseX = this._poseX;
    const poseY = this._poseY;
    const poseRotC = this._poseRotC;
    const poseRotS = this._poseRotS;
    const noParent = this._noParent;

    const swayBaseAngle = this.accumulatedTime * SWAY_ANGLE_PER_MS;
    let moved = false;
    // E-507: a parent's pose is read once for each run of decorations that hang from it (a tree's branches hang when it
    // spawns, together in the list), and its place is written only where it changes: a still tree's decorations write
    // none (each write to the shared columns dirtied lines the other workers read).
    let runParent = -1;
    let px = 0;
    let py = 0;
    let pc = 1;
    let ps = 0;

    for (let idx = 0; idx < activeCount; idx++) {
      const i = activeData[idx];
      if (!active[i]) continue;
      const p = parentEntityIndex[i];
      if (p === noParent) continue;

      if (p !== runParent) {
        if (!tActive[p]) {
          DecorationPool.despawn(i);
          continue;
        }
        const usePose = poseX && rbActive && rbActive[p];
        px = usePose ? poseX[p] : tx[p];
        py = usePose ? poseY[p] : ty[p];
        pc = usePose && poseRotC ? poseRotC[p] : tRotC ? tRotC[p] : 1;
        ps = usePose && poseRotS ? poseRotS[p] : tRotS ? tRotS[p] : 0;
        runParent = p;
      }
      const lx = localX[i];
      const ly = localY[i];
      const bc = baseRotC[i];
      const bs = baseRotS[i];

      let nx;
      let ny;
      let wc;
      let ws;
      if (inherit[i]) {
        nx = Math.fround(px + pc * lx - ps * ly);
        ny = Math.fround(py + ps * lx + pc * ly);
        wc = pc * bc - ps * bs;
        ws = ps * bc + pc * bs;
      } else {
        nx = Math.fround(px + lx);
        ny = Math.fround(py + ly);
        wc = bc;
        ws = bs;
      }
      if (nx !== x[i]) {
        x[i] = nx;
        moved = true;
      }
      if (ny !== y[i]) {
        y[i] = ny;
        moved = true;
      }

      // E-196. Off screen last frame (the screen test runs after this pass, on the position placed above): its facing
      // without the sway and no sine, an impulse holding its phase, as the world-owned sway skips those. The frame it
      // comes on screen it is drawn unswayed, inside the cull margin.
      if (onScreen[i] === 0) {
        rotC[i] = wc;
        rotS[i] = ws;
        continue;
      }

      const mode = sway[i];
      let delta = 0;
      if (mode === SWAY_LOOP || mode === SWAY_LOOP_SKEW) {
        delta = Math.sin(swayBaseAngle * swayFrequency[i] + i * 0.1) * swayAmplitude[i];
      } else if (mode === SWAY_IMPULSE) {
        const nextPhase = advanceImpulsePhase(swayPhase[i], deltaTime, swayFrequency[i]);
        if (nextPhase === IMPULSE_DONE) {
          sway[i] = SWAY_OFF;
          swayPhase[i] = 0;
          delta = 0;
        } else {
          swayPhase[i] = nextPhase;
          delta = Math.sin(nextPhase) * swayAmplitude[i];
        }
      }
      if (mode === SWAY_LOOP_SKEW) {
        rotC[i] = SWAY_SKEW_C;
        rotS[i] = delta;
      } else if (delta !== 0) {
        const ad = delta < 0 ? -delta : delta;
        const dc = ad < 0.08 ? 1 : Math.cos(delta);
        const ds = ad < 0.08 ? delta : Math.sin(delta);
        rotC[i] = wc * dc - ws * ds;
        rotS[i] = ws * dc + wc * ds;
      } else {
        rotC[i] = wc;
        rotS[i] = ws;
      }
    }
    if (moved) this._decoAttachedMoved = true;
  }

  /**
   * N-141: the bounds the decorations' screen test uses: the camera's, padded by the pool's largest reach from a
   * decoration's position to the far corner of its sprite (DecorationPool.maxReach). The test reads one point a
   * decoration, so without the pad a large one (a tree, a wall piece drawn from its foot) went missing at the edge with
   * part of it still on screen.
   */
  _decorationCameraBounds() {
    const b = this._frameCameraBounds();
    if (!b) return b;
    const m = DecorationPool.maxReach() * b.zoom;
    if (!(m > 0)) return b;
    const d = this._decoCullBounds;
    d.zoom = b.zoom;
    d.cameraOffsetX = b.cameraOffsetX;
    d.cameraOffsetY = b.cameraOffsetY;
    d.minX = b.minX - m;
    d.maxX = b.maxX + m;
    d.minY = b.minY - m;
    d.maxY = b.maxY + m;
    return d;
  }

  /**
   * Update screen visibility for all active decorations
   * Uses the per-frame active decoration snapshot copied from DecorationPool.
   * Writes to visibleDecorationsData SAB for pre_render_worker to consume
   */
  updateDecorationScreenVisibility() {
    if (!this.maxDecorations || this.maxDecorations === 0 || !DecorationComponent.active) return;

    const activeData = this._activeDecorationSnapshot;
    const visibleData = this.visibleDecorationsData;
    const activeCount = this._activeDecorationSnapshotCount;

    if (activeCount === 0 || !this.cameraData) {
      if (visibleData) visibleData[0] = 0;
      return;
    }

    const cameraBounds = this._decorationCameraBounds();
    if (!cameraBounds) return;

    const x = DecorationComponent.x;
    const y = DecorationComponent.y;
    const active = DecorationComponent.active;
    const isItOnScreen = DecorationComponent.isItOnScreen;

    const camZoom = cameraBounds.zoom;
    const cameraOffsetX = cameraBounds.cameraOffsetX;
    const cameraOffsetY = cameraBounds.cameraOffsetY;
    const minX = cameraBounds.minX;
    const maxX = cameraBounds.maxX;
    const minY = cameraBounds.minY;
    const maxY = cameraBounds.maxY;

    let visibleCount = 0;

    // OPTIMIZED: Iterate over the stable active snapshot instead of maxDecorations.
    for (let idx = 0; idx < activeCount; idx++) {
      const i = activeData[idx];
      if (!active[i]) continue;

      const screenXVal = x[i] * camZoom - cameraOffsetX;
      const screenYVal = y[i] * camZoom - cameraOffsetY;

      const onScreen = screenXVal > minX && screenXVal < maxX && screenYVal > minY && screenYVal < maxY;

      if (onScreen) {
        isItOnScreen[i] = 1;
        visibleData[1 + visibleCount] = i;
        visibleCount++;
      } else {
        isItOnScreen[i] = 0;
      }
    }

    // Write visible count to SAB
    visibleData[0] = visibleCount;
  }

  /**
   * E-179: the decoration screen test, with its branch (updateDecorationScreenVisibility, as shipped) or without it.
   * The branch mispredicts at each flip of the outcome along the snapshot's order: a few in a grid scene, about half
   * the list on Predator's random grass, where the branchless copy is twice as fast (decorationVisibilityMicrobench);
   * with few flips the branch wins, since it skips the stores for decorations off screen. One frame in 16 samples the
   * flips on a window of the snapshot, and the branchless copy runs while they are more than an eighth of it. The
   * shipped method is left as it was: moved into a function of its own, the same loop ran 3 to 5 % slower (R-0776).
   */
  updateDecorationScreen() {
    if (this._decorationScreenHolds()) return;
    // N-112: the test writes a copy of the list pre-render does not hold, published once it is whole. A frame the
    // test holds writes nothing, and the published copy stands.
    const ctl = this.visibleDecorationsCtl;
    const copy = ctl.length === 0 ? -1 : backPublishedList(ctl);
    if (copy >= 0) this.visibleDecorationsData = this.visibleDecorationsCopies[copy];
    // E-335: through the decoration grid where it can (the same list and flags); the full test otherwise.
    if (this._updateDecorationScreenGrid()) {
      if (copy >= 0) publishList(ctl, copy);
      return;
    }
    const activeCount = this._activeDecorationSnapshotCount;
    const scratch = this._decorationScreenScratch;
    if (this._decorationScreenFlips * 8 > activeCount && scratch.length >= activeCount) {
      this._updateDecorationScreenBranchless(scratch);
    } else {
      this.updateDecorationScreenVisibility();
    }
    if (copy >= 0) publishList(ctl, copy);
    if (DecorationSpatial.head !== null) this._rememberDecorationScreen();
    this._decorationScreenProbe = (this._decorationScreenProbe + 1) & 15;
    if (this._decorationScreenProbe === 0) this._sampleDecorationScreenFlips();
  }

  /**
   * E-335: the screen test through DecorationSpatial's grid: last test's visible flags cleared, the decorations outside
   * the grid (from a list built with the snapshot's rows when it was copied or a decoration moved) and the ones in the
   * cells under the bounds tested, the visible ones emitted in snapshot order. The list and the flags are the full
   * test's: it writes 0 for every snapshot decoration off screen, and one that is off screen now and was not on screen
   * at the last test already holds 0. False, with nothing written, where it cannot run: no grid; no counters in the
   * list header (the snapshot is copied every frame then, and the index with it); no full test since boot (flags it
   * did not write may be 1); the view over more than half the grid; no camera or no decorations (the full test writes
   * the empty list).
   */
  _updateDecorationScreenGrid() {
    if (!this._decoPrevKnown || DecorationSpatial.head === null || DecorationSpatial.cellOf === null) return false;
    const snapCount = this._activeDecorationSnapshotCount;
    const visibleData = this.visibleDecorationsData;
    if (snapCount === 0 || !this.cameraData || !visibleData || !DecorationComponent.active) return false;
    const moveEpoch = DecorationPool.moveEpoch();
    if (moveEpoch < 0 || this._decoSnapshotEpoch < 0) return false;
    const cameraBounds = this._decorationCameraBounds();
    if (!cameraBounds || decorationGridRange(cameraBounds) === 0) return false;
    const snap = this._activeDecorationSnapshot;
    const snapPos = this._decoSnapPos;
    if (this._decoIndexedCopy !== this._decoSnapshotCopies || this._decoIndexedMoveEpoch !== moveEpoch) {
      this._decoOutsideCount = indexDecorationSnapshot(snap, snapCount, snapPos, this._decoOutside);
      this._decoIndexedCopy = this._decoSnapshotCopies;
      this._decoIndexedMoveEpoch = moveEpoch;
    }
    const bits = this._decoVisibleBits;
    const prev = this._decoPrevVisible;
    clearDecorationFlags(prev, this._decoPrevVisibleCount);
    decorationScreenOutside(cameraBounds, this._decoOutside, this._decoOutsideCount, snapPos, bits);
    decorationScreenGridCells(cameraBounds, snap, snapCount, snapPos, bits);
    const count = emitDecorationBits(bits, (snapCount + 31) >> 5, snap, visibleData, prev);
    visibleData[0] = count;
    this._decoPrevVisibleCount = count;
    return true;
  }

  /**
   * E-335: after a full test that ran (a camera, bounds), its visible list as the last test's, and the flags known: it
   * wrote every snapshot decoration's.
   */
  _rememberDecorationScreen() {
    const visibleData = this.visibleDecorationsData;
    if (!visibleData || !this.cameraData || !this._decorationCameraBounds()) return;
    const count = visibleData[0];
    if (count > this._decoPrevVisible.length) return;
    copyVisibleDecorations(this._decoPrevVisible, visibleData, count);
    this._decoPrevVisibleCount = count;
    this._decoPrevKnown = true;
  }

  /**
   * E-179c: whether the screen test would write what it wrote last: the camera bounds it ran with, and since then no
   * decoration spawned or despawned (the pool's list count), moved (its move count) or, attached, was placed elsewhere
   * this frame. Otherwise the test's inputs are kept for the next frame and it runs.
   */
  _decorationScreenHolds() {
    // The count the snapshot was copied at, not the pool's now: a decoration a logic worker spawned in between is in
    // the next copy, and that frame must test it.
    const listEpoch = this._decoSnapshotEpoch;
    const moveEpoch = DecorationPool.moveEpoch();
    if (listEpoch < 0 || moveEpoch < 0 || !this.cameraData) return false;
    const b = this._decorationCameraBounds();
    if (!b) return false;
    const k = this._decoScreenBounds;
    if (!this._decoAttachedMoved && listEpoch === this._decoScreenListEpoch && moveEpoch === this._decoScreenMoveEpoch && b.zoom === k[0]
      && b.cameraOffsetX === k[1] && b.cameraOffsetY === k[2] && b.minX === k[3] && b.maxX === k[4]
      && b.minY === k[5] && b.maxY === k[6]) {
      return true;
    }
    this._decoScreenListEpoch = listEpoch;
    this._decoScreenMoveEpoch = moveEpoch;
    k[0] = b.zoom;
    k[1] = b.cameraOffsetX;
    k[2] = b.cameraOffsetY;
    k[3] = b.minX;
    k[4] = b.maxX;
    k[5] = b.minY;
    k[6] = b.maxY;
    return false;
  }

  /** E-179: updateDecorationScreenVisibility's output without its branch (decorationScreenBranchless). */
  _updateDecorationScreenBranchless(scratch) {
    if (!this.maxDecorations || this.maxDecorations === 0 || !DecorationComponent.active) return;
    const activeData = this._activeDecorationSnapshot;
    const visibleData = this.visibleDecorationsData;
    const activeCount = this._activeDecorationSnapshotCount;
    if (activeCount === 0 || !this.cameraData) {
      if (visibleData) visibleData[0] = 0;
      return;
    }
    const cameraBounds = this._decorationCameraBounds();
    if (!cameraBounds) return;
    const visibleCount = decorationScreenBranchless(activeData, activeCount, scratch, cameraBounds);
    copyDecorationScratch(visibleData, scratch, visibleCount);
    visibleData[0] = visibleCount;
  }

  /** E-179: the flips on the next window of the snapshot decide the next frames' copy. */
  _sampleDecorationScreenFlips() {
    const activeCount = this._activeDecorationSnapshotCount;
    if (!this.maxDecorations || activeCount === 0 || !this.cameraData || !DecorationComponent.active) return;
    const cameraBounds = this._decorationCameraBounds();
    if (!cameraBounds) return;
    const w = activeCount < DECORATION_FLIP_WINDOW ? activeCount : DECORATION_FLIP_WINDOW;
    const start = this._decorationScreenWindow + w > activeCount ? 0 : this._decorationScreenWindow;
    const flips = decorationScreenFlips(this._activeDecorationSnapshot, start, w, cameraBounds);
    this._decorationScreenWindow = start + w;
    this._decorationScreenFlips = flips * 8 > w ? activeCount : 0;
  }

  /**
   * Tick all active bullets: move, raycast prev→next, write impacts, despawn on hit, or once a bullet can hit nothing
   * any more (gone from the world and from the screen).
   * Builds activeBulletsData and visibleBulletsData. Logic workers poll impactBuffer at frame start.
   */
  tickAllBullets(deltaTime, dtRatio) {
    const x = BulletComponent.x;
    const y = BulletComponent.y;
    const isItOnScreen = BulletComponent.isItOnScreen;

    const activeData = this.activeBulletsData;
    // N-112: the visible list goes to a copy pre-render does not hold, published at each way out once it is whole.
    const ctl = this.visibleBulletsCtl;
    const copy = ctl.length === 0 ? -1 : backPublishedList(ctl);
    if (copy >= 0) this.visibleBulletsData = this.visibleBulletsCopies[copy];
    const visibleData = this.visibleBulletsData;

    const { activeCount } = BulletPool.tick(
      dtRatio,
      activeData,
      this._impactHeader,
      this._impactData,
      this._maxImpactsPerFrame
    );
    // N-129: this frame's impacts after the ones the logic workers have not all read.
    if (this._impactRing !== null) publishImpacts(this._impactRing, this._impactData, this._impactHeader[0], Transform.life);
    if (!this._impactCapWarned && this._maxImpactsPerFrame > 0 && this._impactHeader[0] >= this._maxImpactsPerFrame) {
      this._impactCapWarned = true;
      console.warn(
        `WeedJS: ${this._maxImpactsPerFrame} bullets hit in one frame, bullet.maxImpactsPerFrame: a bullet that hits past ` +
          'it is gone without its impact (no onGotShot). Raise bullet.maxImpactsPerFrame in the scene config.',
      );
    }

    if (activeCount <= 0 || !this.cameraData || !visibleData) {
      if (visibleData) visibleData[0] = 0;
      if (copy >= 0) publishList(ctl, copy);
      return;
    }

    const cameraBounds = this._frameCameraBounds();
    if (!cameraBounds) {
      visibleData[0] = 0;
      if (copy >= 0) publishList(ctl, copy);
      return;
    }
    const camZoom = cameraBounds.zoom;
    const camOffX = cameraBounds.cameraOffsetX;
    const camOffY = cameraBounds.cameraOffsetY;
    const minX = cameraBounds.minX;
    const maxX = cameraBounds.maxX;
    const minY = cameraBounds.minY;
    const maxY = cameraBounds.maxY;

    // Where a bullet's ray ends: the grid's edge (whole cells, so it can reach past the world's) or the world's.
    const endX = Math.max(this.config.worldWidth, Grid.gridWidth * Grid.cellSize);
    const endY = Math.max(this.config.worldHeight, Grid.gridHeight * Grid.cellSize);
    const vx = BulletComponent.vx;
    const vy = BulletComponent.vy;

    let visibleCount = 0;
    for (let idx = 0; idx < activeCount; idx++) {
      const i = activeData[1 + idx];
      const bx = x[i];
      const by = y[i];
      const sx = bx * camZoom - camOffX;
      const sy = by * camZoom - camOffY;
      const onScreen = sx > minX && sx < maxX && sy > minY && sy < maxY;
      isItOnScreen[i] = onScreen ? 1 : 0;
      if (onScreen) {
        visibleData[1 + visibleCount++] = i;
      } else if (
        (bx < 0 && vx[i] < 0) || (bx > endX && vx[i] > 0) || (by < 0 && vy[i] < 0) || (by > endY && vy[i] > 0) ||
        bx !== bx || by !== by
      ) {
        // Nothing to hit and nothing to see from here on: a miss kept its slot for good, until the pool ran out. (The
        // last two: a bullet at NaN, a direction normalised from 0, 0.)
        BulletPool.despawn(i);
      }
    }
    visibleData[0] = visibleCount;
    if (copy >= 0) publishList(ctl, copy);
  }

  clearParticleStampList() {
    this.particlesToStampCount = 0;
  }

  /**
   * The whole ms the particles' lives and floor fades (Uint16 columns) advance this frame, its fraction carried to the
   * next. Cut off every frame, 144 Hz made a 500 ms life 580 ms, and under 1 ms a frame (slow motion, an uncapped
   * worker) none ended.
   */
  _particleLifeMs(deltaTime) {
    const lived = this._particleLifeCarry + deltaTime;
    const ms = Math.floor(lived);
    this._particleLifeCarry = lived - ms;
    return ms;
  }

  updateParticlePhysics(deltaTime, dtRatio) {
    if (this.maxParticles === 0) return 0;
    // No time passed (Time.scale 0): a step would still land a particle that is on the floor with its bounce ahead.
    if (dtRatio === 0) return this.activeParticleCount;

    // E-79: the integrate in WASM (tests/node/particleIntegrateWasm.test.js holds it to the JS one it replaced).
    const { activeCount, stampedCount } = integrateParticlesWasm(
      this._wasmIntegrate,
      ParticleComponent,
      this.activeParticleCount,
      this._particleLifeMs(deltaTime),
      dtRatio,
      this.decalsEnabled && this.particlesToStamp,
    );

    this.particlesToStampCount = stampedCount;
    return activeCount;
  }

  // ========================================
  // BLOOD DECAL STAMPING
  // ========================================

  stampCollectedParticles() {
    const n = this.particlesToStampCount;
    if (n === 0) return;
    const list = this.particlesToStamp;
    const b = this._decalWasm;
    if (!this.decalsEnabled || b === null) {
      // Nothing stamps (stampParticleToTile left out every stamp without the kernel): the particles go back to the pool.
      for (let i = 0; i < n; i++) ParticleEmitter.returnToPool(list[i]);
      this.particlesStampedThisFrame = this.decalsEnabled ? n : 0;
      return;
    }

    // E-336: each particle's W26 record, written here from its columns as stampParticleToTile writes it. Passed to
    // stampParticleToTile, its five doubles crossed a call TurboFan left out (that callee also holds a warning, a Set
    // and a flush): 63-76 KB/s of heap numbers in Predator (R-1100).
    const particleX = ParticleComponent.x;
    const particleY = ParticleComponent.y;
    const particleTint = ParticleComponent.baseTint;
    const particleScaleX = ParticleComponent.scaleX;
    const particleScaleY = ParticleComponent.scaleY;
    const particleTextureId = ParticleComponent.textureId;
    const particleAlpha = ParticleComponent.alpha;
    const particleBlendMode = ParticleComponent.blendMode;
    // Its turn as it is drawn, so a particle that lands turned stays turned on the floor.
    const particleRotC = ParticleComponent.rotC;
    const particleRotS = ParticleComponent.rotS;
    // And flipped if it was: the scale's sign, as preRenderEmit.c draws it.
    const particleFlipX = ParticleComponent.flipX;
    const particleFlipY = ParticleComponent.flipY;
    const textures = this.decalTextures;
    const f64 = b.f64;
    const u32 = b.u32;
    const f32 = b.f32;
    const maxStamps = b.maxStamps;
    let k = b.count;
    for (let i = 0; i < n; i++) {
      const p = list[i];
      const textureId = particleTextureId[p];
      const texture = textures[textureId];
      if (texture) {
        const byte = texture.wasmByte;
        if (byte >= 0) {
          if (k === maxStamps) {
            b.count = k;
            this.flushDecalStamps();
            k = b.count;
          }
          const f = k * 9;
          const u = k * 18;
          f64[f] = particleX[p];
          f64[f + 1] = particleY[p];
          f64[f + 2] = particleFlipX[p] ? -particleScaleX[p] : particleScaleX[p];
          f64[f + 3] = particleFlipY[p] ? -particleScaleY[p] : particleScaleY[p];
          // Drawn opaque past 1 (gpuPack.c packed_tint clamps), so stamped opaque: the blend would add its colour twice.
          f64[f + 4] = particleAlpha[p] > 1 ? 1 : particleAlpha[p];
          u32[u + 10] = particleTint[p];
          u32[u + 11] = particleBlendMode[p] === 1 ? 1 : 0;
          u32[u + 12] = byte;
          u32[u + 13] = texture.width;
          u32[u + 14] = texture.height;
          f32[u + 15] = particleRotC[p];
          f32[u + 16] = particleRotS[p];
          k++;
        } else {
          this._decalTextureNotInMemory(textureId);
        }
      }
      ParticleEmitter.returnToPool(p);
    }
    b.count = k;
    this.particlesStampedThisFrame = n;
  }

  /** A decal texture the decal memory left out (no pixels to stamp): its stamps are skipped, with one warning. */
  _decalTextureNotInMemory(textureId) {
    if (!this._decalTexturesMissing.has(textureId)) {
      this._decalTexturesMissing.add(textureId);
      console.warn(`[PARTICLE WORKER] decal texture ${textureId} is not in the decal memory (no pixels?); its stamps are skipped`);
    }
  }

  stampParticleToTile(worldX, worldY, tint, scaleX, scaleY, textureId, alpha, blendMode, rotC, rotS) {
    const texture = this.decalTextures[textureId];
    if (!texture) return;
    // W26: a record for decalStamp.wasm (written here, so no double crosses a call), stamped at the flush.
    // stampCollectedParticles and waitingStamps.js write the same record inline: a change here goes there too.
    const b = this._decalWasm;
    if (b === null) return;
    // The memory holds every well-formed texture (createDecalMemory): one it left out has no pixels to stamp.
    if (texture.wasmByte < 0) {
      this._decalTextureNotInMemory(textureId);
      return;
    }
    if (b.count === b.maxStamps) this.flushDecalStamps();
    const n = b.count;
    const f = n * 9;
    const u = n * 18;
    b.f64[f] = worldX;
    b.f64[f + 1] = worldY;
    b.f64[f + 2] = scaleX;
    b.f64[f + 3] = scaleY;
    b.f64[f + 4] = alpha > 1 ? 1 : alpha;
    b.u32[u + 10] = tint;
    b.u32[u + 11] = blendMode === 1 ? 1 : 0;
    b.u32[u + 12] = texture.wasmByte;
    b.u32[u + 13] = texture.width;
    b.u32[u + 14] = texture.height;
    b.f32[u + 15] = rotC;
    b.f32[u + 16] = rotS;
    b.count = n + 1;
  }

  /** W26: stamp the records queued since the last flush (stampParticleToTile) and set their tiles dirty. */
  flushDecalStamps() {
    const b = this._decalWasm;
    if (b === null || b.count === 0) return 0;
    return flushDecalStamps(b, this.decalsTilesDirty, this.decalsTileSize, this.decalsResolution);
  }

  // ========================================
  // DECORATION SWAY
  // ========================================

  /**
   * The decorations' sway (W22, close-out group B), in decorationSway.wasm on the render-queue memory: on the
   * frequency grid (particle.swayFrequencyBuckets > 1) _updateDecorationSwayBuckets, else sway_free_f32x4, every
   * decoration's own sine in the kernel. Parented decorations sway in resolveAttachedDecorations. A frame the kernel
   * cannot take does not sway, and the worker says why once (_swayRefused). The JS loops it replaced are
   * tests/reference/decorationSwayJs.mjs.
   * E-645: nothing sways while the zoom hides the decorations. They come back where they would be: a loop is a formula
   * of the time, and an impulse holds its phase, as one off screen does.
   */
  updateDecorationSway(deltaTime = 0) {
    if (!this.maxDecorations || this.maxDecorations === 0 || !DecorationComponent.active) return;
    const activeCount = this._activeDecorationSnapshotCount;
    if (activeCount === 0 || this._decorationsHidden()) return;
    const swayBaseAngle = this.accumulatedTime * SWAY_ANGLE_PER_MS;
    if (this._swayBuckets > 1) {
      this._updateDecorationSwayBuckets(deltaTime, swayBaseAngle);
      return;
    }
    if (!this._swayReady()) return;
    const bound = this._swayWasm;
    bound.free(bound.tableByte, this._swayKernelCount(), deltaTime, swayBaseAngle);
  }

  /** E-645: whether this frame's zoom is one pre-render draws no decoration at. */
  _decorationsHidden() {
    const bounds = this._frameCameraBounds();
    return bounds !== null && decorationZoomAlpha(bounds.zoom, this.decorationFadeStartZoom, this.decorationHideZoom) === 0;
  }

  /**
   * E-506: how many entries the sway kernels walk: the swaying list's (made again when the snapshot was copied since, or
   * the pool's sway epoch moved), or the whole snapshot's where the list is not in the kernel's memory.
   */
  _swayKernelCount() {
    if (!swayingInMemory(this, this._swayWasm)) return this._activeDecorationSnapshotCount;
    const epoch = DecorationPool.swayEpoch();
    if (this._swayingCopy !== this._decoSnapshotCopies || epoch !== this._swayingEpoch || epoch < 0) {
      const snap = this._activeDecorationSnapshot;
      const out = this._swayingDecorations;
      const sway = DecorationComponent.sway;
      const count = this._activeDecorationSnapshotCount;
      let n = 0;
      for (let k = 0; k < count; k++) {
        const i = snap[k];
        out[n] = i;
        n += sway[i] !== SWAY_OFF ? 1 : 0;
      }
      this._swayingCount = n;
      this._swayingCopy = this._decoSnapshotCopies;
      this._swayingEpoch = epoch;
    }
    return this._swayingCount;
  }

  /**
   * The sway on the frequency grid: this frame's per-bucket Math.sin / Math.cos and the cache reset, then
   * sway_decorations_f32x4 (the bucket cache and the impulse step per decoration), then the Math.sin / Math.cos of the
   * decorations it listed (an impulse's sine, an angle of 0.08 rad or more), finished in C too.
   */
  _updateDecorationSwayBuckets(deltaTime, swayBaseAngle) {
    const k = this._swayBuckets;
    const sA = this._bucketSin;
    const cA = this._bucketCos;
    for (let b = 0; b < k; b++) {
      const a = swayBaseAngle * swayFrequencyForBucket(b, k);
      sA[b] = Math.sin(a);
      cA[b] = Math.cos(a);
    }
    // A reconfigured bucket count invalidates every cached bucket at once.
    if (this._swayBucketCacheK !== k) {
      this._swayBucketCacheK = k;
      this._swayBucketFreq.fill(-1);
    }
    if (!this._swayReady()) return;
    const bound = this._swayWasm;
    const n = bound.sway(bound.tableByte, this._swayKernelCount(), k, deltaTime);
    if (n > 0) bound.finishTrig(bound.tableByte, n, bound.trigIndexMask, bound.trigImpulse);
  }

  /** W22. The scene's sway regions when they fit this worker's decorations and grid, else null (no sway). */
  _swayRegions(data) {
    const s = data.renderQueueLayout?.sway;
    if (!s || !data.renderQueueMemory) return null;
    if (s.decorations !== this.maxDecorations || s.buckets !== this._swayBuckets) return null;
    // The kernel reads DecorationComponent where the scene bound it: the memory's decorations block.
    const rotC = DecorationComponent.rotC;
    if (!rotC || rotC.buffer !== data.renderQueueMemory.buffer) return null;
    return s;
  }

  /** The sway kernel's column table for this frame; false, said once, when it cannot take the frame. */
  _swayReady() {
    if (this._swayWasm === null) return this._swayRefused('the render-queue memory has no sway regions for these decorations');
    if (!writeSwayColumns(this._swayWasm, this, DecorationComponent)) {
      return this._swayRefused('a column it reads is outside the render-queue memory');
    }
    return true;
  }

  /** A frame the sway kernel cannot take: the decorations keep their rotations, the reason said once. */
  _swayRefused(reason) {
    if (!this._swayRefusedWarned) {
      this._swayRefusedWarned = true;
      console.error(`[particle] the sway kernel cannot take the decorations (${reason}): they do not sway`);
    }
    return false;
  }

  // ========================================
  // NAVIGATION
  // ========================================

  /** A flowfield request, by message or ring: answered from the cache or queued. */
  _requestFlowfieldCell(targetCell) {
    if (!this.flowfieldRequests) return;
    if (targetCell >= 0 && targetCell < this.totalCells) {
      // E-37. Every request counts here, hits included: a cached target is
      // answered below and a pending one is coalesced by the queue, so
      // neither reaches the processing loop. COMPUTED / SERVICED is the
      // LRU miss rate; counting at dequeue saw only misses and read 1.
      this.flowfieldsServicedThisFrame++;
      const existingSlot = this._findExistingFlowfieldSlot(targetCell);
      if (existingSlot >= 0) {
        this._updateFlowfieldLRU(existingSlot);
      } else {
        this.flowfieldRequests.enqueue(targetCell);
      }
    }
  }

  /** A path request, by message or ring: answered from the cache or queued. */
  _requestPathCells(fromCell, toCell) {
    if (!this.pathRequests) return;
    if (fromCell >= 0 && fromCell < this.totalCells && toCell >= 0 && toCell < this.totalCells) {
      const existingSlot = this._findExistingPathSlot(fromCell, toCell);
      if (existingSlot >= 0) {
        this._updatePathLRU(existingSlot);
      } else {
        this.pathRequests.enqueue(fromCell, toCell);
      }
    }
  }

  /** E-213: one ring record: a flowfield target with the high bit set, else a path's from and to. */
  _onNavRecord(a, b) {
    if ((a & NAV_REQUEST_FLOWFIELD) !== 0) this._requestFlowfieldCell(a & 0x7fffffff);
    else this._requestPathCells(a, b);
  }

  processNavigationRequests() {
    if (!this.navEnabled || !this.scratch) return;
    // E-213: the requests the logic workers put in their rings since the last step.
    const rings = this._navRings;
    for (let k = 0; k < rings.length; k++) drainNavRequests(rings[k], this._onNavRingRecord);

    const deadline = performance.now() + this.navigationMaxProcessingMsPerFrame;

    while (true) {
      let processedRequest = false;

      if (this._processFlowfieldsFirst) {
        processedRequest = this._processNextFlowfieldRequest() || this._processNextPathRequest();
      } else {
        processedRequest = this._processNextPathRequest() || this._processNextFlowfieldRequest();
      }

      if (!processedRequest) break;

      this._processFlowfieldsFirst = !this._processFlowfieldsFirst;
      if (performance.now() >= deadline) break;
    }
  }

  _processNextFlowfieldRequest() {
    const targetCell = this.flowfieldRequests.dequeue();
    if (targetCell < 0) return false;

    const existingSlot = this._findExistingFlowfieldSlot(targetCell);
    if (existingSlot >= 0) {
      this._updateFlowfieldLRU(existingSlot);
      return true;
    }

    this.computeFlowfield(targetCell);
    this.flowfieldsComputedThisFrame++;
    return true;
  }

  _processNextPathRequest() {
    if (!this.pathRequests.dequeue(this._pathRequestTmp)) return false;

    this.computePath(this._pathRequestTmp.fromCell, this._pathRequestTmp.toCell);
    this.pathsComputedThisFrame++;
    return true;
  }

  _findExistingFlowfieldSlot(targetCell) {
    if (!NavGrid._initialized || !this._navDataView) return -1;
    const dv = this._navDataView;
    const slotSize = NavGrid._flowfieldSlotSize;
    const maxFlowfields = NavGrid._maxFlowfields;

    for (let i = 0; i < maxFlowfields; i++) {
      const offset = NavGrid._flowfieldHeadersOffset + i * slotSize;
      // Read header: [targetCell, lastUsedFrame, status]
      const slotTarget = dv.getUint32(offset, true);
      const slotStatus = dv.getUint32(offset + 8, true);
      if (slotTarget === targetCell && slotStatus === 2) return i;
    }
    return -1;
  }

  _updateFlowfieldLRU(slotIndex) {
    if (!this._navDataView) return;
    const dv = this._navDataView;
    const slotSize = NavGrid._flowfieldSlotSize;
    const headerOffset = NavGrid._flowfieldHeadersOffset + slotIndex * slotSize;
    // lastUsedFrame at offset 4 - must use NavGrid.lruNow() (wall-clock
    // seconds), the same clock all workers use for LRU stamps
    dv.setUint32(headerOffset + 4, NavGrid.lruNow(), true);
  }

  _findExistingPathSlot(fromCell, toCell) {
    if (!NavGrid._initialized || !this._navDataView) return -1;
    // E-212: the ready slot for the pair, by the index.
    return NavGrid._findPathSlot(fromCell, toCell);
  }

  _updatePathLRU(slotIndex) {
    if (!this._navDataView) return;
    const dv = this._navDataView;
    const headerOffset = NavGrid._pathHeadersOffset + slotIndex * NavGrid._pathSlotSize;
    // lastUsedFrame at offset 8 - same shared LRU clock as NavGrid.lruNow()
    dv.setUint32(headerOffset + 8, NavGrid.lruNow(), true);
  }

  _hasEmptyFlowfieldSlot() {
    if (!NavGrid._initialized || !this._navDataView) return false;
    const dv = this._navDataView;
    const slotSize = NavGrid._flowfieldSlotSize;

    for (let i = 0; i < this.maxFlowfields; i++) {
      const offset = NavGrid._flowfieldHeadersOffset + i * slotSize;
      const slotStatus = dv.getUint32(offset + 8, true); // status at offset 8
      if (slotStatus === 0) return true;
    }
    return false;
  }

  _hasEmptyPathSlot() {
    // E-214: NavGrid counts the slots never given a path since the last invalidate.
    return NavGrid._initialized && NavGrid._pathFreeCount > 0;
  }

  /** W14: the search, the walls' pass and the smoothing in navFlowfield.wasm, then the slot. */
  computeFlowfield(targetCell) {
    const willUseEmptySlot = this._hasEmptyFlowfieldSlot();
    const f = this._flowWasm;
    f.compute(f.tableByte, targetCell);
    const slot = NavGrid.allocateFlowfieldSlot(targetCell);
    NavGrid.writeFlowfieldData(slot, f.vectors);
    if (willUseEmptySlot) {
      this.cachedFlowfieldsCount++;
    }
  }

  computePath(fromCell, toCell) {
    const willUseEmptySlot = this._hasEmptyPathSlot();
    // E-207: navFlowfield.wasm's astar_path, the JS search (tests/reference/navAstar.mjs, N-137's decrease-key) ported.
    const wasm = this._flowWasm;
    const pathLength = wasm.astar(wasm.tableByte, fromCell, toCell);
    const slot = NavGrid.allocatePathSlot(fromCell, toCell);
    NavGrid.writePathData(slot, wasm.path, pathLength);

    if (willUseEmptySlot) {
      this.cachedPathsCount++;
    }
  }

  rebuildWalkabilityFromIndices(entityIndices) {
    if (!this.scratch) return;

    // Invalidate FIRST: clears all READY slots and bumps the version before
    // walkability changes, so logic workers never sample flowfields computed
    // against the OLD walkability while the NEW one is being written.
    // Re-requests triggered by the cleared slots queue behind this handler
    // (same thread) and compute on the fully rebuilt grid.
    NavGrid.invalidate();

    const walkability = NavGrid.getWalkabilityArray();
    const cellSize = NavGrid._cellSize;
    const gridWidth = this.gridWidth;
    const gridHeight = this.gridHeight;

    const invCellSize = 1 / cellSize;
    const maxCol = gridWidth - 1;
    const maxRow = gridHeight - 1;

    walkability.fill(1);

    for (let i = 0; i < entityIndices.length; i++) {
      const idx = entityIndices[i];

      getColliderBounds(idx, _boundsResult);
      getCellRange(_boundsResult.posX, _boundsResult.posY, _boundsResult.halfW, _boundsResult.halfH, invCellSize, maxCol, maxRow, _cellRangeResult);

      for (let row = _cellRangeResult.minRow; row <= _cellRangeResult.maxRow; row++) {
        for (let col = _cellRangeResult.minCol; col <= _cellRangeResult.maxCol; col++) {
          walkability[row * gridWidth + col] = 0;
        }
      }
    }

    this.cachedFlowfieldsCount = 0;
    this.cachedPathsCount = 0;
  }

  // ========================================
  // CELL SLEEPING STATES
  // ========================================

  updateCellSleepingStates() {
    if (!Grid.cellSleepingData || Grid.totalCells === 0) return;

    const transformActive = Transform.active;
    if (!transformActive) return;

    const rigidBodyActive = RigidBody.active;
    const colliderActive = Collider.active;
    const rigidBodySleeping = RigidBody.sleeping;
    const rigidBodyStatic = RigidBody.static;

    const gridCounts = Grid._gridCounts;
    const gridEntities = Grid._gridEntities;
    const cellSleepingData = Grid.cellSleepingData;
    const cellByteSize = Grid.cellByteSize;
    const totalCells = Grid.totalCells;

    if (!gridCounts || !gridEntities) return;

    for (let cellIndex = 0; cellIndex < totalCells; cellIndex++) {
      const byteOffset = cellIndex * cellByteSize;
      const cellCount = gridCounts[byteOffset];

      if (cellCount === 0) {
        if (cellSleepingData[cellIndex] !== 0) {
          cellSleepingData[cellIndex] = 0;
        }
        continue;
      }

      const cellEntityBase = Grid.getCellBase(cellIndex);

      let allEntitiesSleeping = true;

      for (let k = 0; k < cellCount; k++) {
        const entityId = gridEntities[cellEntityBase + k];

        if (!transformActive[entityId]) continue;

        const hasRigidBody = rigidBodyActive && rigidBodyActive[entityId] === 1;
        const hasCollider = colliderActive && colliderActive[entityId] === 1;

        if (hasRigidBody) {
          const isSleeping = rigidBodySleeping && rigidBodySleeping[entityId] === 1;
          const isStaticEntity = rigidBodyStatic && rigidBodyStatic[entityId] === 1;

          if (!isSleeping && !isStaticEntity) {
            allEntitiesSleeping = false;
            break;
          }
        } else if (hasCollider) {
          // Static decoration - counts as sleeping
        } else {
          allEntitiesSleeping = false;
          break;
        }
      }

      const newSleepingState = allEntitiesSleeping ? 1 : 0;
      if (cellSleepingData[cellIndex] !== newSleepingState) {
        cellSleepingData[cellIndex] = newSleepingState;
      }
    }
  }

  // ========================================
  // STATS REPORTING
  // ========================================

  reportFPS() {
    if (!this.stats) return;
    this._writeFrameMeters(PARTICLE_STATS);
    this.stats[PARTICLE_STATS.ACTIVE_PARTICLES] = this.activeParticleCount;
    this.stats[PARTICLE_STATS.PARTICLES_STAMPED] = this.particlesStampedThisFrame;
    this.stats[PARTICLE_STATS.ACTIVE_BULLETS] = this.activeBulletsData ? this.activeBulletsData[0] : 0;
    this.stats[PARTICLE_STATS.ACTIVE_DECORATIONS] = this._activeDecorationSnapshotCount || 0;
    // E-37. Before the detailed gate, like STEP_MS/IDLE_MS/WAIT_MS: these are three
    // scalar writes, and the whole point is that the nav premises can be checked on a
    // lean run. Gating them would mean E-11, E-12 and E-14 each needed a second
    // detailed-stats sitting just to read a premise, which is exactly the cost this
    // instrument exists to remove.
    this.stats[PARTICLE_STATS.FLOWFIELDS_COMPUTED] = this.flowfieldsComputedThisFrame;
    this.stats[PARTICLE_STATS.FLOWFIELDS_SERVICED] = this.flowfieldsServicedThisFrame;
    this.stats[PARTICLE_STATS.PATHS_COMPUTED] = this.pathsComputedThisFrame;
    if (!this.collectDetailedStats) return;
    this.stats[PARTICLE_STATS.TOTAL_PARTICLES] = this.maxParticles;
    this.stats[PARTICLE_STATS.PARTICLES_STAMPED] = this.particlesStampedThisFrame;
    this.stats[PARTICLE_STATS.DECAL_STAMP_MS] = this.decalStampTimeThisFrame;
    this.stats[PARTICLE_STATS.FLASHES_UPDATED] = 0; // Flash.tick runs on logic workers
    this.stats[PARTICLE_STATS.ACTIVE_ENTITIES] = this.activeEntitiesData ? this.activeEntitiesData[0] : 0;
    this.stats[PARTICLE_STATS.TOTAL_ENTITIES] = this.globalEntityCount || 0;
    this.stats[PARTICLE_STATS.MSG_MS] = this.messageTimeThisFrame;
    this.stats[PARTICLE_STATS.BUILD_ACTIVE_VISIBLE_MS] = this.buildActiveVisibleTimeThisFrame;
    this.stats[PARTICLE_STATS.PARTICLE_PHYSICS_MS] = this.particlePhysicsTimeThisFrame;
  }
}

// Create singleton instance
self.particleWorker = new ParticleWorker(self);
