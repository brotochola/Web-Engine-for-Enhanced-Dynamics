// Flames you can see: Predator's drawn fire (demos/img/fuego, 15 frames) as sprites, with embers and smoke, in place of
// the orange smoke puffs the fires were before (facu, 2026-12-17: "no me gusta el fuego"). One Flama is one flame: on
// the floor (a molotov's fire: several of them, each its own size and pace), or riding on something that burns (a
// person on fire, a burning car's bonnet) while it burns. Each flickers (its size and its light), grows in and dies down,
// throws embers that rise and drift, and dark smoke above it.

import { META, AutoState } from '../buenosAiresScene/town.js';
import { CivilState } from './civil.js';
import { DanoState } from './vidaAuto.js';

const { Component, GameObject, LightEmitter, ParticleEmitter, SpriteRenderer, Time, Transform, rng } = WEED;

/** What a flame rides on (FlamaState.kind). */
export const FLAME_ON = Object.freeze({ FLOOR: 0, PERSON: 1, CAR: 2 });

/** The drawn flame is 150 px tall: these are its scales (a person's flames about its height, a car's bigger). */
const SCALE = [0.2, 0.17, 0.3];
/** It grows in and dies down over these (ms). */
const GROW_MS = 250;
const FADE_MS = 700;

/** Embers: tiny bright sparks that rise, drift and go out. */
export const EMBERS = ParticleEmitter.define({
  texture: 'square',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 6, max: 30 },
  vz: { min: 50, max: 130 },
  gravity: -30,
  lifespan: { min: 500, max: 1300 },
  scale: { from: { min: 0.08, max: 0.16 }, to: 0.02 },
  tint: { min: 0xff7a10, max: 0xffe070 },
  alpha: { from: 1, to: 0 },
  unshaded: true,
});

/** Its smoke, dark, rising and spreading. */
export const FLAME_SMOKE = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 10 },
  vz: { min: 25, max: 55 },
  gravity: 0,
  rotation: { min: 0, max: Math.PI * 2 },
  lifespan: { min: 1200, max: 2400 },
  scale: { from: { min: 0.1, max: 0.16 }, to: { min: 0.45, max: 0.75 } },
  tint: { min: 0x141414, max: 0x3a3a3a },
  alpha: { from: { min: 0.3, max: 0.45 }, to: 0 },
});

/** A flame: what it rides on (FLAME_ON, the entity or -1), its place on it, its size, its life (ms), its flicker. */
export class FlamaState extends Component {
  static ARRAY_SCHEMA = {
    kind: Uint8Array,
    on: Float32Array,
    along: Float32Array,
    across: Float32Array,
    size: Float32Array,
    ageMs: Float32Array,
    lifeMs: Float32Array,
    fadingMs: Float32Array,
    phase: Float32Array,
    lit: Uint8Array,
  };
}

const _heading = { frontX: 0, frontY: 0, rightX: 0, rightY: 0 };

/**
 * One flame. `on`: the entity it rides on (-1 the floor, at x, y); `kind`: FLAME_ON; `lifeMs`: how long on the floor
 * (riding, it burns while what it rides on burns: `burning(on)`); `along`, `across`: its place on a car, a share of its
 * half length and half width; `lit`: 1 for the one of a fire that carries the light.
 */
export class Flama extends GameObject {
  static components = [SpriteRenderer, LightEmitter, FlamaState];

  onSpawned({ kind = FLAME_ON.FLOOR, on = -1, lifeMs = 6000, along = 0, across = 0, size = 1, lit = 0 } = {}) {
    const i = this.index;
    FlamaState.kind[i] = kind;
    FlamaState.on[i] = on;
    FlamaState.along[i] = along;
    FlamaState.across[i] = across;
    FlamaState.size[i] = SCALE[kind] * size * (0.85 + rng() * 0.3);
    FlamaState.ageMs[i] = 0;
    FlamaState.lifeMs[i] = lifeMs;
    FlamaState.fadingMs[i] = 0;
    FlamaState.phase[i] = rng() * Math.PI * 2;
    FlamaState.lit[i] = lit;
    SpriteRenderer.setSpritesheet(i, 'fire');
    SpriteRenderer.setAnimation(i, 'fire');
    SpriteRenderer.setAnimationSpeed(i, 0.8 + rng() * 0.5);
    SpriteRenderer.setAnchor(i, 0.5, 0.92);
    SpriteRenderer.setUnshaded(i, true);
    SpriteRenderer.setAlpha(i, 0.92);
    SpriteRenderer.setScale(i, 0.01, 0.01);
    LightEmitter.active[i] = lit;
    LightEmitter.color[i] = 0xff8a30;
    LightEmitter.radius[i] = kind === FLAME_ON.CAR ? 260 : kind === FLAME_ON.PERSON ? 170 : 300;
    LightEmitter.brightness[i] = 0;
    LightEmitter.elevation[i] = 20;
    LightEmitter.castShadows[i] = 0;
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    const ms = deltaTimeMs || 16.67;
    const age = (FlamaState.ageMs[i] += ms);
    const kind = FlamaState.kind[i];
    const on = FlamaState.on[i];
    let x = this.x;
    let y = this.y;
    let z = 0;
    let going = age > FlamaState.lifeMs[i];
    if (kind !== FLAME_ON.FLOOR) {
      if (!(on >= 0) || Transform.active[on] !== 1 || !burning(on, kind)) {
        going = true;
      } else if (kind === FLAME_ON.PERSON) {
        // Over its chest, a little in front of it on the screen (drawn over it).
        x = Transform.x[on] + FlamaState.across[i];
        y = Transform.y[on] + 1;
        z = Transform.z[on] + 4 + FlamaState.along[i];
      } else {
        GameObject.getHeadingAxes(on, _heading);
        const half = AutoState.floorHalfLength[on] || 20;
        const side = AutoState.halfWidth[on] || 8;
        const along = FlamaState.along[i] * half;
        const across = FlamaState.across[i] * side;
        x = Transform.x[on] + _heading.frontX * along + _heading.rightX * across;
        y = Transform.y[on] + (_heading.frontY * along + _heading.rightY * across) * META.SYN + 2;
        z = 10;
      }
      this.x = x;
      this.y = y;
      Transform.setZ(i, z);
    }
    // In, flickering, then down.
    let strength = Math.min(1, age / GROW_MS);
    if (going) {
      const fading = (FlamaState.fadingMs[i] += ms);
      strength *= 1 - fading / FADE_MS;
      if (strength <= 0) {
        this.despawn();
        return;
      }
    }
    const t = Time.simNowMs * 0.001 + FlamaState.phase[i];
    const flicker = 1 + Math.sin(t * 9.1) * 0.06 + Math.sin(t * 23.7) * 0.04;
    const size = FlamaState.size[i] * strength * flicker;
    SpriteRenderer.setScale(i, size * (FlamaState.phase[i] > Math.PI ? -1 : 1), size * (1 + Math.sin(t * 6.3) * 0.08));
    if (FlamaState.lit[i] === 1) LightEmitter.brightness[i] = strength * (0.8 + Math.sin(t * 17) * 0.15 + rng() * 0.15);
    // Embers and smoke from its top.
    const top = z + 150 * size * 0.7;
    if (rng() < 0.35 * strength) ParticleEmitter.emitPreset(EMBERS, x + (rng() - 0.5) * 8, y, top * 0.6, 1);
    if (rng() < 0.12 * strength) ParticleEmitter.emitPreset(FLAME_SMOKE, x, y, top, 1);
  }
}

/** Whether `on` still burns: a person from catching fire till its body is stamped, a car while it burns. */
function burning(on, kind) {
  return kind === FLAME_ON.PERSON ? CivilState.burnt[on] === 1 : DanoState.burning[on] === 1;
}

/**
 * A floor fire of `count` flames within `radius` px of (x, y) (across the screen), `lifeMs` long; the first carries a
 * light when `light`.
 */
export function floorFire(x, y, radius, count, lifeMs, light = false) {
  for (let k = 0; k < count; k++) {
    const angle = rng() * Math.PI * 2;
    const reach = k === 0 ? 0 : Math.sqrt(rng()) * radius;
    Flama.spawn({
      x: x + Math.cos(angle) * reach,
      y: y + Math.sin(angle) * reach * META.SYN,
      kind: FLAME_ON.FLOOR,
      lifeMs: lifeMs * (0.7 + rng() * 0.3),
      size: k === 0 ? 1.25 : 0.7 + rng() * 0.5,
      lit: light && k === 0 ? 1 : 0,
    });
  }
}
