// NavGrid.js - Navigation grid for pathfinding (flowfields and A*)
//
// ============================================================================
// FLOWFIELD SYSTEM OVERVIEW
// ============================================================================
//
// Flowfields provide efficient pathfinding for MANY entities going to the SAME target.
// Instead of computing individual paths, we compute ONE flowfield per target that
// ALL entities can sample from.
//
// How it works:
// 1. Entity calls NavGrid.requestVector(myX, myY, targetX, targetY, outVec)
// 2. If flowfield for targetCell exists → returns direction vector immediately
// 3. If flowfield doesn't exist → returns (0,0), sends request to misc_worker
// 4. Misc worker computes flowfield using Dijkstra's algorithm
// 5. Next frame, entity gets the direction vector
//
// Key concepts:
// - targetCell: The destination cell (world position → grid cell)
// - Flowfield: A grid where each cell stores a direction pointing toward the target
// - Slot: Flowfields are cached in slots (default 16 slots, LRU eviction)
//
// ============================================================================
// MEMORY LAYOUT (SharedArrayBuffer)
// ============================================================================
//
// The navigation SAB is laid out as:
//
// [HEADER (32 bytes)]
//   - version (u32)      : Incremented on invalidation
//   - gridWidth (u32)    : Grid width in cells
//   - gridHeight (u32)   : Grid height in cells
//   - cellSize (f32)     : Pixels per cell (may have a fraction)
//   - totalCells (u32)   : gridWidth * gridHeight
//   - maxFlowfields (u32): Number of flowfield slots
//   - maxPaths (u32)     : Number of A* path slots
//   - maxPathLength (u32): Max cells per path
//
// [WALKABILITY (totalCells bytes)]
//   - 1 byte per cell: 0 = blocked, 1+ = walkable
//
// [FLOWFIELD SLOTS (interleaved)]
//   For each slot:
//   - Header (12 bytes): targetCell (u32), lastUsedFrame (u32), status (u32)
//   - Data (totalCells * 2 bytes, 4-aligned): direction per cell (2 x Int8: X, Y)
//
// [PATH SLOTS (interleaved)]
//   For each slot:
//   - Header (20 bytes): fromCell, toCell, lastUsedFrame, length, status
//   - Data (maxPathLength * 4 bytes): cell indices
//   Slot stride = 20 + maxPathLength * 4 (header and data are interleaved
//   per slot, exactly like flowfield slots)
//
// ============================================================================
// MULTI-WORKER ARCHITECTURE
// ============================================================================
//
// - Main thread: Initializes SAB, can read for debug visualization
// - Logic workers: READ-ONLY - call requestVector(), receive directions
//   (exception: they update the lastUsedFrame LRU hint on read hits -
//   a benign aligned u32 store so hot slots are not evicted)
// - Misc worker: READ+WRITE - computes flowfields, writes to SAB
//
// Communication flow:
// 1. Logic worker calls requestVector() → flowfield not found
// 2. Logic worker sends REQUEST_FLOWFIELD message to misc_worker via MessagePort
// 3. Misc worker computes Dijkstra, writes to slot, sets status = READY
// 4. Next frame, logic worker finds flowfield and samples direction
//
// ============================================================================

/**
 * Flowfield slot status values
 */
const FLOWFIELD_STATUS = {
  EMPTY: 0,
  COMPUTING: 1,
  READY: 2,
};

/**
 * Path slot status values
 */
/** E-214: the slots an eviction compares. */
const PATH_EVICT_SAMPLE = 8;

const PATH_STATUS = {
  EMPTY: 0,
  COMPUTING: 1,
  READY: 2,
};

/**
 * Direction encoding for flowfields
 * 8 directions + no movement = 9 values (fits in 4 bits)
 */
const DIRECTION = Object.freeze({
  NONE: 0,
  N: 1,
  NE: 2,
  E: 3,
  SE: 4,
  S: 5,
  SW: 6,
  W: 7,
  NW: 8,
});

/**
 * Direction to dx/dy lookup table
 */
const DIR_TO_VEC = Object.freeze([
  Object.freeze([0, 0]),
  Object.freeze([0, -1]),
  Object.freeze([1, -1]),
  Object.freeze([1, 0]),
  Object.freeze([1, 1]),
  Object.freeze([0, 1]),
  Object.freeze([-1, 1]),
  Object.freeze([-1, 0]),
  Object.freeze([-1, -1]),
]);

/**
 * NavGrid - Navigation grid for pathfinding
 *
 * Provides:
 * - Flowfield pathfinding (for masses of entities going to same target)
 * - A* pathfinding (for individual path queries)
 * - Grid utilities (walkability checks, cell conversions)
 *
 * Usage pattern:
 * - Call requestVector() or getNextAStarPosition() every frame
 * - If data not ready, returns fallback (0,0 or current position)
 * - Misc worker computes in background, next frame will have data
 */
import { debugWorkerLog } from '../util/debugLog.js';
import { NAV_REQUEST_FLOWFIELD, pushNavRequest } from '../util/navRequestRing.js';
import {
  clipStaticFlowfield,
  decodeStaticFlowfield,
  isStaticFlowfieldBinary,
  staticFlowfieldFromJSON,
} from './staticFlowfieldFile.js';
import { onSceneReset, onSceneResetStatics } from '../util/sceneReset.js';
import { FRAME_WALL } from './timeScale.js';

/**
 * A pending request's clock: the frame's wall time (E-174's FRAME_WALL, ms since the epoch), the wall clock where no
 * frame loop runs. Its age is checked once a frame for each agent still waiting for its answer: a performance.now()
 * there (170-320 ns) was 58 % of navStress' logic at 25 856 agents, for a retry of 250 ms.
 */
function pendingNowMs() {
  const w = FRAME_WALL[0];
  return w === w ? w : performance.timeOrigin + performance.now();
}

/**
 * SST-10: a static flowfield's cells in shared memory, copied there once on the page. Every worker's init message then
 * shares them instead of carrying its own copy: the barrio's fields cost each of its ten init messages about 11 ms to
 * clone, one after another on the page's thread. The workers only read them.
 * @param {Int8Array} vectors
 * @returns {Int8Array}
 */
function sharedCells(vectors) {
  if (typeof SharedArrayBuffer !== 'function' || vectors.buffer instanceof SharedArrayBuffer) return vectors;
  const shared = new Int8Array(new SharedArrayBuffer(vectors.length));
  shared.set(vectors);
  return shared;
}

export class NavGrid {
  // =========================================================
  // Static state (shared across all instances in a worker)
  // =========================================================

  static _initialized = false;

  // SAB views
  static _sab = null;
  static _headerView = null; // Uint32Array for header
  static _walkability = null; // Uint8Array for walkability grid

  // Cached metadata (read once from header)
  static _version = 0;
  static _gridWidth = 0;
  static _gridHeight = 0;
  static _cellSize = 0;
  static _totalCells = 0;
  static _maxFlowfields = 0;
  static _maxPaths = 0;
  static _maxPathLength = 0;

  // World bounds (for coordinate conversions)
  static _worldWidth = 0;
  static _worldHeight = 0;

  // Communication port to misc worker (set by logic workers)
  static _navWorkerPort = null;
  // E-213: this logic worker's request ring (navRequestRing.js); a request goes by message only when it is full or absent.
  static _navRing = null;

  // Request deduplication (avoid spamming misc worker)
  // Maps store targetCell/key -> { version, requestedAt }
  // Allows re-requesting after grid invalidation and stale-request recovery.
  static _pendingFlowfieldRequests = new Map();
  static _pendingPathRequests = new Map();
  static _PENDING_REQUEST_RETRY_MS = 250;

  // Cached full-SAB views (created once in initialize - hot paths must not
  // allocate per-call typed array views)
  static _u32 = null; // Uint32Array over the whole SAB
  static _i8 = null; // Int8Array over the whole SAB (flowfield vector data)

  // Static (pre-baked) flowfields loaded from JSON
  // Map<name, { gridWidth, gridHeight, cellSize, vectors: Int8Array }>
  static _staticFlowfields = new Map();
  // E-489: the same fields by handle (an index into this list, given out by getStaticFlowfieldHandle), and the name's.
  static _staticFlowfieldList = [];
  static _staticFlowfieldHandles = new Map();

  // =========================================================
  // Byte offsets in the SAB (calculated in initialize)
  // =========================================================

  static _HEADER_SIZE = 32; // bytes (8 x Uint32)
  static _FLOWFIELD_HEADER_SIZE = 12; // bytes per slot (targetCell, lastUsedFrame, status)
  static _PATH_HEADER_SIZE = 20; // bytes per slot (fromCell, toCell, lastUsedFrame, length, status + padding)

  // Offsets / strides (set in initialize based on grid size)
  static _walkabilityOffset = 0;
  static _flowfieldHeadersOffset = 0;
  static _flowfieldDataSize = 0;
  static _flowfieldSlotSize = 0; // 12-byte header + aligned vector data, interleaved
  static _pathHeadersOffset = 0;
  static _pathSlotSize = 0; // 20-byte header + maxPathLength*4 data, interleaved
  // E-212: (fromCell, toCell) -> slot + 1 (0 empty), open addressing, after the path slots. The misc worker alone
  // writes it; readers check the slot's header, so a stale or moving entry is a miss, never a wrong path.
  static _pathIndexOffset = 0;
  static _pathIndex = new Int32Array(0);
  static _pathIndexMask = 0;
  // E-214 (the misc worker's, which alone allocates): the slots never given a path since the last invalidate, as a
  // stack (slot 0 on top), and the hand the eviction samples from once they are gone.
  static _pathFree = new Int32Array(0);
  static _pathFreeCount = 0;
  static _pathHand = 0;

  /**
   * Shared LRU clock: wall-clock 16 ms ticks (about a frame), the same in every worker (frame counters are per worker
   * and would corrupt LRU ordering). N-139: it counted seconds, and when more paths than slots were made in one second
   * every slot held the same stamp and the eviction took slot 0, a path an agent was walking. It wraps the u32 every
   * 2.2 years: evictions compare ages, (now - stamp) >>> 0, which the wrap does not upset. A touch still writes its slot
   * at most once a tick.
   */
  static lruNow() {
    return Math.floor(Date.now() / 16) >>> 0;
  }

  // =========================================================
  // Initialization
  // =========================================================

  /**
   * Calculate the total SAB size needed for navigation data
   * @param {Object} config - Navigation config
   * @param {number} gridWidth - Grid width in cells
   * @param {number} gridHeight - Grid height in cells
   * @returns {number} - Total bytes needed
   */
  static calculateSABSize(config, gridWidth, gridHeight) {
    const totalCells = gridWidth * gridHeight;
    const { maxFlowfields, maxPaths, maxPathLength } = config;

    const headerSize = this._HEADER_SIZE;
    const walkabilitySize = totalCells; // 1 byte per cell

    // Align flowfield headers offset to 4 bytes
    const flowfieldHeadersOffset = Math.ceil((headerSize + walkabilitySize) / 4) * 4;

    // Flowfield: header (12 bytes) + data (2 bytes per cell: X and Y as Int8)
    // Align data size to 4 bytes for Uint32Array compatibility
    const flowfieldDataSize = Math.ceil((totalCells * 2) / 4) * 4;
    const flowfieldSlotSize = this._FLOWFIELD_HEADER_SIZE + flowfieldDataSize;
    const flowfieldsSize = maxFlowfields * flowfieldSlotSize;

    // Path: header (20 bytes) + data (4 bytes per cell * maxPathLength)
    const pathSlotSize = this._PATH_HEADER_SIZE + maxPathLength * 4;
    const pathsSize = maxPaths * pathSlotSize;

    // Total size from flowfield headers offset, then the path index (E-212)
    return flowfieldHeadersOffset + flowfieldsSize + pathsSize + this._pathIndexEntries(maxPaths) * 4;
  }

  /** E-212: the path index's entries, a power of two at least twice the slots (the probes stay short). */
  static _pathIndexEntries(maxPaths) {
    let n = 16;
    while (n < (maxPaths | 0) * 2) n *= 2;
    return n;
  }

  /**
   * Initialize NavGrid with SharedArrayBuffer
   * @param {SharedArrayBuffer} sab - The navigation SAB
   * @param {Object} metadata - Grid metadata from Scene
   */
  static initialize(sab, metadata) {
    if (!sab) {
      console.warn('[NavGrid] No SAB provided, navigation disabled');
      return;
    }

    this._sab = sab;
    this._worldWidth = metadata.worldWidth || 1000;
    this._worldHeight = metadata.worldHeight || 1000;

    // Read header
    this._headerView = new Uint32Array(sab, 0, 8);
    this._version = this._headerView[0];
    this._gridWidth = this._headerView[1];
    this._gridHeight = this._headerView[2];
    this._cellSize = this._headerCellSize(sab)[0];
    this._totalCells = this._headerView[4];
    this._maxFlowfields = this._headerView[5];
    this._maxPaths = this._headerView[6];
    this._maxPathLength = this._headerView[7];

    // Calculate offsets (all aligned to 4 bytes for Uint32Array compatibility)
    this._walkabilityOffset = this._HEADER_SIZE;
    // Align flowfield headers offset to 4 bytes
    this._flowfieldHeadersOffset = Math.ceil((this._walkabilityOffset + this._totalCells) / 4) * 4;

    // Align flowfield data size to 4 bytes
    this._flowfieldDataSize = Math.ceil((this._totalCells * 2) / 4) * 4;
    this._flowfieldSlotSize = this._FLOWFIELD_HEADER_SIZE + this._flowfieldDataSize;

    const totalFlowfieldSize = this._maxFlowfields * this._flowfieldSlotSize;
    this._pathHeadersOffset = this._flowfieldHeadersOffset + totalFlowfieldSize;

    // Path slots are INTERLEAVED (header + data per slot), same as flowfields.
    // Every path accessor MUST use this stride for both header and data.
    this._pathSlotSize = this._PATH_HEADER_SIZE + this._maxPathLength * 4;

    // Create views
    this._walkability = new Uint8Array(sab, this._walkabilityOffset, this._totalCells);

    // Cached full-SAB views for zero-allocation hot-path access.
    // All slot header/data offsets are 4-byte aligned by construction.
    this._u32 = new Uint32Array(sab, 0, sab.byteLength >> 2);
    this._i8 = new Int8Array(sab);
    this._pathIndexOffset = this._pathHeadersOffset + this._maxPaths * this._pathSlotSize;
    const indexEntries = this._pathIndexEntries(this._maxPaths);
    this._pathIndex = new Int32Array(sab, this._pathIndexOffset, indexEntries);
    this._pathIndexMask = indexEntries - 1;
    this._pathFree = new Int32Array(this._maxPaths);
    this._resetPathFree();

    this._initialized = true;
  }

  /**
   * Set the MessagePort for communication with misc worker (handles navigation)
   * Called by logic workers during initialization
   * @param {MessagePort} port - Port to misc worker
   */
  /** E-213: the logic worker's request ring, set at its init. */
  static setNavRequestRing(ring) {
    this._navRing = ring || null;
  }

  static setNavWorkerPort(port) {
    this._navWorkerPort = port;
  }

  // =========================================================
  // Static (pre-baked) flowfields: WeedJS's binary files or JSON
  // =========================================================

  /**
   * Register a pre-baked flowfield (loaded from a file at scene startup, see loadStaticFlowfields).
   * Called once per flowfield during worker initialization.
   *
   * @param {string} name - Unique flowfield identifier (e.g. 'roads', 'sidewalk')
   * @param {Object} data - Flowfield data
   * @param {number} data.gridWidth - Width in cells
   * @param {number} data.gridHeight - Height in cells
   * @param {number} data.cellSize - World pixels per cell
   * @param {Int8Array} data.vectors - Flat vector data (2 bytes per cell: X, Y in [-127, 127])
   */
  static registerStaticFlowfield(name, data) {
    this._setStaticFlowfield(name, {
      gridWidth: data.gridWidth,
      gridHeight: data.gridHeight,
      cellSize: data.cellSize,
      vectors: data.vectors instanceof Int8Array ? data.vectors : new Int8Array(data.vectors),
    });
  }

  /** A name registered again keeps its handle and gets the new cells. */
  static _setStaticFlowfield(name, ff) {
    this._staticFlowfields.set(name, ff);
    const handle = this._staticFlowfieldHandles.get(name);
    if (handle === undefined) {
      this._staticFlowfieldHandles.set(name, this._staticFlowfieldList.length);
      this._staticFlowfieldList.push(ff);
    } else {
      this._staticFlowfieldList[handle] = ff;
    }
  }

  /**
   * Load static flowfields from URLs (main thread only). A file is WeedJS's binary format (it
   * starts with "WEFF", see staticFlowfieldFile.js), whose cells are used as they come, or the
   * JSON one. All are fetched at once. Each field keeps the cells the scene's world touches and goes
   * into _staticFlowfields in the order of the URLs; one that fails to load is logged and left out.
   *
   * @param {Object} flowfieldUrls - Map of name → URL (e.g. { roads: '/data/roads.bin' })
   * @param {number} sceneWorldWidth - Scene world width in pixels
   * @param {number} sceneWorldHeight - Scene world height in pixels
   */
  static async loadStaticFlowfields(flowfieldUrls, sceneWorldWidth, sceneWorldHeight) {
    const worldW = sceneWorldWidth || Infinity;
    const worldH = sceneWorldHeight || Infinity;

    const entries = Object.entries(flowfieldUrls);

    debugWorkerLog(`[NavGrid] Loading ${entries.length} static flowfields...`);

    const loaded = await Promise.all(
      entries.map(async ([name, url]) => {
        try {
          const resp = await fetch(url);
          if (!resp.ok) throw new Error(`Failed to fetch flowfield: ${url}`);
          const bytes = new Uint8Array(await resp.arrayBuffer());
          let ff;
          // Every cell the world touches, the last partial column and row too.
          if (isStaticFlowfieldBinary(bytes)) {
            const file = await decodeStaticFlowfield(bytes);
            const cell = file.cellSize;
            ff = clipStaticFlowfield(file, Math.ceil(worldW / cell), Math.ceil(worldH / cell));
          } else {
            const json = JSON.parse(new TextDecoder().decode(bytes));
            const cell = json.metadata.cellSizePx;
            ff = staticFlowfieldFromJSON(json, Math.ceil(worldW / cell), Math.ceil(worldH / cell));
          }
          debugWorkerLog(
            `[NavGrid]   Loaded flowfield: ${name} (${ff.gridWidth}x${ff.gridHeight}, cellSize=${ff.cellSize})`
          );
          return [name, ff];
        } catch (error) {
          console.error(`[NavGrid] Failed to load flowfield "${name}":`, error);
          return null;
        }
      })
    );
    for (const entry of loaded) {
      if (!entry) continue;
      entry[1].vectors = sharedCells(entry[1].vectors);
      this._setStaticFlowfield(entry[0], entry[1]);
    }
  }

  /**
   * Serialize loaded static flowfields for transfer to workers via initData.
   * @returns {Object} Plain object { name: { gridWidth, gridHeight, cellSize, vectors } }
   */
  static serializeStaticFlowfields() {
    const result = {};
    for (const [name, ff] of this._staticFlowfields) {
      result[name] = {
        gridWidth: ff.gridWidth,
        gridHeight: ff.gridHeight,
        cellSize: ff.cellSize,
        vectors: ff.vectors,
      };
    }
    return result;
  }

  /**
   * A static flowfield's handle, for sampleStaticFlowfield (E-489): ask once by name in a class field initializer
   * (`flowfield = NavGrid.getStaticFlowfieldHandle('roads')`), which runs on every logic worker's copy of the object
   * (onSpawned runs on the spawning worker's copy only), then sample by handle every frame, without the lookup by name. -1 when no field has that name
   * (sampling -1 gives 0, 0). A handle stays valid until the scene unloads; a field registered again under the same
   * name keeps it.
   *
   * @param {string} name - Flowfield identifier (as in the scene's static assets)
   * @returns {number} the handle, or -1
   */
  static getStaticFlowfieldHandle(name) {
    const handle = this._staticFlowfieldHandles.get(name);
    return handle === undefined ? -1 : handle;
  }

  /**
   * Sample a static flowfield by handle at a world position: out[0], out[1] get the direction, each in -1..1, and 0, 0
   * where the field has no direction, outside it, or for handle -1. Same numbers as requestVectorFromStaticFlowfield.
   *
   * @param {number} handle - From getStaticFlowfieldHandle
   * @param {number} worldX - World X position to sample
   * @param {number} worldY - World Y position to sample
   * @param {Float64Array|Float32Array} out - At least two slots
   */
  static sampleStaticFlowfield(handle, worldX, worldY, out) {
    const ff = this._staticFlowfieldList[handle];
    if (ff === undefined) {
      out[0] = 0;
      out[1] = 0;
      return;
    }

    const cellX = Math.floor(worldX / ff.cellSize);
    const cellY = Math.floor(worldY / ff.cellSize);

    if (cellX < 0 || cellX >= ff.gridWidth || cellY < 0 || cellY >= ff.gridHeight) {
      out[0] = 0;
      out[1] = 0;
      return;
    }

    const idx = (cellY * ff.gridWidth + cellX) * 2;
    out[0] = ff.vectors[idx] / 127;
    out[1] = ff.vectors[idx + 1] / 127;
  }

  /**
   * Sample a pre-baked static flowfield at a world position, by name. A game that samples every frame gets the
   * field's handle once (getStaticFlowfieldHandle) and calls sampleStaticFlowfield instead.
   *
   * @param {string} name - Flowfield identifier (must match a registered flowfield)
   * @param {number} worldX - World X position to sample
   * @param {number} worldY - World Y position to sample
   * @param {Object} outVec - Output vector {x, y} to fill (float values in [-1, 1])
   */
  static requestVectorFromStaticFlowfield(name, worldX, worldY, outVec) {
    // sampleStaticFlowfield's body, copied: through the handle this path cost 5 to 25 % more (E-489's kernel).
    const ff = this._staticFlowfields.get(name);
    if (!ff) {
      outVec.x = 0;
      outVec.y = 0;
      return;
    }

    const cellX = Math.floor(worldX / ff.cellSize);
    const cellY = Math.floor(worldY / ff.cellSize);

    if (cellX < 0 || cellX >= ff.gridWidth || cellY < 0 || cellY >= ff.gridHeight) {
      outVec.x = 0;
      outVec.y = 0;
      return;
    }

    const idx = (cellY * ff.gridWidth + cellX) * 2;
    outVec.x = ff.vectors[idx] / 127;
    outVec.y = ff.vectors[idx + 1] / 127;
  }

  /**
   * Reset NavGrid state (called when unloading a scene to prevent memory leaks)
   * Clears port reference and pending requests so old buffers can be GC'd
   */
  static reset() {
    // Close our end of the MessageChannel deterministically (the misc
    // worker's end died with worker.terminate()).
    if (this._navWorkerPort && typeof this._navWorkerPort.close === 'function') {
      this._navWorkerPort.close();
    }
    this._navWorkerPort = null;
    this._navRing = null;
    this._initialized = false;
    this._sab = null;
    this._headerView = null;
    this._walkability = null;
    this._u32 = null;
    this._i8 = null;
    this._pathIndex = new Int32Array(0);
    this._pathFree = new Int32Array(0);
    this._pendingFlowfieldRequests.clear();
    this._pendingPathRequests.clear();
    this._staticFlowfields.clear();
    this._staticFlowfieldList.length = 0;
    this._staticFlowfieldHandles.clear();
  }

  /** A number, not a string: no allocation on the per-agent path calls (E-212). Exact below 2^53 cells squared. */
  static _makePathRequestKey(fromCell, toCell) {
    return fromCell * this._totalCells + toCell;
  }

  static _isPendingRequestFresh(entry, currentVersion) {
    if (!entry || typeof entry !== 'object') return false;
    if (entry.version !== currentVersion) return false;
    return (pendingNowMs() - entry.requestedAt) < this._PENDING_REQUEST_RETRY_MS;
  }

  static _rememberPendingRequest(map, key, version) {
    // The stale ones first in the map, its order being the requests': an entry left only when its answer was read, so
    // the pairs an agent moved on from before that stayed for the whole scene.
    for (const [old, entry] of map) {
      if (this._isPendingRequestFresh(entry, version)) break;
      map.delete(old);
    }
    map.delete(key);
    map.set(key, {
      version,
      requestedAt: pendingNowMs(),
    });
  }

  // =========================================================
  // HOT Queries (per frame, O(1))
  // =========================================================

  /**
   * Get movement vector from flowfield pathfinding
   *
   * This is the main API for flowfield navigation. Call every frame for each
   * entity that needs pathfinding. The system handles caching automatically.
   *
   * @param {number} cx - Current world X position
   * @param {number} cy - Current world Y position
   * @param {number} tx - Target world X position
   * @param {number} ty - Target world Y position
   * @param {Object} outVec - Output vector {x, y} to fill
   *
   * If flowfield exists: outVec = the cell's vector, each axis -1..1 (not normalized): the average of the 3 x 3
   * cells' steps (-1, 0 or 1 per axis) around it; on a wall cell, its own step toward the nearest walkable neighbour
   * If flowfield not ready: outVec = {x: 0, y: 0}, requests calculation
   *
   * @example
   * const vec = { x: 0, y: 0 };
   * NavGrid.requestVector(entity.x, entity.y, target.x, target.y, vec);
   * entity.vx += vec.x * speed;
   * entity.vy += vec.y * speed;
   */
  static requestVector(cx, cy, tx, ty, outVec) {

    if (!this._initialized) {
      outVec.x = 0;
      outVec.y = 0;
      return;
    }

    // Convert target to cell - flowfields are keyed by target cell
    const targetCell = this.getCellAt(tx, ty);
    if (targetCell < 0 || targetCell >= this._totalCells) {
      outVec.x = 0;
      outVec.y = 0;
      return;
    }

    // Convert current position to cell - used to sample the flowfield
    const currentCell = this.getCellAt(cx, cy);
    if (currentCell < 0 || currentCell >= this._totalCells) {
      outVec.x = 0;
      outVec.y = 0;
      return;
    }

    // Already at target?
    if (currentCell === targetCell) {
      outVec.x = 0;
      outVec.y = 0;
      return;
    }

    // Find flowfield slot for this target
    const slotIndex = this._findFlowfieldSlot(targetCell);

    if (slotIndex >= 0) {
      this._pendingFlowfieldRequests.delete(targetCell);
      // Flowfield exists - sample vector at our current cell
      this._sampleFlowfield(slotIndex, currentCell, outVec);
      // Refresh LRU on read so actively-used flowfields are not evicted
      this._touchFlowfieldSlot(slotIndex);
    } else {
      // Flowfield not ready - return zero and request computation
      outVec.x = 0;
      outVec.y = 0;
      this._requestFlowfield(targetCell);
    }
  }

  /**
   * Get next position from A* pathfinding
   *
   * @param {number} fromX - Current world X position
   * @param {number} fromY - Current world Y position
   * @param {number} toX - Target world X position
   * @param {number} toY - Target world Y position
   * @param {Object} outPos - Output position {x, y} to fill
   *
   * If path exists: outPos = center of next cell in path
   * If path not ready: outPos = current position, requests calculation
   * If the target cannot be reached: outPos = current position
   */
  static getNextAStarPosition(fromX, fromY, toX, toY, outPos) {
    if (!this._initialized) {
      outPos.x = fromX;
      outPos.y = fromY;
      return;
    }

    const fromCell = this.getCellAt(fromX, fromY);
    const toCell = this.getCellAt(toX, toY);

    if (fromCell < 0 || toCell < 0 || fromCell === toCell) {
      outPos.x = fromX;
      outPos.y = fromY;
      return;
    }

    // Find path slot
    const slotIndex = this._findPathSlot(fromCell, toCell);

    if (slotIndex >= 0) {
      if (this._pendingPathRequests.size !== 0) this._pendingPathRequests.delete(this._makePathRequestKey(fromCell, toCell));
      // Path exists - get next cell; an empty one says the target cannot be reached: stay, and do not ask again
      const nextCell = this._getPathNextCell(slotIndex, fromCell);
      if (nextCell >= 0) {
        this.getCellCenter(nextCell, outPos);
      } else {
        outPos.x = fromX;
        outPos.y = fromY;
      }
      // Refresh LRU on read so actively-used paths are not evicted
      this._touchPathSlot(slotIndex);
      return;
    }

    // Path not ready - return current position and request
    outPos.x = fromX;
    outPos.y = fromY;
    this._requestPath(fromCell, toCell);
  }

  // =========================================================
  // COLD Queries (planning, debug, AI)
  // =========================================================

  /**
   * Get complete A* path between two positions
   *
   * @param {number} fromX - Start world X position
   * @param {number} fromY - Start world Y position
   * @param {number} toX - End world X position
   * @param {number} toY - End world Y position
   * @param {Array} outPath - Array to fill with {x, y} positions
   *
   * If path cached: fills outPath with cell centers
   * If not cached: outPath.length = 0, requests calculation
   */
  static getPathAStar(fromX, fromY, toX, toY, outPath) {
    outPath.length = 0;

    if (!this._initialized) {
      return;
    }

    const fromCell = this.getCellAt(fromX, fromY);
    const toCell = this.getCellAt(toX, toY);

    if (fromCell < 0 || toCell < 0) {
      return;
    }

    if (fromCell === toCell) {
      // Already at destination
      return;
    }

    const slotIndex = this._findPathSlot(fromCell, toCell);

    if (slotIndex >= 0) {
      if (this._pendingPathRequests.size !== 0) this._pendingPathRequests.delete(this._makePathRequestKey(fromCell, toCell));
      // Path exists - copy to outPath
      this._copyPathToArray(slotIndex, outPath);
      // Refresh LRU on read so actively-used paths are not evicted
      this._touchPathSlot(slotIndex);
    } else {
      // Request calculation
      this._requestPath(fromCell, toCell);
    }
  }

  // =========================================================
  // Grid Utilities
  // =========================================================

  /**
   * Get cell ID from world position
   * @param {number} x - World X position
   * @param {number} y - World Y position
   * @returns {number} - Cell ID, or -1 if out of bounds
   */
  static getCellAt(x, y) {
    if (!this._initialized) return -1;

    const cellX = Math.floor(x / this._cellSize);
    const cellY = Math.floor(y / this._cellSize);

    if (cellX < 0 || cellX >= this._gridWidth || cellY < 0 || cellY >= this._gridHeight) {
      return -1;
    }

    return cellY * this._gridWidth + cellX;
  }

  /**
   * Check if a cell is walkable
   * @param {number} cellId - Cell ID
   * @returns {boolean} - True if walkable
   */
  static isCellWalkable(cellId) {
    if (!this._initialized || cellId < 0 || cellId >= this._totalCells) {
      return false;
    }
    return this._walkability[cellId] > 0;
  }

  /**
   * Check if a world position is walkable
   * @param {number} x - World X position
   * @param {number} y - World Y position
   * @returns {boolean} - True if walkable
   */
  static isPositionWalkable(x, y) {
    return this.isCellWalkable(this.getCellAt(x, y));
  }

  /**
   * Get world position of cell center
   * @param {number} cellId - Cell ID
   * @param {Object} outPos - Output position {x, y} to fill
   */
  static getCellCenter(cellId, outPos) {
    if (!this._initialized || cellId < 0 || cellId >= this._totalCells) {
      outPos.x = 0;
      outPos.y = 0;
      return;
    }

    const cellX = cellId % this._gridWidth;
    const cellY = Math.floor(cellId / this._gridWidth);

    outPos.x = (cellX + 0.5) * this._cellSize;
    outPos.y = (cellY + 0.5) * this._cellSize;
  }

  /**
   * Get grid dimensions
   * @returns {Object} - {width, height, cellSize, totalCells}
   */
  static getGridInfo() {
    return {
      width: this._gridWidth,
      height: this._gridHeight,
      cellSize: this._cellSize,
      totalCells: this._totalCells,
    };
  }

  // =========================================================
  // Mutation / Rebuild (NOT hot path - only misc worker)
  // =========================================================

  /** The header's cell size: a float32 among its integers (a Uint32 cut 33.9 px to 33, and the grid fell short of the world). */
  static _headerCellSize(sab) {
    return new Float32Array(sab, 12, 1);
  }

  /**
   * Write header to SAB (called by Scene during setup)
   * @param {SharedArrayBuffer} sab - The SAB to write to
   * @param {Object} config - Navigation config
   * @param {number} gridWidth - Grid width in cells
   * @param {number} gridHeight - Grid height in cells
   */
  static writeHeader(sab, config, gridWidth, gridHeight) {
    const header = new Uint32Array(sab, 0, 8);
    header[0] = 1; // version
    header[1] = gridWidth;
    header[2] = gridHeight;
    this._headerCellSize(sab)[0] = config.cellSize;
    header[4] = gridWidth * gridHeight; // totalCells
    header[5] = config.maxFlowfields;
    header[6] = config.maxPaths;
    header[7] = config.maxPathLength;
  }

  /**
   * Set walkability for a cell (called by misc worker during rebuild)
   * @param {number} cellId - Cell ID
   * @param {number} walkable - 0 = blocked, 1+ = walkable (cost)
   */
  static setWalkability(cellId, walkable) {
    if (this._initialized && cellId >= 0 && cellId < this._totalCells) {
      this._walkability[cellId] = walkable;
    }
  }

  /**
   * Get walkability array reference (for misc worker bulk updates)
   * @returns {Uint8Array} - Walkability array
   */
  static getWalkabilityArray() {
    return this._walkability;
  }

  /**
   * Request misc worker to rebuild walkability from entity indices
   * Can be called from any worker that has NavGrid initialized.
   * When the walkability it builds differs from the current one, this invalidates ALL cached flowfields and paths;
   * the same walkability keeps them (E-347).
   *
   * @param {number[]} entityIndices - Array of entity indices to mark as obstacles
   */
  static updateNavGrid(entityIndices) {
    if (!this._navWorkerPort) {
      console.warn('NavGrid: No misc worker port set, cannot update grid');
      return;
    }

    // Clear pending requests - they'll be re-requested with new version after rebuild
    this._pendingFlowfieldRequests.clear();
    this._pendingPathRequests.clear();

    this._navWorkerPort.postMessage({
      type: 'REBUILD_FROM_INDICES',
      entityIndices,
    });
  }

  /**
   * Invalidate all caches (called after rebuild)
   */
  static invalidate() {
    if (!this._initialized) return;

    // Increment version
    Atomics.add(this._headerView, 0, 1);

    // Clear all flowfield slots
    for (let i = 0; i < this._maxFlowfields; i++) {
      this._clearFlowfieldSlot(i);
    }

    // Clear all path slots, and their index
    for (let i = 0; i < this._maxPaths; i++) {
      this._clearPathSlot(i);
    }
    this._pathIndex.fill(0);
    this._resetPathFree();
  }

  /** E-214: every slot free again, slot 0 first. */
  static _resetPathFree() {
    const free = this._pathFree;
    const n = free.length;
    for (let i = 0; i < n; i++) free[i] = n - 1 - i;
    this._pathFreeCount = n;
    this._pathHand = 0;
  }

  // =========================================================
  // Internal - Flowfield slot management
  // =========================================================

  /**
   * Find flowfield slot for a target cell
   *
   * Flowfield slots use an INTERLEAVED memory layout:
   * [slot0 header][slot0 data][slot1 header][slot1 data]...
   *
   * Each slot = FLOWFIELD_HEADER_SIZE (12 bytes) + totalCells (1 byte per cell)
   *
   * @param {number} targetCell - The destination cell to find flowfield for
   * @returns {number} - Slot index, or -1 if not found
   */
  static _findFlowfieldSlot(targetCell) {
    const slotSize = this._flowfieldSlotSize;
    const u32 = this._u32;
    const baseIndex = this._flowfieldHeadersOffset >> 2;
    const slotStride = slotSize >> 2;

    for (let i = 0; i < this._maxFlowfields; i++) {
      const idx = baseIndex + i * slotStride;
      // E-276: a plain read of the slot's target first, so only a match pays the Atomics.load (navStressScene's logic
      // spent 81 % of this scan on it, over every slot, every lookup). Then, as before: status is the publication
      // gate (Atomics.load gives a happens-before edge with the writer's Atomics.store(READY), so targetCell and the
      // vector data written before it are visible), and the target read again after it is the one that counts.
      if (
        u32[idx] === targetCell &&
        Atomics.load(u32, idx + 2) === FLOWFIELD_STATUS.READY &&
        u32[idx] === targetCell
      ) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Sample flowfield vector at a cell
   *
   * @param {number} slotIndex - Which flowfield slot to sample
   * @param {number} currentCell - The cell to get direction for
   * @param {Object} outVec - Output vector {x, y} to fill with float values
   */
  static _sampleFlowfield(slotIndex, currentCell, outVec) {
    const dataOffset =
      this._flowfieldHeadersOffset + slotIndex * this._flowfieldSlotSize + this._FLOWFIELD_HEADER_SIZE;
    // Data is stored as Int8: 2 bytes per cell (X, Y), normalized to [-127, 127]
    const i8 = this._i8;
    const idx = dataOffset + currentCell * 2;
    // Convert from Int8 [-127, 127] to float [-1, 1]
    outVec.x = i8[idx] / 127;
    outVec.y = i8[idx + 1] / 127;
  }

  /**
   * Update LRU timestamp for flowfield slot (zero-alloc, second granularity).
   * Compare-first so the shared header cache line is only dirtied once per
   * second per slot, no matter how many entities sample it.
   */
  static _touchFlowfieldSlot(slotIndex) {
    const idx = ((this._flowfieldHeadersOffset + slotIndex * this._flowfieldSlotSize) >> 2) + 1;
    const now = this.lruNow();
    if (this._u32[idx] !== now) this._u32[idx] = now;
  }

  /**
   * Clear a flowfield slot
   */
  static _clearFlowfieldSlot(slotIndex) {
    const idx = (this._flowfieldHeadersOffset + slotIndex * this._flowfieldSlotSize) >> 2;
    const u32 = this._u32;
    u32[idx] = 0xffffffff; // targetCell = invalid
    u32[idx + 1] = 0; // lastUsedFrame
    Atomics.store(u32, idx + 2, FLOWFIELD_STATUS.EMPTY);
  }

  /**
   * Request flowfield calculation from misc worker
   *
   * Uses version-aware deduplication plus a short retry timeout to avoid
   * spamming requests while still recovering from stale pending entries.
   *
   * @private
   */
  static _requestFlowfield(targetCell) {
    if (!this._navWorkerPort) {
      console.warn('[NavGrid] _requestFlowfield called but no port set!');
      return;
    }

    // Get current version from SAB header
    const currentVersion = Atomics.load(this._headerView, 0);
    const pendingEntry = this._pendingFlowfieldRequests.get(targetCell);
    if (this._isPendingRequestFresh(pendingEntry, currentVersion)) return;

    // Send new request (either no pending, version changed, or pending went stale)
    this._rememberPendingRequest(this._pendingFlowfieldRequests, targetCell, currentVersion);
    if (this._navRing !== null && pushNavRequest(this._navRing, targetCell | NAV_REQUEST_FLOWFIELD, 0)) return;
    this._navWorkerPort.postMessage({
      type: 'REQUEST_FLOWFIELD',
      targetCell,
    });
  }

  // =========================================================
  // Internal - Path slot management
  // =========================================================

  /**
   * Find path slot for from/to cells
   * NOTE: path slots are interleaved - header offsets MUST use _pathSlotSize
   * stride (header-size stride would land inside other slots' data).
   * @returns {number} - Slot index, or -1 if not found
   */
  static _findPathSlot(fromCell, toCell) {
    // E-212: through the index; the slot's header decides. Status first (Atomics) = publication gate; see
    // _findFlowfieldSlot.
    const u32 = this._u32;
    const index = this._pathIndex;
    const mask = this._pathIndexMask;
    const baseIndex = this._pathHeadersOffset >> 2;
    const slotStride = this._pathSlotSize >> 2;
    let i = this._pathHash(fromCell, toCell);
    for (let probes = 0; probes <= mask; probes++) {
      const entry = index[i];
      if (entry === 0) return -1;
      const idx = baseIndex + (entry - 1) * slotStride;
      if (
        Atomics.load(u32, idx + 4) === PATH_STATUS.READY &&
        u32[idx] === fromCell &&
        u32[idx + 1] === toCell
      ) {
        return entry - 1;
      }
      i = (i + 1) & mask;
    }
    return -1;
  }

  /** E-212: the index's home entry for a (from, to) pair. */
  static _pathHash(fromCell, toCell) {
    let h = Math.imul(fromCell ^ Math.imul(toCell, 0x45d9f3b), 0x9e3779b1);
    h ^= h >>> 15;
    return h & this._pathIndexMask;
  }

  /** E-212 (misc worker): the slot holding (from, to) whatever its status, by the index, or -1. */
  static _indexedPathSlot(fromCell, toCell) {
    const u32 = this._u32;
    const index = this._pathIndex;
    const mask = this._pathIndexMask;
    const baseIndex = this._pathHeadersOffset >> 2;
    const slotStride = this._pathSlotSize >> 2;
    let i = this._pathHash(fromCell, toCell);
    for (let probes = 0; probes <= mask; probes++) {
      const entry = index[i];
      if (entry === 0) return -1;
      const idx = baseIndex + (entry - 1) * slotStride;
      if (u32[idx] === fromCell && u32[idx + 1] === toCell) return entry - 1;
      i = (i + 1) & mask;
    }
    return -1;
  }

  /** E-212 (misc worker): list a slot under (from, to). Each slot has at most one entry. */
  static _pathIndexInsert(fromCell, toCell, slot) {
    const index = this._pathIndex;
    const mask = this._pathIndexMask;
    let i = this._pathHash(fromCell, toCell);
    for (let probes = 0; probes <= mask; probes++) {
      const entry = index[i];
      if (entry === slot + 1) return;
      if (entry === 0) {
        index[i] = slot + 1;
        return;
      }
      i = (i + 1) & mask;
    }
  }

  /**
   * E-212 (misc worker): take a slot's entry out under its old (from, to), and move the entries after it back
   * toward their homes (no tombstones). A reader probing meanwhile may miss an entry for a moment: a miss, never a
   * wrong slot. Every listed slot's header holds the key it was listed under, which gives each entry's home.
   */
  static _pathIndexRemove(fromCell, toCell, slot) {
    const index = this._pathIndex;
    const mask = this._pathIndexMask;
    const u32 = this._u32;
    const baseIndex = this._pathHeadersOffset >> 2;
    const slotStride = this._pathSlotSize >> 2;
    let i = this._pathHash(fromCell, toCell);
    let probes = 0;
    while (index[i] !== slot + 1) {
      if (index[i] === 0 || ++probes > mask) return;
      i = (i + 1) & mask;
    }
    index[i] = 0;
    let j = i;
    for (;;) {
      j = (j + 1) & mask;
      const entry = index[j];
      if (entry === 0) return;
      const idx = baseIndex + (entry - 1) * slotStride;
      const home = this._pathHash(u32[idx], u32[idx + 1]);
      if (((j - home) & mask) >= ((j - i) & mask)) {
        index[i] = entry;
        index[j] = 0;
        i = j;
      }
    }
  }

  /**
   * Get next cell in path after currentCell
   */
  static _getPathNextCell(slotIndex, currentCell) {
    const u32 = this._u32;
    const slotOffset = this._pathHeadersOffset + slotIndex * this._pathSlotSize;
    const headerIdx = slotOffset >> 2;
    const pathLength = u32[headerIdx + 3];

    if (pathLength === 0) return -1;

    const dataIdx = (slotOffset + this._PATH_HEADER_SIZE) >> 2;

    // Find current cell in path and return next
    for (let i = 0; i < pathLength - 1; i++) {
      if (u32[dataIdx + i] === currentCell) {
        return u32[dataIdx + i + 1];
      }
    }

    // If not found in path or at end, return first cell
    return u32[dataIdx];
  }

  /**
   * Copy path to output array
   */
  static _copyPathToArray(slotIndex, outPath) {
    const u32 = this._u32;
    const slotOffset = this._pathHeadersOffset + slotIndex * this._pathSlotSize;
    const pathLength = u32[(slotOffset >> 2) + 3];

    if (pathLength === 0) return;

    const dataIdx = (slotOffset + this._PATH_HEADER_SIZE) >> 2;

    const pos = { x: 0, y: 0 };
    for (let i = 0; i < pathLength; i++) {
      this.getCellCenter(u32[dataIdx + i], pos);
      outPath.push({ x: pos.x, y: pos.y });
    }
  }

  /**
   * Update LRU timestamp for path slot (zero-alloc, second granularity,
   * compare-first to avoid dirtying the shared cache line redundantly)
   */
  static _touchPathSlot(slotIndex) {
    const idx = ((this._pathHeadersOffset + slotIndex * this._pathSlotSize) >> 2) + 2;
    const now = this.lruNow();
    if (this._u32[idx] !== now) this._u32[idx] = now;
  }

  /**
   * Clear a path slot
   */
  static _clearPathSlot(slotIndex) {
    const idx = (this._pathHeadersOffset + slotIndex * this._pathSlotSize) >> 2;
    const u32 = this._u32;
    u32[idx] = 0xffffffff; // fromCell = invalid
    u32[idx + 1] = 0xffffffff; // toCell = invalid
    u32[idx + 2] = 0; // lastUsedFrame
    u32[idx + 3] = 0; // length
    Atomics.store(u32, idx + 4, PATH_STATUS.EMPTY);
  }

  /**
   * Request path calculation from misc worker
   * @private
   */
  static _requestPath(fromCell, toCell) {
    if (!this._navWorkerPort) return;

    const key = this._makePathRequestKey(fromCell, toCell);

    // Get current version from SAB header
    const currentVersion = Atomics.load(this._headerView, 0);
    const pendingEntry = this._pendingPathRequests.get(key);
    if (this._isPendingRequestFresh(pendingEntry, currentVersion)) return;

    // Send new request (either no pending, version changed, or pending went stale)
    this._rememberPendingRequest(this._pendingPathRequests, key, currentVersion);
    if (this._navRing !== null && pushNavRequest(this._navRing, fromCell, toCell)) return;
    this._navWorkerPort.postMessage({
      type: 'REQUEST_PATH',
      fromCell,
      toCell,
    });
  }

  // =========================================================
  // Misc Worker specific methods (for writing results)
  // =========================================================

  /**
   * Find or allocate a flowfield slot (misc worker only)
   *
   * Allocation strategy:
   * 1. If flowfield for targetCell already exists → return that slot
   * 2. If empty slot available → use first empty slot
   * 3. Otherwise → evict least recently used (LRU) slot
   *
   * @param {number} targetCell - Destination cell for the flowfield
   * @returns {number} - Slot index
   */
  static allocateFlowfieldSlot(targetCell) {
    const slotSize = this._flowfieldSlotSize;

    let emptySlot = -1;
    let lruSlot = 0;
    let lruAge = -1;
    const now = this.lruNow();

    const u32 = this._u32;
    const baseIndex = this._flowfieldHeadersOffset >> 2;
    const slotStride = slotSize >> 2;

    for (let i = 0; i < this._maxFlowfields; i++) {
      const idx = baseIndex + i * slotStride;
      const slotTarget = u32[idx];
      const slotLru = u32[idx + 1];
      const slotStatus = u32[idx + 2];

      // Already exists for this target? Reuse the slot.
      if (slotTarget === targetCell) {
        return i;
      }

      // Empty slot? Remember the first one.
      if (slotStatus === FLOWFIELD_STATUS.EMPTY && emptySlot < 0) {
        emptySlot = i;
      }

      // Track LRU (only for non-empty slots): the oldest stamp, by age (N-139)
      const age = (now - slotLru) >>> 0;
      if (slotStatus !== FLOWFIELD_STATUS.EMPTY && age > lruAge) {
        lruAge = age;
        lruSlot = i;
      }
    }

    // Use empty slot if available, otherwise evict LRU
    const slot = emptySlot >= 0 ? emptySlot : lruSlot;

    // Initialize slot header. Status goes through Atomics so readers never
    // see READY while the slot is being repurposed.
    const idx = (this._flowfieldHeadersOffset + slot * slotSize) >> 2;
    Atomics.store(u32, idx + 2, FLOWFIELD_STATUS.COMPUTING);
    u32[idx] = targetCell;
    u32[idx + 1] = this.lruNow();

    return slot;
  }

  /**
   * Write flowfield data and mark as ready (misc worker only)
   *
   * @param {number} slotIndex - Slot to write to
   * @param {Int8Array} vectors - Vector data (2 bytes per cell: X, Y as Int8)
   */
  static writeFlowfieldData(slotIndex, vectors) {
    const slotSize = this._flowfieldSlotSize;
    const dataOffset =
      this._flowfieldHeadersOffset + slotIndex * slotSize + this._FLOWFIELD_HEADER_SIZE;
    const data = new Int8Array(this._sab, dataOffset, this._totalCells * 2);

    // Copy vector data
    data.set(vectors);

    // Publish: Atomics.store(READY) AFTER the data writes gives readers a
    // happens-before edge - they can never see READY with stale vector data.
    const idx = (this._flowfieldHeadersOffset + slotIndex * slotSize) >> 2;
    Atomics.store(this._u32, idx + 2, FLOWFIELD_STATUS.READY);
  }

  /**
   * Find or allocate a path slot (misc worker only)
   * Uses LRU eviction if all slots are full
   * @returns {number} - Slot index
   */
  static allocatePathSlot(fromCell, toCell) {
    const u32 = this._u32;
    const baseIndex = this._pathHeadersOffset >> 2;
    const slotStride = this._pathSlotSize >> 2;

    // Already exists for this path? (E-212: by the index)
    const existing = this._indexedPathSlot(fromCell, toCell);
    if (existing >= 0) return existing;

    // E-214: a slot never given a path since the last invalidate, else the oldest stamp (by age, N-139) of a few
    // slots from a moving hand: an approximate LRU that reads PATH_EVICT_SAMPLE slots, not every one. A slot an agent
    // walks is touched every tick, so it is young wherever the hand finds it. Slots another worker cleared (a save's
    // invalidate) hold stamp 0, the oldest there is.
    let slot = 0;
    if (this._pathFreeCount > 0) {
      slot = this._pathFree[--this._pathFreeCount];
    } else {
      const max = this._maxPaths;
      const sample = max < PATH_EVICT_SAMPLE ? max : PATH_EVICT_SAMPLE;
      const now = this.lruNow();
      let hand = this._pathHand;
      let oldest = -1;
      for (let k = 0; k < sample; k++) {
        const age = (now - u32[baseIndex + hand * slotStride + 2]) >>> 0;
        if (age > oldest) {
          oldest = age;
          slot = hand;
        }
        hand = hand + 1 === max ? 0 : hand + 1;
      }
      this._pathHand = hand;
    }

    // Initialize slot header. Status first (Atomics) so readers never see
    // READY while the slot is being repurposed.
    const idx = baseIndex + slot * slotStride;
    Atomics.store(u32, idx + 4, PATH_STATUS.COMPUTING);
    // E-212: off the index under the pair it held (a cleared slot holds none listed), then on it under the new one.
    this._pathIndexRemove(u32[idx], u32[idx + 1], slot);
    u32[idx] = fromCell;
    u32[idx + 1] = toCell;
    u32[idx + 2] = this.lruNow();
    u32[idx + 3] = 0; // length
    this._pathIndexInsert(fromCell, toCell, slot);

    return slot;
  }

  /**
   * Write path data and mark as ready (misc worker only)
   */
  static writePathData(slotIndex, pathCells, explicitLength = -1) {
    const u32 = this._u32;
    const slotOffset = this._pathHeadersOffset + slotIndex * this._pathSlotSize;
    const headerIdx = slotOffset >> 2;

    // Clamp path length. Also clamp to what the source actually holds: an
    // explicitLength past its end would read undefined, which coerces to 0 and
    // is a real cell id, so it would silently enter the path as a waypoint.
    const sourceLength = explicitLength >= 0 ? explicitLength : pathCells.length;
    const pathLength = Math.max(
      0,
      Math.min(sourceLength, this._maxPathLength, pathCells.length | 0),
    );
    u32[headerIdx + 3] = pathLength;

    // Write path data
    if (pathLength > 0) {
      const dataIdx = (slotOffset + this._PATH_HEADER_SIZE) >> 2;
      for (let i = 0; i < pathLength; i++) {
        u32[dataIdx + i] = pathCells[i];
      }
    }

    // Publish: Atomics.store(READY) after all data writes (see writeFlowfieldData)
    Atomics.store(u32, headerIdx + 4, PATH_STATUS.READY);
  }

  // =========================================================
  // Debug / Visualization methods (for DebugUI)
  // =========================================================

  /**
   * Get list of all cached flowfields for debug display
   * @returns {Array} Array of {slotIndex, targetCell, targetX, targetY, lastUsedFrame}
   */
  static getCachedFlowfieldsList() {
    if (!this._initialized) return [];

    const result = [];
    const slotSize = this._flowfieldSlotSize;

    for (let i = 0; i < this._maxFlowfields; i++) {
      const offset = this._flowfieldHeadersOffset + i * slotSize;
      const view = new Uint32Array(this._sab, offset, 3);
      const status = view[2];

      if (status === FLOWFIELD_STATUS.READY) {
        const targetCell = view[0];
        const lastUsedFrame = view[1];
        const targetX = (targetCell % this._gridWidth) * this._cellSize + this._cellSize / 2;
        const targetY =
          Math.floor(targetCell / this._gridWidth) * this._cellSize + this._cellSize / 2;

        result.push({
          slotIndex: i,
          targetCell,
          targetX: Math.round(targetX),
          targetY: Math.round(targetY),
          lastUsedFrame,
        });
      }
    }

    return result;
  }

  /**
   * Get list of all cached paths for debug display
   * @returns {Array} Array of {slotIndex, fromCell, toCell, fromX, fromY, toX, toY, length, lastUsedFrame}
   */
  static getCachedPathsList() {
    if (!this._initialized) return [];

    const result = [];
    const headerOffset = this._pathHeadersOffset;
    const slotSize = this._pathSlotSize;

    for (let i = 0; i < this._maxPaths; i++) {
      const offset = headerOffset + i * slotSize;
      const view = new Uint32Array(this._sab, offset, 5);
      const status = view[4];

      if (status === PATH_STATUS.READY) {
        const fromCell = view[0];
        const toCell = view[1];
        const lastUsedFrame = view[2];
        const length = view[3];

        const fromX = (fromCell % this._gridWidth) * this._cellSize + this._cellSize / 2;
        const fromY = Math.floor(fromCell / this._gridWidth) * this._cellSize + this._cellSize / 2;
        const toX = (toCell % this._gridWidth) * this._cellSize + this._cellSize / 2;
        const toY = Math.floor(toCell / this._gridWidth) * this._cellSize + this._cellSize / 2;

        result.push({
          slotIndex: i,
          fromCell,
          toCell,
          fromX: Math.round(fromX),
          fromY: Math.round(fromY),
          toX: Math.round(toX),
          toY: Math.round(toY),
          length,
          lastUsedFrame,
        });
      }
    }

    return result;
  }

  /**
   * Get flowfield data for visualization
   * @param {number} slotIndex - Slot index
   * @returns {Object|null} {targetCell, vectors: Int8Array (2 per cell)} or null
   */
  static getFlowfieldForVisualization(slotIndex) {
    if (!this._initialized || slotIndex < 0 || slotIndex >= this._maxFlowfields) return null;

    const slotSize = this._flowfieldSlotSize;
    const headerOffset = this._flowfieldHeadersOffset + slotIndex * slotSize;
    const headerView = new Uint32Array(this._sab, headerOffset, 3);

    if (headerView[2] !== FLOWFIELD_STATUS.READY) return null;

    const dataOffset = headerOffset + this._FLOWFIELD_HEADER_SIZE;

    return {
      targetCell: headerView[0],
      vectors: new Int8Array(this._sab, dataOffset, this._totalCells * 2),
      gridWidth: this._gridWidth,
      gridHeight: this._gridHeight,
      cellSize: this._cellSize,
    };
  }

  /**
   * Get path data for visualization
   * @param {number} slotIndex - Slot index
   * @returns {Array|null} Array of {x, y} world positions or null
   */
  static getPathForVisualization(slotIndex) {
    if (!this._initialized || slotIndex < 0 || slotIndex >= this._maxPaths) return null;

    const slotOffset = this._pathHeadersOffset + slotIndex * this._pathSlotSize;
    const headerView = new Uint32Array(this._sab, slotOffset, 5);

    if (headerView[4] !== PATH_STATUS.READY) return null;

    const pathLength = headerView[3];
    if (pathLength === 0) return [];

    const dataOffset = slotOffset + this._PATH_HEADER_SIZE;
    const pathData = new Uint32Array(this._sab, dataOffset, pathLength);

    const result = [];
    for (let i = 0; i < pathLength; i++) {
      const cell = pathData[i];
      const x = (cell % this._gridWidth) * this._cellSize + this._cellSize / 2;
      const y = Math.floor(cell / this._gridWidth) * this._cellSize + this._cellSize / 2;
      result.push({ x, y });
    }

    return result;
  }
}

// The scene ends: its grid's layout and views go with it (NavGrid.reset first: it closes the nav worker's port).
onSceneResetStatics(NavGrid);
onSceneReset(() => NavGrid.reset());

// Export constants for external use
export { DIRECTION, DIR_TO_VEC };
