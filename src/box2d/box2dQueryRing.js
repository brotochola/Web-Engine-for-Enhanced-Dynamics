// ESM facade over box2dQueryRingImpl.js (DX-QUERYHOOK): the logic side of the queries answered a frame later through
// the entity's onPhysicsQuery hook. Box2d.queryAABBNextFrame and the rest (src/core/box2d.js, liquidFun.js) queue here;
// the logic worker posts its frame's requests (postQueryRingFrame) and calls the hooks (takeQueryRingAnswers).
import './box2dQueryRingImpl.js';
import { Transform } from '../components/transform.js';
import { onSceneReset } from '../util/sceneReset.js';

const R = globalThis.Box2dQueryRing;

export const QUERY_KIND = Object.freeze({
  AABB: R.KIND_AABB,
  OVERLAP_CIRCLE: R.KIND_OVERLAP_CIRCLE,
  RAY_CLOSEST: R.KIND_RAY_CLOSEST,
  RAY_ALL: R.KIND_RAY_ALL,
  PARTICLE_AABB: R.KIND_PARTICLE_AABB,
  PARTICLE_RAY: R.KIND_PARTICLE_RAY,
});

export const createQueryRingSab = R.createQueryRingSab;
export const queryRingBytes = R.queryRingBytes;
export const QUERY_RING_AUTO_CAPACITY = R.AUTO_REQUEST_CAP;
export const QUERY_RING_HITS_PER_REQUEST = R.HITS_PER_REQUEST;

/** By entity type: 1 when its class defines onPhysicsQuery (the logic worker fills it as it registers the types). */
export const queryHookByType = new Uint8Array(256);

const DEFAULT_CATEGORY = 1;
const DEFAULT_MASK = 0xffffffff | 0;

/**
 * The hits an answer hands its hook: this worker's, reused by every answer (read them during the call). `index`: the
 * entity (Box2D) or the particle (LiquidFun) of each hit; `fraction`, `x`, `y`: where each ray hit.
 */
let hits = { index: new Int32Array(0), fraction: new Float32Array(0), x: new Float32Array(0), y: new Float32Array(0) };

/** Logic: bind this worker's ring (null: unbind), and size its `hits` to the most one answer can hold. */
export function bindQueryRingSab(sab, workerIndex) {
  R.bindQueryRingSab(sab, workerIndex);
  const cap = sab ? R.queryRingHitCapacity() : 0;
  if (hits.index.length !== cap) {
    hits = { index: new Int32Array(cap), fraction: new Float32Array(cap), x: new Float32Array(cap), y: new Float32Array(cap) };
  }
}

export const isQueryRingBound = R.isQueryRingBound;

/** This worker's hits, as onPhysicsQuery gets them. */
export function queryRingHits() {
  return hits;
}

/**
 * Queue a request of `kind` for entity `entityIndex`'s onPhysicsQuery(requestId, count, hits), the frame after.
 * `apiName`, `asyncName`: the public call and the promise form the page uses instead, for the errors.
 * @returns {boolean} false when the request could not be queued this frame (the ring full or physics behind: warned once)
 */
export function requestNextFrame(apiName, asyncName, kind, entityIndex, requestId, a, b, c, d, filter) {
  if (typeof window !== 'undefined') {
    throw new Error(
      `${apiName} answers through an entity's onPhysicsQuery on a logic worker; the page has no entity to call back. ` +
        `Use ${asyncName} here.`,
    );
  }
  const e = entityIndex | 0;
  if (!(e >= 0 && e < Transform.active.length) || queryHookByType[Transform.entityType[e]] !== 1) {
    throw new Error(
      `${apiName}: entity ${entityIndex} is not an entity whose class defines onPhysicsQuery(requestId, count, hits), ` +
        'the hook its answer comes to.',
    );
  }
  const categoryBits = filter && filter.categoryBits != null ? filter.categoryBits | 0 : DEFAULT_CATEGORY;
  const maskBits = filter && filter.maskBits != null ? filter.maskBits | 0 : DEFAULT_MASK;
  return R.requestNextFrame(kind, e, Transform.life[e] | 0, requestId | 0, categoryBits, maskBits, a, b, c, d);
}

/** Logic, when its frame's work is out: the frame's requests go to physics. */
export const postQueryRingFrame = R.postFrame;

/** Logic: whether answers wait for this worker. */
export const queryRingHasAnswers = R.hasAnswers;

/** Logic, before its ticks: each answer's hits into `hits`, then `onAnswer.call(thisArg, entity, life, requestId, count)`. */
export function takeQueryRingAnswers(onAnswer, thisArg) {
  return R.takeAnswers(hits, onAnswer, thisArg);
}

onSceneReset(() => {
  bindQueryRingSab(null, -1);
  queryHookByType.fill(0);
});
