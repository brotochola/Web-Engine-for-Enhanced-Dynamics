// transparencia.js: what stands in front of the player stops hiding it (facu, 2026-12-18). Key T turns it on and off.
//
//   a house    the walls, roofs and what hangs on them that stand in front of the player and whose picture covers it
//              fade (TUNE.wallAlpha) and come back once they cover it no more.
//   a tree     its branches and trunk fade (TUNE.treeAlpha) while its crown covers the player.
//
// facu tried a soft hole round the player too (the walls copied to a layer of their own with a look shader): it looked
// nice but a layer is drawn whole at its zIndex, out of the y order, so he kept the fade (2026-12-18).
//
// The pieces are found by the decorations' own index (Decoration.queryCircle: world decorations only) and the trees by
// the grid. One manager (Transparencia) does it on logic worker 0, every few frames.

import { TUNE } from './ajustes.js';
import { PartidaState, partida, playerIndex } from './busqueda.js';
import { ArbolJuego } from './targets.js';

const { Decoration, GameObject, Grid, Keyboard, SpriteRenderer, SpriteSheetRegistry, Transform } = WEED;

/** Key T: on (ALPHA) or off (NONE). */
export const SEE_THROUGH = Object.freeze({ ALPHA: 0, NONE: 1 });
export const SEE_THROUGH_NAMES = ['sí', 'no'];

/** The player's chest over its feet: where the pieces are looked for round. */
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
/** Trees: how far to each side of the trunk the crown reaches, and how high over the trunk's foot. */
const CROWN_HALF_PX = 90;
const CROWN_PX = 260;
/** The manager's pace, in frames. */
const EVERY = 3;

const _found = new Uint32Array(4096);
const _sortY = new Float64Array(4096);
const _isFace = new Uint8Array(4096);
const _near = new Int32Array(1024);

/** piece pool index → its alpha before the fade. */
const faded_pieces = new Map();
/** tree entity index → its branches' and sprite's alphas before the fade. */
const faded = new Map();
/** The pieces picked this round. */
const picked = new Set();
const pickedTrees = new Set();

function sortYOf(piece) {
  return piece.y + piece.sortOffsetY;
}

function release(index, alpha) {
  const piece = Decoration.get(index);
  if (piece.active) piece.alpha = alpha;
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

/** Each house piece in front of the player whose picture covers it goes in `picked`, with what hangs on it. */
function pickPieces(px, py) {
  const count = Decoration.queryCircle(px, py - CHEST_PX, LOOK_PX, _found);
  for (let k = 0; k < count; k++) {
    const piece = Decoration.get(_found[k]);
    _sortY[k] = sortYOf(piece);
    _isFace[k] = piece.isFace ? 1 : 0;
  }
  for (let k = 0; k < count; k++) {
    if (_isFace[k] !== 1 || _sortY[k] < py + IN_FRONT_PX) continue;
    const index = _found[k];
    const piece = Decoration.get(index);
    const held = faded_pieces.has(index);
    if (!held && !(piece.alpha > 0)) continue;
    if (!inTheWay(piece, px, py, held ? HOLD_PX : 0)) continue;
    picked.add(index);
    // What hangs on that face: the pieces at its sort point.
    for (let j = 0; j < count; j++) {
      if (_isFace[j] !== 0 || Math.abs(_sortY[j] - _sortY[k]) > SAME_SORT_PX) continue;
      const other = _found[j];
      if (faded_pieces.has(other) || Decoration.get(other).alpha > 0) picked.add(other);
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

/** Everything back as it was: no faded_pieces, no faded trees. */
export function clearSeeThrough() {
  for (const [index, alpha] of faded_pieces) release(index, alpha);
  faded_pieces.clear();
  for (const [i, entry] of faded) unfadeTree(i, entry);
  faded.clear();
}

/** The manager: one, on logic worker 0. */
export class Transparencia extends GameObject {
  static forceProcessOnLogicWorker = 0;

  onSpawned() {
    this.frame = 0;
    this.mode = SEE_THROUGH.ALPHA;
  }

  tick() {
    // Every frame for the key; the rest every EVERY frames.
    const p = partida();
    if (Keyboard.isPressed('t') && p >= 0) {
      PartidaState.seeThrough[p] = (PartidaState.seeThrough[p] + 1) % SEE_THROUGH_NAMES.length;
    }
    const mode = p >= 0 ? PartidaState.seeThrough[p] : SEE_THROUGH.ALPHA;
    if (mode !== this.mode) {
      clearSeeThrough();
      this.mode = mode;
    }
    if (++this.frame < EVERY) return;
    this.frame = 0;
    const player = playerIndex();
    if (player < 0 || mode === SEE_THROUGH.NONE) {
      clearSeeThrough();
      return;
    }
    const px = Transform.x[player];
    const py = Transform.y[player];

    // Houses: the pieces whose picture covers the player (a little more for those already faded).
    picked.clear();
    pickPieces(px, py);
    for (const [index, alpha] of faded_pieces) {
      if (picked.has(index)) continue;
      release(index, alpha);
      faded_pieces.delete(index);
    }
    for (const index of picked) {
      if (faded_pieces.has(index)) continue;
      const piece = Decoration.get(index);
      faded_pieces.set(index, piece.alpha);
      piece.alpha = piece.alpha * TUNE.wallAlpha;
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
