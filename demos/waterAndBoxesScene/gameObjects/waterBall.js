
const {
  GameObject,
  Mouse,
  RigidBody,
  Collider,
  CollisionListener,
  SpriteRenderer,
  ParticleEmitter,
  Transform,
  mixTint,
} = WEED;

const BASE_WATER_TINT = 0x0033ff;
const SPLASH_TINT = 0xbbeeff;
/** Tint scale only — world `physics.maximumLinearSpeed` clamps velocity. */
const WATER_SPEED_REF = 7200;
/** Ignore soft contacts (px/s relative). */
const SPLASH_SPEED_MIN = 350;
/** Relative speed that maps to full splash intensity (px/s). */
const SPLASH_SPEED_FULL = 3500;
/** How much of `_lightGradient`'s radius `_lightGlow` stretches over its whole texture (the engine's compact glow span). */
const GLOW_SPAN = 0.16;

// A splash's two emits. How hard the hit was sets many of their numbers (sizes, lives, spread, speeds), more than a
// preset takes per emit, so each is one config, made once, that a splash writes its numbers into: no garbage a splash.
/** Main droplets: big, bright, a long arc along the hit (dir + spread). */
const SPLASH_DROPS = {
  count: 0,
  x: 0,
  y: 0,
  z: 0,
  texture: '_whiteCircle',
  tint: { min: 0x66aaff, max: 0xffffff },
  alpha: { from: { min: 0.55, max: 1 }, to: 0 },
  scale: { min: 0.55, max: 0 },
  lifespan: { min: 500, max: 0 },
  dirX: 1,
  dirY: 0,
  spread: 0,
  speed: { min: 0, max: 0 },
  gravity: 1980,
  vz: { min: 0, max: 0 },
  despawnOnGroundContact: true,
};
/** Fine mist: a dense cloud every way round the hit. */
const SPLASH_MIST = {
  count: 0,
  x: 0,
  y: 0,
  z: 0,
  texture: '_whiteCircle',
  tint: { min: 0xaaccff, max: 0xffffff },
  alpha: { from: { min: 0.35, max: 0.75 }, to: 0 },
  scale: { min: 0.25, max: 0.85 },
  lifespan: { min: 350, max: 0 },
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 0, max: 0 },
  gravity: 1008,
  vz: { min: 24, max: 0 },
  despawnOnGroundContact: true,
};

class WaterBall extends GameObject {
  static instances = [];
  static serializable = true;
  static components = [RigidBody, Collider, CollisionListener, SpriteRenderer];

  onSpawned(spawnConfig = {}) {
    this.rigidBody.linearDamping = 0.02

    this.spriteRenderer.anchorX = 0.5;
    this.spriteRenderer.anchorY = 0.5;

    // The density blob is the engine's compact glow, not `_lightGradient`: the same falloff, but `_lightGradient`'s
    // visible part is only the inner 16 % of its radius, so at the old scale each drop filled a 2 000 px square of
    // nearly transparent texels (7.8 ms of GPU a frame for 4 000 drops, E-449). `_lightGlow` spreads that same curve
    // over its whole texture, so it is drawn GLOW_SPAN times as wide.
    this.setSprite('_lightGlow');
    this.setLayer('water');
    this.setTint(BASE_WATER_TINT);
    this.setAlpha(0.9);

    // Small collider + larger visual = dense packing with lots of gradient overlap.
    // Physics prevents co-location; the metaball shader merges overlapping gradients
    // into a smooth continuous surface.
    const colliderRadius = 20;
    this.collider.radius = colliderRadius;

    RigidBody.mass[this.index] *= 0.1;
    RigidBody.invMass[this.index] = 1 / (RigidBody.mass[this.index] || 1);

    this.setScale(this.collider.radius * 0.5 * GLOW_SPAN);
    this.setAlpha(0.33)
    this.setTint(BASE_WATER_TINT)
  }

  tick(dtRatio) {
    const speedFactor = Math.min(1, (this.rigidBody.speed) / WATER_SPEED_REF);
    const tint = mixTint(BASE_WATER_TINT, SPLASH_TINT, speedFactor * 0.25);

    // this.setTint(tint);

    // this.setAlpha(0.4 + speedFactor * 0.1);

    if (Mouse.isButton1Down) {
      const dx = this.x - Mouse.x;
      const dy = this.y - Mouse.y;
      const dist2 = dx * dx + dy * dy;
      if (dist2 > 360000) return;
      const force = 3600000 / dist2;
      this.addAcceleration(dx * force, dy * force);
    }
  }

  onCollisionEnter(otherIndex) {
    if (WaterBall.entityType == Transform.entityType[otherIndex]) return;

    const rb = RigidBody;
    const i = this.index;
    const relVx = rb.vx[otherIndex] - rb.vx[i];
    const relVy = rb.vy[otherIndex] - rb.vy[i];
    const impactSpeed = Math.sqrt(relVx * relVx + relVy * relVy); // px/s
    if (impactSpeed < SPLASH_SPEED_MIN) return;

    // Mass-weighted intensity so heavy boxes splash more than light taps.
    const massFactor = Math.min(3, Math.sqrt(Math.max(1, rb.mass[otherIndex]) / 2000));
    const intensity = Math.min(1.4, ((impactSpeed - SPLASH_SPEED_MIN) / (SPLASH_SPEED_FULL - SPLASH_SPEED_MIN)) * massFactor);

    const invImpact = 1 / impactSpeed;
    const dirX = relVx * invImpact;
    const dirY = relVy * invImpact;
    const fanRad = ((55 + intensity * 70) * Math.PI) / 180;
    // Spray speed (px/s) from the impact's: punchy, kept between 360 and 1680.
    const spray = Math.min(1680, Math.max(360, impactSpeed * 0.85));
    const r = this.radius;

    const drops = SPLASH_DROPS;
    drops.count = Math.floor(18 + intensity * 55);
    drops.x = this.x;
    drops.y = this.y;
    drops.z = r * (0.6 + rng() * 0.8);
    drops.scale.max = 1.6 + intensity * 1.4;
    drops.lifespan.max = 1400 + intensity * 1200;
    drops.dirX = dirX;
    drops.dirY = dirY;
    drops.spread = fanRad;
    drops.speed.min = spray * 0.55;
    drops.speed.max = spray;
    drops.vz.min = 60 + intensity * 180;
    drops.vz.max = 180 + intensity * 480;
    ParticleEmitter.emit(drops);

    const mist = SPLASH_MIST;
    mist.count = Math.floor(14 + intensity * 40);
    mist.x = this.x;
    mist.y = this.y;
    mist.z = r * 0.4;
    mist.lifespan.max = 900 + intensity * 600;
    mist.speed.min = spray * 0.25;
    mist.speed.max = spray * 0.75;
    mist.vz.max = 90 + intensity * 240;
    ParticleEmitter.emit(mist);
  }
}

export { WaterBall };
