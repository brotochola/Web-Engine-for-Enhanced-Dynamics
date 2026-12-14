import { PLANT_GRAVITY_Y, readTune } from './proceduralTree.js';
import { LAYER_BRANCH, LAYER_GROUND, LEAF_SIDES } from '../components/treeComponent.js';
import { DeadBranch } from './deadBranch.js';

const {
  GameObject,
  SpriteRenderer,
  RigidBody,
  Collider,
  Decoration,
  Transform,
  Joint,
} = WEED;

export const SEASON_SPRING = 0;
export const SEASON_SUMMER = 1;
export const SEASON_AUTUMN = 2;
export const SEASON_WINTER = 3;

const WHITE_PX = 8;
const CHILD_SLOTS = 5;
const LEAF_SLOTS = 8;
const LENGTH_SPEED = 40;
const BRANCH_GROUP = -1;
const SHOOT_GREEN = 0x7cb342;
const DEAD_WOOD = 0x4a4036;
const SETTLE_MS = 150;
const DEAD_HANG_MS = 4000;

function autumnTint(t) {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  const g = (255 + (0x5a - 255) * u) | 0;
  const b = (255 * (1 - u)) | 0;
  return (255 << 16) | (g << 8) | b;
}

export class Branch extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned(cfg = {}) {
    this._generation = cfg.generation | 0;
    this._parentIndex = cfg.parentIndex == null ? -1 : cfg.parentIndex | 0;
    this._treeIndex = cfg.treeIndex | 0;
    this._localAngle = cfg.localAngle || 0;
    this._birthParentLength = cfg.birthParentLength || 0;
    this._regionMask = 0;
    this._childCount = 0;
    this._leafCount = 0;
    this._shed = 0;
    this._placedLength = -1;
    this._placedSx = -1;
    this._drawnSx = -1;
    this._drawnSy = -1;
    this._jointIdx = -1;
    this._flexBand = 0;
    this._dampApplied = -1;
    this._detached = 0;
    this._dead = 0;
    this._frozen = 0;
    this._deathRoot = 0;
    this._deadMs = 0;
    this._converting = 0;
    this._bornYear = 0;
    this._ageChecked = -1;
    this._settleMs = SETTLE_MS;
    this._colLength = -1;
    this._colWidth = -1;
    this._tintApplied = -1;

    const tree = GameObject.get(this._treeIndex);
    const gene = tree && tree.treeComponent;
    if (tree) this._bornYear = tree._yearIndex | 0;
    const decay = 1 + this._generation * (gene ? gene.lengthDecay : 0.5);
    const lengthScale = gene ? gene.segmentLength : 180;
    const widthScale = gene ? gene.segmentWidth : 22;
    this._maxKids = Math.min(CHILD_SLOTS, Math.max(1, gene ? gene.maxChildren | 0 : 3));
    this._length = 4;
    this._width = 2;
    this._maxLength = lengthScale / decay;
    this._maxWidth = widthScale / decay;

    if (!this._childIndices) {
      this._childIndices = [-1, -1, -1, -1, -1];
      this._leafIds = [-1, -1, -1, -1, -1, -1, -1, -1];
      this._leafAlong = [0, 0, 0, 0, 0, 0, 0, 0];
      this._leafSide = [0, 0, 0, 0, 0, 0, 0, 0];
      this._leafTarget = [0, 0, 0, 0, 0, 0, 0, 0];
    } else {
      for (let i = 0; i < CHILD_SLOTS; i++) this._childIndices[i] = -1;
      for (let i = 0; i < LEAF_SLOTS; i++) this._leafIds[i] = -1;
    }

    this.rigidBody.static = 0;
    this.collider.friction = 0.65;
    this.collider.restitution = 0;
    this.collider.collisionLayer = LAYER_BRANCH;
    this.collider.collisionMask = 1 << LAYER_GROUND;
    this.collider.collisionGroupIndex = BRANCH_GROUP;
    this._applyDamping(readTune('damp'));

    this.setSprite('_white');
    this.setAnchor(0.5, 1);
    this.setTint(SHOOT_GREEN);
    this._tintApplied = SHOOT_GREEN;
    this.setAlpha(1);
    this._paint();

    let worldAngle = this._localAngle;
    if (this._parentIndex >= 0 && Transform.active[this._parentIndex]) {
      const parent = GameObject.get(this._parentIndex);
      if (parent) worldAngle += parent.rotation;
    }
    this.rotation = worldAngle;
    this._aim = worldAngle;
    this.vx = 0;
    this.vy = 0;
    this.angularVelocity = 0;
    this._attachJoint();
    if (tree && gene) this._sproutLeaves(gene);
  }

  onDespawned() {
    if (this._jointIdx >= 0) {
      Joint.remove(this._jointIdx);
      this._jointIdx = -1;
    }
    const kids = this._childIndices;
    if (!kids) return;
    for (let i = 0; i < CHILD_SLOTS; i++) {
      const id = kids[i];
      kids[i] = -1;
      if (id < 0 || !Transform.active[id]) continue;
      const child = GameObject.get(id);
      if (!child) continue;
      if (child._frozen) {
        this._releaseFrozen(child);
        continue;
      }
      child.despawn();
    }
  }

  tick(dtRatio, deltaTime) {
    const tree = GameObject.get(this._treeIndex);
    if (!tree || tree.season == null) return;

    const gene = tree.treeComponent;
    const season = tree.season | 0;
    if (this._dead) {
      this._deadMs += deltaTime * (tree.timeScale || 1);
      this._paint();
      if (this._flexBand !== 5) {
        this._flexBand = 5;
        this._setHinge(1.8);
      }
      if (this._deathRoot && this._deadMs >= DEAD_HANG_MS) this._toDead(tree);
      return;
    }

    const dtSec = deltaTime * 0.001 * (tree.timeScale || 1);
    this._grow(dtSec, season, gene, tree);
    if (this._frozen) {
      this._paint();
      if (season === SEASON_WINTER || tree.shedPending) {
        if (!this._shed) {
          this._shed = 1;
          this._shedLeaves(tree);
        }
      } else if (this._shed) {
        this._shed = 0;
      }
      if (season === SEASON_SPRING) this._maybeChild(dtSec, tree, gene);
      const sides = (gene.leafLayout | 0) === LEAF_SIDES;
      if (season === SEASON_SPRING || season === SEASON_SUMMER) {
        if (sides) this._maybeSideLeaves(gene);
        else if (this._childCount === 0) this._maybeLeaf(dtSec, season, tree, gene);
      }
      this._updateLeaves(tree, gene);
      return;
    }

    this._maybeDie(tree, gene, season);
    if (this._dead) return;

    if (this._settleMs > 0) {
      this._settleMs -= deltaTime;
      this._applyDamping(8);
    } else {
      this._applyDamping(readTune('damp'));
    }
    this._paint();
    this._applyWind(tree);
    this._holdUp(gene);

    if (season === SEASON_WINTER || tree.shedPending) {
      if (!this._shed) {
        this._shed = 1;
        this._shedLeaves(tree);
      }
    } else if (this._shed) {
      this._shed = 0;
    }

    const sides = (gene.leafLayout | 0) === LEAF_SIDES;
    const young = this._maxWidth > 1 && this._width / this._maxWidth < 0.55;
    if (season === SEASON_SPRING) this._maybeChild(dtSec, tree, gene);
    if (!sides && this._childCount > 0 && !young) {
      if (this._leafCount > 0) this._discardLeaves();
    } else if (season === SEASON_SPRING || season === SEASON_SUMMER) {
      if (sides) this._maybeSideLeaves(gene);
      else this._maybeLeaf(dtSec, season, tree, gene);
    }
    this._updateLeaves(tree, gene);
    if (this._settleMs > 0) {
      this.vx = 0;
      this.vy = 0;
      this.angularVelocity = 0;
    }
  }

  _maybeDie(tree, gene, season) {
    if (this._dead || this._frozen) return;
    if (this._generation < (gene.dieFromGeneration | 0)) return;
    const chance = gene.dieChance;
    if (chance <= 0 || season !== SEASON_SPRING) return;
    const year = tree._yearIndex | 0;
    if (year === this._ageChecked) return;
    this._ageChecked = year;
    if (tree.rand() < chance) this._killTree(tree, false);
  }

  _killTree(tree, fromParent) {
    if (this._dead || this._frozen) return;
    this._dead = 1;
    this._deathRoot = fromParent ? 0 : 1;
    this._deadMs = 0;
    this._shedLeaves(tree);
    const kids = this._childIndices;
    if (!kids) return;
    for (let i = 0; i < CHILD_SLOTS; i++) {
      const id = kids[i];
      if (id < 0 || !Transform.active[id]) continue;
      const child = GameObject.get(id);
      if (child && child._killTree) child._killTree(tree, true);
    }
  }

  _toDead(tree) {
    if (this._converting) return;
    this._converting = 1;
    this._detached = 1;
    this._shedLeaves(tree);
    if (this._jointIdx >= 0) {
      Joint.remove(this._jointIdx);
      this._jointIdx = -1;
    }
    const kids = this._childIndices;
    if (kids) {
      for (let i = 0; i < CHILD_SLOTS; i++) {
        const id = kids[i];
        kids[i] = -1;
        if (id < 0 || !Transform.active[id]) continue;
        const child = GameObject.get(id);
        if (!child) continue;
        if (child._frozen) {
          this._releaseFrozen(child);
          continue;
        }
        if (child._toDead) child._toDead(tree);
      }
    }
    DeadBranch.spawn({
      x: this.x,
      y: this.y,
      rotation: this.rotation,
      length: this._length,
      width: this._width,
      vx: this.vx,
      vy: this.vy,
      ang: this.angularVelocity,
    });
    this.despawn();
  }

  _releaseFrozen(child) {
    if (child._jointIdx >= 0) {
      Joint.remove(child._jointIdx);
      child._jointIdx = -1;
    }
    child._parentIndex = -1;
  }

  _freeze() {
    if (this._frozen) return;
    this._frozen = 1;
    this._width = this._maxWidth;
    this.vx = 0;
    this.vy = 0;
    this.angularVelocity = 0;
    RigidBody.ax[this.index] = 0;
    RigidBody.ay[this.index] = 0;
    RigidBody.angularAccel[this.index] = 0;
    this.rigidBody.static = 1;
  }

  _attachJoint() {
    const tree = GameObject.get(this._treeIndex);
    const flexDeg = tree && tree.treeComponent ? tree.treeComponent.flexDeg : 28;
    const flex = ((flexDeg > 0 ? flexDeg : 28) * Math.PI) / 180;
    const parent = this._parentIndex < 0 ? this._treeIndex : this._parentIndex;
    const along = this._parentIndex < 0 ? 0 : this._birthParentLength;
    const idx = Joint.addRevolute({
      entityA: parent,
      entityB: this.index,
      localAnchorAX: 0,
      localAnchorAY: -along,
      localAnchorBX: 0,
      localAnchorBY: 0,
      enableLimit: true,
      lowerAngle: -flex,
      upperAngle: flex,
    });
    this._jointIdx = idx;
    this._flexBand = 0;
  }

  _setHinge(flex) {
    if (this._jointIdx < 0) return;
    Joint.update(this._jointIdx, {
      enableLimit: true,
      lowerAngle: -flex,
      upperAngle: flex,
    });
  }

  _applyDamping(damp) {
    if (damp === this._dampApplied) return;
    this._dampApplied = damp;
    this.rigidBody.linearDamping = damp * 0.5;
    this.rigidBody.angularDamping = damp;
  }

  _skeletonAim() {
    let parentAim = 0;
    if (this._parentIndex >= 0 && Transform.active[this._parentIndex]) {
      const parent = GameObject.get(this._parentIndex);
      if (parent && parent._aim != null) parentAim = parent._aim;
    }
    return parentAim + this._localAngle;
  }

  _holdUp(gene) {
    const upright = gene && gene.upright > 0 ? gene.upright : 0;
    const hold = upright > 1 ? 1 : upright;
    if (hold <= 0) return;
    // Gravity is a force at the center of mass. A torque never cancels it,
    // and each child still loads the branch it hangs from.
    this.addAcceleration(0, -PLANT_GRAVITY_Y * hold);

    const thick = this._maxWidth > 1 ? this._width / this._maxWidth : 0;
    const thin = thick >= 1 ? 0 : thick <= 0 ? 1 : 1 - thick;
    if (thin <= 0) return;

    const grown = this._skeletonAim();
    this._aim = grown;
    const aim = grown * (1 - hold * thin);
    let err = this.rotation - aim;
    const pi = Math.PI;
    if (err > pi) err -= pi * 2;
    else if (err < -pi) err += pi * 2;

    const k = 18 * hold * (0.4 + 0.6 * thin);
    const damp = 6;
    let alpha = -k * err - damp * this.angularVelocity;
    const cap = 10 * hold;
    if (alpha > cap) alpha = cap;
    else if (alpha < -cap) alpha = -cap;
    RigidBody.angularAccel[this.index] = alpha;
  }

  _applyWind(tree) {
    const thick = this._maxWidth > 1 ? this._width / this._maxWidth : 0;
    const thin = thick >= 1 ? 0 : 1 - thick;
    if (thin < 0.02 || this._leafCount <= 0 || !tree.windX) return;
    const mass = RigidBody.mass[this.index];
    const m = mass > 0 ? mass : 1;
    this.addAcceleration((tree.windX * this._leafCount * thin) / m, 0);
  }

  _grow(dtSec, season, gene, tree) {
    const decay = 1 + this._generation * gene.lengthDecay;
    this._maxLength = gene.segmentLength / decay;
    this._maxWidth = gene.segmentWidth / decay;
    if (this._frozen) return;

    const yearMs = Math.max(4000, readTune('yearSec') * 1000);
    const age = tree.yearTime / yearMs - this._bornYear;
    const pace = gene.growth > 0.05 ? gene.growth : 0.05;
    const fillYears = 2.4 / pace;
    let u = age / fillYears;
    if (u < 0) u = 0;
    else if (u > 1) u = 1;
    const eased = 1 - (1 - u) * (1 - u) * (1 - u);
    const startW = this._maxWidth * 0.12;
    this._width = startW + (this._maxWidth - startW) * eased;
    if (u >= 1) {
      this._freeze();
      return;
    }

    let rate = gene.growth;
    if (season === SEASON_SUMMER) rate *= 0.35;
    else if (season === SEASON_AUTUMN) rate *= gene.matureGrowth;
    else if (season !== SEASON_SPRING) rate = 0;
    if (rate <= 0 || this._length >= this._maxLength) return;
    this._length += LENGTH_SPEED * rate * dtSec;
    if (this._length > this._maxLength) this._length = this._maxLength;
  }

  _paint() {
    const sx = this._width / WHITE_PX;
    const sy = this._length / WHITE_PX;
    if (sx !== this._drawnSx || sy !== this._drawnSy) {
      this._drawnSx = sx;
      this._drawnSy = sy;
      this.setScale(sx, sy);
    }
    const wood = this._woodTint();
    if (wood !== this._tintApplied) {
      this._tintApplied = wood;
      this.setTint(wood);
    }
    this._syncCollider();
  }

  _woodTint() {
    if (this._dead) return DEAD_WOOD;
    const u = this._maxWidth > 0 ? this._width / this._maxWidth : 1;
    const t = u < 0 ? 0 : u > 1 ? 1 : u;
    const r = (0x7c + (0x6b - 0x7c) * t) | 0;
    const g = (0xb3 + (0x44 - 0xb3) * t) | 0;
    const b = (0x42 + (0x23 - 0x42) * t) | 0;
    return (r << 16) | (g << 8) | b;
  }

  _syncCollider() {
    if (
      this._colLength >= 0 &&
      Math.abs(this._length - this._colLength) < 4 &&
      Math.abs(this._width - this._colWidth) < 1.5
    ) {
      return;
    }
    this._colLength = this._length;
    this._colWidth = this._width;
    this.collider.width = Math.max(1, this._width);
    this.collider.height = Math.max(1, this._length);
    this.collider.offsetY = -this._length * 0.5;
    this.angularVelocity = 0;
  }

  _sproutLeaves(gene) {
    const sides = (gene.leafLayout | 0) === LEAF_SIDES;
    for (let n = 0; n < 2; n++) {
      const side = n === 0 ? -1 : 1;
      if (sides) this._addLeaf(side, 0.42 + n * 0.28, side * 1.15, gene.leafScale, true);
      else this._addLeaf(side * 4, 0.72 + n * 0.16, side * 0.55, gene.leafScale, false);
    }
  }

  _maybeChild(dtSec, tree, gene) {
    const maxGen = gene.maxGeneration | 0;
    const maxKids = Math.min(CHILD_SLOTS, Math.max(1, gene.maxChildren | 0));
    this._maxKids = maxKids;
    if (this._generation >= maxGen) return;
    if (this._childCount >= maxKids) return;
    if (this._length < this._maxLength * 0.35) return;
    const age = (tree._yearIndex | 0) - this._bornYear;
    const ageFactor = this._frozen ? 1 : Math.max(0.15, 1 - age * 0.12);
    if (tree.rand() > 0.4 * dtSec * ageFactor) return;

    const slot = this._openChildSlot(tree, gene, maxKids);
    if (!slot) return;

    const dist = this._length;
    const c = Transform.rotC[this.index];
    const s = Transform.rotS[this.index];
    const child = Branch.spawn({
      x: this.x + s * dist,
      y: this.y - c * dist,
      generation: this._generation + 1,
      parentIndex: this.index,
      treeIndex: this._treeIndex,
      localAngle: slot.angle,
      birthParentLength: this._length,
    });
    if (!child) return;

    this._regionMask |= 1 << slot.which;
    this._childIndices[this._childCount++] = child.index;
  }

  _openChildSlot(tree, gene, maxKids) {
    const open = maxKids - this._childCount;
    if (open <= 0) return null;
    if (maxKids <= 1) {
      const spread = (gene.spreadDeg * Math.PI) / 180;
      return { which: 0, angle: (tree.rand() - 0.5) * spread * 0.45 };
    }
    const pick = (tree.rand() * open) | 0;
    let seen = 0;
    let which = 0;
    for (let i = 0; i < maxKids; i++) {
      if (this._regionMask & (1 << i)) continue;
      if (seen === pick) {
        which = i;
        break;
      }
      seen++;
    }
    const spread = (gene.spreadDeg * Math.PI) / 180;
    const span = spread / maxKids;
    return {
      which,
      angle: which * span + tree.rand() * span - spread * 0.5,
    };
  }

  _maybeSideLeaves(gene) {
    const cap = Math.min(2, gene.leavesPerSegment | 0);
    if (cap <= 0 || this._leafCount >= cap) return;
    if (this._length < this._maxLength * 0.35) return;
    for (let n = this._leafCount; n < cap; n++) {
      const side = n === 0 ? -1 : 1;
      this._addLeaf(side, 0.62, side * 1.15, gene.leafScale, true);
    }
  }

  _maybeLeaf(dtSec, season, tree, gene) {
    if (this._childCount > 0) return;
    const maxGen = gene.maxGeneration | 0;
    if (this._generation < maxGen && season === SEASON_SPRING) return;
    const cap = Math.min(LEAF_SLOTS, Math.max(0, gene.leavesPerSegment | 0));
    if (cap <= 0 || this._leafCount >= cap) return;
    if (this._length < this._maxLength * 0.3) return;
    if (tree.rand() > 0.9 * dtSec) return;

    const along = 0.55 + tree.rand() * 0.4;
    const side = (tree.rand() * 2 - 1) * this._width * 0.9;
    this._addLeaf(side, along, (tree.rand() - 0.5) * 1.6, gene.leafScale, false);
  }

  _leafScaleFor(full) {
    const grown = this._maxLength > 0 ? this._length / this._maxLength : 1;
    let u = grown;
    if (u < 0) u = 0;
    else if (u > 1) u = 1;
    return full * (0.22 + 0.78 * u);
  }

  // The branch is the white square stretched to its width and length (_paint's setScale), and an attached decoration
  // is drawn with its parent's scale, its place and its picture alike. A leaf's place and size are meant in px, so they
  // are divided by the branch's stretch: across (_drawnSx) and along (_drawnSy). Along the branch that makes the place
  // a constant, -WHITE_PX · along, which the stretch turns into -length · along as the branch grows.
  _addLeaf(side, along, rotation, leafScale, lateral) {
    const full = (lateral ? 0.07 : 0.055) * leafScale;
    const scale = this._leafScaleFor(full);
    const localX = lateral ? side * (this._width * 0.5 + 6) : side;
    const id = this.addDecoration(
      'leaf',
      localX / this._drawnSx,
      -WHITE_PX * along,
      scale / this._drawnSx,
      scale / this._drawnSy,
      8,
      {
        sway: true,
        swayAmplitude: 0.16 + Math.abs(rotation) * 0.05,
        swayFrequency: 0.85 + (this._leafCount + 1) * 0.15,
        rotation,
        anchorX: 0.5,
        anchorY: 1,
        tint: 0xffffff,
      },
    );
    if (id < 0) return;
    const slot = this._leafCount++;
    this._leafIds[slot] = id;
    this._leafAlong[slot] = along;
    this._leafSide[slot] = lateral ? side : localX;
    this._leafTarget[slot] = full;
    this._placedLength = -1;
  }

  _updateLeaves(tree, gene) {
    if (this._leafCount === 0) return;

    const season = tree.season | 0;
    const tint = season === SEASON_AUTUMN
      ? autumnTint(tree.seasonT)
      : this._width / this._maxWidth < 0.55
        ? 0x9fe06a
        : 0xffffff;
    // A leaf's place and size are divided by the branch's stretch (see _addLeaf): they change when it does.
    const sx = this._drawnSx;
    const sy = this._drawnSy;
    const move = this._placedLength !== this._length || this._placedSx !== sx;
    if (move) {
      this._placedLength = this._length;
      this._placedSx = sx;
    }

    const sides = gene && (gene.leafLayout | 0) === LEAF_SIDES;
    for (let i = 0; i < this._leafCount; i++) {
      const deco = Decoration.get(this._leafIds[i]);
      if (!deco || !deco.active) continue;
      if (move || sides) {
        const px = sides
          ? this._leafSide[i] * (this._width * 0.5 + 6)
          : this._leafSide[i];
        deco.localX = px / sx;
        deco.localY = -WHITE_PX * this._leafAlong[i];
      }
      const size = this._leafScaleFor(this._leafTarget[i]);
      // Compared as the float columns hold them, or every leaf is written every frame.
      const across = Math.fround(size / sx);
      const along = Math.fround(size / sy);
      if (across !== deco.scaleX || along !== deco.scaleY) {
        deco.scaleX = across;
        deco.scaleY = along;
      }
      if (deco.tint !== tint) deco.tint = tint;
    }
  }

  _discardLeaves() {
    for (let i = 0; i < this._leafCount; i++) {
      const id = this._leafIds[i];
      this._leafIds[i] = -1;
      if (id >= 0) Decoration.despawn(id);
    }
    this._leafCount = 0;
    this._placedLength = -1;
  }

  _shedLeaves(tree) {
    const pc = Transform.rotC[this.index];
    const ps = Transform.rotS[this.index];
    for (let i = 0; i < this._leafCount; i++) {
      const id = this._leafIds[i];
      this._leafIds[i] = -1;
      if (id < 0) continue;
      const deco = Decoration.get(id);
      if (!deco || !deco.active) continue;

      // Back to px: the leaf's place and size were divided by the branch's stretch (see _addLeaf).
      const lx = deco.localX * this._drawnSx;
      const ly = deco.localY * this._drawnSy;
      const falling = {
        x: this.x + pc * lx - ps * ly,
        y: this.y + ps * lx + pc * ly,
        scale: deco.scaleX * this._drawnSx,
        tint: deco.tint,
        swayAmplitude: deco.swayAmplitude,
        swayFrequency: deco.swayFrequency,
      };
      Decoration.despawn(id);
      tree.dropLeaf(falling);
    }
    this._leafCount = 0;
    this._placedLength = -1;
  }
}
