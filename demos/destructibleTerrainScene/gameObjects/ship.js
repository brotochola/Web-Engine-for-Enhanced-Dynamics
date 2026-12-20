import { Floor } from '/demos/ballsScene/gameObjects/floor.js';
import { TerrainIsland } from './terrainIsland.js';
import { WorldGrid, RAY_MASK_NO_STATIC, TUNE, SHOT_KIND_GRID, SHOT_KIND_BODY, ISO } from '../worldGrid.js';

const {
  GameObject,
  Keyboard,
  Mouse,
  RigidBody,
  Collider,
  SpriteRenderer,
  Camera,
  Transform,
  Ray,
  ParticleEmitter,
} = WEED;

const HALF_W = 11;
const HALF_H = 14;
export const THRUST_ACCEL = 3100;
const LOOK_AHEAD = 0.02;
const CAM_SMOOTH = 0.12;
const MUZZLE_PAD = Math.sqrt(HALF_W * HALF_W + HALF_H * HALF_H) + 4;

/**
 * The beam: dots strung from the muzzle (x, y) to where it hit (toX, toY). An emit takes the line's end only from its
 * config, so this one config is made once and each shot writes its line and count into it: no garbage a shot.
 */
const LASER_BEAM = {
  flat: true,
  x: 0,
  y: 0,
  toX: 0,
  toY: 0,
  vx: { min: -30, max: 30 },
  vy: { min: -30, max: 30 },
  count: 0,
  texture: '_whiteCircle',
  gravity: -360,
  lifespan: { min: 150, max: 320 },
  scale: { from: { min: 1.0, max: 1.4 }, to: { min: 1.5, max: 2 } },
  tint: { min: 0x1ec8ff, max: 0x6ef0ff },
  alpha: { from: { min: 0.07, max: 0.16 }, to: 0 },
  lightRadius: 32,
  layer: 'fx',
};
/** Where the beam hits: a flat burst of sparks every way, a preset (an emit passes only where it is). */
const LASER_HIT = ParticleEmitter.define({
  flat: true,
  count: { min: 4, max: 8 },
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 120, max: 480 },
  gravity: 540,
  lifespan: { min: 70, max: 160 },
  scale: { min: 1, max: 2.2 },
  texture: '_whiteCircle',
  tint: { min: 0xaaffff, max: 0xffffff },
  alpha: { from: { min: 0.5, max: 0.95 }, to: 0 },
  lightRadius: 141,
  layer: 'fx',
});

export class Ship extends GameObject {
  static serializable = false;
  static instances = [];
  static components = [RigidBody, Collider, SpriteRenderer];
  static forceProcessOnLogicWorker = 0;

  static noHit = { hit: false, distance: Infinity, hitX: 0, hitY: 0, entityIndex: -1 };

  onSpawned(spawnConfig = {}) {
    this._lastFireAt = 0;
    this._laserOn = 0;
    this._benchRemesh = 0;
    this.collider.width = HALF_W * 2;
    this.collider.height = HALF_H * 2;
    this.collider.radius = 0;
    this.collider.friction = 0.4;
    this.collider.restitution = 0.05;
    this.rigidBody.static = 0;
    this.rigidBody.linearDamping = 0.35;
    this.rigidBody.angularDamping = 5;
    this.setFixedRotation(1);

    this.setSprite('_white');
    this.setAnchor(0.5, 0.5);
    this.setTint(0x48bb78);
    this.setAlpha(1);
    const orig = this.spriteRenderer.originalWidth || 8;
    this.setScale((HALF_W * 2) / orig, (HALF_H * 2) / orig);
    this._lastFireAt = 0;
    this._laserOn = 0;
    this._benchRemesh = !!spawnConfig.benchRemesh;
    // The camera follows the ship from its first drawn frame on, looking a little ahead of where it flies: one call,
    // since a follow is a mode the engine keeps and eases every drawn frame.
    Camera.followEntity(this.index, CAM_SMOOTH, LOOK_AHEAD);
  }

  /** World-space thrusters. Planet scenes override this for camera-local flight. */
  _applyThrust() {
    if (Keyboard.w) this.addAcceleration(0, -THRUST_ACCEL);
    if (Keyboard.a) this.addAcceleration(-THRUST_ACCEL * 0.25, 0);
    if (Keyboard.d) this.addAcceleration(THRUST_ACCEL * 0.25, 0);
  }

  tick(dtRatio, _deltaTime, accumulatedTime) {
    this._applyThrust();

    if (this._benchRemesh) this._laserOn = 1;
    if (Keyboard.isPressed('c')) this._laserOn = 1;
    if (Keyboard.isPressed('z') || Keyboard.isPressed('x') || Keyboard.isPressed('v')) this._laserOn = 0;

    const worldH = this.config.worldHeight;
    const worldW = this.config.worldWidth;
    if (this.y > worldH + 160) {
      this.x = worldW * 0.5;
      this.y = Math.max(HALF_H + 8, worldH * 0.72);
      this.vx = 0;
      this.vy = 0;
      this.angularVelocity = 0;
    }

    if (
      this._laserOn &&
      !Mouse.isDebugToolActive &&
      WorldGrid.tuneGet(TUNE.UI_BLOCK) < 0.5 &&
      (this._benchRemesh || Mouse.isButton0Down)
    ) {
      const now = accumulatedTime || 0;
      if (now - this._lastFireAt >= WorldGrid.tuneGet(TUNE.SHOT_COOLDOWN)) {
        this._lastFireAt = now;
        this._tryShoot();
      }
    }
  }

  _benchShootNearest() {
    const cs = WorldGrid.cellSize;
    const cols = WorldGrid.cols;
    const rows = WorldGrid.rows;
    const amount = WorldGrid.amount;
    if (!amount || !(cs > 0)) return false;
    const gx = Math.floor(this.x / cs);
    const gy = Math.floor(this.y / cs);
    let bestHx = 0;
    let bestHy = 0;
    let bestD = Infinity;
    for (let j = 0; j <= 8; j++) {
      for (let i = -6; i <= 6; i++) {
        const x = gx + i;
        const y = gy + j;
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
        if (amount[y * cols + x] < ISO) continue;
        const hx = (x + 0.5) * cs;
        const hy = (y + 0.5) * cs;
        const dx = hx - this.x;
        const dy = hy - this.y;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          bestHx = hx;
          bestHy = hy;
        }
      }
    }
    if (!(bestD < Infinity)) return false;
    this._emitLaser(this.x, this.y, bestHx, bestHy, true);
    WorldGrid.pushHit(SHOT_KIND_GRID, bestHx, bestHy, -1, -1);
    return true;
  }

  _tryShoot() {
    if (this._benchRemesh && this._benchShootNearest()) return;
    const dx = Mouse.x - this.x;
    const dy = Mouse.y - this.y;
    const distSq = dx * dx + dy * dy;
    if (distSq < 1e-12) return;
    const inv = 1 / Math.sqrt(distSq);
    const ux = dx * inv;
    const uy = dy * inv;
    const ox = this.x + ux * MUZZLE_PAD;
    const oy = this.y + uy * MUZZLE_PAD;
    const rayLen = Math.max(this.config.worldWidth, this.config.worldHeight) * 1.5;

    const gridHit = WorldGrid.castRay(ox, oy, ux, uy, rayLen);
    const bodyMax = gridHit.hit ? gridHit.distance : rayLen;
    const bodyHit = bodyMax > 1e-6
      ? Ray.castWithInfo(
        ox, oy, ox + ux * bodyMax, oy + uy * bodyMax, bodyMax, RAY_MASK_NO_STATIC, null, this.index
      )
      : Ship.noHit;
    const useGrid = gridHit.hit && (!bodyHit.hit || gridHit.distance <= bodyHit.distance);
    const useBody = bodyHit.hit && !useGrid;
    const hx = useGrid ? gridHit.x : useBody ? bodyHit.hitX : ox + ux * rayLen;
    const hy = useGrid ? gridHit.y : useBody ? bodyHit.hitY : oy + uy * rayLen;

    this._emitLaser(ox, oy, hx, hy, useGrid || useBody);
    if (useGrid) {
      WorldGrid.pushHit(SHOT_KIND_GRID, hx, hy, -1, -1);
      return;
    }
    if (!useBody) return;

    const type = Transform.entityType ? Transform.entityType[bodyHit.entityIndex] : -1;
    if (type === Floor.entityType || type !== TerrainIsland.entityType) return;
    WorldGrid.pushHit(
      SHOT_KIND_BODY,
      bodyHit.hitX,
      bodyHit.hitY,
      bodyHit.entityIndex,
      bodyHit.fixtureIndex == null ? -1 : bodyHit.fixtureIndex,
    );
  }

  _emitLaser(ox, oy, hx, hy, didHit) {
    const beamDist = Math.sqrt((hx - ox) * (hx - ox) + (hy - oy) * (hy - oy));
    const numberOfParticles = beamDist > 150 ? 150 : beamDist / 10;

    LASER_BEAM.x = ox;
    LASER_BEAM.y = oy;
    LASER_BEAM.toX = hx;
    LASER_BEAM.toY = hy;
    LASER_BEAM.count = numberOfParticles;
    ParticleEmitter.emit(LASER_BEAM);
    if (!didHit) return;
    ParticleEmitter.emitPreset(LASER_HIT, hx, hy);
  }
}
