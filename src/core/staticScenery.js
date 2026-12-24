// E-127. Static scenery: an entity type that declares `static isStatic = true` does not move after onSpawned.
// Pre-render bins those types' sprites in a grid of its own (staticSceneryGrid.js) and culls them by the cells in
// view, so a large world of props costs what the view holds, not what the world holds. This counter tells it when to
// bin them again: a static entity spawned or despawned, or moved, resized or given another sprite through the
// GameObject setters. Writing a static entity's Transform columns directly does not move the counter.
// E-720. The spatial workers keep the still points (isStillPointType) in the grid's cells and look at one again when it was
// spawned, despawned, moved, shown or hidden: a count per block of 64 ids, after the counter, says which blocks to look in.

import { onSceneReset } from '../util/sceneReset.js';
import { POSE_WORK, POSE_WORK_STATIC } from './poseWork.js';

/**
 * The Transform class, which transform.js hands over as it loads (setSceneryTransform). Not an import: this module
 * imports nothing but sceneReset.js and poseWork.js (which import nothing), so transform.js's pose setters (Transform.setX, E-533) can
 * alias staticSceneryChangedAt as a module const, which the lint (weed/safe-import-alias) allows only from outside the
 * importer's import cycle (E-474).
 */
let Transform = null;

/** transform.js, as it loads. */
export function setSceneryTransform(TransformClass) {
  Transform = TransformClass;
}

/** The scene's counter, then (E-720) a count per block of ids, 1 << STILL_BLOCK_SHIFT each, if it has still points. */
let gen = null;
/** E-720: ids a block, as a shift. */
export const STILL_BLOCK_SHIFT = 6;
/** 1 for each entity type that declares isStatic, by entityType. */
let staticTypes = new Uint8Array(0);
let anyStatic = false;

/** The scene's counter and still points' blocks (staticSceneryBytes; the counter alone does too), or null to unbind. */
export function bindStaticSceneryGen(sab) {
  gen = sab ? new Int32Array(sab) : null;
}

/** Component names of a registered class, as the scene holds it (classes) or as a worker receives it (names). */
const componentNames = (r) => (r.components || []).map((c) => (typeof c === 'string' ? c : c.name));

/** Whether the spatial grid holds a type's entities at all: by a collider, or as a point where its sprite is. */
export function isInGridType(r) {
  const names = componentNames(r);
  return names.includes('Collider') || names.includes('SpriteRenderer');
}

/**
 * E-720. Whether a registered type's entities are still points of the spatial grid: `static isStatic`, and nothing but a
 * sprite to put them there. A collider's shape is written in many ways nobody announces, a body is moved by physics, and
 * a light may take a neighbour list: a static type with one of them is looked at on every frame, as any other.
 */
export function isStillPointType(r) {
  if (r.isStatic !== true && r.class?.isStatic !== true) return false;
  const names = componentNames(r);
  return names.includes('SpriteRenderer') && !['Collider', 'RigidBody', 'LightEmitter'].some((c) => names.includes(c));
}

/** Bytes of a scene's buffer for bindStaticSceneryGen: the blocks are there only when it has still points. */
export function staticSceneryBytes(registeredClasses, entityCount) {
  const blocks = (registeredClasses || []).some(isStillPointType) ? (entityCount + (1 << STILL_BLOCK_SHIFT) - 1) >> STILL_BLOCK_SHIFT : 0;
  return (1 + blocks) * 4;
}

/** E-720: the still points' blocks, a view over the bound buffer (empty without any), for a worker that keeps them. */
export function stillBlocks() {
  return gen !== null ? gen.subarray(1) : new Int32Array(0);
}

/**
 * The static types from the registered classes, as the workers receive them ({ entityType, isStatic }) or as the
 * scene holds them ({ entityType, class }).
 */
export function bindStaticTypes(registeredClasses) {
  let max = -1;
  for (const r of registeredClasses || []) if (r.entityType > max) max = r.entityType;
  staticTypes = new Uint8Array(max + 1);
  anyStatic = false;
  for (const r of registeredClasses || []) {
    const flag = r.isStatic === true || (r.class && r.class.isStatic === true);
    if (flag && r.entityType >= 0) {
      staticTypes[r.entityType] = 1;
      anyStatic = true;
    }
  }
  // E-692: a pose write may have a grid to bin again (Transform.setPosition's plain path is off).
  POSE_WORK[POSE_WORK_STATIC] = anyStatic ? 1 : 0;
}

onSceneReset(() => {
  bindStaticSceneryGen(null);
  bindStaticTypes(null);
});

/** Whether entity `i`'s type declares isStatic. */
export function isStaticScenery(i) {
  return staticTypes[Transform.entityType[i]] === 1;
}

/** The same, when entity `i` is static scenery: spawned, despawned, moved, shown or hidden. After its columns are written. */
export function staticSceneryChangedAt(i) {
  if (anyStatic && staticTypes[Transform.entityType[i]] === 1) changedAt(i);
}

function changedAt(i) {
  if (gen === null) return;
  Atomics.add(gen, 0, 1);
  // E-720: its block too, in a scene that has still points.
  const block = 1 + (i >> STILL_BLOCK_SHIFT);
  if (block < gen.length) Atomics.add(gen, block, 1);
}

/** The same, when only its sprite's extent or its height changed: pre-render's to bin again, not the spatial grid's. */
export function staticSceneryResizedAt(i) {
  if (anyStatic && gen !== null && staticTypes[Transform.entityType[i]] === 1) Atomics.add(gen, 0, 1);
}

/** The counter's value (0 unbound). */
export function staticSceneryGen() {
  return gen !== null ? Atomics.load(gen, 0) : 0;
}
