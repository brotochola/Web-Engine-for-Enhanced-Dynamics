/**
 * Run a real engine worker in Node for kernels.
 *
 * The worker module is imported as-is: it constructs its own instance with
 * `new XWorker(self)` like in the browser, so kernels call the shipped methods
 * on an object built by the shipped constructor and `initialize()`. Nothing is
 * copied out of the worker; the kernel only feeds SABs and calls methods.
 *
 * The init payload is synthetic but goes through the real path
 * (`handleMessage({ msg: 'init' })` → initializeCommonBuffers → initialize).
 * Fields the kernel does not set are absent, so the instance can have fewer
 * properties than in a full scene; kernels that measure named access on
 * `this` say so in their report.
 *
 * No node: module here: the replay (spatialReplay.mjs) loads it natively in d8 as well as in Node.
 */
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { entityIdBytes, EntityIdArray } from '../../src/util/entityIdWidth.js';
import { createSpatialPublishMemory } from '../../src/util/spatialPublishMemory.js';

const posted = [];

function installSelf() {
  if (globalThis.self && globalThis.self.__weedHarness) return globalThis.self;
  const self = {
    __weedHarness: true,
    postMessage: (m) => {
      posted.push(m);
    },
    addEventListener() {},
    removeEventListener() {},
    onmessage: null,
    location: { origin: '' },
  };
  globalThis.self = self;
  return self;
}

/** Silence worker console chatter while `fn` runs (init logs a lot). */
export async function quietly(fn) {
  const saved = { log: console.log, info: console.info, debug: console.debug };
  console.log = console.info = console.debug = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, saved);
  }
}

/**
 * Import `src/workers/<file>` and return the instance it put on `self`.
 * @param {string} file e.g. 'spatialWorker.js'
 * @param {string} selfKey e.g. 'spatialWorker'
 */
export async function loadWorker(file, selfKey) {
  const self = installSelf();
  // A relative specifier in a variable: resolved against this module in Node and d8, and left alone by a bundler.
  const specifier = `../../src/workers/${file}`;
  await quietly(() => import(specifier));
  const worker = self[selfKey];
  if (!worker) throw new Error(`${file} did not set self.${selfKey}`);
  return worker;
}

/**
 * A copy of a loaded worker for one test, so a stub put on it does not outlive the test (loadWorker hands out one
 * instance). The renderer's subsystems (N-256: the objects that hold their worker in `worker`) are copied with it, each
 * pointing at the copy, so a stub on the copy reaches them too.
 * @param {object} shared what loadWorker returned
 */
export function cloneWorker(shared) {
  const copy = Object.assign(Object.create(Object.getPrototypeOf(shared)), shared);
  for (const key of Object.keys(shared)) {
    const sub = shared[key];
    if (sub && typeof sub === 'object' && sub.worker === shared) {
      copy[key] = Object.assign(Object.create(Object.getPrototypeOf(sub)), sub, { worker: copy });
    }
  }
  return copy;
}

/** Core component SABs for `n` entities (the ones every worker binds). */
export function coreComponentData(n) {
  const out = {};
  for (const C of [Transform, RigidBody, Collider, SpriteRenderer]) {
    out[C.name] = new SharedArrayBuffer(C.getBufferSize(n));
  }
  return out;
}

/**
 * Spatial grid buffers + metadata, sized like sceneSharedBuffers does.
 * @param {{ worldWidth: number, worldHeight: number, cellSize: number, maxEntitiesPerCell: number, maxNeighbors: number, rowsPerBlock?: number }} cfg
 * @param {number} n entity count
 */
export function spatialBuffers(cfg, n) {
  const idBytes = entityIdBytes();
  const gridCols = Math.ceil(cfg.worldWidth / cfg.cellSize);
  const gridRows = Math.ceil(cfg.worldHeight / cfg.cellSize);
  const totalCells = gridCols * gridRows;
  const cellByteSize = 4 + cfg.maxEntitiesPerCell * idBytes;
  const buffers = {
    gridBuffer: new SharedArrayBuffer(totalCells * cellByteSize),
    cellSleepingBuffer: new SharedArrayBuffer(totalCells),
    entityPosData: new SharedArrayBuffer(n * 16),
    neighborData: new SharedArrayBuffer(n * (1 + cfg.maxNeighbors) * idBytes),
  };
  const gridMetadata = {
    cellSize: cfg.cellSize,
    invCellSize: 1 / cfg.cellSize,
    gridCols,
    gridRows,
    totalCells,
    maxEntitiesPerCell: cfg.maxEntitiesPerCell,
    maxNeighbors: cfg.maxNeighbors,
    rowsPerBlock: cfg.rowsPerBlock ?? 1,
    entityIdBytes: idBytes,
  };
  return { buffers, gridMetadata };
}

/**
 * Point spatialBuffers' poses, rows and grid at the spatial publish memory `mem`, and give gridMetadata its regions'
 * offsets, as the scene hands them to a spatial worker (its neighbour search runs only there).
 */
export function bindPublishMemory(buffers, gridMetadata, mem) {
  buffers.entityPosData = mem.buffer;
  buffers.neighborData = mem.buffer;
  if (mem.gridByte) buffers.gridBuffer = mem.buffer;
  Object.assign(gridMetadata, {
    posByte: mem.posByte,
    rangeByte: mem.rangeByte,
    neighborByte: mem.neighborByte,
    candByte: mem.candByte,
    listByte: mem.listByte,
    listStride: mem.listStride,
    syncByte: mem.syncByte | 0,
    gridByte: mem.gridByte | 0,
    markerByte: mem.markerByte | 0,
    markerStride: mem.markerStride | 0,
    truncatedByte: mem.truncatedByte | 0,
    truncatedStride: mem.truncatedStride | 0,
    rebuildByte: mem.rebuildByte | 0,
    rebuildStride: mem.rebuildStride | 0,
    orderByte: mem.orderByte | 0,
    orderStride: mem.orderStride | 0,
    patternByte: mem.patternByte | 0,
    patternBytes: mem.patternBytes | 0,
    colliderScanByte: mem.colliderScanByte | 0,
    colliderScanStride: mem.colliderScanStride | 0,
    // E-199: the neighbour aggregates' spec and regions, when the memory was laid out with them.
    aggregates: mem.aggregates || null,
  });
}

/** spatialBuffers on the spatial publish memory for `workers` spatial workers (pass `mem.memory` to their init). */
export function spatialPublishBuffers(cfg, n, workers = 1) {
  const { buffers, gridMetadata } = spatialBuffers(cfg, n);
  const mem = createSpatialPublishMemory(n, cfg.maxNeighbors, workers, {
    totalCells: gridMetadata.totalCells,
    cellByteSize: 4 + cfg.maxEntitiesPerCell * gridMetadata.entityIdBytes,
  });
  bindPublishMemory(buffers, gridMetadata, mem);
  return { buffers, gridMetadata, mem };
}

/**
 * Send the real `init` message. `extra` goes on the payload root
 * (workerIndex, totalSpatialWorkers, …).
 */
export async function initWorker(worker, { config, globalEntityCount, buffers, gridMetadata = null, extra = {} }) {
  const data = {
    msg: 'init',
    pageOrigin: '',
    config: { seed: 123456, canvasWidth: 1280, canvasHeight: 720, debug: {}, ...config },
    globalEntityCount,
    buffers,
    gridMetadata,
    registeredClasses: [],
    componentPools: {},
    frameRateStride: 16,
    frameRateIndex: 0,
    ...extra,
  };
  await quietly(() => worker.handleMessage({ data }));
  return data;
}

/**
 * Pose columns (Transform.x/y/rotC/rotS, RigidBody.vx/vy/angularVelocity) are
 * bound from the Box2D heap on `box2dReady` in the engine. Kernels without a
 * physics worker bind plain Float32Arrays of the same element kind.
 */
export function bindPoseColumns(n) {
  for (const k of ['x', 'y', 'rotC', 'rotS']) {
    if (!(Transform[k] instanceof Float32Array) || Transform[k].length < n) Transform[k] = new Float32Array(n);
  }
  for (const k of ['vx', 'vy', 'angularVelocity']) {
    if (!(RigidBody[k] instanceof Float32Array) || RigidBody[k].length < n) RigidBody[k] = new Float32Array(n);
  }
}

/**
 * The emit's part of a render-queue memory spec for `n` entities (createRenderQueueMemory's emit argument): every scene's
 * memory has it, since the emit runs only in its kernel. Pass the memory to emitSpriteBuffers to bind SpriteRenderer there.
 */
export function emitSpec(n, more = {}) {
  // DX-ONEPATH decision 2: room for the texture tables of any test atlas (wasmMemoryMap.js emitTextureTablesLayout).
  return { entities: n, spriteBytes: SpriteRenderer.getBufferSize(n), casterBytes: 0, decorationBytes: 0, textureBytes: 1 << 20, ...more };
}

/** The componentData and componentDataByte entries that bind SpriteRenderer at the emit's block of memory `m`. */
export function emitSpriteBuffers(m) {
  return { componentData: { SpriteRenderer: m.buffer }, componentDataByte: { SpriteRenderer: m.layout.emit.spriteRendererByte } };
}

/** A custom layer's collector as pre-render makes one (its pose stash included), of `n` rows. */
export function customLayerCollector(n, ySort = false) {
  return {
    y: new Float32Array(n), type: new Uint8Array(n), index: new Int32Array(n),
    stashX: new Float32Array(n), stashY: new Float32Array(n), stashRotC: new Float32Array(n), stashRotS: new Float32Array(n),
    stashZ: new Float32Array(n),
    count: 0, maxItems: n, ySort, _overflowWarned: false,
  };
}

/** Who is alive, written by hand: what a spatial worker reads of its LivingList (src/core/livingList.js). */
export class HandList {
  constructor(capacity) {
    this.ids = new (EntityIdArray())(1 + capacity);
    this.made = 1;
  }

  look() {
    return this;
  }

  /** @param {ArrayLike<number>} living their indices, going up */
  set(living) {
    this.ids[0] = living.length;
    this.ids.set(living, 1);
    this.made++;
  }
}

export function postedMessages() {
  return posted;
}
