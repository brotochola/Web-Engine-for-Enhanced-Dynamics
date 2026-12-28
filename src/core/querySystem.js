/**
 * QuerySystem: which entities have these components, by the bits of their types' components (up to 64, a BigInt).
 *
 *   const allLights = Query.query([LightEmitter]);                // every slot of a type with it, alive or not
 *   const activeLights = Query.queryActiveEntities([LightEmitter]); // the living ones
 *
 * Each thread answers for itself: a query's living entities are a LivingList of the types that have its components
 * (livingList.js). Box2d.queryAABB is fixtures; Query.query is ECS.
 */

import { collectComponents } from '../util/utils.js';
import { debugWorkerLog } from '../util/debugLog.js';
import { Transform } from '../components/transform.js';
import { GameObject } from './gameObject.js';
import { EntityIdArray } from '../util/entityIdWidth.js';
import { livingOfTypes } from './livingList.js';

// =============================================================================
// CONSTANTS
// =============================================================================

/** Maximum entity types (fits in BigUint64 bitmask) */
export const MAX_ENTITY_TYPES = 64;

/** Maximum components (fits in BigUint64 bitmask) */
export const MAX_COMPONENTS = 64;
/** The query mask bit of a component without an id in this scene. */
const ABSENT_COMPONENT_BIT = 1n << BigInt(MAX_COMPONENTS);

/** Maximum entities (fits in Uint16) */
export const MAX_ENTITIES = 65535;

/** What a query of a component no type of the scene has finds. */
const EMPTY_QUERY_RESULT = new Uint16Array(0);
/** Result buffers query() takes in turn. */
const QUERY_BUFFER_POOL_SIZE = 4;

// E-265: query masks by the classes themselves, for a classes array the identity cache has not seen (a literal written
// in a tick, `Query.queryActiveEntities([SpriteRenderer])`, is a new array every call): one Map level per class, in
// the order given, the mask under MASK_LEAF at the end. No ids array, sort or string key per call (spawnStorm's logic
// built all three every call). Only arrays, and only masks whose classes all had an id (one registered later is
// looked up again).
const MASK_LEAF = Symbol('queryMask');

function maskFromTrie(trie, componentClasses) {
  if (!Array.isArray(componentClasses)) return undefined;
  let node = trie;
  const n = componentClasses.length;
  for (let k = 0; k < n; k++) {
    node = node.get(componentClasses[k]);
    if (node === undefined) return undefined;
  }
  return node.get(MASK_LEAF);
}

function maskIntoTrie(trie, componentClasses, mask) {
  if (!Array.isArray(componentClasses)) return;
  let node = trie;
  const n = componentClasses.length;
  for (let k = 0; k < n; k++) {
    const C = componentClasses[k];
    let next = node.get(C);
    if (next === undefined) {
      next = new Map();
      node.set(C, next);
    }
    node = next;
  }
  node.set(MASK_LEAF, mask);
}

/**
 * The entity type indices a type mask selects, lowest first: the order a walk of its bits visits
 * them. Computed once per mask; the walks below read this list, because walking the BigInt
 * itself allocated a BigInt per step (E-104: 199 KB/s in each Predator logic worker).
 */
function typeIndicesOf(typeMask) {
  const out = [];
  let m = typeMask;
  for (let i = 0; m !== 0n; i++, m >>= 1n) {
    if ((m & 1n) !== 0n) out.push(i);
  }
  return Int32Array.from(out);
}

function getQueryComponentNames(componentClasses) {
  return componentClasses.map((ComponentClass) => ComponentClass?.name || 'unknown').join(', ');
}

// =============================================================================
// QUERYSYSTEM CLASS
// =============================================================================

export class QuerySystem {
  constructor() {
    /**
     * Entity type metadata (populated during buildQueries)
     * Array of { entityType, className, entityClass, componentMask, startIndex, endIndex, poolSize }
     */
    this.entityMetadata = [];

    /** queryMask (BigInt) → its type indices (Int32Array), for the walks (E-104). */
    this.queryToTypeIndices = new Map();

    /** The queries queryActiveEntities() takes: the engine's components and the scene's static queries. { name, queryMask } */
    this.precomputedQueries = [];
    /** Their living entities as this thread lists them, by queryMask; null until one is asked. @type {Map<bigint, LivingList|null>} */
    this._declaredLists = new Map();
    /** And those of the queries only queryActiveEntitiesSlow() took. */
    this._otherLists = new Map();

    /**
     * Cache for queryMask generation to avoid repeated BigInt allocations
     * Map: componentIds string (sorted, comma-joined) → queryMask (BigInt)
     */
    this.queryMaskCache = new Map();

    /**
     * Identity cache: stable componentClasses array → queryMask.
     * Hot callers hoist the array (`this._querySpriteRenderer`); skip ids/sort/join after first hit.
     * ponytail: do not mutate the array after the first query — WeakMap would go stale. Rebuild a new array instead.
     */
    this.queryMaskByClasses = new WeakMap();
    /** E-265: masks by the classes themselves (maskFromTrie), for arrays the identity cache has not seen. */
    this.queryMaskByTrie = new Map();

    /**
     * Reusable buffers for query() results, taken in turn (QUERY_BUFFER_POOL_SIZE: a few queries in one tick keep their
     * results). Made once entityMetadata is known (buildQueries, fromSerialized). A result is a temporary view: consume
     * it at once, do not store it.
     */
    this._queryResultBuffers = [];
    this._queryResultBufferIndex = 0;
    /** Component classes already warned about (no componentId, or one past MAX_COMPONENTS): once each. */
    this._warnedComponents = new Set();
  }

  /**
   * N-303 CR-26: a worker's QuerySystem, from the page's serialize(): the same class the page runs.
   * @param {Object} queryData - serialize()'s output
   * @returns {QuerySystem}
   */
  static fromSerialized(queryData) {
    const system = new QuerySystem();
    system.entityMetadata = queryData.metadata.map((m) => ({ ...m, componentMask: BigInt(m.componentMask) }));
    for (const { name, queryMask } of queryData.precomputedQueries) system._declare(name, BigInt(queryMask));
    system._makeResultBuffers(system.entityMetadata.reduce((sum, m) => sum + m.poolSize, 0));
    return system;
  }

  /** The result buffers, each `totalEntities` long. @private */
  _makeResultBuffers(totalEntities) {
    this._queryResultBuffers = [];
    for (let i = 0; i < QUERY_BUFFER_POOL_SIZE; i++) this._queryResultBuffers.push(new (EntityIdArray())(totalEntities));
    this._queryResultBufferIndex = 0;
  }

  /** The next result buffer in turn, or null before they are made. @private */
  _nextResultBuffer() {
    const buffers = this._queryResultBuffers;
    if (buffers.length === 0) return null;
    const buffer = buffers[this._queryResultBufferIndex];
    this._queryResultBufferIndex = (this._queryResultBufferIndex + 1) % buffers.length;
    return buffer;
  }

  /** One warning per component class. @private */
  _warnComponent(ComponentClass, text) {
    if (this._warnedComponents.has(ComponentClass)) return;
    this._warnedComponents.add(ComponentClass);
    console.warn(text);
  }

  /**
   * Build metadata from registered classes and compute component masks
   * @param {Array} registeredClasses - Array of {class, count, startIndex, entityType}
   */
  buildQueries(registeredClasses) {
    debugWorkerLog('[QuerySystem] Building queries with bitmask optimization...');

    // Store metadata for each entity class with componentMask
    this.entityMetadata = registeredClasses.map(
      ({ class: EntityClass, count, startIndex, entityType }) => {
        // Collect all components including Transform
        const components = Array.from(collectComponents(EntityClass, GameObject, Transform));

        // Compute componentMask (BigInt bitmask)
        let componentMask = 0n;
        for (const ComponentClass of components) {
          const componentId = ComponentClass.componentId;
          // Check for null, undefined, or non-number
          if (componentId == null || typeof componentId !== 'number') {
            console.warn(
              `[QuerySystem] Component ${ComponentClass.name} has no componentId assigned (got: ${componentId})`
            );
            continue;
          }
          if (componentId >= MAX_COMPONENTS) {
            console.error(
              `[QuerySystem] Component ${ComponentClass.name} has componentId ${componentId} >= MAX_COMPONENTS (${MAX_COMPONENTS})`
            );
            continue;
          }
          componentMask |= 1n << BigInt(componentId);
        }

        return {
          entityType,
          className: EntityClass.name,
          entityClass: EntityClass,
          components,
          componentMask,
          startIndex,
          endIndex: startIndex + count,
          poolSize: count,
        };
      }
    );

    // Validate entity type count
    if (this.entityMetadata.length > MAX_ENTITY_TYPES) {
      console.error(
        `[QuerySystem] Too many entity types: ${this.entityMetadata.length} > MAX_ENTITY_TYPES (${MAX_ENTITY_TYPES})`
      );
    }

    // The reusable result buffers (max size = total entities)
    const totalEntities = this.entityMetadata.reduce((sum, meta) => sum + meta.poolSize, 0);
    this._makeResultBuffers(totalEntities);

    this._logStatistics();
  }

  /**
   * The queries queryActiveEntities() takes in this scene: the engine components', and the scene's own.
   * Call this after buildQueries().
   *
   * @param {Object} componentClasses - Map of component names to classes
   * @param {Array<Function[]>} [sceneQueries] the scene class's static queries
   */
  definePrecomputedQueries(componentClasses, sceneQueries = []) {
    const {
      Transform,
      RigidBody,
      Collider,
      SpriteRenderer,
      AdobeAnimComponent,
      LpcAnimComponent,
      LightEmitter,
      ShadowCaster,
      FlashComponent,
      LightOccluder,
      CameraInOutListener,
      CollisionListener,
      Grab,
    } = componentClasses;

    // Define single-component queries
    const singleComponentQueries = [
      { name: 'Transform', components: [Transform] },
      { name: 'RigidBody', components: [RigidBody] },
      { name: 'Collider', components: [Collider] },
      { name: 'SpriteRenderer', components: [SpriteRenderer] },
      { name: 'AdobeAnimComponent', components: [AdobeAnimComponent] },
      { name: 'LpcAnimComponent', components: [LpcAnimComponent] },
      { name: 'LightEmitter', components: [LightEmitter] },
      { name: 'ShadowCaster', components: [ShadowCaster] },
      { name: 'FlashComponent', components: [FlashComponent] },
      { name: 'LightOccluder', components: [LightOccluder] },
      { name: 'CameraInOutListener', components: [CameraInOutListener] },
      { name: 'CollisionListener', components: [CollisionListener] },
      { name: 'Grab', components: [Grab] },
    ].filter((q) =>
      q.components.every((c) => c !== undefined && typeof c.componentId === 'number')
    );

    // Define common multi-component queries
    const multiComponentQueries = [
      { name: 'RigidBody+Collider', components: [RigidBody, Collider] },
      { name: 'LightEmitter+ShadowCaster', components: [LightEmitter, ShadowCaster] },
      { name: 'LightEmitter+FlashComponent', components: [LightEmitter, FlashComponent] },
      { name: 'SpriteRenderer+RigidBody', components: [SpriteRenderer, RigidBody] },
    ].filter((q) =>
      q.components.every((c) => c !== undefined && typeof c.componentId === 'number')
    );

    const customQueries = sceneQueries
      .filter((components) => Array.isArray(components) && components.length > 0)
      .map((components) => ({
        name: components.map((ComponentClass) => ComponentClass?.name || 'unknown').join('+'),
        components,
      }))
      .filter((q) =>
        q.components.every((c) => c !== undefined && typeof c.componentId === 'number')
      );

    const allQueries = [...singleComponentQueries, ...multiComponentQueries, ...customQueries];

    this.precomputedQueries = [];
    this._declaredLists.clear();
    for (const { name, components } of allQueries) this._declare(name, this._generateQueryMask(components));

    debugWorkerLog(`[QuerySystem] ${this.precomputedQueries.length} declared queries:`);
    for (const { name, queryMask } of this.precomputedQueries) {
      const types = Array.from(this._typeIndicesForQuery(queryMask), (i) => this.entityMetadata[i].className);
      debugWorkerLog(`  - ${name}: matches [${types.join(', ')}]`);
    }
  }

  /** @private */
  _declare(name, queryMask) {
    if (this._declaredLists.has(queryMask)) return;
    this._declaredLists.set(queryMask, null);
    this.precomputedQueries.push({ name, queryMask });
  }

  /**
   * Generate queryMask (BigInt bitmask) from component classes
   * Uses caching to avoid repeated BigInt allocations in hot paths
   * @param {Array} componentClasses - Array of component classes
   * @returns {BigInt} - Bitmask representing the component combination
   */
  _generateQueryMask(componentClasses) {
    const identityHit = this.queryMaskByClasses.get(componentClasses);
    if (identityHit !== undefined) return identityHit;
    const trieHit = maskFromTrie(this.queryMaskByTrie, componentClasses);
    if (trieHit !== undefined) return trieHit;

    // Extract and validate component IDs (cheap number operations). A component without one is in no entity type of this
    // scene: it takes the bit past every id, so the query finds nothing (left out, it found every entity with the rest).
    const ids = [];
    let allKnown = true;
    for (const ComponentClass of componentClasses) {
      const componentId = ComponentClass.componentId;
      if (componentId == null || typeof componentId !== 'number') {
        this._warnComponent(
          ComponentClass,
          `[QuerySystem] Component ${ComponentClass?.name || 'unknown'} has no componentId (got: ${componentId}). Was it registered?`
        );
        ids.push(MAX_COMPONENTS);
        allKnown = false;
        continue;
      }
      if (componentId >= MAX_COMPONENTS) {
        this._warnComponent(
          ComponentClass,
          `[QuerySystem] Component ${ComponentClass.name} has componentId ${componentId} >= MAX_COMPONENTS (${MAX_COMPONENTS})`
        );
        ids.push(MAX_COMPONENTS);
        allKnown = false;
        continue;
      }
      ids.push(componentId);
    }

    // Generate cache key from sorted IDs (string ops are cheaper than BigInt)
    ids.sort((a, b) => a - b);
    const cacheKey = ids.join(',');

    // Check cache first
    const cached = this.queryMaskCache.get(cacheKey);
    if (cached !== undefined) {
      this.queryMaskByClasses.set(componentClasses, cached);
      if (allKnown) maskIntoTrie(this.queryMaskByTrie, componentClasses, cached);
      return cached;
    }

    // Compute mask (expensive BigInt operations - only done once per unique query)
    let mask = 0n;
    for (const id of ids) {
      mask |= 1n << BigInt(id);
    }

    // Cache and return
    this.queryMaskCache.set(cacheKey, mask);
    this.queryMaskByClasses.set(componentClasses, mask);
    if (allKnown) maskIntoTrie(this.queryMaskByTrie, componentClasses, mask);
    return mask;
  }

  /**
   * Compute typeMask (which entity types have all required components)
   * @param {BigInt} queryMask - Component bitmask
   * @returns {BigInt} - Entity type bitmask
   */
  _computeTypeMask(queryMask) {
    let typeMask = 0n;

    for (let i = 0; i < this.entityMetadata.length; i++) {
      const meta = this.entityMetadata[i];
      // Check if entity type has ALL required components
      if ((meta.componentMask & queryMask) === queryMask) {
        typeMask |= 1n << BigInt(i);
      }
    }

    return typeMask;
  }

  /**
   * Query for ALL entities with specified components (regardless of active state)
   * Returns cached static result - component composition never changes at runtime
   *
   * @param {Array} componentClasses - Array of component classes
   * @returns {Uint16Array} - Entity indices (may be shared, do not modify)
   */
  query(componentClasses) {
    const queryMask = this._generateQueryMask(componentClasses);

    // Check local cache
    // Build result from matching entity type ranges
    return this._buildQueryResult(this._typeIndicesForQuery(queryMask));
  }

  /** The type indices of a query mask, computed once (E-104). @private */
  _typeIndicesForQuery(queryMask) {
    let typeIndices = this.queryToTypeIndices.get(queryMask);
    if (typeIndices === undefined) {
      typeIndices = typeIndicesOf(this._computeTypeMask(queryMask));
      this.queryToTypeIndices.set(queryMask, typeIndices);
    }
    return typeIndices;
  }

  /**
   * Build query result array from typeMask
   * Uses reusable buffer to avoid GC pressure. Result is a temporary view - consume immediately, do not store.
   * @private
   */
  _buildQueryResult(typeIndices) {
    const buffer = this._nextResultBuffer();
    if (!buffer) return EMPTY_QUERY_RESULT;

    let writeIndex = 0;

    for (let t = 0; t < typeIndices.length; t++) {
      const meta = this.entityMetadata[typeIndices[t]];

      for (let i = meta.startIndex; i < meta.endIndex; i++) {
        buffer[writeIndex++] = i;
      }
    }

    return buffer.subarray(0, writeIndex);
  }

  /**
   * The living entities with these components, as this thread lists them in this frame.
   * Takes the queries a scene declared (definePrecomputedQueries); queryActiveEntitiesSlow() takes any.
   *
   * @param {Array} componentClasses - Array of component classes
   * @returns {Uint16Array|Uint32Array} their indices, going up (do not modify): another object when the list changed
   */
  queryActiveEntities(componentClasses) {
    const queryMask = this._generateQueryMask(componentClasses);
    const living = this._declaredLists.get(queryMask);
    if (living !== undefined) return (living ?? this._listOf(queryMask, this._declaredLists)).look().view;
    // A component no entity type of this scene has (_generateQueryMask's bit past every id): it finds nothing, as query().
    if (queryMask >= ABSENT_COMPONENT_BIT) return EMPTY_QUERY_RESULT;

    throw new Error(
      `[QuerySystem] queryActiveEntities([${getQueryComponentNames(componentClasses)}]) is not precomputed. ` +
      `Declare it as a scene query or call queryActiveEntitiesSlow() explicitly.`
    );
  }

  /** This thread's frame in which it last made the list of a declared query. -1 if that query is not declared. */
  queryPublishedFrame(componentClasses) {
    const queryMask = this._generateQueryMask(componentClasses);
    const living = this._declaredLists.get(queryMask);
    return living === undefined ? -1 : (living ?? this._listOf(queryMask, this._declaredLists)).look().madeIn;
  }

  /**
   * queryActiveEntities() of any components, declared or not.
   *
   * @param {Array} componentClasses - Array of component classes
   * @returns {Uint16Array|Uint32Array} their indices, going up (do not modify)
   */
  queryActiveEntitiesSlow(componentClasses) {
    const queryMask = this._generateQueryMask(componentClasses);
    const lists = this._declaredLists.has(queryMask) ? this._declaredLists : this._otherLists;
    return (lists.get(queryMask) ?? this._listOf(queryMask, lists)).look().view;
  }

  /** The list of a query asked for the first time on this thread, into `lists`. @private */
  _listOf(queryMask, lists) {
    const types = new Set(Array.from(this._typeIndicesForQuery(queryMask), (i) => this.entityMetadata[i].entityType));
    const living = livingOfTypes((type) => types.has(type.entityType));
    lists.set(queryMask, living);
    return living;
  }

  /**
   * Serialize for sending to workers via postMessage
   */
  serialize() {
    return {
      metadata: this.entityMetadata.map((meta) => ({
        entityType: meta.entityType,
        className: meta.className,
        componentMask: meta.componentMask.toString(), // BigInt → string for serialization
        startIndex: meta.startIndex,
        endIndex: meta.endIndex,
        poolSize: meta.poolSize,
      })),
      precomputedQueries: this.precomputedQueries.map(({ name, queryMask }) => ({ name, queryMask: queryMask.toString() })),
    };
  }

  /**
   * Log statistics about entity metadata
   * @private
   */
  _logStatistics() {
    const totalEntities = this.entityMetadata.reduce((sum, meta) => sum + meta.poolSize, 0);
    debugWorkerLog(
      `[QuerySystem] Built metadata for ${this.entityMetadata.length} entity types (${totalEntities} total entities)`
    );

    for (const meta of this.entityMetadata) {
      const componentNames = meta.components.map((c) => c.name).join(', ');
      debugWorkerLog(
        `  - ${meta.className}: [${componentNames}] (mask: 0x${meta.componentMask.toString(16)})`
      );
    }
  }

  /** How many queries queryActiveEntities() takes. */
  getPrecomputedQueryCount() {
    return this.precomputedQueries.length;
  }
}
