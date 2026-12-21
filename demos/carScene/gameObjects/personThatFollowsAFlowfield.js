import { PersonComponent } from '/demos/predatorScene/components/personComponent.js';
import { PersonAnimationFSM } from '/demos/predatorScene/fsm/personAnimationFsm.js';
import { LootableComponent } from '/demos/predatorScene/components/lootableComponent.js';
import { CarComponent } from '../components/carComponent.js';
const { ParticleEmitter, Decal, SoundManager } = WEED;

const { rng, GameObject, RigidBody, Collider, CollisionListener, DirectionalSprite, NavGrid, Transform, Time } = WEED;

/** The flowfield's direction, filled by NavGrid.sampleStaticFlowfield: [0] x, [1] y. */
const _nav = new Float64Array(2);

// The blood: presets, compiled once, so an emit passes only where it is, how much and which way, and makes no garbage.
/**
 * A car's hit: blood thrown along the car's velocity. The emit's direction is that velocity in px/s, not a unit one, and
 * a particle leaves at the direction times its speed: so the speed is the share of the car's velocity the blood leaves
 * with, 35 to 90 %.
 */
const BLOOD_FROM_A_HIT = ParticleEmitter.define({
  texture: 'blood',
  z: 10,
  spread: 0.45,
  speed: { min: 0.35, max: 0.9 },
  vz: { min: 0, max: 240 },
  lifespan: 2000,
  gravity: 540,
  scale: { min: 0.1, max: 0.2 },
  alpha: { min: 0.4, max: 0.9 },
  tint: { min: 0xaaaaaa, max: 0xffffff },
  stayOnTheFloor: true,
});
/** A death: blood every way. */
const BLOOD_OF_A_DEATH = ParticleEmitter.define({
  texture: 'blood',
  z: 10,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 42, max: 120 },
  vz: { min: 0, max: 240 },
  lifespan: 2000,
  gravity: 540,
  scale: { min: 0.1, max: 0.2 },
  alpha: { min: 0.4, max: 0.9 },
  tint: { min: 0xaaaaaa, max: 0xffffff },
  stayOnTheFloor: true,
});

export class PersonThatFollowsAFlowfield extends GameObject {
  static deriveSpeed = true;
  static tickInterval = 4;

  static components = [
    RigidBody,
    Collider,
    CollisionListener,
    DirectionalSprite,
    PersonAnimationFSM,
    PersonComponent,
    LootableComponent,
  ];

  static defaultFriction = 2; // match MySoldier.linearDamping

  static punchRangeSq = 30 ** 2;
  static punchDamage = 0.3;
  static muzzleDistancePx = 30;
  static muzzleHeightPx = 30;

  static minSquaredDistanceToGroup = 140 ** 2;
  static groupingForce = 0;
  /**
   * The most the neighbours closer than separationRadius push a person away, all of them together: px/s², twice the
   * field's pull (flowFollowStrength), so a person makes room but keeps to the sidewalk. Uncapped (60 000 / distance
   * for each neighbour) a painted crowd threw people at 2 000 px/s, against the field and off the sidewalks, where the
   * field has no direction and they stood for good.
   */
  static separationAccel = 600;
  static separationRadius = 30;
  static separationRadiusSq = this.separationRadius * this.separationRadius;
  static resistance = 0.5;
  static flowfieldName = 'sidewalks';
  /** Match MySoldier.followDestinationStrength */
  static flowFollowStrength = 300;
  /** Match MySoldier.chaseStrength — used for car avoid 1/r */
  static avoidChaseStrength = 24500;
  static peopleSpritesheets = ['civil1', 'civil2', 'civil3'];

  /**
   * The field's handle, not its name every tick. A handle is this thread's: each logic worker's copy of the person asks
   * for it when it is made (a plain field set in onSpawned would be the spawning worker's alone).
   */
  flowfield = NavGrid.getStaticFlowfieldHandle(PersonThatFollowsAFlowfield.flowfieldName);

  onSpawned(spawnConfig = {}) {
    const spritesheets = this.constructor.peopleSpritesheets;
    const randomSheet = spritesheets[Math.floor(rng() * spritesheets.length)];
    this.setSpritesheet(randomSheet);
    this.setAnimation('idle');

    super.onSpawned(spawnConfig);

    this.rigidBody.linearDamping = PersonThatFollowsAFlowfield.defaultFriction;
    this.setFixedRotation(1);

    this.collider.radius = 10;
    this.collider.visualRange = 350;

    this.spriteRenderer.anchorX = 0.5;
    this.spriteRenderer.anchorY = 0.98;
    this.spriteRenderer.animationSpeed = 0.15;

    const scale = 0.7 + rng() * 0.2;
    this.setScale(scale, scale);
    this.collider.radius = 10 * scale;

    this.lootableComponent.health = 1;
    this.lootableComponent.dropMoney = 0;

    // Facing south; PersonAnimationFSM's walk follows the velocity.
    this.directionalSprite.turnMargin = 0;
    this.directionalSprite.facing = Math.PI / 2;
    PersonComponent.dead[this.index] = 0;
    PersonComponent.lastShotTime[this.index] = 0;
    PersonComponent.aimingAccuracy[this.index] =
      spawnConfig.aimingAccuracy ?? 0.8;

    this.addShadowDecoration();
  }

  addShadowDecoration() {
    this.addDecoration('_whiteCircle_64x64', 0, 0, 0.33, 0.16, -1, {
      anchorX: 0.5,
      anchorY: 0.5,
      alpha: 0.25,
      offsetY: 0,
      tint: 0x000000,
    });
  }

  onCollisionEnter(other) {
    this._hitByCar(other, true);
  }

  onCollisionStay(other) {
    this._hitByCar(other, false);
  }

  // Contact is read after the solver. A heavy car already matches the person's
  // velocity, so relative speed looks tiny and the old 180 gate dropped the hit.
  _hitByCar(other, firstContact) {
    if (PersonComponent.dead[this.index] === 1) return;
    if (!CarComponent.active || !CarComponent.active[other]) return;

    const carVx = RigidBody.vx[other];
    const carVy = RigidBody.vy[other];
    const carSpeedSq = carVx * carVx + carVy * carVy;
    if (carSpeedSq < 40 * 40) return;

    // PersonComponent.lastShotTime is on the scene's clock (Time.simNowMs), as Predator's guns stamp it.
    const now = Time.simNowMs;
    const i = this.index;
    if (!firstContact && now - PersonComponent.lastShotTime[i] < 200) return;
    PersonComponent.lastShotTime[i] = now;

    // max + 0.375*min, ~3% of hypot. No sqrt.
    const adx = carVx < 0 ? -carVx : carVx;
    const ady = carVy < 0 ? -carVy : carVy;
    const carSpeed = adx > ady ? adx + ady * 0.375 : ady + adx * 0.375;
    // health is 1. ~40 px/s chips, ~500 px/s kills on the bumper.
    const damage = carSpeed * (firstContact ? 0.002 : 0.0008);
    LootableComponent.health[i] -= damage;

    if (firstContact) this.addVelocity(carVx * 0.35, carVy * 0.35);

    // z 0: the preset's 10 px above the floor.
    ParticleEmitter.emitPreset(BLOOD_FROM_A_HIT, this.x, this.y, 0, Math.max(3, Math.floor(damage * 28)), carVx, carVy);
  }

  die() {
    if (PersonComponent.dead[this.index] === 1) return;

    this.rigidBody.linearDamping = 0.9;
    PersonComponent.dead[this.index] = 1;

    SoundManager.play('dolor', this.x, this.y);

    ParticleEmitter.emitPreset(BLOOD_OF_A_DEATH, this.x, this.y, 0, Math.floor(10 + rng() * 5));

    this.personAnimationFSM.forceChangeState(PersonAnimationFSM.states.DYING);
  }

  onDeathAnimationComplete() {
    // The body left on the floor: the last frame of the walker's own sheet's hurt animation.
    Decal.stamp({
      spritesheet: this.getSpritesheetName(),
      animation: 'hurt',
      frame: -1,
      x: this.x,
      y: this.y - 8,
      scaleX: this.spriteRenderer.scaleX,
      scaleY: this.spriteRenderer.scaleY,
      tint: this.spriteRenderer.baseTint,
      alpha: 1,
    });

    this.despawn();
  }

  avoidCars() {
    const myX = this.x;
    const myY = this.y;
    const lookAheadSec = 0.25;

    const neighborCount = this.neighborCount;
    for (let n = 0; n < neighborCount; n++) {
      const neighborIndex = this.getNeighbor(n);
      if (!CarComponent.active || !CarComponent.active[neighborIndex]) continue;

      const carX =
        Transform.x[neighborIndex] + RigidBody.vx[neighborIndex] * lookAheadSec;
      const carY =
        Transform.y[neighborIndex] + RigidBody.vy[neighborIndex] * lookAheadSec;
      const speed = RigidBody.speed[neighborIndex];
      const dx = myX - carX;
      const dy = myY - carY;
      const dist2 = dx * dx + dy * dy;
      if (!(dist2 > 1)) continue;

      // 1/r push — same order as MySoldier.chaseStrength, scaled by car speed
      const avoidStrength =
        PersonThatFollowsAFlowfield.avoidChaseStrength *
        (0.25 + Math.min(1, speed / 600));
      this.addAcceleration((dx / dist2) * avoidStrength, (dy / dist2) * avoidStrength);
    }
  }

  tick(dtRatio) {
    const isDead = PersonComponent.dead[this.index] === 1;

    if (!isDead && LootableComponent.health[this.index] <= 0) {
      this.die();
      return;
    }

    if (isDead) {
      if (this.hasSprite()) {
        this.personAnimationFSM.tick(dtRatio);
      }
      return;
    }

    this.avoidCars();

    NavGrid.sampleStaticFlowfield(this.flowfield, this.x, this.y, _nav);
    const factor = PersonThatFollowsAFlowfield.flowFollowStrength;
    this.addAcceleration(_nav[0] * factor, _nav[1] * factor);

    const myX = this.x;
    const myY = this.y;
    const myEntityType = this.entityType;
    const separationRadius = PersonThatFollowsAFlowfield.separationRadius;
    const separationRadiusSq = PersonThatFollowsAFlowfield.separationRadiusSq;

    // Away from each neighbour closer than separationRadius: its direction, weighted 1 when touching to 0 at the radius.
    let separateX = 0;
    let separateY = 0;

    const neighborCount = this.neighborCount;
    for (let n = 0; n < neighborCount; n++) {
      const neighborIndex = this.getNeighbor(n);
      if (Transform.entityType[neighborIndex] !== myEntityType) continue;

      const nx = Transform.x[neighborIndex];
      const ny = Transform.y[neighborIndex];
      const dx = myX - nx;
      const dy = myY - ny;
      const distSq = dx * dx + dy * dy;

      if (distSq < separationRadiusSq && distSq > 1) {
        const dist = Math.sqrt(distSq);
        const closeness = (separationRadius - dist) / separationRadius;
        separateX += (dx / dist) * closeness;
        separateY += (dy / dist) * closeness;
      }
    }

    // The sum at full strength (1) gives separationAccel; a crowd's larger sum is scaled down to it, so many
    // neighbours together push no harder than one touching.
    const pushSq = separateX * separateX + separateY * separateY;
    if (pushSq > 0) {
      const separationAccel = PersonThatFollowsAFlowfield.separationAccel;
      const scale = pushSq > 1 ? separationAccel / Math.sqrt(pushSq) : separationAccel;
      this.addAcceleration(separateX * scale, separateY * scale);
    }

    // px/s — was 0.166 frame-vel
    if (RigidBody.speed[this.index] < 10) {
      this.setVelocity(0, 0);
    }

    if (this.hasSprite()) {
      this.personAnimationFSM.tick(dtRatio);
    }
  }
}
