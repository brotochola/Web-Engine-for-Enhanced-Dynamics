// Transform.js - Entity state SoA + pose views
// SoA: active / entityType, DX-PARENT's link columns (parent, localX, localY, localRotation), and
// DX-WORLD3D's height (z, localZ)
// Pose (x/y/rotation/rotC/rotS): Box2D HEAP after box2dReady, or a Weed SAB when
// config.physics.enabled === false (bindWeedPoseFields at init). Same Float32Array
// views either way — hot loops read Transform.x[i], no architecture branch.
//
// DX-PARENT / DX-PARENTTREE (Transform.parent): an entity follows another, as a car's lights follow the car, and
// children have children to any depth (a tank, its turret, the turret's cannon). Any entity can be a parent, with a
// body or without one (a pivot, a group). The physics worker composes the tree once a frame, parents before children:
// right after its step and before it publishes the pose, it puts each body-less child at
// parent.xy + rotate(parent.rotation, local.xy), turned by parent.rotation + localRotation; a child with a kinematic
// body (DX-KINEMATIC) is driven there by velocity before the step, so its contacts push what it meets. After the
// columns, Transform's block holds the link region (linkRegionLayout): LINK_WORDS words, the life of its parent each
// child was linked to, the child list physics publishes for pre-render, the orphan ring logic0 drains, each entity's
// life and the pre-render frame its life last ended in. src/box2d/physicsHostImpl.js binds the same layout by hand, up
// to the lives (its transform-links block; tests/node/transformParent.test.js compares the two).

import { Component } from '../core/component.js';
import { EntityIdArray, entityIdNone } from '../util/entityIdWidth.js';
import { SETTER_ARGS as SETTER_ARGSImport, SETTER_ARGS64 as SETTER_ARGS64Import } from '../core/setterArgs.js';
import {
  HAS_BODY as HAS_BODYImport,
  HAS_COLLIDER as HAS_COLLIDERImport,
  typeBitsOf as typeBitsOfImport,
} from '../core/entityTypes.js';
import { isStaticScenery, setSceneryTransform, staticSceneryChangedAt as staticSceneryChangedAtImport } from '../core/staticScenery.js';
import { isSpawningBodiless as isSpawningBodilessImport } from '../core/spawningHere.js';
import {
  enqueueSetRotCS as enqueueSetRotCSImport,
  enqueueSetTransform as enqueueSetTransformImport,
  isCommandRingBound as isCommandRingBoundImport,
} from '../box2d/box2dCommandRing.js';
import { onSceneReset } from '../util/sceneReset.js';

// E-474: the pose setters' imports as module consts, which TurboFan folds (an import is a cell it loads and hole-checks
// at each use). Every one of these modules imports nothing that leads back here (the lint's weed/safe-import-alias).
const SETTER_ARGS = SETTER_ARGSImport;
const SETTER_ARGS64 = SETTER_ARGS64Import;
const HAS_BODY = HAS_BODYImport;
const HAS_COLLIDER = HAS_COLLIDERImport;
const typeBitsOf = typeBitsOfImport;
const staticSceneryChangedAt = staticSceneryChangedAtImport;
const isSpawningBodiless = isSpawningBodilessImport;
const enqueueSetRotCS = enqueueSetRotCSImport;
const enqueueSetTransform = enqueueSetTransformImport;
const isCommandRingBound = isCommandRingBoundImport;
/** An entity with a Box2D body to tell of a pose: a RigidBody, or a Collider alone (an implicit static body). */
const BODY_BITS = HAS_BODY | HAS_COLLIDER;

/** Transform.active while the despawn that claimed the slot runs (GameObject.despawn): neither alive nor free. */
export const ACTIVE_DESPAWNING = 2;

// The link region's words (Int32).
/** Logic moves it (Atomics.add) at every link change; physics rebuilds its child list when it moved. */
export const LINK_VERSION = 0;
/** Live links (logic, Atomics.add and Atomics.sub): 0 = no entity follows another. */
export const LINK_COUNT = 1;
/** The published child list's seqlock (physics): odd while physics writes the list. */
export const LINK_LIST_SEQ = 2;
/** Entries in the published child list (physics). */
export const LINK_LIST_COUNT = 3;
/** Orphans physics queued, ever (its cursor, Int32 arithmetic). */
export const LINK_ORPHAN_HEAD = 4;
/** Orphans logic0 took, ever (its cursor). */
export const LINK_ORPHAN_TAIL = 5;
/**
 * N-677: pre-render's frame count (Atomics.store before each collect, never 0 once it ran): a despawn stamps it on its
 * slot (Transform.lifeEnd), so the emit finds a slot recycled since its collect without a copy of every life.
 */
export const LINK_DRAW_FRAME = 6;
export const LINK_WORDS = 8;
/** The orphan ring's entries (a power of two). More orphans in one step wait for the next one. */
export const LINK_ORPHAN_CAP = 1024;

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;
/** z and localZ unbound (no entity: nothing is written to it), at load and after clearArrays. */
const NO_HEIGHTS = new Float32Array(0);

/** n rounded up to a multiple of 8. */
function align8(n) {
  return (n + 7) & ~7;
}

/**
 * The link region's parts for `count` entities, in bytes from the region's start (which is 8-aligned, after the
 * columns): the words, the life of each child's parent when it was linked (Int32), the published child list (Int32),
 * the orphan ring (Int32, LINK_ORPHAN_CAP), each entity's life (Int32: physicsHostImpl.js mirrors the layout up to it) and
 * the pre-render frame each entity's life last ended in (Int32, appended last; physics does not bind it).
 * @param {number} count
 */
export function linkRegionLayout(count) {
  const n = count | 0;
  const parentLife = LINK_WORDS * 4;
  const list = parentLife + n * 4;
  const orphans = list + n * 4;
  const life = orphans + LINK_ORPHAN_CAP * 4;
  const lifeEnd = life + n * 4;
  return { parentLife, list, orphans, life, lifeEnd, bytes: lifeEnd + n * 4 };
}

/** Whether entity i follows a parent. An unbound Transform (empty columns) reads no. */
export function hasParent(i) {
  return Transform.parent[i] < entityIdNone;
}

export class Transform extends Component {
  static ARRAY_SCHEMA = {
    active: Uint8Array, // 0 = inactive, 1 = active, ACTIVE_DESPAWNING while its despawn runs
    entityType: Uint8Array, // Entity type ID (auto-assigned during registration)
    // DX-PARENT: the entity this one follows (entityIdNone: none; a saved game remaps it), and where it sits in its
    // parent's frame. Logic writes them; physics reads them each step.
    parent: { type: Uint16Array, entityId: true }, // rebound to EntityIdArray() with the scene's id width
    localX: Float32Array,
    localY: Float32Array,
    localRotation: Float32Array,
    // DX-WORLD3D: height above the floor (px, positive up, 0 the floor). A root's is the game's; a child's is the
    // engine's, its parent's z plus its localZ (physics composes it with the child's x and y), and read-only. Every pass
    // that draws, lights or casts reads this one column: z = 0 is the flat picture.
    z: Float32Array,
    localZ: Float32Array,
  };

  // DX-PARENT. Unbound (a realm that never bound Transform, or after clearArrays): empty columns, which read as "no
  // parent" (hasParent), and words that read as "no link".
  static parent = new Uint16Array(0);
  static localX = new Float32Array(0);
  static localY = new Float32Array(0);
  static localRotation = new Float32Array(0);
  static z = NO_HEIGHTS;
  static localZ = NO_HEIGHTS;
  /** The link region's words (LINK_*). */
  static links = new Int32Array(LINK_WORDS);
  /** The life of each child's parent when it was linked (logic writes it; physics and logic0 compare it). */
  static parentLife = new Int32Array(0);
  /**
   * Each entity's life: it moves when the entity despawns (or its spawn is undone), so a child
   * whose parent despawned is an orphan whoever takes the slot next (endLife).
   */
  static life = new Int32Array(0);
  /**
   * N-677: the pre-render frame (LINK_DRAW_FRAME) each entity's life last ended in (endLife), 0 before any. The emit
   * draws nothing for a slot whose life ended in the frame it emits: its collect may have listed the entity that left.
   */
  static lifeEnd = new Int32Array(0);
  /** The child list physics publishes (LINK_LIST_COUNT entries, under LINK_LIST_SEQ), which pre-render composes. */
  static childList = new Int32Array(0);
  /** Children physics found orphaned (their parent despawned), for logic0 to despawn (LINK_ORPHAN_HEAD / TAIL). */
  static orphans = new Int32Array(LINK_ORPHAN_CAP);
  /**
   * What `transform.parent = …` runs: (childIndex, entity | index | null). GameObject sets it (what may link, the
   * warnings that name the class); unset, the setter does nothing.
   */
  static _linkPolicy = null;
  /** What a pose write to a child runs instead of writing (index): GameObject's warning. */
  static _poseWriteIgnored = null;
  /** DX-KINEMATIC: what a change of a child's body runs (index): GameObject's check (childBodyChanged). */
  static _childBodyChanged = null;

  /** The parent column takes the scene's entity id width (16 or 32 bits), as DecorationComponent's does. */
  static _bindParentWidth() {
    const type = EntityIdArray();
    if (Transform.ARRAY_SCHEMA.parent.type !== type) Transform.ARRAY_SCHEMA.parent = { type, entityId: true };
  }

  static getBufferSize(count) {
    Transform._bindParentWidth();
    return align8(super.getBufferSize(count)) + linkRegionLayout(count).bytes;
  }

  static initializeArrays(buffer, count, byteOffset = 0) {
    Transform._bindParentWidth();
    super.initializeArrays(buffer, count, byteOffset);
    // A fresh buffer is zeros, and 0 is an entity.
    Transform.parent.fill(entityIdNone);
    // byteOffset is a multiple of 8, so the columns lie as they do from 0 and the region starts 8-aligned.
    const at = byteOffset + align8(super.getBufferSize(count));
    const layout = linkRegionLayout(count);
    Transform.links = new Int32Array(buffer, at, LINK_WORDS);
    Transform.parentLife = new Int32Array(buffer, at + layout.parentLife, count);
    Transform.childList = new Int32Array(buffer, at + layout.list, count);
    Transform.orphans = new Int32Array(buffer, at + layout.orphans, LINK_ORPHAN_CAP);
    Transform.life = new Int32Array(buffer, at + layout.life, count);
    Transform.lifeEnd = new Int32Array(buffer, at + layout.lifeEnd, count);
  }

  static clearArrays() {
    super.clearArrays();
    Transform.x = null;
    Transform.y = null;
    Transform.rotation = null;
    Transform.rotC = null;
    Transform.rotS = null;
    Transform.parent = new Uint16Array(0);
    Transform.localX = new Float32Array(0);
    Transform.localY = new Float32Array(0);
    Transform.localRotation = new Float32Array(0);
    Transform.z = NO_HEIGHTS;
    Transform.localZ = NO_HEIGHTS;
    Transform.links = new Int32Array(LINK_WORDS);
    Transform.parentLife = new Int32Array(0);
    Transform.childList = new Int32Array(0);
    Transform.orphans = new Int32Array(LINK_ORPHAN_CAP);
    Transform.life = new Int32Array(0);
    Transform.lifeEnd = new Int32Array(0);
  }

  /**
   * DX-PARENT: link child i to parent p (a new link, or another parent), with p's life as the caller read it before it
   * found p alive: once p despawns its life moves, and physics queues the child as an orphan (logic0 despawns it), so a
   * child never follows the next entity in its parent's slot (a despawn of p on another worker after that read moves
   * the life past it). A parent still spawning (its onSpawned spawns its children) is waited for: physics leaves a child
   * alone while its parent is not active and has the same life.
   * @param {number} i
   * @param {number} p
   * @param {number} life - Transform.life[p], read before p was found alive
   */
  static writeLink(i, p, life) {
    const links = Transform.links;
    if (!(Transform.parent[i] < entityIdNone)) Atomics.add(links, LINK_COUNT, 1);
    // The life and the parent before the version: physics reads the version first.
    Transform.parentLife[i] = life;
    Transform.parent[i] = p;
    Atomics.add(links, LINK_VERSION, 1);
  }

  /**
   * The end of entity i's life (its despawn, or its spawn undone): its life moves, so its children are orphans from now
   * on. Always, links or not: a link made on another worker while this despawn runs reads either the old life (and
   * physics finds it orphaned) or the new one with the entity not active (and logic refuses it), never a life that a
   * later entity in the slot goes on with. N-677: the pre-render frame it ended in, stamped before the slot is free
   * (the free list's push, an atomic, comes after). Two stores and a load per despawn.
   */
  static endLife(i) {
    const life = Transform.life;
    if (i < life.length) {
      life[i] = (life[i] + 1) | 0;
      Transform.lifeEnd[i] = Transform.links[LINK_DRAW_FRAME];
    }
  }

  /** Unlink child i (it stays where it is). False when it had no parent. */
  static clearLink(i) {
    if (!(Transform.parent[i] < entityIdNone)) return false;
    Transform.parent[i] = entityIdNone;
    const links = Transform.links;
    Atomics.sub(links, LINK_COUNT, 1);
    Atomics.add(links, LINK_VERSION, 1);
    return true;
  }

  /** Tell physics to read the links again (a link it may hold as orphaned is good again). */
  static bumpLinks() {
    Atomics.add(Transform.links, LINK_VERSION, 1);
  }

  /**
   * DX-KINEMATIC: entity i's body changed (its type, or RigidBody or Collider turned on or off). A child is checked
   * again: one whose body can no longer follow lets its parent go, one that can is listed again by physics with its new
   * kind. One shared word read while no link exists.
   */
  static bodyChanged(i) {
    if (Transform.links[LINK_COUNT] === 0 || !(Transform.parent[i] < entityIdNone)) return;
    const hook = Transform._childBodyChanged;
    if (hook !== null) hook(i);
  }

  /**
   * DX-PARENTTREE: child i's local offset from where it is and where parent p is now (a link that keeps the child in
   * place: `transform.parent = p` at run time). Its rotation relative to p from both cos/sin pairs.
   */
  static localFromWorld(i, p) {
    const x = Transform.x;
    const y = Transform.y;
    if (!x || !y) return;
    const rotC = Transform.rotC;
    const rotS = Transform.rotS;
    const pc = rotC ? rotC[p] : 1;
    const ps = rotS ? rotS[p] : 0;
    const dx = x[i] - x[p];
    const dy = y[i] - y[p];
    Transform.localX[i] = pc * dx + ps * dy;
    Transform.localY[i] = pc * dy - ps * dx;
    const cc = rotC ? rotC[i] : 1;
    const cs = rotS ? rotS[i] : 0;
    Transform.localRotation[i] = Math.atan2(cs * pc - cc * ps, cc * pc + cs * ps);
    const z = Transform.z;
    if (z.length > 0) Transform.localZ[i] = z[i] - z[p];
  }

  /**
   * Put child i where its parent's live pose and its local offset place it, as physics does after each step: at a
   * link made with a local offset (the spawn keys, a restored save), and after a pose write to it that was ignored.
   * Physics writes it again after its next step.
   */
  static composeChildPose(i) {
    const p = Transform.parent[i];
    const x = Transform.x;
    const y = Transform.y;
    if (!(p < entityIdNone) || !x || !y) return;
    const rotC = Transform.rotC;
    const rotS = Transform.rotS;
    const pc = rotC ? rotC[p] : 1;
    const ps = rotS ? rotS[p] : 0;
    const lx = Transform.localX[i];
    const ly = Transform.localY[i];
    const lr = Transform.localRotation[i];
    x[i] = x[p] + pc * lx - ps * ly;
    y[i] = y[p] + ps * lx + pc * ly;
    const z = Transform.z;
    if (z.length > 0) z[i] = z[p] + Transform.localZ[i];
    if (rotC && rotS) {
      const lc = Math.cos(lr);
      const ls = Math.sin(lr);
      rotC[i] = pc * lc - ps * ls;
      rotS[i] = ps * lc + pc * ls;
    }
    const rotation = Transform.rotation;
    if (rotation) {
      let r = rotation[p] + lr;
      if (r > PI) r -= TWO_PI;
      else if (r <= -PI) r += TWO_PI;
      rotation[i] = r;
    }
  }

  /** A pose write to a child: GameObject's warning, and nothing written. */
  static _ignoredPoseWrite(i) {
    const hook = Transform._poseWriteIgnored;
    if (hook !== null) hook(i);
  }

  // ─── Pose by index (E-533) ───────────────────────────────────────────────
  // What entity.x = v, entity.setPosition(x, y), entity.rotation = r and entity.setRotationCS(c, s) do, without an
  // instance (a static tickAll, a static hook): the columns, Box2D's body (RigidBody, or a Collider alone) on its next
  // step, the static scenery counter. The entity's setters do the same work through the functions below the class.
  // The same value again (as float32, the columns' type: N-170) sends nothing. A child (transform.parent) turns and
  // moves with its parent: a write to it is put back or refused, with a warning, as the entity's is. Each stays at 75
  // bytes of bytecode or less, so TurboFan inlines it wherever it is handed a heap number, and passes no double to a
  // call (N-215): setX and setY compare and store inline, as the entity's set x does, the others hand their values
  // over in SETTER_ARGS (SETTER_ARGS64 where the work computes with them).

  /**
   * entity.x = x by index.
   * @param {number} i - entity index
   * @param {number} x - px
   */
  static setX(i, x) {
    const col = TransformClass.x;
    if (col[i] !== Math.fround(x)) {
      col[i] = x;
      poseXMovedAt(i, componentBitsAt(i));
    }
  }

  /**
   * entity.y = y by index.
   * @param {number} i - entity index
   * @param {number} y - px
   */
  static setY(i, y) {
    const col = TransformClass.y;
    if (col[i] !== Math.fround(y)) {
      col[i] = y;
      poseYMovedAt(i, componentBitsAt(i));
    }
  }

  /**
   * entity.z = z by index (DX-WORLD3D): its height above the floor. No body hears of it (Box2D is 2D). A child's is
   * its parent's plus localZ: the write is refused, with the warning.
   * @param {number} i - entity index
   * @param {number} z - px of height
   */
  static setZ(i, z) {
    const col = TransformClass.z;
    if (col[i] === Math.fround(z)) return;
    if (isLinkedChild(i)) {
      Transform._ignoredPoseWrite(i);
      return;
    }
    col[i] = z;
    staticSceneryChangedAt(i);
  }

  /**
   * entity.setPosition(x, y) by index: both at once, one SET_TRANSFORM for a body.
   * @param {number} i - entity index
   * @param {number} x - px
   * @param {number} y - px
   */
  static setPosition(i, x, y) {
    const a = SETTER_ARGS;
    a[0] = x;
    a[1] = y;
    positionAt(i, componentBitsAt(i));
  }

  /**
   * entity.rotation = r by index: the angle, its cos and sin, and the body's turn.
   * @param {number} i - entity index
   * @param {number} r - radians
   */
  static setRotation(i, r) {
    SETTER_ARGS64[0] = r;
    rotationAt(i, componentBitsAt(i));
  }

  /**
   * entity.setRotationCS(c, s) by index: face along a unit direction with no trig. A RigidBody's angle follows after
   * the next physics step; without one it is set here.
   * @param {number} i - entity index
   * @param {number} c - cos of the angle
   * @param {number} s - sin of the angle
   */
  static setRotationCS(i, c, s) {
    const a = SETTER_ARGS64;
    a[0] = c;
    a[1] = s;
    rotationCSAt(i, componentBitsAt(i));
  }

  /**
   * transform.parent = p by index (DX-PARENT): link entity i to p (an entity or its index), or unlink it with null (it
   * stays where it is). The same checks and warnings as the setter.
   * @param {number} i - entity index
   * @param {object | number | null} p
   */
  static setParent(i, p) {
    const policy = Transform._linkPolicy;
    if (policy !== null) policy(i, p);
  }

  // Pose views (HEAP or Weed SAB) — instance accessors for entity.transform.x etc. A child's pose is physics' (its
  // parent's plus its local offset): a write to it is ignored, with a warning.
  get x() {
    return Transform.x[this.index];
  }
  set x(value) {
    const i = this.index;
    if (Transform.parent[i] < entityIdNone) {
      Transform._ignoredPoseWrite(i);
      return;
    }
    Transform.x[i] = value;
  }
  get y() {
    return Transform.y[this.index];
  }
  set y(value) {
    const i = this.index;
    if (Transform.parent[i] < entityIdNone) {
      Transform._ignoredPoseWrite(i);
      return;
    }
    Transform.y[i] = value;
  }
  get rotation() {
    return Transform.rotation ? Transform.rotation[this.index] : 0;
  }
  set rotation(value) {
    const i = this.index;
    if (Transform.parent[i] < entityIdNone) {
      Transform._ignoredPoseWrite(i);
      return;
    }
    if (Transform.rotation) Transform.rotation[i] = value;
    if (Transform.rotC && Transform.rotS) {
      Transform.rotC[i] = Math.cos(value);
      Transform.rotS[i] = Math.sin(value);
    }
  }
  get rotC() {
    return Transform.rotC[this.index];
  }
  get rotS() {
    return Transform.rotS[this.index];
  }

  /**
   * DX-PARENT: the entity this one follows, as its index (GameObject.get(index) gives the entity), or null.
   * `transform.parent = car` (an entity or its index) links it where it is (its local offset is taken from the two
   * poses); null unlinks it, and it stays where it is. Any entity can be a parent; the child has no body or a kinematic
   * one. A link that would close a loop throws.
   */
  get parent() {
    const p = Transform.parent[this.index];
    return p < entityIdNone ? p : null;
  }
  set parent(value) {
    Transform.setParent(this.index, value);
  }
  /** Its offset in the parent's frame (px, turned with the parent). Physics places it there after its next step. */
  get localX() {
    return Transform.localX[this.index];
  }
  set localX(value) {
    Transform.localX[this.index] = value;
  }
  get localY() {
    return Transform.localY[this.index];
  }
  set localY(value) {
    Transform.localY[this.index] = value;
  }
  /** Its turn relative to the parent (radians): its rotation is the parent's plus this. */
  get localRotation() {
    return Transform.localRotation[this.index];
  }
  set localRotation(value) {
    Transform.localRotation[this.index] = value;
  }
  /** DX-WORLD3D: its height above the floor (px, positive up). A child's is its parent's z plus localZ: read-only. */
  get z() {
    return Transform.z[this.index];
  }
  set z(value) {
    Transform.setZ(this.index, value);
  }
  /** DX-WORLD3D: a child's height over its parent (px). Physics composes its z after its next step. */
  get localZ() {
    return Transform.localZ[this.index];
  }
  set localZ(value) {
    Transform.localZ[this.index] = value;
  }
}

// N-75: its views of the scene's memories go with the scene.
onSceneReset(() => Transform.clearArrays());

/**
 * E-474: the class as a module const for the pose work below and the statics above. TurboFan folds a module const; a
 * module function reads an exported class through its export cell, a load and a hole check at each use.
 */
const TransformClass = Transform;
setSceneryTransform(Transform);

// ═══════════════════════════════════════════════════════════════════════════
// E-533: the pose work, by entity index and the entity's component bits (entityTypes.js): what Transform.setX and its
// siblings run, and what the entity's setters run (with the bits on their class's prototype, this._componentBits).
// Ints only: the values come in SETTER_ARGS (or SETTER_ARGS64), or are in the columns already.
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Entity i's component bits by its type (entityTypes.js), what a static hands the work below where an entity's method
 * hands this._componentBits.
 * @param {number} i - entity index
 */
export function componentBitsAt(i) {
  return typeBitsOf(TransformClass.entityType[i]);
}

/** The axes a pose setter wrote (poseMovedAt): x, y, both. */
export const POSE_X = 1;
export const POSE_Y = 2;
export const POSE_XY = 3;

/** A body's whole pose as a SET_TRANSFORM, from its columns (a spawn's: sendSpawnedMotion; the ring stores float32). */
export function enqueuePoseOf(i) {
  const T = TransformClass;
  enqueueSetTransform(i, T.x[i], T.y[i], T.rotC ? T.rotC[i] : 1, T.rotS ? T.rotS[i] : 0);
}

/**
 * N-218: whether child i (transform.parent) was written. The parent column is read only while some link exists: at
 * 250 000 entities it missed the cache on every write. A plain read of the shared count: a link made on another worker
 * this very frame may be seen a frame late, and physics puts that child back from its parent anyway.
 */
function isLinkedChild(i) {
  const T = TransformClass;
  return T.links[LINK_COUNT] !== 0 && T.parent[i] < entityIdNone;
}

/**
 * The work of set x and set y once their column changed (entity.x = v, Transform.setX): the static scenery counter, a
 * body's pose (`axes`: POSE_X, POSE_Y or POSE_XY, the columns written). SST-20: in its spawn on this worker (its config keys, onSpawned) the entity is not active yet and its
 * body is made after it, from the columns the setter wrote: a SET_TRANSFORM then would move a body that is not there.
 * DX-PARENT: a child's pose is physics' (body-less entities only, a child has no body): put back, said once.
 * @param {number} i - entity index
 * @param {number} bits - its component bits (entityTypes.js)
 * @param {number} axes - POSE_X, POSE_Y or POSE_XY
 */
export function poseMovedAt(i, bits, axes) {
  staticSceneryChangedAt(i);
  // The two rarer cases in functions of their own: a caller's inlining budget pays for the common path only.
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0) bodyPoseMovedAt(i, axes);
  else if (isLinkedChild(i)) childPoseWrittenAt(i);
}

/**
 * set x's work: poseMovedAt's for x alone, a copy so set x calls it with two ints (its own bytecode stays under V8's
 * heap-number inlining limit with a third argument out: setterBytecodeSize.test.js). The name sorts beside
 * poseMovedAt's: V8 numbers a module's imports by name, and in gameObject.js one past the 127th takes a wide operand.
 * @param {number} i - entity index
 * @param {number} bits - its component bits
 */
export function poseXMovedAt(i, bits) {
  staticSceneryChangedAt(i);
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0) bodyPoseMovedAt(i, POSE_X);
  else if (isLinkedChild(i)) childPoseWrittenAt(i);
}

/**
 * set y's work: poseMovedAt's for y alone (poseXMovedAt's copy).
 * @param {number} i - entity index
 * @param {number} bits - its component bits
 */
export function poseYMovedAt(i, bits) {
  staticSceneryChangedAt(i);
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0) bodyPoseMovedAt(i, POSE_Y);
  else if (isLinkedChild(i)) childPoseWrittenAt(i);
}

/** Whether entity i's move is more than its columns: a body to send to Box2D, a static scenery row to bin again. */
export function hasPoseWork(i) {
  return (componentBitsAt(i) & BODY_BITS) !== 0 || isStaticScenery(i);
}

/**
 * A body moved by a pose setter: its SET_TRANSFORM, unless in its spawn here (SST-20: its body is made after it), in a
 * slot with no body of its last entity (sendSpawnedMotion). R-2869: only the axes written; NaN for the rest, which
 * physics takes from the body as it applies the command (weedjsPost.js setTransform). Physics steps beside logic's
 * frame, so its export may write over these columns between two setters (this.x = a; this.y = b): a command that read
 * the other axis back from its column could carry physics's pose and undo the setter before it.
 */
function bodyPoseMovedAt(i, axes) {
  if (isSpawningBodiless(i)) return;
  const T = TransformClass;
  enqueueSetTransform(i, (axes & POSE_X) !== 0 ? T.x[i] : NaN, (axes & POSE_Y) !== 0 ? T.y[i] : NaN, NaN, NaN);
}

/** A pose setter wrote child i's column: its pose put back from its parent, and the warning. */
function childPoseWrittenAt(i) {
  Transform.composeChildPose(i);
  Transform._ignoredPoseWrite(i);
}

/**
 * setPosition's work, x and y in SETTER_ARGS. Unlike set x and set y, it refuses a child's write before it writes.
 * @param {number} i - entity index
 * @param {number} bits - its component bits
 */
export function positionAt(i, bits) {
  const x = SETTER_ARGS[0];
  const y = SETTER_ARGS[1];
  const T = TransformClass;
  if (T.x[i] === x && T.y[i] === y) return;
  if (isLinkedChild(i)) {
    Transform._ignoredPoseWrite(i);
    return;
  }
  T.x[i] = x;
  T.y[i] = y;
  staticSceneryChangedAt(i);
  // R-2869: the rotation the body has (NaN), not the column's, which physics's export may be writing now.
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0) enqueueSetTransform(i, x, y, NaN, NaN);
}

/**
 * set rotation's work, the angle in SETTER_ARGS64[0] (a double: its cos and sin are of the angle given, not of its
 * float32). The command goes to any body, an implicit static one too: physics exports the rotation it holds, so a body
 * that was never told would keep handing out an old rotation (N-118).
 * @param {number} i - entity index
 * @param {number} bits - its component bits
 */
export function rotationAt(i, bits) {
  const r = SETTER_ARGS64[0];
  const T = TransformClass;
  const rotation = T.rotation;
  if (rotation && rotation[i] === Math.fround(r)) return;
  if (isLinkedChild(i)) {
    Transform._ignoredPoseWrite(i);
    return;
  }
  if (rotation) rotation[i] = r;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const rotC = T.rotC;
  const rotS = T.rotS;
  if (rotC && rotS) {
    rotC[i] = c;
    rotS[i] = s;
  }
  // R-2869: the values given, not the columns read back (physics's export may be writing them now).
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0) enqueueSetRotCS(i, c, s);
}

/**
 * setRotationCS's work, cos and sin in SETTER_ARGS64[0] and [1]. A RigidBody's angle comes back from physics after its
 * next step; any other entity gets it here (atan2), and a Collider alone is told too.
 * @param {number} i - entity index
 * @param {number} bits - its component bits
 */
export function rotationCSAt(i, bits) {
  const c = SETTER_ARGS64[0];
  const s = SETTER_ARGS64[1];
  const T = TransformClass;
  if (isLinkedChild(i)) {
    Transform._ignoredPoseWrite(i);
    return;
  }
  const rotC = T.rotC;
  if (rotC) {
    rotC[i] = c;
    T.rotS[i] = s;
  }
  if (isCommandRingBound() && (bits & HAS_BODY) !== 0) {
    enqueueSetRotCS(i, c, s);
    return;
  }
  if (T.rotation) T.rotation[i] = Math.atan2(s, c);
  if (isCommandRingBound() && (bits & HAS_COLLIDER) !== 0) enqueueSetRotCS(i, c, s);
}
