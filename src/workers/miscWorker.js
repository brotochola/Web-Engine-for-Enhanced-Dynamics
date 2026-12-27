// miscWorker.js - Dedicated worker for bullets and navigation
// Handles: bullet physics, flowfields, A*, walkability, cell sleeping. No decal work (DX-GPUDECALS): Decal.stamp from
// this worker queues into the ring like every thread's, and the renderer draws it.

import { DecorationPool as DecorationPoolImport } from '../core/decorationPool.js';
import { BulletPool as BulletPoolImport } from '../core/bulletPool.js';
import { Transform as TransformImport } from '../components/transform.js';
import { RigidBody as RigidBodyImport } from '../components/rigidBody.js';
import { Collider as ColliderImport } from '../components/collider.js';
import { SpriteRenderer as SpriteRendererImport } from '../components/spriteRenderer.js';
import { AbstractWorker } from './abstractWorker.js';
import { Query as QueryImport } from '../core/query.js';
import { Grid as GridImport } from '../core/grid.js';
import { NavGrid as NavGridImport } from '../core/navGrid.js';
import { IMPACT_FLOATS, bindImpactRing, publishImpacts } from '../util/impactRing.js';
import { MISC_STATS, createStatsWriter } from '../util/workersUtils.js';
import { NAVIGATION_DEFAULTS } from '../util/configDefaults.js';
import { bindBulletTick } from '../core/bulletTickClient.js';
import { bindBulletEnds } from '../util/bulletEnds.js';
import { bindNavFlowfield } from './navFlowfieldClient.js';
import { bindNavRequestRings, drainNavRequests, NAV_REQUEST_FLOWFIELD } from '../util/navRequestRing.js';
import { GpuParticles } from '../core/gpuParticles.js';
import {
  getColliderBounds as getColliderBoundsImport,
  getCellRange as getCellRangeImport,
  _boundsResult as _boundsResultImport,
  _cellRangeResult as _cellRangeResultImport,
} from '../util/colliderUtils.js';

// Hot code reads these as module consts, not imports. TurboFan folds a module
// const (and the typed arrays its class holds); an import is a cell it reads
// at run time. See HOW_WE_MEASURE, "Imports in hot code".
const DecorationPool = DecorationPoolImport;
const BulletPool = BulletPoolImport;
const Transform = TransformImport;
const RigidBody = RigidBodyImport;
const Collider = ColliderImport;
const SpriteRenderer = SpriteRendererImport;
const Query = QueryImport;
const Grid = GridImport;
const NavGrid = NavGridImport;
const getColliderBounds = getColliderBoundsImport;
const getCellRange = getCellRangeImport;
const _boundsResult = _boundsResultImport;
const _cellRangeResult = _cellRangeResultImport;


const EMPTY_SLOT = 0;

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
 * MiscWorker - Handles bullets, navigation, and derived properties
 *
 * Responsibilities:
 * 1. Bullet physics
 * 2. Navigation (flowfields, A*, walkability grid)
 * 3. Derived properties (speed) — sleeping owned by Box2D
 * 4. Cell sleeping state updates (reads RigidBody.sleeping from Box2D HEAP)
 *
 * DX-GPUDECALS: it stamps no decals. A Decal.stamp made here queues into the ring like every thread's, and the
 * renderer draws it (so do the landings of GPU particles).
 */
class MiscWorker extends AbstractWorker {
  constructor(selfRef) {
    super(selfRef);

    this.needsGameScripts = false;

    // The decorations' pool size (AbstractWorker writes it at init): the GPU places, culls and sways every decoration
    // (DX-GPUDECO), and this worker publishes the pool's count only.
    this.maxDecorations = 0;

    // Navigation
    this.navEnabled = false;
    this.scratch = null;
    // E-347: the walkability a rebuild builds, compared with the shared one before anything is invalidated.
    this._walkBuild = new Uint8Array(0);
    // W14: navFlowfield.wasm on the navigation memory, bound with navigation.
    this._flowWasm = null;
    // E-213: the logic workers' nav request rings, drained at the start of each nav step.
    this._navRings = [];
    this._onNavRingRecord = (a, b) => this._onNavRecord(a, b);
    this.flowfieldRequests = null;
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

    // The network's side of this scene (core/network/netWorker.js NetSender or NetReceiver), null in a scene of one page.
    this._net = null;
  }

  /**
   * Initialize the misc worker
   */
  async initialize(data) {
    // console.log('[MISC WORKER] Starting initialize()...');
    // Initialize stats buffer
    if (data.buffers.miscStats) {
      this.stats = createStatsWriter(data.buffers.miscStats, MISC_STATS);
    }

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

    // console.log(`[MISC WORKER] Decorations: ${this.maxDecorations}, Entities: ${this.globalEntityCount}`);

    // SST-2: the kernels bind side by side (none needs another's), awaited together at the end of initialize; each
    // one's result is taken where it lands.
    const kernelBinds = [];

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

      // console.log(`[MISC WORKER] Navigation initialized: ${this.gridWidth}x${this.gridHeight} grid`);
    }

    this.cellSleeping = data.config?.spatial?.cellSleeping === true;

    if (data.config?.network?.role > 0) {
      kernelBinds.push(import('../core/network/netWorker.js').then((m) => m.createNetChannelSide(data, self)).then((net) => {
        this._net = net;
      }));
    }

    await Promise.all(kernelBinds);
    // console.log('[MISC WORKER] ✅ Initialize() completed!');
  }

  handleCustomMessage(data) {
    if (data.msg === 'networkChannel') {
      // The scene's state channel, in the task that brought it here.
      if (this._net !== null) this._net.attach(data.channel, data.scene);
    } else if (data.msg === 'networkStats') {
      data.port.postMessage(this._net !== null ? { ...this._net.stats } : null);
      data.port.close();
    } else {
      super.handleCustomMessage(data);
    }
  }

  /** The scene ended: its channel closes with it, on both pages. */
  async releaseSceneResources() {
    if (this._net !== null && this._net.channel !== null) this._net.channel.close();
    this._net = null;
  }

  /**
   * Handle messages from other workers (navigation requests)
   */
  handleWorkerMessage(fromWorker, data) {
    const { type } = data;
    // console.log(`[MISC WORKER] Received message from ${fromWorker}: ${type}`);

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
    this.flowfieldsComputedThisFrame = 0;
    this.pathsComputedThisFrame = 0;
    // E-37. New: the denominator for the flowfield miss rate. Paired with the per-frame
    // reset below so a frame that services nothing publishes 0 rather than the last
    // frame's count.
    this.flowfieldsServicedThisFrame = 0;

    // Bullet physics + raycast + impact events
    if (this.maxBullets > 0) {
      this.tickAllBullets(deltaTime, dtRatio);
    }

    // Process navigation requests
    this.processNavigationRequests();

    // RigidBody.speed and sleeping come from Box2D's exports (E-353).
    if (this.cellSleeping) this.updateCellSleepingStates();

    if (this._net !== null) this._net.frame(performance.now());
  }

  // ========================================
  // BULLETS
  // ========================================

  /**
   * Tick all active bullets: move, raycast prev→next, write impacts, despawn on hit, or once a bullet can hit nothing
   * any more (gone from the world), its lifespan ran out or a thread despawned it. DX-GPUBULLETS: each end is told to the
   * GPU (BulletPool's table of ends), which draws the bullets from their emits: no visible list goes to pre-render.
   * Logic workers poll impactBuffer at frame start.
   */
  tickAllBullets(deltaTime, dtRatio) {
    if (BulletPool._ends === null && GpuParticles.bulletEnds !== null) BulletPool._ends = bindBulletEnds(GpuParticles.bulletEnds);
    const activeData = this.activeBulletsData;
    // A bullet another thread despawned hits nothing more: ended before the tick moves it. (BulletPool's passes find
    // the ends, a function with no loop ends them: BulletPool._endFound.)
    if (activeData) BulletPool._endFound(BulletPool._findAsked(activeData));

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

    if (activeCount > 0) {
      // Where a bullet's ray ends: the grid's edge (whole cells, so it can reach past the world's) or the world's.
      const endX = Math.max(this.config.worldWidth, Grid.gridWidth * Grid.cellSize);
      const endY = Math.max(this.config.worldHeight, Grid.gridHeight * Grid.cellSize);
      // Nothing to hit from here on: a miss kept its slot for good, until the pool ran out.
      BulletPool._endFound(BulletPool._findGone(activeData, activeCount, endX, endY));
      // Its lifespan ran out, or a thread despawned it since.
      BulletPool._endFound(BulletPool._findSpent(activeData));
    }
    BulletPool.publishEnds();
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

    const walkability = NavGrid.getWalkabilityArray();
    const cellSize = NavGrid._cellSize;
    const gridWidth = this.gridWidth;
    const gridHeight = this.gridHeight;

    const invCellSize = 1 / cellSize;
    const maxCol = gridWidth - 1;
    const maxRow = gridHeight - 1;

    // E-347: built apart first. A scene that rebuilds on a timer (Predator every 300 frames) with the obstacles where
    // they were finds the same walkability, and the flowfields and paths computed on it stay valid: invalidating them
    // made every requester compute its field again.
    const total = walkability.length;
    if (this._walkBuild.length !== total) this._walkBuild = new Uint8Array(total);
    const build = this._walkBuild;
    build.fill(1);

    for (let i = 0; i < entityIndices.length; i++) {
      const idx = entityIndices[i];

      getColliderBounds(idx, _boundsResult);
      getCellRange(_boundsResult.posX, _boundsResult.posY, _boundsResult.halfW, _boundsResult.halfH, invCellSize, maxCol, maxRow, _cellRangeResult);

      for (let row = _cellRangeResult.minRow; row <= _cellRangeResult.maxRow; row++) {
        for (let col = _cellRangeResult.minCol; col <= _cellRangeResult.maxCol; col++) {
          build[row * gridWidth + col] = 0;
        }
      }
    }

    let changed = false;
    for (let c = 0; c < total; c++) {
      if (build[c] !== walkability[c]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;

    // Invalidate FIRST: clears all READY slots and bumps the version before
    // walkability changes, so logic workers never sample flowfields computed
    // against the OLD walkability while the NEW one is being written.
    // Re-requests triggered by the cleared slots queue behind this handler
    // (same thread) and compute on the fully rebuilt grid.
    NavGrid.invalidate();
    walkability.set(build);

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
    this._writeFrameMeters(MISC_STATS);
    this.stats[MISC_STATS.ACTIVE_BULLETS] = this.activeBulletsData ? this.activeBulletsData[0] : 0;
    // DX-GPUDECO: the pool's count (this worker no longer copies its list), so a sitting's load keys match.
    this.stats[MISC_STATS.ACTIVE_DECORATIONS] = DecorationPool.getActiveCount();
    // E-37. Before the detailed gate, like STEP_MS/IDLE_MS/WAIT_MS: these are three
    // scalar writes, and the whole point is that the nav premises can be checked on a
    // lean run. Gating them would mean E-11, E-12 and E-14 each needed a second
    // detailed-stats sitting just to read a premise, which is exactly the cost this
    // instrument exists to remove.
    this.stats[MISC_STATS.FLOWFIELDS_COMPUTED] = this.flowfieldsComputedThisFrame;
    this.stats[MISC_STATS.FLOWFIELDS_SERVICED] = this.flowfieldsServicedThisFrame;
    this.stats[MISC_STATS.PATHS_COMPUTED] = this.pathsComputedThisFrame;
    if (!this.collectDetailedStats) return;
    this.stats[MISC_STATS.FLASHES_UPDATED] = 0; // Flash.tick runs on logic workers
    this.stats[MISC_STATS.ACTIVE_ENTITIES] = this.activeEntitiesData ? this.activeEntitiesData[0] : 0;
    this.stats[MISC_STATS.TOTAL_ENTITIES] = this.globalEntityCount || 0;
    this.stats[MISC_STATS.MSG_MS] = this.messageTimeThisFrame;
  }
}

// Create singleton instance
self.miscWorker = new MiscWorker(self);
