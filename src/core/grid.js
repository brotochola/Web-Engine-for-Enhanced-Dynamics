// =============================================================================
// Grid.js - Row-Based Spatial Grid with Deterministic Memory Layout
// =============================================================================
//
// ARCHITECTURE: Pure row-based partitioning with ZERO synchronization
// - Grid: Single buffer, each spatial worker owns specific rows
// - Neighbors: Single buffer, each spatial worker writes neighbors for its entities
// - No double buffering, no Atomics, no locks, no coordination
// - Fixed memory layout like Excel spreadsheet - 100% deterministic
// - Accepts stale data by design (imperceptible, filtered by distance checks)
//
// MEMORY LAYOUT:
// SpatialGridSAB: Fixed cells with [count:Uint8, pad:3, entities[MAX_ENTITIES_PER_CELL]:Uint16]
// NeighborsSAB:   Fixed per-entity with [totalCount:Uint16, neighbors[MAX_NEIGHBORS]:Uint16]
//                 Visual-range neighbors only. Physics contacts come from Box2D.
// WHY NO DOUBLE BUFFERING FOR NEIGHBORS?
// - "Torn reads" only mix current + recent-frame data (never garbage)
// - All neighbor entries are valid entity IDs (deterministic memory)
// - Distance checks filter out-of-range entities anyway
// - Transform.active[] check handles despawned entities
// - Same guarantees as 1-frame latency, simpler implementation
//
// =============================================================================

import { Transform } from '../components/transform.js';
import { Collider } from '../components/collider.js';
import { SPATIAL_DEFAULTS } from '../util/configDefaults.js';
import { entityIdBytes } from '../util/entityIdWidth.js';
import { NeighborAggregates } from './neighborAggregates.js';
import { AREA, touchesBox, touchesCircle } from './gridOverlap.js';
import { onSceneReset, onSceneResetStatics } from '../util/sceneReset.js';

// =============================================================================
// CONSTANTS - Configurable via scene (defaults shown)
// =============================================================================
// These are defaults - actual values come from metadata.maxEntitiesPerCell and metadata.maxNeighbors

const DEFAULT_MAX_NEIGHBORS = SPATIAL_DEFAULTS.maxNeighbors; // Max neighbors per entity (matches configDefaults.js)

/**
 * Grid - Static class for row-based spatial partitioning
 *
 * ROW OWNERSHIP MODEL:
 * - Each worker owns one contiguous range of rows, its edges moved to split the work (E-586, spatialOwnership.js)
 * - Each worker rebuilds its own rows and computes neighbors for entities in those rows
 * - Workers can READ any cell/neighbor but only WRITE to owned data
 * - No synchronization needed - row ownership prevents all races
 *
 * Usage:
 *   // Cell queries
 *   const cellIdx = Grid.getCellIndex(worldX, worldY);
 *   const count = Grid.getCellCount(cellIdx);
 *   const entityId = Grid.getCellEntity(cellIdx, k);
 *
 *   // Neighbor queries (single buffer - always current/recent data)
 *   const neighborCount = Grid.getNeighborCount(entityId);
 *   const neighborId = Grid.getNeighbor(entityId, k);
 *   // dist²: compute yourself from Transform.x/y (SAB stores ids only)
 *
 *   // Shape queries (DX-GRIDQUERY): Box2d.queryAABB's and overlapCircle's form, on the calling thread, waiting for no worker
 *   const n = Grid.queryAABB(x0, y0, x1, y1, out, mask); // out: an Int32Array the caller keeps
 *   const m = Grid.overlapCircle(x, y, radius, out, mask);
 */
export class Grid {
  // ===== GRID METADATA =====
  static cellSize = 0;
  static invCellSize = 0; // 1/cellSize for fast division
  static gridWidth = 0; // Number of columns
  static gridHeight = 0; // Number of rows
  static totalCells = 0;
  static maxEntitiesPerCell = SPATIAL_DEFAULTS.maxEntitiesPerCell; // Configured from scene
  static maxNeighbors = SPATIAL_DEFAULTS.maxNeighbors; // Configured from scene
  static rowsPerBlock = SPATIAL_DEFAULTS.rowsPerBlock; // The granularity of the spatial workers' ranges' edges

  // Computed from maxEntitiesPerCell (set during initialize)
  static cellByteSize = 0; // Bytes per cell
  static _cellIdStride = 0;
  static _headerIds = 2;
  /** Bytes per entity id in the cells (the scene's id width). */
  static _idBytes = 2;
  static neighborStride = 0; // Elements per entity in neighbor arrays

  // ===== SPATIAL GRID DATA (Single Buffer - Row Ownership) =====
  // Layout per cell: [count:Uint8, pad:3bytes, entities[mec]:Uint16]
  static _gridBuffer = null; // SharedArrayBuffer
  static _gridCounts = null; // Uint8Array view - count at byte 0 of each cell
  static _gridEntities = null; // Uint16Array view - entities starting at byte 4

  // ===== NEIGHBOR DATA (Single Buffer - Row Ownership) =====
  // Layout per entity: [totalCount:Uint16, neighbors[MAX_NEIGHBORS]:Uint16]
  // Uses Uint16 since max entities = 65535 (fits in 16 bits)
  static _neighborBuffer = null; // SharedArrayBuffer
  static _neighborData = null; // Uint16Array view
  // SST-21: the spatial workers build a list for every entity with a visualRange (Collider.visualRange > 0), and with
  // walls (lighting.walls) for a light that casts on an entity without one; the rows of the others stay clear.

  // ===== CELL SLEEPING STATE (Single Buffer - Written by misc_worker) =====
  // Layout: One Uint8 per cell (0 = awake, 1 = sleeping)
  // A cell is sleeping if ALL entities in it are either sleeping or static
  // Written by misc_worker, read by all workers for optimization
  static _cellSleepingBuffer = null; // SharedArrayBuffer
  static _cellSleepingData = null; // Uint8Array view

  // E-04: the per-cell version buffer is GONE.
  //
  // It was declared here as "incremented when a cell's count/hash changes so spatial
  // workers can reuse neighbor lists only when every searched cell is unchanged",
  // allocated in sceneSharedBuffers.js, plumbed through sceneWorkerBootstrap and
  // abstractWorker, bound to a Uint32Array view here - and then never written or read
  // by anything, anywhere in the repository.
  //
  // The mechanism it described is real but was implemented differently: neighbour
  // reuse is gated by the Verlet skin (`_canReuseNeighbors`, a distance test) plus an
  // age cap, and spatialWorker.js:554-558 says so explicitly - "Cell-version
  // dependency hash is unused (skin + age already gate reuse)". The buffer is the
  // leftover of the first design.
  //
  // Removed rather than left as documentation because a version buffer that exists
  // and is never maintained is worse than one that does not: any future reader
  // checking `cellVersionData` to decide whether a cell changed would read a buffer
  // of zeros forever.
  //
  // No performance claim. It is `totalCells * 4` bytes of never-touched memory.

  // Internal stride for neighbor arrays (computed as 1 + maxNeighbors during initialize)
  // Layout: [totalCount, neighbor0, neighbor1, ...]
  static _stride = 1 + DEFAULT_MAX_NEIGHBORS;

  // =============================================================================
  // INITIALIZATION
  // =============================================================================

  /**
   * Initialize Grid with SharedArrayBuffers and metadata
   * Called once per worker during initialization
   *
   * @param {Object} buffers - SharedArrayBuffers:
   *   - gridBuffer: Spatial grid cells
   *   - neighborBuffer: Neighbor indices per entity
   *   - cellSleepingBuffer: Cell sleeping state (optional)
   * @param {Object} metadata - Grid configuration
   */
  static initialize(buffers, metadata) {
    // Store metadata - read from scene configuration
    Grid.cellSize = metadata.cellSize || 128;
    Grid.invCellSize = 1 / Grid.cellSize;
    Grid.gridWidth = metadata.gridWidth || metadata.gridCols || 0;
    Grid.gridHeight = metadata.gridHeight || metadata.gridRows || 0;
    Grid.totalCells = Grid.gridWidth * Grid.gridHeight;

    // Configure spatial limits from scene (0 is valid for maxNeighbors — disable lists)
    Grid.maxNeighbors = metadata.maxNeighbors ?? SPATIAL_DEFAULTS.maxNeighbors;
    Grid.maxEntitiesPerCell = metadata.maxEntitiesPerCell ?? SPATIAL_DEFAULTS.maxEntitiesPerCell;
    Grid.rowsPerBlock = metadata.rowsPerBlock ?? SPATIAL_DEFAULTS.rowsPerBlock;

    const idBytes = metadata.entityIdBytes || entityIdBytes();
    Grid._idBytes = idBytes;
    // Compute derived values: 4-byte header + entity ids
    Grid.cellByteSize = 4 + Grid.maxEntitiesPerCell * idBytes;
    Grid._cellIdStride = Grid.cellByteSize / idBytes;
    Grid._headerIds = 4 / idBytes;
    // Stride = 1 (totalCount) + maxNeighbors
    Grid.neighborStride = 1 + Grid.maxNeighbors;
    Grid._stride = Grid.neighborStride;

    // ===== SPATIAL GRID (Single Buffer) =====
    if (buffers.gridBuffer) {
      Grid._gridBuffer = buffers.gridBuffer;
      // gridByte is the grid region's offset when the buffer is the spatial publish memory (E-78).
      const gridByte = metadata.gridByte | 0;
      const gridBytes = gridByte ? Grid.totalCells * Grid.cellByteSize : buffers.gridBuffer.byteLength;
      Grid._gridCounts = new Uint8Array(buffers.gridBuffer, gridByte, gridBytes);
      Grid._gridEntities = new (idBytes === 4 ? Uint32Array : Uint16Array)(buffers.gridBuffer, gridByte, gridBytes / idBytes);
    }

    // ===== NEIGHBOR DATA (Single Buffer) =====
    // Uses Uint16 since max entities = 65535 (fits in 16 bits)
    if (buffers.neighborBuffer) {
      Grid._neighborBuffer = buffers.neighborBuffer;
      const neighborByte = metadata.neighborByte | 0;
      Grid._neighborData = new (idBytes === 4 ? Uint32Array : Uint16Array)(
        buffers.neighborBuffer,
        neighborByte,
      );
    }
    // E-199: the neighbour aggregates the publish writes beside the rows, when a type asks for them.
    NeighborAggregates._bind(buffers.neighborBuffer || null, metadata.aggregates || null);

    // ===== CELL SLEEPING STATE (Single Buffer) =====
    if (buffers.cellSleepingBuffer) {
      Grid._cellSleepingBuffer = buffers.cellSleepingBuffer;
      Grid._cellSleepingData = new Uint8Array(buffers.cellSleepingBuffer);
      // Initialize all cells as awake (0)
      Grid._cellSleepingData.fill(0);
    }
  }

  /**
   * Reset Grid state (called when unloading a scene to prevent memory leaks)
   * Clears buffer references so old SharedArrayBuffers can be GC'd
   */
  static reset() {
    Grid._gridBuffer = null;
    Grid._gridCounts = null;
    Grid._gridEntities = null;
    Grid._neighborBuffer = null;
    Grid._neighborData = null;
    Grid._cellSleepingBuffer = null;
    Grid._cellSleepingData = null;
    Grid._idBytes = 2;
    NeighborAggregates._reset();
  }

  // =============================================================================
  // CELL ACCESS (Read from Single Grid Buffer)
  // =============================================================================

  /**
   * Get cell index from world position
   * @param {number} x - World X position
   * @param {number} y - World Y position
   * @returns {number} Cell index, or -1 if out of bounds
   */
  static getCellIndex(x, y) {
    // Before the truncation, which takes a point up to a cell left of or above the world (and NaN) to row or column 0.
    if (!(x >= 0 && y >= 0)) return -1;
    const col = (x * Grid.invCellSize) | 0;
    const row = (y * Grid.invCellSize) | 0;

    if (col >= Grid.gridWidth || row >= Grid.gridHeight) return -1;
    return row * Grid.gridWidth + col;
  }

  /**
   * Get cell coordinates from cell index
   * @param {number} cellIndex - Cell index
   * @returns {Object} {col, row}
   */
  static getCellCoords(cellIndex) {
    return {
      col: cellIndex % Grid.gridWidth,
      row: (cellIndex / Grid.gridWidth) | 0,
    };
  }

  /**
   * Get number of entities in a cell
   * @param {number} cellIndex - Cell index
   * @returns {number} Entity count (0-maxEntitiesPerCell)
   */
  static getCellCount(cellIndex) {
    if (!Grid._gridCounts || cellIndex < 0 || cellIndex >= Grid.totalCells) return 0;
    const byteOffset = cellIndex * Grid.cellByteSize;
    return Grid._gridCounts[byteOffset];
  }

  /**
   * Get entity ID at position k in a cell
   * @param {number} cellIndex - Cell index
   * @param {number} k - Position in cell (0 to count-1)
   * @returns {number} Entity ID
   */
  static getCellEntity(cellIndex, k) {
    if (!Grid._gridEntities) return 0;
    // Entity array starts at byte 4 of each cell (Uint16 index +2 after count/pad)
    return Grid._gridEntities[Grid.getCellBase(cellIndex) + k];
  }

  /**
   * Get base byte offset for a cell
   * @param {number} cellIndex - Cell index
   * @returns {number} Byte offset into grid buffer
   */
  static getCellByteOffset(cellIndex) {
    return cellIndex * Grid.cellByteSize;
  }

  /**
   * Get base Uint16 index for cell entities (into Grid._gridEntities).
   * Skips the 4-byte [count + pad] header.
   * @param {number} cellIndex - Cell index
   * @returns {number} Base Uint16 index into gridEntities
   */
  static getCellBase(cellIndex) {
    return cellIndex * Grid._cellIdStride + Grid._headerIds;
  }

  // =============================================================================
  // CELL WRITE (Only to Owned Rows)
  // =============================================================================

  /**
   * Add an entity to a cell
   * IMPORTANT: Only call for cells you own
   * @param {number} cellIndex - Cell index
   * @param {number} entityId - Entity ID to add
   * @returns {boolean} True if added, false if cell is full
   */
  static addEntityToCell(cellIndex, entityId) {
    if (!Grid._gridCounts || !Grid._gridEntities) return false;

    const byteOffset = cellIndex * Grid.cellByteSize;
    const count = Grid._gridCounts[byteOffset];

    if (count >= Grid.maxEntitiesPerCell) return false;

    Grid._gridEntities[Grid.getCellBase(cellIndex) + count] = entityId;
    Grid._gridCounts[byteOffset] = count + 1;

    return true;
  }

  // =============================================================================
  // NEIGHBOR DATA ACCESS (Single Buffer - Direct Read/Write)
  // =============================================================================

  /**
   * Get the neighbor data array (single buffer, always current)
   * Use Grid.neighborData in performance-critical loops
   */
  static get neighborData() {
    return Grid._neighborData;
  }

  /**
   * Get total neighbor count for an entity (all neighbors within visual range)
   * @param {number} entityId - Entity index
   * @returns {number} Total number of neighbors
   */
  static getNeighborCount(entityId) {
    const nd = Grid._neighborData;
    return nd === null ? 0 : nd[entityId * Grid._stride];
  }

  /**
   * Get neighbor entity ID at index k (visual-range list).
   * @param {number} entityId - Entity index
   * @param {number} k - Neighbor index (0 to count-1)
   * @returns {number} Neighbor entity ID
   */
  static getNeighbor(entityId, k) {
    const nd = Grid._neighborData;
    return nd === null ? 0 : nd[entityId * Grid._stride + 1 + k];
  }

  /**
   * Get offset into neighbor array for an entity
   * @param {number} entityId - Entity index
   * @returns {number} Offset into arrays
   */
  static getNeighborOffset(entityId) {
    return entityId * Grid._stride;
  }

  /**
   * Get all neighbors of an entity as a typed array view (zero-allocation)
   * Returns a Uint16Array subarray pointing directly into the neighbor buffer
   * @param {number} idx - Entity index
   * @returns {Uint16Array} View of valid neighbor entity IDs (zero-GC subarray)
   */
  static getNeighborsOfEntityId(idx) {
    if (!Grid._neighborData) return new Uint16Array(0);
    const offset = idx * Grid._stride;
    const count = Grid._neighborData[offset];
    return Grid._neighborData.subarray(offset + 1, offset + 1 + count);
  }

  // =============================================================================
  // NEIGHBOR DATA WRITE (Only for Entities You Own)
  // =============================================================================

  /**
   * Set total neighbor count for an entity
   * IMPORTANT: Only call for entities in cells you own
   * @param {number} entityId - Entity index
   * @param {number} count - Total number of neighbors
   */
  static setNeighborCount(entityId, count) {
    if (!Grid._neighborData) return;
    const offset = entityId * Grid._stride;
    Grid._neighborData[offset] = count;
  }

  /**
   * A slot's neighbours: none, in its list and in its aggregates. For a spawn: until the spatial worker has searched
   * for the new entity, the slot holds what its last one saw.
   * @param {number} entityId
   */
  static _clearNeighbors(entityId) {
    if (Grid._neighborData) Grid._neighborData[entityId * Grid._stride] = 0;
    const A = NeighborAggregates;
    if (A.separationCount.length !== 0) A.separationCount[entityId] = 0;
    if (A.cohesionCount.length !== 0) A.cohesionCount[entityId] = 0;
    if (A.nearestCount.length !== 0) A.nearestCount[entityId] = 0;
  }

  /**
   * Set neighbor data at index k
   * @param {number} entityId - Entity index
   * @param {number} k - Neighbor index
   * @param {number} neighborId - Neighbor entity ID
   */
  static setNeighbor(entityId, k, neighborId) {
    if (!Grid._neighborData) return;
    const idx = entityId * Grid._stride + 1 + k;
    Grid._neighborData[idx] = neighborId;
  }

  // =============================================================================
  // SPATIAL QUERIES (DX-GRIDQUERY)
  // =============================================================================

  /** Each entity's stamp of the last query that tested it: one listed in several cells is tested once a query. */
  static _queryStamp = new Uint32Array(0);
  static _queryGen = 0;

  /**
   * The entities whose shape touches the box (x0, y0)..(x1, y1), each once, into `out`: Box2d.queryAABB's form, answered
   * here on the calling thread from the spatial grid (one or two frames behind physics), waiting for no worker. A collider
   * is tested by its shape (Box2D's overlap with a box: its skin, a compound body's pieces, a chain's segments); an entity
   * without an active collider by its position. Box2d.queryAABB lists the bodies whose bounding boxes touch the box, a few
   * more. Nothing is allocated.
   * @param {number} x0 a corner (either order)
   * @param {number} y0
   * @param {number} x1 the opposite corner
   * @param {number} y1
   * @param {Int32Array} out the entity ids, as many as fit
   * @param {number} [mask=0xffffffff] the collision layers it sees (Ray's mask: bit `collisionLayer`; 0 sees none)
   * @param {number} [category=1] the query's own layers (Box2D's categoryBits, Ray's category): an active collider is
   *   listed only when its collisionMask takes one of them (N-689)
   * @returns {number} how many entities touch the box (it may exceed out.length)
   */
  static queryAABB(x0, y0, x1, y1, out, mask = 0xffffffff, category = 1) {
    const area = AREA;
    area[0] = x0 < x1 ? x0 : x1;
    area[1] = y0 < y1 ? y0 : y1;
    area[2] = x0 < x1 ? x1 : x0;
    area[3] = y0 < y1 ? y1 : y0;
    return Grid._queryBox(out, mask | 0, category | 0);
  }

  /**
   * The entities whose shape touches the circle, each once, into `out`: Box2d.overlapCircle's form, answered here as
   * queryAABB is. A collider is tested by its shape, an entity without an active collider by its position.
   * @param {number} x the centre
   * @param {number} y
   * @param {number} radius
   * @param {Int32Array} out the entity ids, as many as fit
   * @param {number} [mask=0xffffffff] the collision layers it sees (0 sees none)
   * @param {number} [category=1] the query's own layers, as queryAABB's
   * @returns {number} how many entities touch the circle (it may exceed out.length)
   */
  static overlapCircle(x, y, radius, out, mask = 0xffffffff, category = 1) {
    const area = AREA;
    area[0] = x;
    area[1] = y;
    area[2] = radius;
    return Grid._queryCircle(out, mask | 0, category | 0);
  }

  /** The stamp for a new query, the stamps grown to the entities. */
  static _beginQuery() {
    const need = Transform.active.length;
    if (Grid._queryStamp.length < need) Grid._queryStamp = new Uint32Array(need);
    let gen = (Grid._queryGen + 1) >>> 0;
    if (gen === 0) {
      Grid._queryStamp.fill(0);
      gen = 1;
    }
    Grid._queryGen = gen;
    return gen;
  }

  /** queryAABB's walk over the cells of the box in AREA (held to the grid: a body outside the world is in its border cells). */
  static _queryBox(out, mask, category) {
    if (Grid._gridCounts === null || !Transform.active) return 0;
    const inv = Grid.invCellSize;
    const lastCol = Grid.gridWidth - 1;
    const lastRow = Grid.gridHeight - 1;
    let col0 = Math.floor(AREA[0] * inv);
    let row0 = Math.floor(AREA[1] * inv);
    let col1 = Math.floor(AREA[2] * inv);
    let row1 = Math.floor(AREA[3] * inv);
    col0 = col0 > 0 ? (col0 < lastCol ? col0 : lastCol) : 0;
    row0 = row0 > 0 ? (row0 < lastRow ? row0 : lastRow) : 0;
    col1 = col1 > 0 ? (col1 < lastCol ? col1 : lastCol) : 0;
    row1 = row1 > 0 ? (row1 < lastRow ? row1 : lastRow) : 0;
    const gen = Grid._beginQuery();
    const stamp = Grid._queryStamp;
    const counts = Grid._gridCounts;
    const ids = Grid._gridEntities;
    const cellBytes = Grid.cellByteSize;
    const idStride = Grid._cellIdStride;
    const headerIds = Grid._headerIds;
    const cols = Grid.gridWidth;
    const active = Transform.active;
    const layer = Collider.collisionLayer;
    const colliderOn = Collider.active;
    const targetMask = Collider.collisionMask;
    const room = out.length;
    let found = 0;
    for (let row = row0; row <= row1; row++) {
      for (let col = col0; col <= col1; col++) {
        const cell = row * cols + col;
        const count = counts[cell * cellBytes];
        const base = cell * idStride + headerIds;
        for (let k = 0; k < count; k++) {
          const e = ids[base + k];
          if (stamp[e] === gen) continue;
          stamp[e] = gen;
          if (!active[e] || !((1 << (layer[e] & 31)) & mask)) continue;
          if (!touchesBox(e)) continue;
          // N-689: a collider takes the query's category, as Box2D's do (one without is tested by its position only).
          if (colliderOn[e] && !(targetMask[e] & category)) continue;
          if (found < room) out[found] = e;
          found++;
        }
      }
    }
    return found;
  }

  /** overlapCircle's walk over the cells of the circle's box, as _queryBox's. */
  static _queryCircle(out, mask, category) {
    if (Grid._gridCounts === null || !Transform.active) return 0;
    const inv = Grid.invCellSize;
    const lastCol = Grid.gridWidth - 1;
    const lastRow = Grid.gridHeight - 1;
    const radius = AREA[2];
    let col0 = Math.floor((AREA[0] - radius) * inv);
    let row0 = Math.floor((AREA[1] - radius) * inv);
    let col1 = Math.floor((AREA[0] + radius) * inv);
    let row1 = Math.floor((AREA[1] + radius) * inv);
    col0 = col0 > 0 ? (col0 < lastCol ? col0 : lastCol) : 0;
    row0 = row0 > 0 ? (row0 < lastRow ? row0 : lastRow) : 0;
    col1 = col1 > 0 ? (col1 < lastCol ? col1 : lastCol) : 0;
    row1 = row1 > 0 ? (row1 < lastRow ? row1 : lastRow) : 0;
    const gen = Grid._beginQuery();
    const stamp = Grid._queryStamp;
    const counts = Grid._gridCounts;
    const ids = Grid._gridEntities;
    const cellBytes = Grid.cellByteSize;
    const idStride = Grid._cellIdStride;
    const headerIds = Grid._headerIds;
    const cols = Grid.gridWidth;
    const active = Transform.active;
    const layer = Collider.collisionLayer;
    const colliderOn = Collider.active;
    const targetMask = Collider.collisionMask;
    const room = out.length;
    let found = 0;
    for (let row = row0; row <= row1; row++) {
      for (let col = col0; col <= col1; col++) {
        const cell = row * cols + col;
        const count = counts[cell * cellBytes];
        const base = cell * idStride + headerIds;
        for (let k = 0; k < count; k++) {
          const e = ids[base + k];
          if (stamp[e] === gen) continue;
          stamp[e] = gen;
          if (!active[e] || !((1 << (layer[e] & 31)) & mask)) continue;
          if (!touchesCircle(e)) continue;
          // N-689: a collider takes the query's category, as Box2D's do (one without is tested by its position only).
          if (colliderOn[e] && !(targetMask[e] & category)) continue;
          if (found < room) out[found] = e;
          found++;
        }
      }
    }
    return found;
  }

  // =============================================================================
  // CELL SLEEPING STATE ACCESS (Written by misc_worker, Read by all workers)
  // =============================================================================

  /**
   * Get the cell sleeping state array (direct access for performance)
   * Use Grid.cellSleepingData in performance-critical loops
   * @returns {Uint8Array|null} Cell sleeping state array (0=awake, 1=sleeping)
   */
  static get cellSleepingData() {
    return Grid._cellSleepingData;
  }

  /**
   * Get sleeping state of a cell
   * @param {number} cellIndex - Cell index
   * @returns {number} 0 = awake, 1 = sleeping, 0 if buffer not initialized
   */
  static getCellSleeping(cellIndex) {
    if (!Grid._cellSleepingData || cellIndex < 0 || cellIndex >= Grid.totalCells) return 0;
    return Grid._cellSleepingData[cellIndex];
  }

  /**
   * Set sleeping state of a cell
   * IMPORTANT: Only misc_worker should write to this buffer
   * @param {number} cellIndex - Cell index
   * @param {number} sleeping - 0 = awake, 1 = sleeping
   */
  static setCellSleeping(cellIndex, sleeping) {
    if (!Grid._cellSleepingData || cellIndex < 0 || cellIndex >= Grid.totalCells) return;
    Grid._cellSleepingData[cellIndex] = sleeping ? 1 : 0;
  }

  /**
   * Get statistics about cell sleeping states
   * Useful for debugging and monitoring from Chrome DevTools
   * @returns {Object} Statistics object with counts and percentages
   */
  static getCellSleepingStats() {
    if (!Grid._cellSleepingData || Grid.totalCells === 0) {
      return {
        totalCells: 0,
        sleepingCells: 0,
        awakeCells: 0,
        sleepingPercentage: 0,
        awakePercentage: 0,
      };
    }

    let sleepingCount = 0;
    const totalCells = Grid.totalCells;

    // Count sleeping cells (value === 1)
    for (let i = 0; i < totalCells; i++) {
      if (Grid._cellSleepingData[i] === 1) {
        sleepingCount++;
      }
    }

    const awakeCount = totalCells - sleepingCount;
    const sleepingPercentage = totalCells > 0 ? (sleepingCount / totalCells) * 100 : 0;
    const awakePercentage = totalCells > 0 ? (awakeCount / totalCells) * 100 : 0;

    return {
      totalCells,
      sleepingCells: sleepingCount,
      awakeCells: awakeCount,
      sleepingPercentage: sleepingPercentage.toFixed(2),
      awakePercentage: awakePercentage.toFixed(2),
    };
  }

  /**
   * Get the count of sleeping cells (quick access for console)
   * @returns {number} Number of sleeping cells
   */
  static getSleepingCellCount() {
    if (!Grid._cellSleepingData || Grid.totalCells === 0) return 0;

    let count = 0;
    for (let i = 0; i < Grid.totalCells; i++) {
      if (Grid._cellSleepingData[i] === 1) count++;
    }
    return count;
  }
}

// The scene ends: its grid's views and its size go with it (Grid.reset first: its views, and the neighbour sums').
onSceneResetStatics(Grid);
onSceneReset(() => Grid.reset());
