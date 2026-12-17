// GameObject.js - Base class for all game entities using component composition
// Entities are composed of components (Transform, RigidBody, Collider, etc.)

import { Camera } from './camera.js';
import { Box2d } from './box2d.js';
import { isEngineAccessor, markEngineAccessor } from './engineAccessors.js';
import {
  Transform as TransformImport,
  ACTIVE_DESPAWNING,
  LINK_COUNT,
  hasParent,
} from '../components/transform.js';
import {
  RigidBody,
  velocityAt,
  addVelocityAt,
  scaleVelocityAt,
  accelerationAt,
  accelerateTowardsAt,
  fixedRotationAt,
  bodyStaticAt,
  bodyKinematicAt,
  moveKinematicAt,
  awakeAt,
  sendSpawnedMotion,
} from '../components/rigidBody.js';
import { poseXMovedAt, poseYMovedAt, positionAt, rotationAt, rotationCSAt } from '../components/transform.js';
import {
  enterSpawnHere,
  leaveSpawnHere,
  isSpawningHere,
  abortSpawnHere,
  innermostSpawnAborted,
  spawnOverBodyHere,
} from './spawningHere.js';
import { Collider } from '../components/collider.js';
import {
  SpriteRenderer,
  DEFAULT_ANIMATION_SPEED,
  DEFAULT_ANIMATION_RATE,
  markDirtyAt,
  alphaAt,
  tintAt,
  visibleAt,
  setScaleAt,
  scaleXAt,
  scaleYAt,
  flipBitAt,
  setFlipAt,
  setTileWorldAt,
  setTileLocalAt,
  clearTileAt,
  bakeWorldTileToLocalAt,
  setDisplaySizeAt,
  setAnchorAt,
  setAnimationStateAt,
  setAnimationLoopAt,
  setSpritesheetAt,
  setAnimationAt,
  setSpriteAt,
} from '../components/spriteRenderer.js';
import { MeshRenderer, MESH_NO_TEXTURE, markMeshRows } from '../components/meshRenderer.js';
import { AdobeAnimComponent } from '../components/adobeAnimComponent.js';
import { LpcAnimComponent } from '../components/lpcAnimComponent.js';
import { LightEmitter } from '../components/lightEmitter.js';
import { ShadowCaster, resetCasterWall, restoreCasterWall } from '../components/shadowCaster.js';
import { VolumeShadowCaster, holdsVolume } from '../components/volumeShadowCaster.js';
import { FlashComponent } from '../components/flashComponent.js';
import { LightOccluder } from '../components/lightOccluder.js';
import { DirectionalSprite } from '../components/directionalSprite.js';
import { resetFacing } from './facingCore.js';
import { SpriteSheetRegistry } from './spriteSheetRegistry.js';
import { Layer } from './layer.js';
import { syncColliderFeed } from '../util/layerFeed.js';
import { Grid } from './grid.js';
import { SETTER_ARGS, SETTER_ARGS64 } from './setterArgs.js';
import { bitsOfClass, setEntityClassLookup, typeBitsOf, HAS_BODY, HAS_COLLIDER, HAS_SPRITE } from './entityTypes.js';
import { Joint } from './joint.js';
import { checkMessageTarget, noteSpawned, setDevLookups, slotReleased } from './debug/devChecks.js';
import { ColliderFixture } from './colliderFixture.js';
import { ChainPoints } from './chainPoints.js';
import { MeshGeometry } from './meshGeometry.js';
import { ShapeType, SPRITE_TILE_MODE, LAYER_SUBSCRIBE_KIND, LAYER_FEEDER_KIND } from '../util/configDefaults.js';
import { collectComponents, collisionPairKey, distanceSq2D, debugWorkerLog } from '../util/utils.js';
import { entityIdBytes, EntityIdArray, entityIdNone } from '../util/entityIdWidth.js';
import { warnOnce } from '../util/dxWarn.js';
import { clockNow } from '../util/animationClock.js';
import {
  pushFreeSet,
  popEntity,
  pushEntity,
  getFreeListCount,
} from '../util/atomicFreeList.js';
import { applyEntitySaveRestore } from './save/entitySaveSnapshot.js';
import {
  addToActiveEntities,
  removeFromActiveEntities,
  batchRemoveFromActiveEntities,
  getGameObjectWorkerContext,
  bumpActiveQueryVersion,
  removeFromTypeActiveList,
  addToTypeActiveList,
} from '../util/gameObjectActiveState.js';
import Keyboard from './keyboard.js';
import { DecorationPool } from './decorationPool.js';
import { Decoration } from './decoration.js';
import { AdobeAnimRegistry } from './adobeAnimRegistry.js';
import {
  isCommandRingBound as isCommandRingBoundImport,
} from '../box2d/box2dCommandRing.js';
import {
  BODY_DIRTY,
  advanceBodyGeneration,
  bumpBodyGeneration,
  bodyLifecyclePending,
  markBodyDirty,
  beginBodyDirtyDeferred,
  endSpawnDirtyWindow,
  releaseSpawnMarks,
  publishSpawnLifecycle,
} from '../box2d/box2dBodySync.js';
import {
  FORCE_PROCESS_ON_LOGIC_WORKER_NONE,
  resolveForceProcessOnLogicWorker,
} from '../util/logicOwner.js';
import { isXyOnlySpawnConfig, postableSpawnConfig } from '../util/createSpawnBatch.js';
import { staticSceneryChanged, staticSceneryChangedAt as staticSceneryChangedAtImport } from './staticScenery.js';
import { isSpawnCommandRingBound, tryPushSpawn } from '../util/spawnCommandRing.js';
import { reportPoolExhausted, droppedSpawns } from '../util/poolExhaustion.js';
import { reportWorkerError } from '../util/errorReport.js';
import { Messages } from './messages.js';
import { Tween } from './tween.js';
import { definesMethodBelow } from './entityHooks.js';
import { onSceneReset, onSceneResetStatics } from '../util/sceneReset.js';

// E-474: the setters' hot reads as module consts, not imports. TurboFan folds a module const (and the typed arrays its
// class holds); an import is a cell it loads and hole-checks at each use (R-1222: setXFromArgs, before E-459, did 6 cell
// loads, 6 hole checks, 2 map checks and 2 pointer decodes). Only exporters outside this module's import cycle can be
// aliased (the lint's weed/safe-import-alias): RigidBody, SpriteRenderer and MeshRenderer are in it. See
// HOW_WE_MEASURE, "Imports in hot code".
const Transform = TransformImport;
const staticSceneryChangedAt = staticSceneryChangedAtImport;
const isCommandRingBound = isCommandRingBoundImport;
// E-470: Math.fround as a module const, so a compare-inline setter loads one slot, not the global Math and its property
// (3 bytes of its bytecode; TurboFan still sees the builtin).
const fround = Math.fround;

// Export Keyboard for easy access (Mouse imported separately to avoid circular dep)
// Note: SpriteSheetRegistry is registered globally in AbstractWorker.registerCoreClasses()
export { Keyboard, SpriteSheetRegistry };

// SETTER_ARGS: why the setters hand their doubles over in a Float32Array (N-215, E-459, E-473), see setterArgs.js.

/**
 * An entity's layer mask by index (setLayer, setLayers, spawnIndex's layer keys): its sprite, Adobe and mesh rows and
 * its collider's feed. `has` is its class's component flags.
 * @param {number} i
 * @param {Record<string, boolean>} has
 * @param {number} mask
 */
function applyLayerMaskAt(i, has, mask) {
  const m = mask & 0xffff;
  if (has.SpriteRenderer && SpriteRenderer.layerMask) {
    if (SpriteRenderer.layerMask[i] !== m) {
      SpriteRenderer.layerMask[i] = m;
      // The layer a sprite is drawn in, not its statics (E-177: no keyed flag).
      SpriteRenderer.renderDirty[i] = 1;
    }
  }
  if (has.lpcAnimComponent && LpcAnimComponent.layerMask) LpcAnimComponent.layerMask[i] = m;
  if (has.adobeAnimComponent && AdobeAnimComponent.layerMask) {
    AdobeAnimComponent.layerMask[i] = m;
  }
  if (has.MeshRenderer && MeshRenderer.layerMask) {
    // A ShadowCaster's volume stays on its layer, wherever the entity's sprite goes; an entity with no volume stays off it.
    const meshMask = has.ShadowCaster ? m | (MeshRenderer.layerMask[i] & VolumeShadowCaster.layerBit()) : m;
    if (MeshRenderer.layerMask[i] !== meshMask) {
      MeshRenderer.layerMask[i] = meshMask;
      markMeshRows();
    }
  }
  if (has.Collider && Collider.layerMask) {
    const old = Collider.layerMask[i] | 0;
    if (old !== m) {
      Collider.layerMask[i] = m;
      syncColliderFeed(i, old, m);
    }
  }
}

/** setLayers' mask of a list of layer names. */
function layersMaskOf(names) {
  return Layer.resolveSubscriptions({ layers: names || [] }, LAYER_SUBSCRIBE_KIND.GAME_OBJECT);
}

/**
 * layerName by index: the first sprite layer in entity i's mask (its sprite's, else its Adobe clip's, else its mesh's),
 * ENTITIES when it has none. `has` is its class's component flags.
 */
function layerNameAt(i, has) {
  let mask = 0;
  if (has.SpriteRenderer && SpriteRenderer.layerMask) {
    mask = SpriteRenderer.layerMask[i] | 0;
  } else if (has.adobeAnimComponent && AdobeAnimComponent.layerMask) {
    mask = AdobeAnimComponent.layerMask[i] | 0;
  } else if (has.MeshRenderer && MeshRenderer.layerMask) {
    mask = MeshRenderer.layerMask[i] | 0;
  }
  if (!mask) return Layer.getName(Layer.entitiesId);
  for (let id = 0; id < Layer.MAX_LAYERS; id++) {
    if (!(mask & (1 << id))) continue;
    if (Layer.feederKind(id) === LAYER_FEEDER_KIND.SPRITES) return Layer.getName(id);
  }
  return Layer.getName(Layer.entitiesId);
}

/**
 * addDecoration's work: a decoration attached to entity i (`who` names its class in the warning a full row gives), its
 * pool index or -1. No facade is made (E-537): Decoration.get(id) makes one on demand.
 */
function addDecorationAt(i, who, texture, localX, localY, scaleX, scaleY, zIndex, extra) {
  // A full attachment row says so (once) before a pool slot is spent on it.
  if (!DecorationPool.canAttach(i, who)) return -1;
  const decoIndex = DecorationPool.spawn({
    parent: i,
    localX,
    localY,
    scaleX,
    scaleY,
    innerZ: zIndex,
    texture,
    ...extra,
  });
  // DX-GPUDECO: the spawn lists it in the entity's attachment row itself (-1 when another thread filled the row since).
  return decoIndex;
}

/** setFeedBits by index, for an entity with a Collider. */
function feedBitsAt(i, bits) {
  if (Collider.feedBits) Collider.feedBits[i] = bits & 0xff;
}

/**
 * E-534: spawnIndex's config keys with no instance: the entity's engine accessors, through their components' statics
 * (what the instance's setters call). A key no accessor takes is the class's to read in its static onSpawned(i, config),
 * as spawn leaves it.
 */
/**
 * spawnIndex's config keys by index: size first (a collider's, as spawn does), then the accessors' keys in order, each
 * through its component's static (a switch: no call through a table of closures per key). Returns whether the config
 * has DX-PARENT's keys (linked after).
 */
function applySpawnKeysAt(i, has, spawnConfig) {
  if (has.Collider) {
    if (spawnConfig.radius != null) Collider.setRadius(i, spawnConfig.radius);
    if (spawnConfig.width != null) Collider.setWidth(i, spawnConfig.width);
    if (spawnConfig.height != null) Collider.setHeight(i, spawnConfig.height);
  }
  let linkKeys = false;
  for (const key in spawnConfig) {
    switch (key) {
      case 'x':
        Transform.setX(i, spawnConfig.x);
        break;
      case 'y':
        Transform.setY(i, spawnConfig.y);
        break;
      case 'z':
        Transform.setZ(i, spawnConfig.z);
        break;
      case 'rotation':
        Transform.setRotation(i, spawnConfig.rotation);
        break;
      case 'vx':
        RigidBody.setVx(i, spawnConfig.vx);
        break;
      case 'vy':
        RigidBody.setVy(i, spawnConfig.vy);
        break;
      case 'angularVelocity':
        RigidBody.setAngularVelocity(i, spawnConfig.angularVelocity);
        break;
      case 'fixedRotation':
        RigidBody.setFixedRotation(i, spawnConfig.fixedRotation);
        break;
      case 'isStatic':
        RigidBody.setStatic(i, spawnConfig.isStatic);
        break;
      case 'isKinematic':
        RigidBody.setKinematic(i, spawnConfig.isKinematic);
        break;
      case 'alpha':
        SpriteRenderer.setAlpha(i, spawnConfig.alpha);
        break;
      case 'tint':
        SpriteRenderer.setTint(i, spawnConfig.tint);
        break;
      case 'visible':
        SpriteRenderer.setVisible(i, spawnConfig.visible);
        break;
      case 'scaleX':
        SpriteRenderer.setScaleX(i, spawnConfig.scaleX);
        break;
      case 'scaleY':
        SpriteRenderer.setScaleY(i, spawnConfig.scaleY);
        break;
      case 'flipX':
        SpriteRenderer.setFlipX(i, spawnConfig.flipX);
        break;
      case 'flipY':
        SpriteRenderer.setFlipY(i, spawnConfig.flipY);
        break;
      case 'parent':
      case 'localX':
      case 'localY':
      case 'localZ':
      case 'localRotation':
        linkKeys = true;
        break;
    }
  }
  return linkKeys;
}

/**
 * E-534: what a spawn and a despawn need of an entity's class, by entity type, made on the type's first use: whether
 * its onSpawned and its onDespawned are methods (they then run on the instance, made for them) and its component
 * flags. A walk of the prototype chain per spawn and per despawn cost spawnIndex a third of spawn's rate. The class is
 * kept: a reload's new class at the same type makes its own.
 */
class TypePlan {
  constructor(EntityClass, methodOnSpawned, methodOnDespawned, has) {
    this.EntityClass = EntityClass;
    this.methodOnSpawned = methodOnSpawned;
    this.methodOnDespawned = methodOnDespawned;
    this.has = has;
    // SST-20: the FSM components of the class's component map (fsmComponentsOf), and the map they were read from.
    this.fsmMap = null;
    this.fsms = [];
  }
}
const typePlans = [];
const NO_COMPONENTS = {};

/**
 * SST-20: EntityClass's FSM components, in its component map's order: what a spawn initializes. Read once a map (a
 * for-in over the map per spawn was about 2 ms of the barrio's start).
 * @param {TypePlan} plan
 * @param {Function} EntityClass
 */
function fsmComponentsOf(plan, EntityClass) {
  const map = EntityClass._componentClassMap || NO_COMPONENTS;
  if (plan.fsmMap === map) return plan.fsms;
  const fsms = [];
  for (const name in map) {
    const ComponentClass = map[name];
    if (ComponentClass && ComponentClass.isFSM) fsms.push(ComponentClass);
  }
  plan.fsmMap = map;
  plan.fsms = fsms;
  return fsms;
}

/** EntityClass's plan (its type's, made now when the type has none or another class's). */
function typePlanOf(EntityClass) {
  const type = EntityClass.entityType | 0;
  const plan = typePlans[type];
  if (plan !== undefined && plan.EntityClass === EntityClass) return plan;
  return makeTypePlan(EntityClass, type);
}

function makeTypePlan(EntityClass, type) {
  const plan = new TypePlan(
    EntityClass,
    typeof EntityClass.onSpawned !== 'function' && definesMethodBelow(EntityClass, GameObject, 'onSpawned'),
    typeof EntityClass.onDespawned !== 'function' && definesMethodBelow(EntityClass, GameObject, 'onDespawned'),
    GameObject._classFlags(EntityClass),
  );
  typePlans[type] = plan;
  return plan;
}

/** A spawn config's layer or layers, by index (both spawn paths). */
function applySpawnLayers(i, has, spawnConfig) {
  if (spawnConfig.layers) {
    applyLayerMaskAt(i, has, Layer.resolveSubscriptions({ layers: spawnConfig.layers || [] }, LAYER_SUBSCRIBE_KIND.GAME_OBJECT));
  } else if (spawnConfig.layer != null) {
    applyLayerMaskAt(i, has, Layer.resolveOne(spawnConfig.layer, LAYER_SUBSCRIBE_KIND.GAME_OBJECT));
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// DX-PARENT / DX-PARENTTREE: Transform.parent, entity trees of any depth. What may link, the warnings (they name the
// class), the loop check. The mechanics (columns, words, lives) are Transform's; physics composes the tree after each
// step (a kinematic child is driven by velocity before it) and finds the orphans, which logic0 despawns
// (childOrphaned, logicWorker).
// ═══════════════════════════════════════════════════════════════════════════

// Entities in their spawn's config and onSpawned on this worker: spawningHere.js (Transform's setters read it too).

/** How a link places its child: where its local offset puts it (the spawn keys, a restored save)... */
const LINK_KEEP_LOCAL = 0;
/** ... or where it is, its local offset taken from the two poses (`transform.parent = p` at run time). */
const LINK_KEEP_WORLD = 1;

/** The class name of entity i, for a warning. */
function entityName(i) {
  const name = classNameAt(i);
  return name !== null ? name : 'An entity';
}

/** E-537: the class of entity i from its type (a static's: no instance read), or undefined. */
function classAt(i) {
  const types = Transform.entityType;
  const C = types && i >= 0 && i < types.length ? GameObject.classByType[types[i]] : undefined;
  return C !== undefined && C !== null ? C : undefined;
}

/** E-537: the name of entity i's class (what an entity's method sends as this.constructor.name), or null. */
function classNameAt(i) {
  const C = classAt(i);
  return C !== undefined ? C.name : null;
}

/**
 * DX-MESSAGES: Type.send / sendFast's `index`: an entity's index (it is required: only the scene's send takes none),
 * and in debug mode one of the sender's class (checkMessageTarget).
 */
function messageIndex(Sender, index, call) {
  if (typeof index !== 'number' || (index | 0) !== index || index < 0) {
    const what = call === 'send' ? 'data' : 'numbers';
    throw new TypeError(
      index === undefined
        ? `WeedJS: ${Sender.name}.${call}(${what}, index) needs the entity's index: ${Sender.name}.${call}(${what}, i). ` +
            'Only the scene\'s send takes none.'
        : `WeedJS: ${Sender.name}.${call}(${what}, index): index must be an entity's index, not ${
            index instanceof GameObject ? 'the entity (pass its .index)' : String(index)
          }.`
    );
  }
  if (Sender !== GameObject) checkMessageTarget(Sender, index, call);
}

/** isCollidingWith's work: whether entities a and b touch in the latest completed frame, on this logic worker. */
function collidingAt(a, b) {
  // The LogicWorker of this realm (currentLogicWorker, E-165): it keeps the frame's pair set.
  const logicWorker = currentLogicWorker();
  if (!logicWorker || !logicWorker.frameCollisions) return false;
  // Collision keys are stored ONCE per pair, normalized as (min, max).
  const minE = a < b ? a : b;
  const maxE = a < b ? b : a;
  // frameCollisions always points at the latest completed frame's pair set
  return logicWorker.frameCollisions.has(collisionPairKey(minE, maxE));
}

/** E-537: no component flags (an index no registered type holds). */
const NO_FLAGS = Object.freeze({});

/**
 * E-537: entity i's component flags from its type, for a static whose work takes them (setLayer): its class's
 * (typePlanOf), as an entity's method passes this._hasComponents.
 */
function flagsAt(i) {
  const C = classAt(i);
  return C !== undefined ? typePlanOf(C).has : NO_FLAGS;
}

/**
 * DX-KINEMATIC: whether entity i's body (if it has one now) may follow a parent: none at all, or a kinematic one (the
 * engine drives it by velocity). A dynamic or static body moves on its own (a Collider alone is a static body).
 */
function childBodyFollows(i) {
  const rb = RigidBody.active !== null && RigidBody.active !== undefined && RigidBody.active[i] !== 0;
  const col = Collider.active !== null && Collider.active !== undefined && Collider.active[i] !== 0;
  if (!rb) return !col;
  return RigidBody.kinematic[i] === 1 && RigidBody.static[i] === 0;
}

/** The warning for a child whose body cannot follow (said once per class). */
function warnChildBody(i) {
  const name = entityName(i);
  warnOnce(
    name,
    'parent-child-body',
    `${name}: a child follows its parent only without a body or with a kinematic one (isKinematic: true, which the ` +
      'engine moves by velocity so it pushes what it meets); a dynamic or static body moves on its own: join it with a ' +
      'joint (Joint.addWeld, Joint.addRevolute) instead. Not linked.',
  );
}

/**
 * Whether p is c or follows c, at any depth up (linking c to p would close a loop). The walk is bounded by the column's
 * length, so a loop made meanwhile by another worker ends it too.
 */
function followsOrIs(p, c) {
  const parent = Transform.parent;
  let q = p;
  for (let guard = parent.length; guard >= 0 && q < entityIdNone; guard--) {
    if (q === c) return true;
    q = parent[q];
  }
  return false;
}

/** The error for a link that would close a loop: the chain from p up to c, by class and index. */
function loopError(c, p) {
  const childName = entityName(c);
  const parentName = entityName(p);
  if (p === c) return new Error(`WeedJS: ${childName} (entity ${c}): an entity cannot be its own parent. Not linked.`);
  const chain = [];
  const parent = Transform.parent;
  let q = p;
  for (let guard = 0; guard < 16 && q < entityIdNone && q !== c; guard++) {
    chain.push(`${entityName(q)} ${q}`);
    q = parent[q];
  }
  chain.push(`${childName} ${c}`);
  return new Error(
    `WeedJS: ${childName} (entity ${c}) cannot follow ${parentName} (entity ${p}): ${parentName} already follows ` +
      `${childName} (${chain.join(' → ')}), and a tree has no loops. Not linked.`,
  );
}

/**
 * What `transform.parent = value` (LINK_KEEP_WORLD), the spawn key `parent` and a restored save (LINK_KEEP_LOCAL) run
 * for child i: value is an entity, its index, or null (unlink: it stays where it is). Any live entity may be a parent
 * (with a body or without one), or one whose onSpawned is spawning this child. The child has no body or a kinematic
 * one; a child still in its spawn is checked when it activates (its onSpawned may make its body kinematic). A link that
 * would close a loop throws.
 */
function linkParent(i, value, mode) {
  if (value === null || value === undefined) {
    unlinkChild(i);
    return;
  }
  const p = typeof value === 'number' ? value : typeof value === 'object' ? value.index : NaN;
  const types = Transform.entityType;
  const name = entityName(i);
  if (!(p >= 0 && (p | 0) === p && types && p < types.length)) {
    warnOnce(name, 'parent-value', `${name}: transform.parent takes an entity or its index (null unlinks), not ${String(value)}: not linked.`);
    return;
  }
  if (Box2d.physicsWorkerAbsent) {
    warnOnce(name, 'parent-physics', `${name}: transform.parent needs physics, and this scene has it off (physics.enabled false): not linked.`);
    return;
  }
  if (followsOrIs(p, i)) throw loopError(i, p);
  if (Transform.active[i] === 1 && !childBodyFollows(i)) {
    warnChildBody(i);
    return;
  }
  // Its life before its state: a despawn on another worker that this check does not see yet moves the life past it.
  // A parent not set up yet is one too: spawning on this worker, or taken from its pool on another thread whose setup
  // has not run (two spawns from the page in one frame travel by different roads). The link waits for it; a spawn
  // undone ends that life, which orphans the child. Reserved before active: a setup between the two reads is seen.
  const life = Transform.life[p];
  const reserved = Messages.isReserved(p);
  const state = Transform.active[p];
  if (state !== 1 && !(state === 0 && (reserved || isSpawningHere(p)))) {
    const parentName = entityName(p);
    warnOnce(name, 'parent-dead', `${name}: its parent, a ${parentName} (entity ${p}), is not alive: not linked.`);
    return;
  }
  if (mode === LINK_KEEP_WORLD) Transform.localFromWorld(i, p);
  Transform.writeLink(i, p, life);
  // Placed now, so it is right before physics' next step (a body made from these columns starts there too).
  if (mode === LINK_KEEP_LOCAL) Transform.composeChildPose(i);
}

/** `transform.parent = p` at run time: linked where it is. */
function linkParentKeepingPose(i, value) {
  linkParent(i, value, LINK_KEEP_WORLD);
}

/**
 * Child i lets its parent go and stays where it is. A kinematic child stops there too: the velocity the engine drove
 * it with is the game's to set again.
 */
function unlinkChild(i) {
  if (!Transform.clearLink(i)) return;
  if (Transform.active[i] === 1 && RigidBody.active && RigidBody.active[i] && RigidBody.kinematic[i] === 1) {
    RigidBody.setVelocity(i, 0, 0);
    RigidBody.setAngularVelocity(i, 0);
  }
}

/** The spawn keys parent, localX, localY, localZ and localRotation, after the others (before onSpawned). */
function applySpawnLink(i, spawnConfig) {
  if (spawnConfig.localX !== undefined) Transform.localX[i] = +spawnConfig.localX || 0;
  if (spawnConfig.localY !== undefined) Transform.localY[i] = +spawnConfig.localY || 0;
  if (spawnConfig.localZ !== undefined) Transform.localZ[i] = +spawnConfig.localZ || 0;
  if (spawnConfig.localRotation !== undefined) Transform.localRotation[i] = +spawnConfig.localRotation || 0;
  const parent = spawnConfig.parent;
  if (parent !== undefined && parent !== null) linkParent(i, parent, LINK_KEEP_LOCAL);
}

/**
 * Child i, linked in its spawn (its config or its onSpawned), activates now: its body as onSpawned left it must be
 * none or a kinematic one, else the link goes (said once per class). One shared word read with no link anywhere.
 */
function checkSpawnedChild(i) {
  if (!anyChildLinked() || !hasParent(i) || childBodyFollows(i)) return;
  warnChildBody(i);
  Transform.clearLink(i);
}

/**
 * DX-KINEMATIC: child i's body changed (its type, or RigidBody or Collider turned on or off): one that can no longer
 * follow lets its parent go (said once per class); one that can is listed again by physics with its new kind.
 */
function childBodyChanged(i) {
  if (!hasParent(i)) return;
  if (childBodyFollows(i)) {
    Transform.bumpLinks();
    return;
  }
  warnChildBody(i);
  Transform.clearLink(i);
}

/** A pose write to child i from logic: its pose is physics' (from its parent); said once per class, not written. */
function ignoreChildPoseWrite(i) {
  const name = entityName(i);
  warnOnce(
    name,
    'parent-pose',
    `${name}: its position, height and rotation come from its parent (transform.parent); set transform.localX, localY, localZ or localRotation instead. The write was ignored.`,
  );
}

/**
 * DX-PARENT (logic0): whether child c, which physics queued as an orphan, still is one: alive, linked, and its parent's
 * life moved since the link (it despawned; physics also queues the children of an orphan it queued, whose despawn by
 * logic0, before theirs in the ring, moves its life). False after a relink or a despawn.
 * @param {number} c
 */
export function childOrphaned(c) {
  if (Transform.active[c] !== 1) return false;
  const p = Transform.parent[c];
  if (!(p < entityIdNone)) return false;
  return Transform.life[p] !== Transform.parentLife[c];
}

/**
 * DX-PARENT: a restored entity's link. The save wrote its parent column raw, then its id was remapped to this load's;
 * linked here as a game links, with its saved local offset (its parent's life is this load's). `hadParent`: the save
 * had one, and it was not restored (not serializable, or no room): the child stays where it is, with a warning.
 * @param {number} i
 * @param {boolean} hadParent
 */
export function relinkRestoredChild(i, hadParent) {
  const p = Transform.parent[i];
  // Raw, as the save wrote it: that write was never counted as a link.
  Transform.parent[i] = entityIdNone;
  if (p < entityIdNone) {
    linkParent(i, p, LINK_KEEP_LOCAL);
    return;
  }
  if (hadParent) {
    const name = entityName(i);
    warnOnce(name, 'parent-not-restored', `${name}: its parent was not in the saved game (or found no room), so it stays where it is.`);
  }
}

// set x and set y: Transform's poseXMovedAt and poseYMovedAt (the static scenery counter, a body's SET_TRANSFORM unless
// in its spawn here: SST-20; a child's pose put back), called straight: a wrapper between them took the caller's inlining budget.

/**
 * N-218: whether any entity has a parent (transform.parent). The pose writes read Transform.parent[i] only then: at
 * 250 000 entities that column missed the cache in every write, also for entities with no parent. A plain read of the
 * shared count: a link made on another worker this very frame may be seen a frame late, and physics puts that child
 * back from its parent anyway.
 */
function anyChildLinked() {
  return Transform.links[LINK_COUNT] !== 0;
}

/**
 * E-164: a class's first COMPONENT_FIELDS components live in fields of the instance (_c0 … _c11, declared in the
 * constructor), so `this.rigidBody` is one load from the entity, not three (the entity, its slot array, the array's
 * elements). With 20 000 entities none of those is in cache: waterAndBoxesScene's getter read in about 23 ns. Each
 * getter reads its field by name; a class's further components keep E-139's slot array. Twelve, not eight: Predator's
 * people have eleven (a class only declares the fields it has, so a smaller one carries nothing more).
 */
const COMPONENT_FIELDS = 12;
const FIELD_GETTERS = [
  function () { const c = this._c0; return c !== null ? c : this._makeComponent(0); },
  function () { const c = this._c1; return c !== null ? c : this._makeComponent(1); },
  function () { const c = this._c2; return c !== null ? c : this._makeComponent(2); },
  function () { const c = this._c3; return c !== null ? c : this._makeComponent(3); },
  function () { const c = this._c4; return c !== null ? c : this._makeComponent(4); },
  function () { const c = this._c5; return c !== null ? c : this._makeComponent(5); },
  function () { const c = this._c6; return c !== null ? c : this._makeComponent(6); },
  function () { const c = this._c7; return c !== null ? c : this._makeComponent(7); },
  function () { const c = this._c8; return c !== null ? c : this._makeComponent(8); },
  function () { const c = this._c9; return c !== null ? c : this._makeComponent(9); },
  function () { const c = this._c10; return c !== null ? c : this._makeComponent(10); },
  function () { const c = this._c11; return c !== null ? c : this._makeComponent(11); },
];
FIELD_GETTERS.forEach(markEngineAccessor);
const NO_COMPONENT_SLOTS = [];

/** False once compiling the neighbour reads has thrown (a CSP without 'unsafe-eval'): GameObject's from then on. */
let compileNeighborReads = true;

/**
 * E-289: neighborCount and getNeighbor compiled for one entity class, with GameObject's bodies. GameObject's are one
 * getter and one method every class inherits, so their loads of `_neighborOffset` saw every class's map and were
 * megamorphic (LoadIC_Megamorphic calls in the machine code); a copy of one's own has its own feedback (E-170 compiles
 * component fields apart for the same reason). Null under a CSP without 'unsafe-eval'.
 * tests/node/neighborReadsPerClass.test.js holds them to GameObject's.
 * @returns {{ neighborCount: PropertyDescriptor, getNeighbor: PropertyDescriptor } | null}
 */
function compiledNeighborReads() {
  if (!compileNeighborReads) return null;
  let reads = null;
  try {
    reads = new Function(
      'Grid',
      `return {
  get neighborCount() {
    const nd = Grid._neighborData;
    const o = this._neighborOffset;
    if (nd === null || o < 0) return 0;
    return nd[o];
  },
  getNeighbor(i) {
    return Grid._neighborData[this._neighborOffset + 1 + i];
  },
};`,
    )(Grid);
  } catch {
    compileNeighborReads = false;
    return null;
  }
  const count = Object.getOwnPropertyDescriptor(reads, 'neighborCount');
  const get = Object.getOwnPropertyDescriptor(reads, 'getNeighbor');
  markEngineAccessor(count.get);
  markEngineAccessor(get.value);
  return {
    neighborCount: { get: count.get, enumerable: false, configurable: true },
    getNeighbor: { value: get.value, writable: true, enumerable: false, configurable: true },
  };
}

/** True when `proto` reads `key` from GameObject or from an engine copy (E-289): no game class wrote its own. */
function inheritsEngineMember(proto, key) {
  let p = proto;
  while (p !== null && !Object.prototype.hasOwnProperty.call(p, key)) p = Object.getPrototypeOf(p);
  if (p === null) return false;
  return p === GameObject.prototype || isEngineAccessor(Object.getOwnPropertyDescriptor(p, key));
}
/** The constructor's config when none is given: one object, not a new one per entity. */
const EMPTY_CONFIG = Object.freeze({});

/**
 * E-540: an instance table before its realm's first instance: empty, and of the elements kind a full one has
 * (HOLEY_ELEMENTS, as `new Array(n).fill(null)` makes), so the tick loops' loads from either see one map. An empty
 * literal is PACKED_SMI_ELEMENTS: another map, and a polymorphic load.
 * @returns {Array<GameObject|null>}
 */
export function emptyInstanceTable() {
  const table = new Array(1).fill(null);
  table.length = 0;
  return table;
}

/** E-540: an instance table of `slots` nulls, allocated by the first instance it holds. */
function fullInstanceTable(slots) {
  return new Array(slots).fill(null);
}

/**
 * E-165: this realm's LogicWorker, which binds itself when it is made. `self.logicWorker` is a load through the
 * worker's global proxy that V8 leaves slow: in spawnStormScene the spawn and despawn lines that read it were about a
 * third of logic (Wave 9's map). Null on the page and in the other workers, which read the global as before.
 */
let logicWorkerRef = null;

/** @param {object|null} worker the LogicWorker of this realm */
export function bindLogicWorkerRef(worker) {
  logicWorkerRef = worker || null;
}

function currentLogicWorker() {
  if (logicWorkerRef !== null) return logicWorkerRef;
  return typeof self !== 'undefined' ? self.logicWorker || null : null;
}

/** The page (main thread), not a worker: a window, and no logic worker set up here. */
function isMainThread() {
  return typeof window !== 'undefined' && typeof self.logicWorker === 'undefined';
}

/**
 * DX-CUSTOMWORKER: a worker that runs game code but no entity's life (a custom worker copy, workers/customWorkerHost.js):
 * its spawns and despawns go to the logic workers as the page's do, through its spawnRemote, despawnRemote and
 * despawnAllRemote. Null on the page and on the logic workers.
 * @type {{ spawnRemote: Function, despawnRemote: Function, despawnAllRemote: Function } | null}
 */
let remoteRealm = null;

/** @param {object|null} realm this worker's remote spawner (the custom worker host), or null */
export function bindRemoteRealm(realm) {
  remoteRealm = realm || null;
}

/**
 * N-98: class → the spawn config keys that name a read-only property of its instances (a getter without a setter, such
 * as `speed`). The first spawn's write throws; the key is warned about once and skipped from then on. Null until then,
 * so a spawn tests one variable.
 */
let readOnlySpawnKeys = null;

/** A property the instance cannot be assigned (an accessor without a setter, or a data property not writable). */
function isReadOnlyProperty(instance, key) {
  for (let o = instance; o !== null; o = Object.getPrototypeOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, key);
    if (d !== undefined) return 'value' in d ? d.writable === false : d.set === undefined;
  }
  return false;
}

function skipReadOnlySpawnKey(EntityClass, key) {
  if (readOnlySpawnKeys === null) readOnlySpawnKeys = new WeakMap();
  let keys = readOnlySpawnKeys.get(EntityClass);
  if (keys === undefined) {
    keys = new Set();
    readOnlySpawnKeys.set(EntityClass, keys);
  }
  keys.add(key);
  console.warn(
    `WeedJS: ${EntityClass.name}.spawn() skips the key "${key}": ${key} is read-only on ${EntityClass.name}.`
  );
}

/** Classes already warned that despawn(index) got another class's entity. */
const _warnedDespawnOtherClass = new Set();
function warnDespawnOtherClassOnce(className, index) {
  if (_warnedDespawnOtherClass.has(className)) return;
  _warnedDespawnOtherClass.add(className);
  const other = GameObject.classByType[Transform.entityType[index]];
  console.warn(
    `WeedJS: ${className}.despawn(${index}) did nothing: entity ${index} is a ${other ? other.name : 'different class'}. ` +
    `Use ${other ? other.name : 'its class'}.despawn(index), or GameObject.despawn(index) for any entity.`
  );
}

/** A LightEmitter row's defaults (spawn and despawn): no light until its radius is set, brightness 1, no glow. */
function resetLightEmitterRow(i) {
  LightEmitter.color[i] = 0xffffff;
  LightEmitter.radius[i] = 0;
  LightEmitter.brightness[i] = 1;
  LightEmitter.elevation[i] = 0;
  LightEmitter.glow[i] = 0;
  LightEmitter.glowRadius[i] = 0;
  LightEmitter.glowOffsetY[i] = 0;
  LightEmitter.glowLayerId[i] = 0;
  LightEmitter.offsetX[i] = 0;
  LightEmitter.offsetY[i] = 0;
  LightEmitter.castShadows[i] = 1;
  LightEmitter.shadowRange[i] = 0;
  LightEmitter.resetCone(i);
}

// DX-SPOT: whether entity i is flipped left-right, for LightEmitter's followFlip (it does not import the sprite modules).
LightEmitter.isFlippedX = (i) =>
  ((SpriteRenderer.flip ? SpriteRenderer.flip[i] : 0) & 1) !== 0 ||
  ((AdobeAnimComponent.flip ? AdobeAnimComponent.flip[i] : 0) & 1) !== 0 ||
  ((LpcAnimComponent.flip ? LpcAnimComponent.flip[i] : 0) & 1) !== 0;

export class GameObject {
  // Entity class metadata (for spawning system)
  static startIndex = 0; // Starting index in arrays for this entity type
  static poolSize = 0; // Allocated count for this entity type

  // Component composition - define which components this entity type has
  // Override in subclasses, e.g.: static components = [RigidBody, Collider, SpriteRenderer]
  static components = []; // By default, only Transform (added automatically)
  /** Slots in an instance's `_components`, one per component getter (E-139); set by _ensureComponentAccessors. */
  static _componentSlotCount = 0;
  /** Each slot's component, `{ name, Class }`, for _makeComponent (E-164); set by _ensureComponentAccessors. */
  static _componentSlotSpecs = NO_COMPONENT_SLOTS;

  // Tick decimation - override in subclasses to reduce tick frequency
  // 0 = logic workers never visit this type (unless CameraInOutListener)
  // 1 = every frame; >1 = every N frames when logic.staggeredUpdates is on
  static tickInterval = 1;

  /**
   * False if logic workers should skip this type's active list.
   * tickInterval 0, or tick still GameObject.prototype.tick.
   * CameraInOutListener still visits even when this is false.
   */
  static typeNeedsLogicTick(EntityClass) {
    const Type = EntityClass || this;
    if ((Type.tickInterval | 0) === 0) return false;
    return Type.prototype.tick !== GameObject.prototype.tick;
  }

  /**
   * Own static tickAll(list, count, dtRatio), and tickInterval not 0 (which stops it as it stops tick()). Do not also
   * override tick() if the type should use this path.
   */
  static typeHasTickAll(EntityClass) {
    const Type = EntityClass || this;
    return typeof Type.tickAll === 'function' && (Type.tickInterval | 0) !== 0;
  }

  /**
   * E-526: whether the logic workers run this type's FSMs through FSM.tickAll: it lists FSM components, has neither a
   * tick() of its own nor a static tickAll, and its tickInterval is not 0. It then ticks as a tickAll type does.
   */
  static typeRunsFsmTickAll(EntityClass) {
    const Type = EntityClass || this;
    if ((Type.tickInterval | 0) === 0) return false;
    if (Type.prototype.tick !== GameObject.prototype.tick || typeof Type.tickAll === 'function') return false;
    const components = collectComponents(Type, GameObject, Transform);
    for (let c = 0; c < components.length; c++) {
      if (components[c].isFSM === true) return true;
    }
    return false;
  }

  /**
   * After initializeArrays: Int16 per entity. Worker index that must run this
   * entity’s logic. FORCE_PROCESS_ON_LOGIC_WORKER_NONE (−1) means do not force:
   * use stride activeListSlot % logicWorkerCount. Not the LogicWorker instance.
   */
  static forceProcessOnLogicWorker = null;

  /** 1 while any live instance of that entityType has a forced worker. */
  static entityTypeHasForcedLogicWorker = null;

  /** Uint16 live forced-instance count per entityType. Flag is count > 0. */
  static entityTypeForcedLogicWorkerCount = null;

  static ENTITY_TYPE_FORCE_PROCESS_FLAG_COUNT = 256;

  /**
   * The scene needs `RigidBody.speed` when true. If any registered type sets it, Box2D writes the speed of every body
   * with its velocities (E-353); if none does, Box2D writes no speed and RigidBody.speed stays 0.
   */
  static deriveSpeed = false;

  /**
   * E-127. Static scenery: entities of this type do not move after onSpawned (props, buildings, terrain decor).
   * Pre-render bins their sprites in a grid and culls them by the cells in view, so a large world of them costs what
   * the view holds. Moving one through the setters (x, y, scale, sprite) bins them all again; writing its Transform
   * columns directly is not seen. A body on a static type should be static too (a moving one is not followed).
   */
  static isStatic = false;

  // Neighbor data (from spatial worker)
  static neighborData = null;

  // Active entity list, maintained incrementally on spawn/despawn (logic0 owns list updates)
  // Layout: [count, entityIdx0, entityIdx1, ...]
  static activeEntitiesData = null;

  // Tick decimation countdown (Uint16Array: a byte wrapped tickInterval 300, five seconds, to 44 frames)
  // Decremented each frame; entity ticks when it reaches 0, then resets to tickInterval
  static nextTick = null;

  // E-180: per entity type, a version its active list's edits bump (Int32Array, shared): the tickInterval buckets
  // are rebuilt when their own type's list changed, not on every query version.
  static typeListVersions = null;

  // Camera data (shared with main thread)
  static cameraData = null; // Float32Array Camera.FLOAT_COUNT (zoom, x, y, follow, targetZoom, followEntity stamp)

  // Per-entity type id is Transform.entityType[i]; class id is EntityClass.entityType
  static entityType = null; // Numeric ID assigned by Scene during entity registration

  static globalEntityCount = 0;

  /**
   * This realm's instances by entity index (a logic worker's this.gameObjects is the same array), and each class's by
   * its slot (EntityClass.instances[i - startIndex]). E-540: empty until the realm's first instance, which allocates the
   * table whole (_instanceTable, _classInstanceTable): an ECS scene, which makes none, allocates none. A missing entry
   * reads undefined, a slot not made yet null.
   */
  static instances = emptyInstanceTable();

  /** E-540: the slots GameObject.instances takes when the realm's first instance allocates it (the realm's entities). */
  static _instanceSlots = 0;

  /**
   * E-209: this realm's maker of the instance at an entity index on its first use (a logic worker's, the page's), or
   * null where entity code does not run. Instances are no longer made one per pool slot at boot.
   * @type {((entityIndex: number) => GameObject|null)|null}
   */
  static _makeAt = null;

  /**
   * E-540: a realm's instance tables, empty until its first instance: GameObject.instances for `slots` entities, and
   * each class's own (the realm's registration gives each class an empty one).
   * @param {number} slots
   */
  static _useInstanceTables(slots) {
    GameObject.instances = emptyInstanceTable();
    GameObject._instanceSlots = slots | 0;
  }

  /** E-540: GameObject.instances, allocated whole (nulls) on the realm's first instance. */
  static _instanceTable() {
    let table = GameObject.instances;
    if (table.length === 0 && GameObject._instanceSlots > 0) {
      table = GameObject.instances = fullInstanceTable(GameObject._instanceSlots);
    }
    return table;
  }

  /**
   * E-540: class C's own instance table (C.instances, by i - C.startIndex), allocated whole on its first instance; an
   * own empty one for a class whose registration gave it none (it would read its parent's).
   * @param {Function} C
   * @param {number} [slots] its pool's size (C.poolSize)
   */
  static _classInstanceTable(C, slots = C.poolSize) {
    let table = Object.prototype.hasOwnProperty.call(C, 'instances') ? C.instances : (C.instances = emptyInstanceTable());
    if (table.length === 0 && (slots | 0) > 0) table = C.instances = fullInstanceTable(slots | 0);
    return table;
  }

  /**
   * Main thread only: current `Scene` reference, set in `Scene.exposeGlobalReferences()`.
   * Stays `null` in workers so `GameObject.get` keeps using the dense pool array there.
   * @type {Object|null}
   */
  static scene = null;

  /**
   * Entity class per entity type id, filled where entity code runs (main
   * thread, logic workers). Backs GameObject.is() / hasComponent().
   * @type {Function[]}
   */
  static classByType = [];

  /** @internal Reused by despawnAll to avoid Set allocation per call; null while one runs (its onDespawned may call another) */
  static _despawnAllBuffer = new Set();

  /**
   * The entity at a global index, on any thread: every logic worker and the
   * page hold one instance per pool slot. From DevTools: `GameObject.get(12)`.
   * @param {number} entityIndex
   * @returns {GameObject|undefined}
   */
  /**
   * A class's component flags, made once per class: on the class (_sharedHasComponents) and on its prototype
   * (_hasComponents, E-167, and _componentBits, E-533). An instance binds them, and spawnIndex reads them with none
   * made (E-534).
   * @param {Function} Ctor
   * @returns {Record<string, boolean>}
   */
  static _classFlags(Ctor) {
    // One flag object per class. Composition does not vary per instance. Its own: a subclass that read the static it
    // inherits took its parent's flags when a parent instance was made first, missing its own components (N-88).
    let flags = Object.prototype.hasOwnProperty.call(Ctor, '_sharedHasComponents') ? Ctor._sharedHasComponents : null;
    if (!flags) {
      flags = {};
      const entityComponents = collectComponents(Ctor, GameObject, Transform);
      for (let c = 0; c < entityComponents.length; c++) {
        const name = entityComponents[c].name;
        flags[name] = true;
        flags[name.charAt(0).toLowerCase() + name.slice(1)] = true;
      }
      Ctor._sharedHasComponents = flags;
    }
    if (!Object.prototype.hasOwnProperty.call(Ctor.prototype, '_hasComponents')) {
      Ctor.prototype._hasComponents = flags;
      Ctor.prototype._componentBits = bitsOfClass(Ctor);
    }
    return flags;
  }

  /**
   * The scene's config, for code that holds an index (a static tickAll or hook: `this.config.worldWidth`). The same
   * object an entity's `this.config` reads; bound when the realm registers its entity types.
   * @returns {Object}
   */
  static get config() {
    return GameObject.prototype.config;
  }

  /**
   * Binds the realm's scene config and logic worker for every entity of the realm, made or not (an entity's
   * this.config, GameObject.config). The page's scene and each logic worker call it when they register their types.
   * @param {Object} config
   * @param {Object|null} logicWorker
   */
  static _bindRealm(config, logicWorker) {
    const proto = GameObject.prototype;
    if (config && proto.config !== config) proto.config = config;
    if (logicWorker !== null && proto.logicWorker !== logicWorker) proto.logicWorker = logicWorker;
  }

  static get(entityIndex) {
    return GameObject._at(entityIndex);
  }

  /** E-209: the instance at an entity index, made on its first use where this realm makes them. */
  static _at(entityIndex) {
    const instance = GameObject.instances[entityIndex];
    if (instance !== undefined && instance !== null) return instance;
    const make = GameObject._makeAt;
    return make !== null ? make(entityIndex) : instance;
  }

  /** E-209: class C's instance at entity index i (one of C's slots), made on its first use. */
  static _instanceOf(C, i) {
    const instance = C.instances[i - C.startIndex];
    if (instance !== undefined && instance !== null) return instance;
    const make = GameObject._makeAt;
    return make !== null ? make(i) : instance;
  }

  /**
   * Initialize GameObject static arrays and neighbor data buffers
   *
   * @param {number} count - Total number of entities
   * @param {SharedArrayBuffer} [neighborBuffer] - Neighbor data buffer from spatial worker
   * @param {SharedArrayBuffer} [nextTickBuffer] - Tick decimation countdown buffer (Uint16 per entity)
   * @param {SharedArrayBuffer} [forceProcessOnLogicWorkerBuffer] - Int16 per entity (−1 = not forced)
   * @param {SharedArrayBuffer} [entityTypeHasForcedLogicWorkerBuffer] - Uint8 per entityType
   * @param {SharedArrayBuffer} [entityTypeForcedLogicWorkerCountBuffer] - Uint16 per entityType
   * @param {number} [neighborByte] - the neighbour rows' offset in neighborBuffer
   * @param {SharedArrayBuffer} [typeListVersionsBuffer] - Int32 per entityType: its active list's version (E-180)
   */
  static initializeArrays(
    count,
    neighborBuffer = null,
    nextTickBuffer = null,
    forceProcessOnLogicWorkerBuffer = null,
    entityTypeHasForcedLogicWorkerBuffer = null,
    entityTypeForcedLogicWorkerCountBuffer = null,
    neighborByte = 0,
    typeListVersionsBuffer = null
  ) {
    this.globalEntityCount = count;

    // Initialize neighbor data if provided.
    // neighborByte is the rows region's offset when the buffer is the spatial publish memory
    // (wasmMemoryMap.js).
    this.neighborData = neighborBuffer
      ? new (EntityIdArray())(neighborBuffer, neighborByte | 0)
      : null;

    // Initialize tick decimation buffer if provided (staggeredUpdates enabled)
    if (nextTickBuffer) {
      this.nextTick = new Uint16Array(nextTickBuffer);
    }

    this.forceProcessOnLogicWorker = forceProcessOnLogicWorkerBuffer
      ? new Int16Array(forceProcessOnLogicWorkerBuffer)
      : null;
    this.entityTypeHasForcedLogicWorker = entityTypeHasForcedLogicWorkerBuffer
      ? new Uint8Array(entityTypeHasForcedLogicWorkerBuffer)
      : null;
    Messages.pins = this.forceProcessOnLogicWorker;
    this.entityTypeForcedLogicWorkerCount = entityTypeForcedLogicWorkerCountBuffer
      ? new Uint16Array(entityTypeForcedLogicWorkerCountBuffer)
      : null;
    this.typeListVersions = typeListVersionsBuffer ? new Int32Array(typeListVersionsBuffer) : null;
  }

  /**
   * @param {number} entityIndex
   * @param {number} entityType
   * @param {number} workerIndex FORCE_PROCESS_ON_LOGIC_WORKER_NONE or 0..logicWorkerCount-1
   */
  static writeForceProcessOnLogicWorker(entityIndex, entityType, workerIndex) {
    if (!this.forceProcessOnLogicWorker) return;
    const next = workerIndex | 0;
    const prev = this.forceProcessOnLogicWorker[entityIndex] | 0;
    if (prev === next) return;
    this.forceProcessOnLogicWorker[entityIndex] = next;

    const counts = this.entityTypeForcedLogicWorkerCount;
    const flags = this.entityTypeHasForcedLogicWorker;
    if (!counts || entityType < 0 || entityType >= counts.length) {
      if (next >= 0 && flags && entityType >= 0 && entityType < flags.length) {
        flags[entityType] = 1;
      }
      return;
    }
    // The page, the custom workers and every logic worker spawn and despawn at once: a lost count would leave the flag
    // at 0 with a forced entity alive, and any worker would tick it.
    // ponytail: Uint16 count; 65535 live forced instances of one type is the ceiling.
    if (prev >= 0 && next < 0) Atomics.sub(counts, entityType, 1);
    else if (prev < 0 && next >= 0) Atomics.add(counts, entityType, 1);
    if (!flags || entityType >= flags.length) return;
    // Until the flag agrees with the count after it was written: a slower thread may have written an older answer.
    let forced;
    do {
      forced = Atomics.load(counts, entityType) > 0 ? 1 : 0;
      Atomics.store(flags, entityType, forced);
    } while (Atomics.load(counts, entityType) > 0 !== (forced === 1));
  }

  // ===========================================================================
  // INCREMENTAL ACTIVE ENTITY MANAGEMENT
  // These methods maintain activeEntitiesData and query buffers incrementally
  // on spawn/despawn instead of rebuilding every frame
  // Lists are kept sorted by entity index for:
  // - Better cache locality during iteration (sequential memory access)
  // - O(log n) binary search for range queries
  // - Deterministic iteration order regardless of spawn order
  // ===========================================================================

  /**
   * Add an entity to activeEntitiesData (sorted insert)
   * Called from spawn() after entity activation
   * @param {number} entityIndex - The entity index to add
   */
  static _addToActiveEntities(entityIndex) {
    addToActiveEntities(this.activeEntitiesData, entityIndex);
  }

  /**
   * Remove an entity from activeEntitiesData (binary search + shift)
   * Called from despawn() before entity deactivation
   * @param {number} entityIndex - The entity index to remove
   */
  static _removeFromActiveEntities(entityIndex) {
    removeFromActiveEntities(this.activeEntitiesData, entityIndex);
  }

  /**
   * Batch remove entities from activeEntitiesData (single-pass compaction)
   * Much faster than individual removals when despawning many entities: O(n) vs O(k*n)
   * @param {Set<number>} indicesToRemove - Set of entity indices to remove
   */
  static _batchRemoveFromActiveEntities(indicesToRemove) {
    batchRemoveFromActiveEntities(this.activeEntitiesData, indicesToRemove);
  }

  /**
   * Get the current worker context (works from any worker type)
   * @returns {Object|null} Worker instance with query system data, or null
   */
  static _getWorkerContext() {
    return getGameObjectWorkerContext();
  }

  static _bumpActiveQueryVersion() {
    bumpActiveQueryVersion(this._getWorkerContext());
  }

  static _publishPrecomputedActiveQueries() {
    const worker = this._getWorkerContext();
    if (typeof worker?._publishPrecomputedActiveQueries === 'function') {
      worker._publishPrecomputedActiveQueries(worker.frameNumber || 0);
    }
  }

  static _forwardDespawnAllToLogic0(EntityClass) {
    if (typeof self === 'undefined') return null;

    const logicWorker = currentLogicWorker();
    if (!logicWorker || logicWorker.workerIndex === 0) {
      return null;
    }

    if (typeof logicWorker.sendDataToWorker !== 'function') {
      console.warn(
        `Cannot forward ${EntityClass.name}.despawnAll() to logic0: worker messaging is unavailable`
      );
      return false;
    }

    return logicWorker.sendDataToWorker('logic0', GameObject._despawnAllMessage(EntityClass));
  }

  /**
   * What another thread posts to logic0 for EntityClass.despawnAll(): the class, and the life each of its slots has now.
   * Its spawns go by other roads (the ring, or set up here) and may be alive before logic0 reads this: the entities that
   * were there when it was called go, set up or not, and the ones spawned since stay.
   * @param {Function} EntityClass
   */
  static _despawnAllMessage(EntityClass) {
    const start = EntityClass.startIndex;
    return { msg: 'despawnAll', className: EntityClass.name, lives: Messages.generationsOf(start, start + EntityClass.poolSize) };
  }

  /**
   * Remove an entity from its type's active list (binary search + shift)
   * Called from despawn() before entity deactivation
   * @param {Class} EntityClass - The entity's class
   * @param {number} entityIndex - The entity index to remove
   */
  static _removeFromTypeActiveList(EntityClass, entityIndex) {
    removeFromTypeActiveList(EntityClass._activeList, entityIndex);
    GameObject._typeListChanged(EntityClass);
  }

  /**
   * Remove entities from their type's active list in one pass (despawnAll)
   * @param {Class} EntityClass - The entity's class
   * @param {Set<number>} indicesToRemove
   */
  static _batchRemoveFromTypeActiveList(EntityClass, indicesToRemove) {
    batchRemoveFromActiveEntities(EntityClass._activeList, indicesToRemove);
    GameObject._typeListChanged(EntityClass);
  }

  /**
   * Add an entity to its type's active list (sorted insert)
   * Called from spawn() after entity activation
   * @param {Class} EntityClass - The entity's class
   * @param {number} entityIndex - The entity index to add
   */
  static _addToTypeActiveList(EntityClass, entityIndex) {
    addToTypeActiveList(EntityClass._activeList, entityIndex);
    GameObject._typeListChanged(EntityClass);
  }

  /**
   * E-180: the type's active list changed; its version moves after the list's own writes (Atomics.add), so a logic
   * worker that reads the new version reads the new list.
   * @param {Class} EntityClass
   */
  static _typeListChanged(EntityClass) {
    const versions = GameObject.typeListVersions;
    if (versions !== null) Atomics.add(versions, EntityClass.entityType, 1);
  }

  /**
   * Collect all components from class hierarchy (delegates to utils.js)
   * Walks up the prototype chain and collects all unique components
   * @param {Class} EntityClass - The entity class to collect components from
   * @returns {Array<Component>} Array of unique component classes
   */
  static _collectComponents(EntityClass) {
    return collectComponents(EntityClass, GameObject, Transform);
  }

  /**
   * Build camelCase component name → class map (same layout logic_worker uses).
   * Called from Scene registration and logic worker pool creation so main-thread
   * entity views get working `this.rigidBody`-style accessors.
   * @param {Class} EntityClass
   */
  static _assignComponentClassMap(EntityClass) {
    const componentClassMap = {};
    const components = GameObject._collectComponents(EntityClass);
    for (const ComponentClass of components) {
      const componentName = ComponentClass.name;
      const camelCaseName = componentName.charAt(0).toLowerCase() + componentName.slice(1);
      componentClassMap[camelCaseName] = ComponentClass;
    }
    EntityClass._componentClassMap = componentClassMap;
    EntityClass._componentList = components;
  }

  /**
   * True when the entity at `index` is an EntityClass or a subclass of it.
   * For the index a collision callback or a message gets:
   *   onCollisionEnter(other) { if (GameObject.is(other, Coin)) Coin.sendFast(COLLECT, other); }
   * O(1) for the exact class, a short prototype walk for a base class; no allocation.
   * @param {number} index
   * @param {Function} EntityClass
   * @returns {boolean}
   */
  static is(index, EntityClass) {
    const type = Transform.entityType[index];
    if (type === EntityClass.entityType) return true;
    const C = GameObject.classByType[type];
    return C !== undefined && C.prototype instanceof EntityClass;
  }

  /**
   * True when the entity type at `index` lists ComponentClass (tags included).
   * @param {number} index
   * @param {Function} ComponentClass
   * @returns {boolean}
   */
  static hasComponent(index, ComponentClass) {
    const C = GameObject.classByType[Transform.entityType[index]];
    const list = C !== undefined ? C._componentList : undefined;
    return list !== undefined && list.includes(ComponentClass);
  }

  /**
   * Is this entity an EntityClass (or a subclass)? For another entity, use
   * GameObject.is(index, EntityClass).
   * @param {Function} EntityClass
   * @returns {boolean}
   */
  is(EntityClass) {
    return GameObject.is(this.index, EntityClass);
  }

  /**
   * Does this entity's type list ComponentClass? For another entity, use
   * GameObject.hasComponent(index, ComponentClass).
   * @param {Function} ComponentClass
   * @returns {boolean}
   */
  hasComponent(ComponentClass) {
    return GameObject.hasComponent(this.index, ComponentClass);
  }

  /**
   * Constructor - stores entity index
   * @param {number} index - Entity index (unique across all entities)
   * @param {Object} config - Scene config
   * @param {Object} logicWorker - Logic worker reference
   * @param {Object} [options]
   * @param {boolean} [options.page] - The page's instance: reads and writes the
   *   slot's shared data, but resets nothing and joins no pool (the scene does)
   *
   * DENSE COMPONENT ALLOCATION:
   * All components are allocated for all entities. Entity index === component index.
   * This simplifies code: just use SpriteRenderer.property[entityIndex] directly.
   * Unused slots have default values (0/false).
   */
  constructor(index, config = EMPTY_CONFIG, logicWorker = null, options = {}) {
    this.index = index;
    // E-167: the scene's config and this realm's LogicWorker (its API object: postMessage, queues) are the same for
    // every entity, so they live on the prototype and an entity carries only what is its own: every tick that
    // walks the entities reads their bytes. An instance made without them (hotSwap lists a class's fields from one,
    // on a logic worker too) leaves this realm's as they are.
    const proto = GameObject.prototype;
    if (config !== EMPTY_CONFIG && proto.config !== config) proto.config = config;
    if (logicWorker !== null && proto.logicWorker !== logicWorker) proto.logicWorker = logicWorker;
    // E-164: one field per component of the class (at most COMPONENT_FIELDS), declared here so every instance of a
    // class has one shape, and no more than it uses: every byte an entity carries is read by every tick that walks
    // the entities (painterMoveStressScene's ticks touch 300 000 of them).
    this.constructor._ensureComponentAccessors();
    const fields = this.constructor._componentSlotCount;
    if (fields > 0) this._c0 = null;
    if (fields > 1) this._c1 = null;
    if (fields > 2) this._c2 = null;
    if (fields > 3) this._c3 = null;
    if (fields > 4) this._c4 = null;
    if (fields > 5) this._c5 = null;
    if (fields > 6) this._c6 = null;
    if (fields > 7) this._c7 = null;
    if (fields > 8) this._c8 = null;
    if (fields > 9) this._c9 = null;
    if (fields > 10) this._c10 = null;
    if (fields > 11) this._c11 = null;
    this.bindToEntitySlot({ page: options.page === true, lazy: options.lazy === true });
  }

  /**
   * Wire this instance to its dense entity index: component flags, optional pool registration,
   * neighbor slice, accessors.
   *
   * @param {Object} opts
   * @param {boolean} [opts.page=false] - The page's instance: attach the
   *   component accessors only; do not reset Transform or push into pools.
   * @param {boolean} [opts.lazy=false] - E-209: made on the slot's first use, which may be a live entity: leave its
   *   Transform alone (the logic worker wrote every slot's type and "not active" at boot).
   */
  bindToEntitySlot({ page = false, lazy = false } = {}) {
    const index = this.index;
    const Ctor = this.constructor;

    this._onPage = page;
    this._spawnAborted = false;

    GameObject._classFlags(Ctor);

    if (!page) {
      if (!lazy) {
        Transform.entityType[index] = Ctor.entityType || 0;
        Transform.active[index] = 0;
      }
      // E-209: at its index (instances are made on first use, in any order). E-540: the realm's first instance, and a
      // class's, allocate their tables.
      GameObject._instanceTable()[index] = this;
      const own = GameObject._classInstanceTable(Ctor);
      if (Ctor.startIndex === undefined || Ctor.startIndex === null) own.push(this);
      else own[index - Ctor.startIndex] = this;
    }

    if (Grid._stride && Grid.neighborData) {
      this._neighborOffset = index * Grid._stride;
      this._neighbors = null;
    } else {
      this._neighborOffset = -1;
      this._neighbors = null;
    }

    Ctor._ensureComponentAccessors();
    // E-164: this entity's component instances, made on first use: the first COMPONENT_FIELDS in _c0 … _c11 (only
    // the fields the constructor declared for this class), the rest in E-139's slot array.
    const slots = Ctor._componentSlotCount;
    if (slots > 0) this._c0 = null;
    if (slots > 1) this._c1 = null;
    if (slots > 2) this._c2 = null;
    if (slots > 3) this._c3 = null;
    if (slots > 4) this._c4 = null;
    if (slots > 5) this._c5 = null;
    if (slots > 6) this._c6 = null;
    if (slots > 7) this._c7 = null;
    if (slots > 8) this._c8 = null;
    if (slots > 9) this._c9 = null;
    if (slots > 10) this._c10 = null;
    if (slots > 11) this._c11 = null;
    // E-167: only a class with more components than fields has the slot array. The page's instances have it too:
    // they are frozen (Scene._createPageInstances), so a component made on their first read is kept there.
    if (slots > COMPONENT_FIELDS || page) this._components = new Array(slots).fill(null);
  }

  /**
   * E-164: a component's instance on its first read through FIELD_GETTERS, kept in its field; null when this type
   * does not have the component.
   * @param {number} slot 0 … COMPONENT_FIELDS - 1
   */
  _makeComponent(slot) {
    // A page instance's fields stay null (it is frozen): its components are in the slot array.
    const onPage = this._onPage;
    if (onPage) {
      const kept = this._components[slot];
      if (kept !== null) return kept;
    }
    const spec = this.constructor._componentSlotSpecs[slot];
    if (!this._hasComponents[spec.name]) return null;
    // E-540: a component knows its entity by index only (what it needs of the entity's class, it reads by type).
    const instance = new spec.Class(this.index);
    if (onPage) {
      this._components[slot] = instance;
      return instance;
    }
    switch (slot) {
      case 0: this._c0 = instance; break;
      case 1: this._c1 = instance; break;
      case 2: this._c2 = instance; break;
      case 3: this._c3 = instance; break;
      case 4: this._c4 = instance; break;
      case 5: this._c5 = instance; break;
      case 6: this._c6 = instance; break;
      case 7: this._c7 = instance; break;
      case 8: this._c8 = instance; break;
      case 9: this._c9 = instance; break;
      case 10: this._c10 = instance; break;
      default: this._c11 = instance; break;
    }
    return instance;
  }

  /**
   * DX-MESSAGES: send entity `index` anything structured-cloneable: its onMessage(data) runs on the logic worker that
   * runs it, in its next frame, before its tick, with its own copy (the receiver may keep it). The receiver's class is
   * the address: `MySoldier.send(data, i)`; `GameObject.send(data, other)` when the sender does not know the class.
   * A clone and garbage on both sides: for data sent once or now and then (numbers sent often: sendFast; data every
   * frame: a SharedResource). To an entity spawned and not set up yet (a spawn from the page, say) it waits until the
   * entity is active (N-507). Dropped if the target despawns first. In debug mode an `index` that is not one of this
   * class (or a subclass) throws, naming its class.
   * @param {*} data
   * @param {number} index - the target entity's index
   * @returns {boolean} false when nothing was sent (no type defines onMessage, or `index` is neither a live entity nor
   *   one being spawned)
   */
  static send(data, index) {
    messageIndex(this, index, 'send');
    const active = Transform.active;
    if (active === null || active === undefined || index >= active.length) return false;
    if (active[index] === 0 && !Messages.isReserved(index)) return false;
    return Messages.send(index, data);
  }

  /**
   * DX-MESSAGES: send entity `index` numbers through its logic worker's inbox ring, with nothing made on either side:
   * its onMessage(data) runs in its next frame, before its tick. `numbers` is a number (it arrives as that number), a
   * numeric typed array or an array of numbers, up to 256 (they arrive as a Float64Array of their count that the engine
   * reuses: valid during onMessage, copy it to keep it). Strings and objects throw: send them with send(). In order
   * from one sender; no order between a send and a sendFast. To an entity spawned and not set up yet it waits until the
   * entity is active (N-507). Dropped if the target despawns first. In debug mode an `index` that is not one of this
   * class (or a subclass) throws, naming its class.
   * @param {number | ArrayLike<number>} numbers
   * @param {number} index - the target entity's index
   * @returns {boolean} false when not sent (no type defines onMessage, or the inbox is full: it warns once and drops)
   */
  static sendFast(numbers, index) {
    messageIndex(this, index, 'sendFast');
    return Messages.sendFast(index, numbers);
  }

  /**
   * Ensure component accessors are defined on the class prototype (called once per class)
   * This makes both core and custom components accessible via this.componentName
   *
   * E-139: the class numbers its components, and each getter reads its slot of the instance's `_components` by the
   * integer it captured. An integer-keyed load stays monomorphic whatever the slot, where the old getters, closures
   * of one function, read `_componentCache[name]` by a name that differed per closure, from an object filled in the
   * order each entity first touched its components (23 ns a read in componentGetterMicrobench against 7).
   */
  static _ensureComponentAccessors() {
    // Skip if already created for THIS SPECIFIC class (not inherited from parent)
    if (this.prototype.hasOwnProperty('_componentAccessorsCreated')) {
      return;
    }
    let slots = 0;
    const specs = [];

    // Core component class map
    const coreComponents = {
      transform: Transform,
      rigidBody: RigidBody,
      collider: Collider,
      spriteRenderer: SpriteRenderer,
    };

    // Get component class map from entity class (set during registration)
    const entityComponentMap = this._componentClassMap || {};

    // Define getters for all components this entity class uses
    for (const componentName of Object.keys(entityComponentMap)) {
      // Skip if getter already exists
      if (Object.getOwnPropertyDescriptor(this.prototype, componentName)) {
        continue;
      }

      const ComponentClass = entityComponentMap[componentName] || coreComponents[componentName];

      if (!ComponentClass) {
        continue;
      }

      // Define getter on prototype (shared by all instances)
      const slot = slots++;
      specs[slot] = { name: componentName, Class: ComponentClass };
      if (slot < COMPONENT_FIELDS) {
        Object.defineProperty(this.prototype, componentName, {
          get: FIELD_GETTERS[slot],
          enumerable: true,
          configurable: true,
        });
        continue;
      }
      Object.defineProperty(this.prototype, componentName, {
        get: markEngineAccessor(function () {
          const cached = this._components[slot];
          if (cached !== null) return cached;

          // Check if this entity TYPE has this component
          if (!this._hasComponents[componentName]) {
            return null;
          }

          // DENSE ALLOCATION: entityIndex === componentIndex
          // Create and cache the component instance using entity index directly
          const instance = new ComponentClass(this.index);
          this._components[slot] = instance;
          return instance;
        }),
        enumerable: true,
        configurable: true,
      });
    }

    // E-289: this class's own neighborCount and getNeighbor, unless it or a class between it and GameObject wrote one.
    if (this !== GameObject) {
      const proto = this.prototype;
      const readsCount = inheritsEngineMember(proto, 'neighborCount');
      const readsGet = inheritsEngineMember(proto, 'getNeighbor');
      const reads = readsCount || readsGet ? compiledNeighborReads() : null;
      if (reads !== null) {
        if (readsCount) Object.defineProperty(proto, 'neighborCount', reads.neighborCount);
        if (readsGet) Object.defineProperty(proto, 'getNeighbor', reads.getNeighbor);
      }
    }

    // Mark as created
    this._componentSlotCount = slots;
    this._componentSlotSpecs = specs;
    this.prototype._componentAccessorsCreated = true;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PROPERTY ACCESSORS (GETTERS & SETTERS)
  // Grouped by component: Transform → RigidBody → SpriteRenderer → Collider
  // N-170: the setters' early-outs compare a column with the value as float32 (Math.fround, or read back from
  // SETTER_ARGS). The columns are Float32Arrays, so a value that rounds to what the column holds (0.3, a speed ×
  // 0.00277) is the value already there: writing it again marks nothing dirty and sends Box2D nothing.
  // N-215, E-459: no per-frame setter passes its double to a call (SETTER_ARGS, above the class, says why): keep their
  // work in the functions they call (setterBytecodeSize.test.js).
  // E-470: set vx, set vy, set angularVelocity and setAnimationSpeed compare and store inline as set x does, then call
  // their component's static with the index. Their component bit is a literal (HAS_BODY 8, HAS_SPRITE 1, entityTypes.js;
  // an import costs 5 bytes of the 75), and it is tested before the column is read: without physics vx, vy and
  // angularVelocity are not bound (setterParity.test.js holds both).
  // ═══════════════════════════════════════════════════════════════════════════

  // ─────────────────────────────────────────────────────────────────────────────
  // TRANSFORM PROPERTIES
  // ─────────────────────────────────────────────────────────────────────────────

  /** Active state - whether entity is spawned and processing */
  get active() {
    return Transform.active[this.index];
  }
  set active(value) {
    Transform.active[this.index] = value;
  }

  /** Entity type ID (read-only, set during registration) */
  get entityType() {
    return Transform.entityType[this.index];
  }

  /**
   * Position X - forwards to Transform
   */
  get x() {
    return Transform.x[this.index];
  }
  set x(value) {
    const i = this.index;
    const col = Transform.x;
    if (col[i] !== Math.fround(value)) {
      col[i] = value;
      poseXMovedAt(i, this._componentBits);
    }
  }

  /**
   * Position Y - forwards to Transform
   */
  get y() {
    return Transform.y[this.index];
  }
  set y(value) {
    const i = this.index;
    const col = Transform.y;
    if (col[i] !== Math.fround(value)) {
      col[i] = value;
      poseYMovedAt(i, this._componentBits);
    }
  }

  /**
   * DX-WORLD3D: height above the floor (px, positive up; 0 the floor). It is drawn heightScaleY times higher, lights
   * from its height and casts from it; Box2D never reads it (a flyer collides in the plane unless the game filters it).
   * A child's is its parent's z plus transform.localZ, read-only.
   */
  get z() {
    return Transform.z[this.index];
  }
  set z(value) {
    Transform.setZ(this.index, value);
  }

  /**
   * Rotation in radians (HEAP channel written by WASM via b2Atan2; set syncs CS + cmd). The command goes to any body,
   * an implicit static one too: set x and set y send the rotation they read, and physics exports it back over this
   * channel, so a body that was never told would keep handing out an old rotation (N-118).
   */
  get rotation() {
    return Transform.rotation[this.index];
  }
  set rotation(value) {
    // E-533: Transform.setRotation's work (a double: its cos and sin are computed from it as given).
    SETTER_ARGS64[0] = value;
    rotationAt(this.index, this._componentBits);
  }

  /**
   * Face along a unit direction (cos, sin), with no trig: the rotation setter
   * without its cos/sin. For a body, `rotation` (the angle) follows after the
   * next physics step, as physics writes it; without a RigidBody it is set here.
   * @param {number} c cos of the angle (unit vector x)
   * @param {number} s sin of the angle (unit vector y)
   */
  setRotationCS(c, s) {
    const a = SETTER_ARGS64;
    a[0] = c;
    a[1] = s;
    rotationCSAt(this.index, this._componentBits);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // RIGIDBODY PROPERTIES
  // ─────────────────────────────────────────────────────────────────────────────

  /** Velocity X - returns 0 if entity has no RigidBody */
  get vx() {
    if (!this._hasComponents.RigidBody) return 0;
    return RigidBody.vx[this.index];
  }
  set vx(value) {
    const i = this.index;
    if (this._componentBits & 8 /* HAS_BODY */) {
      const B = RigidBody;
      const col = B.vx;
      if (col[i] !== fround(value)) {
        col[i] = value;
        B._vxStored(i);
      }
    }
  }

  /** Velocity Y - returns 0 if entity has no RigidBody */
  get vy() {
    if (!this._hasComponents.RigidBody) return 0;
    return RigidBody.vy[this.index];
  }
  set vy(value) {
    const i = this.index;
    if (this._componentBits & 8 /* HAS_BODY */) {
      const B = RigidBody;
      const col = B.vy;
      if (col[i] !== fround(value)) {
        col[i] = value;
        B._vyStored(i);
      }
    }
  }

  /** Angular velocity (rad/s) */
  get angularVelocity() {
    if (!this._hasComponents.RigidBody) return 0;
    return RigidBody.angularVelocity[this.index];
  }
  set angularVelocity(value) {
    const i = this.index;
    if (this._componentBits & 8 /* HAS_BODY */) {
      const B = RigidBody;
      const col = B.angularVelocity;
      if (col[i] !== fround(value)) {
        col[i] = value;
        B._angularVelocityStored(i);
      }
    }
  }

  /**
   * Lock / unlock body rotation (Box2D motionLocks.angularZ).
   * Prefer this or setFixedRotation() over raw RigidBody.fixedRotation[i]
   * so the command ring updates Box2D when a body already exists.
   */
  get fixedRotation() {
    if (!this._hasComponents.RigidBody) return 0;
    return RigidBody.fixedRotation[this.index];
  }
  set fixedRotation(value) {
    fixedRotationAt(this.index, this._componentBits, value);
  }

  /** Box2D body type. Prefer spawnConfig.isStatic or this property over raw SoA writes. */
  get isStatic() {
    if (!this._hasComponents.RigidBody) return false;
    return RigidBody.static[this.index] !== 0;
  }
  set isStatic(value) {
    bodyStaticAt(this.index, this._componentBits, value);
  }

  /**
   * DX-KINEMATIC: a kinematic body moves by its velocity alone (setVelocity, angularVelocity, moveKinematicTo): forces,
   * gravity and contacts do not move it, and it pushes the dynamic bodies it meets (a moving platform, a door, a lift).
   * On clears isStatic; off makes the body dynamic. Spawn key `isKinematic`.
   */
  get isKinematic() {
    if (!this._hasComponents.RigidBody) return false;
    return RigidBody.kinematic[this.index] !== 0 && RigidBody.static[this.index] === 0;
  }
  set isKinematic(value) {
    bodyKinematicAt(this.index, this._componentBits, value);
  }

  /**
   * Speed (px/s): sqrt(vx² + vy²), which Box2D writes with the velocities after each step (0 once the body sleeps)
   * when a registered type sets `static deriveSpeed = true`; 0 in a scene where none does, or without physics.
   */
  get speed() {
    if (!this._hasComponents.RigidBody) return 0;
    return RigidBody.speed[this.index];
  }

  /**
   * Body heading unit X (from Transform.rotC / Box2D b2Rot).
   */
  get forwardX() {
    return Transform.rotC[this.index];
  }

  /** Body heading unit Y */
  get forwardY() {
    return Transform.rotS[this.index];
  }

  /** Right unit X (rotate forward by -90°) */
  get rightX() {
    return this.forwardY;
  }

  /** Right unit Y */
  get rightY() {
    return -this.forwardX;
  }

  /**
   * Fill out with heading axes for entity index (zero alloc if out reused).
   * @param {number} index
   * @param {{ frontX?: number, frontY?: number, rightX?: number, rightY?: number }} out
   * @returns {typeof out}
   */
  static getHeadingAxes(index, out) {
    const frontX = Transform.rotC[index];
    const frontY = Transform.rotS[index];
    out.frontX = frontX;
    out.frontY = frontY;
    out.rightX = frontY;
    out.rightY = -frontX;
    return out;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // SPRITERENDERER PROPERTIES
  // Setters mark dirty for re-rendering. Both setter and method provided.
  // ─────────────────────────────────────────────────────────────────────────────

  /** Alpha (opacity) 0-1 */
  get alpha() {
    if (this._hasComponents.SpriteRenderer) return SpriteRenderer.alpha[this.index];
    if (this._hasComponents.adobeAnimComponent) return AdobeAnimComponent.alpha[this.index];
    if (this._hasComponents.lpcAnimComponent) return LpcAnimComponent.alpha[this.index];
    if (this._hasComponents.MeshRenderer) return MeshRenderer.alpha[this.index];
    return 1;
  }
  set alpha(value) {
    SETTER_ARGS[0] = value;
    alphaAt(this.index, this._componentBits);
  }

  /** Tint color (0xRRGGBB) */
  get tint() {
    if (this._hasComponents.SpriteRenderer) return SpriteRenderer.baseTint[this.index]; // Return user-facing RGB value
    if (this._hasComponents.adobeAnimComponent) return AdobeAnimComponent.tint[this.index];
    if (this._hasComponents.lpcAnimComponent) return LpcAnimComponent.tint[this.index];
    if (this._hasComponents.MeshRenderer) return MeshRenderer.tint[this.index] >>> 0;
    return 0xffffff;
  }
  set tint(value) {
    tintAt(this.index, this._componentBits, value);
  }

  /** Visibility flag */
  get visible() {
    if (this._hasComponents.SpriteRenderer) return SpriteRenderer.renderVisible[this.index] === 1;
    if (this._hasComponents.adobeAnimComponent) return AdobeAnimComponent.renderVisible[this.index] === 1;
    if (this._hasComponents.lpcAnimComponent) return LpcAnimComponent.renderVisible[this.index] === 1;
    if (this._hasComponents.MeshRenderer) return MeshRenderer.renderVisible[this.index] === 1;
    return false;
  }
  set visible(value) {
    visibleAt(this.index, this._componentBits, value);
  }

  // Flip lives in the sign of the stored scale (what the renderers read) and in
  // a flag, so the scale you set and read stays the scale you meant: with
  // flipX on, setScale(2) stores -2 and scaleX reads 2. Without a flip,
  // everything is as before (a negative scale still mirrors).

  /** Scale X (as you set it; a flip is not part of it) */
  get scaleX() {
    if (this._hasComponents.SpriteRenderer) {
      const v = SpriteRenderer.scaleX[this.index];
      return SpriteRenderer.flip[this.index] & 1 ? -v : v;
    }
    if (this._hasComponents.adobeAnimComponent) {
      const v = AdobeAnimComponent.scaleX[this.index];
      return AdobeAnimComponent.flip[this.index] & 1 ? -v : v;
    }
    if (this._hasComponents.lpcAnimComponent) {
      const v = LpcAnimComponent.scaleX[this.index];
      return LpcAnimComponent.flip[this.index] & 1 ? -v : v;
    }
    return 1;
  }
  set scaleX(value) {
    SETTER_ARGS[0] = value;
    scaleXAt(this.index, this._componentBits);
  }

  /** Scale Y (as you set it; a flip is not part of it) */
  get scaleY() {
    if (this._hasComponents.SpriteRenderer) {
      const v = SpriteRenderer.scaleY[this.index];
      return SpriteRenderer.flip[this.index] & 2 ? -v : v;
    }
    if (this._hasComponents.adobeAnimComponent) {
      const v = AdobeAnimComponent.scaleY[this.index];
      return AdobeAnimComponent.flip[this.index] & 2 ? -v : v;
    }
    if (this._hasComponents.lpcAnimComponent) {
      const v = LpcAnimComponent.scaleY[this.index];
      return LpcAnimComponent.flip[this.index] & 2 ? -v : v;
    }
    return 1;
  }
  set scaleY(value) {
    SETTER_ARGS[0] = value;
    scaleYAt(this.index, this._componentBits);
  }

  /** Mirror the sprite left-right (Adobe clips too). Independent of scale. */
  get flipX() {
    if (this._hasComponents.SpriteRenderer) return (SpriteRenderer.flip[this.index] & 1) !== 0;
    if (this._hasComponents.adobeAnimComponent) return (AdobeAnimComponent.flip[this.index] & 1) !== 0;
    if (this._hasComponents.lpcAnimComponent) return (LpcAnimComponent.flip[this.index] & 1) !== 0;
    return false;
  }
  set flipX(on) {
    flipBitAt(this.index, this._componentBits, 1, !!on);
  }

  /** Mirror the sprite top-bottom (Adobe clips too). Independent of scale. */
  get flipY() {
    if (this._hasComponents.SpriteRenderer) return (SpriteRenderer.flip[this.index] & 2) !== 0;
    if (this._hasComponents.adobeAnimComponent) return (AdobeAnimComponent.flip[this.index] & 2) !== 0;
    if (this._hasComponents.lpcAnimComponent) return (LpcAnimComponent.flip[this.index] & 2) !== 0;
    return false;
  }
  set flipY(on) {
    flipBitAt(this.index, this._componentBits, 2, !!on);
  }

  /**
   * @param {boolean} x - flipX
   * @param {boolean} [y] - flipY (unchanged when omitted)
   * @returns {this} For chaining
   */
  setFlip(x, y) {
    setFlipAt(this.index, this._componentBits, x, y);
    return this;
  }

  /** Is this entity's position inside the camera box? */
  get isOnScreen() {
    return Camera.isOnScreen(this.x, this.y);
  }

  /** Anchor X (0-1, 0.5 = center) - read-only, use setAnchor() */
  get anchorX() {
    if (this._hasComponents.SpriteRenderer) return SpriteRenderer.anchorX[this.index];
    if (this._hasComponents.adobeAnimComponent) return AdobeAnimComponent.anchorX[this.index];
    return 0.5;
  }

  /** Anchor Y (0-1, 1.0 = bottom) - read-only, use setAnchor() */
  get anchorY() {
    if (this._hasComponents.SpriteRenderer) return SpriteRenderer.anchorY[this.index];
    if (this._hasComponents.adobeAnimComponent) return AdobeAnimComponent.anchorY[this.index];
    return 1.0;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // COLLIDER PROPERTIES
  // ─────────────────────────────────────────────────────────────────────────────

  /** Collision radius - also syncs RigidBody mass from collider geometry */
  get radius() {
    if (!this._hasComponents.Collider) return 0;
    return Collider.radius[this.index];
  }

  set radius(value) {
    // Collider.setRadius owns the rule: circle shape, mass sync, body dirty.
    if ((this._componentBits & HAS_COLLIDER) !== 0) Collider.setRadius(this.index, value);
  }

  /** Collider width - also syncs RigidBody mass from collider geometry */
  get width() {
    if (!this._hasComponents.Collider) return 0;
    return Collider.width[this.index];
  }
  set width(value) {
    if ((this._componentBits & HAS_COLLIDER) !== 0) Collider.setWidth(this.index, value);
  }

  /** Collider height - also syncs RigidBody mass from collider geometry */
  get height() {
    if (!this._hasComponents.Collider) return 0;
    return Collider.height[this.index];
  }
  set height(value) {
    if ((this._componentBits & HAS_COLLIDER) !== 0) Collider.setHeight(this.index, value);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // METHODS - RENDERING (mark dirty)
  // Methods duplicate setter logic for zero-overhead when using method syntax
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Mark sprite as needing re-render
   */
  markDirty() {
    markDirtyAt(this.index, this._componentBits);
  }

  /**
   * Set alpha (opacity)
   * @param {number} value - Alpha 0-1
   * @returns {this} For chaining
   */
  setAlpha(value) {
    SETTER_ARGS[0] = value;
    alphaAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Set tint color
   * @param {number} value - Color as 0xRRGGBB
   * @returns {this} For chaining
   */
  setTint(value) {
    tintAt(this.index, this._componentBits, value);
    return this;
  }

  /**
   * Set visibility
   * @param {boolean} value - Visible or not
   * @returns {this} For chaining
   */
  setVisible(value) {
    visibleAt(this.index, this._componentBits, value);
    return this;
  }

  /** First sprite-queue layer name in the subscription mask. */
  get layerName() {
    return layerNameAt(this.index, this._hasComponents);
  }

  /**
   * E-537: entity.layerName by index: the first sprite layer entity i is subscribed to.
   * @param {number} i
   * @returns {string}
   */
  static layerName(i) {
    return layerNameAt(i, flagsAt(i));
  }

  /**
   * Subscribe this entity to one layer. Same as setLayers([layerName]).
   * @param {string} layerName
   * @returns {this}
   */
  setLayer(layerName) {
    applyLayerMaskAt(this.index, this._hasComponents, Layer.resolveOne(layerName, LAYER_SUBSCRIBE_KIND.GAME_OBJECT));
    return this;
  }

  /**
   * E-537: entity.setLayer(name) by index: entity i subscribed to one layer (its sprite, Adobe and mesh rows and its
   * collider's feed, as its type has them).
   * @param {number} i
   * @param {string} layerName
   */
  static setLayer(i, layerName) {
    applyLayerMaskAt(i, flagsAt(i), Layer.resolveOne(layerName, LAYER_SUBSCRIBE_KIND.GAME_OBJECT));
  }

  /**
   * Subscribe this entity to layers (sprites, compute, density bits).
   * Compute-only lists keep the sprite on ENTITIES.
   * @param {Array<string|number>} names
   * @returns {this}
   */
  setLayers(names) {
    applyLayerMaskAt(this.index, this._hasComponents, layersMaskOf(names));
    return this;
  }

  /**
   * E-537: entity.setLayers(names) by index.
   * @param {number} i
   * @param {Array<string|number>} names
   */
  static setLayers(i, names) {
    applyLayerMaskAt(i, flagsAt(i), layersMaskOf(names));
  }

  /**
   * Opaque compute flags packed into Body.flags (bit 1 reserved for static).
   * @param {number} bits
   * @returns {this}
   */
  setFeedBits(bits) {
    if (this._hasComponents.Collider) feedBitsAt(this.index, bits);
    return this;
  }

  /**
   * E-537: entity.setFeedBits(bits) by index (an entity whose type has no Collider keeps none).
   * @param {number} i
   * @param {number} bits
   */
  static setFeedBits(i, bits) {
    if (flagsAt(i).Collider) feedBitsAt(i, bits);
  }

  /** @returns {number} */
  getFeedBits() {
    if (!this._hasComponents.Collider || !Collider.feedBits) return 0;
    return Collider.feedBits[this.index] | 0;
  }

  /**
   * E-537: entity.getFeedBits() by index.
   * @param {number} i
   * @returns {number}
   */
  static getFeedBits(i) {
    if (!flagsAt(i).Collider || !Collider.feedBits) return 0;
    return Collider.feedBits[i] | 0;
  }

  /**
   * World-lock atlas tiling. `period` is world px per full texture repeat.
   * Optional `u0/v0` phase in 0..1 (parallax). Shader layers still tile in world
   * (internal screen upload reconstructs world XY).
   * @param {number} periodX
   * @param {number} [periodY]
   * @param {number} [u0=0]
   * @param {number} [v0=0]
   * @returns {this}
   */
  setTileWorld(periodX, periodY, u0 = 0, v0 = 0) {
    setTileWorldAt(this.index, this._componentBits, periodX, periodY, u0, v0);
    return this;
  }

  /**
   * Local-lock atlas tiling. Crop travels and rotates with the quad.
   * @param {number} periodX - world px per full texture repeat along the sprite
   * @param {number} [periodY]
   * @param {number} [u0=0] - UV offset 0..1
   * @param {number} [v0=0]
   * @returns {this}
   */
  setTileLocal(periodX, periodY, u0 = 0, v0 = 0) {
    setTileLocalAt(this.index, this._componentBits, periodX, periodY, u0, v0);
    return this;
  }

  /** Stretch UV across the quad / mesh (default). */
  clearTile() {
    clearTileAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Freeze current world-locked crop onto the quad (LOCAL). Use when a
   * world-tiled sprite becomes dynamic so rotation does not swim UVs.
   * @returns {this}
   */
  bakeWorldTileToLocal() {
    bakeWorldTileToLocalAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Set scale (uniform or non-uniform)
   * @param {number} x - Scale X
   * @param {number} [y] - Scale Y (defaults to x for uniform scale)
   * @returns {this} For chaining
   */
  setScale(x, y) {
    const a = SETTER_ARGS;
    a[0] = x;
    a[1] = y !== undefined ? y : x;
    setScaleAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Scale the sprite so it draws `width` × `height` world px (its current
   * sprite or animation, first frame). Without `height` it keeps the aspect.
   * Call after setSprite / setSpritesheet. Collider untouched: see
   * this.collider.fitToSprite().
   * @param {number} width
   * @param {number} [height]
   * @returns {this} For chaining
   */
  setDisplaySize(width, height) {
    setDisplaySizeAt(this.index, this._componentBits, width, height);
    return this;
  }

  /**
   * Set anchor point
   * @param {number} x - Anchor X (0-1)
   * @param {number} y - Anchor Y (0-1)
   * @returns {this} For chaining
   */
  setAnchor(x, y) {
    const a = SETTER_ARGS;
    a[0] = x;
    a[1] = y;
    setAnchorAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Set animation state index
   * @param {number} state - Animation state index
   * @returns {this} For chaining
   */
  setAnimationState(state) {
    setAnimationStateAt(this.index, this._componentBits, state);
    return this;
  }

  /**
   * Set animation speed: frames per 1/60 s, so fps / 60 (0.2 = 12 fps, the
   * spawn default). 0 holds the current frame.
   * @param {number} speed
   * @returns {this} For chaining
   */
  setAnimationSpeed(speed) {
    const i = this.index;
    if (this._componentBits & 1 /* HAS_SPRITE */) {
      const S = SpriteRenderer;
      const col = S.animationSpeed;
      if (col[i] !== fround(speed)) {
        col[i] = speed;
        S._animationSpeedStored(i);
      }
    }
    return this;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // METHODS - PHYSICS (batch operations)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Set position (writes SoA + enqueues Box2D SET_TRANSFORM).
   * @param {number} x - Position X
   * @param {number} y - Position Y
   * @returns {this} For chaining
   */
  setPosition(x, y) {
    const a = SETTER_ARGS;
    a[0] = x;
    a[1] = y;
    positionAt(this.index, this._componentBits);
    return this;
  }

  /**
   * DX-KINEMATIC: a kinematic body goes to (x, y), turned to `rotation` (radians; its own rotation when omitted), over
   * the next physics step, by velocity: it pushes what is in its way as a moving body does, and stops there. Call it
   * each tick to move along a path (a door that slides, a platform, a lift). Only for a kinematic body that follows no
   * parent; otherwise a warning, once per class.
   * @param {number} x - px
   * @param {number} y - px
   * @param {number} [rotation] - radians
   * @returns {this} For chaining
   */
  moveKinematicTo(x, y, rotation) {
    const a = SETTER_ARGS64;
    a[0] = x;
    a[1] = y;
    a[2] = rotation === undefined ? NaN : rotation;
    moveKinematicAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Set velocity (absolute). Writes SoA + enqueues Box2D SET_VELOCITY.
   * @param {number} vx - Velocity X (px/s)
   * @param {number} vy - Velocity Y (px/s)
   * @returns {this} For chaining
   */
  setVelocity(vx, vy) {
    const a = SETTER_ARGS;
    a[0] = vx;
    a[1] = vy;
    velocityAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Set fixedRotation (writes SoA + enqueues Box2D SET_FIXED_ROTATION).
   * Direct SoA poke RigidBody.fixedRotation[i] skips Box2D after body create.
   * @param {number|boolean} flag - 0/false free, 1/true locked
   * @returns {this}
   */
  setFixedRotation(flag) {
    fixedRotationAt(this.index, this._componentBits, flag);
    return this;
  }

  /** Accelerate toward (x, y) at `acc` px/s² for this tick (RigidBody.accelerateTowards' work). */
  accelerateTowards(x, y, acc) {
    const a = SETTER_ARGS64;
    a[0] = x;
    a[1] = y;
    a[2] = acc;
    accelerateTowardsAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Add to velocity (additive)
   * @param {number} dvx - Velocity X to add (px/s)
   * @param {number} dvy - Velocity Y to add (px/s)
   * @returns {this} For chaining
   */
  addVelocity(dvx, dvy) {
    const a = SETTER_ARGS64;
    a[0] = dvx;
    a[1] = dvy;
    addVelocityAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Scale velocity (multiplicative) - useful for linearDamping-style slowdown
   * @param {number} factor - Multiplier (0.95 = 5% slowdown)
   * @returns {this} For chaining
   */
  scaleVelocity(factor) {
    SETTER_ARGS64[0] = factor;
    scaleVelocityAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Add acceleration (px/s²). Logic zeros ax/ay at the start of this entity's
   * next tick; physics applies the current value every Box2D step until then.
   * One-shot kicks (shots, explosions) should use addVelocity, not this.
   * @param {number} x - Acceleration X (px/s²)
   * @param {number} y - Acceleration Y (px/s²)
   * @returns {this} For chaining
   */
  addAcceleration(x, y) {
    // RigidBody.addAcceleration's work (N-290: no write to the sleeping paint).
    const a = SETTER_ARGS64;
    a[0] = x;
    a[1] = y;
    accelerationAt(this.index, this._componentBits);
    return this;
  }

  /**
   * Push for this tick; call it every tick while it should act. Heavier bodies
   * react less. Holds until this body's next tick, like addAcceleration: to
   * push another body, use applyImpulse.
   * @param {number} fx - Force X (mass·px/s²)
   * @param {number} fy - Force Y (mass·px/s²)
   * @param {number} [atX] - World point; with atY the force also turns the body
   * @param {number} [atY]
   * @returns {this} For chaining
   */
  applyForce(fx, fy, atX, atY) {
    if ((this._componentBits & HAS_BODY) !== 0) RigidBody.applyForce(this.index, fx, fy, atX, atY);
    return this;
  }

  /**
   * Turn for this tick; call it every tick while it should act.
   * @param {number} torque - mass·px²/s² (rad/s² × inertia)
   * @returns {this} For chaining
   */
  applyTorque(torque) {
    if ((this._componentBits & HAS_BODY) !== 0) RigidBody.applyTorque(this.index, torque);
    return this;
  }

  /**
   * One kick on the next physics step (Box2D's own impulse). Heavier bodies
   * react less; several in one frame add up, from any worker. this.vx / vy
   * show it after that step.
   * @param {number} ix - Impulse X (mass·px/s)
   * @param {number} iy - Impulse Y (mass·px/s)
   * @param {number} [atX] - World point; with atY the impulse also spins the body
   * @param {number} [atY]
   * @returns {this} For chaining
   */
  applyImpulse(ix, iy, atX, atY) {
    if ((this._componentBits & HAS_BODY) !== 0) RigidBody.applyImpulse(this.index, ix, iy, atX, atY);
    return this;
  }

  /**
   * One spin kick on the next physics step.
   * @param {number} impulse - mass·px²/s
   * @returns {this} For chaining
   */
  applyAngularImpulse(impulse) {
    if ((this._componentBits & HAS_BODY) !== 0) RigidBody.applyAngularImpulse(this.index, impulse);
    return this;
  }

  /**
   * Wake or sleep the Box2D body (command ring → body_set_awake).
   * Writing RigidBody.sleeping alone does not change the solver.
   * @param {boolean} [awake=true]
   * @returns {this}
   */
  setAwake(awake = true) {
    awakeAt(this.index, this._componentBits, awake);
    return this;
  }

  /**
   * Set the spritesheet for this entity (for ANIMATED sprites)
   * After calling this, use setAnimation() to switch between animations
   *
   * @param {string} spritesheetName - Spritesheet name (e.g., "civil1", "civil2")
   *
   * @example
   * this.setSpritesheet("civil1");
   * this.setAnimation("walk_right");  // Uses civil1's walk_right animation
   * this.setAnimation("idle_down");   // Uses civil1's idle_down animation
   */
  setSpritesheet(spritesheetName) {
    setSpritesheetAt(this.index, this._componentBits, spritesheetName);
  }

  /**
   * Set animation within the current spritesheet
   * Must call setSpritesheet() first to set the spritesheet
   *
   * PERFORMANCE: Uses global cache to avoid repeated lookups
   *
   * @param {string} animationName - Animation name (e.g., "walk_right", "idle_down")
   *
   * @example
   * this.setSpritesheet("civil1");
   * this.setAnimation("walk_right");  // Uses civil1's walk_right animation
   */
  setAnimation(animationName, loop = true) {
    setAnimationAt(this.index, this._componentBits, animationName, loop);
  }

  /** setAnimation on an entity with a DirectionalSprite: its directionless animation, or a plain one pinned. */

  /**
   * Set animation loop behavior
   * @param {boolean} loop - Whether the animation should loop (true) or play once (false)
   * @returns {this} For chaining
   */
  setAnimationLoop(loop) {
    setAnimationLoopAt(this.index, this._componentBits, loop);
    return this;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // STATIC SPRITE METHODS
  // ═══════════════════════════════════════════════════════════════════════════
  //
  // Use setSprite() to display a STATIC (non-animated) texture on an entity.
  // This is different from setSpritesheet() + setAnimation() which is for animated sprites.
  //
  // WHAT CAN BE DISPLAYED:
  // 1. Static textures from assets.textures: "rock1", "blood", "smoke"
  // 2. Prefixed animation names: "civil1_hurt" (displays first frame)
  // 3. Specific animation frames: "civil1_hurt_5" (displays exact frame)
  // 4. A frame by parameters (spritesheet, animation, frameIndex)
  //
  // All of these are entries in the bigAtlas - they're treated uniformly. N-490: a frame of a longer animation is that
  // animation, its clock frozen on the frame, so getSpritesheetName / getAnimationName / getAnimationFrame give the
  // sheet, the animation and the frame back (setSprite(sheet, animation, frame) takes them).
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Set the sprite for this entity (for STATIC/non-animated display).
   *
   * USAGE PATTERNS:
   *
   * 1. Static texture (from assets.textures):
   *    ```js
   *    this.setSprite("rock1");
   *    this.setSprite("blood");
   *    ```
   *
   * 2. Specific frame by name (if you know the exact frame name):
   *    ```js
   *    this.setSprite("civil1_hurt_5");  // Last frame of hurt animation
   *    ```
   *
   * 3. Specific frame by parameters (recommended for animation frames):
   *    ```js
   *    this.setSprite("civil1", "hurt", -1);  // -1 = last frame
   *    this.setSprite("civil1", "walk_down", 0);  // 0 = first frame
   *    ```
   *
   * A frame of a longer animation stays on that frame whatever its animation speed; setSpritesheet or setAnimation
   * play it again. It reads back as getSpritesheetName(), getAnimationName() and getAnimationFrame().
   *
   * PERFORMANCE: Uses global cache to avoid repeated lookups.
   * String resolution happens ONCE per unique sprite, then cached.
   *
   * @param {string} spriteNameOrSheet - Sprite/frame name OR spritesheet name (if using params)
   * @param {string} [animation] - Animation name (only when using spritesheet param)
   * @param {number} [frameIndex=0] - Frame index within animation (0 = first, -1 = last)
   * @returns {this} For chaining
   *
   * @example
   * // Static texture
   * this.setSprite("rock1");
   *
   * @example
   * // Specific frame of an animation (for dead body decal, etc.)
   * this.setSprite("civil1", "hurt", -1);  // Last frame of hurt animation
   *
   * @example
   * // Direct frame name (if you already have it)
   * this.setSprite("civil1_hurt_5");
   */
  setSprite(spriteNameOrSheet, animation, frameIndex) {
    setSpriteAt(this.index, this._componentBits, spriteNameOrSheet, animation, frameIndex);
    return this;
  }

  // DX-ONEPATH decision 2: which sprite it shows, read through these (SpriteRenderer.hasSprite(i) and the rest by index),
  // not through the id columns.

  /**
   * Whether it shows a sprite: setSprite or setSpritesheet gave it one. false without a SpriteRenderer.
   * @returns {boolean}
   */
  hasSprite() {
    return (this._componentBits & HAS_SPRITE) !== 0 && SpriteRenderer.spritesheetId[this.index] !== 0;
  }

  /**
   * The name of the sheet its sprite comes from, as setSprite and setSpritesheet take it: the spritesheet, .lpc or Adobe
   * asset that declares it ('civil1'), 'bigAtlas' for a texture or a built-in. null without a sprite.
   * this.setSprite(this.getSpritesheetName(), this.getAnimationName()) shows a static sprite again.
   * @returns {string|null}
   *
   * @example
   * // The body left on the floor, from the person's own sheet
   * Decal.stamp({ spritesheet: this.getSpritesheetName(), animation: 'hurt', frame: -1, x: this.x, y: this.y });
   */
  getSpritesheetName() {
    return (this._componentBits & HAS_SPRITE) !== 0 ? SpriteRenderer.getSpritesheetName(this.index) : null;
  }

  /**
   * The name of the animation it shows, in that sheet: the one setSprite or setAnimation named (with a DirectionalSprite,
   * the direction's it draws, 'walk_left'), a texture's own name. null without a sprite or before setAnimation.
   * @returns {string|null}
   */
  getAnimationName() {
    return (this._componentBits & HAS_SPRITE) !== 0 ? SpriteRenderer.getAnimationName(this.index) : null;
  }

  /**
   * The frame of that animation drawn now, 0-based: the one on screen, from the animation's clock (where it started, its
   * speed, whether it loops: a play-once animation holds its last frame). A static sprite reads its frame (0 for a
   * texture). -1 without a sprite or an animation.
   * @returns {number}
   *
   * @example
   * // Red on the hurt animation's frame 1 (the blow), at whatever speed it plays
   * this.setTint(this.isAnimation('hurt') && this.getAnimationFrame() === 1 ? 0xff6666 : 0xffffff);
   */
  getAnimationFrame() {
    return (this._componentBits & HAS_SPRITE) !== 0 ? SpriteRenderer.getAnimationFrame(this.index) : -1;
  }

  /**
   * Whether it shows the animation `name`, as getAnimationName() names it (with a DirectionalSprite, the direction's:
   * 'walk_left'). Cheap enough for every tick: no string is compared.
   * @param {string} name
   * @returns {boolean}
   */
  isAnimation(name) {
    return (this._componentBits & HAS_SPRITE) !== 0 && SpriteRenderer.isAnimation(this.index, name);
  }

  /**
   * LIFECYCLE: Called every spawn from the pool (and the first spawn).
   * Override to set type defaults and this life's state (sprite, pose, HP).
   * Spawn applies `spawnConfig` keys first; this hook can override them.
   *
   * @param {Object} spawnConfig - Spawn-time parameters passed to spawn()
   *
   * Example:
   *   onSpawned(spawnConfig) {
   *     this.collider.radius = 15;
   *     this.x = spawnConfig.x ?? rng() * 800;
   *     this.y = spawnConfig.y ?? rng() * 600;
   *     this.setSprite('tree1');
   *   }
   */
  onSpawned(spawnConfig = {}) {
    // Override in subclasses
  }

  /**
   * LIFECYCLE: Called when entity is despawned (returned to pool)
   * Override in subclasses for cleanup, saving state, triggering effects, etc.
   *
   * Example:
   *   onDespawned() {
   *     this.saveStats();
   *     this.playDeathEffect();
   *     this.clearReferences();
   *   }
   */
  onDespawned() {
    // Override in subclasses
  }

  /**
   * LIFECYCLE: Called when entity enters screen (becomes visible)
   * Override in subclasses to enable expensive behaviors only for visible entities
   *
   * Example:
   *   onScreenEnter() {
   *     this.enableParticles();
   *     this.startAnimations();
   *   }
   */
  onScreenEnter() {
    // Override in subclasses
  }

  /**
   * LIFECYCLE: Called when entity exits screen (becomes invisible)
   * Override in subclasses to disable expensive calculations for off-screen entities
   *
   * Example:
   *   onScreenExit() {
   *     this.disableParticles();
   *     this.pauseAnimations();
   *   }
   */
  onScreenExit() {
    // Override in subclasses
  }

  /**
   * Check if this entity is currently colliding with another entity
   * Only works in logic worker context where collision tracking is available.
   *
   * @param {number|GameObject} other - Entity index or GameObject instance to check
   * @returns {boolean} True if currently colliding, false otherwise
   *
   * @example
   *   if (this.isCollidingWith(playerIndex)) {
   *     this.takeDamage(10);
   *   }
   *
   *   // Or with an instance:
   *   if (this.isCollidingWith(player)) {
   *     player.collectItem(this);
   *   }
   */
  isCollidingWith(other) {
    return collidingAt(this.index, typeof other === 'number' ? other : other.index);
  }

  /**
   * E-537: entity.isCollidingWith(other) by index: whether entities i and other touch in the latest completed frame
   * (logic workers only; a CollisionListener type in the scene).
   * @param {number} i
   * @param {number} other
   * @returns {boolean}
   */
  static isCollidingWith(i, other) {
    return collidingAt(i, other);
  }

  /**
   * Attach a visual-only decoration to this entity (DecorationPool; resolved in misc_worker).
   * @param {string} texture - bigAtlas texture name
   * @param {number} localX
   * @param {number} localY
   * @param {number} scaleX
   * @param {number} scaleY
   * @param {number} zIndex - signed inner sort (DECORATION_INNER_Z_MIN..DECORATION_INNER_Z_MAX); negative draws behind entity sprite (body is 0)
   * @param {Object} [extra] - optional DecorationPool.spawn fields; `sortOffsetY` moves the y it sorts at from this
   *   entity's sort line (a wall piece drawn at localY sorts at its foot), not where it draws or culls
   * @returns {number} decoration index or -1
   */
  addDecoration(texture, localX, localY, scaleX, scaleY, zIndex, extra) {
    return addDecorationAt(this.index, this.constructor.name, texture, localX, localY, scaleX, scaleY, zIndex, extra);
  }

  /**
   * E-537: entity.addDecoration(...) by index: a decoration attached to entity i, its pool index or -1. It makes no
   * facade: Decoration.get(id) makes one when code asks for it, and Decoration's statics take the id.
   * @param {number} i
   * @param {string} texture - bigAtlas texture name
   * @param {number} localX
   * @param {number} localY
   * @param {number} scaleX
   * @param {number} scaleY
   * @param {number} zIndex - signed inner sort; negative draws behind the entity's sprite
   * @param {Object} [extra] - optional DecorationPool.spawn fields
   * @returns {number} decoration index or -1
   */
  static addDecoration(i, texture, localX, localY, scaleX, scaleY, zIndex, extra) {
    return addDecorationAt(i, entityName(i), texture, localX, localY, scaleX, scaleY, zIndex, extra);
  }

  /**
   * Number of decorations attached to this entity (see addDecoration).
   * Uses the shared attachment table; no instance fields required.
   * @returns {number}
   */
  getAttachedDecorationCount() {
    return DecorationPool.getAttachedCount(this.index);
  }

  /**
   * E-537: entity.getAttachedDecorationCount() by index.
   * @param {number} i
   * @returns {number}
   */
  static getAttachedDecorationCount(i) {
    return DecorationPool.getAttachedCount(i);
  }

  /**
   * Decoration pool index at attachment slot `slot` (0 .. getAttachedDecorationCount() - 1).
   * @param {number} slot
   * @returns {number} pool index, or -1
   */
  getAttachedDecorationIndex(slot) {
    return DecorationPool.getAttachedDecorationIndex(this.index, slot);
  }

  /**
   * E-537: entity.getAttachedDecorationIndex(slot) by index: the pool index at entity i's attachment slot, or -1.
   * @param {number} i
   * @param {number} slot
   * @returns {number}
   */
  static getAttachedDecorationIndex(i, slot) {
    return DecorationPool.getAttachedDecorationIndex(i, slot);
  }

  /**
   * Lazy facade for an attached decoration at `slot` (same as Decoration.get(poolIndex)).
   * @param {number} slot
   * @returns {Decoration | null}
   */
  getAttachedDecoration(slot) {
    const poolIndex = this.getAttachedDecorationIndex(slot);
    if (poolIndex < 0) return null;
    return Decoration.get(poolIndex);
  }

  /**
   * Despawn this entity (return to pool)
   *
   * THREAD-SAFE ARCHITECTURE:
   * - Any thread can call lifecycle hooks (onDespawned)
   * - Any thread can deactivate components (unique index)
   * - Any thread can do atomic freeList push
   * - List updates (activeEntities, perTypeActive, queries) are QUEUED
   * - Only logic0 processes list updates (at start of each frame)
   */
  /**
   * Pools a slot holds besides its component flags: collider layer feeds,
   * attached decorations, extra fixtures, joints, chain points, custom mesh. despawn
   * and despawnAll both call this after onDespawned. despawnAll had drifted and
   * freed neither fixtures nor feeds (a save restore leaked the terrain's
   * fixtures on every load), and neither path freed chain points (a recycled
   * slot kept the old chain, which the next save wrote).
   * @param {number} i
   */
  static _releaseSlotResources(i) {
    // DX-PARENT: its life ends (with any link alive), so its own children are orphans that physics finds; as a child it
    // lets its parent go (one read for any other entity).
    Transform.endLife(i);
    if (hasParent(i)) Transform.clearLink(i);
    if (Collider.layerMask) {
      const old = Collider.layerMask[i] | 0;
      if (old) {
        Collider.layerMask[i] = 0;
        syncColliderFeed(i, old, 0);
      }
    }
    DecorationPool.clearAttachedAndDespawnAll(i);
    ColliderFixture.removeAllForEntity(i);
    // N-130: the joints too, or the next entity spawned into this index is born jointed to the old partner. One read
    // for an entity with none: the head of its joint list.
    if (Joint.head && Joint.head[i] !== Joint.INVALID_INDEX) Joint.removeAllForEntity(i);
    slotReleased(i);
    if (ChainPoints.begin && ChainPoints.begin[i] >= 0) ChainPoints.clearForEntity(i);
    MeshGeometry.clearEntity(i);
  }

  /**
   * Every component's active flag off, and the per-slot state a recycled slot
   * must not show: a sprite collect→emit would draw, a light, a flash. despawn,
   * despawnAll and a spawn called off in onSpawned call this after
   * _releaseSlotResources (they had each kept their own copy). Arrays a realm
   * does not bind are skipped.
   * @param {number} i
   */
  static _deactivateSlotComponents(i) {
    Transform.active[i] = 0;
    staticSceneryChangedAt(i);
    Messages.releaseGeneration(i);
    Tween.cancelForDespawn(i);
    if (RigidBody.active) RigidBody.active[i] = 0;
    // HEAP slot hygiene — destroy is markBodyDirty. Do not setAwake.
    if (RigidBody.sleeping) RigidBody.sleeping[i] = 0;
    if (Collider.active) Collider.active[i] = 0;
    if (SpriteRenderer.active) {
      SpriteRenderer.active[i] = 0;
      SpriteRenderer.renderVisible[i] = 0;
      SpriteRenderer.spritesheetId[i] = 0;
      SpriteRenderer.animationState[i] = -1;
    }
    if (MeshRenderer.active) MeshRenderer.active[i] = 0;
    if (AdobeAnimComponent.active) AdobeAnimComponent.active[i] = 0;
    if (LpcAnimComponent.active) LpcAnimComponent.active[i] = 0;
    if (LightEmitter.active) {
      LightEmitter.active[i] = 0;
      resetLightEmitterRow(i);
    }
    if (ShadowCaster.active) ShadowCaster.active[i] = 0;
    if (FlashComponent.active) {
      FlashComponent.active[i] = 0;
      FlashComponent.lifespan[i] = 0;
      FlashComponent.currentLife[i] = 0;
      FlashComponent.initialRadius[i] = 0;
      FlashComponent.initialGlow[i] = 0;
    }
    if (LightOccluder.active) LightOccluder.active[i] = 0;
  }

  despawn() {
    // The page's instance asks logic0, which runs the despawn; so does one made on a custom worker.
    if (this._onPage || remoteRealm !== null) {
      GameObject.despawn(this.index);
      return;
    }
    GameObject._despawnAt(this.constructor, this.index, this);
  }

  /**
   * EntityClass's entity i: its onDespawned. E-528: the static form (the entity's index, `this` the class) wins over the
   * method, which runs on `instance` (null: none made). In a worker one that throws is reported and the despawn goes on,
   * as a spawn does past its onSpawned: stopped there the entity stayed drawn and solid, never ticked again, and no
   * later despawn could take it.
   * @param {Function} EntityClass
   * @param {number} i
   * @param {GameObject|null} instance
   */
  static _tellDespawned(EntityClass, i, instance) {
    const onDespawned = EntityClass.onDespawned;
    try {
      if (typeof onDespawned === 'function') onDespawned.call(EntityClass, i);
      else if (instance !== null && instance.onDespawned) instance.onDespawned();
    } catch (error) {
      if (!currentLogicWorker()) throw error;
      reportWorkerError(error, 'onDespawned', EntityClass.name, i);
    }
  }

  /**
   * The despawn of EntityClass's entity i on this thread (despawn(), static despawn). E-528: `instance` is its instance
   * here, or null: a type whose onDespawned is static (or that has none) needs none to despawn.
   * @param {Function} EntityClass
   * @param {number} i
   * @param {GameObject|null} instance
   */
  static _despawnAt(EntityClass, i, instance) {
    // Claim the slot once: of two despawns at once (logic0's of an orphaned child and its own on another worker, or
    // two workers) one runs, and the other finds ACTIVE_DESPAWNING, as does a despawn from inside onDespawned. A plain
    // read let both through, and the free list then had the slot twice.
    // 0 = inactive: during spawn, onSpawned may reject before activate.
    const activeState = Atomics.compareExchange(Transform.active, i, 1, ACTIVE_DESPAWNING);
    if (activeState !== 1) {
      if (activeState !== 0 || abortSpawnHere(i) || Messages.callOffHandedOff(i)) return;
      if (Transform.active[i] === 1) GameObject._despawnAt(EntityClass, i, instance); // set up between the two reads
      else if (instance !== null) instance._spawnAborted = true;
      return;
    }

    const entityType = EntityClass.entityType;
    const hadPhysicsBody =
      !!(RigidBody.active?.[i] || Collider.active?.[i]);

    // ========================================
    // LIFECYCLE HOOKS (SAFE - local call)
    // ========================================
    // LIFECYCLE: Call onDespawned() BEFORE deactivating
    // This allows cleanup, saving state, triggering effects, etc.
    GameObject._tellDespawned(EntityClass, i, instance);

    GameObject._releaseSlotResources(i);
    GameObject._deactivateSlotComponents(i);
    // Active flags are already 0. The generation bump force-publishes lifecycle
    // even inside another spawn window, and the physics step destroys this body.
    if (hadPhysicsBody) bumpBodyGeneration(i);

    // ========================================
    // FREE LIST PUSH (ATOMIC - any thread)
    // ========================================
    // Lock-free CAS push (Treiber stack) - safe against concurrent
    // spawns/despawns from any worker or the main thread
    GameObject.writeForceProcessOnLogicWorker(i, entityType, FORCE_PROCESS_ON_LOGIC_WORKER_NONE);

    if (EntityClass.freeList && EntityClass.freeListTop) {
      pushEntity(EntityClass.freeListTop, EntityClass.freeList, i, EntityClass.startIndex);
    }

    // ========================================
    // LIST UPDATES (QUEUED - processed by logic0)
    // ========================================
    // Queue list removal for logic0 to process at start of next frame
    // This avoids race conditions in sorted list operations
    const logicWorker = currentLogicWorker();
    if (logicWorker) {
      logicWorker.queueDespawnListUpdate(i, entityType, EntityClass);
    }
  }

  /**
   * Despawn another entity, with the same call in the scene and in entities
   * (the counterpart of Enemy.spawn):
   *   onCollisionEnter(other) { if (GameObject.is(other, Coin)) Coin.despawn(other); }
   * Takes the entity or its index (callbacks give indices). On a class it
   * despawns only that class's entities (subclasses count); GameObject.despawn
   * takes any. An entity ends itself with this.despawn(), which also works
   * inside its own onSpawned. On the page it is sent to logic0 and runs there.
   * @param {number|GameObject} entity
   * @returns {boolean} false when nothing was despawned or sent: not an entity
   *   of this class, or (in a worker) not alive nor being spawned
   */
  static despawn(entity) {
    const i = typeof entity === 'number' ? entity : entity != null ? entity.index : -1;
    const types = Transform.entityType;
    if (!types || !(i >= 0 && (i | 0) === i && i < types.length)) return false;
    if (this !== GameObject && !GameObject.is(i, this)) {
      warnDespawnOtherClassOnce(this.name, i);
      return false;
    }

    if (isMainThread()) {
      // No active check here: a spawn sent from this thread is not active yet.
      const scene = window.scene;
      if (!scene) return false;
      scene._despawnFromPage(i);
      return true;
    }
    if (remoteRealm !== null) {
      // A custom worker: logic0 despawns it, as for the page.
      remoteRealm.despawnRemote(i);
      return true;
    }

    const C = GameObject.classByType[types[i]];
    if (C === undefined) return false;
    if (Transform.active[i] !== 1) {
      // E-528: in its own spawn on this worker (an onSpawned that despawns its entity by index: a static one has no
      // `this`), the spawn is called off, as this.despawn() calls it off.
      if (Transform.active[i] !== 0) return false;
      // E-534: the spawning stack keeps the flag, by index: no instance made to carry it.
      if (isSpawningHere(i)) return abortSpawnHere(i);
      // Handed to another worker and not set up yet there.
      if (Messages.callOffHandedOff(i)) return true;
      if (Transform.active[i] !== 1) return false; // else set up between the two reads
    }
    // E-528: the instance despawns the entity when there is one, or when an onDespawned method needs one; a type
    // whose onDespawned is static, or that has none, makes none.
    let instance = C.instances[i - C.startIndex];
    if ((instance === undefined || instance === null) && typePlanOf(C).methodOnDespawned) {
      instance = GameObject._instanceOf(C, i);
      if (instance === undefined || instance === null) return false;
    }
    if (instance !== undefined && instance !== null) instance.despawn();
    else GameObject._despawnAt(C, i, null);
    return true;
  }

  /**
   * Get count of neighbors for this entity
   * Reads directly from spatial worker's SAB - always current. The spatial workers build a list for every entity
   * with a visualRange (Collider.visualRange > 0), from before the first frame (SST-21); without one it stays 0.
   * @returns {number} Number of neighbors
   */
  get neighborCount() {
    const nd = Grid._neighborData;
    const o = this._neighborOffset;
    if (nd === null || o < 0) return 0;
    return nd[o];
  }

  /** Typed view into the neighbor SAB. Created on first read, not at bind. */
  _neighborView() {
    if (this._neighbors) return this._neighbors;
    if (this._neighborOffset < 0 || !Grid.neighborData) return null;
    const view = new (EntityIdArray())(
      Grid.neighborData.buffer,
      Grid.neighborData.byteOffset + (this._neighborOffset + 1) * entityIdBytes(),
      Grid.maxNeighbors
    );
    // A page instance is frozen: it builds the view on each call.
    if (!this._onPage) this._neighbors = view;
    return view;
  }

  /** Valid for 0 ≤ i < neighborCount; past that it reads the next entity's row. */
  getNeighbor(i) {
    return Grid._neighborData[this._neighborOffset + 1 + i];
  }

  getAllNeighborIds() {
    return this._neighborView().subarray(0, this.neighborCount);
  }

  /**
   * Get all neighbor instances as an array.
   * Allocates a new array each call - avoid in hot paths (e.g. per-entity tick).
   * Prefer getAllNeighborIds() + manual loop, or getAllNeighborInstancesMut(out) for zero-alloc.
   * @returns {GameObject[]} Array of neighbor GameObject instances
   */
  getAllNeighborInstances() {
    const count = this.neighborCount;
    const result = new Array(count);
    const neighbors = this._neighborView();

    for (let i = 0; i < count; i++) {
      result[i] = GameObject._at(neighbors[i]);
    }

    return result;
  }

  /**
   * Fill a provided array with neighbor instances (zero-alloc).
   * Caller provides the array; it is cleared and filled. Use for hot paths.
   * @param {GameObject[]} out - Array to fill (will be resized to neighborCount)
   * @returns {GameObject[]} The same array, filled with neighbor instances
   */
  getAllNeighborInstancesMut(out) {
    const count = this.neighborCount;
    const neighbors = this._neighborView();

    for (let i = 0; i < count; i++) {
      out[i] = GameObject._at(neighbors[i]);
    }
    out.length = count;
    return out;
  }

  getJointCount() {
    return Joint.getJointCount(this.index);
  }

  getJoint(i) {
    return Joint.getJoint(this.index, i);
  }

  getJoints() {
    const n = this.getJointCount();
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = this.getJoint(i);
    return out;
  }

  /**
   * LIFECYCLE: Main update — called every frame while this type is on a tick list.
   * Omit the override (or set tickInterval = 0) so logic workers skip the type.
   * Do not write an empty tick(){}. Do not assign this.tick on an instance.
   *
   * Note: this._neighbors and this.neighborCount are updated before this is called
   * Input comes from the static Mouse, Keyboard and Gamepad classes
   *
   * @param {number} dtRatio - Delta time ratio normalized to 60fps (1.0 = 16.67ms frame)
   * @param {number} deltaTime - Actual time since last frame in milliseconds
   * @param {number} accumulatedTime - Total time elapsed since worker start (ms)
   * @param {number} frameNumber - Current frame number (starts at 1)
   *
   * Example:
   *   tick(dtRatio, deltaTime, accumulatedTime, frameNumber) {
   *     // Use dtRatio for frame-rate independent movement
   *     this.x += this.speed * dtRatio;
   *
   *     // Use deltaTime (ms) for precise timing calculations
   *     this.elapsedMs += deltaTime;
   *
   *     // Use accumulatedTime (ms) for animations synced to game time
   *     this.alpha = Math.sin(accumulatedTime * 0.002) * 0.5 + 0.5;
   *
   *     // Use frameNumber for frame-based logic
   *     if (frameNumber % 60 === 0) this.doSomethingEverySecond();
   *   }
   */
  tick(dtRatio, deltaTime, accumulatedTime, frameNumber) {
    // Override in subclasses
  }

  /**
   * Unity-style collision callback: Called on the first frame when this entity collides with another
   * Override in subclasses to handle collision start events
   *
   * @param {number} otherIndex - Index of the other entity in collision
   */
  /**
   * DX-MESSAGES: a message from Type.send(data, i) (its own copy) or Type.sendFast(numbers, i) (the number sent, or a
   * Float64Array the engine reuses: valid during this call). Runs on the logic worker that runs the entity, in the frame
   * after it was sent, before the ticks. Override it.
   * @param {*} data
   */
  onMessage(data) {}

  /**
   * DX-TWEENEND: one of its tweens ended its last cycle (after its delay, repeats and yoyo). Not after Tween.cancel or a
   * despawn; once for an xy + paint pair; never for Tween.toZoom. Runs on the entity's logic worker, before the ticks.
   * Override it.
   * @param {number} slot - what Tween.to returned for it, already free (compare it with the slot you kept)
   */
  onTweenEnd(slot) {}

  /**
   * DX-QUERYHOOK: the answer to a query this entity asked a frame before with Box2d.queryAABBNextFrame,
   * overlapCircleNextFrame, castRayClosestNextFrame, castRayAllNextFrame, LiquidFun.queryAABBNextFrame or
   * rayCastNextFrame. Runs on the logic worker that asked, before the ticks; none after a despawn. Override it.
   * @param {number} requestId - the id the request gave, as it gave it
   * @param {number} count - the hits in `hits`
   * @param {{ index: Int32Array, fraction: Float32Array, x: Float32Array, y: Float32Array }} hits - the worker's own,
   *   reused by every answer (read them during the call): the entities (LiquidFun's: the particles), and for the rays
   *   where each hit along the ray (0..1) and its point
   */
  onPhysicsQuery(requestId, count, hits) {}

  /**
   * A play-once animation finished, on screen or off: a spritesheet animation
   * (setAnimation(name, false)) or an Adobe clip played without loop, once its last frame
   * has had its time. Runs on the logic worker that ticks the entity, after the ticks.
   * Override it.
   * @param {string} name - animation or clip name
   */
  onAnimationEnd(name) {}

  /**
   * DX-GPUANIM phase 5: a step of its .lpc action (LpcAnimComponent) that names an event started ('fire', 'hit',
   * 'land'...): once for every such step its clock passed since the frame before, loops included, on screen or off.
   * Runs on the logic worker that ticks the entity, after the ticks. Override it.
   * @param {string} name - the event's name, as the .lpc file writes it
   */
  onAnimationEvent(name) {}

  /**
   * DX-DIRSPRITE: the direction a DirectionalSprite draws changed (and once when it draws its first); DX-LPCFACING: or
   * an LpcAnimComponent's. Runs on a logic worker after the ticks of the frame it changed in. Override it for what
   * follows a direction: a collider, an anchor, a light on the front.
   * @param {string} direction - the sheet's name of it ('left', 'downRight', '12'); a .lpc character's 'up', 'left',
   *   'down' or 'right'
   */
  onDirectionChanged(direction) {}

  onCollisionEnter(otherIndex) {
    // Override in subclasses
  }

  /**
   * Unity-style collision callback: Called every frame while this entity is colliding with another
   * Override in subclasses to handle continuous collision
   *
   * @param {number} otherIndex - Index of the other entity in collision
   */
  onCollisionStay(otherIndex) {
    // Override in subclasses
  }

  /**
   * Unity-style collision callback: Called on the first frame when this entity stops colliding with another
   * Override in subclasses to handle collision end events
   *
   * @param {number} otherIndex - Index of the other entity that was in collision
   */
  onCollisionExit(otherIndex) {
    // Override in subclasses
  }

  /**
   * Box2D contact-hit callback: Called when a hard impact occurs above the world
   * hit-event threshold. Opt-in via Collider.enableHitEvents. Override in subclasses.
   *
   * @param {number} otherIndex - Index of the other entity in the impact
   * @param {number} px - Contact point X (world space)
   * @param {number} py - Contact point Y (world space)
   * @param {number} nx - Contact normal X (points away from this entity)
   * @param {number} ny - Contact normal Y (points away from this entity)
   * @param {number} approachSpeed - Relative approach speed at impact
   */
  onCollisionHit(otherIndex, px, py, nx, ny, approachSpeed) {
    // Override in subclasses
  }

  /**
   * Box2D joint-break callback: Called when a joint on this entity exceeds its
   * force/torque threshold (Joint.addX opts.forceThreshold / torqueThreshold) and
   * is destroyed. Requires JointBreakListener on this entity type.
   *
   * @param {number} jointIndex - Weed Joint pool index that broke
   * @param {number} entityA - First entity of the broken joint
   * @param {number} entityB - Second entity of the broken joint
   */
  onJointBreak(jointIndex, entityA, entityB) {
    // Override in subclasses
  }

  /**
   * LIFECYCLE: Called when this entity is hit by a bullet (raycast impact)
   * Override in subclasses to apply damage, spawn effects, etc.
   *
   * @param {number} damage - Damage amount
   * @param {number} hitX - Impact X in world space
   * @param {number} hitY - Impact Y in world space
   * @param {number} ownerId - Shooter entity index, or -1: the bullet had none, or it died since the shot
   * @param {number} shooterEntityType - Shooter's entity type (for team/friendly fire)
   */
  onGotShot(damage, hitX, hitY, ownerId, shooterEntityType) {
    // Override in subclasses
  }

  /**
   * Take `wanted` out of EntityClass's free list, so spawn(EntityClass, config, index)
   * can put entities back at exactly those indices (a hot reload restores the scene
   * where it was). The other free indices keep their order. Restore time only: O(pool).
   * @param {Function} EntityClass
   * @param {Set<number>} wanted
   * @returns {Set<number>} the wanted indices that were free and are now taken
   */
  static _takeFreeIndices(EntityClass, wanted) {
    const taken = new Set();
    const top = EntityClass.freeListTop;
    const links = EntityClass.freeList;
    if (!top || !links || wanted.size === 0) return taken;
    const start = EntityClass.startIndex;
    const free = [];
    for (let i = popEntity(top, links, start); i >= 0; i = popEntity(top, links, start)) free.push(i);
    // Push back in reverse so the first one popped is on top again.
    for (let k = free.length - 1; k >= 0; k--) {
      const i = free[k];
      if (wanted.has(i)) taken.add(i);
      else pushEntity(top, links, i, start);
    }
    return taken;
  }

  /**
   * SPAWNING SYSTEM: Spawn an entity from the pool (activate an inactive entity)
   *
   * The same call on the page (the scene) and in logic workers:
   *   Ball.spawn({ x: 100, y: 200 })
   * Returns the Ball, or null when the pool is full. It is live at once when
   * this thread sets it up. On the page, or when the class is pinned to another
   * logic worker, a logic worker sets it up next frame: until then the spawn
   * overwrites what you write to it, so pass its setup in the config.
   * Ball.despawn(ball) is the counterpart.
   *
   * THREAD-SAFE ARCHITECTURE:
   * - Any thread can do atomic freeList pop and get index IMMEDIATELY
   * - Any thread can set component data and call lifecycle hooks
   * - List updates (activeEntities, perTypeActive, queries) are QUEUED
   * - Only logic0 processes list updates (at start of each frame)
   *
   * @param {Object} [spawnConfig] - Initial configuration (position, velocity, etc.)
   * @returns {GameObject|null}
   */
  static spawn(spawnConfig = {}) {
    const EntityClass = this;
    if (typeof spawnConfig === 'function' || EntityClass === GameObject) {
      const name = typeof spawnConfig === 'function' ? spawnConfig.name : 'Enemy';
      console.error(`WeedJS: spawn on the entity class: ${name}.spawn(config).`);
      return null;
    }
    if (spawnConfig === null) spawnConfig = {};

    if (isMainThread()) {
      // The page reserves the index; a logic worker sets the entity up.
      const scene = window.scene;
      if (!scene) {
        console.error(`WeedJS: ${EntityClass.name}.spawn(): no scene is running.`);
        return null;
      }
      const index = scene._spawnFromPage(EntityClass, spawnConfig);
      return index < 0 ? null : GameObject._instanceOf(EntityClass, index);
    }
    if (remoteRealm !== null) {
      // A custom worker reserves the index; a logic worker sets the entity up, as for the page.
      const index = remoteRealm.spawnRemote(EntityClass, spawnConfig);
      return index < 0 ? null : GameObject._instanceOf(EntityClass, index);
    }
    return GameObject._spawnAt(EntityClass, spawnConfig, -1);
  }

  /**
   * The ECS way's spawn (E-534): Enemy.spawnIndex({ x, y }) returns the entity's index, or -1 when the pool is full,
   * and makes no instance. The config's engine keys (x, y, rotation, velocities, alpha, tint, scale, flips, a
   * collider's radius or size, layers, a parent) go to the columns through the component statics; the class's
   * static onSpawned(i, config) reads its own keys. A class whose onSpawned is a method gets its instance, which that
   * method runs on. The same call in the scene and in entities; live at once when this thread sets it up.
   * @param {Object} [spawnConfig]
   * @returns {number} the entity's index, or -1
   */
  static spawnIndex(spawnConfig = {}) {
    const EntityClass = this;
    if (typeof spawnConfig === 'function' || EntityClass === GameObject) {
      const name = typeof spawnConfig === 'function' ? spawnConfig.name : 'Enemy';
      console.error(`WeedJS: spawnIndex on the entity class: ${name}.spawnIndex(config).`);
      return -1;
    }
    if (spawnConfig === null) spawnConfig = {};
    if (isMainThread()) {
      const scene = window.scene;
      if (!scene) {
        console.error(`WeedJS: ${EntityClass.name}.spawnIndex(): no scene is running.`);
        return -1;
      }
      return scene._spawnFromPage(EntityClass, spawnConfig);
    }
    if (remoteRealm !== null) return remoteRealm.spawnRemote(EntityClass, spawnConfig);
    return GameObject._spawnAt(EntityClass, spawnConfig, -1, false);
  }

  /**
   * @internal Spawn on this logic worker. preAssignedIndex ≥ 0 is an index
   * another thread already reserved (the page, the ring, an owner handoff);
   * −1 pops one here.
   * @param {Function} EntityClass
   * @param {Object} spawnConfig
   * @param {number} preAssignedIndex
   * @param {boolean} [wantInstance=true] - false: spawnIndex's spawn (E-534), which returns the index (-1 for none) and
   *   makes no instance unless the class's onSpawned is a method
   * @returns {GameObject|null|number}
   */
  static _spawnAt(EntityClass, spawnConfig, preAssignedIndex, wantInstance = true) {
    const fail = wantInstance ? null : -1;
    // Validate EntityClass has required metadata
    if (EntityClass.startIndex === undefined || EntityClass.poolSize === undefined) {
      console.error(
        `Cannot spawn ${EntityClass.name}: missing startIndex/poolSize metadata. Was it registered with GameEngine?`
      );
      return fail;
    }

    let i;

    // ========================================
    // INDEX ACQUISITION (ATOMIC - any thread)
    // ========================================
    if (preAssignedIndex >= 0) {
      // Use pre-assigned index from main thread (already acquired atomically there)
      // Skip freeList operations - index was already removed from freeList
      i = preAssignedIndex;
      if (Messages.isCalledOff(i)) {
        GameObject._undoSpawn(EntityClass, i); // despawned before it got here
        return fail;
      }
    } else {
      // ATOMIC SPAWN: Any worker can spawn directly using atomic free list operations
      if (!EntityClass.freeList || !EntityClass.freeListTop) {
        console.error(
          `Cannot spawn ${EntityClass.name}: free list not initialized. Was scene properly initialized?`
        );
        return fail;
      }

      // Lock-free CAS pop (Treiber stack) - safe against concurrent
      // spawns/despawns from any worker or the main thread
      i = popEntity(EntityClass.freeListTop, EntityClass.freeList, EntityClass.startIndex);

      if (i < 0) {
        // Pool exhausted: one warning per type per scene, the rest are counted
        reportPoolExhausted(EntityClass);
        return fail;
      }
      // N-507: a new life of the slot, reserved until its setup below (or its owner's, when it goes to another worker).
      Messages.reserveGeneration(i);
      // DX-GPUDECO: a decoration attached to the slot's last entity after that one's release (a spawn on another worker
      // that raced its despawn) goes now, or it would follow this one (a few reads when there is none).
      DecorationPool.clearAttachedAndDespawnAll(i);
    }

    // The slot's instance, made on its first use (E-209)
    // E-534: the slot's instance (made on its first use, E-209) when the caller wants it back, or when the class's
    // onSpawned is a method, which runs on it; spawnIndex makes none otherwise.
    const plan = typePlanOf(EntityClass);
    const methodOnSpawned = plan.methodOnSpawned;
    let instance = null;
    try {
      if (wantInstance || methodOnSpawned) instance = GameObject._instanceOf(EntityClass, i);
    } catch (error) {
      // Its constructor threw. GameObject's own ran before it and listed the half-made instance, which the slot's next
      // spawn would take.
      GameObject.instances[i] = EntityClass.instances[i - EntityClass.startIndex] = null;
      GameObject._undoSpawn(EntityClass, i);
      throw error;
    }
    if ((wantInstance || methodOnSpawned) && !instance) {
      console.error(`No instance found at index ${i} for ${EntityClass.name}`);
      return fail;
    }
    if (instance !== null) instance._spawnAborted = false;

    const requestedForceProcessOnLogicWorker =
      spawnConfig && typeof spawnConfig.forceProcessOnLogicWorker === 'number'
        ? spawnConfig.forceProcessOnLogicWorker
        : typeof EntityClass.forceProcessOnLogicWorker === 'number'
          ? EntityClass.forceProcessOnLogicWorker
          : FORCE_PROCESS_ON_LOGIC_WORKER_NONE;
    const logicWorkerCtx = currentLogicWorker();
    const totalLogic = logicWorkerCtx ? logicWorkerCtx.totalLogicWorkers : 1;
    const forcedLogicWorker = resolveForceProcessOnLogicWorker(
      requestedForceProcessOnLogicWorker,
      totalLogic,
    );
    GameObject.writeForceProcessOnLogicWorker(i, EntityClass.entityType, forcedLogicWorker);

    // A spawn pinned to another logic worker is set up there: onSpawned writes
    // that worker's copy, the one its ticks read. logic0 takes it from the ring
    // (which logic0 drains) when the config is x/y only; any other owner gets a
    // message, so nothing passes through logic0 on its way. The caller gets its
    // own copy back, live from the owner's next frame.
    // A hot restore spawns here: no onSpawned runs, so nothing needs the owner's
    // thread, and the restore must account for every entity it places.
    if (
      forcedLogicWorker >= 0 &&
      logicWorkerCtx &&
      logicWorkerCtx.workerIndex !== forcedLogicWorker &&
      typeof logicWorkerCtx.sendDataToWorker === 'function' &&
      spawnConfig._hotRestore !== true
    ) {
      Messages.noteHandedOff(i);
      let handedOff = false;
      try {
        handedOff =
          (forcedLogicWorker === 0 &&
            isXyOnlySpawnConfig(spawnConfig) &&
            isSpawnCommandRingBound() &&
            tryPushSpawn(EntityClass.entityType | 0, i, spawnConfig.x ?? 0, spawnConfig.y ?? 0, 0)) ||
          logicWorkerCtx.sendDataToWorker(`logic${forcedLogicWorker}`, {
            msg: 'spawn',
            className: EntityClass.name,
            spawnConfig: postableSpawnConfig(spawnConfig),
            entityIndex: i,
          });
      } catch (error) {
        GameObject._returnReservedSlot(EntityClass, i); // its config does not clone
        throw error;
      }
      if (handedOff) return wantInstance ? instance : i;
    }

    // ========================================
    // COMPONENT DATA SETUP (SAFE - unique index)
    // ========================================
    // Reset component values to sensible defaults using direct array access (faster)
    // Check _hasComponents which is set in constructor based on entity's component list
    // The class's flags: its instance's (on its prototype), or the class's own with no instance (E-534).
    const has = instance !== null ? instance._hasComponents : plan.has;
    // Physics has not read the despawn of the slot's last entity: that one's body is still there (sendSpawnedMotion).
    // Not in a load, whose world does not step.
    const overLastBody =
      has.RigidBody && Transform.life[i] !== 0 && !spawnConfig._saveRestore && bodyLifecyclePending(i);

    if (has.RigidBody) {
      RigidBody.active[i] = 1;
      RigidBody.static[i] = 0;
      RigidBody.kinematic[i] = 0;
      RigidBody.ax[i] = 0;
      RigidBody.ay[i] = 0;
      // vx, vy, angularVelocity, sleeping and speed are views of Box2D's heap (bindBox2dHotFields): without physics
      // they are not bound, and a spawn that wrote them threw, so a scene with physics off could not spawn a RigidBody
      // type (speed is then zeros of each worker's own, which nothing writes).
      if (RigidBody.vx) {
        RigidBody.vx[i] = 0;
        RigidBody.vy[i] = 0;
        RigidBody.angularVelocity[i] = 0;
        // Reset sleeping state (entity must start awake for physics to work)
        RigidBody.sleeping[i] = 0;
        // E-353: Box2D writes it from the body's velocities once physics makes the body; until then 0, not the speed
        // of the slot's last body. (Bound with vx by bindBox2dHotFields; a harness may bind the velocities alone.)
        const speed = RigidBody.speed;
        if (speed) speed[i] = 0;
      }
      RigidBody.angularAccel[i] = 0;
      RigidBody.mass[i] = 0;
      RigidBody.clearMassByHand(i);
      RigidBody.invMass[i] = 0;
      RigidBody.inertia[i] = 0;
      RigidBody.invInertia[i] = 0;
      RigidBody.linearDamping[i] = 0;
      RigidBody.angularDamping[i] = 0;
      RigidBody.fixedRotation[i] = 0;
      RigidBody.sleepThreshold[i] = 0;
    }

    // Transform is always present. Stay inactive until geometry exists so
    // physics cannot createBody on Box 0×0 mid-onSpawned.
    Transform.active[i] = 0;
    Transform.x[i] = 0;
    Transform.y[i] = 0;
    Transform.rotation[i] = 0;
    if (Transform.rotC) Transform.rotC[i] = 1;
    if (Transform.rotS) Transform.rotS[i] = 0;
    // DX-PARENT: no parent and no offset from the slot's last entity (its despawn unlinked it).
    if (hasParent(i)) Transform.clearLink(i);
    Transform.localX[i] = 0;
    Transform.localY[i] = 0;
    Transform.localRotation[i] = 0;
    Transform.z[i] = 0;
    Transform.localZ[i] = 0;

    if (has.Collider) {
      Collider.active[i] = 1;
      Collider.shapeType[i] = ShapeType.Box;
      Collider.offsetX[i] = 0;
      Collider.offsetY[i] = 0;
      Collider.radius[i] = 0;
      Collider.width[i] = 0;
      Collider.height[i] = 0;
      Collider.isTrigger[i] = 0;
      Collider.collisionLayer[i] = 0;
      Collider.collisionMask[i] = 0xFFFFFFFF;
      Collider.collisionGroupIndex[i] = 0;
      Collider.friction[i] = 0;
      Collider.restitution[i] = 0;
      Collider.enableHitEvents[i] = 0;
      Collider.visualRange[i] = 0;
      Collider.polyCount[i] = 0;
      Collider.polyCentroidX[i] = 0;
      Collider.polyCentroidY[i] = 0;
      if (Collider.layerMask) {
        const old = Collider.layerMask[i] | 0;
        Collider.layerMask[i] = 0;
        if (old) syncColliderFeed(i, old, 0);
      }
      if (Collider.feedBits) Collider.feedBits[i] = 0;
      if (Collider.fixtureCount) Collider.fixtureCount[i] = 0;
    }

    // The list its last entity had (a light's are its walls) stands until the spatial worker searches for this one.
    if (has.Collider || has.LightEmitter) Grid._clearNeighbors(i);

    if (has.LightEmitter) {
      LightEmitter.active[i] = 1;
      resetLightEmitterRow(i);
    }

    if (has.ShadowCaster) {
      ShadowCaster.active[i] = 1;
      ShadowCaster.heightMultiplier[i] = 1; // Default: normal shadow (0 = no shadow)
      if (ShadowCaster.textureId) ShadowCaster.textureId[i] = 0;
      // DX-CASTER: its sheet's way for every light, facing the light, taking all of it out.
      if (ShadowCaster.sunKind) {
        ShadowCaster.sunKind[i] = 0;
        ShadowCaster.lampKind[i] = 0;
        ShadowCaster.orient[i] = 0;
        ShadowCaster.opacity[i] = 1;
      }
      // The measured base and the asset's own self-shadow.
      if (ShadowCaster.baseRadius) {
        ShadowCaster.baseRadius[i] = 0;
        ShadowCaster.selfShadow[i] = 0;
      }
      // DX-LATHE: a full lathe, should it be set one.
      if (ShadowCaster.latheAlphaCut) ShadowCaster.latheAlphaCut[i] = 0;
      // setSprite's view: auto for every light.
      if (ShadowCaster.view) ShadowCaster.view[i] = 0;
      // No volume (shadowCaster.setBox) and no wall (setWall) from the slot's last entity: the despawn freed its mesh.
      VolumeShadowCaster.resetRow(i, has.MeshRenderer === true);
      resetCasterWall(i);
    }

    if (has.FlashComponent) {
      FlashComponent.active[i] = 1;
      FlashComponent.lifespan[i] = 0;
      FlashComponent.currentLife[i] = 0;
      FlashComponent.initialRadius[i] = 0;
      FlashComponent.initialGlow[i] = 0;
    }

    if (has.MeshRenderer) {
      MeshGeometry.clearEntity(i);
      MeshRenderer.active[i] = 0;
      MeshRenderer.tint[i] = 0xffffff;
      MeshRenderer.alpha[i] = 1;
      MeshRenderer.renderVisible[i] = 1;
      MeshRenderer.layerMask[i] = 0;
      MeshRenderer.textureId[i] = MESH_NO_TEXTURE;
      MeshRenderer.tileMode[i] = 0;
      MeshRenderer.repeatX[i] = 0;
      MeshRenderer.repeatY[i] = 0;
      MeshRenderer.tileOffsetU[i] = 0;
      MeshRenderer.tileOffsetV[i] = 0;
      MeshRenderer.visualOutset[i] = 0;
      MeshRenderer.renderDirty[i] = 1;
      if (MeshRenderer.paintEpoch) {
        MeshRenderer.paintEpoch[0] = (MeshRenderer.paintEpoch[0] + 1) >>> 0;
      }
    }

    if (has.SpriteRenderer) {
      SpriteRenderer.active[i] = 1;
      SpriteRenderer.tint[i] = 0xffffff;
      SpriteRenderer.baseTint[i] = 0xffffff;
      SpriteRenderer.alpha[i] = 1.0;
      SpriteRenderer.scaleX[i] = 1;
      SpriteRenderer.scaleY[i] = 1;
      SpriteRenderer.flip[i] = 0;
      SpriteRenderer.boundsHalfW[i] = 0;
      SpriteRenderer.boundsHalfH[i] = 0;
      SpriteRenderer.anchorX[i] = 0.5;
      SpriteRenderer.anchorY[i] = 1.0;
      SpriteRenderer.inheritTransformRotation[i] = 1;
      SpriteRenderer.spriteRotC[i] = 1;
      SpriteRenderer.spriteRotS[i] = 0;
      SpriteRenderer.repeatX[i] = 0;
      SpriteRenderer.repeatY[i] = 0;
      SpriteRenderer.tileMode[i] = 0;
      SpriteRenderer.tileOffsetU[i] = 0;
      SpriteRenderer.tileOffsetV[i] = 0;
      // Invisible until setSprite (avoids sheetId=0 / anim=65535 in queue with stale lastTexture).
      SpriteRenderer.renderVisible[i] = 0;
      SpriteRenderer.animationState[i] = -1;
      SpriteRenderer.spritesheetId[i] = 0;
      SpriteRenderer.isAnimated[i] = 0; // N-490: no last owner's still (SPRITE_STILL)
      SpriteRenderer.loop[i] = 1; // Default: animations loop
      SpriteRenderer.animationSpeed[i] = DEFAULT_ANIMATION_SPEED;
      // DX-GPUANIM: its clock starts at the spawn, at the default speed's rate (a pooled slot keeps no last owner's frame).
      SpriteRenderer.animationRate[i] = DEFAULT_ANIMATION_RATE;
      SpriteRenderer.animationStart[i] = clockNow();
      SpriteRenderer.animationEndSeen[i] = 0;
      SpriteRenderer.renderDirty[i] = 1;
      SpriteRenderer.keyedDirty[i] = 1;
      SpriteRenderer.layerMask[i] = 0;
      // DX-GBUF: normals, surface and emissive back to their defaults (a pooled slot keeps no last owner's glow).
      SpriteRenderer.resetGbufRow(i);
    }

    // DX-DIRSPRITE: after the sprite's reset, which turned its rotation back on.
    if (has.DirectionalSprite) DirectionalSprite.resetRow(i);

    if (has.adobeAnimComponent) {
      AdobeAnimComponent.active[i] = 1;
      AdobeAnimComponent.assetId[i] = 0;
      AdobeAnimComponent.clipId[i] = 0;
      AdobeAnimComponent.playbackRate[i] = 1;
      AdobeAnimComponent.loop[i] = 1;
      AdobeAnimComponent.playing[i] = 1;
      // DX-GPUANIM: no clip, no clock yet (setAsset and play start it); no end told.
      AdobeAnimComponent.animationStart[i] = 0;
      AdobeAnimComponent.animationRate[i] = 0;
      AdobeAnimComponent.animationEndSeen[i] = 0;
      AdobeAnimComponent.scaleX[i] = 1;
      AdobeAnimComponent.scaleY[i] = 1;
      AdobeAnimComponent.flip[i] = 0;
      AdobeAnimComponent.anchorX[i] = 0;
      AdobeAnimComponent.anchorY[i] = 0;
      AdobeAnimComponent.anchorIsOrigin[i] = 3;
      AdobeAnimComponent.rotC[i] = 1;
      AdobeAnimComponent.rotS[i] = 0;
      AdobeAnimComponent.alpha[i] = 1;
      AdobeAnimComponent.tint[i] = 0xffffff;
      AdobeAnimComponent.layerMask[i] = 0;
      AdobeAnimComponent.renderVisible[i] = 1;
      AdobeAnimComponent.boundsHalfW[i] = 0;
      AdobeAnimComponent.boundsHalfH[i] = 0;
      AdobeAnimComponent.screenX[i] = 0;
      AdobeAnimComponent.screenY[i] = 0;
    }

    // DX-GPUANIM phase 5: a .lpc character, no action yet (setAsset and play start it).
    if (has.lpcAnimComponent) {
      const L = LpcAnimComponent;
      L.active[i] = 1;
      L.assetId[i] = 0;
      L.clipId[i] = 0;
      L.actionId[i] = 0xffff;
      // DX-LPCFACING: facing the camera, no direction drawn yet (setAsset draws it).
      resetFacing(L, i);
      L.playbackRate[i] = 1;
      L.loop[i] = 1;
      L.playing[i] = 1;
      L.animationStart[i] = 0;
      L.animationRate[i] = 0;
      L.animationEndSeen[i] = 0;
      L.scaleX[i] = 1;
      L.scaleY[i] = 1;
      L.flip[i] = 0;
      L.anchorX[i] = 0;
      L.anchorY[i] = 0;
      L.rotC[i] = 1;
      L.rotS[i] = 0;
      L.alpha[i] = 1;
      L.tint[i] = 0xffffff;
      L.layerMask[i] = 0;
      L.renderVisible[i] = 1;
      L.boundsHalfW[i] = 0;
      L.boundsHalfH[i] = 0;
      L.screenX[i] = 0;
      L.screenY[i] = 0;
    }

    // Save markBodyDirty from setters/onSpawned. Physics must not
    // see want=1 with spawn-reset Box 0×0. The outermost window publishes the
    // saved marks; the LIFECYCLE published after activation (below) carries
    // any this entity still holds, so a child spawned from a parent's
    // onSpawned gets a body with the real shape.
    beginBodyDirtyDeferred();
    // DX-PARENT: in its spawn on this worker; a link made to it now (its onSpawned spawning its children) waits for its
    // activation, where its generation moves.
    const spawnSlot = enterSpawnHere(i);
    // E-534: whether a despawn called this spawn off, kept by the spawning stack (by index: no instance needed).
    let abortedHere = false;
    let spawnSetUp = false;
    try {
      // E-534: with no instance, the engine keys through the component statics.
      let linkKeys = false;
      if (instance === null) {
        linkKeys = applySpawnKeysAt(i, has, spawnConfig);
      } else {
        // Size before other spawnConfig keys (and before onSpawned damping/static).
        // Skip active — Transform.active stays 0 until the bump below.
        if (has.Collider) {
          if (spawnConfig.radius != null) instance.radius = spawnConfig.radius;
          if (spawnConfig.width != null) instance.width = spawnConfig.width;
          if (spawnConfig.height != null) instance.height = spawnConfig.height;
        }
        const skipKeys = readOnlySpawnKeys !== null ? readOnlySpawnKeys.get(EntityClass) ?? null : null;
        for (const key in spawnConfig) {
          // E-169: the position, in nearly every config, by name and in its place in the config's order. A key read and
          // written through `instance[key]` goes megamorphic over the names and classes this one loop sees, and the
          // check below read it twice (two getter calls).
          if (key === 'x') {
            instance.x = spawnConfig.x;
            continue;
          }
          if (key === 'y') {
            instance.y = spawnConfig.y;
            continue;
          }
          if (
            key === 'active' ||
            key === 'width' ||
            key === 'height' ||
            key === 'radius' ||
            key === 'layer' ||
            key === 'layers' ||
            key === 'forceProcessOnLogicWorker'
          ) {
            continue;
          }
          // DX-PARENT's keys, taken after the loop (applySpawnLink).
          if (key === 'parent' || key === 'localX' || key === 'localY' || key === 'localZ' || key === 'localRotation') {
            linkKeys = true;
            continue;
          }
          const current = instance[key];
          if (current !== undefined && typeof current !== 'function') {
            if (skipKeys !== null && skipKeys.has(key)) continue;
            try {
              instance[key] = spawnConfig[key];
            } catch (error) {
              if (!isReadOnlyProperty(instance, key)) throw error;
              skipReadOnlySpawnKey(EntityClass, key);
            }
          }
        }
      }

      applySpawnLayers(i, has, spawnConfig);

      // DX-PARENT: linked after the other keys (an x or y key is not a write to a child) and before onSpawned, which
      // finds the entity where its parent puts it.
      if (linkKeys) applySpawnLink(i, spawnConfig);

      // Before onSpawned, whose impulses add to it.
      if (overLastBody) {
        if (spawnSlot) spawnOverBodyHere();
        sendSpawnedMotion(i);
      }

      // A hot reload puts the entity back as it was: its saved components already
      // hold what onSpawned did, and onSpawned again would spawn children twice.
      // E-528: its static form (the entity's index and the config, `this` the class) wins over the method.
      const onSpawned = EntityClass.onSpawned;
      if (spawnConfig._hotRestore !== true) {
        try {
          if (typeof onSpawned === 'function') onSpawned.call(EntityClass, i, spawnConfig);
          else if (instance !== null && instance.onSpawned) instance.onSpawned(spawnConfig);
        } catch (error) {
          // In a worker, report it and finish the spawn (Unity keeps an object
          // whose Awake threw); elsewhere (tests, tools) keep throwing.
          if (!logicWorkerCtx) throw error;
          reportWorkerError(error, 'onSpawned', EntityClass.name, i);
        }
      }
      // DX-GUARDS E2 (debug build): what the instance holds now is its shape; a field first written later is named.
      // N-471: and a plain field the spawn set, when another logic worker may tick the entity.
      if (instance !== null) noteSpawned(instance, forcedLogicWorker, totalLogic);

      if (has.RigidBody && RigidBody.active[i]) {
        RigidBody.syncMassFromCollider(i, true);
      }
      applySpawnLayers(i, has, spawnConfig);

      const fsms = fsmComponentsOf(plan, EntityClass);
      for (let k = 0; k < fsms.length; k++) fsms[k].initializeEntity(i);

      if (spawnConfig && spawnConfig._saveRestore) {
        // N-186: the save writes the columns directly; the sprite's counters follow what they now hold.
        const spriteUsers = has.SpriteRenderer ? SpriteRenderer.usersOfRow(i) : 0;
        const colliderLayers = has.Collider && Collider.layerMask ? Collider.layerMask[i] : 0;
        applyEntitySaveRestore(i, EntityClass, spawnConfig._saveRestore);
        if (has.SpriteRenderer) SpriteRenderer.recountRow(i, spriteUsers);
        // And the compute layers' lists of bodies follow the collider's mask.
        if (has.Collider && Collider.layerMask) syncColliderFeed(i, colliderLayers, Collider.layerMask[i]);
        // DX-CASTER: the wall follows the kinds the save brought back (its columns are internal, so not in the save).
        if (has.ShadowCaster) restoreCasterWall(i);
      }
      spawnSetUp = true;
    } finally {
      // E-487: a spawn that set up keeps its own marks for its activation's LIFECYCLE (one publish, below).
      endSpawnDirtyWindow(spawnSetUp ? i : -1);
      if (spawnSlot) {
        abortedHere = innermostSpawnAborted();
        leaveSpawnHere();
      }
      // A throw out of the spawn (a game's setter, its FSM's first onEnter; outside a worker its onSpawned too): undone,
      // and the slot goes back. The children its onSpawned linked are orphans.
      if (!spawnSetUp) GameObject._undoSpawn(EntityClass, i);
    }

    // Initialize tick decimation countdown (if staggeredUpdates enabled)
    // Stagger entities across frames using index offset: (index % tickInterval) + 1
    // This spreads the load so not all entities tick on the same frame
    if (GameObject.nextTick) {
      const tickInterval = EntityClass.tickInterval || 1;
      if (tickInterval > 1) {
        GameObject.nextTick[i] = (i % tickInterval) + 1;
      } else {
        GameObject.nextTick[i] = 1; // No decimation: always tick
      }
    }
    // Not seen on screen yet, wherever the slot's last entity died: onScreenEnter tells it.
    if (logicWorkerCtx && logicWorkerCtx.previousScreenVisibility?.length > 0) {
      logicWorkerCtx.previousScreenVisibility[i] = 0;
    }

    if (abortedHere || (instance !== null && instance._spawnAborted) || Messages.isCalledOff(i)) {
      // E-487: the marks its window kept go out now, as its window's end sent them.
      releaseSpawnMarks(i);
      if (instance !== null) instance._spawnAborted = false;
      GameObject._undoSpawn(EntityClass, i);
      return fail;
    }

    // Activate the entity - this enables spatial_worker to add it to Grid
    // and physics to process it. Must happen AFTER onSpawned.
    // The body life starts before activation and LIFECYCLE is published after
    // it: a physics step that sees this slot active already sees the new
    // generation, so the body is created once (B19).
    const hasBody = has.RigidBody || has.Collider;
    if (hasBody) advanceBodyGeneration(i);
    Transform.active[i] = 1;
    // N-507: reserved becomes live, after active: a sender that sees the live generation finds the entity active, and
    // messages stamped while it was reserved go down the receiver's road that waits for active (logicWorker.js).
    const stillWanted = Messages.activateGeneration(i);
    // DX-PARENTTREE: a child linked in its spawn keeps its link only with no body or a kinematic one.
    checkSpawnedChild(i);
    // A ShadowCaster's volume given in onSpawned draws with the entity's MeshRenderer row, its own or the volume's.
    if (has.MeshRenderer || (has.ShadowCaster && holdsVolume(i))) MeshRenderer.active[i] = 1;
    // E-487: with the marks its window kept, in one publish (a body-less one's marks go out as its window sent them).
    if (hasBody) publishSpawnLifecycle(i);
    else releaseSpawnMarks(i);
    // E-127: pre-render bins the static scenery again, now that this one is active where onSpawned put it.
    if (EntityClass.isStatic === true) {
      staticSceneryChanged();
      if (has.RigidBody && RigidBody.active[i] && !RigidBody.static[i] && !EntityClass._staticBodyWarned) {
        EntityClass._staticBodyWarned = true;
        console.warn(`[GameObject] ${EntityClass.name} is static scenery (isStatic) with a moving body: pre-render culls it where it spawned`);
      }
    }

    // ========================================
    // LIST UPDATES (QUEUED - processed by logic0)
    // ========================================
    // Queue list update for logic0 to process at start of next frame
    // This avoids race conditions in sorted list operations
    const logicWorker = currentLogicWorker();
    if (logicWorker) {
      logicWorker.queueSpawnListUpdate(i, EntityClass.entityType, EntityClass);
    }

    if (!stillWanted) {
      GameObject._despawnAt(EntityClass, i, GameObject._instanceOf(EntityClass, i));
      return fail;
    }
    return wantInstance ? instance : i;
  }

  /**
   * Entity i's spawn ends before it was alive (called off in its onSpawned, or despawned before its setup): no
   * onDespawned, and the slot free again.
   * @param {Function} EntityClass
   * @param {number} i
   */
  static _undoSpawn(EntityClass, i) {
    // DX-PARENT: its life ends here (_releaseSlotResources): children it spawned are orphans, which physics finds
    // and logic0 despawns.
    GameObject._releaseSlotResources(i);
    // N-507: and messages sent to it while it was being set up are dropped, as are the tweens it started.
    GameObject._deactivateSlotComponents(i);
    GameObject.writeForceProcessOnLogicWorker(i, EntityClass.entityType, FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
    if (EntityClass.freeList && EntityClass.freeListTop) {
      pushEntity(EntityClass.freeListTop, EntityClass.freeList, i, EntityClass.startIndex);
    }
  }

  /**
   * Slot i, taken from its pool and not set up, whose spawn could not be sent to the thread that sets it up (the page's,
   * a custom worker's, a pinned class's): back to the pool, on any thread. Nothing of the entity was written but its pin.
   */
  static _returnReservedSlot(EntityClass, i) {
    GameObject.writeForceProcessOnLogicWorker(i, EntityClass.entityType, FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
    Messages.releaseGeneration(i);
    pushEntity(EntityClass.freeListTop, EntityClass.freeList, i, EntityClass.startIndex);
  }

  /**
   * SPAWNING SYSTEM: Get pool statistics for an entity class
   *
   * @param {Class} EntityClass - The entity class to check
   * @returns {Object} - { total, active, available }
   */
  static getPoolStats(EntityClass) {
    if (EntityClass.startIndex === undefined || EntityClass.poolSize === undefined) {
      return { total: 0, active: 0, available: 0, dropped: 0 };
    }

    // If free list exists, use it for O(1) stats
    if (EntityClass.freeList && EntityClass.freeListTop) {
      const available = getFreeListCount(EntityClass.freeListTop); // SAB-backed
      return {
        total: EntityClass.poolSize,
        active: EntityClass.poolSize - available,
        available: available,
        dropped: droppedSpawns(EntityClass),
      };
    }

    // Fallback to linear search if free list not initialized
    const startIndex = EntityClass.startIndex;
    const total = EntityClass.poolSize;
    let activeCount = 0;

    for (let i = startIndex; i < EntityClass.endIndex; i++) {
      if (Transform.active[i]) {
        activeCount++;
      }
    }

    return {
      total: total,
      active: activeCount,
      available: total - activeCount,
      dropped: droppedSpawns(EntityClass),
    };
  }

  /**
   * SPAWNING SYSTEM: Despawn all entities of a specific type
   *
   * Works from BOTH main thread and logic workers with the same syntax:
   *   Ball.despawnAll()
   *
   * OPTIMIZED: logic0 uses batch removal methods instead of individual despawn() calls.
   * Non-logic0 logic workers forward the request to logic0 so all shared list/query
   * mutations still happen in the same place as normal spawn/despawn list updates.
   * Complexity: O(N) instead of O(N²) for large pools
   *
   * @returns {number|undefined} - Number of entities despawned when executed locally
   */
  static despawnAll() {
    const EntityClass = this;

    if (isMainThread()) {
      // logic0 runs it; the page does not know the count (async)
      window.scene?._despawnAllFromPage(EntityClass);
      return;
    }
    if (remoteRealm !== null) {
      remoteRealm.despawnAllRemote(EntityClass);
      return;
    }

    const forwardedToLogic0 = GameObject._forwardDespawnAllToLogic0(EntityClass);
    if (forwardedToLogic0 === true) {
      return; // Non-logic0 worker doesn't know the count yet (async)
    }
    if (forwardedToLogic0 === false) {
      return 0; // Keep list ownership with logic0; do not mutate shared lists locally.
    }
    return GameObject._despawnAllHere(EntityClass, null);
  }

  /**
   * despawnAll on logic0.
   * @param {Function} EntityClass
   * @param {Uint16Array|null} lives the life each slot had when another thread called it (_despawnAllMessage); null:
   *   called here, every entity alive
   * @returns {number} how many were despawned
   */
  static _despawnAllHere(EntityClass, lives) {
    if (EntityClass.startIndex === undefined || EntityClass.poolSize === undefined) {
      return 0;
    }

    const startIndex = EntityClass.startIndex;
    const endIndex = (EntityClass.endIndex !== undefined)
      ? EntityClass.endIndex
      : (startIndex + EntityClass.poolSize);
    // E-528: only an onDespawned method needs an instance made.
    const despawnedMethod =
      typeof EntityClass.onDespawned !== 'function' && definesMethodBelow(EntityClass, GameObject, 'onDespawned');

    // Phase 1: Collect all active indices and call lifecycle hooks
    // Using Set for O(1) lookup in batch removal methods
    // Reuse static buffer to avoid allocation per call
    const indicesToDespawn = GameObject._despawnAllBuffer ?? new Set();
    GameObject._despawnAllBuffer = null;
    indicesToDespawn.clear();

    const transformActive = Transform.active;
    for (let i = startIndex; i < endIndex; i++) {
      if (lives !== null) {
        if (Messages.lifeOver(i, lives[i - startIndex])) continue; // what lives there was spawned since
        if (transformActive[i] === 0) Messages.callOffSpawn(i); // sent before, and not set up yet
      }
      // Claimed as _despawnAt claims it: a slot whose despawn is already running (this despawnAll called from its
      // onDespawned, or another worker's despawn) is that despawn's, and one taken from the pool whose spawn is not set
      // up yet (the page's, another worker's) is the next entity's.
      if (transformActive[i] === 1 && Atomics.compareExchange(transformActive, i, 1, ACTIVE_DESPAWNING) === 1) {
        const hadPhysicsBody =
          !!(RigidBody.active?.[i] || Collider.active?.[i]);

        // Call lifecycle hook (same as individual despawn)
        const made = EntityClass.instances[i - startIndex] ?? null;
        const instance = made === null && despawnedMethod ? GameObject._instanceOf(EntityClass, i) : made;
        GameObject._tellDespawned(EntityClass, i, instance);

        GameObject._releaseSlotResources(i);
        indicesToDespawn.add(i);
        GameObject._deactivateSlotComponents(i);
        GameObject.writeForceProcessOnLogicWorker(i, EntityClass.entityType, FORCE_PROCESS_ON_LOGIC_WORKER_NONE);
        if (hadPhysicsBody) bumpBodyGeneration(i);
      }
    }

    GameObject._despawnAllBuffer = indicesToDespawn;
    if (indicesToDespawn.size === 0) return 0;

    // Phase 2: Batch remove from active lists (O(N) instead of O(N²))
    GameObject._batchRemoveFromActiveEntities(indicesToDespawn);

    // Phase 3: and from the per-type active list
    GameObject._batchRemoveFromTypeActiveList(EntityClass, indicesToDespawn);

    // This path mutates active/query lists immediately instead of routing through
    // logic0's queued list-update pipeline, so it must invalidate fallback caches directly.
    GameObject._bumpActiveQueryVersion();
    GameObject._publishPrecomputedActiveQueries();

    // Phase 4: these slots back to the pool in one exchange. The list is not made again whole: slots the page or
    // another worker took and has not set up yet are not in it, nor are the entities onDespawned spawned.
    if (EntityClass.freeList) {
      pushFreeSet(EntityClass.freeListTop, EntityClass.freeList, indicesToDespawn, EntityClass.poolSize, startIndex);
    }

    return indicesToDespawn.size;
  }

  /**
   * Get the first active entity index for this class
   * Performance: O(1) - reads from pre-maintained SAB
   *
   * @returns {number|null} First active entity index, or null if none active
   */
  static getFirstActiveIndex() {
    const activeList = this._activeList;
    return (activeList && activeList[0] > 0) ? activeList[1] : null;
  }

  static getFirstActiveInstance() {
    const index = this.getFirstActiveIndex();
    if (index === null) return null;
    return GameObject._instanceOf(this, index);
  }

  /**
   * Get active entity indices for this entity type.
   *
   * When called on GameObject: returns ALL active entities from global list.
   * When called on a subclass (e.g., Ball.getAllActive()): returns per-type active list.
   *
   * @returns {Uint16Array} Active entity indices (view into SAB, do not modify)
   *
   * Performance: O(1) - returns subarray view into pre-maintained SAB
   */
  static getAllActive() {
    // If called on GameObject itself, return all active entities from global list
    if (this === GameObject) {
      const data = GameObject.activeEntitiesData;
      if (!data) return null;
      const totalCount = data[0];
      return data.subarray(1, 1 + totalCount);
    }

    // Called on a subclass - return per-type active list
    const typeList = this._activeList;
    const count = typeList[0];
    return typeList.subarray(1, 1 + count);
  }

  /**
   * Get instances of all active entities of this type (LOGIC WORKER ONLY)
   * NOTE: Allocates an array - prefer getAllActive() + manual loop for hot paths
   *
   * @returns {Array} Array of active entity instances
   */
  static getAllActiveInstances() {
    const activeIndices = this.getAllActive();
    if (!activeIndices) return [];

    const result = [];

    for (let i = 0; i < activeIndices.length; i++) {
      result.push(GameObject._instanceOf(this, activeIndices[i]));
    }
    return result;
  }

  /**
   * Get count of active entities of this class
   * Performance: O(1) - reads from pre-maintained SAB
   *
   * @returns {number} Number of currently active entities
   */
  static get activeCount() {
    const activeList = this._activeList;
    return activeList ? activeList[0] : 0;
  }
}


// E-167: the realm's config and LogicWorker before the first entity binds them (and on the page, which has no worker).
GameObject.prototype.config = EMPTY_CONFIG;
// E-533: an entity's component bits for a type no registration noted (entityTypes.js).
GameObject.prototype._componentBits = 0;
setEntityClassLookup((entityType) => GameObject.classByType[entityType]);
GameObject.prototype.logicWorker = null;

// The scene ends: its tables, views, types and the scene itself go with it (every static back to its load value), and
// the config and LogicWorker the entities read (they held the scene's worker, and all it holds, until the next bound
// its own); its types' plans; a spawn key found read-only and a despawn of another class warn again. Not
// compileNeighborReads: the page's CSP does not change with the scene.
onSceneResetStatics(GameObject);
onSceneReset(() => {
  GameObject.prototype.config = EMPTY_CONFIG;
  GameObject.prototype.logicWorker = null;
  typePlans.length = 0;
  logicWorkerRef = null;
  remoteRealm = null;
  readOnlySpawnKeys = null;
  _warnedDespawnOtherClass.clear();
});

// DX-GUARDS (debug build): devChecks names an entity's class, and knows whether its Box2D body is made, through these.
setDevLookups(
  (i) => GameObject.classByType[Transform.entityType?.[i]]?.name ?? 'An entity',
  (i) => Transform.active?.[i] === 1 && !!(RigidBody.active?.[i] || Collider.active?.[i]) && !bodyLifecyclePending(i),
  classAt,
);

// DX-PARENT: what transform.parent, a pose write to a child and a change of a child's body run.
Transform._linkPolicy = linkParentKeepingPose;
Transform._poseWriteIgnored = ignoreChildPoseWrite;
Transform._childBodyChanged = childBodyChanged;
