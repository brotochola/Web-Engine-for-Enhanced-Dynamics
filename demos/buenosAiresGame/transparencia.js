// transparencia.js: what stands in front of the player stops hiding it (facu, 2026-12-18).
//
//   a house    the walls, roofs and what hangs on them in front of the player move to the `tapan` layer, over the
//              entities, whose look shader (tapan.frag / tapan.wgsl) opens a soft circle round the player. A layer is
//              drawn as one picture, so what covers the player has to be in a picture of its own: on `entities` the
//              player's pixels are already gone under the wall. A decoration's layer is set at spawn (no setLayer), so
//              each piece gets a copy on `tapan` and the piece itself goes to alpha 0 while the copy is up.
//   a tree     its branches and trunk fade (alpha): leaves are thin enough to see through.
//
// The pieces are found by the decorations' own index (Decoration.queryCircle: world decorations only) and the trees by
// the grid. One manager (Transparencia) does it on logic worker 0, every few frames; the copies are that worker's.

import { TUNE } from './ajustes.js';
import { PartidaState, partida, playerIndex } from './busqueda.js';
import { ArbolJuego } from './targets.js';

const { Decoration, GameObject, Grid, Keyboard, Layer, LpcAnimComponent, SpriteRenderer, SpriteSheetRegistry, Transform } = WEED;

/**
 * The two ways facu compares (key T cycles them): a hole round the player in the walls in front (CIRCLE), or those
 * walls faded whole (ALPHA); NONE leaves the barrio as it is. Trees fade in both.
 */
export const SEE_THROUGH = Object.freeze({ CIRCLE: 0, ALPHA: 1, NONE: 2 });
export const SEE_THROUGH_NAMES = ['círculo', 'alpha', 'nada'];

/** The layer the copies are drawn in, and its config (the scene's `layers`). */
export const SEE_THROUGH_LAYER = 'tapan';
/** How many copies may be up at once (the scene's decoration pool keeps room for them). */
export const MAX_COPIES = 600;

export function seeThroughLayers() {
  return {
    [SEE_THROUGH_LAYER]: {
      // Just over the entities (gore 3.3, the fountain's water 3.4, the cables 3.5 stay over it).
      zIndex: 3.2,
      maxItems: MAX_COPIES + 64,
      shader: {
        fragment: { webgl: '/demos/buenosAiresGame/tapan.frag', webgpu: '/demos/buenosAiresGame/tapan.wgsl' },
        uniforms: {
          uPX: { value: 0, type: 'f32' },
          uPY: { value: 0, type: 'f32' },
          uR: { value: HOLE_PX, type: 'f32' },
          uSoft: { value: HOLE_SOFT_PX, type: 'f32' },
          uMin: { value: HOLE_ALPHA, type: 'f32' },
          uOn: { value: 0, type: 'f32' },
        },
      },
    },
  };
}

/** The hole: its radius, its soft edge (both world px) and what is left of a wall inside it. */
const HOLE_PX = 95;
const HOLE_SOFT_PX = 35;
const HOLE_ALPHA = 0.15;
/** The hole's centre over the player's feet: about its chest. */
const CHEST_PX = 32;
/**
 * The player's body on the screen (world px round its feet): a piece is in the way when its picture overlaps it. A piece
 * already faded or copied lets go only once it is HOLD_PX clear of it (no flicker at the edge).
 */
const BODY_HALF_W = 14;
const BODY_H = 60;
const HOLD_PX = 16;
/** The pieces looked at: centres this near the player's chest (a wall's picture is seldom bigger). */
const LOOK_PX = 400;
/** A piece in front of the player sorts at least this far below its feet. */
const IN_FRONT_PX = 2;
/** Non-faces (tanks, graffiti, windows) go with the face they share a sort point with. */
const SAME_SORT_PX = 0.75;
/** Who stands this far past a lifted wall's sides still goes up with it (a car's half length). */
const LIFT_MARGIN_PX = 40;
/**
 * Only who stands right in front of the wall goes up (its feet less than this below the wall's foot): someone further
 * forward does not reach the wall's picture, and on `tapan` would be drawn over whoever stands in front of them.
 */
const LIFT_BAND_PX = 90;
/** Trees: how far to each side of the trunk the crown reaches, and how high over the trunk's foot. */
const CROWN_HALF_PX = 90;
const CROWN_PX = 260;
/** A tree in front of the player: what is left of it. */
/** ALPHA: what is left of a wall in front of the player. */
/** The manager's pace, in frames. */
const EVERY = 3;

const _found = new Uint32Array(4096);
const _sortY = new Float64Array(4096);
const _isFace = new Uint8Array(4096);
const _near = new Int32Array(1024);
const _normal = [0, 0, 0];

/** piece pool index → { copy, alpha }: the pieces whose copy is up. */
const copies = new Map();
/** The copies' own pool indices: the index finds them too. */
const copyIds = new Set();
/** tree entity index → its branches' and sprite's alphas before the fade. */
const faded = new Map();
/**
 * CIRCLE: entity index → its layer mask before. Who stands in front of a lifted wall goes up to `tapan` with it, or the
 * wall (drawn over the entities) would cover them: in the layer they sort with the copies by y, as on `entities`.
 */
const lifted = new Map();
const liftNow = new Set();
/** The lifted walls' span: their sort line (the nearest to the camera's back) and their sides. */
const span = { sort: 0, left: 0, right: 0 };
/** The pieces picked this round. */
const picked = new Set();
const pickedTrees = new Set();

function sortYOf(piece) {
  return piece.y + piece.sortOffsetY;
}

/** A copy of `piece` on the see-through layer: the same picture, place, sort point and face. */
function copyOf(piece) {
  piece.getFaceNormal(_normal);
  const face = _normal[0] !== 0 || _normal[1] !== 0 || _normal[2] !== 0;
  const config = {
    x: piece.x,
    y: piece.y,
    texture: '_white',
    scaleX: piece.scaleX,
    scaleY: piece.scaleY,
    rotation: piece.baseRotation,
    alpha: piece.alpha,
    tint: piece.tint,
    anchorX: piece.anchorX,
    anchorY: piece.anchorY,
    offsetX: piece.offsetX,
    offsetY: piece.offsetY,
    sortOffsetY: piece.sortOffsetY,
    skewX: piece.skewX,
    skewY: piece.skewY,
    innerZ: piece.innerZ,
    layer: SEE_THROUGH_LAYER,
  };
  if (face) {
    config.faceNormalX = _normal[0];
    config.faceNormalY = _normal[1];
    config.faceNormalZ = _normal[2];
    config.faceHeight = piece.faceHeight;
  }
  const copy = Decoration.spawn(config);
  if (copy >= 0) Decoration.setTextureId(copy, piece.textureId);
  return copy;
}

function release(index, entry) {
  if (entry.copy >= 0) {
    Decoration.despawn(entry.copy);
    copyIds.delete(entry.copy);
  }
  const piece = Decoration.get(index);
  if (piece.active) piece.alpha = entry.alpha;
}

/** Whether `piece`'s picture overlaps the player's body (feet at px, py) grown by `grow` px. */
function inTheWay(piece, px, py, grow) {
  const size = SpriteSheetRegistry.textureSizeOf(piece.textureId);
  if (size === null) return false;
  const w = size.w * Math.abs(piece.scaleX);
  const h = size.h * Math.abs(piece.scaleY);
  // A sheared piece (the walls) leans: its corners move up and down by skewY over its width, sideways by skewX.
  const leanY = Math.abs(piece.skewY) * w;
  const leanX = Math.abs(piece.skewX) * h;
  const left = piece.x + piece.offsetX - piece.anchorX * w - leanX;
  const top = piece.y + piece.offsetY - piece.anchorY * h - leanY;
  const right = left + w + 2 * leanX;
  const bottom = top + h + 2 * leanY;
  return right > px - BODY_HALF_W - grow && left < px + BODY_HALF_W + grow && bottom > py - BODY_H - grow && top < py + grow;
}

/** The sides of `piece`'s picture into span (left, right), as inTheWay measures it. */
function widenSpan(piece) {
  const size = SpriteSheetRegistry.textureSizeOf(piece.textureId);
  if (size === null) return;
  const w = size.w * Math.abs(piece.scaleX);
  const leanX = Math.abs(piece.skewX) * size.h * Math.abs(piece.scaleY);
  const left = piece.x + piece.offsetX - piece.anchorX * w - leanX;
  if (left < span.left) span.left = left;
  if (left + w + 2 * leanX > span.right) span.right = left + w + 2 * leanX;
  const sort = sortYOf(piece);
  if (sort < span.sort) span.sort = sort;
}

function maskOf(i) {
  if (SpriteRenderer.layerMask && SpriteRenderer.active[i] === 1) return SpriteRenderer.layerMask[i];
  if (LpcAnimComponent.layerMask && LpcAnimComponent.active && LpcAnimComponent.active[i] === 1) return LpcAnimComponent.layerMask[i];
  return 0;
}

function layersOfMask(mask) {
  if (mask === 0) return ['entities'];
  const ids = [];
  for (let id = 0; id < 16; id++) if ((mask & (1 << id)) !== 0) ids.push(id);
  return ids;
}

/** CIRCLE: the people and cars in front of the lifted walls, over them, go up to `tapan` too; the rest come back. */
function liftWhoIsInFront(player, px, py) {
  liftNow.clear();
  if (copies.size > 0) {
    span.sort = Infinity;
    span.left = Infinity;
    span.right = -Infinity;
    for (const index of copies.keys()) {
      const piece = Decoration.get(index);
      if (piece.active && piece.isFace) widenSpan(piece);
    }
    const count = Grid.overlapCircle(px, py, LOOK_PX, _near);
    const tree = ArbolJuego.entityType;
    for (let k = 0; k < count; k++) {
      const i = _near[k];
      if (i === player || Transform.active[i] !== 1 || Transform.entityType[i] === tree) continue;
      const x = Transform.x[i];
      const y = Transform.y[i];
      if (y <= span.sort || y > span.sort + LIFT_BAND_PX || x < span.left - LIFT_MARGIN_PX || x > span.right + LIFT_MARGIN_PX) continue;
      if (!lifted.has(i)) {
        const mask = maskOf(i);
        if (mask === 0 && !(SpriteRenderer.active[i] === 1 || (LpcAnimComponent.active && LpcAnimComponent.active[i] === 1))) continue;
        lifted.set(i, mask);
        GameObject.setLayers(i, [SEE_THROUGH_LAYER]);
      }
      liftNow.add(i);
    }
  }
  for (const [i, mask] of lifted) {
    if (liftNow.has(i)) continue;
    if (Transform.active[i] === 1) GameObject.setLayers(i, layersOfMask(mask));
    lifted.delete(i);
  }
}

/** Each house piece in front of the player whose picture covers it goes in `picked`, with what hangs on it. */
function pickPieces(px, py) {
  const count = Decoration.queryCircle(px, py - CHEST_PX, LOOK_PX, _found);
  for (let k = 0; k < count; k++) {
    const piece = Decoration.get(_found[k]);
    _sortY[k] = sortYOf(piece);
    _isFace[k] = piece.isFace ? 1 : 0;
  }
  for (let k = 0; k < count; k++) if (copyIds.has(_found[k])) _isFace[k] = 2;
  for (let k = 0; k < count; k++) {
    if (_isFace[k] !== 1 || _sortY[k] < py + IN_FRONT_PX) continue;
    const index = _found[k];
    const piece = Decoration.get(index);
    const held = copies.has(index);
    if (!held && !(piece.alpha > 0)) continue;
    if (!inTheWay(piece, px, py, held ? HOLD_PX : 0)) continue;
    picked.add(index);
    // What hangs on that face: the pieces at its sort point.
    for (let j = 0; j < count; j++) {
      if (_isFace[j] !== 0 || Math.abs(_sortY[j] - _sortY[k]) > SAME_SORT_PX) continue;
      const other = _found[j];
      if (copies.has(other) || Decoration.get(other).alpha > 0) picked.add(other);
    }
  }
}

/** The trees whose crown covers the player go in `pickedTrees`. */
function pickTrees(px, py) {
  const count = Grid.overlapCircle(px, py + CROWN_PX * 0.5, CROWN_PX, _near);
  const tree = ArbolJuego.entityType;
  for (let k = 0; k < count; k++) {
    const i = _near[k];
    if (Transform.entityType[i] !== tree) continue;
    const tx = Transform.x[i];
    const ty = Transform.y[i];
    if (ty < py + IN_FRONT_PX || ty - CROWN_PX > py || Math.abs(tx - px) > CROWN_HALF_PX) continue;
    pickedTrees.add(i);
  }
}

function fadeTree(i) {
  const before = [];
  const branches = GameObject.getAttachedDecorationCount(i);
  for (let slot = 0; slot < branches; slot++) {
    const id = GameObject.getAttachedDecorationIndex(i, slot);
    if (id < 0) continue;
    const branch = Decoration.get(id);
    before.push(id, branch.alpha);
    branch.alpha = branch.alpha * TUNE.treeAlpha;
  }
  const sprite = SpriteRenderer.alpha[i];
  if (sprite > 0) SpriteRenderer.setAlpha(i, sprite * TUNE.treeAlpha);
  faded.set(i, { before, sprite });
}

function unfadeTree(i, entry) {
  const before = entry.before;
  for (let k = 0; k < before.length; k += 2) {
    const branch = Decoration.get(before[k]);
    if (branch.active) branch.alpha = before[k + 1];
  }
  if (Transform.active[i] === 1) SpriteRenderer.setAlpha(i, entry.sprite);
}

/** Everything back as it was: no copies, no faded trees. */
export function clearSeeThrough() {
  for (const [index, entry] of copies) release(index, entry);
  copies.clear();
  for (const [i, entry] of faded) unfadeTree(i, entry);
  faded.clear();
  for (const [i, mask] of lifted) if (Transform.active[i] === 1) GameObject.setLayers(i, layersOfMask(mask));
  lifted.clear();
}

/** The manager: one, on logic worker 0. */
export class Transparencia extends GameObject {
  static forceProcessOnLogicWorker = 0;

  onSpawned() {
    this.frame = 0;
    this.mode = SEE_THROUGH.CIRCLE;
  }

  tick() {
    // Every frame for the key; the rest every EVERY frames.
    const p = partida();
    if (Keyboard.isPressed('t') && p >= 0) {
      PartidaState.seeThrough[p] = (PartidaState.seeThrough[p] + 1) % 3;
    }
    const mode = p >= 0 ? PartidaState.seeThrough[p] : SEE_THROUGH.CIRCLE;
    const layer = Layer.get(SEE_THROUGH_LAYER);
    if (mode !== this.mode) {
      clearSeeThrough();
      this.mode = mode;
    }
    if (++this.frame < EVERY) return;
    this.frame = 0;
    const player = playerIndex();
    if (player < 0 || !layer || mode === SEE_THROUGH.NONE) {
      clearSeeThrough();
      if (layer) layer.setUniform('uOn', 0);
      return;
    }
    const px = Transform.x[player];
    const py = Transform.y[player];
    layer.setUniform('uPX', px);
    layer.setUniform('uPY', py - CHEST_PX);
    layer.setUniform('uOn', mode === SEE_THROUGH.CIRCLE ? 1 : 0);
    layer.setUniform('uR', TUNE.holePx);
    layer.setUniform('uMin', TUNE.holeAlpha);

    // Houses: the pieces whose picture covers the player (a little more for those already see-through).
    picked.clear();
    pickPieces(px, py);
    for (const [index, entry] of copies) {
      if (picked.has(index)) continue;
      release(index, entry);
      copies.delete(index);
    }
    for (const index of picked) {
      if (copies.has(index) || copies.size >= MAX_COPIES) continue;
      const piece = Decoration.get(index);
      if (mode === SEE_THROUGH.ALPHA) {
        copies.set(index, { copy: -1, alpha: piece.alpha });
        piece.alpha = piece.alpha * TUNE.wallAlpha;
        continue;
      }
      const copy = copyOf(piece);
      if (copy < 0) break;
      copies.set(index, { copy, alpha: piece.alpha });
      copyIds.add(copy);
      piece.alpha = 0;
    }

    if (mode === SEE_THROUGH.CIRCLE) liftWhoIsInFront(player, px, py);

    // Trees.
    pickedTrees.clear();
    pickTrees(px, py);
    for (const [i, entry] of faded) {
      if (pickedTrees.has(i)) continue;
      unfadeTree(i, entry);
      faded.delete(i);
    }
    for (const i of pickedTrees) if (!faded.has(i)) fadeTree(i);
  }
}
