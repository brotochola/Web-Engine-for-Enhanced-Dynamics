// wreck.js: what is left of a tank when it blows up (vehicle.js calls blowApart, from the tank's own tick):
//
//   Wreck        the hull, burnt black. It is a body that the floor holds hard: men go round it, bullets stop at it, a tank pushes it
//                away and a blast moves it. It burns for some seconds, smokes for a while and lies there for good
//   LooseTurret  the turret, thrown up by the blast. It has a height and a fall of its own, no body; where it comes down there is
//                another blast, which hurts the people of both sides. It lies there upright, burns for a moment, turns black, and is a stain
//   Piece        bits of steel on fire, that fly, bounce once, burn out on the floor and stay too

import { ARM, HULL_FLOOR, VEHICLES, hullOnFloor } from './units.js';
import { BLAST_SPARKS, explode, strikeSteel } from './arms.js';
import { watched } from './fog.js';
import { HEIGHT_Y, SIDE_NAMES, WRECK_LAYER } from './params.js';
import { WRECK } from './tuning.js';

const {
  Camera, Collider, Component, Decal, DirectionalSprite, Flash, GameObject, LightEmitter, Network, PARTICLE_EASE, ParticleEmitter, RigidBody, ShadowCaster,
  SoundManager, SpriteRenderer, Time, Transform, rng,
} = WEED;

const TAU = Math.PI * 2;
/** Px of height a second, each second. */
export const GRAVITY = 720;
/** A soldier's mass: its circle's area (soldier.js, BODY). */
const MAN_MASS = Math.PI * 6 * 6;

// ---- the fire and the smoke ----

/** What glows, and what lasts: the misty field's layers, which its fires use too (mist.js). */
const FIRE_LAYER = 'sparks';
const SMOKE_LAYER = 'mistBanks';
/** The blasts' smoke. */
const SHORT_SMOKE_LAYER = 'vapour';
const GLOW_LAYER = 'glow';
const ANY_TURN = { min: 0, max: TAU };

// Unshaded: the night's light would turn a fire blue.
const FLAMES = ParticleEmitter.define({
  layer: FIRE_LAYER, unshaded: true, texture: 'smokePuff', count: 2, x: { min: -6, max: 6 }, y: { min: -3, max: 3 }, z: { min: 0, max: 5 }, vz: { min: 34, max: 100 },
  gravity: 0, delay: { min: 0, max: 60 }, lifespan: { min: 300, max: 780 }, rotation: ANY_TURN, scale: { from: { min: 0.1, max: 0.22 }, to: 0.03 },
  tint: { from: 0xff9a3c, to: 0xd02806 }, alpha: { from: 0.62, to: 0, ease: PARTICLE_EASE.QUAD_IN },
});
/** Black at its foot, grey as it opens. The wind takes it to the right, as the fires' (mist.js). */
const SMOKE = ParticleEmitter.define({
  layer: SMOKE_LAYER, texture: 'smokePuff', x: { min: -9, max: 9 }, y: { min: -3, max: 3 }, z: { min: 6, max: 18 }, vx: { min: 3, max: 20 },
  vz: { min: 32, max: 60 }, gravity: 0, lifespan: { min: 3200, max: 6000 }, rotation: ANY_TURN, angularVelocity: { min: -0.35, max: 0.35 },
  scale: { from: { min: 0.1, max: 0.18 }, to: { min: 0.75, max: 1.2 } }, tint: { from: 0x1a1613, to: 0x5a5652 }, alpha: { from: 0.42, to: 0 },
});
/** Sparks that a fire lets go of, and that a blast leaves in the air. */
const EMBERS = ParticleEmitter.define({
  layer: GLOW_LAYER, texture: '_white', x: { min: -12, max: 12 }, y: { min: -5, max: 5 }, angleXY: ANY_TURN, speed: { min: 6, max: 110 },
  vz: { min: 60, max: 280 }, gravity: 110, drag: 0.9, lifespan: { min: 700, max: 2300 }, scale: { min: 0.1, max: 0.22 },
  tint: { from: 0xffd878, to: 0xff3000 }, alpha: { from: 1, to: 0, ease: PARTICLE_EASE.QUAD_IN },
});
/** Behind whatever flies burning. */
const TRAIL_FIRE = ParticleEmitter.define({
  layer: FIRE_LAYER, unshaded: true, texture: 'smokePuff', count: 2, x: { min: -2, max: 2 }, y: { min: -1, max: 1 }, z: { min: -2, max: 2 }, vz: { min: 0, max: 30 },
  gravity: 0, lifespan: { min: 160, max: 420 }, rotation: ANY_TURN, scale: { from: { min: 0.06, max: 0.12 }, to: 0.015 },
  tint: { from: 0xffb458, to: 0xe03408 }, alpha: { from: 0.75, to: 0 },
});
const TRAIL_SMOKE = ParticleEmitter.define({
  layer: SHORT_SMOKE_LAYER, texture: 'smokePuff', x: { min: -2, max: 2 }, y: { min: -1, max: 1 }, vx: { min: -5, max: 8 }, vz: { min: 4, max: 18 },
  gravity: 0, lifespan: { min: 500, max: 1200 }, rotation: ANY_TURN, scale: { from: { min: 0.05, max: 0.08 }, to: { min: 0.17, max: 0.3 } },
  tint: { min: 0x1c1815, max: 0x3c3834 }, alpha: { from: 0.5, to: 0 },
});
const TANK_FLASH = Flash.define({ lifespan: 260, color: 0xffb050, radius: 780, glow: 0.7, elevation: 40, castShadows: false });

const SOOT = { texture: 'smokePuff', x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0, tint: 0x14100a, alpha: 0.3 };
/** Burnt floor round (x, y), `count` stains over one another within `reach` px, as the blasts leave it (bigBlast.js). */
function blacken(x, y, reach, count, alpha) {
  for (let k = 0; k < count; k++) {
    const angle = rng() * TAU;
    const away = rng() * reach * 0.6;
    SOOT.x = x + Math.cos(angle) * away;
    SOOT.y = y + Math.sin(angle) * away * HULL_FLOOR;
    // The picture is 96 px wide.
    SOOT.scaleX = (reach * (0.7 + rng() * 0.8)) / 96;
    SOOT.scaleY = SOOT.scaleX * HULL_FLOOR;
    SOOT.alpha = alpha;
    Decal.stamp(SOOT);
  }
}

// ---- the hull ----

/**
 * The tanks' cells: 144 px, sixteen ways, one a row. The hull's point on the floor (vehicle.js), and the middle a turret spins about.
 * The burnt ones are cut the same, and a stamp of a turret's goes by its middle (tools/burnt.py).
 */
const CELL_PX = 144;
const HULL_X = 70;
const HULL_Y = 84;
const MIDDLE_X = 70;
const MIDDLE_Y = 57;
/** The row that points along `angle`, rad, as its picture is called: they go the other way round from the directions, and east is the 6. */
export const rowOf = (angle) => String((((6 - Math.round(angle / (TAU / 16))) % 16) + 16) % 16).padStart(2, '0');

export class WreckState extends Component {
  static ARRAY_SCHEMA = {
    vehicle: Uint8Array,
    ms: Float32Array, // since it blew up
    flameMs: Float32Array, // to the next flames, and to the next smoke
    smokeMs: Float32Array,
    phase: Float32Array, // of its light's flicker
    /** Which way it points: its picture does, and its body has no turn. */
    pointsC: Float32Array,
    pointsS: Float32Array,
  };
}

export class Wreck extends GameObject {
  static components = [RigidBody, Collider, DirectionalSprite, LightEmitter, WreckState];
  /** Men go round it and tanks push it, so it is where the host has it. What else flies off a tank each page throws for itself. */
  static networkSync = true;

  static onSpawned(i, { vehicle = 0, heading = 0 } = {}) {
    const { size } = VEHICLES[vehicle];
    SpriteRenderer.setSpritesheet(i, 'apc_burnt');
    SpriteRenderer.setAnchor(i, HULL_X / CELL_PX, HULL_Y / CELL_PX);
    SpriteRenderer.setScale(i, size, size);
    DirectionalSprite.setFacingFrom(i, 'manual');
    DirectionalSprite.setFacing(i, heading);
    SpriteRenderer.setAnimation(i, 'burnt');
    WreckState.vehicle[i] = vehicle;
    WreckState.flameMs[i] = WreckState.smokeMs[i] = 0;
    // Whoever comes into a war that goes on finds the old ones cold.
    WreckState.ms[i] = Network.isCatchingUp ? WRECK.burnsMs + WRECK.smokesMs : 0;
    WreckState.phase[i] = rng() * TAU;
    const c = (WreckState.pointsC[i] = Math.cos(heading));
    const s = (WreckState.pointsS[i] = Math.sin(heading));
    // The floor is no body: what stops a wreck on it is its damping. It slides and does not turn, as
    // the tank's body does not: its shape is laid as it points.
    RigidBody.setLinearDamping(i, WRECK.drag);
    RigidBody.fixedRotation[i] = 1;
    Collider.setFriction(i, 0.6);
    Collider.visualRange[i] = 0;
    Collider.setCollisionLayer(i, WRECK_LAYER);
    Collider.makePolygon(i, hullOnFloor(c, s, size));
    // After its shape, which brings a mass of its own.
    RigidBody.setMass(i, WRECK.weight * MAN_MASS * size * size);
    LightEmitter.active[i] = 1;
    LightEmitter.color[i] = 0xff8a3c;
    LightEmitter.radius[i] = 300;
    LightEmitter.elevation[i] = 26;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.brightness[i] = 0;
  }

  static onGotShot(i, damage, x, y) {
    if (!watched(x, y, 60)) return;
    // Back off its side.
    const dx = x - Transform.x[i];
    const dy = y - Transform.y[i];
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    strikeSteel(x, y, 6 + rng() * 12, dx / d, dy / d);
  }

  static tickAllOnAllScreens(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const age = (WreckState.ms[i] += ms);
      if (age < WRECK.burnsMs + WRECK.smokesMs) smoulder(i, age, ms, VEHICLES[WreckState.vehicle[i]].size);
    }
  }
}

/** Wrecks to spare: several tanks may blow up at once, each in its own thread. */
const SPARE = 12;
/** They lie there for good, and the pool has an end: when it is near, the oldest one goes, of those that nobody is looking at if there are. */
function makeRoom() {
  const all = Wreck.getAllActive();
  if (all.length < Wreck.poolSize - SPARE) return;
  let gone = -1;
  let most = -1;
  for (const i of all) {
    const age = WreckState.ms[i] + (watched(Transform.x[i], Transform.y[i], 120) ? 0 : 1e9);
    if (age <= most) continue;
    most = age;
    gone = i;
  }
  Wreck.despawn(gone);
}

/** Whether entity `i` is a wreck. */
export const isWreck = (i) => i >= Wreck.startIndex && i < Wreck.startIndex + Wreck.poolSize;

/** Where along it there is fire, px from its middle for a size of 1: they go out one after another. */
const FIRES = [2, -21, 21];

/** On fire, dying down in the last seconds of it; and the smoke, thinner and thinner. */
function smoulder(i, age, ms, size) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const fire = Math.max(0, Math.min(1, (WRECK.burnsMs - age) / 3500));
  const t = Time.simNowMs * 0.001 + WreckState.phase[i];
  LightEmitter.brightness[i] = fire * (2.6 + Math.sin(t * 11) * 0.35 + Math.sin(t * 27) * 0.2);
  if (!watched(x, y, 260)) return;
  const c = WreckState.pointsC[i];
  const s = WreckState.pointsS[i];
  const along = FIRES[Math.floor(rng() * Math.ceil(fire * FIRES.length || 1))] * size;
  const px = x + c * along;
  // What burns is inside, and each pixel of the wreck knows how high it is: it would hide the fire. So the fire stands before it, and
  // higher by as much: at the same place of the screen.
  const before = 30 * size;
  const py = y + s * along * HULL_FLOOR + before;
  const up = before / HEIGHT_Y;
  if (fire > 0 && (WreckState.flameMs[i] -= ms) <= 0) {
    WreckState.flameMs[i] = 24 + (1 - fire) * 60;
    ParticleEmitter.withScaleFactor(size * (0.6 + 0.6 * fire)).emitPreset(FLAMES, px, py, up + 9 * size, undefined);
    if (rng() < 0.06) ParticleEmitter.emitPreset(EMBERS, px, py, up + 14, 2);
  }
  if ((WreckState.smokeMs[i] -= ms) > 0) return;
  const smokes = 1 - Math.max(0, age - WRECK.burnsMs) / WRECK.smokesMs;
  WreckState.smokeMs[i] = 85 + (1 - smokes) * 420;
  ParticleEmitter.withScaleFactor(size * (0.5 + 0.5 * smokes)).withAlphaFactor(0.35 + 0.65 * smokes).emitPreset(SMOKE, px, py, up + 8, 1);
}

// ---- what flies ----

/** What was thrown off a tank and is in the air: a turret or a piece. */
export class Thrown extends Component {
  static ARRAY_SCHEMA = {
    vx: Float32Array, // px/s along the floor, and px of height a second
    vy: Float32Array,
    vz: Float32Array,
    tilt: Float32Array, // rad its picture is turned by, and rad/s
    tumbles: Float32Array,
    size: Float32Array,
    /** A turret's: of which tank it was, where it points, rad, and how fast it spins, rad/s. */
    vehicle: Uint8Array,
    facing: Float32Array,
    spins: Float32Array,
    /** Whether it lies on the floor, and ms it still burns there (under 0, ms since it went out); and a piece's: whether it has bounced. */
    lies: Uint8Array,
    burnMs: Float32Array,
    bounced: Uint8Array,
  };
}

/** `s` seconds more of its flight. True when it has come down to the floor. */
export function soar(i, s) {
  const vz = Thrown.vz[i] - GRAVITY * s;
  Thrown.vz[i] = vz;
  const z = Transform.z[i] + vz * s;
  Transform.setPosition(i, Transform.x[i] + Thrown.vx[i] * s, Transform.y[i] + Thrown.vy[i] * s);
  Transform.setZ(i, z > 0 ? z : 0);
  Thrown.tilt[i] += Thrown.tumbles[i] * s;
  SpriteRenderer.setSpriteRotation(i, Thrown.tilt[i]);
  return z <= 0;
}

/** Seconds till what goes up at `vz` px/s from `z` px of height is on the floor. */
export const flightSeconds = (z, vz) => (vz + Math.sqrt(vz * vz + 2 * GRAVITY * z)) / GRAVITY;

/** The tint of a turret in the air, its paint still on it; and of one whose paint has almost burnt. */
const SINGED = 0x7c6e66;
const BLACK = 0x302a27;
/** The share of its fire that is left when the paint is gone. */
const CHARRED = 0.3;
/** Thrown.lies: on the floor, on fire; and then black, until the dust of the two blasts, which would cover its stain, is gone. */
const BURNING = 1;
const CHARRED_STILL = 2;
/** Ms of that dust, from when the fire goes out; and the last of them, in which it gives way to the stain. */
const DUST_MS = 4200;
const FADE_MS = 2200;

/**
 * Chance number `k`, 0 to 1, of the turret of tank `seed`: the same on every page. Where it falls it kills, on the host's word, so on
 * the other page it has to fall there too; and each page's rng() goes its own way.
 */
export function chance(seed, k) {
  const v = Math.sin(seed * 12.9898 + k * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

export class LooseTurret extends GameObject {
  static components = [DirectionalSprite, ShadowCaster, LightEmitter, Thrown];

  /** `seed`: the tank it was of (chance). */
  static onSpawned(i, { vehicle = 0, side = 0, facing = 0, seed = 0 } = {}) {
    const { turret, size } = VEHICLES[vehicle];
    SpriteRenderer.setSpritesheet(i, `turret_${turret}_${SIDE_NAMES[side]}`);
    SpriteRenderer.setAnchor(i, MIDDLE_X / CELL_PX, MIDDLE_Y / CELL_PX);
    SpriteRenderer.setScale(i, size, size);
    SpriteRenderer.setTint(i, SINGED);
    SpriteRenderer.setAlpha(i, 1);
    DirectionalSprite.setFacingFrom(i, 'manual');
    DirectionalSprite.setFacing(i, facing);
    SpriteRenderer.setAnimation(i, 'aim');
    // Its sheet knows its heights over a hull's; in the air it is its picture that has a shadow.
    ShadowCaster.setSprite(i, { view: 'fromCamera' });
    // From where it was on the hull.
    const z = ((HULL_Y - MIDDLE_Y) * size) / HEIGHT_Y;
    Transform.setZ(i, z);
    const angle = chance(seed, 0) * TAU;
    const away = 14 + chance(seed, 1) * 56;
    Thrown.vx[i] = Math.cos(angle) * away;
    Thrown.vy[i] = Math.sin(angle) * away * HULL_FLOOR;
    // The heavier, the less.
    Thrown.vz[i] = (WRECK.throws * (0.85 + chance(seed, 2) * 0.3)) / Math.sqrt(size);
    Thrown.tilt[i] = 0;
    // Head over heels once, so it comes down the right way up.
    Thrown.tumbles[i] = ((chance(seed, 3) < 0.5 ? -1 : 1) * TAU) / flightSeconds(z, Thrown.vz[i]);
    Thrown.spins[i] = (chance(seed, 4) < 0.5 ? -1 : 1) * (3 + chance(seed, 5) * 6);
    Thrown.facing[i] = facing;
    Thrown.size[i] = size;
    Thrown.vehicle[i] = vehicle;
    Thrown.lies[i] = 0;
    LightEmitter.active[i] = 1;
    LightEmitter.color[i] = 0xff8a3c;
    LightEmitter.radius[i] = 230;
    LightEmitter.elevation[i] = 22;
    LightEmitter.castShadows[i] = 0;
    LightEmitter.brightness[i] = 0;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (Thrown.lies[i] > 0) {
        burnDown(i, ms);
        continue;
      }
      if (soar(i, s)) {
        crash(i);
        continue;
      }
      Thrown.facing[i] += Thrown.spins[i] * s;
      DirectionalSprite.setFacing(i, Thrown.facing[i]);
      const x = Transform.x[i];
      const y = Transform.y[i];
      if (!watched(x, y, 320)) continue;
      ParticleEmitter.withScaleFactor(1.5).emitPreset(TRAIL_FIRE, x, y, Transform.z[i], undefined);
      ParticleEmitter.withScaleFactor(1.5).emitPreset(TRAIL_SMOKE, x, y, Transform.z[i], 1);
    }
  }
}

/** It comes down: a blast on whoever is there, of any side. What will be left of it is painted now, and it lies on top, on fire. */
function crash(i) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const size = Thrown.size[i];
  explode(x, y, WRECK.fallArea * size, WRECK.fallDamage, -1, ARM.CRUSH);
  // It rests on its base, and points just as one of its pictures does: the burnt one that comes after, and its stain, are of the same way.
  SpriteRenderer.setSpriteRotation(i, 0);
  Thrown.facing[i] = Math.round(Thrown.facing[i] / (TAU / 16)) * (TAU / 16);
  DirectionalSprite.setFacing(i, Thrown.facing[i]);
  stampTurret(Thrown.vehicle[i], x, y, Thrown.facing[i]);
  if (watched(x, y, 60)) {
    ParticleEmitter.emitPreset(BLAST_SPARKS, x, y, 4, 34);
    SoundManager.play('metal', x, y);
    Camera.shake(3, 160);
  }
  Thrown.lies[i] = BURNING;
  Thrown.burnMs[i] = WRECK.charsMs;
  // It lies flat: no shadow stands up from it.
  ShadowCaster.active[i] = 0;
}

/** `ms` more of a turret on the floor: it burns, blacker and blacker, goes out, and when the dust is gone only its stain is left. */
function burnDown(i, ms) {
  const left = (Thrown.burnMs[i] -= ms);
  if (left <= -DUST_MS) {
    LooseTurret.despawn(i);
    return;
  }
  const fire = Math.max(0, left / WRECK.charsMs);
  LightEmitter.brightness[i] = fire * (2 + rng() * 0.5);
  if (fire > CHARRED) SpriteRenderer.setTint(i, between(BLACK, SINGED, (fire - CHARRED) / (1 - CHARRED)));
  else if (Thrown.lies[i] === BURNING) char(i);
  SpriteRenderer.setAlpha(i, Math.min(1, (left + DUST_MS) / FADE_MS));
  const x = Transform.x[i];
  const y = Transform.y[i];
  if (!watched(x, y, 200)) return;
  const size = Thrown.size[i];
  // Before it, as on a hull (smoulder).
  const before = 48 * size;
  const px = x + (rng() - 0.5) * 34 * size;
  const py = y + (rng() - 0.5) * 14 * size + before;
  if (fire > 0 && rng() < ms * 0.05) ParticleEmitter.withScaleFactor(size * (0.35 + 0.75 * fire)).emitPreset(FLAMES, px, py, before / HEIGHT_Y, undefined);
  if (rng() < ms * (0.002 + 0.006 * fire)) ParticleEmitter.withScaleFactor(size * 0.6).emitPreset(SMOKE, px, py, before / HEIGHT_Y, 1);
}

/** Its paint is gone: from here on it is the burnt picture, the one that its stain is. Under the last flames nobody sees the change. */
function char(i) {
  Thrown.lies[i] = CHARRED_STILL;
  SpriteRenderer.setSpritesheet(i, 'turrets_burnt');
  SpriteRenderer.setAnimation(i, VEHICLES[Thrown.vehicle[i]].turret);
  SpriteRenderer.setTint(i, 0xffffff);
}

/** The color `share` of the way from `from` to `to`, 0xRRGGBB. */
export function between(from, to, share) {
  let color = 0;
  for (const shift of [16, 8, 0]) {
    const a = (from >> shift) & 255;
    color |= Math.round(a + (((to >> shift) & 255) - a) * share) << shift;
  }
  return color;
}

/** The burnt turret of `vehicle` painted on the floor, on burnt ground and with soot on it. */
function stampTurret(vehicle, x, y, facing) {
  const { turret, size } = VEHICLES[vehicle];
  blacken(x, y, 34 * size, 6, 0.32);
  Decal.stamp({ spritesheet: 'turrets_burnt', animation: `${turret}_${rowOf(facing)}`, x, y, scaleX: size, scaleY: size });
  blacken(x, y, 24 * size, 5, 0.24);
}

/** A sheet of steel, rust at its edge. */
const SCRAP = { spritesheet: 'mem0ry_postapoc_workshop', animation: 'postapoc_workshop_100_228' };
const SCRAP_TINT = 0x5a504a;

export class Piece extends GameObject {
  static components = [SpriteRenderer, Thrown];

  static onSpawned(i, { size = 0.4 } = {}) {
    SpriteRenderer.setSprite(i, SCRAP.spritesheet, SCRAP.animation, 0);
    SpriteRenderer.setAnchor(i, 0.5, 0.5);
    // Each of its own shape, wide or long.
    SpriteRenderer.setScale(i, size, size * (0.45 + rng() * 0.55));
    SpriteRenderer.setTint(i, SCRAP_TINT);
    SpriteRenderer.inheritTransformRotation[i] = 0;
    const angle = rng() * TAU;
    const away = 50 + rng() * 200;
    Thrown.vx[i] = Math.cos(angle) * away;
    Thrown.vy[i] = Math.sin(angle) * away * HULL_FLOOR;
    Thrown.vz[i] = 200 + rng() * 380;
    Thrown.tilt[i] = rng() * TAU;
    Thrown.tumbles[i] = (rng() - 0.5) * 28;
    Thrown.size[i] = size;
    Thrown.bounced[i] = Thrown.lies[i] = 0;
    Thrown.burnMs[i] = 1400 + rng() * 2600;
  }

  static tickAll(list, count, dtRatio) {
    const ms = dtRatio * 16.667;
    const s = ms * 0.001;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      if (Thrown.lies[i] === 1) burnOut(i, ms);
      else if (soar(i, s)) touchDown(i);
      else if (watched(Transform.x[i], Transform.y[i], 300)) {
        ParticleEmitter.emitPreset(TRAIL_FIRE, Transform.x[i], Transform.y[i], Transform.z[i], undefined);
        if (rng() < 0.6) ParticleEmitter.emitPreset(TRAIL_SMOKE, Transform.x[i], Transform.y[i], Transform.z[i], 1);
      }
    }
  }
}

/** It bounces once, with some sparks, and the second time it lies there. */
function touchDown(i) {
  if (watched(Transform.x[i], Transform.y[i], 40)) ParticleEmitter.withSpeedFactor(0.5).emitPreset(BLAST_SPARKS, Transform.x[i], Transform.y[i], 1, 4);
  if (Thrown.bounced[i] === 1) {
    Thrown.lies[i] = 1;
    return;
  }
  Thrown.bounced[i] = 1;
  Thrown.vx[i] *= 0.45;
  Thrown.vy[i] *= 0.45;
  Thrown.vz[i] *= -0.3;
  Thrown.tumbles[i] *= 0.5;
}

/** A small fire on the floor, till there is nothing in it to burn. */
function burnOut(i, ms) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  if ((Thrown.burnMs[i] -= ms) > 0) {
    if (rng() < ms * 0.018 && watched(x, y, 60)) {
      ParticleEmitter.withScaleFactor(1.2).emitPreset(TRAIL_FIRE, x, y, 3, undefined);
      if (rng() < 0.3) ParticleEmitter.emitPreset(TRAIL_SMOKE, x, y, 8, 1);
    }
    return;
  }
  blacken(x, y, 12, 2, 0.3);
  Decal.stamp({
    ...SCRAP, x, y, scaleX: SpriteRenderer.scaleX[i], scaleY: SpriteRenderer.scaleY[i], rotation: Thrown.tilt[i], tint: 0x322c28,
  });
  Piece.despawn(i);
}

// ---- the end of a tank ----

/**
 * The tank `vehicle` (units.js, VEHICLES) of `side` that was at (x, y) blows up. (c, s): where its hull pointed; `aim`: where its
 * turret did, rad; `speed`: px/s it was going at; `tank`: its index. When there are too many turrets in the air, this one is painted
 * on the floor.
 */
export function blowApart(x, y, side, vehicle, heading, aim, speed, tank) {
  const { size } = VEHICLES[vehicle];
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  // The blast itself hurts nobody.
  explode(x, y - 4, 28 * size, 0, side);
  // It slides on as it was going.
  if (Network.isHost) {
    makeRoom();
    Wreck.spawnIndex({ x, y, heading, vx: c * speed, vy: s * speed * HULL_FLOOR, vehicle });
  }
  if (LooseTurret.spawnIndex({ x, y: y + 1, vehicle, side, facing: aim, seed: tank }) < 0) stampTurret(vehicle, x + c * 40, y + s * 40, aim);
  if (!watched(x, y, 200)) return;
  for (let k = 0; k < WRECK.pieces; k++) Piece.spawnIndex({ x, y, z: 20 + rng() * 14, size: (0.2 + rng() * 0.3) * size });
  Flash.spawnPreset(TANK_FLASH, x, y, 24);
  ParticleEmitter.withSpeedFactor(1.2).emitPreset(BLAST_SPARKS, x, y, 22, 90);
  ParticleEmitter.emitPreset(EMBERS, x, y, 26, 50);
  Camera.shake(6, 280);
}
