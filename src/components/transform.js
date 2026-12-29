// Transform.js - Entity state SoA + pose views
// SoA: active / entityType, DX-PARENT's link columns (parent, localX, localY, localRotation), and
// DX-WORLD3D's height (z, localZ)
// Pose (x/y/rotation/rotC/rotS): Box2D HEAP after box2dReady, or a Weed SAB when
// config.physics.enabled === false (bindWeedPoseFields at init). Same Float32Array
// views either way — hot loops read Transform.x[i], no architecture branch.
//
// DX-PARENT / DX-PARENTTREE (Transform.parent): an entity follows another, as a car's lights follow the car, and
// children have children to any depth (a tank, its turret, the turret's cannon). Any entity can be a parent, with a
// body or without one (a pivot, a group), in a scene with physics or without. Logic composes the tree at the end of each
// frame, parents before children (N-711: src/core/childLinks.js): it puts each body-less child at
// parent.xy + rotate(parent.rotation, local.xy), turned by parent.rotation + localRotation; a child with a kinematic
// body (DX-KINEMATIC) is driven there by physics, by velocity before its step, so its contacts push what it meets.
// Pre-render draws each child from where its parent is drawn. After the columns, Transform's block holds the link
// region (linkRegionLayout): LINK_WORDS words, the life of its parent each child was linked to, the child list logic
// publishes for pre-render, the orphan ring logic0 drains, each entity's
// life and the pre-render frame its life last ended in, and E-692's marks (E-699: two, by column group). The block's layout is transformLayout.js's,
// which the physics host (src/box2d/physicsHost.js) binds too.
//
// E-692: the pose (x, y, z, rotC, rotS, rotation) is written only through Transform's methods (setX, setY, setZ,
// setPosition, setRotation, setRotationCS, moveBy) and the entity's setters, which mark the entity after the value:
// E-699, by column group, Transform._poseMoved[i] = 1 for x and y, Transform._poseTurned[i] = 1 for the rotation and z.
// The engine's own writers mark too (a spawn's activation and a restore both, the child walk both, tweens x and y).
// Logic's capture of the frame (src/util/logicCapture.js) copies only the marked entities' marked groups, and the
// classes with a body whole. A pose written straight into a column is seen by logic, not drawn.

import { Component } from '../core/component.js';
import { EntityIdArray, entityIdNone } from '../util/entityIdWidth.js';
import { SETTER_ARGS as SETTER_ARGSImport, SETTER_ARGS64 as SETTER_ARGS64Import } from '../core/setterArgs.js';
import {
  HAS_BODY as HAS_BODYImport,
  HAS_COLLIDER as HAS_COLLIDERImport,
  typeBitsOf as typeBitsOfImport,
} from '../core/entityTypes.js';
import { isStaticScenery, setSceneryTransform, staticSceneryChangedAt as staticSceneryChangedAtImport } from '../core/staticScenery.js';
import { POSE_WORK as POSE_WORKImport } from '../core/poseWork.js';
import { isSpawningHere as isSpawningHereImport } from '../core/spawningHere.js';
import {
  enqueueSetRotCS as enqueueSetRotCSImport,
  enqueueSetTransform as enqueueSetTransformImport,
  isCommandRingBound as isCommandRingBoundImport,
} from '../box2d/box2dCommandRing.js';
import { onSceneReset } from '../util/sceneReset.js';
import {
  LINK_COUNT as LINK_COUNTImport,
  LINK_DRAW_FRAME as LINK_DRAW_FRAMEImport,
  LINK_LIVES_ENDED as LINK_LIVES_ENDEDImport,
  LINK_LOCAL_WRITES as LINK_LOCAL_WRITESImport,
  LOCAL_WRITE_CAPTURES as LOCAL_WRITE_CAPTURESImport,
  LINK_ORPHAN_CAP,
  LINK_VERSION as LINK_VERSIONImport,
  LINK_WORDS,
  TRANSFORM_COLUMNS,
  bindLinkRegion,
  linkRegionLayout,
} from './transformLayout.js';

// The link region's words and layout, for the engine's importers.
export {
  LINK_VERSION,
  LINK_COUNT,
  LINK_LIST_SEQ,
  LINK_LIST_COUNT,
  LINK_ORPHAN_HEAD,
  LINK_ORPHAN_TAIL,
  LINK_DRAW_FRAME,
  LINK_COMPOSE_SEQ,
  LINK_LIVES_ENDED,
  LINK_FRAME_CLAIM,
  LINK_KINEMATIC,
  LINK_LOCAL_WRITES,
  LOCAL_WRITE_CAPTURES,
  LINK_WORDS,
  LINK_ORPHAN_CAP,
  linkRegionLayout,
} from './transformLayout.js';

// E-474: the pose setters' imports as module consts, which TurboFan folds (an import is a cell it loads and hole-checks
// at each use). Every one of these modules imports nothing that leads back here (the lint's weed/safe-import-alias).
const SETTER_ARGS = SETTER_ARGSImport;
const SETTER_ARGS64 = SETTER_ARGS64Import;
const HAS_BODY = HAS_BODYImport;
const HAS_COLLIDER = HAS_COLLIDERImport;
const typeBitsOf = typeBitsOfImport;
const staticSceneryChangedAt = staticSceneryChangedAtImport;
const POSE_WORK = POSE_WORKImport;
const isSpawningHere = isSpawningHereImport;
const enqueueSetRotCS = enqueueSetRotCSImport;
const enqueueSetTransform = enqueueSetTransformImport;
const isCommandRingBound = isCommandRingBoundImport;
const LINK_COUNT = LINK_COUNTImport;
const LINK_DRAW_FRAME = LINK_DRAW_FRAMEImport;
const LINK_LIVES_ENDED = LINK_LIVES_ENDEDImport;
const LINK_VERSION = LINK_VERSIONImport;
const LINK_LOCAL_WRITES = LINK_LOCAL_WRITESImport;
const LOCAL_WRITE_CAPTURES = LOCAL_WRITE_CAPTURESImport;
/** An entity with a Box2D body to tell of a pose: a RigidBody, or a Collider alone (an implicit static body). */
const BODY_BITS = HAS_BODY | HAS_COLLIDER;

/** Transform.active while the despawn that claimed the slot runs (GameObject.despawn): neither alive nor free. */
export const ACTIVE_DESPAWNING = 2;

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;
/** z and localZ unbound (no entity: nothing is written to it), at load and after clearArrays. */
const NO_HEIGHTS = new Float32Array(0);

/** n rounded up to a multiple of 8. */
function align8(n) {
  return (n + 7) & ~7;
}

/** Whether entity i follows a parent. An unbound Transform (empty columns) reads no. */
export function hasParent(i) {
  return Transform.parent[i] < entityIdNone;
}

export class Transform extends Component {
  // transformLayout.js's columns, in an object of its own: _bindParentWidth rewrites its parent entry.
  static ARRAY_SCHEMA = { ...TRANSFORM_COLUMNS };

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
  /** The life of each child's parent when it was linked (logic writes it; the child walk and logic0 compare it). */
  static parentLife = new Int32Array(0);
  /**
   * Each entity's life: an odd number of its own, from when its slot is taken for it (beginLife) until it despawns or its
   * spawn is undone (endLife). A child whose parent despawned is an orphan whoever takes the slot next, and what is still
   * asked for an entity that died is not for the one born after it.
   */
  static life = new Int32Array(0);
  /**
   * N-677: the pre-render frame (LINK_DRAW_FRAME) each entity's life last ended in (endLife), 0 before any. The emit
   * draws nothing for a slot whose life ended in the frame it emits: its collect may have listed the entity that left.
   */
  static lifeEnd = new Int32Array(0);
  /**
   * E-692: each entity's mark, 1 once its x or y was written since logic's capture took it: the pose methods and
   * setters set it after the value, the capture clears it (logicCapture.js). A byte a group (E-699), each stored 1
   * whatever it holds: the capture clears only a byte it read set, so another group's mark is never cleared with it.
   */
  static _poseMoved = new Uint8Array(0);
  /** E-699: the same for the rotation (rotation, rotC, rotS) and the height (z). */
  static _poseTurned = new Uint8Array(0);
  /**
   * E-692: each entity's pending slots, the capture's alone (logicCapture.js): bit s, slot s lacks its x and y of now;
   * bit 3 + s (E-699), its rotation and z.
   */
  static _posePending = new Uint8Array(0);
  /**
   * E-701: a byte a chunk of 4 096 entities (transformLayout.js PENDING_CHUNK_SHIFT), the capture's alone: bit s, an
   * entity of the chunk may have bit s or 3 + s of _posePending set (clear: none has, and a capture into slot s reads
   * only the chunk's marks).
   */
  static _posePendingChunks = new Uint8Array(0);
  /** The child list logic publishes (LINK_LIST_COUNT entries, under LINK_LIST_SEQ), which pre-render composes. */
  static childList = new Int32Array(0);
  /** Children the child walk found orphaned (their parent despawned), for logic0 to despawn (LINK_ORPHAN_HEAD / TAIL). */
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
    const links = bindLinkRegion(buffer, count, byteOffset, super.getBufferSize(count));
    Transform.links = links.words;
    Transform.parentLife = links.parentLife;
    Transform.childList = links.list;
    Transform.orphans = links.orphans;
    Transform.life = links.life;
    Transform.lifeEnd = links.lifeEnd;
    Transform._poseMoved = links.moved;
    Transform._posePending = links.pending;
    Transform._poseTurned = links.turned;
    Transform._posePendingChunks = links.pendingChunks;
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
    Transform._poseMoved = new Uint8Array(0);
    Transform._posePending = new Uint8Array(0);
    Transform._poseTurned = new Uint8Array(0);
    Transform._posePendingChunks = new Uint8Array(0);
  }

  /**
   * DX-PARENT: link child i to parent p (a new link, or another parent), with p's life as the caller read it before it
   * found p alive: once p despawns its life moves, and the child walk queues the child as an orphan (logic0 despawns it), so a
   * child never follows the next entity in its parent's slot (a despawn of p on another worker after that read moves
   * the life past it). A parent still spawning (its onSpawned spawns its children) is waited for: the walk leaves a child
   * alone while its parent is not active and has the same life.
   * @param {number} i
   * @param {number} p
   * @param {number} life - Transform.life[p], read before p was found alive
   */
  static writeLink(i, p, life) {
    const links = Transform.links;
    if (!(Transform.parent[i] < entityIdNone)) Atomics.add(links, LINK_COUNT, 1);
    // The life and the parent before the version: the child walks read the version first.
    Transform.parentLife[i] = life;
    Transform.parent[i] = p;
    Atomics.add(links, LINK_VERSION, 1);
    // E-720: a still point that follows a parent is one no more.
    staticSceneryChangedAt(i);
  }

  /**
   * Slot i was taken from its pool: the life of the entity that goes in it begins, before a logic worker has set it up (a
   * child may be linked to it already). N-751: the number the slot has had since its last entity died is not its own: a
   * tick that goes on after its own despawn still gives it to its commands. Not counted in LINK_LIVES_ENDED: logic's
   * captures may hold the number from before (logicCapture.js dropGoneEntities).
   */
  static beginLife(i) {
    const life = Transform.life;
    if (i < life.length) life[i] = (life[i] + 1) | 1;
  }

  /**
   * The end of entity i's life (its despawn, or its spawn undone): its life moves, so its children are orphans from now
   * on. Always, links or not: a link made on another worker while this despawn runs reads either the old life (and
   * the child walk finds it orphaned) or the new one with the entity not active (and logic refuses it), never a life that a
   * later entity in the slot goes on with. N-677: the pre-render frame it ended in, stamped before the slot is free
   * (the free list's push, an atomic, comes after). N-701: then the count of lives ended moves, after the life, so
   * pre-render, drawing a logic frame captured before it, looks for the entities gone since. N-744: and so do physics'
   * exports, which look at the life before they write the slot's columns: a spawn that takes the slot waits for them, by
   * that count (box2d/columnWriters.js), whose atomic add is what puts the life before the wait.
   */
  static endLife(i) {
    const life = Transform.life;
    if (i < life.length) {
      life[i] = ((life[i] | 1) + 1) | 0;
      const links = Transform.links;
      Transform.lifeEnd[i] = links[LINK_DRAW_FRAME];
      Atomics.add(links, LINK_LIVES_ENDED, 1);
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

  /** Tell the child walks to read the links again (a link one may hold as orphaned is good again). */
  static bumpLinks() {
    Atomics.add(Transform.links, LINK_VERSION, 1);
  }

  /**
   * N-714: a local pose was written (after the value): logic's next LOCAL_WRITE_CAPTURES captures copy the local pose
   * of each child under a body, which pre-render composes it with (logicCapture.js). One read while the word says so.
   */
  static _localWritten() {
    const links = Transform.links;
    if (links[LINK_LOCAL_WRITES] !== LOCAL_WRITE_CAPTURES) links[LINK_LOCAL_WRITES] = LOCAL_WRITE_CAPTURES;
  }

  /**
   * DX-KINEMATIC: entity i's body changed (its type, or RigidBody or Collider turned on or off). A child is checked
   * again: one whose body can no longer follow lets its parent go, one that can is listed again with its new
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
    Transform._localWritten();
  }

  /**
   * Put child i where its parent's live pose and its local offset place it, as logic's child walk does each frame: at a
   * link made with a local offset (the spawn keys, a restored save), and after a pose write to it that was ignored.
   * The walk writes it again at the end of the frame.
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
    Transform._poseMoved[i] = 1;
    Transform._poseTurned[i] = 1;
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
      poseXMovedAt(i, poseBitsAt(i));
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
      poseYMovedAt(i, poseBitsAt(i));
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
    // E-699: z is in the rotation's group (the capture's rotC, rotS and z).
    TransformClass._poseTurned[i] = 1;
    staticSceneryChangedAt(i);
  }

  /**
   * entity.setPosition(x, y) by index: both at once, one SET_TRANSFORM for a body. E-692: in a scene with no physics
   * ring, no static type and no link, the two columns and the mark and nothing else, with no compare (the pose it has
   * marks it again: one copy too many, never a frame missed).
   * @param {number} i - entity index
   * @param {number} x - px
   * @param {number} y - px
   */
  static setPosition(i, x, y) {
    const T = TransformClass;
    // E-692: no body to tell, no grid to bin again, no child to refuse (poseWork.js): the columns and the mark.
    if ((POSE_WORK[0] | POSE_WORK[1] | T.links[LINK_COUNT]) === 0) {
      T.x[i] = x;
      T.y[i] = y;
      T._poseMoved[i] = 1;
      return;
    }
    const a = SETTER_ARGS;
    a[0] = x;
    a[1] = y;
    positionAt(i, poseBitsAt(i));
  }

  /**
   * entity.rotation = r by index: the angle, its cos and sin, and the body's turn.
   * @param {number} i - entity index
   * @param {number} r - radians
   */
  static setRotation(i, r) {
    SETTER_ARGS64[0] = r;
    rotationAt(i, poseBitsAt(i));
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
    rotationCSAt(i, poseBitsAt(i));
  }

  /**
   * E-692: move entity i by (dx, dy): its x and y read, added to and written back, as `Transform.x[i] += dx` would (the
   * same float32), with what setPosition does (a body's SET_TRANSFORM, the static scenery counter, the mark the capture
   * copies by). Nothing for (0, 0). A child's is refused, with the warning. In a scene with no physics ring, no static
   * type and no link, the two columns and the mark and nothing else, as setPosition.
   * @param {number} i - entity index
   * @param {number} dx - px
   * @param {number} dy - px
   */
  static moveBy(i, dx, dy) {
    const T = TransformClass;
    if ((POSE_WORK[0] | POSE_WORK[1] | T.links[LINK_COUNT]) === 0) {
      if (dx === 0 && dy === 0) return;
      T.x[i] += dx;
      T.y[i] += dy;
      T._poseMoved[i] = 1;
      return;
    }
    const a = SETTER_ARGS64;
    a[0] = dx;
    a[1] = dy;
    moveByAt(i, poseBitsAt(i));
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

  // Pose views (HEAP or Weed SAB) — instance accessors for entity.transform.x etc., written as entity.x is (E-692: through
  // Transform's pose methods, which mark the move). A child's pose is composed (its parent's plus its local offset): a
  // write to it is put back, with a warning.
  get x() {
    return Transform.x[this.index];
  }
  set x(value) {
    Transform.setX(this.index, value);
  }
  get y() {
    return Transform.y[this.index];
  }
  set y(value) {
    Transform.setY(this.index, value);
  }
  get rotation() {
    return Transform.rotation ? Transform.rotation[this.index] : 0;
  }
  set rotation(value) {
    Transform.setRotation(this.index, value);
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
    Transform._localWritten();
  }
  get localY() {
    return Transform.localY[this.index];
  }
  set localY(value) {
    Transform.localY[this.index] = value;
    Transform._localWritten();
  }
  /** Its turn relative to the parent (radians): its rotation is the parent's plus this. */
  get localRotation() {
    return Transform.localRotation[this.index];
  }
  set localRotation(value) {
    Transform.localRotation[this.index] = value;
    Transform._localWritten();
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
    Transform._localWritten();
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

/**
 * What Transform's pose statics hand the pose work for entity i: its component bits while physics' command ring is bound,
 * else 0. The work reads the bits only to tell a body of the write (isCommandRingBound first), so a scene without physics
 * reads no type at each write (E-692: bunnyMark's 60 000 Transform.setPosition calls a frame).
 * @param {number} i - entity index
 */
function poseBitsAt(i) {
  return isCommandRingBound() ? componentBitsAt(i) : 0;
}


/** The axes a pose setter wrote (poseMovedAt): x, y, both. */
export const POSE_X = 1;
export const POSE_Y = 2;
export const POSE_XY = 3;

/**
 * N-218: whether child i (transform.parent) was written. The parent column is read only while some link exists: at
 * 250 000 entities it missed the cache on every write. A plain read of the shared count: a link made on another worker
 * this very frame may be seen a frame late, and the child walk puts that child back from its parent anyway.
 */
function isLinkedChild(i) {
  const T = TransformClass;
  return T.links[LINK_COUNT] !== 0 && T.parent[i] < entityIdNone;
}

/**
 * The work of set x and set y once their column changed (entity.x = v, Transform.setX): the static scenery counter, a
 * body's pose (`axes`: POSE_X, POSE_Y or POSE_XY, the columns written). SST-20: in its spawn on this worker (its config keys, onSpawned) the entity is not active yet and its
 * body is made after it, from the columns the setter wrote: a SET_TRANSFORM then would move a body that is not there.
 * DX-PARENT: a child's pose is composed (body-less entities only, a child has no body): put back, said once.
 * @param {number} i - entity index
 * @param {number} bits - its component bits (entityTypes.js)
 * @param {number} axes - POSE_X, POSE_Y or POSE_XY
 */
export function poseMovedAt(i, bits, axes) {
  TransformClass._poseMoved[i] = 1;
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
  TransformClass._poseMoved[i] = 1;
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
  TransformClass._poseMoved[i] = 1;
  staticSceneryChangedAt(i);
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0) bodyPoseMovedAt(i, POSE_Y);
  else if (isLinkedChild(i)) childPoseWrittenAt(i);
}

/** Whether entity i's move is more than its columns: a body to send to Box2D, a static scenery row to bin again. */
export function hasPoseWork(i) {
  return (componentBitsAt(i) & BODY_BITS) !== 0 || isStaticScenery(i);
}

/**
 * A body moved by a pose setter: its SET_TRANSFORM, unless in its spawn here (SST-20: its body is made after it, from
 * the columns). R-2869: only the axes written; NaN for the rest, which physics takes from the body as it applies the
 * command (weedjsPost.js setTransform). Physics steps beside logic's frame, so its export may write over these columns
 * between two setters (this.x = a; this.y = b): a command that read the other axis back from its column could carry
 * physics's pose and undo the setter before it.
 */
function bodyPoseMovedAt(i, axes) {
  if (isSpawningHere(i)) return;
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
  T._poseMoved[i] = 1;
  staticSceneryChangedAt(i);
  // R-2869: the rotation the body has (NaN), not the column's, which physics's export may be writing now.
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0 && !isSpawningHere(i)) enqueueSetTransform(i, x, y, NaN, NaN);
}

/**
 * moveBy's work, dx and dy in SETTER_ARGS64: x + dx and y + dy computed in doubles from the columns' float32 and stored
 * as float32, as `x[i] += dx` is; then setPosition's work on what was stored.
 * @param {number} i - entity index
 * @param {number} bits - its component bits
 */
export function moveByAt(i, bits) {
  const dx = SETTER_ARGS64[0];
  const dy = SETTER_ARGS64[1];
  if (dx === 0 && dy === 0) return;
  if (isLinkedChild(i)) {
    Transform._ignoredPoseWrite(i);
    return;
  }
  const T = TransformClass;
  const xs = T.x;
  const ys = T.y;
  xs[i] += dx;
  ys[i] += dy;
  T._poseMoved[i] = 1;
  staticSceneryChangedAt(i);
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0 && !isSpawningHere(i)) enqueueSetTransform(i, xs[i], ys[i], NaN, NaN);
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
  const c = Math.cos(r);
  const s = Math.sin(r);
  const rotC = T.rotC;
  const rotS = T.rotS;
  if (rotC && rotS) {
    rotC[i] = c;
    rotS[i] = s;
  }
  // After its cosine and sine: physics, writing the angle an earlier setRotationCS left to it, takes these for logic's
  // next ones and leaves the angle alone (state_export.c, b2ExportCommandedPose).
  if (rotation) rotation[i] = r;
  T._poseTurned[i] = 1;
  // R-2869: the values given, not the columns read back (physics's export may be writing them now).
  if (isCommandRingBound() && (bits & BODY_BITS) !== 0 && !isSpawningHere(i)) enqueueSetRotCS(i, c, s);
}

/**
 * setRotationCS's work, cos and sin in SETTER_ARGS64[0] and [1]. A RigidBody's angle comes back from physics as it
 * takes the command (N-747); any other entity gets it here (atan2), one in its spawn too (no command goes, N-744), and a
 * Collider alone is told as well.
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
  T._poseTurned[i] = 1;
  const tell = isCommandRingBound() && (bits & BODY_BITS) !== 0 && !isSpawningHere(i);
  if (tell && (bits & HAS_BODY) !== 0) {
    enqueueSetRotCS(i, c, s, 1);
    return;
  }
  if (T.rotation) T.rotation[i] = Math.atan2(s, c);
  if (tell) enqueueSetRotCS(i, c, s);
}
