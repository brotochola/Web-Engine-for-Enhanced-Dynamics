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

import { PartidaState, partida, playerIndex } from './busqueda.js';
import { ArbolJuego } from './targets.js';

const { Decoration, GameObject, Grid, Keyboard, Layer, SpriteRenderer, Transform } = WEED;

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
/** Pieces whose centre is this near the player's chest are looked at; a bigger reach lets them go (no flicker). */
const TAKE_PX = 260;
const LET_GO_PX = 320;
/** A piece in front of the player sorts at least this far below its feet. */
const IN_FRONT_PX = 2;
/** Non-faces (tanks, graffiti, windows) go with the face they share a sort point with. */
const SAME_SORT_PX = 0.75;
/** Trees: how far to each side of the trunk the crown reaches, and how high over the trunk's foot. */
const CROWN_HALF_PX = 90;
const CROWN_PX = 260;
/** A tree in front of the player: what is left of it. */
const TREE_ALPHA = 0.35;
/** ALPHA: what is left of a wall in front of the player. */
const WALL_ALPHA = 0.3;
/** The manager's pace, in frames. */
const EVERY = 3;

const _found = new Uint32Array(4096);
const _sortY = new Float64Array(4096);
const _isFace = new Uint8Array(4096);
const _near = new Int32Array(256);
const _normal = [0, 0, 0];

/** piece pool index → { copy, alpha }: the pieces whose copy is up. */
const copies = new Map();
/** The copies' own pool indices: the index finds them too. */
const copyIds = new Set();
/** tree entity index → its branches' and sprite's alphas before the fade. */
const faded = new Map();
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

/** Each house piece in front of the player within `reach` of its chest goes in `picked`. */
function pickPieces(px, py, reach) {
  const count = Decoration.queryCircle(px, py - CHEST_PX, reach, _found);
  for (let k = 0; k < count; k++) {
    const piece = Decoration.get(_found[k]);
    _sortY[k] = sortYOf(piece);
    _isFace[k] = piece.isFace ? 1 : 0;
  }
  for (let k = 0; k < count; k++) if (copyIds.has(_found[k])) _isFace[k] = 2;
  for (let k = 0; k < count; k++) {
    if (_isFace[k] !== 1 || _sortY[k] < py + IN_FRONT_PX) continue;
    const index = _found[k];
    if (copies.has(index) || Decoration.get(index).alpha > 0) picked.add(index);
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
    branch.alpha = branch.alpha * TREE_ALPHA;
  }
  const sprite = SpriteRenderer.alpha[i];
  if (sprite > 0) SpriteRenderer.setAlpha(i, sprite * TREE_ALPHA);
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

    // Houses: what is up stays while it is within LET_GO_PX and still in front; new pieces come in within TAKE_PX.
    picked.clear();
    pickPieces(px, py, TAKE_PX);
    for (const index of copies.keys()) {
      if (picked.has(index)) continue;
      const piece = Decoration.get(index);
      const dx = piece.x - px;
      const dy = piece.y - (py - CHEST_PX);
      if (piece.active && dx * dx + dy * dy < LET_GO_PX * LET_GO_PX && sortYOf(piece) >= py + IN_FRONT_PX) picked.add(index);
    }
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
        piece.alpha = piece.alpha * WALL_ALPHA;
        continue;
      }
      const copy = copyOf(piece);
      if (copy < 0) break;
      copies.set(index, { copy, alpha: piece.alpha });
      copyIds.add(copy);
      piece.alpha = 0;
    }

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
