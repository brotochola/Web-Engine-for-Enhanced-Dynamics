self.postMessage({
  msg: 'log',
  message: 'js loaded',
  when: Date.now(),
});
// logic_worker.js - Calculates game logic using GameObject pattern
// Runs GameObject.tick / AI; steering writes RigidBody accel fields for Box2D

// Import engine dependencies
import { GameObject, bindLogicWorkerRef, childOrphaned, relinkRestoredChild, emptyInstanceTable, noteNetworkSpawns } from '../core/gameObject.js';
import { debugWorkerLog } from '../util/debugLog.js';
import { reportWorkerError } from '../util/errorReport.js';
import { Messages, MESSAGE_HOLD_FRAMES, MESSAGE_STAMP_PENDING } from '../core/messages.js';
import { DecorationPool } from '../core/decorationPool.js';
import { AdobeAnimRegistry } from '../core/adobeAnimRegistry.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { CLIP_TIMING_WORDS, lpcNextEventUnit } from '../core/animationClips.js';
import {
  drainMessages,
  pushMessage,
  MESSAGE_HDR_NUMBERS,
  MESSAGE_KIND_NUMBER,
  MESSAGE_KIND_TWEEN_END,
} from '../util/messageRing.js';
import {
  clearStaticHookTables,
  createStaticHookTables,
  definesHook,
  definesMethodBelow,
  resolveStaticHooks,
} from '../core/entityHooks.js';
import { Joint } from '../core/joint.js';
import { FSM } from '../core/fsm.js';
import { noteEntityType, typeBitsOf } from '../core/entityTypes.js';
import { Mouse } from '../core/mouse.js';
import {
  Transform,
  LINK_ORPHAN_CAP,
  LINK_ORPHAN_HEAD,
  LINK_ORPHAN_TAIL,
  LINK_LIVES_ENDED,
  LINK_COMPOSE_SEQ,
  LINK_FRAME_CLAIM,
} from '../components/transform.js';
import { Collider } from '../components/collider.js';
import { ChildLinks } from '../core/childLinks.js';
import { NET_ROLE } from '../core/network/netStateLayout.js';
import { Network } from '../core/network/network.js';
import {
  COMPOSE_LATE,
  beginCompose,
  beginLogicFrame,
  claimBitOf,
  endCompose,
  endLogicFrame,
} from '../core/logicFrameClaim.js';
import { SpriteRenderer } from '../components/spriteRenderer.js';
import { RigidBody } from '../components/rigidBody.js';
import { DirectionalSprite, NO_DIRECTION } from '../components/directionalSprite.js';
import { FACING_FROM, FACING_MIN_SPEED } from '../core/facingColumns.js';
import { Camera } from '../core/camera.js';
import { Tween } from '../core/tween.js';
import { GpuParticleFollow } from '../core/gpuParticleFollow.js';
import { Time } from '../core/timeScale.js';
import { applyChains, applyFixtures, applyMeshes, applyTweens } from '../core/save/worldBufferSave.js';
import { EntityRestorePlan, rowRestore } from '../core/save/entitySaveSnapshot.js';
import { spawnPinsByIndex } from '../core/save/spawnPins.js';

import { CameraInOutListener, noteScreenVisibility } from '../components/cameraInOutListener.js';
import { CollisionListener } from '../components/collisionListener.js';
import { JointBreakListener } from '../components/jointBreakListener.js';

import { SpriteSheetRegistry } from '../core/spriteSheetRegistry.js';
import { clockNow, clockUnits } from '../util/animationClock.js';

import { AbstractWorker } from './abstractWorker.js';
import {
  classLogicWorker,
  logicBlockRange,
  logicWorkerThatShouldTick,
  resolveForceProcessOnLogicWorker,
  tickBucketPhase,
  fillTickBucket,
} from '../util/logicOwner.js';

import { LOGIC_STATS, createMultiWorkerStatsWriter } from '../util/workersUtils.js';
import { Ray } from '../core/ray.js';
import { connectRayKernel, loadRayKernel } from '../core/rayClient.js';
import { connectChildKernel, loadChildComposeKernel } from '../core/childComposeClient.js';
import { loadCaptureMarksKernel } from '../util/captureMarksClient.js';
import { loadFacingScanKernel, writeFacingScanTable } from '../core/facingScanClient.js';
import { END_SCAN_TABLE, EVENT_SCAN_TABLE, SCAN_CHUNK } from '../core/logicScanLayout.js';
import { loadAnimScanKernel, writeAnimScanTable, writeEventScanTable } from '../core/animScanClient.js';
import { loadScreenScanKernel, screenSeenView, writeScreenScanTable } from '../core/screenScanClient.js';
import { Box2d } from '../core/box2d.js';
import {
  bindQueryRingSab, postQueryRingFrame, queryHookByType, queryRingHasAnswers, queryRingHits, takeQueryRingAnswers,
} from '../box2d/box2dQueryRing.js';
import { IMPACT_FLOATS, bindImpactRing } from '../util/impactRing.js';
import {
  LIST_UPDATE_DESPAWN, bindListUpdateRing, listUpdateRecordOffset, listUpdatesPending, listUpdatesRead,
  markListUpdatesRead, pushListUpdates,
} from '../util/listUpdateRing.js';
import { bindNavRequestRing } from '../util/navRequestRing.js';
import { NavGrid } from '../core/navGrid.js';
import { EntityIdArray, entityIdNone, unpackPair } from '../util/entityIdWidth.js';
import {
  bindContactRing,
  drainContactRing,
  initialContactCursor,
  BOX2D_CONTACT_KIND,
} from '../box2d/box2dContactRing.js';
import {
  bindContactHitRing,
  drainContactHitRing,
  initialContactHitCursor,
} from '../box2d/box2dContactHitRing.js';
import {
  bindJointBreakRing,
  drainJointBreakRing,
  initialJointBreakCursor,
} from '../box2d/box2dJointBreakRing.js';
import { bindBodySyncBuffers, openBodyDirtyBatch, flushBodyDirtyBatch } from '../box2d/box2dBodySync.js';
import { mergeSortedIntoActiveList, removeSortedFromActiveList } from '../util/gameObjectActiveState.js';
import {
  SPAWN_CMD_KIND,
  drainSpawnCommands,
  isSpawnCommandRingBound,
} from '../util/spawnCommandRing.js';
import { collectInstanceFields, applyInstanceFields } from '../core/save/instanceFields.js';
import { GpuParticles } from '../core/gpuParticles.js';
import { gpuLogicWriterSlot } from '../util/gpuParticleLayout.js';
import { auditFields, poseWritesAfterCapture } from '../core/debug/devChecks.js';
import { STAMP_INPUT, STAMP_LOGIC } from '../util/latencyStamp.js';
import { TIME_ORIGIN } from '../util/frameClock.js';
import { poseTimeOf } from '../util/poseSlots.js';
import {
  bindCapture,
  bindCaptureChildren,
  bindCaptureLocals,
  bindCaptureStatics,
  captureSources,
  setCapturePaused,
  setCaptureRanges,
  bindCaptureKernel,
  wholeCaptures,
  writeCapture,
} from '../util/logicCapture.js';
import { staticBlocks, staticSceneryGen } from '../core/staticScenery.js';
import { enqueueFrameMark } from '../box2d/box2dCommandRing.js';
import { addWaitMs, noteWaitEnd } from '../util/waitMeter.js';

/** DX-GUARDS E2: the instance devChecks audits for a class. */
const firstActiveInstance = (EntityClass) => EntityClass.getFirstActiveInstance();

/** This worker's instance of the entity at `index`, made if it has none (hot reload: the fields put back). */
/** E-125: a spawn batch's sort keys, entityIndex * span + its position (_processSpawnSoA). */
function fillSpawnKeys(keys, idx, n, span) {
  for (let i = 0; i < n; i++) keys[i] = idx[i] * span + i;
}

/**
 * E-125: the sorted keys' spawns into sorted / sortedClass, alive ones only and each index once (_processSpawnSoA);
 * returns how many.
 */
function gatherSortedSpawns(keys, idx, classes, n, span, sorted, sortedClass, transformActive) {
  let m = 0;
  for (let i = 0; i < n; i++) {
    const key = keys[i];
    const src = (key - Math.floor(key / span) * span) | 0;
    const entityIndex = idx[src];
    if (transformActive[entityIndex] !== 1) continue;
    if (m > 0 && sorted[m - 1] === entityIndex) continue;
    sorted[m] = entityIndex;
    sortedClass[m] = classes[src];
    m++;
  }
  return m;
}

/** The end of the run of one class from runStart in sortedClass (mergeSpawnRuns). */
function classRunEnd(sortedClass, runStart, m) {
  const EntityClass = sortedClass[runStart];
  let runEnd = runStart + 1;
  while (runEnd < m && sortedClass[runEnd] === EntityClass) runEnd++;
  return runEnd;
}

/** Each class's run of the sorted spawns into its type's active list (_processSpawnSoA). */
function mergeSpawnRuns(sorted, sortedClass, m, scratch) {
  let runStart = 0;
  while (runStart < m) {
    const EntityClass = sortedClass[runStart];
    const runEnd = classRunEnd(sortedClass, runStart, m);
    if (EntityClass?._activeList) {
      mergeSortedIntoActiveList(
        EntityClass._activeList,
        sorted.subarray(runStart, runEnd),
        runEnd - runStart,
        scratch,
      );
      GameObject._typeListChanged(EntityClass);
    }
    runStart = runEnd;
  }
}

function instanceAtIndex(index) {
  const EntityClass = GameObject.classByType[Transform.entityType[index]];
  return EntityClass && EntityClass.instances ? GameObject._instanceOf(EntityClass, index) : undefined;
}

/**
 * This worker's instance of the entity at `index` if it made one (hot reload: the fields collected). One never made
 * holds only its class's initializers, which the reloaded class's instance gets anyway: none is made to look.
 */
function existingInstanceAt(index) {
  const EntityClass = GameObject.classByType[Transform.entityType[index]];
  return EntityClass && EntityClass.instances ? (EntityClass.instances[index - EntityClass.startIndex] ?? undefined) : undefined;
}

// Note: Core engine classes (GameObject, Mouse, Keyboard, etc.) and components
// (Transform, RigidBody, etc.) are now registered automatically by AbstractWorker
// during initialization. Game-specific entity classes are loaded dynamically.

/**
 * LogicWorker - Handles game logic and AI for all entities
 * Extends AbstractWorker for common worker functionality
 */

// E-262: the frame's dtRatio, deltaTime and accumulated time as heap numbers, boxed once a frame (update). A tagged array:
// what is stored stays the value a load gives back, so every tick call passes the same three.
const TICK_ARGS = [null, null, null];

/** A tickAll type's ticker for the entities of a class with tickOnAllScreens(): each one's, on its instance. */
class EachOnAllScreens {
  constructor(worker) {
    this.worker = worker;
  }

  tickAll(list, count) {
    const { worker } = this;
    const { gameObjects, frameNumber } = worker;
    const { active } = Transform;
    const dtRatio = TICK_ARGS[0];
    const deltaTime = TICK_ARGS[1];
    const accumulatedTime = TICK_ARGS[2];
    let k = 0;
    for (;;) {
      try {
        for (; k < count; k++) {
          const i = list[k];
          if (active[i] === 0) continue; // one before it despawned it
          (gameObjects[i] ?? worker._makeInstance(i)).tickOnAllScreens(dtRatio, deltaTime, accumulatedTime, frameNumber);
        }
        return;
      } catch (error) {
        worker._entityThrew(error, list[k], 'tickOnAllScreens');
        k++;
      }
    }
  }
}

/** And for a class with a static tickAllOnAllScreens. */
class AllOnAllScreens {
  constructor(EntityClass) {
    this.EntityClass = EntityClass;
  }

  tickAll(list, count, dtRatio) {
    this.EntityClass.tickAllOnAllScreens(list, count, dtRatio);
  }
}

// E-282: the contact pair table (LogicWorker._pairFind). An empty row has min = PAIR_EMPTY; a lookup that finds
// nothing returns NO_PAIR, a Smi under 31-bit Smis below every foreign value -(slot + 1).
/** N-711: a body column a scene does not have (no RigidBody or Collider registered): read as 0. */
const EMPTY_BYTES = new Uint8Array(0);
const PAIR_EMPTY = -1;
const NO_PAIR = -0x40000000;
const PAIR_TABLE_MIN = 2048;

/** The pair's home row: Fibonacci hashing of both ids, the top bits kept (shift = 32 - log2(capacity)). */
function pairHash(minE, maxE, shift) {
  return Math.imul(Math.imul(minE, 0x9e3779b1) ^ maxE, 0x85ebca6b) >>> shift;
}

// E-528: collisionStayByType per type: no onCollisionStay, the method, or the static form. The stay walk calls the
// pairs of every frame: its flag load tells which, so the method's path reads nothing more than before.
const STAY_NONE = 0;
const STAY_METHOD = 1;
const STAY_STATIC = 2;
// E-528: collisionListenerByType per type: bit 0, the type lists CollisionListener; the others, which of its enter,
// exit and hit hooks are static forms, and which are methods of its own. The flag a contact event already loads tells
// the dispatch which form to call, or that there is none (no instance made to call GameObject's empty method).
const COLLISION_LISTENS = 1;
const ENTER_STATIC = 2;
const EXIT_STATIC = 4;
const HIT_STATIC = 8;
const ENTER_METHOD = 16;
const EXIT_METHOD = 32;
const HIT_METHOD = 64;

/**
 * Finding one id of a bucket in the type's sorted active list costs about as much as this many rows of the walk that
 * builds every bucket (tickBucketChurnMicrobench): _freshTickBucket takes the cheaper of the two.
 */
const TICK_BUCKET_SEARCH = 6;

/** Stale pairs owned by another logic worker are dropped at least this often. */
const FOREIGN_SWEEP_FRAMES = 30;

/**
 * B-09 / H-17 caps for the pending cross-worker list-update queue.
 *
 * Sized against what a healthy frame actually produces: every non-logic0 worker
 * sends one batch per frame, and a batch is bounded by that worker's own spawn
 * buffer (256 by default). So a normal backlog is one or two small batches.
 *
 * - MAX_BATCHES bounds how many batch wrappers exist, which is what the object
 *   allocation rate is made of.
 * - MAX_BATCH_PENDING bounds how many records one wrapper can hold, which is
 *   what bounds the arrays when coalescing.
 *
 * 64 x 2048 records is far past anything a drain-once-per-frame loop should see,
 * so a healthy engine never reaches either cap and never pays for them. The cap
 * exists for the case where logic0 stops draining, and there the choice is
 * bounded growth with a visible counter versus an OOM with neither.
 */
const LIST_UPDATE_MAX_BATCHES = 64;
const LIST_UPDATE_MAX_BATCH_PENDING = 2048;
/** N-327: how long a load waits for a worker that took pinned spawns to answer its barrier. */
const RESTORE_BARRIER_MS = 10000;
/** The rounds of despawnAll a load clears the world with: an entity whose onDespawned spawns another of itself ends there. */
const RESTORE_CLEAR_ROUNDS = 8;

/** N-507: what becomes of a message stamped while its target was reserved (_pendingFate). */
const FATE_DROP = 0;
const FATE_HOLD = 1;
const FATE_DELIVER = 2;
/** N-507: a held record's kind word: the kind in the low byte, the frames it waited above it. */
const HELD_KIND_MASK = 0xff;
const HELD_FRAMES_SHIFT = 8;

/** N-507: one more (delta 1) or one fewer (-1) message held for `target` in `map` (target → count). */
function countHeld(map, target, delta) {
  const n = (map.get(target) || 0) + delta;
  if (n > 0) map.set(target, n);
  else map.delete(target);
}


/**
 * E-597: a facing entity that faces its velocity and stands (resolveFacing's first way out) keeps the direction it has, and
 * its resolve writes nothing: the pass leaves it out without the dozen columns a resolve reads. The setters that change
 * what a resolve draws resolve at once (DirectionalSprite's, setAnimationState and flip on a directional sprite), so
 * nothing waits for the pass. 97 % of Predator crowd's facing entities stand (R-2500).
 */
const STAND_VELOCITY = FACING_FROM.VELOCITY;
const STAND_SPEED2 = FACING_MIN_SPEED * FACING_MIN_SPEED;
const STAND_NONE = NO_DIRECTION;
/** WS-1: what _bindFacingScan saw where a column is missing (no physics: no velocities, no bodies). */
const NO_VELOCITY = new Float32Array(0);
const NO_BODY = new Uint8Array(0);
/** WS-1: the most chunks a type resolves without the scan kernel before it tries the kernel again. */
const SCAN_WAIT_MAX = 32;
/** WS-5: what _bindScreenScan saw where Transform's columns are not bound yet. */
const NO_POSE = new Float32Array(0);
const NO_ACTIVE = new Uint8Array(0);
/** WS-4: what _bindAnimScan saw where a component has no columns. */
const NO_LOOP = new Uint8Array(0);
/**
 * WS-4: after an end told inside a chunk, the ids the end scan tests next (the hook may have changed any entity, so the
 * scan's verdicts past that id are taken again), twice as many each time none ends, up to the rest of the chunk.
 */
const END_WINDOW = 64;
/** WS-4: the ends told in a chunk past which its rest, and the type's next chunks (scanSkip), go without the kernel. */
const END_TELLS_MAX = 16;

class LogicWorker extends AbstractWorker {
  constructor(selfRef) {
    super(selfRef);
    // E-197: the input stamp this frame acts on (published by afterUpdate, once the frame's work is out).
    this._latencyActing = 0;
    // N-684: the sim clock this frame runs at (read as update starts), published by afterUpdate as logicDone.
    this._frameSimMs = new Float64Array(1);
    // E-219: wait for main's frame of this vsync before reading inputs (logic.waitForInput; beforeUpdate).
    this._inputWait = false;
    this._inputWaitOffUntil = 0;
    this._inputWaitMisses = 0;
    this._inputWaitPeriodMs = NaN;
    this._inputWaitLastStart = NaN;
    // The wait's cap, ms. N-406: a test widens it, so a publisher that a loaded machine runs late still lands in it.
    this._inputWaitCapMs = 0.95;

    // Logic worker needs to CREATE GameObject instances (all workers get scripts/components)
    this.needsGameScripts = true;

    // This worker's instances by entity index: GameObject.instances, the same array (E-540: empty until the first
    // instance allocates it; _makeInstance follows it).
    this.gameObjects = emptyInstanceTable();
    // E-209: GameObject._makeAt in this realm, made once.
    this._makeAtFn = (index) => this._makeInstance(index);

    // Worker identification
    this.workerIndex = 0; // Which worker am I? (0, 1, 2, ...)

    // Multi-worker coordination
    this.totalLogicWorkers = 1; // Total number of logic workers
    // N-711: the entity trees this worker poses when it is the last to finish a frame's ticks (_composeChildren); the
    // walk kernel (childComposeClient.js; null without the engine block: no walk, said once), and the x column its
    // table was written for (written again when Transform's pose moves).
    this._childLinks = new ChildLinks();
    // N-701: this worker's busy bit in LINK_FRAME_CLAIM (logicFrameClaim.js; set with workerIndex), the count of the
    // trees' poses it last saw, and its frames since then.
    this._claimBit = 1;
    // The claim's word alone (writeCapture checks it after its copy), and the link words it was taken from.
    this._claimWord = new Int32Array(0);
    this._claimWords = new Int32Array(0);
    this._composeSeen = 0;
    this._framesUncomposed = 0;
    this._childKernel = null;
    this._childKernelX = new Float32Array(0);
    // WS-1: the facing pass's scan kernel (facingScanClient.js; null without the engine block's logicScan region), each
    // facing component's table in it (its byte offset: DirectionalSprite's, LpcAnimComponent's; -1: the JavaScript
    // loops), and the columns the tables were written for (written again when one changes: physics binds the velocities
    // at box2dReady).
    this._facingScan = null;
    this._facingScanTables = new Int32Array([-1, -1]);
    this._facingScanActive = new Uint8Array(0);
    this._facingScanBody = new Uint8Array(0);
    this._facingScanVx = new Float32Array(0);
    this._facingScanDs = new Uint8Array(0);
    this._facingScanLpc = new Uint8Array(0);
    // WS-5: the screen pass's scan kernel (screenScanClient.js; null without the engine block's logicScan region), its
    // table's byte offset (-1: the JavaScript loop) and the columns it was written for (written again when one changes:
    // physics binds Transform's pose on Box2D's memory at box2dReady).
    this._screenScan = null;
    this._screenScanTable = -1;
    this._screenScanActive = new Uint8Array(0);
    this._screenScanX = new Float32Array(0);
    this._screenScanY = new Float32Array(0);
    this._screenScanSeen = new Uint8Array(0);
    // WS-4: the animation-end pass's scan kernel (animScanClient.js; null without the engine block's logicScan region),
    // each kind's table in it (its byte offset: sprites', Adobe clips', .lpc actions'; WS-6: the .lpc step events'; -1:
    // the JavaScript loops), and the columns the tables were written for (written again when one changes).
    this._animScan = null;
    this._animScanTables = new Int32Array([-1, -1, -1, -1]);
    this._animScanActive = new Uint8Array(0);
    this._animScanSprite = new Uint8Array(0);
    this._animScanAdobe = new Uint8Array(0);
    this._animScanLpc = new Uint8Array(0);
    // N-701: the logic frames' capture pre-render draws from (logicCapture.js; null without the collect's regions), where
    // Transform's columns it copies are in that memory (none: no capture), and the columns those were read from.
    this._capture = null;
    this._captureSources = new Int32Array(0);
    this._captureX = new Float32Array(0);
    this._captureLife = new Int32Array(0);
    // E-692: the marks it was bound with (Transform._poseMoved): bound again with the columns.
    this._captureMoved = new Uint8Array(0);
    // N-714: the child list and the bodies' column the capture copies the children's local poses by (bound again when
    // either is).
    this._captureChildList = new Int32Array(0);
    this._captureBody = EMPTY_BYTES;

    // N-129: the bullet impact ring (impactRing.js; null without bullets), its records and mask, where this worker's
    // reading stopped (a published count), and whether it said it fell behind.
    this._impactRing = null;
    this._impactData = null;
    this._impactMask = 0;
    this._impactRead = 0;
    this._impactsLostWarned = false;

    // Performance tracking
    this.entitiesProcessedThisFrame = 0; // Track actual entities processed
    this.systemsExecutedThisFrame = 0; // Track number of distinct update phases executed
    // E-250: the frame's detailed-stats times, here from the start. update() first wrote them as the Smi 0 on the first
    // frame, which added them then, and a measured double later moved the worker to a new map again (N-32). -0 is a
    // double zero, so each is a double field from the start; update() still resets them every frame.
    this.queryPublishMsThisFrame = -0;
    this.entityTimeThisFrame = -0;
    this.raycastMsThisFrame = -0;
    this.box2dRaycastMsThisFrame = -0;
    this.decimateMsThisFrame = -0;
    this.tickMsThisFrame = -0;
    this._lastTickMs = -0;
    this._lastDecimateMs = -0;
    this.raycastCountThisFrame = 0;
    this.box2dRaycastCountThisFrame = 0;
    // Set by createGameObjectInstances (the types whose instances mark activity) and once the instances exist.
    this.markActiveTypes = [];
    this._gameObjectInstancesCreated = false;

    // Collision tracking (Unity-style Enter/Stay/Exit from Box2D contacts)

    // Tracked contact pairs: (minE, maxE) → slot in dense columns
    // (min, max, gen of min, gen of max). Delete swaps the last slot in, so the
    // stay loop walks the columns without iterating a Set or unpacking keys.
    // Pairs this worker fires callbacks for (one side at least: see
    // _runsCallbacksOf) are validated every frame; _pairSides says which sides.
    // The others sit in the foreign columns and are validated when
    // isCollidingWith asks, plus a sweep every FOREIGN_SWEEP_FRAMES.
    // Table value: slot ≥ 0 own, −(slot+1) foreign.
    // E-282: (minE, maxE) → value in an open-addressing table on typed arrays (linear
    // probing, deletes shift the run back, load ≤ 1/2, doubles when full). It was a Map
    // keyed by `collisionPairKey(minE, maxE)` (`packPair`, bound by `bindEntityIdWidth`:
    // src/util/entityIdWidth.js carries the full note), which allocated under begin/end
    // churn: a new backing store each time deletes filled one, and in Chrome a heap
    // number per key from minE 16384 on (every Cantor key under 32-bit ids).
    this._pairHashMin = new Int32Array(0);
    this._pairHashMax = new Int32Array(0);
    this._pairHashVal = new Int32Array(0);
    this._pairHashMask = 0;
    this._pairHashShift = 32;
    this._pairHashSize = 0;
    // has(key) unpacks a collisionPairKey here.
    this._pairUnpack = { a: 0, b: 0 };
    //
    // A previous version of this file had, 45 lines above and attached to nothing, the
    // comment "Float64Array, not Int32Array: this key overflows a 32-bit int well
    // before the entity cap." There is no Float64Array in this file for the pair key (the
    // spawn sort's keys, E-125, are the only one); the key was a Map key, a JS number (E-282: two Int32Array columns now). As a floating
    // JSDoc it also visually documented the B-09 block below it. Read as a performance
    // claim about hashing, it is what made E-10 a two-line hypothesis that was already
    // dead; E-10 then swept 715 838 805 keys and found zero boxed (in Node; Chrome's
    // 31-bit Smis box keys from minE 16384 on, E-54). The comment is gone
    // and the measurement is cited where the key is actually built.
    this._pairCount = 0;
    this._pairCapacity = 0;
    this._pairMin = new Uint32Array(0);
    this._pairMax = new Uint32Array(0);
    this._pairGenMin = new Uint32Array(0);
    this._pairGenMax = new Uint32Array(0);
    this._foreignCount = 0;
    this._foreignCapacity = 0;
    this._foreignMin = new Uint32Array(0);
    this._foreignMax = new Uint32Array(0);
    this._foreignGenMin = new Uint32Array(0);
    this._foreignGenMax = new Uint32Array(0);
    this._foreignSweepIn = FOREIGN_SWEEP_FRAMES;

    // E-302: when no type defines onCollisionStay, own pairs are treated like foreign ones: no walk each frame, a
    // check when has() asks, a sweep every FOREIGN_SWEEP_FRAMES. _lazyPairs says this frame runs that way.
    this._lazyPairs = false;
    this._ownSweepIn = FOREIGN_SWEEP_FRAMES;
    // Latest completed frame's pairs, for isCollidingWith (has(key)).
    const pairView = { has: (key) => this._hasPair(key) };
    this.frameCollisions = pairView;
    this._pairView = pairView;
    // Pairs that began this frame: the slot's stamp equals _contactFrame (E-54).
    // A Set of keys meant a collisionPairKey and a has() per pair per frame, and in
    // Chrome a key from minE 16384 on is a heap number (Predator's soldiers, trees
    // and rocks: 4.2 MB/s of them).
    this._pairBegan = new Uint32Array(0);
    // Bit 0: this worker runs the lower index's callbacks, bit 1 the higher's.
    this._pairSides = new Uint8Array(0);
    this._contactFrame = 0;
    this._onContactRingEvent = this._onContactRingEvent.bind(this);
    this._onHitRingEvent = this._onHitRingEvent.bind(this);
    this._onJointBreakRingEvent = this._onJointBreakRingEvent.bind(this);
    this._onPhysicsQueryAnswer = this._onPhysicsQueryAnswer.bind(this);
    this._onMessageEvent = this._onMessageEvent.bind(this);
    // N-507: one held record of the hold's ring (its state is Messages', with this realm's send queue).
    this._onHeldFastEvent = this._onHeldFastEvent.bind(this);

    // Box2D sequenced contact ring (msg box2dReady)
    this.box2dContactRingI32 = null;
    this.box2dContactCursor = 0;
    this.bodyGeneration = null;
    this.useBox2dContacts = false;

    // Box2D contact-hit + joint-break rings (msg box2dReady, opt-in)
    this.box2dHitRingI32 = null;
    this.box2dHitRingF32 = null;
    this.box2dHitCursor = 0;
    this.useBox2dHits = false;
    this.box2dJointBreakRingI32 = null;
    this.box2dJointBreakCursor = 0;
    this.useBox2dJointBreaks = false;
    // DX-QUERYHOOK: this worker's ring of physics queries answered a frame later (msg box2dReady, when a type defines
    // onPhysicsQuery), and the hits its answers hand the hook.
    this.useQueryRing = false;
    this._queryHits = queryRingHits();

    // Screen visibility tracking (for onScreenEnter/Exit lifecycle methods)
    // Track previous frame's visibility state to detect transitions
    this.previousScreenVisibility = new Uint8Array(0); // Will be sized in initialize()

    // Collision listener per-type flags (indexed by entityType)
    // Resolved once in createGameObjectInstances, never changes
    this.collisionListenerByType = null; // Uint8Array sized to max entity types
    // Of those, the types whose class defines onCollisionStay (E-146): the stay walk calls only them.
    this.collisionStayByType = null;
    this.anyTypeNeedsCollisions = false; // Scene-level kill switch

    // Joint-break listener per-type flags (indexed by entityType)
    this.jointBreakListenerByType = null; // Uint8Array sized to max entity types

    // onMessage per-type flags (indexed by entityType); filled with the instances
    this.messageListenerByType = new Uint8Array(0);
    this.animEndListenerByType = new Uint8Array(0);
    this.anyTypeNeedsJointBreaks = false; // Scene-level kill switch

    // E-528: each hook's static form by entity type (entityHooks.js), null where the instance's method runs; resolved
    // in createGameObjectInstances. A slot for every Uint8 entity type, so one never resolved reads null. Dispatch calls
    // a static form with the type's class as `this` (_entityClassByType) and makes no instance.
    this.staticHooks = createStaticHookTables(256);
    // By entity type: 1 when its class has an onGotShot method of its own (a bullet's hit makes its instance for it).
    this.gotShotMethodByType = new Uint8Array(256);

    // ========================================
    // TICK DECIMATION OPTIMIZATION
    // ========================================
    // Entity types are separated at initialization:
    // - skipped: no tick override (or tickInterval === 0) and no CameraInOutListener
    // - nonDecimatedTypes: tickInterval === 1 (most entities) → simple loop
    // - decimatedTypes: tickInterval > 1 → countdown
    this.nonDecimatedTypes = []; // Array of {EntityClass, activeList} for tickInterval === 1
    this.decimatedTypes = [];    // Array of {EntityClass, activeList, tickInterval} for tickInterval > 1
    this.tickAllTypes = [];      // static tickAll, no tick() override (or FSMs and neither: FSM.tickAll, E-526)
    // E-527: the tickAll types with tickInterval > 1 (logic.staggeredUpdates): tickAll gets one bucket a frame.
    this.tickAllBucketTypes = [];
    // The types with a tickOnAllScreens() or a static tickAllOnAllScreens: what is only seen, after every tick, each frame.
    this.allScreensTypes = [];
    this._eachOnAllScreens = new EachOnAllScreens(this);
    // DX-DIRSPRITE: the types with a DirectionalSprite, resolved after the ticks (_resolveDirections); DX-LPCFACING: and
    // those with an LpcAnimComponent, which faces on the same core.
    this.directionalTypes = [];
    // DX-GPUANIM: the types that define onAnimationEnd, with a SpriteRenderer or an AdobeAnimComponent (`adobe`), whose
    // play-once ends the logic workers find (_scanAnimationEnds).
    this.animEndTypes = [];
    // E-528: the types without tick() that list CameraInOutListener; their screen hooks run after the ticks
    // (_runScreenTypes), a tickAll type's too.
    this.screenTypes = [];

    // ========================================
    // SPAWN/DESPAWN LIST UPDATE QUEUES
    // ========================================
    // List operations (activeEntities, perTypeActive, queries) are NOT thread-safe.
    // Any worker can spawn/despawn (atomic freeList ops), but list updates are queued
    // and processed by logic0 at the START of each frame (before any ticks).
    // This eliminates race conditions in sorted list insertions/removals.
    this.receivedListUpdates = [];       // Batch updates received from other workers
    /**
     * B-09 / H-17. `receivedListUpdates` used to grow without bound.
     *
     * Every non-logic0 worker pushes one batch per frame, and the queue is only
     * drained inside `processListUpdates`, which runs from logic0's own frame
     * loop. Anything that stops that loop from running - logic0 paused, a
     * manual-step worker waiting on the main thread, the tab throttled - turns
     * the queue into an unbounded producer/consumer mismatch, and each entry is
     * an object holding two arrays of objects. So it is not a slow leak, it is
     * fast allocation growth landing exactly when the frame budget is already
     * gone, and it ends in an OOM rather than a visible stall.
     *
     * Two mechanisms, because they fail differently:
     *
     *  - Coalesce first. While the backlog fits in one batch, append into the
     *    existing arrays instead of pushing a new batch wrapper. This is the
     *    normal transient case and it costs no allocation at all, so a brief
     *    hiccup leaves no trace.
     *  - Drop and count past the cap. When even the tail batch is full, further
     *    updates are dropped and counted. Dropping is not free and not hidden:
     *    `listUpdatesDropped` is non-zero, which is the signal that logic0 is
     *    not draining and the frame budget is the real problem.
     *
     * Dropping spawn/despawn updates is genuinely destructive - a despawn that
     * is lost leaves a body in the active list forever. That is why it is capped
     * at a level a healthy frame never approaches and why the counter is exposed
     * rather than merely incremented.
     */
    this.listUpdatesDropped = 0;
    this.listUpdatesCoalesced = 0;
    /** N-327: the load's barriers this worker waits on, by "id:worker" (logic0), and the last id it gave. */
    this._restoreBarrierWaits = new Map();
    this._restoreBarrierSeq = 0;
    /** @internal Reused by sendListUpdatesToLogic0 to avoid .map() allocation */
    this._spawnSerializedBuffer = [];
    this._despawnSerializedBuffer = [];
    // E-208: a worker other than logic0 writes its list updates into a ring of its own (null: none, or logic0);
    // logic0 reads every other worker's.
    this._listUpdateRing = null;
    this._listUpdateRings = [];
    this._spawnCap = 256;
    this._spawnIdx = new Int32Array(256);
    this._spawnType = new Int32Array(256);
    this._spawnClass = new Array(256);
    // E-125: the spawn batch's packed sort keys; its length, the batch capacity, is a power of two (256, doubling).
    this._spawnSortKeys = new Float64Array(256);
    this._spawnSorted = new Int32Array(256);
    this._spawnSortedClass = new Array(256);

    this._spawnN = 0;
    this._spawnXyScratch = { x: 0, y: 0, forceProcessOnLogicWorker: -1 };
    this._listMergeScratch = null;
    this._entityClassByType = [];
    this._pendingDrainExtras = null;
    // SST-20: the extras' positions + 1 by entity index during a drain (0: none), in place of a Map.
    this._drainExtraAt = new Int32Array(0);
    this._despawnCap = 256;
    this._despawnIdx = new Int32Array(256);
    this._despawnType = new Int32Array(256);
    this._despawnClass = new Array(256);
    // E-344: the despawn batch sorted by entity index (packed keys as the spawn pass's, E-125), and one type's share.
    this._despawnSortKeys = new Float64Array(256);
    this._despawnSorted = new Int32Array(256);
    this._despawnSortedClass = new Array(256);
    this._despawnTypeScratch = new Int32Array(256);
    this._despawnN = 0;
    // The network's side of logic0 (core/network/netWorker.js createNetLogicSide), in a scene played over it; null in any other.
    this._net = null;
    // What this worker's spawns of the synced classes were given, for the misc worker (netSpawns.js SpawnRecorder), in a scene
    // played over the network; a client's until the first frame's end, when what create() made is all there.
    this._netSpawns = null;
    this._netMade = false;
    this._closePuppets = null;
    // E-165: GameObject's spawn and despawn read this worker through a module reference, not self.logicWorker.
    bindLogicWorkerRef(this);
  }

  /**
   * Initialize the logic worker (implementation of AbstractWorker.initialize)
   * Sets up shared memory and creates GameObject instances
   */
  async initialize(data) {
    // Set worker index for identification
    this.workerIndex = data.workerIndex || 0;
    this._claimBit = claimBitOf(this.workerIndex);
    // DX-MESSAGES: send()'s ports (the page's and the other logic workers'), when some type defines onMessage.
    Messages.bindPorts(data.messagePorts || null, this.workerIndex);
    // This worker's ring in every layer that has particles.
    GpuParticles.writerSlot = gpuLogicWriterSlot(this.workerIndex);

    // Initialize stats buffer for writing metrics (strided access for multi-worker)
    if (data.buffers.logicStats) {
      this.stats = createMultiWorkerStatsWriter(
        data.buffers.logicStats,
        LOGIC_STATS,
        this.workerIndex
      );
      debugWorkerLog(`LOGIC WORKER ${this.workerIndex}: Stats buffer initialized`);
    }

    if (data.buffers.bodyGeneration) {
      this.bodyGeneration = new Int32Array(data.buffers.bodyGeneration);
    } else if (data.buffers.bodyDirtyFlags) {
      const views = bindBodySyncBuffers(data.buffers);
      this.bodyGeneration = views?.generation ?? null;
    }

    // Deserialize spritesheet metadata for animation lookups
    if (data.spritesheetMetadata) SpriteSheetRegistry.deserialize(data.spritesheetMetadata);

    // Get total logic workers count from config
    this.totalLogicWorkers = data.config?.logic?.numberOfLogicWorkers || 1;
    // E-219: only a frame loop on the vsync can wait for main's (fixedFps and noLimitFPS frames are not on it).
    this._inputWait = data.config?.logic?.waitForInput !== false && !(this.fixedFps > 0) && !this.noLimitFPS
      && this._frameClock !== null;

    // E-213: this worker's nav request ring.
    const navRings = data.buffers?.navRequestRings || null;
    if (navRings !== null) NavGrid.setNavRequestRing(bindNavRequestRing(navRings, this.workerIndex | 0));

    // E-208: the list update rings (listUpdateRing.js), with more than one logic worker.
    const listRings = data.buffers?.listUpdateRings || null;
    if (listRings !== null && this.totalLogicWorkers > 1) {
      const entities = data.globalEntityCount | 0;
      if (this.workerIndex === 0) {
        for (let k = 1; k < this.totalLogicWorkers; k++) this._listUpdateRings.push(bindListUpdateRing(listRings, k, entities));
      } else {
        this._listUpdateRing = bindListUpdateRing(listRings, this.workerIndex, entities);
      }
    }

    if (data.impactBuffer) {
      // N-129: the impacts the misc worker publishes (impactRing.js), read from where this worker stopped.
      const maxImpacts = data.config?.bullet?.maxImpactsPerFrame ?? 64;
      this._impactRing = bindImpactRing(data.impactBuffer, maxImpacts);
      this._impactData = this._impactRing.data;
      this._impactMask = this._impactRing.mask;
      this._impactRead = Atomics.load(this._impactRing.header, 0);
    }

    // console.log("LOGIC WORKER: Initializing with component system");

    this._listMergeScratch = new (EntityIdArray())(1 + (this.globalEntityCount || 1));
    // 0 (off screen) for every slot, as a spawn leaves it: the first frame tells the visible ones onScreenEnter. Shared
    // by the logic workers; no type lists CameraInOutListener: empty. WS-5: in the engine block where it has the region.
    this.previousScreenVisibility = screenSeenView(data.renderQueueMemory || null, data.renderQueueLayout?.collect || null,
      data.buffers?.screenVisibilityData || null);

    // Note: Game-specific scripts and components are loaded automatically by AbstractWorker.initializeCommonBuffers()
    // All entity classes and components are now available in the worker's global scope with SharedArrayBuffer connections
    //
    // Note: ParticleEmitter and DecorationPool are now initialized by AbstractWorker.initializeCommonBuffers()
    // with shared free lists, enabling any worker to spawn particles/decorations

    // On a network client the host thinks for the synced classes: before their ticks are looked up below.
    const netRole = data.config?.network?.role | 0;
    const netClient = netRole === NET_ROLE.CLIENT;
    if (netClient) {
      const { bindNetworkTicks, closeNetworkPuppets } = await import('../core/network/netSync.js');
      bindNetworkTicks(data.registeredClasses.map((info) => self[info.name]), data.config.network);
      this._closePuppets = closeNetworkPuppets;
    }
    if (netRole > 0) {
      const { SpawnRecorder } = await import('../core/network/netSpawns.js');
      const spawns = (this._netSpawns = new SpawnRecorder());
      noteNetworkSpawns((EntityClass, spawnConfig, i) => spawns.record(EntityClass, spawnConfig, i, Transform));
    }

    // E-540: no instance table until an instance is made (createGameObjectInstances and _makeInstance).
    this.gameObjects = emptyInstanceTable();
    this._gameObjectInstancesCreated = false;

    // onSpawned writes Transform.x. With WASM, wait for box2dReady. With weed pose, bind already ran.
    if (this._weedPoseBound && !this._gameObjectInstancesCreated) {
      this.createGameObjectInstances();
      this._gameObjectInstancesCreated = true;
    }
    await loadRayKernel(data.renderQueueMemory || null, data.renderQueueLayout?.collect || null);
    this._childKernel = await loadChildComposeKernel(data.renderQueueMemory || null, data.renderQueueLayout?.collect || null);
    this._facingScan = await loadFacingScanKernel(data.renderQueueMemory || null, data.renderQueueLayout?.collect || null,
      this.workerIndex);
    this._screenScan = await loadScreenScanKernel(data.renderQueueMemory || null, data.renderQueueLayout?.collect || null,
      this.workerIndex);
    this._animScan = await loadAnimScanKernel(data.renderQueueMemory || null, data.renderQueueLayout?.collect || null,
      this.workerIndex);
    // N-701: the logic frames' capture, beside Transform in the same memory (logicCapture.js).
    const collect = data.renderQueueLayout?.collect || null;
    this._capture = collect && data.renderQueueMemory
      ? bindCapture(data.renderQueueMemory.buffer, collect.logicPoseHeaderByte | 0, collect.logicPoseBytes, collect.entities | 0)
      : null;
    // E-697: the capture copies the marked poses with engine.wasm's kernel (before its sources are bound).
    if (this._capture !== null) bindCaptureKernel(this._capture, await loadCaptureMarksKernel(data.renderQueueMemory));
    // N-714: the children's local poses it copies, in the scene's buffer of them.
    if (this._capture !== null) bindCaptureLocals(this._capture, data.buffers?.captureLocals || null);
    if (netRole > 0 && this.workerIndex === 0) {
      const { createNetLogicSide } = await import('../core/network/netWorker.js');
      const changed = { type: 'NETWORK_CONTROLS' };
      this._net = await createNetLogicSide(data, self, Transform, {
        ...this._puppetLives(), controlsChanged: () => this.sendDataToWorker('misc', changed),
      });
    }
    // E-721: the static scenery's blocks.
    if (this._capture !== null) bindCaptureStatics(this._capture, staticBlocks(), data.buffers?.captureStatics || null);
  }

  shouldReportReadyAfterInit() {
    return this._weedPoseBound === true;
  }

  /**
   * E-528: a hot swap copies a class's new static hooks onto it, and the dispatch tables hold the old functions: each
   * type's are read again (adding or removing a hook needs a reload, hotSwap.js's shape check), and so is its stay flag,
   * which says which of the two forms the stay walk calls.
   * @param {{ url: string, version: number }} data
   */
  async hotSwap(data) {
    const result = await super.hotSwap(data);
    if (result.swapped.length > 0) {
      const classes = this._entityClassByType;
      for (let entityType = 0; entityType < classes.length; entityType++) {
        const EntityClass = classes[entityType];
        if (EntityClass === undefined) continue;
        resolveStaticHooks(this.staticHooks, EntityClass, entityType, GameObject);
        this.gotShotMethodByType[entityType] = definesMethodBelow(EntityClass, GameObject, 'onGotShot') ? 1 : 0;
        if (this.collisionListenerByType !== null && (this.collisionListenerByType[entityType] & COLLISION_LISTENS) !== 0) {
          this.collisionListenerByType[entityType] = this._collisionFlagOf(entityType);
          this.collisionStayByType[entityType] = this._stayFlagOf(EntityClass, entityType);
        }
      }
    }
    return result;
  }

  /** E-528: a listening type's collision flag: COLLISION_LISTENS, and a bit for each of its static enter, exit, hit. */
  _collisionFlagOf(entityType) {
    const hooks = this.staticHooks;
    const C = this._entityClassByType[entityType];
    const method = (name) => C !== undefined && definesMethodBelow(C, GameObject, name);
    return (
      COLLISION_LISTENS |
      (hooks.onCollisionEnter[entityType] !== null ? ENTER_STATIC : method('onCollisionEnter') ? ENTER_METHOD : 0) |
      (hooks.onCollisionExit[entityType] !== null ? EXIT_STATIC : method('onCollisionExit') ? EXIT_METHOD : 0) |
      (hooks.onCollisionHit[entityType] !== null ? HIT_STATIC : method('onCollisionHit') ? HIT_METHOD : 0)
    );
  }

  /** E-528: which onCollisionStay the stay walk calls for a type: its static form (resolved first), its method, none. */
  _stayFlagOf(EntityClass, entityType) {
    if (this.staticHooks.onCollisionStay[entityType] !== null) return STAY_STATIC;
    return definesHook(EntityClass, GameObject, 'onCollisionStay') ? STAY_METHOD : STAY_NONE;
  }

  /**
   * Create GameObject instances for all registered entity classes - dynamically
   * DENSE ALLOCATION: entityIndex === componentIndex for all components
   * Call after pose bind (box2dReady HEAP, or weed pose at init when physics is off).
   */
  /**
   * E-209: the instance at `index` on its first use in this worker: its class from the slot's type, made without
   * touching the slot's Transform (it may be live, spawned by another worker or the page). Null for an index no
   * registered pool holds.
   */
  _makeInstance(index) {
    if (!(index >= 0)) return null;
    // E-540: this.gameObjects is GameObject.instances, empty until the realm's first instance allocates it (its
    // constructor, through bindToEntitySlot): an empty one is followed to the realm's.
    if (this.gameObjects.length === 0) this.gameObjects = GameObject.instances;
    const made = this.gameObjects[index];
    if (made !== null && made !== undefined) return made;
    const EntityClass = this._entityClassByType[Transform.entityType[index]];
    if (EntityClass === undefined || !(index >= EntityClass.startIndex && index < EntityClass.startIndex + EntityClass.poolSize)) {
      return null;
    }
    const instance = new EntityClass(index, this.config, this, { lazy: true });
    if (this.gameObjects.length === 0) this.gameObjects = GameObject.instances;
    this.gameObjects[index] = instance;
    return instance;
  }

  createGameObjectInstances() {
    const numTypes = this.registeredClasses.length;
    // The scene's config and this worker for every entity, made or not (an ECS-style type makes no instance).
    GameObject._bindRealm(this.config, this);
    // E-209: the instances, by index, made on first use. E-540: the tables too, on the first instance (an ECS scene
    // makes none); this worker's is GameObject.instances.
    GameObject._useInstanceTables(this.globalEntityCount);
    this.gameObjects = GameObject.instances;
    GameObject._makeAt = this._makeAtFn;
    this.collisionListenerByType = new Uint8Array(numTypes);
    this.collisionStayByType = new Uint8Array(numTypes);
    this.jointBreakListenerByType = new Uint8Array(numTypes);
    this.messageListenerByType = new Uint8Array(numTypes);
    this.animEndListenerByType = new Uint8Array(numTypes);
    this.markActiveTypes = [];
    this._entityClassByType = [];
    clearStaticHookTables(this.staticHooks);
    // DX-TWEENEND: the types whose tweens tell their end (this worker's Tween.tick finds ends of any entity's tweens).
    Tween.endHookByType.fill(0);

    for (const classInfo of this.registeredClasses) {
      const { name, poolSize, startIndex, endIndex, entityType } = classInfo;

      const EntityClass = self[name]; // Get class by name from global scope

      if (EntityClass) {
        // Store metadata for spawning system
        EntityClass.startIndex = startIndex;
        EntityClass.poolSize = poolSize;
        EntityClass.endIndex = endIndex;
        EntityClass.entityType = entityType; // Auto-assigned entity type ID
        this._entityClassByType[entityType] = EntityClass;
        GameObject.classByType[entityType] = EntityClass;
        noteEntityType(entityType, EntityClass);
        resolveStaticHooks(this.staticHooks, EntityClass, entityType, GameObject);
        this.gotShotMethodByType[entityType] = definesMethodBelow(EntityClass, GameObject, 'onGotShot') ? 1 : 0;
        Tween.endHookByType[entityType] = definesHook(EntityClass, GameObject, 'onTweenEnd') ? 1 : 0;
        queryHookByType[entityType] = definesHook(EntityClass, GameObject, 'onPhysicsQuery') ? 1 : 0;

        // Pre-computed typed array of all entity indices for this class
        // Uses Uint16 since max entities = 65535 (fits in 16 bits)
        EntityClass.entityIndices = new (EntityIdArray())(poolSize);
        for (let j = 0; j < poolSize; j++) {
          EntityClass.entityIndices[j] = startIndex + j;
        }

        GameObject._assignComponentClassMap(EntityClass);
        const components = GameObject._collectComponents(EntityClass);
        let hasCameraListener = false;
        let needsCollisionCallbacks = false;
        let needsJointBreakCallbacks = false;
        let hasRigidBody = false;
        let hasDirectional = false;
        let hasSprite = false;
        let hasAdobe = false;
        let hasLpc = false;
        for (const ComponentClass of components) {
          if (ComponentClass === SpriteRenderer) hasSprite = true;
          if (ComponentClass === AdobeAnimComponent) hasAdobe = true;
          if (ComponentClass === LpcAnimComponent) hasLpc = true;
          if (ComponentClass === CameraInOutListener) hasCameraListener = true;
          if (ComponentClass === CollisionListener) needsCollisionCallbacks = true;
          if (ComponentClass === JointBreakListener) needsJointBreakCallbacks = true;
          if (ComponentClass === RigidBody) hasRigidBody = true;
          if (ComponentClass === DirectionalSprite) hasDirectional = true;
        }
        // DX-LPCFACING: the component that faces it (never both: collectComponents refuses a class that lists both),
        // picked once for the type, so no entity loop branches on it.
        const facing = hasDirectional ? DirectionalSprite : hasLpc ? LpcAnimComponent : null;
        let directionalEntry = null;
        if (facing !== null && poolSize > 0) {
          directionalEntry = {
            activeList: EntityClass._activeList,
            entityType,
            // Its resolve draws the direction; its directionIndex and notified columns say whether the game heard of it.
            component: facing,
            hook: definesHook(EntityClass, GameObject, 'onDirectionChanged'),
            // E-364: the type's decimatedTypes entry when it ticks every N frames (its entities resolve on their tick frames).
            decimated: null,
            // WS-1: the scan's back-off (_scanDirections): chunks left to resolve without the kernel, and the next wait.
            scanSkip: 0,
            scanWait: 1,
          };
          this.directionalTypes.push(directionalEntry);
        }

        if (needsCollisionCallbacks) {
          this.collisionListenerByType[entityType] = this._collisionFlagOf(entityType);
          this.collisionStayByType[entityType] = this._stayFlagOf(EntityClass, entityType);
        }
        if (needsJointBreakCallbacks) {
          this.jointBreakListenerByType[entityType] = 1;
        }
        if (definesHook(EntityClass, GameObject, 'onMessage')) {
          this.messageListenerByType[entityType] = 1;
        }
        let animEndEntry = null;
        let adobeEndEntry = null;
        let lpcEntry = null;
        const listensEnd = definesHook(EntityClass, GameObject, 'onAnimationEnd');
        if (listensEnd) {
          this.animEndListenerByType[entityType] = 1;
          // decimated: as directionalEntry's (its entities' ends are found on their tick frames). WS-4: scanSkip and
          // scanWait, the end scan's back-off (_scanEnds), as directionalEntry's.
          if (hasSprite && poolSize > 0) {
            animEndEntry = { activeList: EntityClass._activeList, entityType, decimated: null, adobe: false, lpc: false, end: true, events: false, scanSkip: 0, scanWait: 1 };
            this.animEndTypes.push(animEndEntry);
          }
          if (hasAdobe && poolSize > 0) {
            adobeEndEntry = { activeList: EntityClass._activeList, entityType, decimated: null, adobe: true, lpc: false, end: true, events: false, scanSkip: 0, scanWait: 1 };
            this.animEndTypes.push(adobeEndEntry);
          }
        }
        // DX-GPUANIM phase 5: a .lpc character's ends and its steps' events, in one entry.
        const listensEvents = definesHook(EntityClass, GameObject, 'onAnimationEvent');
        if (hasLpc && poolSize > 0 && (listensEnd || listensEvents)) {
          lpcEntry = { activeList: EntityClass._activeList, entityType, decimated: null, adobe: false, lpc: true, end: listensEnd, events: listensEvents, scanSkip: 0, scanWait: 1 };
          this.animEndTypes.push(lpcEntry);
        }
        if (EntityClass.reportMarkActive) {
          this.markActiveTypes.push(EntityClass);
        }

        // Special initialization for internal engine classes
        // Flash needs its initialize() called with the pool size
        // Note: Flash uses Camera class directly for off-screen culling
        if (name === 'Flash' && EntityClass.initialize) {
          EntityClass.initialize(poolSize);
        }

        // E-209: no instance per slot here. A slot's instance is made on its first use (_makeInstance): a spawn, a
        // tick, a callback. What each constructor wrote for its slot, the type and "not active", is written for the
        // pool at once. DENSE ALLOCATION: entityIndex === componentIndex for all components. E-540: the class's own
        // table (not its parent's, which all would share), empty until its first instance allocates it.
        EntityClass.instances = emptyInstanceTable();
        EntityClass._ensureComponentAccessors();
        if (poolSize > 0) {
          Transform.entityType.fill(entityType, startIndex, startIndex + poolSize);
          Transform.active.fill(0, startIndex, startIndex + poolSize);
        }

        // ========================================
        // TICK DECIMATION: Classify entity type
        // ========================================
        // Separate into decimated vs non-decimated for optimized update loops
        // Only classify if this type has entities (poolSize > 0)
        if (poolSize > 0) {
          const needsTick = GameObject.typeNeedsLogicTick(EntityClass);
          // E-526: a type with FSM components and neither tick() nor tickAll ticks as a tickAll type, its tickAll
          // FSM.tickAll (its FSMs, components order; no instance: states get the index, E-532).
          const fsmTickAll = !needsTick && GameObject.typeRunsFsmTickAll(EntityClass);
          const hasTickAll = fsmTickAll || GameObject.typeHasTickAll(EntityClass);
          const eachOnAllScreens = definesMethodBelow(EntityClass, GameObject, 'tickOnAllScreens');
          if (eachOnAllScreens || typeof EntityClass.tickAllOnAllScreens === 'function') {
            // As a tickAll type, with a ticker that runs those: so in this worker's part of its list, and with no body to reset.
            this.allScreensTypes.push({
              EntityClass,
              ticker: eachOnAllScreens ? this._eachOnAllScreens : new AllOnAllScreens(EntityClass),
              activeList: EntityClass._activeList,
              startIndex,
              entityType,
              hasRigidBody: false,
              view: EntityClass._activeList.subarray(1),
              viewFrom: 0,
            });
          }
          // The class whose static tickAll runs; it is given the entity class too (FSM.tickAll's fourth argument).
          const ticker = fsmTickAll ? FSM : EntityClass;
          // E-528: a type without tick() that lists CameraInOutListener hears onScreenEnter / onScreenExit from a pass
          // of its own after the ticks (_runScreenTypes): a static form with no instance, a method with the instance
          // made at the first change. A tickAll type keeps its tickAll, and a type with neither has no tick visit. A
          // type with tick() checks each entity after its tick, as before.
          const needsScreenCallbacks = hasCameraListener && needsTick;
          if (hasCameraListener && !needsTick) {
            // WS-5: the scan's back-off (_scanScreenList): chunks left to look at without the kernel, and the next wait.
            this.screenTypes.push({ activeList: EntityClass._activeList, entityType, countsVisits: !hasTickAll, scanSkip: 0, scanWait: 1 });
          }
          if (hasTickAll && !needsTick) {
            const rawInterval = EntityClass.tickInterval;
            const tickInterval = rawInterval == null ? 1 : (rawInterval | 0);
            if (tickInterval > 1 && GameObject.nextTick) {
              // E-527: tickAll every N frames, through the buckets tick() ticks from (_freshTickBucket): each frame,
              // the entities tick() would tick on it. The bucket fields are declared here (E-349); per phase, a view
              // of the bucket from this worker's first row, and that row, as E-218 keeps one of the list.
              this.tickAllBucketTypes.push({
                EntityClass,
                ticker,
                activeList: EntityClass._activeList,
                tickInterval,
                startIndex,
                entityType,
                hasRigidBody,
                _buckets: [],
                _bucketCounts: new Int32Array(0),
                _bucketInterval: 0,
                _bucketCap: 0,
                _bucketStampCount: -1,
                _bucketStampVer: -1,
                _bucketStale: new Uint8Array(0),
                _bucketViews: [],
                _bucketViewFrom: new Int32Array(0),
              });
            } else {
              this.tickAllTypes.push({
                EntityClass,
                ticker,
                activeList: EntityClass._activeList,
                startIndex,
                entityType,
                hasRigidBody,
                // E-218: a view of the active list from this worker's first row, and that row.
                view: EntityClass._activeList.subarray(1),
                viewFrom: 0,
              });
            }
          } else if (!needsTick) {
            // Tickless: stay on active lists for queries/spatial/physics/render.
          } else {
            const rawInterval = EntityClass.tickInterval;
            const tickInterval = rawInterval == null ? 1 : (rawInterval | 0);

            if (tickInterval > 1 && GameObject.nextTick) {
              // E-349: the bucket fields _tickIntervalBucket and _freshTickBucket keep are declared here, so the
              // literal keeps one map; added on the first frame, they gave it a second and the bucket loop compiled
              // twice. A stamp count of -1 makes the first frame rebuild; an interval of 0 makes it allocate.
              const decimated = {
                EntityClass,
                activeList: EntityClass._activeList,
                tickInterval,
                startIndex,
                entityType,
                needsScreenCallbacks,
                hasRigidBody,
                // E-364: the frame _tickIntervalBucket last ticked this type's bucket (-1: never), for _resolveDirections.
                _bucketFrame: -1,
                _buckets: [],
                _bucketCounts: new Int32Array(0),
                _bucketInterval: 0,
                _bucketCap: 0,
                _bucketStampCount: -1,
                _bucketStampVer: -1,
                _bucketStale: new Uint8Array(0),
              };
              this.decimatedTypes.push(decimated);
              if (directionalEntry !== null) directionalEntry.decimated = decimated;
              if (animEndEntry !== null) animEndEntry.decimated = decimated;
              if (adobeEndEntry !== null) adobeEndEntry.decimated = decimated;
              if (lpcEntry !== null) lpcEntry.decimated = decimated;
            } else {
              this.nonDecimatedTypes.push({
                EntityClass,
                activeList: EntityClass._activeList,
                startIndex,
                entityType,
                needsScreenCallbacks,
                hasRigidBody,
              });
            }
          }
        }
      } else {
        console.warn(`LOGIC WORKER: Class ${name} not found in worker scope!`);
      }
    }

    // Scene-level kill switches: skip drain paths when no type opts in
    this.anyTypeNeedsCollisions = this.collisionListenerByType.some((flags) => (flags & COLLISION_LISTENS) !== 0);
    this.anyTypeNeedsJointBreaks = this.jointBreakListenerByType.includes(1);
    this._tickAllScratch = new (EntityIdArray())(this.globalEntityCount || 1);
  }

  // ========================================
  // SPAWN/DESPAWN LIST UPDATE QUEUE METHODS
  // ========================================

  _growPending(kind) {
    const capKey = kind === 'spawn' ? '_spawnCap' : '_despawnCap';
    const next = this[capKey] * 2;
    const idx = new Int32Array(next);
    const type = new Int32Array(next);
    const classes = new Array(next);
    const oldIdx = kind === 'spawn' ? this._spawnIdx : this._despawnIdx;
    const oldType = kind === 'spawn' ? this._spawnType : this._despawnType;
    const oldClass = kind === 'spawn' ? this._spawnClass : this._despawnClass;
    idx.set(oldIdx);
    type.set(oldType);
    for (let i = 0; i < this[capKey]; i++) classes[i] = oldClass[i];
    if (kind === 'spawn') {
      this._spawnIdx = idx;
      this._spawnType = type;
      this._spawnClass = classes;
      this._spawnSortKeys = new Float64Array(next);
      this._spawnSorted = new Int32Array(next);
      this._spawnSortedClass = new Array(next);
      this._spawnCap = next;
    } else {
      this._despawnIdx = idx;
      this._despawnType = type;
      this._despawnClass = classes;
      this._despawnSortKeys = new Float64Array(next);
      this._despawnSorted = new Int32Array(next);
      this._despawnSortedClass = new Array(next);
      this._despawnTypeScratch = new Int32Array(next);
      this._despawnCap = next;
    }
  }

  /**
   * Queue a spawn list update (called by GameObject.spawn)
   * The actual list insertion will be done by logic0 at start of frame
   */
  queueSpawnListUpdate(entityIndex, entityType, EntityClass) {
    let n = this._spawnN;
    if (n === this._spawnCap) this._growPending('spawn');
    this._spawnIdx[n] = entityIndex;
    this._spawnType[n] = entityType;
    this._spawnClass[n] = EntityClass;
    this._spawnN = n + 1;
  }

  /**
   * Queue a despawn list update (called by GameObject.despawn)
   * The actual list removal will be done by logic0 at start of frame
   */
  queueDespawnListUpdate(entityIndex, entityType, EntityClass) {
    let n = this._despawnN;
    if (n === this._despawnCap) this._growPending('despawn');
    this._despawnIdx[n] = entityIndex;
    this._despawnType[n] = entityType;
    this._despawnClass[n] = EntityClass;
    this._despawnN = n + 1;
  }

  /**
   * B-09 / H-17. Add one batch of received spawn/despawn updates to the pending
   * queue, keeping the queue bounded.
   *
   * Order of preference:
   *   1. coalesce into the tail batch if it has room - allocates nothing, and is
   *      what a brief frame hiccup should cost;
   *   2. push a new batch if the queue is under LIST_UPDATE_MAX_BATCHES;
   *   3. otherwise drop and count.
   *
   * Step 2 has to come before step 3. A single batch that fills the tail must not
   * be able to wedge the queue shut: if it could, every later update would be
   * dropped until logic0 next drained, which is the exact unbounded growth the
   * cap is meant to prevent, wearing a different hat.
   *
   * @param {Array} spawns deserialized spawn records
   * @param {Array} despawns deserialized despawn records
   */
  enqueueListUpdateBatch(spawns, despawns) {
    const incoming = spawns.length + despawns.length;
    const queue = this.receivedListUpdates;

    const tail = queue.length > 0 ? queue[queue.length - 1] : null;
    if (tail) {
      const room = LIST_UPDATE_MAX_BATCH_PENDING - (tail.spawns.length + tail.despawns.length);
      if (room > 0 && incoming <= room) {
        for (let i = 0; i < spawns.length; i++) tail.spawns.push(spawns[i]);
        for (let i = 0; i < despawns.length; i++) tail.despawns.push(despawns[i]);
        this.listUpdatesCoalesced++;
        return 'coalesced';
      }
    }

    if (queue.length < LIST_UPDATE_MAX_BATCHES) {
      queue.push({ spawns, despawns });
      return 'queued';
    }

    // At the cap. Drop and count - see the constructor note for why this is
    // visible rather than silent.
    this.listUpdatesDropped += incoming;
    return 'dropped';
  }

  /**
   * E-208 (logic0): every other worker's list updates from its ring into this frame's queues, each class from its
   * type, in the order the worker wrote them.
   */
  _drainListUpdateRings() {
    const rings = this._listUpdateRings;
    for (let k = 0; k < rings.length; k++) {
      const ring = rings[k];
      const to = listUpdatesPending(ring);
      let at = listUpdatesRead(ring);
      if (at === to) continue;
      const h = ring.i32;
      const classByType = GameObject.classByType;
      for (; at !== to; at = (at + 1) | 0) {
        const o = listUpdateRecordOffset(ring, at);
        const raw = h[o];
        const type = h[o + 1];
        const EntityClass = classByType[type];
        if ((raw & LIST_UPDATE_DESPAWN) !== 0) this.queueDespawnListUpdate(raw & 0x7fffffff, type, EntityClass);
        else this.queueSpawnListUpdate(raw, type, EntityClass);
      }
      markListUpdatesRead(ring, to);
    }
  }

  /**
   * Process all pending list updates (logic0 only, called at start of frame)
   * This ensures all list operations happen single-threaded, avoiding race conditions.
   */
  processListUpdates() {
    let activeQueryPopulationChanged = false;

    // Fold port batches into the SoA queues so one despawn-then-spawn pass
    // can merge O(n) instead of insert-per-entity.
    const received = this.receivedListUpdates;
    for (let b = 0; b < received.length; b++) {
      const batch = received[b];
      const despawns = batch.despawns;
      if (despawns) {
        for (let i = 0; i < despawns.length; i++) {
          const u = despawns[i];
          this.queueDespawnListUpdate(u.entityIndex, u.entityType, u.EntityClass);
        }
      }
      const spawns = batch.spawns;
      if (spawns) {
        for (let i = 0; i < spawns.length; i++) {
          const u = spawns[i];
          this.queueSpawnListUpdate(u.entityIndex, u.entityType, u.EntityClass);
        }
      }
    }
    received.length = 0;

    // ORDERING: Despawns first, then spawns.
    // This ensures rapid despawn→re-spawn cycles at the same index resolve correctly:
    // the old entry is removed before the new one is added (with dedup preventing duplicates).

    activeQueryPopulationChanged =
      this._processDespawnSoA(this._despawnIdx, this._despawnClass, this._despawnN) ||
      activeQueryPopulationChanged;
    activeQueryPopulationChanged =
      this._processSpawnSoA(this._spawnIdx, this._spawnClass, this._spawnN) ||
      activeQueryPopulationChanged;
    this._despawnN = 0;
    this._spawnN = 0;

    // Invalidate cached non-precomputed active queries once after the full batch.
    if (activeQueryPopulationChanged && this.queryVersionData) {
      Atomics.add(this.queryVersionData, 0, 1);
    }

    if (activeQueryPopulationChanged && this._publishPrecomputedActiveQueries) {
      if (this.collectDetailedStats) {
        const t0 = performance.now();
        this._publishPrecomputedActiveQueries(this.frameNumber);
        this.queryPublishMsThisFrame += performance.now() - t0;
      } else {
        this._publishPrecomputedActiveQueries(this.frameNumber);
      }
    }
  }

  /**
   * Process spawn list updates - add entities to active lists
   */
  _processSpawnSoA(idx, classes, n) {
    if (n <= 0) return false;

    const active = GameObject.activeEntitiesData;
    const destEmpty = !active || active[0] === 0;
    if (n === 1 && !destEmpty) {
      const entityIndex = idx[0];
      const EntityClass = classes[0];
      if (Transform.active[entityIndex] !== 1) return false;
      GameObject._addToActiveEntities(entityIndex);
      GameObject._addToTypeActiveList(EntityClass, entityIndex);
      return true;
    }

    const keys = this._spawnSortKeys;
    const span = keys.length;
    const sorted = this._spawnSorted;
    const sortedClass = this._spawnSortedClass;

    // Sort the batch by entity index, then gather (E-125, H-14 re-sat). Each spawn is a key, entityIndex * span +
    // its position, sorted by the typed array's own numeric sort with no comparator: span, the keys' length, is the
    // batch capacity and a power of two, so a key is an exact integer under 2^53 and the order is by index, then by position, the order
    // the stable comparator sort over a permutation gave. Two spawns of one index carry the same class, so their
    // order does not change the lists. They are kept once: a short life whose index was reused at once (LIFO)
    // spawns twice in one batch, and the merge below only skips an index the list already holds, so both copies
    // were listed and the entity ticked twice.
    // N-214: no loop here; each is a function of its own (the code after them ran in OSR code with no feedback and
    // deopted every frame that spawned a batch).
    fillSpawnKeys(keys, idx, n, span);
    keys.subarray(0, n).sort();
    const m = gatherSortedSpawns(keys, idx, classes, n, span, sorted, sortedClass, Transform.active);
    if (m === 0) return false;

    const scratch = this._listMergeScratch;
    if (active) mergeSortedIntoActiveList(active, sorted, m, scratch);
    mergeSpawnRuns(sorted, sortedClass, m, scratch);
    return true;
  }

  /**
   * Process despawn list updates - remove entities from active lists.
   * A despawn queued by another worker can arrive a batch after the index was
   * freed, reused and its new life's spawn already processed (the free list is
   * LIFO: a short-lived Flash gets the index back at once). That spawn found
   * the index still listed and kept it; removing it now would leave the new
   * life active, unlisted and never ticked. So an index alive again is skipped,
   * as the spawn pass skips one that is no longer alive.
   *
   * E-344: a batch is sorted by entity index and each list is compacted once
   * (removeSortedFromActiveList), not shifted once per despawn; each type's list
   * version moves once, after its list is final. The lists stay sorted, so their
   * content and order are what the per-entity removals left.
   */
  _processDespawnSoA(idx, classes, n) {
    if (n === 0) return false;
    const transformActive = Transform.active;
    if (n === 1) {
      const entityIndex = idx[0];
      if (transformActive[entityIndex] !== 1) {
        GameObject._removeFromActiveEntities(entityIndex);
        GameObject._removeFromTypeActiveList(classes[0], entityIndex);
      }
      return true;
    }

    const keys = this._despawnSortKeys;
    const span = keys.length;
    const sorted = this._despawnSorted;
    const sortedClass = this._despawnSortedClass;
    // Key = entityIndex * span + position: span is the batch capacity, a power of two, so the typed array's own
    // numeric sort orders by index, then by queue position (E-125's spawn keys).
    for (let i = 0; i < n; i++) keys[i] = idx[i] * span + i;
    keys.subarray(0, n).sort();
    let m = 0;
    for (let i = 0; i < n; i++) {
      const key = keys[i];
      const src = (key - Math.floor(key / span) * span) | 0;
      const entityIndex = idx[src];
      if (transformActive[entityIndex] === 1) continue;
      const EntityClass = classes[src];
      if (m > 0 && sorted[m - 1] === entityIndex && sortedClass[m - 1] === EntityClass) continue;
      sorted[m] = entityIndex;
      sortedClass[m] = EntityClass;
      m++;
    }
    if (m === 0) return true;

    removeSortedFromActiveList(GameObject.activeEntitiesData, sorted, m);
    // Each class once: its despawns, still in index order, then one compaction of its list.
    const typeIdx = this._despawnTypeScratch;
    for (let k = 0; k < m; k++) {
      const EntityClass = sortedClass[k];
      let seen = false;
      for (let q = 0; q < k; q++) {
        if (sortedClass[q] === EntityClass) {
          seen = true;
          break;
        }
      }
      if (seen) continue;
      let t = 0;
      for (let q = k; q < m; q++) {
        if (sortedClass[q] === EntityClass) typeIdx[t++] = sorted[q];
      }
      removeSortedFromActiveList(EntityClass._activeList, typeIdx, t);
      GameObject._typeListChanged(EntityClass);
    }
    return true;
  }

  /**
   * Send pending list updates to logic0 (called at end of frame by non-logic0 workers)
   */
  sendListUpdatesToLogic0() {
    if (this._spawnN === 0 && this._despawnN === 0) {
      return true;
    }

    // E-208: through this worker's ring when it has room for the frame's updates, else by message as before.
    const ring = this._listUpdateRing;
    if (ring !== null && pushListUpdates(
      ring, this._despawnIdx, this._despawnType, this._despawnN, this._spawnIdx, this._spawnType, this._spawnN,
    )) {
      this._spawnN = 0;
      this._despawnN = 0;
      return true;
    }

    this._serializeListUpdates();
    const sent = this.sendDataToWorker('logic0', {
      msg: 'listUpdates',
      spawns: this._spawnSerializedBuffer,
      despawns: this._despawnSerializedBuffer,
    });

    if (sent) {
      this._spawnN = 0;
      this._despawnN = 0;
    }

    return sent;
  }

  /**
   * create()'s barrier on a worker that got pinned spawns by message: they are
   * set up (messages run in order), so hand their list updates to the page,
   * which passes them to logic0 before the first frame.
   */
  _answerSpawnBarrier() {
    this._serializeListUpdates();
    self.postMessage({
      msg: 'spawnBatchComplete',
      workerIndex: this.workerIndex,
      spawns: this._spawnSerializedBuffer,
      despawns: this._despawnSerializedBuffer,
    });
    this._spawnN = 0;
    this._despawnN = 0;
  }

  /** Pending list updates as { entityIndex, entityType, className } (reused buffers). */
  _serializeListUpdates() {
    // Class names for message passing (reuse buffers to avoid .map() allocation)
    const spawns = this._spawnSerializedBuffer;
    const despawns = this._despawnSerializedBuffer;
    const sn = this._spawnN;
    const dn = this._despawnN;
    for (let i = 0; i < sn; i++) {
      let o = spawns[i];
      if (!o) {
        o = { entityIndex: 0, entityType: 0, className: '' };
        spawns[i] = o;
      }
      o.entityIndex = this._spawnIdx[i];
      o.entityType = this._spawnType[i];
      o.className = this._spawnClass[i].name;
    }
    spawns.length = sn;
    for (let i = 0; i < dn; i++) {
      let o = despawns[i];
      if (!o) {
        o = { entityIndex: 0, entityType: 0, className: '' };
        despawns[i] = o;
      }
      o.entityIndex = this._despawnIdx[i];
      o.entityType = this._despawnType[i];
      o.className = this._despawnClass[i].name;
    }
    despawns.length = dn;
  }

  /**
   * E-197 (logic0): the input this frame read is now in what logic published (Transform, the bodies' forces): its
   * stamp goes to the word physics and pre-render read. At the frame's end, so a stage that runs after logic in the
   * same vsync takes this frame's stamp with this frame's data (published at the next frame's start it read one a
   * frame old, and the meter counted a frame that was not there).
   */
  /**
   * E-219: every worker wakes on the vsync together, about 0.2 ms before the main thread's animation frame, and Chrome
   * dispatches a frame's pointer events just before that callback: a frame read the inputs of the vsync before, a
   * frame (16 ms) of the 24 between an input and the screen. Wait for main's frame of this vsync (the frame chain's [1],
   * main adds one once its inputs are in), at most an eighth of the frame and under a millisecond, which Chrome ends on
   * its next 1 ms tick (R-2171), so a frame main is late for costs logic about that. Four such frames in a row (main
   * busy, or not on the vsync) turn the waits off for 120 frames. Lockstep frames do not wait.
   */
  beforeUpdate() {
    const chain = this._frameChain;
    const clock = this._frameClock;
    if (!this._inputWait || chain === null || clock === null || this._injectedDeltaTime > 0) return;
    const now = performance.now();
    const last = this._inputWaitLastStart;
    this._inputWaitLastStart = now;
    if (last === last) {
      const gap = now - last;
      if (gap > 0 && gap < 100) this._inputWaitPeriodMs = this._inputWaitPeriodMs === this._inputWaitPeriodMs
        ? this._inputWaitPeriodMs * 0.9 + gap * 0.1 : gap;
    }
    const period = this._inputWaitPeriodMs === this._inputWaitPeriodMs ? this._inputWaitPeriodMs : 1000 / 60;
    // Main's frame of this vsync is out when its animation frame began less than half a frame before this one (the
    // frame clock's time of main's last publish, written before main adds to [1]: read the count first). A count alone
    // cannot tell this vsync's frame from the last one's, which main made after this worker's frame began whenever it
    // runs after the workers: the waits stopped for seconds at a time (the first sittings, lag 7 or 22 ms by turns).
    const gen = Atomics.load(chain, 1);
    if (TIME_ORIGIN + now - clock.f64[0] < period * 0.5) return;
    const frame = this.frameNumber | 0;
    if (frame < this._inputWaitOffUntil) return;
    const eighth = period * 0.125;
    const cap = this._inputWaitCapMs;
    const budget = eighth < cap ? eighth : cap;
    Atomics.wait(chain, 1, gen, budget);
    const waited = performance.now() - now;
    addWaitMs(waited);
    noteWaitEnd(waited, budget);
    if (waited < budget) {
      this._inputWaitMisses = 0;
    } else if (++this._inputWaitMisses >= 4) {
      this._inputWaitMisses = 0;
      this._inputWaitOffUntil = frame + 120;
    }
  }

  afterUpdate() {
    if (this._netSpawns !== null) this._tellNetSpawns();
    if (this._net !== null) this._net.frameEnd(TIME_ORIGIN + this.frameVsyncStart());
    // E-197: the input this frame acted on, before the frame's capture below, which copies it (its picture shows it).
    if (this._latency !== null && this.workerIndex === 0) Atomics.store(this._latency.i32, STAMP_LOGIC, this._latencyActing);
    // N-711: the children where their parents are, before the frame is out (the chain's add below: spatial and the
    // frame's readers find them written). N-701: then the frame's poses and camera into the capture pre-render draws from.
    if (this.totalLogicWorkers === 1) {
      this._composeChildren();
      this._captureFrame(null, 0, false);
    } else {
      this._endSharedFrame();
    }
    if (this._latency !== null) {
      // N-684: this frame is out at the clock it ran at: what its ticks moved, and the particles its followers emitted
      // there, are written (before the frame chain's add below, which orders them for a reader that loads it first).
      const done = this._latency.logicDone;
      if (this.workerIndex < done.length) done[this.workerIndex] = this._frameSimMs[0];
    }
    // DX-QUERYHOOK: the physics queries this frame asked go to physics, which answers them between its steps.
    if (this.useQueryRing) postQueryRingFrame(this.frameNumber);
    // E-198: this worker's frame is out; spatial may be waiting for every logic worker's, asleep on the bell (E-328).
    const chain = this._frameChain;
    if (chain !== null) {
      Atomics.add(chain, 0, 1);
      Atomics.add(chain, 2, 1);
      Atomics.notify(chain, 2);
    }
  }

  /** How a network client's units come and go, at the host's word: at the host's index, whatever the free lists say. */
  _puppetLives() {
    const byHand = (run) => (i, config) => {
      GameObject._puppetHand = true;
      try {
        run(GameObject.classByType[Transform.entityType[i]], i, config);
      } catch (error) {
        this._entityThrew(error, i, 'spawn');
      } finally {
        GameObject._puppetHand = false;
      }
    };
    return {
      spawn: byHand((EntityClass, i, config) => {
        Messages.reserveGeneration(i);
        DecorationPool.clearAttachedAndDespawnAll(i);
        GameObject._spawnAt(EntityClass, config, i, false);
      }),
      despawn: byHand((EntityClass, i) => GameObject.despawn(i)),
    };
  }

  /** This frame's spawns of synced entities, and once that the ones before the first frame are all told. */
  _tellNetSpawns() {
    const made = this._netSpawns.flush();
    if (made !== null || !this._netMade) this.sendDataToWorker('misc', { type: 'NETWORK_SPAWNS', made, worker: this.workerIndex, all: !this._netMade });
    if (this._netMade) return;
    this._netMade = true;
    if (this.config.network.role !== NET_ROLE.CLIENT) return;
    this._closePuppets();
    noteNetworkSpawns(null);
    this._netSpawns = null;
  }

  update(deltaTime, dtRatio, resuming) {
    // N-701: busy before this frame's first write, so no other logic worker captures while it ticks.
    if (this.totalLogicWorkers > 1) beginLogicFrame(Transform.links, this._claimBit);
    // DX-GUARDS E2 (debug build): once a second, a field first written after onSpawned.
    auditFields(firstActiveInstance);
    // N-684: the clock this frame runs at (afterUpdate publishes it once the frame is out).
    Time.readSimNowInto(this._frameSimMs, 0);
    // N-701: this frame's commands to physics follow its start mark.
    this._markFrameStart();
    Tween.tick(deltaTime, this.workerIndex, this.totalLogicWorkers);

    // Reset stats for this frame
    this.entitiesProcessedThisFrame = 0;
    this.systemsExecutedThisFrame = 0;
    this.entityTimeThisFrame = 0;
    this.raycastMsThisFrame = 0;
    this.raycastCountThisFrame = 0;
    this.box2dRaycastMsThisFrame = 0;
    this.box2dRaycastCountThisFrame = 0;
    this.decimateMsThisFrame = 0;
    this.tickMsThisFrame = 0;
    this.queryPublishMsThisFrame = 0;
    if (this.collectDetailedStats) {
      Ray.beginFrame();
      Box2d.beginFrame();
    }

    // Bullet impacts from misc_worker (SAB poll, no message): every one published since this worker's last read,
    // each once, however the two workers' frames fall (N-129).
    if (this._impactRing !== null) this._pollImpacts();

    // E-197 (logic0): the input this frame reads; it is published once the frame's work is out (afterUpdate).
    if (this.workerIndex === 0 && this._latency !== null) this._latencyActing = Atomics.load(this._latency.i32, STAMP_INPUT);

    // ========================================
    // PHASE 0: PROCESS LIST UPDATES (logic0 only)
    // ========================================
    // All spawn/despawn list updates are queued and processed here BEFORE any ticks.
    // This ensures single-threaded list operations, avoiding race conditions.
    if (this.workerIndex === 0) {
      // DX-PARENT: the children physics found orphaned last step, despawned before their list updates are taken.
      this._drainOrphanedChildren();
      this._drainSpawnCommandRing();
      // In a scene played over the network: what this frame reads of the players' controls; on a client, the units there are on
      // the host and where it has them, before anything of this frame reads them.
      if (this._net !== null) {
        const began = TIME_ORIGIN + this.frameVsyncStart();
        this._net.frame(began, poseTimeOf(began));
      }
      this._drainListUpdateRings();
      this.processListUpdates();
    }

    // Snapshot mouse edge flags BEFORE entity ticks so isButton0Pressed etc. are
    // stable for the entire frame. Every worker does this independently.
    Mouse.updateEdgeFlags();

    // Process collision/hit/joint-break callbacks BEFORE entity logic (Unity-style).
    // Contacts/hits need CollisionListener; joint breaks need JointBreakListener.
    // hitSab always exists — do not let useBox2dHits bypass the listener kill switch.
    if (
      (this.anyTypeNeedsCollisions && (this.useBox2dContacts || this.useBox2dHits)) ||
      this._hearsJointBreaks()
    ) {
      this.processCollisionCallbacks();
      this.systemsExecutedThisFrame++;
    }

    // DX-QUERYHOOK: the physics queries this worker asked a frame before (or two), each to its entity's onPhysicsQuery.
    if (this.useQueryRing && queryRingHasAnswers()) takeQueryRingAnswers(this._onPhysicsQueryAnswer, this);

    // Entity messages sent since the last frame: sendFast's and the engine's records, then send()'s copies.
    if (Messages.enabled) {
      const w = this.workerIndex;
      // N-507: the records held for targets that were not active yet go first, in the order they came.
      if (Messages.heldFastCount !== 0) this._releaseHeldFast();
      drainMessages(Messages.inboxI32[w], Messages.inboxF64[w], Messages.views, this._onMessageEvent);
      if (Messages.queue.length !== 0 || Messages.heldSends.length !== 0) this._deliverSends();
    }

    // Count active entities while processing
    let activeCount = 0;

    // Each logic worker ticks its own block of each type's active list (logicBlockRange: contiguous, disjoint, the
    // whole list between them), type by type so the load splits evenly.
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;

    // Cache hot references outside all loops
    const gameObjects = this.gameObjects;
    // E-262: every entity's tick gets the frame's doubles through a call TurboFan does not inline (each class has its
    // own tick), and a double held unboxed was boxed again for each call (WaterAndBoxes' logic: 2.8 MB/s in update).
    // Boxed here once; read back from the tagged array, they are passed on as they are.
    TICK_ARGS[0] = dtRatio;
    TICK_ARGS[1] = deltaTime;
    TICK_ARGS[2] = this.accumulatedTime;
    const tickDtRatio = TICK_ARGS[0];
    const tickDeltaTime = TICK_ARGS[1];
    const accTime = TICK_ARGS[2];
    const frameNum = this.frameNumber;
    const transformActive = Transform.active; // Cache for active check

    const collectDetailed = this.collectDetailedStats;
    const tEntity0 = collectDetailed ? performance.now() : 0;
    let decimateMs = 0;
    let tickMs = 0;

    // Physics applies ax every step until the next tick; replace here so off-ticks keep last steering.
    const rbAx = RigidBody.ax;
    const rbAy = RigidBody.ay;
    const rbAa = RigidBody.angularAccel;

    // ========================================
    // PHASE 1: NON-DECIMATED ENTITIES (FAST PATH)
    // ========================================
    // Zero decimation overhead - no countdown checks, no prototype lookups
    // This is the common case for most entity types
    const nonDecimatedTypes = this.nonDecimatedTypes;
    const nonDecimatedCount = nonDecimatedTypes.length;
    const forceProcessOnLogicWorker = GameObject.forceProcessOnLogicWorker;
    const entityTypeHasForcedLogicWorker = GameObject.entityTypeHasForcedLogicWorker;

    for (let t = 0; t < nonDecimatedCount; t++) {
      const typeInfo = nonDecimatedTypes[t];
      const activeList = typeInfo.activeList;
      const count = Math.min(activeList[0], activeList.length - 1);
      const needsScreenCallbacks = typeInfo.needsScreenCallbacks;
      const typeForced = !!(
        entityTypeHasForcedLogicWorker && entityTypeHasForcedLogicWorker[typeInfo.entityType]
      );

      // E-140: a type without a RigidBody has no accelerations to reset; its own copy of these loops skips them.
      if (!typeInfo.hasRigidBody) {
        activeCount += this._tickNonDecimatedTypeNoBody(
          activeList, count, needsScreenCallbacks, typeForced,
          tickDtRatio, tickDeltaTime, accTime, frameNum, transformActive, gameObjects,
          totalWorkers, myIndex, forceProcessOnLogicWorker, collectDetailed
        );
        if (collectDetailed) tickMs += this._lastTickMs;
        continue;
      }

      // A throw from game code reports that entity and resumes after it. The
      // try sits outside the inner loop so the loop body compiles as before.
      if (typeForced && forceProcessOnLogicWorker && totalWorkers > 1) {
        let idx = 0;
        for (;;) {
          try {
            for (; idx < count; idx++) {
              const entityIndex = activeList[1 + idx];
              if (
                logicWorkerThatShouldTick(
                  idx,
                  entityIndex,
                  totalWorkers,
                  forceProcessOnLogicWorker,
                ) !== myIndex
              ) {
                continue;
              }
              const n = this._tickNonDecimatedOne(
                entityIndex, tickDtRatio, tickDeltaTime, accTime, frameNum,
                needsScreenCallbacks, transformActive, gameObjects,
                rbAx, rbAy, rbAa, collectDetailed
              );
              activeCount += n;
              if (collectDetailed) tickMs += this._lastTickMs;
            }
            break;
          } catch (error) {
            this._entityThrew(error, activeList[1 + idx], 'tick');
            idx++;
          }
        }
      } else {
        let from = myIndex;
        let to = count;
        let step = totalWorkers;
        if (totalWorkers > 1) {
          const range = logicBlockRange(count, myIndex, totalWorkers);
          from = range.start;
          to = range.end;
          step = 1;
        }
        let idx = from;
        for (;;) {
          try {
            for (; idx < to; idx += step) {
              const entityIndex = activeList[1 + idx];
              const n = this._tickNonDecimatedOne(
                entityIndex, tickDtRatio, tickDeltaTime, accTime, frameNum,
                needsScreenCallbacks, transformActive, gameObjects,
                rbAx, rbAy, rbAa, collectDetailed
              );
              activeCount += n;
              if (collectDetailed) tickMs += this._lastTickMs;
            }
            break;
          } catch (error) {
            this._entityThrew(error, activeList[1 + idx], 'tick');
            idx += step;
          }
        }
      }
    }

    // ========================================
    // PHASE 2: DECIMATED ENTITIES (COUNTDOWN PATH)
    // ========================================
    // Full countdown logic for entities with tickInterval > 1
    // tickInterval is cached per-type (no prototype lookup in inner loop)
    const decimatedTypes = this.decimatedTypes;
    const decimatedCount = decimatedTypes.length;
    const nextTick = GameObject.nextTick; // Cache the typed array reference

    if (decimatedCount > 0 && nextTick) {
      for (let t = 0; t < decimatedCount; t++) {
        const typeInfo = decimatedTypes[t];
        const activeList = typeInfo.activeList;
        const count = Math.min(activeList[0], activeList.length - 1);
        const tickInterval = typeInfo.tickInterval; // Pre-cached, no prototype lookup
        const needsScreenCallbacks = typeInfo.needsScreenCallbacks;
        const typeForced = !!(
          entityTypeHasForcedLogicWorker && entityTypeHasForcedLogicWorker[typeInfo.entityType]
        );
        if (
          !needsScreenCallbacks &&
          tickInterval > 1 &&
          !typeForced &&
          this.config.logic?.tickBuckets !== false
        ) {
          activeCount += this._tickIntervalBucket(
            typeInfo, activeList, count, tickInterval, frameNum,
            tickDtRatio, tickDeltaTime, accTime, transformActive, gameObjects,
            rbAx, rbAy, rbAa, totalWorkers, myIndex
          );
          continue;
        }

        if (typeForced && forceProcessOnLogicWorker && totalWorkers > 1) {
          let idx = 0;
          for (;;) {
            try {
              for (; idx < count; idx++) {
                const entityIndex = activeList[1 + idx];
                if (
                  logicWorkerThatShouldTick(
                    idx,
                    entityIndex,
                    totalWorkers,
                    forceProcessOnLogicWorker,
                  ) !== myIndex
                ) {
                  continue;
                }
                const n = this._tickDecimatedOne(
                  entityIndex, tickDtRatio, tickDeltaTime, accTime, frameNum,
                  tickInterval, needsScreenCallbacks, transformActive, gameObjects,
                  rbAx, rbAy, rbAa, nextTick, collectDetailed
                );
                activeCount += n;
                if (collectDetailed) {
                  decimateMs += this._lastDecimateMs;
                  tickMs += this._lastTickMs;
                }
              }
              break;
            } catch (error) {
              this._entityThrew(error, activeList[1 + idx], 'tick');
              idx++;
            }
          }
        } else {
          let from = myIndex;
          let to = count;
          let step = totalWorkers;
          if (totalWorkers > 1) {
            const range = logicBlockRange(count, myIndex, totalWorkers);
            from = range.start;
            to = range.end;
            step = 1;
          }
          let idx = from;
          for (;;) {
            try {
              for (; idx < to; idx += step) {
                const entityIndex = activeList[1 + idx];
                const n = this._tickDecimatedOne(
                  entityIndex, tickDtRatio, tickDeltaTime, accTime, frameNum,
                  tickInterval, needsScreenCallbacks, transformActive, gameObjects,
                  rbAx, rbAy, rbAa, nextTick, collectDetailed
                );
                activeCount += n;
                if (collectDetailed) {
                  decimateMs += this._lastDecimateMs;
                  tickMs += this._lastTickMs;
                }
              }
              break;
            } catch (error) {
              this._entityThrew(error, activeList[1 + idx], 'tick');
              idx += step;
            }
          }
        }
      }
    }

    activeCount += this._runTickAllTypes(this.tickAllTypes, dtRatio, transformActive, rbAx, rbAy, rbAa);
    if (this.tickAllBucketTypes.length > 0) {
      activeCount += this._runTickAllBucketTypes(frameNum, tickDtRatio, transformActive, rbAx, rbAy, rbAa);
    }
    if (this.allScreensTypes.length > 0) this._runTickAllTypes(this.allScreensTypes, dtRatio, transformActive, rbAx, rbAy, rbAa);
    if (this.screenTypes.length > 0) activeCount += this._runScreenTypes(transformActive);
    if (this.directionalTypes.length > 0) this._resolveDirections(frameNum);
    if (this.animEndTypes.length > 0) this._scanAnimationEnds(frameNum);
    // E-140: the entities the paths above processed, counted once rather than written on `this` per entity.
    this.entitiesProcessedThisFrame += activeCount;

    if (collectDetailed) {
      this.entityTimeThisFrame = performance.now() - tEntity0;
      this.decimateMsThisFrame = decimateMs;
      this.tickMsThisFrame = tickMs;
      const rayStats = Ray.consumeStats();
      this.raycastMsThisFrame = rayStats.ms;
      this.raycastCountThisFrame = rayStats.count;
      const box2dRayStats = Box2d.consumeStats();
      this.box2dRaycastMsThisFrame = box2dRayStats.ms;
      this.box2dRaycastCountThisFrame = box2dRayStats.count;
    }

    // Entity processing system executed
    if (this.entitiesProcessedThisFrame > 0) {
      this.systemsExecutedThisFrame++; // Entity tick system executed
    }

    // DX-GPFOLLOW: this worker's particle emitters that follow an entity (ParticleEmitter.follow), into its own ring.
    // N-684: after the ticks, at the place this frame moved each entity to and at this frame's clock, as the page's run
    // after its update (at the frame's start they emitted at the last frame's place with this frame's clock); out before
    // afterUpdate publishes the frame's clock, at which pre-render's frame that draws these poses draws them.
    GpuParticleFollow.tick();

    // ========================================
    // PHASE 3: SEND LIST UPDATES TO LOGIC0 (non-logic0 workers)
    // ========================================
    // At end of frame, send any queued spawn/despawn list updates to logic0
    if (this.workerIndex !== 0) {
      this.sendListUpdatesToLogic0();
    }

    Mouse.snapshotPreviousFrame();
    Network._endFrame();
  }

  _runTickAllTypes(types, dtRatio, transformActive, rbAx, rbAy, rbAa) {
    const typeCount = types.length;
    if (typeCount === 0) return 0;
    let packed = 0;

    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const scratch = this._tickAllScratch;
    const forceProcessOnLogicWorker = GameObject.forceProcessOnLogicWorker;
    const entityTypeHasForcedLogicWorker = GameObject.entityTypeHasForcedLogicWorker;

    for (let t = 0; t < typeCount; t++) {
      const typeInfo = types[t];
      const activeList = typeInfo.activeList;
      const count = Math.min(activeList[0], activeList.length - 1);
      const hasRigidBody = typeInfo.hasRigidBody;
      const typeForced = !!(
        entityTypeHasForcedLogicWorker && entityTypeHasForcedLogicWorker[typeInfo.entityType]
      );
      let n = 0;
      let viewed = false;
      if (typeForced && forceProcessOnLogicWorker && totalWorkers > 1) {
        for (let idx = 0; idx < count; idx++) {
          const entityIndex = activeList[1 + idx];
          if (
            logicWorkerThatShouldTick(
              idx,
              entityIndex,
              totalWorkers,
              forceProcessOnLogicWorker,
            ) !== myIndex
          ) {
            continue;
          }
          if (transformActive[entityIndex] === 0) continue;
          if (hasRigidBody) {
            rbAx[entityIndex] = 0;
            rbAy[entityIndex] = 0;
            rbAa[entityIndex] = 0;
          }
          scratch[n++] = entityIndex;
        }
      } else {
        let from = myIndex;
        let to = count;
        let step = totalWorkers;
        if (totalWorkers > 1) {
          const range = logicBlockRange(count, myIndex, totalWorkers);
          from = range.start;
          to = range.end;
          step = 1;
        }
        // E-218: without a body to reset, a run of listed entities that are all active goes to tickAll as a view of the
        // list, not copied into the scratch (a read of each entity's flag instead of a copy: BunnyMark's 200 000). One
        // that is not (despawned this frame) and the copy filters as before.
        if (!hasRigidBody && step === 1) {
          viewed = true;
          for (let idx = from; idx < to; idx++) {
            if (transformActive[activeList[1 + idx]] === 0) {
              viewed = false;
              break;
            }
          }
        }
        if (viewed) {
          n = to - from;
          if (typeInfo.viewFrom !== from) {
            typeInfo.view = activeList.subarray(1 + from);
            typeInfo.viewFrom = from;
          }
        } else {
          for (let idx = from; idx < to; idx += step) {
            const entityIndex = activeList[1 + idx];
            if (transformActive[entityIndex] === 0) continue;
            if (hasRigidBody) {
              rbAx[entityIndex] = 0;
              rbAy[entityIndex] = 0;
              rbAa[entityIndex] = 0;
            }
            scratch[n++] = entityIndex;
          }
        }
      }
      if (n > 0) {
        try {
          typeInfo.ticker.tickAll(viewed ? typeInfo.view : scratch, n, dtRatio, typeInfo.EntityClass);
        } catch (error) {
          reportWorkerError(error, 'tickAll', typeInfo.EntityClass.name);
        }
      }
      packed += n;
    }
    return packed;
  }

  /**
   * E-527: the tickAll types with tickInterval > 1. Each frame a type's tickAll gets the entities tick() would tick on
   * it: the frame's bucket (_freshTickBucket), split among the workers as _tickIntervalBucket splits it; for a type
   * with entities pinned to a worker, the list's own split (the forced loop) and each entity's phase. It gets the frame's
   * dtRatio, as tick() does. Accelerations are reset only for the entities ticked this frame: the others keep their last
   * steering, as off-tick tick() entities do. A copy of _runTickAllTypes' loops, so that one stays as it was (E-218); its
   * views are of the bucket, one per phase.
   */
  _runTickAllBucketTypes(frameNum, dtRatio, transformActive, rbAx, rbAy, rbAa) {
    const types = this.tickAllBucketTypes;
    const typeCount = types.length;
    let packed = 0;

    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const scratch = this._tickAllScratch;
    const forceProcessOnLogicWorker = GameObject.forceProcessOnLogicWorker;
    const entityTypeHasForcedLogicWorker = GameObject.entityTypeHasForcedLogicWorker;

    for (let t = 0; t < typeCount; t++) {
      const typeInfo = types[t];
      const activeList = typeInfo.activeList;
      const count = Math.min(activeList[0], activeList.length - 1);
      const interval = typeInfo.tickInterval;
      const phase = frameNum % interval;
      const hasRigidBody = typeInfo.hasRigidBody;
      const typeForced = !!(
        entityTypeHasForcedLogicWorker && entityTypeHasForcedLogicWorker[typeInfo.entityType]
      );
      let list = scratch;
      let n = 0;
      if (typeForced && forceProcessOnLogicWorker && totalWorkers > 1) {
        for (let idx = 0; idx < count; idx++) {
          const entityIndex = activeList[1 + idx];
          if (tickBucketPhase(entityIndex, interval) !== phase) continue;
          if (
            logicWorkerThatShouldTick(
              idx,
              entityIndex,
              totalWorkers,
              forceProcessOnLogicWorker,
            ) !== myIndex
          ) {
            continue;
          }
          if (transformActive[entityIndex] === 0) continue;
          if (hasRigidBody) {
            rbAx[entityIndex] = 0;
            rbAy[entityIndex] = 0;
            rbAa[entityIndex] = 0;
          }
          scratch[n++] = entityIndex;
        }
      } else {
        const previous = typeInfo._buckets;
        this._freshTickBucket(typeInfo, activeList, count, interval, phase);
        if (typeInfo._buckets !== previous) {
          // New buckets: each phase's view is its bucket, from row 0.
          typeInfo._bucketViews = typeInfo._buckets.slice();
          typeInfo._bucketViewFrom = new Int32Array(interval);
        }
        const bucket = typeInfo._buckets[phase];
        const nAll = typeInfo._bucketCounts[phase];
        let from = 0;
        let to = nAll;
        if (totalWorkers > 1) {
          const range = logicBlockRange(nAll, myIndex, totalWorkers);
          from = range.start;
          to = range.end;
        }
        if (hasRigidBody) {
          for (let k = from; k < to; k++) {
            const entityIndex = bucket[k];
            if (transformActive[entityIndex] === 0) continue;
            rbAx[entityIndex] = 0;
            rbAy[entityIndex] = 0;
            rbAa[entityIndex] = 0;
            scratch[n++] = entityIndex;
          }
        } else {
          // E-218's view, of the bucket: when every entity of this worker's share is active, no copy.
          let viewed = true;
          for (let k = from; k < to; k++) {
            if (transformActive[bucket[k]] === 0) {
              viewed = false;
              break;
            }
          }
          if (viewed) {
            n = to - from;
            const viewFrom = typeInfo._bucketViewFrom;
            if (viewFrom[phase] !== from) {
              typeInfo._bucketViews[phase] = bucket.subarray(from);
              viewFrom[phase] = from;
            }
            list = typeInfo._bucketViews[phase];
          } else {
            for (let k = from; k < to; k++) {
              const entityIndex = bucket[k];
              if (transformActive[entityIndex] === 0) continue;
              scratch[n++] = entityIndex;
            }
          }
        }
      }
      if (n > 0) {
        try {
          typeInfo.ticker.tickAll(list, n, dtRatio, typeInfo.EntityClass);
        } catch (error) {
          reportWorkerError(error, 'tickAll', typeInfo.EntityClass.name);
        }
      }
      packed += n;
    }
    return packed;
  }

  /**
   * E-528: onScreenEnter / onScreenExit for the types without tick() that list CameraInOutListener, a tickAll type
   * among them, after the ticks: this worker's share of each one's active list, split as the tick loops split it (a
   * pinned entity on its worker, the rest by block). A static form runs with no instance; a method makes the instance
   * at the entity's first change. A throw is reported and the pass goes on at the next entity.
   * @param {Uint8Array} transformActive
   * @returns {number} the entities visited of the types without tickAll (tickAll's are counted where it ran)
   */
  _runScreenTypes(transformActive) {
    const types = this.screenTypes;
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const forced = GameObject.forceProcessOnLogicWorker;
    const typeHasForced = GameObject.entityTypeHasForcedLogicWorker;
    // WS-5: the scan kernel's table (-1: the JavaScript loop), written again when a column it names moved. Without the
    // camera's words every entity is on screen (Camera.isOnScreen): the loop.
    if (this._screenScan !== null) this._bindScreenScan();
    const table = Camera._data ? this._screenScanTable : -1;
    let counted = 0;
    for (let t = 0; t < types.length; t++) {
      const info = types[t];
      const list = info.activeList;
      const count = Math.min(list[0], list.length - 1);
      let visited = 0;
      if (totalWorkers > 1 && forced && typeHasForced && typeHasForced[info.entityType]) {
        let idx = 0;
        for (;;) {
          try {
            for (; idx < count; idx++) {
              const e = list[1 + idx];
              if (logicWorkerThatShouldTick(idx, e, totalWorkers, forced) !== myIndex || transformActive[e] === 0) continue;
              this.checkScreenVisibility(e, null);
              visited++;
            }
            break;
          } catch (error) {
            this._entityThrew(error, list[1 + idx], 'onScreenEnter / onScreenExit');
            idx++;
          }
        }
      } else {
        let from = 0;
        let to = count;
        if (totalWorkers > 1) {
          const range = logicBlockRange(count, myIndex, totalWorkers);
          from = range.start;
          to = range.end;
        }
        visited = table >= 0
          ? this._scanScreenList(list, from, to, table, info, transformActive)
          : this._screenListLoop(list, from, to, transformActive);
      }
      if (info.countsVisits) counted += visited;
    }
    return counted;
  }

  /** The screen pass's loop over ids from..to of a type's active list (no kernel): the entities visited. */
  _screenListLoop(list, from, to, transformActive) {
    let visited = 0;
    let idx = from;
    for (;;) {
      try {
        for (; idx < to; idx++) {
          const e = list[1 + idx];
          if (transformActive[e] === 0) continue;
          this.checkScreenVisibility(e, null);
          visited++;
        }
        break;
      } catch (error) {
        this._entityThrew(error, list[1 + idx], 'onScreenEnter / onScreenExit');
        idx++;
      }
    }
    return visited;
  }

  /** WS-5: the screen scan's table (writeScreenScanTable), written again when a column it names is another. */
  _bindScreenScan() {
    const active = Transform.active ?? NO_ACTIVE;
    const x = Transform.x ?? NO_POSE;
    const y = Transform.y ?? NO_POSE;
    const seen = this.previousScreenVisibility;
    if (active === this._screenScanActive && x === this._screenScanX && y === this._screenScanY
      && seen === this._screenScanSeen) return;
    this._screenScanActive = active;
    this._screenScanX = x;
    this._screenScanY = y;
    this._screenScanSeen = seen;
    this._screenScanTable = writeScreenScanTable(this._screenScan, active, x, y, seen);
  }

  /**
   * WS-5: a listener type's ids from..to of its active list through the scan kernel, a chunk at a time. The kernel finds
   * the next entity that crossed the view's edge (what checkScreenVisibility would tell), whether it is on screen, and
   * counts the active ones before it; _tellScreenChange tells it, in the loop's try; the kernel goes on from the next id
   * with what the hook
   * left: the view read again before every call (a hook may move the camera; one that turns it sends the rest to the
   * loop), and the rest of the chunk copied again when the hook changed the type's list (its version moved). So the
   * same entities are told in the same order as _screenListLoop tells them. Where a chunk tells more than half its ids
   * (the camera leapt), the type's next chunks go through the loop, 1, 2, 4 ... 32 of them, before it tries again
   * (`type`'s scanSkip and scanWait, kept between frames). The entities visited, as the loop counts them.
   */
  _scanScreenList(list, from, to, table, type, transformActive) {
    const k = this._screenScan;
    const chunk = k.ids;
    const words = k.table;
    const visitedWord = k.visited;
    const onWord = k.on;
    const versions = GameObject.typeListVersions;
    const entityType = type.entityType;
    let visited = 0;
    let pos = from;
    while (pos < to) {
      const end = pos + SCAN_CHUNK < to ? pos + SCAN_CHUNK : to;
      if (type.scanSkip > 0) {
        type.scanSkip--;
        visited += this._screenListLoop(list, pos, end, transformActive);
        pos = end;
        continue;
      }
      const n = end - pos;
      chunk.set(list.subarray(1 + pos, 1 + end));
      let version = versions !== null ? versions[entityType] : 0;
      let at = 0;
      let told = 0;
      for (;;) {
        const view = Camera._drawnView();
        if (view.rotation) return visited + this._screenListLoop(list, pos + at, to, transformActive);
        const hit = k.scan(table, at, n, view.zoom, view.x, view.y, Camera._canvasWidth, Camera._canvasHeight);
        visited += words[visitedWord];
        if (hit >= n) break;
        told++;
        try {
          this._tellScreenChange(chunk[hit], words[onWord]);
        } catch (error) {
          visited--;
          this._entityThrew(error, list[1 + pos + hit], 'onScreenEnter / onScreenExit');
        }
        at = hit + 1;
        if (versions === null || versions[entityType] !== version) {
          // The hook changed the type's list: the rest of the chunk copied again from it.
          chunk.set(list.subarray(1 + pos + at, 1 + end), at);
          version = versions !== null ? versions[entityType] : 0;
        }
      }
      if (told * 2 > n) {
        type.scanSkip = type.scanWait;
        type.scanWait = type.scanWait < SCAN_WAIT_MAX ? type.scanWait * 2 : SCAN_WAIT_MAX;
      } else {
        type.scanWait = 1;
      }
      pos = end;
    }
    return visited;
  }

  /**
   * tickInterval > 1 without per-frame screen callbacks: one id list per phase (_freshTickBucket keeps the frame's).
   * Phase matches the old countdown: first frame is frameNumber 1, entity i starts at (i % interval) + 1.
   * No alloc on the steady frame.
   */
  /** The tickInterval buckets of a type no entity of which is forced onto a worker (update() sends forced ones elsewhere). */
  _tickIntervalBucket(
    typeInfo, activeList, count, interval, frameNum,
    dtRatio, deltaTime, accTime, transformActive, gameObjects,
    rbAx, rbAy, rbAa, totalWorkers, myIndex
  ) {
    const phase = frameNum % interval;
    this._freshTickBucket(typeInfo, activeList, count, interval, phase);
    // E-364: this frame's bucket is the one _resolveDirections resolves for a directional type.
    typeInfo._bucketFrame = frameNum;

    const list = typeInfo._buckets[phase];
    const nAll = typeInfo._bucketCounts[phase];
    let from = 0;
    let to = nAll;
    if (totalWorkers > 1) {
      const range = logicBlockRange(nAll, myIndex, totalWorkers);
      from = range.start;
      to = range.end;
    }

    if (!typeInfo.hasRigidBody) {
      return this._tickBucketNoBody(list, from, to, dtRatio, deltaTime, accTime, frameNum, transformActive, gameObjects);
    }

    let visited = 0;
    // Same resume-after-the-throw shape as update(): try outside the loop.
    let i = from;
    for (;;) {
      try {
        for (; i < to; i++) {
          const entityIndex = list[i];
          if (transformActive[entityIndex] === 0) continue;
          const obj = gameObjects[entityIndex] ?? this._makeInstance(entityIndex);
          if (!obj || typeof obj.tick !== 'function') continue;
          rbAx[entityIndex] = 0;
          rbAy[entityIndex] = 0;
          rbAa[entityIndex] = 0;
          obj.tick(dtRatio, deltaTime, accTime, frameNum);
          visited++;
        }
        break;
      } catch (error) {
        this._entityThrew(error, list[i], 'tick');
        i++;
      }
    }
    return visited;
  }

  /**
   * The frame's bucket (`phase`) up to date with the type's active list. A change of the list (its count, or the
   * type's list version, E-180) leaves every bucket stale, and a stale one is built on the frame that ticks it: a type
   * born and dying all the time built its `interval` buckets on every frame to read one. That one alone is searched
   * for in the sorted list where that reads less than the walk that builds them all (TICK_BUCKET_SEARCH): on a long
   * interval in a pool that is not nearly empty.
   */
  _freshTickBucket(typeInfo, activeList, count, interval, phase) {
    const versions = GameObject.typeListVersions;
    const ver =
      versions !== null
        ? Atomics.load(versions, typeInfo.entityType)
        : this.queryVersionData
          ? Atomics.load(this.queryVersionData, 0)
          : 0;
    if (typeInfo._bucketStampCount !== count || typeInfo._bucketStampVer !== ver) {
      typeInfo._bucketStampCount = count;
      typeInfo._bucketStampVer = ver;
      this._staleTickBuckets(typeInfo, activeList, interval);
    }
    if (typeInfo._bucketStale[phase] === 0) return;
    const span = count > 0 ? activeList[count] - activeList[1] + 1 : 0;
    if (span * TICK_BUCKET_SEARCH < count * interval) {
      typeInfo._bucketCounts[phase] = fillTickBucket(typeInfo._buckets[phase], activeList, count, interval, phase);
      typeInfo._bucketStale[phase] = 0;
    } else {
      this._rebuildTickBuckets(typeInfo, activeList, count, interval);
    }
  }

  /**
   * Every bucket of the type stale, and its buckets made on first use. A type's ids are contiguous, so a phase has at
   * most one in `interval` of the pool's: that is a bucket's length (each was the pool's: 200 buckets of a pool of
   * 200 000 reserved 153 MB in every logic worker).
   */
  _staleTickBuckets(typeInfo, activeList, interval) {
    const cap = activeList.length > 1 ? activeList.length - 1 : 1;
    if (!typeInfo._buckets || typeInfo._bucketInterval !== interval || cap > typeInfo._bucketCap) {
      const length = Math.ceil(cap / interval);
      const buckets = new Array(interval);
      for (let b = 0; b < interval; b++) buckets[b] = new (EntityIdArray())(length);
      typeInfo._buckets = buckets;
      typeInfo._bucketCounts = new Int32Array(interval);
      typeInfo._bucketStale = new Uint8Array(interval);
      typeInfo._bucketInterval = interval;
      typeInfo._bucketCap = cap;
    }
    typeInfo._bucketStale.fill(1);
  }

  /** Every bucket of the type from one walk of its active list. */
  _rebuildTickBuckets(typeInfo, activeList, count, interval) {
    const buckets = typeInfo._buckets;
    const counts = typeInfo._bucketCounts;
    counts.fill(0);
    for (let idx = 0; idx < count; idx++) {
      const id = activeList[1 + idx];
      const phase = tickBucketPhase(id, interval);
      const n = counts[phase];
      buckets[phase][n] = id;
      counts[phase] = n + 1;
    }
    // A worker other than logic0 may walk the list while logic0 moves its rows, and meet an id twice: no count past a
    // bucket's end (the list's version moves after the edit, and the buckets are built again).
    const room = buckets[0].length;
    for (let b = 0; b < interval; b++) counts[b] = Math.min(counts[b], room);
    typeInfo._bucketStale.fill(0);
  }

  /**
   * The bucket's loop for a type without a RigidBody (E-140): _tickIntervalBucket's, without the acceleration
   * resets.
   */
  _tickBucketNoBody(list, from, to, dtRatio, deltaTime, accTime, frameNum, transformActive, gameObjects) {
    let visited = 0;
    let i = from;
    for (;;) {
      try {
        for (; i < to; i++) {
          const entityIndex = list[i];
          if (transformActive[entityIndex] === 0) continue;
          const obj = gameObjects[entityIndex] ?? this._makeInstance(entityIndex);
          if (!obj || typeof obj.tick !== 'function') continue;
          obj.tick(dtRatio, deltaTime, accTime, frameNum);
          visited++;
        }
        break;
      } catch (error) {
        this._entityThrew(error, list[i], 'tick');
        i++;
      }
    }
    return visited;
  }

  /**
   * update()'s loops over a non-decimated type without a RigidBody (E-140): the same two (forced, block range),
   * calling _tickNonDecimatedOneNoBody. Returns the entities ticked; with detailed stats, leaves their tick time in
   * _lastTickMs.
   */
  _tickNonDecimatedTypeNoBody(
    activeList, count, needsScreenCallbacks, typeForced,
    dtRatio, deltaTime, accTime, frameNum, transformActive, gameObjects,
    totalWorkers, myIndex, forceProcessOnLogicWorker, collectDetailed
  ) {
    let ticked = 0;
    let tickMs = 0;
    if (typeForced && forceProcessOnLogicWorker && totalWorkers > 1) {
      let idx = 0;
      for (;;) {
        try {
          for (; idx < count; idx++) {
            const entityIndex = activeList[1 + idx];
            if (
              logicWorkerThatShouldTick(idx, entityIndex, totalWorkers, forceProcessOnLogicWorker) !== myIndex
            ) {
              continue;
            }
            ticked += this._tickNonDecimatedOneNoBody(
              entityIndex, dtRatio, deltaTime, accTime, frameNum,
              needsScreenCallbacks, transformActive, gameObjects, collectDetailed
            );
            if (collectDetailed) tickMs += this._lastTickMs;
          }
          break;
        } catch (error) {
          this._entityThrew(error, activeList[1 + idx], 'tick');
          idx++;
        }
      }
    } else {
      let from = myIndex;
      let to = count;
      let step = totalWorkers;
      if (totalWorkers > 1) {
        const range = logicBlockRange(count, myIndex, totalWorkers);
        from = range.start;
        to = range.end;
        step = 1;
      }
      let idx = from;
      for (;;) {
        try {
          for (; idx < to; idx += step) {
            const entityIndex = activeList[1 + idx];
            ticked += this._tickNonDecimatedOneNoBody(
              entityIndex, dtRatio, deltaTime, accTime, frameNum,
              needsScreenCallbacks, transformActive, gameObjects, collectDetailed
            );
            if (collectDetailed) tickMs += this._lastTickMs;
          }
          break;
        } catch (error) {
          this._entityThrew(error, activeList[1 + idx], 'tick');
          idx += step;
        }
      }
    }
    if (collectDetailed) this._lastTickMs = tickMs;
    return ticked;
  }

  /** _tickNonDecimatedOne for a type without a RigidBody: no acceleration resets (E-140). */
  _tickNonDecimatedOneNoBody(
    entityIndex,
    dtRatio,
    deltaTime,
    accTime,
    frameNum,
    needsScreenCallbacks,
    transformActive,
    gameObjects,
    collectDetailed
  ) {
    if (collectDetailed) this._lastTickMs = 0;
    if (transformActive[entityIndex] === 0) return 0;
    const obj = gameObjects[entityIndex] ?? this._makeInstance(entityIndex);
    if (!obj || typeof obj.tick !== 'function') return 0;
    if (collectDetailed) {
      const tTick0 = performance.now();
      obj.tick(dtRatio, deltaTime, accTime, frameNum);
      this._lastTickMs = performance.now() - tTick0;
    } else {
      obj.tick(dtRatio, deltaTime, accTime, frameNum);
    }
    if (needsScreenCallbacks) this.checkScreenVisibility(entityIndex, obj);
    return 1;
  }

  _tickNonDecimatedOne(
    entityIndex,
    dtRatio,
    deltaTime,
    accTime,
    frameNum,
    needsScreenCallbacks,
    transformActive,
    gameObjects,
    rbAx,
    rbAy,
    rbAa,
    collectDetailed
  ) {
    if (collectDetailed) this._lastTickMs = 0;
    if (transformActive[entityIndex] === 0) return 0;
    const obj = gameObjects[entityIndex] ?? this._makeInstance(entityIndex);
    if (!obj || typeof obj.tick !== 'function') return 0;
    rbAx[entityIndex] = 0;
    rbAy[entityIndex] = 0;
    rbAa[entityIndex] = 0;
    if (collectDetailed) {
      const tTick0 = performance.now();
      obj.tick(dtRatio, deltaTime, accTime, frameNum);
      this._lastTickMs = performance.now() - tTick0;
    } else {
      obj.tick(dtRatio, deltaTime, accTime, frameNum);
    }
    if (needsScreenCallbacks) this.checkScreenVisibility(entityIndex, obj);
    return 1;
  }

  _tickDecimatedOne(
    entityIndex,
    dtRatio,
    deltaTime,
    accTime,
    frameNum,
    tickInterval,
    needsScreenCallbacks,
    transformActive,
    gameObjects,
    rbAx,
    rbAy,
    rbAa,
    nextTick,
    collectDetailed
  ) {
    if (collectDetailed) {
      this._lastTickMs = 0;
      this._lastDecimateMs = 0;
    }
    if (transformActive[entityIndex] === 0) return 0;
    const obj = gameObjects[entityIndex] ?? this._makeInstance(entityIndex);
    if (!obj || typeof obj.tick !== 'function') return 0;
    const tVisit0 = collectDetailed ? performance.now() : 0;
    if (--nextTick[entityIndex] > 0) {
      if (needsScreenCallbacks) this.checkScreenVisibility(entityIndex, obj);
      if (collectDetailed) this._lastDecimateMs = performance.now() - tVisit0;
      return 1;
    }
    nextTick[entityIndex] = tickInterval;
    rbAx[entityIndex] = 0;
    rbAy[entityIndex] = 0;
    rbAa[entityIndex] = 0;
    obj.tick(dtRatio, deltaTime, accTime, frameNum);
    if (needsScreenCallbacks) this.checkScreenVisibility(entityIndex, obj);
    if (collectDetailed) this._lastTickMs = performance.now() - tVisit0;
    return 1;
  }

  /**
   * Process bullet impact events from misc_worker.
   * Partitioned by targetId % totalWorkers - each worker processes impacts for its entities. N-129: an entity pinned
   * to a worker (forceProcessOnLogicWorker) is shot on that worker, the one that ticks it and runs its other callbacks
   * (_runsCallbacksOf); the modulo sent it to another, whose instance of it is not the one that ticks.
   */
  /**
   * N-129: the impacts published since the last poll. A worker further behind than the ring holds (impactRing.js) runs
   * the newest the ring still has, and says once that it lost the others.
   */
  _pollImpacts() {
    const ring = this._impactRing;
    const end = Atomics.load(ring.header, 0);
    let from = this._impactRead;
    if (end === from) return;
    const pending = (end - from) | 0;
    if (pending > ring.slots || pending < 0) {
      if (!this._impactsLostWarned) {
        this._impactsLostWarned = true;
        console.warn(`[logic] ${pending - ring.slots} bullet impacts lost: this worker fell more than ${ring.slots} impacts behind the misc worker`);
      }
      from = (end - ring.slots) | 0;
    }
    this._impactRead = end;
    this.processImpacts(from, end);
  }

  /** Impacts `from` up to `to` (published counts, int32 that wrap) of the ring at `_impactData`. */
  processImpacts(from, to) {
    if (!this._impactData || from === to) return;
    const impactData = this._impactData;
    const mask = this._impactMask;
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const gameObjects = this.gameObjects;
    const pins = GameObject.forceProcessOnLogicWorker;
    const entityType = Transform.entityType;
    const active = Transform.active;
    const life = Transform.life;
    const staticShot = this.staticHooks.onGotShot;
    const shotMethod = this.gotShotMethodByType;

    for (let c = from; c !== to; c = (c + 1) | 0) {
      const base = (c & mask) * IMPACT_FLOATS;
      const targetId = impactData[base] | 0;
      const pin = pins !== null ? pins[targetId] : -1;
      if (pin >= 0 ? pin !== myIndex : targetId % totalWorkers !== myIndex) continue;
      // It died since it was hit, of the pellet before this one as a rule: the dead are not shot, nor the entity that
      // has the slot now (impactRing.js: the target's life above the shooter's type).
      const typeAndLife = impactData[base + 5] | 0;
      if (active[targetId] !== 1 || (life[targetId] & 0xffff) !== typeAndLife >>> 8) continue;

      const damage = impactData[base + 1];
      const hitX = impactData[base + 2];
      const hitY = impactData[base + 3];
      const ownerId = impactData[base + 4] | 0;
      const shooterEntityType = typeAndLife & 0xff;

      // E-528: the type's static onGotShot, with no instance (an index outside the pools reads undefined: no type).
      const type = entityType[targetId];
      const shot = staticShot[type];
      if (shot != null) {
        try {
          shot.call(this._entityClassByType[type], targetId, damage, hitX, hitY, ownerId, shooterEntityType);
        } catch (error) {
          this._entityThrew(error, targetId, 'onGotShot');
        }
        continue;
      }
      // A class with no onGotShot of its own hears nothing: no instance made to call GameObject's empty one.
      if (shotMethod[type] !== 1) continue;
      const obj = gameObjects[targetId] ?? this._makeInstance(targetId);
      if (obj && obj.onGotShot) {
        try {
          obj.onGotShot(damage, hitX, hitY, ownerId, shooterEntityType);
        } catch (error) {
          this._entityThrew(error, targetId, 'onGotShot');
        }
      }
    }
  }

  /**
   * Process collision callbacks (Unity-style)
   * Determines Enter/Stay/Exit states and calls appropriate callbacks
   * Partitions CALLBACK dispatch across workers using modulo (minEntity % workers == myIndex),
   * but EVERY worker records EVERY pair in its collision set so isCollidingWith()
   * works regardless of which worker ticks the querying entity.
   * OPTIMIZED: Normalized (min,max) ordering - ONE key per collision pair (half the storage)
   * ZERO ALLOC: Cantor pairing (exact float math, no Int32 overflow) + inline min/max, no string concat
   */
  /**
   * Unity-style Enter/Stay/Exit from Box2D begin/end (Delta Stay).
   */
  processCollisionCallbacks() {
    if (this.anyTypeNeedsCollisions) {
      if (this.useBox2dContacts) this._processBox2dCollisionCallbacks();
      if (this.useBox2dHits) this._processBox2dHitCallbacks();
    }
    if (this._hearsJointBreaks()) {
      this._processBox2dJointBreakCallbacks();
    }
  }

  /**
   * Drain contact-hit ring (opt-in Collider.enableHitEvents) — same worker
   * partition + gen-validation rules as begin/end contacts.
   */
  _processBox2dHitCallbacks() {
    const result = drainContactHitRing(
      this.box2dHitRingI32,
      this.box2dHitRingF32,
      this.box2dHitCursor,
      this._onHitRingEvent,
    );
    this.box2dHitCursor = result.nextCursor;
  }

  _onHitRingEvent(a, b, genA, genB, px, py, nx, ny, speed) {
    if (this._entityGen(a) !== (genA | 0) || this._entityGen(b) !== (genB | 0)) return;
    if (!Transform.active[a] || !Transform.active[b]) return;
    const minE = a < b ? a : b;
    const runA = this._runsCallbacksOf(a, minE);
    const runB = this._runsCallbacksOf(b, minE);
    if (!runA && !runB) return;
    const entityType = Transform.entityType;
    const collisionFlags = this.collisionListenerByType;
    const gameObjects = this.gameObjects;
    const aFlags = runA ? collisionFlags[entityType[a]] : 0;
    const bFlags = runB ? collisionFlags[entityType[b]] : 0;
    // A throw is caught per call so the ring drain still advances its cursor. E-528: a type's static form (its flag
    // says so), with no instance, else the instance's method.
    if (aFlags !== 0) {
      try {
        if ((aFlags & HIT_STATIC) !== 0) {
          const type = entityType[a];
          this.staticHooks.onCollisionHit[type].call(this._entityClassByType[type], a, b, px, py, nx, ny, speed);
        } else if ((aFlags & HIT_METHOD) !== 0) {
          (gameObjects[a] ?? this._makeInstance(a))?.onCollisionHit(b, px, py, nx, ny, speed);
        }
      } catch (error) {
        this._entityThrew(error, a, 'onCollisionHit');
      }
    }
    if (bFlags !== 0) {
      try {
        if ((bFlags & HIT_STATIC) !== 0) {
          const type = entityType[b];
          this.staticHooks.onCollisionHit[type].call(this._entityClassByType[type], b, a, px, py, -nx, -ny, speed);
        } else if ((bFlags & HIT_METHOD) !== 0) {
          (gameObjects[b] ?? this._makeInstance(b))?.onCollisionHit(a, px, py, -nx, -ny, speed);
        }
      } catch (error) {
        this._entityThrew(error, b, 'onCollisionHit');
      }
    }
  }

  /** Every worker with someone to tell; worker 0 always, because a joint that broke leaves the pool here (N-558). */
  _hearsJointBreaks() {
    return this.useBox2dJointBreaks && (this.anyTypeNeedsJointBreaks || this.workerIndex === 0);
  }

  /**
   * Drain joint-break ring — same worker partition + gen-validation rules as contacts.
   * Dispatch only to entity types with JointBreakListener.
   */
  _processBox2dJointBreakCallbacks() {
    const result = drainJointBreakRing(
      this.box2dJointBreakRingI32,
      this.box2dJointBreakCursor,
      this._onJointBreakRingEvent,
    );
    this.box2dJointBreakCursor = result.nextCursor;
  }

  _onJointBreakRingEvent(jointIndex, entityA, entityB, genA, genB, revision) {
    Joint._removeMade(jointIndex, revision);
    if (this._entityGen(entityA) !== (genA | 0) || this._entityGen(entityB) !== (genB | 0)) return;
    if (!Transform.active[entityA] || !Transform.active[entityB]) return;
    const minE = entityA < entityB ? entityA : entityB;
    const runA = this._runsCallbacksOf(entityA, minE);
    const runB = this._runsCallbacksOf(entityB, minE);
    if (!runA && !runB) return;
    const entityType = Transform.entityType;
    const jointBreakFlags = this.jointBreakListenerByType;
    const gameObjects = this.gameObjects;
    const aListens = runA && jointBreakFlags[entityType[entityA]];
    const bListens = runB && jointBreakFlags[entityType[entityB]];
    if (!aListens && !bListens) return;
    // E-528: a type's static form, with no instance, else the instance's method.
    const staticBreak = this.staticHooks.onJointBreak;
    if (aListens) {
      try {
        const typeA = entityType[entityA];
        const breakA = staticBreak[typeA];
        if (breakA !== null) breakA.call(this._entityClassByType[typeA], entityA, jointIndex, entityA, entityB);
        else (gameObjects[entityA] ?? this._makeInstance(entityA))?.onJointBreak(jointIndex, entityA, entityB);
      } catch (error) {
        this._entityThrew(error, entityA, 'onJointBreak');
      }
    }
    if (bListens) {
      try {
        const typeB = entityType[entityB];
        const breakB = staticBreak[typeB];
        if (breakB !== null) breakB.call(this._entityClassByType[typeB], entityB, jointIndex, entityA, entityB);
        else (gameObjects[entityB] ?? this._makeInstance(entityB))?.onJointBreak(jointIndex, entityA, entityB);
      } catch (error) {
        this._entityThrew(error, entityB, 'onJointBreak');
      }
    }
  }

  /**
   * DX-QUERYHOOK: one answer of this worker's query ring (its hits already in this._queryHits): the entity's
   * onPhysicsQuery(requestId, count, hits), the static form with no instance (E-528). None when the entity despawned
   * (or its slot was reused) since it asked: its life moved.
   */
  _onPhysicsQueryAnswer(entity, life, requestId, count) {
    if (Transform.active[entity] !== 1 || Transform.life[entity] !== life) return;
    const type = Transform.entityType[entity];
    const onPhysicsQuery = this.staticHooks.onPhysicsQuery[type];
    try {
      if (onPhysicsQuery !== null) {
        onPhysicsQuery.call(this._entityClassByType[type], entity, requestId, count, this._queryHits);
      } else {
        const obj = this.gameObjects[entity] ?? this._makeInstance(entity);
        if (obj) obj.onPhysicsQuery(requestId, count, this._queryHits);
      }
    } catch (error) {
      this._entityThrew(error, entity, 'onPhysicsQuery');
    }
  }

  /**
   * One inbox record (messageRing.js): dropped if its target despawned since it was sent. sendFast's numbers arrive as
   * the number it was given, or as the ring's Float64Array of their count (valid during onMessage); a tween end is the
   * engine's (onTweenEnd).
   */
  _onMessageEvent(target, gen, kind, numbers) {
    if (Transform.active[target] === 0 || Messages.spawnGen[target] !== gen) {
      // N-507: stamped while the target was reserved (never equal to a generation): held until it is active, or dropped.
      if (gen >= MESSAGE_STAMP_PENDING) this._pendingFast(target, gen, kind, numbers);
      return;
    }
    const type = Transform.entityType[target];
    if (kind === MESSAGE_KIND_TWEEN_END) {
      this._onTweenEnd(target, type, numbers[0] | 0);
      return;
    }
    this._deliverMessage(target, type, kind === MESSAGE_KIND_NUMBER ? numbers[0] : numbers);
  }

  /**
   * DX-MESSAGES: the send() copies that reached this worker since its last frame (Messages.queue), in the order they
   * came, each dropped if its target despawned since it was sent. One sent from a delivery waits for the next frame.
   * N-507: the ones held for targets that were not active yet go first; one stamped while its target was reserved is
   * held until the target is active.
   */
  _deliverSends() {
    const queue = Messages.queue;
    const n = queue.length;
    if (Messages.heldSends.length !== 0) this._releaseHeldSends();
    const spawnGen = Messages.spawnGen;
    for (let k = 0; k < n; k++) {
      const envelope = queue[k];
      const target = envelope.target;
      if (Transform.active[target] === 0 || spawnGen[target] !== envelope.gen) {
        if (envelope.gen >= MESSAGE_STAMP_PENDING) this._pendingSend(envelope);
        continue;
      }
      this._deliverMessage(target, Transform.entityType[target], envelope.data);
    }
    queue.splice(0, n);
  }

  /**
   * N-507: what becomes of a message stamped while `target` was reserved. Dropped when that life ended (a despawn, or a
   * spawn undone: the generation went past it); held while the target is not active, or while messages of the same
   * kind sent to it earlier still wait (`behind`), so one sender's keep their order; delivered once it is active.
   * @param {number} target
   * @param {number} stamp - the sender's: the reserved generation with MESSAGE_STAMP_PENDING
   * @param {boolean} behind
   */
  _pendingFate(target, stamp, behind) {
    const gen = stamp & 0xffff;
    const now = Messages.spawnGen[target];
    if (now !== gen && now !== ((gen + 1) & 0xffff)) return FATE_DROP;
    if (behind || Transform.active[target] === 0) return FATE_HOLD;
    return FATE_DELIVER;
  }

  /** N-507: an inbox record stamped while its target was reserved. */
  _pendingFast(target, stamp, kind, numbers) {
    const fate = this._pendingFate(target, stamp, Messages.heldFastByTarget.has(target));
    if (fate === FATE_DELIVER) this._deliverRecord(target, kind, numbers);
    else if (fate === FATE_HOLD) this._holdFast(target, stamp, kind, numbers, 0);
  }

  /** An inbox record's delivery, for live entity `target`: onTweenEnd for the engine's, else onMessage. */
  _deliverRecord(target, kind, numbers) {
    const type = Transform.entityType[target];
    if (kind === MESSAGE_KIND_TWEEN_END) this._onTweenEnd(target, type, numbers[0] | 0);
    else this._deliverMessage(target, type, kind === MESSAGE_KIND_NUMBER ? numbers[0] : numbers);
  }

  /**
   * N-507: hold an inbox record (its numbers copied into the hold's ring, as large as the inbox, made on the first one),
   * `frames` the frames it waited so far. A full hold warns once and drops.
   * @returns {boolean} false when it was dropped
   */
  _holdFast(target, stamp, kind, numbers, frames) {
    if (Messages.heldI32.length === 0) Messages.makeHold(this.workerIndex);
    const word = kind | (frames << HELD_FRAMES_SHIFT);
    if (!pushMessage(Messages.heldI32, Messages.heldF64, target, stamp, word, numbers, numbers.length)) {
      if (!Messages._warnedHoldFull) {
        Messages._warnedHoldFull = true;
        console.warn(
          `WeedJS: logic${this.workerIndex} holds sendFast messages for entities that are not active yet, and their ` +
            `room is full (logic.messageInboxNumbers = ${Messages.heldI32[MESSAGE_HDR_NUMBERS]}); more are dropped ` +
            'until those are delivered.'
        );
      }
      return false;
    }
    Messages.heldFastCount++;
    countHeld(Messages.heldFastByTarget, target, 1);
    return true;
  }

  /** N-507: the held inbox records, at the start of this frame's delivery: each delivered, held again or dropped. */
  _releaseHeldFast() {
    Messages.heldAgain.clear();
    drainMessages(Messages.heldI32, Messages.heldF64, Messages.views, this._onHeldFastEvent);
  }

  /** One held inbox record (_releaseHeldFast); `word` holds its kind and the frames it waited. */
  _onHeldFastEvent(target, stamp, word, numbers) {
    Messages.heldFastCount--;
    countHeld(Messages.heldFastByTarget, target, -1);
    const kind = word & HELD_KIND_MASK;
    const fate = this._pendingFate(target, stamp, Messages.heldAgain.has(target));
    if (fate === FATE_DELIVER) {
      this._deliverRecord(target, kind, numbers);
    } else if (fate === FATE_HOLD) {
      const frames = (word >> HELD_FRAMES_SHIFT) + 1;
      if (frames >= MESSAGE_HOLD_FRAMES) {
        this._holdExpired(target, frames);
        return;
      }
      // Its later ones wait behind it this frame, even if the target turned active meanwhile.
      Messages.heldAgain.add(target);
      this._holdFast(target, stamp, kind, numbers, frames);
    }
  }

  /** N-507: a send() envelope stamped while its target was reserved. */
  _pendingSend(envelope) {
    const target = envelope.target;
    const fate = this._pendingFate(target, envelope.gen, Messages.heldSendByTarget.has(target));
    if (fate === FATE_DELIVER) {
      this._deliverMessage(target, Transform.entityType[target], envelope.data);
    } else if (fate === FATE_HOLD) {
      Messages.heldSends.push(envelope);
      Messages.heldSendFrames.push(0);
      countHeld(Messages.heldSendByTarget, target, 1);
    }
  }

  /** N-507: the held send() envelopes, in the order they came: each delivered, held again or dropped. */
  _releaseHeldSends() {
    const held = Messages.heldSends;
    const waited = Messages.heldSendFrames;
    const again = Messages.heldAgain;
    again.clear();
    const n = held.length;
    let kept = 0;
    for (let k = 0; k < n; k++) {
      const envelope = held[k];
      const target = envelope.target;
      const fate = this._pendingFate(target, envelope.gen, again.has(target));
      if (fate === FATE_HOLD) {
        const frames = waited[k] + 1;
        if (frames < MESSAGE_HOLD_FRAMES) {
          held[kept] = envelope;
          waited[kept] = frames;
          kept++;
          again.add(target);
          continue;
        }
        this._holdExpired(target, frames);
      }
      countHeld(Messages.heldSendByTarget, target, -1);
      if (fate === FATE_DELIVER) this._deliverMessage(target, Transform.entityType[target], envelope.data);
    }
    held.length = kept;
    waited.length = kept;
  }

  /** N-507: a held message whose target never became active: dropped, said once. */
  _holdExpired(target, frames) {
    if (Messages._warnedHoldExpired) return;
    Messages._warnedHoldExpired = true;
    console.warn(
      `WeedJS: a message to entity ${target} waited ${frames} frames on logic${this.workerIndex} for its spawn to finish ` +
        'and was dropped: the entity never became active.'
    );
  }

  /** A message for live entity `target`: its type's onMessage(data), the static form with no instance (E-528). */
  _deliverMessage(target, type, data) {
    if (this.messageListenerByType[type] !== 1) return;
    const onMessage = this.staticHooks.onMessage[type];
    try {
      if (onMessage !== null) {
        onMessage.call(this._entityClassByType[type], target, data);
      } else {
        const obj = this.gameObjects[target] ?? this._makeInstance(target);
        if (obj) obj.onMessage(data);
      }
    } catch (error) {
      this._entityThrew(error, target, 'onMessage');
    }
  }

  /** DX-TWEENEND: the engine record a tween's end left on this inbox (Tween._cycleEnd): the entity's onTweenEnd(slot). */
  _onTweenEnd(target, type, slot) {
    if (Tween.endHookByType[type] !== 1) return;
    // E-528: the type's static form, with no instance, else the instance's method.
    const onTweenEnd = this.staticHooks.onTweenEnd[type];
    try {
      if (onTweenEnd !== null) {
        onTweenEnd.call(this._entityClassByType[type], target, slot);
      } else {
        const obj = this.gameObjects[target] ?? this._makeInstance(target);
        if (obj) obj.onTweenEnd(slot);
      }
    } catch (error) {
      this._entityThrew(error, target, 'onTweenEnd');
    }
  }

  /**
   * DX-DIRSPRITE: each directional entity's drawn direction, after the ticks: its facing from its velocity or rotation,
   * the animation of that direction, and onDirectionChanged when it changed; DX-LPCFACING: a .lpc character's the same
   * way, through its type's component (DirectionalSprite or LpcAnimComponent). Split among the workers as the ticks are,
   * so the worker that ticked an entity resolves it. E-364: a type that ticks every N frames through its buckets
   * resolves the entities it ticked this frame, so each one on its own tick frames (its setters still resolve at once).
   * @param {number} frameNum the frame update() ticked
   */
  _resolveDirections(frameNum) {
    const types = this.directionalTypes;
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const forced = GameObject.forceProcessOnLogicWorker;
    const typeHasForced = GameObject.entityTypeHasForcedLogicWorker;
    // WS-1: each facing component's scan table (-1: its JavaScript loops), written again when a column it names moved.
    if (this._facingScan !== null) this._bindFacingScan();
    const tables = this._facingScanTables;
    // N-214: each entity loop is a method of its own. Called once a frame, this one went to OSR inside an entity loop
    // and deopted each time the type loop moved on ("exit from OSR'd inner loop", every frame in Predator).
    for (let t = 0; t < types.length; t++) {
      const info = types[t];
      const hook = info.hook;
      const C = info.component;
      const decimated = info.decimated;
      // A type that hears onDirectionChanged runs its game's code inside the pass, which may change an entity the scan
      // already left out: its loops stay JavaScript's.
      const table = hook ? -1 : tables[C === DirectionalSprite ? 0 : 1];
      if (decimated !== null && decimated._bucketFrame === frameNum) {
        const phase = frameNum % decimated.tickInterval;
        const nAll = decimated._bucketCounts[phase];
        let from = 0;
        let to = nAll;
        if (totalWorkers > 1) {
          const range = logicBlockRange(nAll, myIndex, totalWorkers);
          from = range.start;
          to = range.end;
        }
        if (table >= 0) this._scanDirections(decimated._buckets[phase], 0, from, to, C, table, info);
        else this._resolveBucketDirections(decimated._buckets[phase], from, to, hook, C);
        continue;
      }
      const list = info.activeList;
      const count = Math.min(list[0], list.length - 1);
      if (totalWorkers > 1 && forced && typeHasForced && typeHasForced[info.entityType]) {
        this._resolveForcedDirections(list, count, hook, forced, C);
        continue;
      }
      let from = 0;
      let to = count;
      if (totalWorkers > 1) {
        const range = logicBlockRange(count, myIndex, totalWorkers);
        from = range.start;
        to = range.end;
      }
      if (table >= 0) this._scanDirections(list, 1, from, to, C, table, info);
      else this._resolveListDirections(list, from, to, hook, C);
    }
  }

  /**
   * WS-1: the facing scan's tables for DirectionalSprite and LpcAnimComponent (writeFacingScanTable), written again when
   * a column they name is another than the one they were written for.
   */
  _bindFacingScan() {
    const active = Transform.active;
    const body = RigidBody.active ?? NO_BODY;
    const vx = RigidBody.vx ?? NO_VELOCITY;
    const ds = DirectionalSprite.facingFrom ?? NO_BODY;
    const lpc = LpcAnimComponent.facingFrom ?? NO_BODY;
    if (active === this._facingScanActive && body === this._facingScanBody && vx === this._facingScanVx
      && ds === this._facingScanDs && lpc === this._facingScanLpc) return;
    this._facingScanActive = active;
    this._facingScanBody = body;
    this._facingScanVx = vx;
    this._facingScanDs = ds;
    this._facingScanLpc = lpc;
    const k = this._facingScan;
    const vy = RigidBody.vy;
    this._facingScanTables[0] = writeFacingScanTable(k, 0, DirectionalSprite, active, RigidBody.active, RigidBody.vx, vy);
    this._facingScanTables[1] = writeFacingScanTable(k, 1, LpcAnimComponent, active, RigidBody.active, RigidBody.vx, vy);
  }

  /**
   * WS-1: a hook-less type's ids from..to of `ids` (its active list from entry `skip`, or a bucket from 0) through the
   * scan kernel, a chunk at a time: the kernel leaves out the inactive entities and those that stand in the direction
   * already heard of (for which _resolveListDirections does nothing), _resolveKeptDirections the rest. Where the kernel
   * keeps more than half a chunk (a crowd that walks), the type's next chunks go without it (_resolveBucketDirections on
   * the same ids), 1, 2, 4 ... up to 32 of them before it tries again (`type`'s scanSkip and scanWait, kept between frames).
   */
  _scanDirections(ids, skip, from, to, C, table, type) {
    const k = this._facingScan;
    const chunk = k.ids;
    for (let pos = from; pos < to; pos += SCAN_CHUNK) {
      const end = pos + SCAN_CHUNK < to ? pos + SCAN_CHUNK : to;
      if (type.scanSkip > 0) {
        type.scanSkip--;
        this._resolveBucketDirections(ids, skip + pos, skip + end, false, C);
        continue;
      }
      chunk.set(ids.subarray(skip + pos, skip + end));
      const kept = k.scan(table, end - pos);
      if (kept * 2 > end - pos) {
        type.scanSkip = type.scanWait;
        type.scanWait = type.scanWait < SCAN_WAIT_MAX ? type.scanWait * 2 : SCAN_WAIT_MAX;
      } else {
        type.scanWait = 1;
      }
      this._resolveKeptDirections(k.out, kept, C);
    }
  }

  /** WS-1: the ids the scan kept, out[0..kept), as _resolveListDirections resolves them (its type has no hook). */
  _resolveKeptDirections(out, kept, C) {
    const active = Transform.active;
    const directionIndex = C.directionIndex;
    const notified = C.notified;
    const facingFrom = C.facingFrom;
    const body = RigidBody.active;
    const vx = RigidBody.vx;
    const vy = RigidBody.vy;
    for (let j = 0; j < kept; j++) {
      const e = out[j];
      if (active[e] === 0) continue;
      // E-597: one that stands keeps its direction (STAND_VELOCITY).
      if (facingFrom[e] === STAND_VELOCITY && body[e] !== 0 && directionIndex[e] !== STAND_NONE
        && !(vx[e] * vx[e] + vy[e] * vy[e] > STAND_SPEED2)) {
        if (directionIndex[e] !== notified[e]) this._directionChanged(e, false, C);
        continue;
      }
      C.resolve(e);
      if (directionIndex[e] !== notified[e]) this._directionChanged(e, false, C);
    }
  }

  /** A decimated type's bucket this frame, entities from..to (_resolveDirections); C its facing component. */
  _resolveBucketDirections(bucket, from, to, hook, C) {
    const active = Transform.active;
    const directionIndex = C.directionIndex;
    const notified = C.notified;
    const facingFrom = C.facingFrom;
    const body = RigidBody.active ?? null;
    const vx = RigidBody.vx;
    const vy = RigidBody.vy;
    for (let k = from; k < to; k++) {
      const e = bucket[k];
      if (active[e] === 0) continue;
      // E-597: one that stands keeps its direction (STAND_VELOCITY).
      if (facingFrom[e] === STAND_VELOCITY && body !== null && body[e] !== 0 && directionIndex[e] !== STAND_NONE
        && !(vx[e] * vx[e] + vy[e] * vy[e] > STAND_SPEED2)) {
        if (directionIndex[e] !== notified[e]) this._directionChanged(e, hook, C);
        continue;
      }
      C.resolve(e);
      if (directionIndex[e] !== notified[e]) this._directionChanged(e, hook, C);
    }
  }

  /** A type with entities forced onto workers: this worker's share of its active list (_resolveDirections). */
  _resolveForcedDirections(list, count, hook, forced, C) {
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const active = Transform.active;
    const directionIndex = C.directionIndex;
    const notified = C.notified;
    const facingFrom = C.facingFrom;
    const body = RigidBody.active ?? null;
    const vx = RigidBody.vx;
    const vy = RigidBody.vy;
    for (let idx = 0; idx < count; idx++) {
      const e = list[1 + idx];
      if (logicWorkerThatShouldTick(idx, e, totalWorkers, forced) !== myIndex || active[e] === 0) continue;
      // E-597: one that stands keeps its direction (STAND_VELOCITY).
      if (facingFrom[e] === STAND_VELOCITY && body !== null && body[e] !== 0 && directionIndex[e] !== STAND_NONE
        && !(vx[e] * vx[e] + vy[e] * vy[e] > STAND_SPEED2)) {
        if (directionIndex[e] !== notified[e]) this._directionChanged(e, hook, C);
        continue;
      }
      C.resolve(e);
      if (directionIndex[e] !== notified[e]) this._directionChanged(e, hook, C);
    }
  }

  /** A type's active list, entries from..to (_resolveDirections). */
  _resolveListDirections(list, from, to, hook, C) {
    const active = Transform.active;
    const directionIndex = C.directionIndex;
    const notified = C.notified;
    const facingFrom = C.facingFrom;
    const body = RigidBody.active ?? null;
    const vx = RigidBody.vx;
    const vy = RigidBody.vy;
    for (let idx = from; idx < to; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0) continue;
      // E-597: one that stands keeps its direction (STAND_VELOCITY).
      if (facingFrom[e] === STAND_VELOCITY && body !== null && body[e] !== 0 && directionIndex[e] !== STAND_NONE
        && !(vx[e] * vx[e] + vy[e] * vy[e] > STAND_SPEED2)) {
        if (directionIndex[e] !== notified[e]) this._directionChanged(e, hook, C);
        continue;
      }
      C.resolve(e);
      if (directionIndex[e] !== notified[e]) this._directionChanged(e, hook, C);
    }
  }

  /** The direction entity e draws (C's, its facing component) is not the one its game heard of: tell it (onDirectionChanged). */
  _directionChanged(e, hook, C) {
    const k = C.directionIndex[e];
    C.notified[e] = k;
    if (!hook || k === NO_DIRECTION) return;
    // E-528: the type's static form, with no instance, else the instance's method.
    const type = Transform.entityType[e];
    const onDirectionChanged = this.staticHooks.onDirectionChanged[type];
    try {
      if (onDirectionChanged !== null) {
        onDirectionChanged.call(this._entityClassByType[type], e, C.directionName(e));
      } else {
        const obj = this.gameObjects[e] ?? this._makeInstance(e);
        if (obj) obj.onDirectionChanged(C.directionName(e));
      }
    } catch (error) {
      this._entityThrew(error, e, 'onDirectionChanged');
    }
  }

  /**
   * DX-GPUANIM: a sprite animation or an Adobe clip played once ends when its clock passes its last frame
   * (src/util/animationClock.js), drawn or not: onAnimationEnd once a play. After the ticks and the directions, split among the workers as the ticks
   * are (an entity forced onto a worker is that worker's; a type that ticks every N frames, the entities it ticked this
   * frame), so the worker that ticked an entity tells it. Its animationEndSeen takes the play's start + 1 through a
   * compare-exchange, so one worker tells a play once even if the lists moved it; another play (setAnimation, a sheet,
   * a spawn) has another start. Not through the message inboxes: the active lists split the work, where the inboxes'
   * rule (entity % workers) would have every worker walk every list.
   * @param {number} frameNum the frame update() ticked
   */
  _scanAnimationEnds(frameNum) {
    const types = this.animEndTypes;
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const forced = GameObject.forceProcessOnLogicWorker;
    const typeHasForced = GameObject.entityTypeHasForcedLogicWorker;
    const now = clockNow();
    // WS-4: each kind's end scan table (-1: its JavaScript loops), written again when a column it names moved.
    if (this._animScan !== null) this._bindAnimScan();
    const tables = this._animScanTables;
    for (let t = 0; t < types.length; t++) {
      const info = types[t];
      const decimated = info.decimated;
      // The kind's scan table: 0 sprites, 1 Adobe clips, 2 .lpc actions.
      const kind = info.lpc ? 2 : info.adobe ? 1 : 0;
      const table = tables[kind];
      if (decimated !== null && decimated._bucketFrame === frameNum) {
        const phase = frameNum % decimated.tickInterval;
        const nAll = decimated._bucketCounts[phase];
        let from = 0;
        let to = nAll;
        if (totalWorkers > 1) {
          const range = logicBlockRange(nAll, myIndex, totalWorkers);
          from = range.start;
          to = range.end;
        }
        const bucket = decimated._buckets[phase];
        if (info.lpc) {
          if (info.events) {
            if (tables[3] >= 0) this._scanEvents(bucket, 0, from, to, now, tables[3]);
            else this._scanBucketLpcEvents(bucket, from, to, now);
          }
          if (!info.end) continue;
          if (table >= 0) this._scanEnds(bucket, 0, from, to, now, kind, table, info);
          else this._scanBucketLpcEnds(bucket, from, to, now);
        } else if (table >= 0) this._scanEnds(bucket, 0, from, to, now, kind, table, info);
        else if (info.adobe) this._scanBucketAdobeEnds(bucket, from, to, now);
        else this._scanBucketAnimationEnds(bucket, from, to, now);
        continue;
      }
      const list = info.activeList;
      const count = Math.min(list[0], list.length - 1);
      if (totalWorkers > 1 && forced && typeHasForced && typeHasForced[info.entityType]) {
        if (info.lpc) {
          if (info.events) this._scanForcedLpcEvents(list, count, forced, now);
          if (info.end) this._scanForcedLpcEnds(list, count, forced, now);
        } else if (info.adobe) this._scanForcedAdobeEnds(list, count, forced, now);
        else this._scanForcedAnimationEnds(list, count, forced, now);
        continue;
      }
      let from = 0;
      let to = count;
      if (totalWorkers > 1) {
        const range = logicBlockRange(count, myIndex, totalWorkers);
        from = range.start;
        to = range.end;
      }
      if (info.lpc) {
        if (info.events) {
          if (tables[3] >= 0) this._scanEvents(list, 1, from, to, now, tables[3]);
          else this._scanListLpcEvents(list, from, to, now);
        }
        if (!info.end) continue;
        if (table >= 0) this._scanEnds(list, 1, from, to, now, kind, table, info);
        else this._scanListLpcEnds(list, from, to, now);
      } else if (table >= 0) this._scanEnds(list, 1, from, to, now, kind, table, info);
      else if (info.adobe) this._scanListAdobeEnds(list, from, to, now);
      else this._scanListAnimationEnds(list, from, to, now);
    }
  }

  /**
   * WS-4: the end scan's tables for sprites, Adobe clips and .lpc actions (writeAnimScanTable), written again when a
   * column they name is another than the one they were written for.
   */
  _bindAnimScan() {
    const active = Transform.active ?? NO_LOOP;
    const sprite = SpriteRenderer.loop ?? NO_LOOP;
    const adobe = AdobeAnimComponent.loop ?? NO_LOOP;
    const lpc = LpcAnimComponent.loop ?? NO_LOOP;
    if (active === this._animScanActive && sprite === this._animScanSprite && adobe === this._animScanAdobe
      && lpc === this._animScanLpc) return;
    this._animScanActive = active;
    this._animScanSprite = sprite;
    this._animScanAdobe = adobe;
    this._animScanLpc = lpc;
    const k = this._animScan;
    const S = SpriteRenderer;
    const A = AdobeAnimComponent;
    const L = LpcAnimComponent;
    const tables = this._animScanTables;
    tables[0] = writeAnimScanTable(k, END_SCAN_TABLE, S.loop, S.animationRate, S.animationStart, S.animationEndSeen);
    tables[1] = writeAnimScanTable(k, END_SCAN_TABLE + 1, A.loop, A.animationRate, A.animationStart, A.animationEndSeen);
    tables[2] = writeAnimScanTable(k, END_SCAN_TABLE + 2, L.loop, L.animationRate, L.animationStart, L.animationEndSeen);
    tables[3] = writeEventScanTable(k, EVENT_SCAN_TABLE, Transform.active, L.active, L.animationRate, L.animationStart,
      L.eventStart, L.eventUnits, L.eventNext);
  }

  /**
   * WS-4: a type's ids from..to of `ids` (its active list from entry `skip`, or a bucket from 0) through the end scan
   * kernel (`kind` 0 sprites, 1 Adobe clips, 2 .lpc actions; `table` its table), a chunk at a time: the kernel leaves
   * out what cannot end this frame (looping, a frozen clock, its end told), _endKept… tests the rest, in list order. An
   * end told runs the game's onAnimationEnd, which may change any entity: the chunk's ids past that one are scanned again
   * (END_WINDOW of them, then twice as many each time none ends), so each id is tested after every hook before it, as
   * the JavaScript loop tests it. Where the kernel keeps more than half a chunk (a crowd playing once), or ends are told
   * so thick in it (END_TELLS_MAX) that the scans again cost more than they save, the type's next chunks go without it
   * (_scanBucket…Ends on the same ids), 1, 2, 4 ... up to 32 of them before it tries again (`type`'s scanSkip and
   * scanWait, kept between frames).
   */
  _scanEnds(ids, skip, from, to, now, kind, table, type) {
    const k = this._animScan;
    const chunk = k.ids;
    const out = k.out;
    const scan = kind === 0 ? k.spriteScan : k.clipScan;
    for (let pos = from; pos < to; pos += SCAN_CHUNK) {
      const end = pos + SCAN_CHUNK < to ? pos + SCAN_CHUNK : to;
      if (type.scanSkip > 0) {
        type.scanSkip--;
        if (kind === 0) this._scanBucketAnimationEnds(ids, skip + pos, skip + end, now);
        else if (kind === 1) this._scanBucketAdobeEnds(ids, skip + pos, skip + end, now);
        else this._scanBucketLpcEnds(ids, skip + pos, skip + end, now);
        continue;
      }
      const n = end - pos;
      chunk.set(ids.subarray(skip + pos, skip + end));
      let first = 0;
      let window = n;
      let tells = 0;
      // Whether the chunk went without a back-off: then the type's next back-off waits 1 chunk again.
      let quiet = true;
      while (first < n) {
        const last = first + window < n ? first + window : n;
        const kept = scan(table, first, last);
        if (first === 0 && kept * 2 > n) {
          quiet = false;
          type.scanSkip = type.scanWait;
          type.scanWait = type.scanWait < SCAN_WAIT_MAX ? type.scanWait * 2 : SCAN_WAIT_MAX;
        }
        const told = kind === 0 ? this._endKeptSprites(chunk, out, kept, now)
          : kind === 1 ? this._endKeptAdobe(chunk, out, kept, now) : this._endKeptLpc(chunk, out, kept, now);
        if (told < 0) {
          first = last;
          window += window;
        } else if (++tells < END_TELLS_MAX) {
          first = told + 1;
          window = END_WINDOW;
        } else {
          // Ends this thick cost more scans again than the kernel saves: the chunk's rest and the next chunks without it.
          if (quiet) {
            quiet = false;
            type.scanSkip = type.scanWait;
            type.scanWait = type.scanWait < SCAN_WAIT_MAX ? type.scanWait * 2 : SCAN_WAIT_MAX;
          }
          if (kind === 0) this._scanBucketAnimationEnds(chunk, told + 1, n, now);
          else if (kind === 1) this._scanBucketAdobeEnds(chunk, told + 1, n, now);
          else this._scanBucketLpcEnds(chunk, told + 1, n, now);
          break;
        }
      }
      if (quiet) type.scanWait = 1;
    }
  }

  /**
   * WS-4: the places the end scan kept, out[0..kept) of `chunk`, tested and ended as _scanListAnimationEnds does; the
   * place of the first end told (its hook ran: the scan's later verdicts may be stale), or -1.
   */
  _endKeptSprites(chunk, out, kept, now) {
    const active = Transform.active;
    const loop = SpriteRenderer.loop;
    const animated = SpriteRenderer.isAnimated;
    for (let j = 0; j < kept; j++) {
      const p = out[j];
      const e = chunk[p];
      if (active[e] === 0 || loop[e] === 1 || animated[e] === 0) continue;
      if (this._animationEndAt(e, now) !== 0) return p;
    }
    return -1;
  }

  /** WS-4: _endKeptSprites' copy for Adobe clips (_scanListAdobeEnds' test, _adobeEndAt). */
  _endKeptAdobe(chunk, out, kept, now) {
    const active = Transform.active;
    const adobe = AdobeAnimComponent.active;
    const loop = AdobeAnimComponent.loop;
    for (let j = 0; j < kept; j++) {
      const p = out[j];
      const e = chunk[p];
      if (active[e] === 0 || adobe[e] === 0 || loop[e] !== 0) continue;
      if (this._adobeEndAt(e, now) !== 0) return p;
    }
    return -1;
  }

  /** WS-4: _endKeptSprites' copy for .lpc actions (_scanListLpcEnds' test, _lpcEndAt). */
  _endKeptLpc(chunk, out, kept, now) {
    const active = Transform.active;
    const lpc = LpcAnimComponent.active;
    const loop = LpcAnimComponent.loop;
    for (let j = 0; j < kept; j++) {
      const p = out[j];
      const e = chunk[p];
      if (active[e] === 0 || lpc[e] === 0 || loop[e] !== 0) continue;
      if (this._lpcEndAt(e, now) !== 0) return p;
    }
    return -1;
  }

  /** A decimated type's bucket this frame, entities from..to (_scanAnimationEnds). */
  _scanBucketAnimationEnds(bucket, from, to, now) {
    const active = Transform.active;
    const loop = SpriteRenderer.loop;
    const animated = SpriteRenderer.isAnimated;
    for (let k = from; k < to; k++) {
      const e = bucket[k];
      if (active[e] === 0 || loop[e] === 1 || animated[e] === 0) continue;
      this._animationEndAt(e, now);
    }
  }

  /** A type's active list, entries from..to (_scanAnimationEnds): looping and static sprites leave at once. */
  _scanListAnimationEnds(list, from, to, now) {
    const active = Transform.active;
    const loop = SpriteRenderer.loop;
    const animated = SpriteRenderer.isAnimated;
    for (let idx = from; idx < to; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0 || loop[e] === 1 || animated[e] === 0) continue;
      this._animationEndAt(e, now);
    }
  }

  /** A type with entities forced onto workers: this worker's share of its active list (_scanAnimationEnds). */
  _scanForcedAnimationEnds(list, count, forced, now) {
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const active = Transform.active;
    const loop = SpriteRenderer.loop;
    const animated = SpriteRenderer.isAnimated;
    for (let idx = 0; idx < count; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0 || loop[e] === 1 || animated[e] === 0) continue;
      if (logicWorkerThatShouldTick(idx, e, totalWorkers, forced) !== myIndex) continue;
      this._animationEndAt(e, now);
    }
  }

  /**
   * Entity e's play-once animation: told once when its clock is past its last frame (a frozen clock never ends). 1 when
   * it told the end (WS-4: the game's hook ran), else 0.
   */
  _animationEndAt(e, now) {
    const rate = SpriteRenderer.animationRate[e];
    if (!(rate > 0)) return 0;
    const start = SpriteRenderer.animationStart[e];
    const seen = SpriteRenderer.animationEndSeen;
    const told = seen[e];
    if (told === start + 1) return 0;
    const state = SpriteRenderer.animationState[e];
    const frames = SpriteSheetRegistry.frameCountOf(SpriteRenderer.spritesheetId[e], state);
    if (frames <= 0 || clockUnits(now, start, rate) < frames) return 0;
    if (Atomics.compareExchange(seen, e, told, start + 1) !== told) return 0;
    this._deliverAnimationEnd(e, 0, state);
    return 1;
  }

  /** An Adobe type's bucket this frame, entities from..to (_scanAnimationEnds; _scanBucketAnimationEnds' copy). */
  _scanBucketAdobeEnds(bucket, from, to, now) {
    const active = Transform.active;
    const adobe = AdobeAnimComponent.active;
    const loop = AdobeAnimComponent.loop;
    for (let k = from; k < to; k++) {
      const e = bucket[k];
      if (active[e] === 0 || adobe[e] === 0 || loop[e] !== 0) continue;
      this._adobeEndAt(e, now);
    }
  }

  /** An Adobe type's active list, entries from..to (_scanAnimationEnds): looping clips leave at once. */
  _scanListAdobeEnds(list, from, to, now) {
    const active = Transform.active;
    const adobe = AdobeAnimComponent.active;
    const loop = AdobeAnimComponent.loop;
    for (let idx = from; idx < to; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0 || adobe[e] === 0 || loop[e] !== 0) continue;
      this._adobeEndAt(e, now);
    }
  }

  /** An Adobe type with entities forced onto workers: this worker's share of its active list (_scanAnimationEnds). */
  _scanForcedAdobeEnds(list, count, forced, now) {
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const active = Transform.active;
    const adobe = AdobeAnimComponent.active;
    const loop = AdobeAnimComponent.loop;
    for (let idx = 0; idx < count; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0 || adobe[e] === 0 || loop[e] !== 0) continue;
      if (logicWorkerThatShouldTick(idx, e, totalWorkers, forced) !== myIndex) continue;
      this._adobeEndAt(e, now);
    }
  }

  /** Entity e's Adobe clip played once: told once when its clock is past its last frame (paused, it never ends); 1 told. */
  _adobeEndAt(e, now) {
    const rate = AdobeAnimComponent.animationRate[e];
    if (!(rate > 0)) return 0;
    const start = AdobeAnimComponent.animationStart[e];
    const seen = AdobeAnimComponent.animationEndSeen;
    const told = seen[e];
    if (told === start + 1) return 0;
    const clip = AdobeAnimComponent.clipId[e];
    const frames = AdobeAnimRegistry.getClipFrameCount(AdobeAnimComponent.assetId[e], clip);
    if (frames <= 0 || clockUnits(now, start, rate) < frames) return 0;
    if (Atomics.compareExchange(seen, e, told, start + 1) !== told) return 0;
    this._deliverAnimationEnd(e, 1, clip);
    return 1;
  }

  // DX-GPUANIM phase 5: the .lpc characters' (LpcAnimComponent) ends and step events: the Adobe scans' copies.

  /** A .lpc type's bucket this frame, entities from..to: its play-once actions' ends. */
  _scanBucketLpcEnds(bucket, from, to, now) {
    const active = Transform.active;
    const lpc = LpcAnimComponent.active;
    const loop = LpcAnimComponent.loop;
    for (let k = from; k < to; k++) {
      const e = bucket[k];
      if (active[e] === 0 || lpc[e] === 0 || loop[e] !== 0) continue;
      this._lpcEndAt(e, now);
    }
  }

  /** A .lpc type's active list, entries from..to: looping actions leave at once. */
  _scanListLpcEnds(list, from, to, now) {
    const active = Transform.active;
    const lpc = LpcAnimComponent.active;
    const loop = LpcAnimComponent.loop;
    for (let idx = from; idx < to; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0 || lpc[e] === 0 || loop[e] !== 0) continue;
      this._lpcEndAt(e, now);
    }
  }

  /** A .lpc type with entities forced onto workers: this worker's share of its active list. */
  _scanForcedLpcEnds(list, count, forced, now) {
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const active = Transform.active;
    const lpc = LpcAnimComponent.active;
    const loop = LpcAnimComponent.loop;
    for (let idx = 0; idx < count; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0 || lpc[e] === 0 || loop[e] !== 0) continue;
      if (logicWorkerThatShouldTick(idx, e, totalWorkers, forced) !== myIndex) continue;
      this._lpcEndAt(e, now);
    }
  }

  /** Entity e's .lpc action played once: told once when its clock passes the clip's duration (paused, never); 1 told. */
  _lpcEndAt(e, now) {
    const rate = LpcAnimComponent.animationRate[e];
    if (!(rate > 0)) return 0;
    const start = LpcAnimComponent.animationStart[e];
    const seen = LpcAnimComponent.animationEndSeen;
    const told = seen[e];
    if (told === start + 1) return 0;
    const asset = AdobeAnimRegistry.getAsset(LpcAnimComponent.assetId[e]);
    if (asset === null || !asset.clipTiming) return 0;
    const at = LpcAnimComponent.clipId[e] * CLIP_TIMING_WORDS + 2;
    if (at >= asset.clipTiming.length || clockUnits(now, start, rate) < asset.clipTiming[at]) return 0;
    if (Atomics.compareExchange(seen, e, told, start + 1) !== told) return 0;
    this._deliverAnimationEnd(e, 2, LpcAnimComponent.actionId[e]);
    return 1;
  }

  /** A .lpc type's bucket this frame, entities from..to: its steps' events. */
  _scanBucketLpcEvents(bucket, from, to, now) {
    const active = Transform.active;
    const lpc = LpcAnimComponent.active;
    const rate = LpcAnimComponent.animationRate;
    for (let k = from; k < to; k++) {
      const e = bucket[k];
      if (active[e] === 0 || lpc[e] === 0 || !(rate[e] > 0)) continue;
      this._lpcEventsAt(e, now);
    }
  }

  /** A .lpc type's active list, entries from..to: paused actions tell nothing. */
  _scanListLpcEvents(list, from, to, now) {
    const active = Transform.active;
    const lpc = LpcAnimComponent.active;
    const rate = LpcAnimComponent.animationRate;
    for (let idx = from; idx < to; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0 || lpc[e] === 0 || !(rate[e] > 0)) continue;
      this._lpcEventsAt(e, now);
    }
  }

  /** A .lpc type with entities forced onto workers: this worker's share of its active list. */
  _scanForcedLpcEvents(list, count, forced, now) {
    const totalWorkers = this.totalLogicWorkers;
    const myIndex = this.workerIndex;
    const active = Transform.active;
    const lpc = LpcAnimComponent.active;
    const rate = LpcAnimComponent.animationRate;
    for (let idx = 0; idx < count; idx++) {
      const e = list[1 + idx];
      if (active[e] === 0 || lpc[e] === 0 || !(rate[e] > 0)) continue;
      if (logicWorkerThatShouldTick(idx, e, totalWorkers, forced) !== myIndex) continue;
      this._lpcEventsAt(e, now);
    }
  }

  /**
   * Entity e's .lpc action: the events of every step its clock passed since the last scan, in order. The clock runs
   * through the clip once, then (a loop) through its looping part again and again: a step starts at its stepTime on the
   * first pass, at duration + (k - 1) · (duration - loopStart) + (stepTime - loopStart) on pass k. A play's first scan
   * tells from unit 0 (its first step); a re-anchor carries the state (LpcAnimComponent eventStart). After a long gap
   * (more than a pass), the last two passes' events alone.
   */
  _lpcEventsAt(e, now) {
    const L = LpcAnimComponent;
    const asset = AdobeAnimRegistry.getAsset(L.assetId[e]);
    if (asset === null || !asset.stepTime || !asset.clipTiming) return;
    const start = L.animationStart[e];
    const units = clockUnits(now, start, L.animationRate[e]);
    const fresh = L.eventStart[e] !== start + 1;
    const from = fresh ? 0 : L.eventUnits[e];
    if (units < from) return;
    const told = L.eventUnits[e];
    if (Atomics.compareExchange(L.eventUnits, e, told, units + 1) !== told) return;
    if (fresh) L.eventStart[e] = start + 1;
    const clip = L.clipId[e];
    const at = clip * CLIP_TIMING_WORDS;
    if (at + CLIP_TIMING_WORDS > asset.clipTiming.length) return;
    const duration = asset.clipTiming[at + 2];
    const loopStart = asset.clipTiming[at + 3];
    const s0 = asset.clipFrameStart[clip];
    const n = asset.clipFrameCount[clip];
    const stepTime = asset.stepTime;
    const bits = asset.frameEvents;
    // The first pass.
    if (from <= duration) {
      for (let i = 0; i < n; i++) {
        const t = stepTime[s0 + i];
        if (t >= from && t <= units && bits[s0 + i] !== 0) this._tellLpcEvents(e, asset, bits[s0 + i]);
      }
    }
    if (L.loop[e] === 0 || duration <= loopStart || units < duration) return;
    // The looping part's passes (k from 1).
    const period = duration - loopStart;
    let k0 = from <= duration ? 1 : 1 + Math.floor((from - duration) / period);
    const k1 = 1 + Math.floor((units - duration) / period);
    if (k1 - k0 > 1) k0 = k1 - 1;
    for (let k = k0; k <= k1; k++) {
      const base = duration + (k - 1) * period - loopStart;
      for (let i = 0; i < n; i++) {
        const st = stepTime[s0 + i];
        if (st < loopStart || bits[s0 + i] === 0) continue;
        const t = base + st;
        if (t >= from && t <= units) this._tellLpcEvents(e, asset, bits[s0 + i]);
      }
    }
  }

  /**
   * WS-6: a .lpc type's ids from..to of `ids` (its active list from entry `skip`, or a bucket from 0) through the event
   * scan kernel (`table` its table), a chunk at a time: the kernel decides each character in list order and moves on
   * the told range of those with no step event to tell (as _lpcEventsAt would), up to the first with one, whose place it
   * returns; _lpcEventsNext tells that one's events (its hook may change any character: the kernel decides the next ones
   * after it), and the kernel goes on from the place after. One logic worker's form, or several workers' (a
   * compare-exchange where it moves a told range on, as _lpcEventsAt's).
   */
  _scanEvents(ids, skip, from, to, now, table) {
    const k = this._animScan;
    const chunk = k.ids;
    const scan = this.totalLogicWorkers > 1 ? k.eventScanShared : k.eventScan;
    for (let pos = from; pos < to; pos += SCAN_CHUNK) {
      const end = pos + SCAN_CHUNK < to ? pos + SCAN_CHUNK : to;
      const n = end - pos;
      chunk.set(ids.subarray(skip + pos, skip + end));
      let at = scan(table, 0, n, now);
      while (at < n) {
        this._lpcEventsNext(chunk[at], now);
        at = scan(table, at + 1, n, now);
      }
    }
  }

  /**
   * WS-6: _lpcEventsAt on entity e (as _lpcEventStepsAt walks it), then its eventNext from the state it left
   * (lpcNextEventUnit: the next step with an event at or after its told range's end; the hooks may have changed its
   * action), by a compare-exchange from the value read before, so a setter's reset that came meanwhile (another
   * worker's) stays.
   */
  _lpcEventsNext(e, now) {
    const L = LpcAnimComponent;
    const seen = L.eventNext[e];
    const asset = AdobeAnimRegistry.getAsset(L.assetId[e]);
    if (asset !== null && asset.stepTime && asset.clipTiming) this._lpcEventStepsAt(e, now, asset);
    const next = lpcNextEventUnit(AdobeAnimRegistry.getAsset(L.assetId[e]), L.clipId[e], L.loop[e], L.eventUnits[e]);
    Atomics.compareExchange(L.eventNext, e, seen, next);
  }

  /**
   * WS-6: _lpcEventsAt over the clip's steps with an event alone (the asset's eventSteps from clipEventStart[clip]):
   * the same events, in the same order, the same reads after each hook. Its event steps instead of all its steps took
   * the kernel's pass 11 % (footfalls) to 14 % (a shooting loop) off (lpcEventScanMicrobench).
   */
  _lpcEventStepsAt(e, now, asset) {
    const L = LpcAnimComponent;
    const start = L.animationStart[e];
    const units = clockUnits(now, start, L.animationRate[e]);
    const fresh = L.eventStart[e] !== start + 1;
    const from = fresh ? 0 : L.eventUnits[e];
    if (units < from) return;
    const told = L.eventUnits[e];
    if (Atomics.compareExchange(L.eventUnits, e, told, units + 1) !== told) return;
    if (fresh) L.eventStart[e] = start + 1;
    const clip = L.clipId[e];
    const at = clip * CLIP_TIMING_WORDS;
    if (at + CLIP_TIMING_WORDS > asset.clipTiming.length) return;
    const duration = asset.clipTiming[at + 2];
    const loopStart = asset.clipTiming[at + 3];
    const j0 = asset.clipEventStart[clip];
    const j1 = asset.clipEventStart[clip + 1];
    const steps = asset.eventSteps;
    const stepTime = asset.stepTime;
    const bits = asset.frameEvents;
    // The first pass.
    if (from <= duration) {
      for (let j = j0; j < j1; j++) {
        const s = steps[j];
        const t = stepTime[s];
        if (t >= from && t <= units) this._tellLpcEvents(e, asset, bits[s]);
      }
    }
    if (L.loop[e] === 0 || duration <= loopStart || units < duration) return;
    // The looping part's passes (k from 1), the last two after a long gap.
    const period = duration - loopStart;
    let k0 = from <= duration ? 1 : 1 + Math.floor((from - duration) / period);
    const k1 = 1 + Math.floor((units - duration) / period);
    if (k1 - k0 > 1) k0 = k1 - 1;
    for (let k = k0; k <= k1; k++) {
      const base = duration + (k - 1) * period - loopStart;
      for (let j = j0; j < j1; j++) {
        const s = steps[j];
        const st = stepTime[s];
        if (st < loopStart) continue;
        const t = base + st;
        if (t >= from && t <= units) this._tellLpcEvents(e, asset, bits[s]);
      }
    }
  }

  /** A step's events (a bit per name in the asset's eventNames), in their names' order. */
  _tellLpcEvents(e, asset, bits) {
    const names = asset.eventNames;
    for (let b = 0; b < names.length; b++) if ((bits >>> b) & 1) this._deliverAnimationEvent(e, names[b]);
  }

  /** onAnimationEvent(name) on entity `target`: its type's static form, else its instance's method. */
  _deliverAnimationEvent(target, name) {
    const type = Transform.entityType[target];
    const onAnimationEvent = this.staticHooks.onAnimationEvent[type];
    try {
      if (onAnimationEvent !== null) {
        onAnimationEvent.call(this._entityClassByType[type], target, name);
      } else {
        const obj = this.gameObjects[target] ?? this._makeInstance(target);
        if (obj) obj.onAnimationEvent(name);
      }
    } catch (error) {
      this._entityThrew(error, target, 'onAnimationEvent');
    }
  }

  /**
   * kind 0: sprite animation `id` (_animationEndAt); kind 1: Adobe clip `id` (_adobeEndAt); kind 2: a .lpc action,
   * `id` its index (_lpcEndAt). Delivered by name.
   */
  _deliverAnimationEnd(target, kind, id) {
    const type = Transform.entityType[target];
    if (this.animEndListenerByType[type] !== 1) return;
    let name;
    if (kind === 0) {
      // DX-DIRSPRITE: a directional entity hears the name it asked for ('slash', not 'slash_left').
      const group = DirectionalSprite.active && DirectionalSprite.active[target] ? DirectionalSprite.groupOf(target, id) : null;
      const sheet = SpriteSheetRegistry.getSpritesheetName(SpriteRenderer.spritesheetId[target]);
      name = group !== null ? group : sheet ? SpriteSheetRegistry.getAnimationName(sheet, id) : undefined;
    } else if (kind === 1) {
      name = AdobeAnimRegistry.getClipName(AdobeAnimComponent.assetId[target], id);
    } else {
      // A .lpc character hears its action ('shoot', not 'shoot/down').
      const asset = AdobeAnimRegistry.getAsset(LpcAnimComponent.assetId[target]);
      name = asset !== null && asset.lpcActions ? asset.lpcActions[id] : undefined;
    }
    if (name === undefined || name === null) name = '';
    // E-528: the type's static form, with no instance, else the instance's method.
    const onAnimationEnd = this.staticHooks.onAnimationEnd[type];
    try {
      if (onAnimationEnd !== null) {
        onAnimationEnd.call(this._entityClassByType[type], target, name);
      } else {
        const obj = this.gameObjects[target] ?? this._makeInstance(target);
        if (obj) obj.onAnimationEnd(name);
      }
    } catch (error) {
      this._entityThrew(error, target, 'onAnimationEnd');
    }
  }

  /** Report a throw from game code on one entity (class + index + phase). Error path only. */
  _entityThrew(error, entityIndex, phase) {
    const obj = entityIndex >= 0 ? this.gameObjects[entityIndex] : null;
    // E-528: a static hook's entity may have no instance; its class by type then.
    const EntityClass =
      obj && obj.constructor ? obj.constructor : entityIndex >= 0 ? this._entityClassByType[Transform.entityType[entityIndex]] : null;
    const className = EntityClass ? EntityClass.name : '';
    reportWorkerError(error, phase, className, entityIndex);
  }

  /**
   * Does this worker run entity e's callbacks for a pair whose lower index is
   * minE? A pinned entity's run on its worker (one writer, as for its tick);
   * the others on minE % workers, which runs both sides of the pair.
   */
  _runsCallbacksOf(e, minE) {
    const pins = GameObject.forceProcessOnLogicWorker;
    const pin = pins ? pins[e] : -1;
    return pin >= 0 ? pin === this.workerIndex : minE % this.totalLogicWorkers === this.workerIndex;
  }

  _entityGen(i) {
    return this.bodyGeneration ? Atomics.load(this.bodyGeneration, i) | 0 : 0;
  }

  _growPairColumns() {
    const cap = this._pairCapacity > 0 ? this._pairCapacity * 2 : 1024;
    const grow = (old) => {
      const next = new Uint32Array(cap);
      next.set(old);
      return next;
    };
    this._pairMin = grow(this._pairMin);
    this._pairMax = grow(this._pairMax);
    this._pairGenMin = grow(this._pairGenMin);
    this._pairGenMax = grow(this._pairGenMax);
    this._pairBegan = grow(this._pairBegan);
    const sides = new Uint8Array(cap);
    sides.set(this._pairSides);
    this._pairSides = sides;
    this._pairCapacity = cap;
  }

  /** E-282: the table's value for (minE, maxE), or NO_PAIR. */
  _pairFind(minE, maxE) {
    if (this._pairHashSize === 0) return NO_PAIR;
    const keyMin = this._pairHashMin;
    const keyMax = this._pairHashMax;
    const mask = this._pairHashMask;
    let h = pairHash(minE, maxE, this._pairHashShift);
    for (;;) {
      const m = keyMin[h];
      if (m === PAIR_EMPTY) return NO_PAIR;
      if (m === minE && keyMax[h] === maxE) return this._pairHashVal[h];
      h = (h + 1) & mask;
    }
  }

  /** E-282: set (minE, maxE) → value, adding the pair when the table lacks it. */
  _pairPut(minE, maxE, value) {
    if ((this._pairHashSize + 1) * 2 > this._pairHashMin.length) this._growPairHash();
    const keyMin = this._pairHashMin;
    const keyMax = this._pairHashMax;
    const mask = this._pairHashMask;
    let h = pairHash(minE, maxE, this._pairHashShift);
    for (;;) {
      const m = keyMin[h];
      if (m === PAIR_EMPTY) {
        keyMin[h] = minE;
        keyMax[h] = maxE;
        this._pairHashVal[h] = value;
        this._pairHashSize++;
        return;
      }
      if (m === minE && keyMax[h] === maxE) {
        this._pairHashVal[h] = value;
        return;
      }
      h = (h + 1) & mask;
    }
  }

  /** E-282: drop (minE, maxE). The rows after it in its run move back over the hole (no tombstones). */
  _pairDelete(minE, maxE) {
    if (this._pairHashSize === 0) return;
    const keyMin = this._pairHashMin;
    const keyMax = this._pairHashMax;
    const vals = this._pairHashVal;
    const mask = this._pairHashMask;
    const shift = this._pairHashShift;
    let hole = pairHash(minE, maxE, shift);
    for (;;) {
      const m = keyMin[hole];
      if (m === PAIR_EMPTY) return;
      if (m === minE && keyMax[hole] === maxE) break;
      hole = (hole + 1) & mask;
    }
    let j = hole;
    for (;;) {
      j = (j + 1) & mask;
      const m = keyMin[j];
      if (m === PAIR_EMPTY) break;
      // Row j moves into the hole unless its home lies after the hole (cyclically, up to j).
      const home = pairHash(m, keyMax[j], shift);
      if (((j - home) & mask) >= ((j - hole) & mask)) {
        keyMin[hole] = m;
        keyMax[hole] = keyMax[j];
        vals[hole] = vals[j];
        hole = j;
      }
    }
    keyMin[hole] = PAIR_EMPTY;
    this._pairHashSize--;
  }

  _growPairHash() {
    const oldMin = this._pairHashMin;
    const oldMax = this._pairHashMax;
    const oldVal = this._pairHashVal;
    const cap = oldMin.length > 0 ? oldMin.length * 2 : PAIR_TABLE_MIN;
    this._pairHashMin = new Int32Array(cap).fill(PAIR_EMPTY);
    this._pairHashMax = new Int32Array(cap);
    this._pairHashVal = new Int32Array(cap);
    this._pairHashMask = cap - 1;
    this._pairHashShift = Math.clz32(cap) + 1;
    this._pairHashSize = 0;
    for (let i = 0; i < oldMin.length; i++) {
      if (oldMin[i] !== PAIR_EMPTY) this._pairPut(oldMin[i], oldMax[i], oldVal[i]);
    }
  }

  /** Swap the last slot into `slot`. The caller continues at `slot` when walking. */
  _removePairSlot(slot) {
    const last = --this._pairCount;
    const goneMin = this._pairMin[slot];
    const goneMax = this._pairMax[slot];
    if (slot !== last) {
      const minE = this._pairMin[last];
      const maxE = this._pairMax[last];
      this._pairMin[slot] = minE;
      this._pairMax[slot] = maxE;
      this._pairGenMin[slot] = this._pairGenMin[last];
      this._pairGenMax[slot] = this._pairGenMax[last];
      this._pairBegan[slot] = this._pairBegan[last];
      this._pairSides[slot] = this._pairSides[last];
      this._pairPut(minE, maxE, slot);
    }
    this._pairDelete(goneMin, goneMax);
  }

  _growForeignColumns() {
    const cap = this._foreignCapacity > 0 ? this._foreignCapacity * 2 : 1024;
    const grow = (old) => {
      const next = new Uint32Array(cap);
      next.set(old);
      return next;
    };
    this._foreignMin = grow(this._foreignMin);
    this._foreignMax = grow(this._foreignMax);
    this._foreignGenMin = grow(this._foreignGenMin);
    this._foreignGenMax = grow(this._foreignGenMax);
    this._foreignCapacity = cap;
  }

  _removeForeignSlot(slot) {
    const last = --this._foreignCount;
    const goneMin = this._foreignMin[slot];
    const goneMax = this._foreignMax[slot];
    if (slot !== last) {
      const minE = this._foreignMin[last];
      const maxE = this._foreignMax[last];
      this._foreignMin[slot] = minE;
      this._foreignMax[slot] = maxE;
      this._foreignGenMin[slot] = this._foreignGenMin[last];
      this._foreignGenMax[slot] = this._foreignGenMax[last];
      this._pairPut(minE, maxE, -(slot + 1));
    }
    this._pairDelete(goneMin, goneMax);
  }

  _foreignValid(slot) {
    const minE = this._foreignMin[slot];
    const maxE = this._foreignMax[slot];
    const active = Transform.active;
    if (!active[minE] || !active[maxE]) return false;
    const gen = this.bodyGeneration;
    return gen
      ? (Atomics.load(gen, minE) >>> 0) === this._foreignGenMin[slot] &&
          (Atomics.load(gen, maxE) >>> 0) === this._foreignGenMax[slot]
      : this._foreignGenMin[slot] === 0 && this._foreignGenMax[slot] === 0;
  }

  /** An own pair still holds: both entities active, both bodies the ones it began with (the stay walk's test). */
  _ownPairValid(slot) {
    const minE = this._pairMin[slot];
    const maxE = this._pairMax[slot];
    const active = Transform.active;
    if (!active[minE] || !active[maxE]) return false;
    const gen = this.bodyGeneration;
    return gen
      ? (gen[minE] >>> 0) === this._pairGenMin[slot] && (gen[maxE] >>> 0) === this._pairGenMax[slot]
      : this._pairGenMin[slot] === 0 && this._pairGenMax[slot] === 0;
  }

  /** isCollidingWith: own pairs were validated this frame unless it skipped the walk (E-302); foreign ones are checked here. */
  _hasPair(key) {
    const pair = unpackPair(key, this._pairUnpack);
    return this._hasPairOf(pair.a, pair.b);
  }

  _hasPairOf(minE, maxE) {
    const v = this._pairFind(minE, maxE);
    if (v === NO_PAIR) return false;
    if (v >= 0) {
      if (!this._lazyPairs || this._ownPairValid(v)) return true;
      this._removePairSlot(v);
      return false;
    }
    const slot = -v - 1;
    if (this._foreignValid(slot)) return true;
    this._removeForeignSlot(slot);
    return false;
  }

  _clearContactState(reason) {
    if (this._pairHashSize !== 0) this._pairHashMin.fill(PAIR_EMPTY);
    this._pairHashSize = 0;
    this._pairCount = 0;
    this._foreignCount = 0;
    if (reason) {
      console.warn(`LOGIC WORKER ${this.workerIndex}: contact state cleared (${reason})`);
    }
  }

  _applyContactEnd(rawA, rawB, genA, genB) {
    const minE = rawA < rawB ? rawA : rawB;
    const maxE = rawA < rawB ? rawB : rawA;
    const slot = this._pairFind(minE, maxE);
    if (slot === NO_PAIR) return;
    if (slot < 0) {
      this._removeForeignSlot(-slot - 1);
      return;
    }
    // E-302: without the walk, a pair whose entity went inactive or whose body was replaced is still here; the walk
    // would have dropped it silently, so does this (no exit on a despawned entity).
    if (this._lazyPairs && !this._ownPairValid(slot)) {
      this._removePairSlot(slot);
      return;
    }
    const match =
      this._pairGenMin[slot] === ((rawA < rawB ? genA : genB) >>> 0) &&
      this._pairGenMax[slot] === ((rawA < rawB ? genB : genA) >>> 0);
    const sides = this._pairSides[slot];
    this._removePairSlot(slot);
    if (!match) return;
    const entityType = Transform.entityType;
    const collisionFlags = this.collisionListenerByType;
    const gameObjects = this.gameObjects;
    const aFlags = (sides & 1) !== 0 ? collisionFlags[entityType[minE]] : 0;
    const bFlags = (sides & 2) !== 0 ? collisionFlags[entityType[maxE]] : 0;
    // E-528: a type's static form (its flag says so), with no instance, else the instance's method.
    if (aFlags !== 0) {
      try {
        if ((aFlags & EXIT_STATIC) !== 0) {
          const type = entityType[minE];
          this.staticHooks.onCollisionExit[type].call(this._entityClassByType[type], minE, maxE);
        } else if ((aFlags & EXIT_METHOD) !== 0) {
          (gameObjects[minE] ?? this._makeInstance(minE))?.onCollisionExit(maxE);
        }
      } catch (error) {
        this._entityThrew(error, minE, 'onCollisionExit');
      }
    }
    if (bFlags !== 0) {
      try {
        if ((bFlags & EXIT_STATIC) !== 0) {
          const type = entityType[maxE];
          this.staticHooks.onCollisionExit[type].call(this._entityClassByType[type], maxE, minE);
        } else if ((bFlags & EXIT_METHOD) !== 0) {
          (gameObjects[maxE] ?? this._makeInstance(maxE))?.onCollisionExit(minE);
        }
      } catch (error) {
        this._entityThrew(error, maxE, 'onCollisionExit');
      }
    }
  }

  _applyContactBegin(rawA, rawB, genA, genB) {
    // Reject stale gens relative to current bodyGeneration
    if (this._entityGen(rawA) !== (genA | 0) || this._entityGen(rawB) !== (genB | 0)) {
      return;
    }
    if (!Transform.active[rawA] || !Transform.active[rawB]) return;

    const minE = rawA < rawB ? rawA : rawB;
    const maxE = rawA < rawB ? rawB : rawA;
    const sides = (this._runsCallbacksOf(minE, minE) ? 1 : 0) | (this._runsCallbacksOf(maxE, minE) ? 2 : 0);
    if (sides === 0) {
      const v = this._pairFind(minE, maxE);
      let f;
      if (v === NO_PAIR) {
        if (this._foreignCount === this._foreignCapacity) this._growForeignColumns();
        f = this._foreignCount++;
        this._pairPut(minE, maxE, -(f + 1));
        this._foreignMin[f] = minE;
        this._foreignMax[f] = maxE;
      } else {
        f = -v - 1;
      }
      this._foreignGenMin[f] = (rawA < rawB ? genA : genB) >>> 0;
      this._foreignGenMax[f] = (rawA < rawB ? genB : genA) >>> 0;
      return;
    }
    let slot = this._pairFind(minE, maxE);
    const absent = slot === NO_PAIR;
    let isNew = absent;
    // E-302: without the walk, the slot may be a stale pair of a despawned or rebuilt body at the same index: this
    // begin is a new contact and fires enter (the walk would have dropped the slot first).
    if (!isNew && this._lazyPairs && !this._ownPairValid(slot)) isNew = true;
    if (absent) {
      if (this._pairCount === this._pairCapacity) this._growPairColumns();
      slot = this._pairCount++;
      this._pairPut(minE, maxE, slot);
      this._pairMin[slot] = minE;
      this._pairMax[slot] = maxE;
    }
    // Box2D orders the event (shapeA, shapeB); the stay loop reads gens as (min, max).
    this._pairGenMin[slot] = (rawA < rawB ? genA : genB) >>> 0;
    this._pairGenMax[slot] = (rawA < rawB ? genB : genA) >>> 0;
    this._pairBegan[slot] = this._contactFrame;
    this._pairSides[slot] = sides;
    if (!isNew) return;
    const entityType = Transform.entityType;
    const collisionFlags = this.collisionListenerByType;
    const gameObjects = this.gameObjects;
    const sideA = rawA === minE ? 1 : 2;
    const aFlags = (sides & sideA) !== 0 ? collisionFlags[entityType[rawA]] : 0;
    const bFlags = (sides & (3 ^ sideA)) !== 0 ? collisionFlags[entityType[rawB]] : 0;
    if (aFlags === 0 && bFlags === 0) return;
    // E-528: a type's static form (its flag says so), with no instance, else the instance's method.
    if (aFlags !== 0) {
      try {
        if ((aFlags & ENTER_STATIC) !== 0) {
          const type = entityType[rawA];
          this.staticHooks.onCollisionEnter[type].call(this._entityClassByType[type], rawA, rawB);
        } else if ((aFlags & ENTER_METHOD) !== 0) {
          (gameObjects[rawA] ?? this._makeInstance(rawA))?.onCollisionEnter(rawB);
        }
      } catch (error) {
        this._entityThrew(error, rawA, 'onCollisionEnter');
      }
    }
    if (bFlags !== 0) {
      try {
        if ((bFlags & ENTER_STATIC) !== 0) {
          const type = entityType[rawB];
          this.staticHooks.onCollisionEnter[type].call(this._entityClassByType[type], rawB, rawA);
        } else if ((bFlags & ENTER_METHOD) !== 0) {
          (gameObjects[rawB] ?? this._makeInstance(rawB))?.onCollisionEnter(rawA);
        }
      } catch (error) {
        this._entityThrew(error, rawB, 'onCollisionEnter');
      }
    }
  }

  _onContactRingEvent(kind, a, b, genA, genB) {
    const KIND = BOX2D_CONTACT_KIND;
    if (kind === KIND.CONTACT_END || kind === KIND.SENSOR_END) {
      this._applyContactEnd(a, b, genA, genB);
    } else if (kind === KIND.CONTACT_BEGIN || kind === KIND.SENSOR_BEGIN) {
      this._applyContactBegin(a, b, genA, genB);
    }
  }

  _processBox2dCollisionCallbacks() {
    if (!this.useBox2dContacts || !this.box2dContactRingI32) return;

    // Every slot is stamped when its pair begins, so a fresh stamp starts the frame empty.
    const frame = (this._contactFrame = (this._contactFrame + 1) >>> 0);
    // E-302: with no stay listener the walk below only drops dead pairs, which has(), begin and end check for
    // themselves this frame (_lazyPairs); it then runs as a sweep every FOREIGN_SWEEP_FRAMES. Set before the drain.
    const stayFlags = this.collisionStayByType;
    const lazy = stayFlags === null || (stayFlags.indexOf(STAY_METHOD) === -1 && stayFlags.indexOf(STAY_STATIC) === -1);
    this._lazyPairs = lazy;

    const result = drainContactRing(
      this.box2dContactRingI32,
      this.box2dContactCursor,
      this._onContactRingEvent,
    );
    this.box2dContactCursor = result.nextCursor;
    this.frameCollisions = this._pairView;
    if (result.overrun) {
      // Cold start: no tracked pairs — catch up silently (common when first
      // physics steps flood the ring before logic drains).
      if (this._pairCount !== 0 || this._foreignCount !== 0) this._clearContactState('contact ring overrun');
      return;
    }

    if (--this._foreignSweepIn <= 0) {
      this._foreignSweepIn = FOREIGN_SWEEP_FRAMES;
      for (let f = 0; f < this._foreignCount; ) {
        if (this._foreignValid(f)) f++;
        else this._removeForeignSlot(f);
      }
    }

    if (lazy) {
      if (--this._ownSweepIn > 0) return;
      this._ownSweepIn = FOREIGN_SWEEP_FRAMES;
    }

    const gameObjects = this.gameObjects;
    const entityType = Transform.entityType;
    const active = Transform.active;
    const gen = this.bodyGeneration;
    const pairMin = this._pairMin;
    const pairMax = this._pairMax;
    const genMin = this._pairGenMin;
    const genMax = this._pairGenMax;
    const began = this._pairBegan;
    const pairSides = this._pairSides;
    const staticStay = this.staticHooks.onCollisionStay;
    const classByType = this._entityClassByType;

    // Purge pairs whose generation changed or entities went inactive.
    // A throwing onCollisionStay is reported and the walk resumes at the next
    // pair (s is already past it); the try sits outside the loop.
    // E-528: a side's stay flag says the method (STAY_METHOD) or the static form (STAY_STATIC, no instance).
    // E-131: the generations are plain reads. Physics bumps them; a bump this walk misses is caught on the
    // next frame's, as one that lands just after an Atomics.load would be. Atomics.load here cost the contact
    // flow kernel 22 to 24 % of its time.
    let s = 0;
    let calling = -1;
    for (;;) {
      try {
        while (s < this._pairCount) {
          const minE = pairMin[s];
          const maxE = pairMax[s];
          const valid =
            active[minE] &&
            active[maxE] &&
            (gen
              ? (gen[minE] >>> 0) === genMin[s] && (gen[maxE] >>> 0) === genMax[s]
              : genMin[s] === 0 && genMax[s] === 0);
          if (!valid) {
            this._removePairSlot(s);
            continue;
          }
          const beganNow = began[s] === frame;
          s++;
          if (beganNow) continue;
          const sides = pairSides[s - 1];
          const aStay = (sides & 1) !== 0 ? stayFlags[entityType[minE]] : STAY_NONE;
          const bStay = (sides & 2) !== 0 ? stayFlags[entityType[maxE]] : STAY_NONE;
          calling = minE;
          if (aStay === STAY_METHOD) (gameObjects[minE] ?? this._makeInstance(minE))?.onCollisionStay(maxE);
          else if (aStay === STAY_STATIC) staticStay[entityType[minE]].call(classByType[entityType[minE]], minE, maxE);
          calling = maxE;
          if (bStay === STAY_METHOD) (gameObjects[maxE] ?? this._makeInstance(maxE))?.onCollisionStay(minE);
          else if (bStay === STAY_STATIC) staticStay[entityType[maxE]].call(classByType[entityType[maxE]], maxE, minE);
        }
        break;
      } catch (error) {
        this._entityThrew(error, calling, 'onCollisionStay');
      }
    }
  }

  /**
   * WS-5: checkScreenVisibility's tell for an entity the screen scan found active and crossed: `currentlyVisible` is the
   * kernel's Camera.isOnScreen of it (the same doubles, on the view read just before), so only the compare-exchange and
   * the hook are left.
   * @param {number} entityIndex
   * @param {number} currentlyVisible 1 on screen, 0 off
   */
  _tellScreenChange(entityIndex, currentlyVisible) {
    const seen = this.previousScreenVisibility;
    const wasVisible = seen[entityIndex];
    if (currentlyVisible !== wasVisible && Atomics.compareExchange(seen, entityIndex, wasVisible, currentlyVisible) === wasVisible) {
      const type = Transform.entityType[entityIndex];
      const onScreen = (currentlyVisible === 1 ? this.staticHooks.onScreenEnter : this.staticHooks.onScreenExit)[type];
      if (onScreen !== null) {
        onScreen.call(this._entityClassByType[type], entityIndex);
      } else {
        const target = this.gameObjects[entityIndex] ?? this._makeInstance(entityIndex);
        if (target !== null) noteScreenVisibility(currentlyVisible, wasVisible, target);
      }
    }
  }

  /**
   * Check screen visibility changes and trigger lifecycle methods
   * Detects when entities enter or exit the screen and calls onScreenEnter/onScreenExit
   * @param {number} entityIndex - The entity's index
   * @param {GameObject|null} obj - The entity instance; null from the screen pass, which makes it for a method
   */
  checkScreenVisibility(entityIndex, obj) {
    if (Transform.active[entityIndex] !== 1) return; // despawned in its tick
    const currentlyVisible = Camera.isOnScreen(
      Transform.x[entityIndex],
      Transform.y[entityIndex],
    ) ? 1 : 0;
    const seen = this.previousScreenVisibility;
    const wasVisible = seen[entityIndex];
    // One worker tells each change: as the active list changes, two may visit the entity in one frame.
    if (currentlyVisible !== wasVisible && Atomics.compareExchange(seen, entityIndex, wasVisible, currentlyVisible) === wasVisible) {
      // E-528: the type's static form, with no instance, else the instance's method.
      const type = Transform.entityType[entityIndex];
      const onScreen = (currentlyVisible === 1 ? this.staticHooks.onScreenEnter : this.staticHooks.onScreenExit)[type];
      if (onScreen !== null) {
        onScreen.call(this._entityClassByType[type], entityIndex);
      } else {
        const target = obj !== null ? obj : this.gameObjects[entityIndex] ?? this._makeInstance(entityIndex);
        if (target !== null) noteScreenVisibility(currentlyVisible, wasVisible, target);
      }
    }
  }

  /**
   * Handle custom messages from Scene or other workers
   * Implements spawning and despawning commands
   */
  /**
   * Hot reload restore: take each saved entity's own index out of its class's
   * free list, when the index is still that class's. Returns the taken indices.
   * @param {object[]} entities the save's entity tables
   * @returns {Set<number>}
   */
  _takeSavedIndices(entities) {
    const taken = new Set();
    for (let t = 0; t < entities.length; t++) {
      const table = entities[t];
      const EntityClass = self[table.typeName];
      if (!EntityClass) continue;
      const start = EntityClass.startIndex;
      const end = start + EntityClass.poolSize;
      const wanted = new Set();
      const indices = table.indices;
      for (let r = 0; r < indices.length; r++) {
        const index = indices[r];
        if (index >= start && index < end) wanted.add(index);
      }
      for (const index of GameObject._takeFreeIndices(EntityClass, wanted)) taken.add(index);
    }
    return taken;
  }

  /**
   * Logic0 side of a save load, in two halves. This first one: despawn the serializable types, spawn the saved entities.
   * A spawn pinned to another logic worker goes there with its row; `handedTo` names those workers. With exactIndices
   * (hot reload) each entity goes back to its own index when it can. _restoreFinish, the second: chains, fixtures,
   * meshes, tweens, id remaps and joints. N-327: a barrier stands between them when a pinned spawn went to another worker
   * (_restoreBarrier).
   *
   * E-539: the entities come as one table per type (entitySaveSnapshot.js); each type's EntityRestorePlan matches its
   * saved columns to the live ones once for this load, and each spawn writes its row through it.
   * @param {object} data restoreSave message
   * @returns {object} the state _restoreFinish takes
   */
  _restoreSpawn(data) {
    const {
      serializableClassNames = [],
      entities = [],
      exactIndices = false,
      spawnPins = null,
      joints = [],
      chains = [],
      fixtures = [],
      meshes = [],
      tweens = [],
    } = data;
    let restored = 0;
    let failed = 0;

    // The spawns still in the ring (a custom worker's create(), which the page's flush does not wait for) are from
    // before the load: set up here, they go with the rest; left there, they came on frame 1 beside the saved ones.
    this._drainSpawnCommandRing();
    // Until a round finds none: an onDespawned may spawn into a class cleared before its own (a coin where an enemy
    // falls), and what it spawned stayed in the loaded world, on a saved entity's index too.
    for (let round = 0, gone = 1; gone > 0 && round < RESTORE_CLEAR_ROUNDS; round++) {
      gone = 0;
      for (let i = 0; i < serializableClassNames.length; i++) {
        const EntityClass = self[serializableClassNames[i]];
        if (EntityClass) gone += GameObject.despawnAll.call(EntityClass) | 0;
      }
    }

    if (typeof Joint.clearAllActive === 'function') {
      Joint.clearAllActive();
    }

    const ownIndex = exactIndices ? this._takeSavedIndices(entities) : null;
    const pins = spawnPinsByIndex(spawnPins);
    const missingClass = new Map(); // one warning per type, not per entity
    const noRoom = new Map();

    // Each saved index's new one (-1: not restored), and the restored pairs in spawn order.
    let saved = 0;
    let known = 0;
    for (let t = 0; t < entities.length; t++) {
      const indices = entities[t].indices;
      saved += indices.length;
      for (let r = 0; r < indices.length; r++) if (indices[r] >= known) known = indices[r] + 1;
    }
    const newIndexOf = new Int32Array(known).fill(-1);
    const restoredOld = new Int32Array(saved);
    const restoredNew = new Int32Array(saved);
    const plans = [];
    const handedTo = new Set();

    for (let t = 0; t < entities.length; t++) {
      const table = entities[t];
      const indices = table.indices;
      const count = indices.length;
      const EntityClass = self[table.typeName];
      if (!EntityClass) {
        missingClass.set(table.typeName, (missingClass.get(table.typeName) || 0) + count);
        failed += count;
        continue;
      }
      const plan = new EntityRestorePlan(EntityClass, table);
      plans.push(plan);
      const ofClass = classLogicWorker(EntityClass, this.totalLogicWorkers);
      const xs = plan.x;
      const ys = plan.y;
      for (let r = 0; r < count; r++) {
        const old = indices[r];
        plan.row = r;
        // A spawn handed to the logic worker it is pinned to is set up there, later: it carries its own row (a plain
        // copy), not this load's plan. A hot restore spawns every entity here.
        const pin = pins.get(old);
        const owner = pin === undefined ? ofClass : resolveForceProcessOnLogicWorker(pin, this.totalLogicWorkers);
        const handOff = !exactIndices && owner >= 0 && owner !== this.workerIndex;
        if (handOff) handedTo.add(owner);
        const spawnConfig = {
          x: xs !== null ? xs[r] : 0,
          y: ys !== null ? ys[r] : 0,
          _saveRestore: handOff ? rowRestore(table, r) : plan,
          _hotRestore: exactIndices, // no onSpawned: the entity comes back as it was
        };
        if (pin !== undefined) spawnConfig.forceProcessOnLogicWorker = pin;
        let at = -1;
        if (ownIndex !== null && ownIndex.delete(old)) at = old;
        // E-534: by index (no instance made for a restored entity; it is made on its first use).
        const index = GameObject._spawnAt(EntityClass, spawnConfig, at, false);
        if (index < 0) {
          noRoom.set(table.typeName, (noRoom.get(table.typeName) || 0) + 1);
          failed++;
        } else {
          restoredOld[restored] = old;
          restoredNew[restored] = index;
          restored++;
          newIndexOf[old] = index;
        }
      }
    }

    for (const [typeName, n] of missingClass) {
      console.error(`LOGIC WORKER ${this.workerIndex}: restoreSave missing class ${typeName} (${n} entities)`);
    }
    for (const [typeName, n] of noRoom) {
      console.warn(`LOGIC WORKER ${this.workerIndex}: restoreSave could not spawn ${n} ${typeName} (pool full?)`);
    }

    return {
      restored, failed, known, newIndexOf, restoredOld, restoredNew, plans, handedTo,
      joints, chains, fixtures, meshes, tweens,
    };
  }

  /**
   * N-327: resolves once every worker in `workers` has read the spawns this load sent it. The barrier goes on the same
   * port, after them, and a worker reads its port in order, so its answer says each saved row it was handed is
   * written; the load's remaps run after that, and no saved row overwrites them. A worker this one has no port to took
   * no spawn (they were set up here). An answer that never comes ends the wait after RESTORE_BARRIER_MS, with an error.
   * @param {Set<number>} workers
   * @returns {Promise<void>}
   */
  _restoreBarrier(workers) {
    const id = ++this._restoreBarrierSeq;
    const waits = [];
    for (const w of workers) {
      waits.push(new Promise((resolve) => {
        const key = `${id}:${w}`;
        const timer = setTimeout(() => {
          if (!this._restoreBarrierWaits.delete(key)) return;
          console.error(`LOGIC WORKER ${this.workerIndex}: logic${w} did not answer the load's barrier in ${RESTORE_BARRIER_MS} ms; its entities' ids may be unmapped`);
          resolve();
        }, RESTORE_BARRIER_MS);
        this._restoreBarrierWaits.set(key, () => {
          clearTimeout(timer);
          resolve();
        });
        if (!this.sendDataToWorker(`logic${w}`, { msg: 'restoreBarrier', id })) {
          this._restoreBarrierWaits.delete(key);
          clearTimeout(timer);
          resolve();
        }
      }));
    }
    return Promise.all(waits).then(() => {});
  }

  /**
   * The load's second half: chains, fixtures, meshes, tweens, id remaps, parents and joints on every restored entity,
   * the handed-off ones included. Returns the restoreSaveComplete reply.
   * @param {object} state what _restoreSpawn returned
   * @returns {object}
   */
  _restoreFinish(state) {
    const {
      restored, failed, known, newIndexOf, restoredOld, restoredNew, plans,
      joints, chains, fixtures, meshes, tweens,
    } = state;
    const restoredPairs = new Array(restored);
    for (let k = 0; k < restored; k++) restoredPairs[k] = { old: restoredOld[k], neu: restoredNew[k] };
    const mapGet = (old) => {
      const key = old | 0;
      return key >= 0 && key < known && newIndexOf[key] >= 0 ? newIndexOf[key] : null;
    };
    applyChains(chains, restoredPairs);
    applyFixtures(fixtures, restoredPairs);
    applyMeshes(meshes, restoredPairs);
    applyTweens(tweens, mapGet, restoredPairs);
    for (let p = 0; p < plans.length; p++) plans[p].remapIds(newIndexOf);
    // DX-PARENT: the children, linked again to their remapped parents (whose body generations are this load's).
    for (let p = 0; p < plans.length; p++) {
      const parent = plans[p].parent;
      if (parent === null) continue;
      const indices = plans[p].table.indices;
      for (let r = 0; r < indices.length; r++) {
        // Unlinked in the save: 0xffff or 0xffffffff, whatever id width it was made with.
        const was = parent[r];
        if (was === 0xffff || was === 0xffffffff) continue;
        const neu = newIndexOf[indices[r]];
        if (neu >= 0) relinkRestoredChild(neu, true);
      }
    }

    if (joints.length && typeof Joint.restoreFromSave === 'function') {
      const oldToNew = new Map();
      for (let k = 0; k < restored; k++) oldToNew.set(restoredOld[k], restoredNew[k]);
      Joint.restoreFromSave(joints, oldToNew);
    }

    const idPairs = new Int32Array(restored * 2);
    for (let k = 0; k < restored; k++) {
      idPairs[2 * k] = restoredOld[k];
      idPairs[2 * k + 1] = restoredNew[k];
    }

    // Flush active lists before ack so entities are fully in the scene.
    this.processListUpdates();
    return {
      msg: 'restoreSaveComplete',
      restored,
      failed,
      idPairs,
    };
  }

  handleCustomMessage(data) {
    const { msg } = data;

    switch (msg) {
      case 'networkStats':
        data.port.postMessage(this._net !== null ? { ...this._net.stats } : null);
        data.port.close();
        break;

      case 'box2dReady': {
        // The hot fields, the command ring, the query buffers, the moved list and LiquidFun's heap: AbstractWorker's
        // binders, as every worker binds them (N-303 CR-21). Logic adds the event rings it drains.
        super.handleCustomMessage(data);
        connectRayKernel();
        if (data.contactSab) {
          bindContactRing(data.contactSab);
          this.box2dContactRingI32 = new Int32Array(data.contactSab);
          // Snap to write head — physics may already be producing events.
          this.box2dContactCursor = initialContactCursor(this.box2dContactRingI32);
          this.useBox2dContacts = true;
          debugWorkerLog(`LOGIC WORKER ${this.workerIndex}: Box2D contact ring bound`);
        } else {
          this.box2dContactRingI32 = null;
          this.useBox2dContacts = false;
        }
        if (data.hitSab) {
          bindContactHitRing(data.hitSab);
          this.box2dHitRingI32 = new Int32Array(data.hitSab);
          this.box2dHitRingF32 = new Float32Array(data.hitSab);
          this.box2dHitCursor = initialContactHitCursor(this.box2dHitRingI32);
          this.useBox2dHits = true;
        } else {
          this.box2dHitRingI32 = null;
          this.box2dHitRingF32 = null;
          this.useBox2dHits = false;
        }
        // DX-QUERYHOOK: this worker's own ring of the physics queries answered a frame later.
        bindQueryRingSab(data.queryRingSab || null, this.workerIndex);
        this.useQueryRing = !!data.queryRingSab;
        this._queryHits = queryRingHits();
        if (data.jointBreakSab) {
          bindJointBreakRing(data.jointBreakSab);
          this.box2dJointBreakRingI32 = new Int32Array(data.jointBreakSab);
          this.box2dJointBreakCursor = initialJointBreakCursor(this.box2dJointBreakRingI32);
          this.useBox2dJointBreaks = true;
        } else {
          this.box2dJointBreakRingI32 = null;
          this.useBox2dJointBreaks = false;
        }

        // HEAP bound — construct pools so onSpawned writes live Transform.x, then signal ready.
        if (!this._gameObjectInstancesCreated) {
          this.createGameObjectInstances();
          this._gameObjectInstancesCreated = true;
          this.reportReady();
          debugWorkerLog(
            `LOGIC WORKER ${this.workerIndex}: GameObjects created after box2dReady, workerReady sent`
          );
        }
        break;
      }
      case 'drainSpawnCommands': {
        if (this.workerIndex !== 0) break;
        if (data.listUpdates) {
          for (let b = 0; b < data.listUpdates.length; b++) {
            this._receiveListUpdates(data.listUpdates[b].spawns, data.listUpdates[b].despawns);
          }
        }
        if (data.extras && data.extras.length) {
          // SST-20: each extra's position by its entity index (the last one an index has, as a Map's set kept).
          const extras = data.extras;
          let size = this.globalEntityCount | 0;
          for (let i = 0; i < extras.length; i++) {
            if (extras[i].entityIndex >= size) size = (extras[i].entityIndex | 0) + 1;
          }
          if (this._drainExtraAt.length < size) this._drainExtraAt = new Int32Array(size);
          const at = this._drainExtraAt;
          for (let i = 0; i < extras.length; i++) {
            const e = extras[i].entityIndex;
            if (e >= 0 && e < at.length) at[e] = i + 1;
          }
          this._pendingDrainExtras = extras;
        }
        // E-487: the start's spawns publish their body marks together, after the drain.
        openBodyDirtyBatch();
        this._drainSpawnCommandRing();
        this.processListUpdates();
        flushBodyDirtyBatch();
        self.postMessage({ msg: 'drainSpawnCommandsComplete', workerIndex: 0 });
        break;
      }
      case 'spawn': {
        this._mainThreadSpawn(data);
        break;
      }
      case 'spawnBarrier': {
        this._answerSpawnBarrier();
        break;
      }

      case 'despawn': {
        if (this.workerIndex !== 0) break;
        this._mainThreadDespawn(data.entityIndex, data.generation);
        break;
      }

      // Entity spawn/despawn uses atomic SAB-backed free lists
      // Any worker can spawn/despawn directly without routing to worker-0

      case 'despawnAll': {
        // Only worker 0 handles despawnAll to avoid duplicate processing
        // (message is broadcast to all workers, but only one should act on it)
        if (this.workerIndex !== 0) {
          break;
        }

        const { className } = data;
        const EntityClass = self[className];

        if (!EntityClass) {
          console.error(
            `LOGIC WORKER ${this.workerIndex}: Cannot despawn ${className} - class not found!`
          );
          return;
        }

        // Use unified batch despawn which handles:
        // - Lifecycle hooks (onDespawned)
        // - Component deactivation
        // - Active list removal
        // - Query cache updates
        // - Free list reset (SAB-backed, interleaved)
        const despawnedCount = GameObject._despawnAllHere(EntityClass, data.lives ?? null);

        debugWorkerLog(
          `LOGIC WORKER ${this.workerIndex}: Despawned ${despawnedCount} ${className} entities`
        );
        break;
      }

      case 'restoreSave': {
        if (this.workerIndex !== 0) break;
        // Always answer: main awaits this reply, and a throw that skipped it
        // left the load waiting forever.
        const failed = (err) => {
          console.error(`LOGIC WORKER ${this.workerIndex}: restoreSave failed`, err);
          return {
            msg: 'restoreSaveComplete',
            error: String((err && err.stack) || err),
            restored: 0,
            failed: 0,
            jointsRestored: 0,
            idPairs: [],
          };
        };
        let state;
        try {
          state = this._restoreSpawn(data);
        } catch (err) {
          self.postMessage(failed(err));
          break;
        }
        // N-327: the workers pinned spawns went to write their rows first (the world is paused meanwhile).
        const finish = () => {
          let reply;
          try {
            reply = this._restoreFinish(state);
          } catch (err) {
            reply = failed(err);
          }
          self.postMessage(reply);
        };
        if (state.handedTo.size === 0) finish();
        else this._restoreBarrier(state.handedTo).then(finish);
        break;
      }

      // N-327: every spawn logic0 sent on this port before the barrier is set up (a port is read in order).
      case 'restoreBarrier': {
        this.sendDataToWorker('logic0', { msg: 'restoreBarrierAck', id: data.id });
        break;
      }

      case 'restoreBarrierAck': {
        const from = String(data._fromWorker || '');
        const key = `${data.id}:${from.startsWith('logic') ? Number(from.slice(5)) : -1}`;
        const done = this._restoreBarrierWaits.get(key);
        if (done) {
          this._restoreBarrierWaits.delete(key);
          done();
        }
        break;
      }

      // Hot reload: this worker's instances' plain JS fields, before and after the reload.
      case 'collectInstanceFields': {
        let entries = [];
        try {
          entries = collectInstanceFields(existingInstanceAt, Transform.active);
        } catch (err) {
          console.warn(`LOGIC WORKER ${this.workerIndex}: could not collect instance fields`, err);
        }
        self.postMessage({ msg: 'instanceFields', workerIndex: this.workerIndex, entries });
        break;
      }

      case 'applyInstanceFields': {
        try {
          applyInstanceFields(instanceAtIndex, data.entries || []);
        } catch (err) {
          console.warn(`LOGIC WORKER ${this.workerIndex}: could not apply instance fields`, err);
        }
        self.postMessage({ msg: 'instanceFieldsApplied', workerIndex: this.workerIndex });
        break;
      }

      case 'clearAll': {
        // Only worker 0 handles clearAll to keep freeList synchronized with spawn
        if (this.workerIndex !== 0) {
          break;
        }

        // Despawn all entities of each type using unified batch despawn
        let totalDespawned = 0;
        for (const classInfo of this.registeredClasses) {
          const EntityClass = self[classInfo.name];
          if (!EntityClass) continue;

          totalDespawned += GameObject.despawnAll.call(EntityClass);
        }

        // console.log(
        //   `LOGIC WORKER ${this.workerIndex}: Cleared ${totalDespawned} entities`
        // );
        break;
      }

      case 'listUpdates': {
        // Only worker 0 processes list updates from other workers
        if (this.workerIndex !== 0) {
          break;
        }

        this._receiveListUpdates(data.spawns, data.despawns);
        break;
      }

      default:
        super.handleCustomMessage(data);
        break;
    }
  }

  /**
   * logic0: queue list updates another worker sent (class names to classes;
   * single-pass loops avoid .map/.filter intermediates).
   * @param {Array} spawns
   * @param {Array} despawns
   */
  _receiveListUpdates(spawns, despawns) {
    const deserializedSpawns = [];
    const deserializedDespawns = [];

    if (spawns) {
      for (let i = 0; i < spawns.length; i++) {
        const u = spawns[i];
        const EntityClass = self[u.className];
        if (EntityClass) {
          deserializedSpawns.push({ entityIndex: u.entityIndex, entityType: u.entityType, EntityClass });
        }
      }
    }
    if (despawns) {
      for (let i = 0; i < despawns.length; i++) {
        const u = despawns[i];
        const EntityClass = self[u.className];
        if (EntityClass) {
          deserializedDespawns.push({ entityIndex: u.entityIndex, entityType: u.entityType, EntityClass });
        }
      }
    }

    if (deserializedSpawns.length > 0 || deserializedDespawns.length > 0) {
      this.enqueueListUpdateBatch(deserializedSpawns, deserializedDespawns);
    }
  }

  _mainThreadSpawn(entry) {
    const className = entry.className;
    const spawnConfig = entry.spawnConfig;
    const entityIndex = entry.entityIndex;
    const EntityClass = self[className];
    if (!EntityClass) {
      console.error(
        `LOGIC WORKER ${this.workerIndex}: Cannot spawn ${className} - class not found!`
      );
      return;
    }
    // A network client's, which logic0 makes at the host's word (_puppetLives).
    GameObject._puppetHand = entry.puppetHand === true;
    try {
      // E-534: by index: the page holds its own instance; this worker makes one on its first use, if ever.
      if (GameObject._spawnAt(EntityClass, spawnConfig, entityIndex, false) < 0) {
        // The index was reserved on main (an empty pool is reported there), so a
        // null here is onSpawned despawning its own entity: a choice, not an error.
        debugWorkerLog(`LOGIC WORKER ${this.workerIndex}: ${className}[${entityIndex}] spawn did not complete`);
      }
    } finally {
      GameObject._puppetHand = false;
    }
  }

  /**
   * N-711, N-701, with more than one logic worker: this worker's frame end (logicFrameClaim.js). The one whose end leaves
   * no logic worker busy poses the children and captures the frame, a capture that holds unless a worker began a frame
   * while it copied; one worker at a time poses them. A worker that sees no pose for COMPOSE_LATE of its frames (every
   * frame ended with another busy: workers whose frames overlap for good) poses them and captures the frame itself,
   * whatever the others are doing, and again at each of its frame ends until another worker poses them: else pre-render
   * would draw one frame for as long as the overlap lasts.
   */
  _endSharedFrame() {
    const words = Transform.links;
    const claimed = endLogicFrame(words, this._claimBit);
    const seq = Atomics.load(words, LINK_COMPOSE_SEQ);
    if (seq !== this._composeSeen) {
      this._composeSeen = seq;
      this._framesUncomposed = 0;
    }
    // Another worker still busy: its frame end poses them. Unless nobody has for COMPOSE_LATE of this worker's frames.
    if (claimed === -1 && ++this._framesUncomposed < COMPOSE_LATE) return;
    const c = beginCompose(words);
    if (c === -1) return;
    try {
      this._composeChildren();
      if (claimed !== -1) {
        if (this._claimWords !== words) {
          this._claimWords = words;
          this._claimWord = words.subarray(LINK_FRAME_CLAIM, LINK_FRAME_CLAIM + 1);
        }
        this._captureFrame(this._claimWord, claimed, false);
      } else {
        // Late: another worker's frame may still be writing (E-692: every live pose copied, its marks left alone).
        this._captureFrame(null, 0, true);
      }
    } finally {
      endCompose(words, c);
    }
    this._composeSeen = (c + 2) | 0;
    // Late, this worker stays late (its next frame end poses and captures too) until another worker's pose shows.
    this._framesUncomposed = claimed === -1 ? COMPOSE_LATE : 0;
  }

  /**
   * N-711 (DX-PARENT, DX-PARENTTREE): every body-less child where its parent is, every child's height, the orphans
   * queued for logic0 and the child list published for pre-render (src/core/childLinks.js), at the end of a logic frame,
   * with physics or without. With no link ever made, one shared word read. Allocates nothing past the first link.
   */
  _composeChildren() {
    const links = this._childLinks;
    if (links.words !== Transform.links) this._bindChildLinks();
    if (!links.live()) return;
    const x = Transform.x;
    // Physics' pose not bound yet (a scene with physics before Box2D is up): next frame.
    if (!x || x.length === 0) return;
    links.bindPose(x, Transform.y, Transform.rotation, Transform.rotC, Transform.rotS, Transform.active, Transform._poseMoved,
      Transform._poseTurned);
    if (this._childKernel !== null && this._childKernelX !== x) {
      this._childKernelX = x;
      connectChildKernel(links, this._childKernel);
    }
    links.compose();
  }

  /**
   * N-701: the start of this logic frame in physics' command ring (box2dCommandRing.js enqueueFrameMark), before any of
   * its commands, stamped with when the frame began: physics takes the frame's commands in its step of the refresh
   * after, all of them, so a body moved by its pose setters every tick moves a tick a step. Stamped with the frame's
   * vsync (frameVsyncStart), as physics' limit is, not with when each worker woke. Each frame (a frame with no
   * command still fences the next frame's from an older mark's time); none in a lockstep frame, whose step takes every
   * command, nor without physics.
   */
  _markFrameStart() {
    if (this._injectedDeltaTime > 0) return;
    enqueueFrameMark(poseTimeOf(TIME_ORIGIN + this.frameVsyncStart()));
  }

  /**
   * N-701: this frame's poses and camera into the capture pre-render draws from (logicCapture.js writeCapture), once the
   * trees are composed: by the only logic worker (`claim` null), or by the one whose frame end left none busy, the
   * capture dropped if one began a frame while it copied (`claim`, the word, no longer `claimed`). Stamped with the
   * frame's vsync (frameVsyncStart), or 0 in a lockstep frame (pre-render takes it as it comes). E-197: with the input
   * logic0 acted on in the frame (STAMP_LOGIC, stored before its frame end: a worker's frame begun since drops the copy).
   * E-692: it copies the poses of the entities marked moved (and of the classes with a body, whole); `late` (another
   * worker may still be writing its frame) copies every live one. N-714: and the local pose of each body-less child
   * under a body (_bindCaptureChildren), which pre-render composes such a child with on its parent's drawn pose.
   * @param {Int32Array|null} claim
   * @param {number} claimed
   * @param {boolean} late
   */
  _captureFrame(claim, claimed, late) {
    const capture = this._capture;
    if (capture === null) return;
    if (
      this._captureX !== Transform.x ||
      this._captureLife !== Transform.life ||
      this._captureMoved !== Transform._poseMoved
    ) {
      this._bindCaptureSources();
    }
    const sources = this._captureSources;
    if (sources.length === 0) return;
    if (this._captureChildList !== Transform.childList || this._captureBody !== (RigidBody.active || EMPTY_BYTES)) {
      this._bindCaptureChildren();
    }
    const time = this._injectedDeltaTime > 0 ? 0 : poseTimeOf(TIME_ORIGIN + this.frameVsyncStart());
    // The count of lives ended before the copy (logicCapture.js livesEndedSince).
    const livesEnded = Atomics.load(Transform.links, LINK_LIVES_ENDED);
    const stamp = this._latency !== null ? Atomics.load(this._latency.i32, STAMP_LOGIC) : 0;
    // Before the copy, as livesEnded: a static entity counted is in it, one moved during it is binned on a later frame.
    const staticGen = staticSceneryGen();
    const published = writeCapture(capture, sources, time, this._frameSimMs, Camera._data, Camera._followSeq, livesEnded,
      claim, claimed, stamp, staticGen, late);
    // E-692 (debug build): a pose written into Transform's columns without the method that marks it (not after a late
    // capture: the other logic workers are mid-tick).
    if (published && late !== true) poseWritesAfterCapture(Transform, capture);
  }

  /** N-701: paused, pre-render draws Transform's live columns (logicCapture.js setCapturePaused; logic0 says it). */
  pause() {
    super.pause();
    if (this.workerIndex === 0 && this._capture !== null) setCapturePaused(this._capture, true);
  }

  /** N-701: a frame stepped while paused (a lockstep step, the editor's): paused again once it ran. */
  afterManualStep() {
    super.afterManualStep();
    if (this.isPaused && this.workerIndex === 0 && this._capture !== null) setCapturePaused(this._capture, true);
  }

  /**
   * N-701: where Transform's columns the capture copies are (bound again when Transform's columns are), and the
   * scene's class ranges it looks for live entities in (setCaptureRanges). E-692: with its marks; a class of no known
   * type is copied whole, and the next captures copy every live pose (the columns bound again may hold moves no mark
   * tells of). E-695: a class with a body by its marks too: physics marks the bodies it moved (markMovedForCapture).
   */
  _bindCaptureSources() {
    this._captureX = Transform.x;
    this._captureLife = Transform.life;
    this._captureMoved = Transform._poseMoved;
    const sources = captureSources(this._capture, Transform);
    this._captureSources = sources !== null ? sources : new Int32Array(0);
    if (sources === null) return;
    const classes = this.registeredClasses.map((c) => {
      const bits = typeBitsOf(c.entityType);
      return { startIndex: c.startIndex, endIndex: c.endIndex, copyWhole: bits === 0 };
    });
    setCaptureRanges(this._capture, classes);
    wholeCaptures(this._capture);
  }

  /**
   * N-714: the columns the capture copies the local pose of each body-less child under a body from (logicCapture.js
   * bindCaptureChildren): Transform's child list, parents and local pose, and RigidBody.active (none: nothing copied).
   */
  _bindCaptureChildren() {
    const body = RigidBody.active || EMPTY_BYTES;
    this._captureChildList = Transform.childList;
    this._captureBody = body;
    bindCaptureChildren(this._capture, Transform, body);
  }

  /** N-711: this worker's ChildLinks on Transform's link region and the body columns a child's kind is read from. */
  _bindChildLinks() {
    const links = this._childLinks;
    const n = Transform.parent.length;
    links.bind({
      words: Transform.links,
      parent: Transform.parent,
      none: entityIdNone,
      localX: Transform.localX,
      localY: Transform.localY,
      localRotation: Transform.localRotation,
      z: Transform.z,
      localZ: Transform.localZ,
      parentLife: Transform.parentLife,
      life: Transform.life,
      list: Transform.childList,
      orphans: Transform.orphans,
      entityCount: n,
    });
    const none = EMPTY_BYTES;
    links.bindBodies(RigidBody.active || none, Collider.active || none, RigidBody.static || none, RigidBody.kinematic || none);
    // N-711: its list on the kernel's region again at the next compose (bind gave it lists of its own).
    this._childKernelX = new Float32Array(0);
  }

  /**
   * DX-PARENT (logic0): despawn the children the child walk queued as orphans (their parent despawned, or its slot
   * holds another entity now; N-711: logic's walk, physics' before), each checked again here: one relinked, despawned or
   * remade since is left alone, and the walk is told to read the links again. With nothing queued, two plain reads. Returns the children despawned.
   */
  _drainOrphanedChildren() {
    const words = Transform.links;
    let tail = words[LINK_ORPHAN_TAIL];
    if (words[LINK_ORPHAN_HEAD] === tail) return 0;
    const head = Atomics.load(words, LINK_ORPHAN_HEAD);
    const ring = Transform.orphans;
    let despawned = 0;
    let kept = false;
    while (tail !== head) {
      const c = ring[tail & (LINK_ORPHAN_CAP - 1)];
      tail = (tail + 1) | 0;
      if (childOrphaned(c)) {
        if (GameObject.despawn(c)) despawned++;
      } else {
        kept = true;
      }
    }
    Atomics.store(words, LINK_ORPHAN_TAIL, tail);
    // Physics holds a child it queued as unwritten until it reads the links again.
    if (kept) Transform.bumpLinks();
    return despawned;
  }

  /**
   * logic0: set up the spawns the page and other workers put on the ring (their
   * owner is logic0, or none), and run its despawns.
   */
  _drainSpawnCommandRing() {
    if (!isSpawnCommandRingBound()) return 0;
    // E-351: the visitor is a method with this worker as its `this`: the arrow it was made a context and a closure
    // every frame, ring empty or not.
    const n = drainSpawnCommands(this._visitSpawnCommand, this);
    const extras = this._pendingDrainExtras;
    if (extras !== null) {
      const at = this._drainExtraAt;
      for (let i = 0; i < extras.length; i++) {
        const e = extras[i].entityIndex;
        if (e >= 0 && e < at.length) at[e] = 0;
      }
      this._pendingDrainExtras = null;
    }
    return n;
  }

  /** One ring command (drainSpawnCommands' visitor): a despawn, or a spawn set up at its reserved index. */
  _visitSpawnCommand(kind, typeId, entityIndex, x, y, owner) {
    if (kind === SPAWN_CMD_KIND.DESPAWN) {
      this._mainThreadDespawn(entityIndex, owner);
      return;
    }
    const extras = this._pendingDrainExtras;
    const at = extras !== null && entityIndex < this._drainExtraAt.length ? this._drainExtraAt[entityIndex] : 0;
    // SST-20: the class by the ring's type id, for an extra too: the table holds self[name] by type, the class its
    // className named (a lookup on the worker's global was about 5 ms of the barrio's start).
    const EntityClass = this._entityClassByType[typeId];
    let cfg;
    if (at > 0) {
      cfg = extras[at - 1].spawnConfig;
    } else {
      const xy = this._spawnXyScratch;
      xy.x = x;
      xy.y = y;
      xy.forceProcessOnLogicWorker = owner;
      cfg = xy;
    }
    if (!EntityClass) {
      console.error(
        `LOGIC WORKER ${this.workerIndex}: ring spawn type ${typeId} not found`,
      );
      return;
    }
    try {
      if (GameObject._spawnAt(EntityClass, cfg, entityIndex, false) < 0) {
        // The pusher reserved the index (an empty pool is reported there), so a
        // null here is onSpawned despawning its own entity: a choice, not an error.
        debugWorkerLog(`LOGIC WORKER ${this.workerIndex}: ${EntityClass.name}[${entityIndex}] spawn did not complete`);
      }
    } catch (error) {
      // Told here: out of the drain it would leave the command on the ring, and every frame would stop at it again.
      this._entityThrew(error, entityIndex, 'spawn');
    }
  }

  /** A despawn from the page or a custom worker, for the entity that had `generation` when it was sent. */
  _mainThreadDespawn(entityIndex, generation) {
    if (entityIndex < 0 || entityIndex >= this.globalEntityCount) return;
    // That entity ended meanwhile, and the slot may have another.
    if (Messages.lifeOver(entityIndex, generation)) return;
    if (Messages.callOffSpawn(entityIndex)) return; // not set up yet
    // The static despawn picks the form: the instance's when there is one or an onDespawned method needs one, else
    // none made (a type whose onDespawned is static, or that has none).
    GameObject.despawn(entityIndex);
  }

  /**
   * Override reportFPS to write stats to SharedArrayBuffer
   */
  reportFPS() {
    if (!this.stats) return;
    // WAIT_MS is the real blocked-on-physics time from the sync Box2D queries.
    this._writeFrameMeters(LOGIC_STATS);
    this.stats[LOGIC_STATS.ENTITIES_PROCESSED] = this.entitiesProcessedThisFrame;
    let markActive = 0;
    const markTypes = this.markActiveTypes;
    if (markTypes) {
      for (let i = 0; i < markTypes.length; i++) {
        const list = markTypes[i]._activeList;
        if (list) markActive += list[0] | 0;
      }
    }
    this.stats[LOGIC_STATS.MARK_ACTIVE] = markActive;
    // E-27. Always on, like IDLE_MS: the live pair count is a premise, not a
    // detailed diagnostic. Every tracked pair holds one own or one foreign slot.
    this.stats[LOGIC_STATS.PAIR_COUNT] = this._pairCount + this._foreignCount;
    // M11: every worker's map holds every pair; this is the share it validates.
    this.stats[LOGIC_STATS.PAIR_OWN] = this._pairCount;
    if (!this.collectDetailedStats) return;
    this.stats[LOGIC_STATS.SYSTEMS_EXECUTED] = this.systemsExecutedThisFrame;
    this.stats[LOGIC_STATS.MSG_MS] = this.messageTimeThisFrame;
    this.stats[LOGIC_STATS.RAYCAST_MS] = this.raycastMsThisFrame || 0;
    this.stats[LOGIC_STATS.RAYCAST_COUNT] = this.raycastCountThisFrame || 0;
    this.stats[LOGIC_STATS.BOX2D_RAYCAST_MS] = this.box2dRaycastMsThisFrame || 0;
    this.stats[LOGIC_STATS.BOX2D_RAYCAST_COUNT] = this.box2dRaycastCountThisFrame || 0;
    this.stats[LOGIC_STATS.ENTITY_MS] = this.entityTimeThisFrame || 0;
    this.stats[LOGIC_STATS.DECIMATE_MS] = this.decimateMsThisFrame || 0;
    this.stats[LOGIC_STATS.TICK_MS] = this.tickMsThisFrame || 0;
    this.stats[LOGIC_STATS.QUERY_PUBLISH_MS] = this.queryPublishMsThisFrame || 0;
  }
}

// Create singleton instance and setup message handler
self.logicWorker = new LogicWorker(self);
