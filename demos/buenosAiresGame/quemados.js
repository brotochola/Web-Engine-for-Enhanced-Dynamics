// People on fire. A molotov's fire or the edge of a blast sets a person alight (ignite()): a fire (Llamas, one entity a
// person, every frame) rides on it, with flames, smoke, a light and black soot that falls and stays on the floor as
// stains. The person runs about in a panic (panic_run, the arms up), turning now and then, darker the longer it burns,
// scaring those round it, until it falls dead (DEATH.BURNT: no blood) and is stamped dark (BURNT_TINT). Its machine
// (CivilFSM, PoliciaFSM) leaves it be while it burns (civil.js's livingOf).

import { META, PersonaState } from '../buenosAiresScene/town.js';
import { Flama, FLAME_ON } from './flamas.js';
import { BURNT_TINT, Civil, CivilState, DEATH, SCARE, killCivil, playAction, ACTIONS, scare } from './civil.js';

const { Component, GameObject, LightEmitter, LpcAnimComponent, NavGrid, ParticleEmitter, RigidBody, Transform, rng } = WEED;

/** A person burns this long before it falls (ms). */
const BURN_MS = 3000;
const BURN_MORE_MS = 3500;
/** It runs this share of its top speed, turning every TURN_MS to TURN_MORE_MS by up to TURN_MOST radians. */
const PANIC_SPEED = 0.8;
const TURN_MS = 350;
const TURN_MORE_MS = 600;
const TURN_MOST = 1.6;
/** It looks this far ahead (px) for a wall to turn from. */
const LOOK_AHEAD = 26;
/** Those round it are scared this often (ms). */
const SCARE_EVERY_MS = 600;

/** The flames on a burning body. */
const BODY_FLAMES = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 12 },
  vz: { min: 30, max: 80 },
  gravity: -30,
  lifespan: { min: 200, max: 520 },
  scale: { from: { min: 0.06, max: 0.12 }, to: 0.015 },
  tint: { min: 0xff5000, max: 0xffc040 },
  alpha: { from: { min: 0.7, max: 1 }, to: 0 },
  unshaded: true,
});

/** Its dark smoke. */
const BODY_SMOKE = ParticleEmitter.define({
  texture: 'smoke',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 2, max: 10 },
  vz: { min: 25, max: 50 },
  gravity: 0,
  lifespan: { min: 900, max: 1700 },
  scale: { from: { min: 0.08, max: 0.14 }, to: { min: 0.3, max: 0.45 } },
  tint: { min: 0x161616, max: 0x404040 },
  alpha: { from: { min: 0.25, max: 0.4 }, to: 0 },
});

/** Black soot and burnt bits that drop off it and stay on the floor. */
const SOOT = ParticleEmitter.define({
  texture: 'blood',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 4, max: 30 },
  vz: { min: 0, max: 60 },
  gravity: 540,
  lifespan: 2000,
  scale: { min: 0.04, max: 0.12 },
  tint: { min: 0x080808, max: 0x262626 },
  alpha: { min: 0.55, max: 0.95 },
  stayOnTheFloor: true,
});

/** A fire's person (an entity index), its time left and to its next turn and scare (ms), its way (a unit vector on the floor). */
export class LlamasState extends Component {
  static ARRAY_SCHEMA = {
    person: Float32Array,
    totalMs: Float32Array,
    leftMs: Float32Array,
    turnMs: Float32Array,
    scareMs: Float32Array,
    dirX: Float32Array,
    dirY: Float32Array,
    byPlayer: Uint8Array,
  };
}

const PANIC_RUN = ACTIONS.indexOf('panic_run');

/**
 * Set person `index` alight (a living one, not burning yet). `byPlayer`: its death will be the player's doing.
 * @returns {boolean} whether it caught fire (false: not a person, burning already, or no fire left in the pool)
 */
export function ignite(index, byPlayer = true) {
  if (PersonaState.person[index] !== 1 || Transform.active[index] !== 1 || !GameObject.is(index, Civil)) return false;
  if (CivilState.burning[index] === 1 || CivilState.dying[index] === 1) return false;
  if (!Llamas.spawn({ x: Transform.x[index], y: Transform.y[index], person: index, byPlayer })) return false;
  CivilState.burning[index] = 1;
  CivilState.burnt[index] = 1;
  return true;
}

/** The fire on a burning person: it rides on it, burns it and runs it, every frame. */
export class Llamas extends GameObject {
  static components = [LightEmitter, LlamasState];

  onSpawned({ person = -1, byPlayer = true } = {}) {
    const i = this.index;
    LlamasState.person[i] = person;
    const total = BURN_MS + rng() * BURN_MORE_MS;
    LlamasState.totalMs[i] = total;
    LlamasState.leftMs[i] = total;
    LlamasState.turnMs[i] = 0;
    LlamasState.scareMs[i] = 0;
    const angle = rng() * Math.PI * 2;
    LlamasState.dirX[i] = Math.cos(angle);
    LlamasState.dirY[i] = Math.sin(angle);
    LlamasState.byPlayer[i] = byPlayer ? 1 : 0;
    LightEmitter.active[i] = 1;
    LightEmitter.color[i] = 0xff8030;
    LightEmitter.radius[i] = 200;
    LightEmitter.brightness[i] = 0.8;
    LightEmitter.elevation[i] = 20;
    LightEmitter.castShadows[i] = 0;
    // Drawn flames on it (flamas.js): one on its chest, one higher and to a side; they go when its body is stamped.
    if (person >= 0) {
      Flama.spawn({ x: this.x, y: this.y, kind: FLAME_ON.PERSON, on: person, along: 0, across: 0 });
      Flama.spawn({ x: this.x, y: this.y, kind: FLAME_ON.PERSON, on: person, along: 8, across: (rng() - 0.5) * 6, size: 0.7 });
    }
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    const p = LlamasState.person[i];
    // Gone (stamped, or its place someone else's now: born unburnt): the fire with it.
    if (!(p >= 0) || Transform.active[p] !== 1 || CivilState.burnt[p] !== 1) {
      this.despawn();
      return;
    }
    const x = Transform.x[p];
    const y = Transform.y[p];
    this.x = x;
    this.y = y;
    LightEmitter.brightness[i] = 0.6 + rng() * 0.4;
    const dying = CivilState.dying[p] === 1;
    // Flames up the body (fewer on one that fell), smoke, soot dropping off.
    if (rng() < 0.5) ParticleEmitter.emitPreset(BODY_FLAMES, x + (rng() - 0.5) * 6, y, 6 + rng() * 18, 1);
    if (rng() < 0.3) ParticleEmitter.emitPreset(BODY_SMOKE, x, y, 26, 1);
    if (rng() < (dying ? 0.15 : 0.5)) ParticleEmitter.emitPreset(SOOT, x, y, 4 + rng() * 16, 1);
    if (dying) return;

    const ms = deltaTimeMs || 16.67;
    const left = (LlamasState.leftMs[i] -= ms);
    // Darker the longer it burns, to the burnt body's tint.
    const burnt = 1 - Math.max(0, left) / LlamasState.totalMs[i];
    const grey = Math.round(255 - burnt * (255 - (BURNT_TINT & 0xff)));
    LpcAnimComponent.tint[p] = (grey << 16) | (grey << 8) | grey;
    if (left <= 0) {
      killCivil(p, LlamasState.dirX[i], LlamasState.dirY[i] * META.SYN, DEATH.BURNT, LlamasState.byPlayer[i] === 1);
      return;
    }

    // Its panic: it turns now and then, and from walls.
    let dx = LlamasState.dirX[i];
    let dy = LlamasState.dirY[i];
    if ((LlamasState.turnMs[i] -= ms) <= 0 || !NavGrid.isPositionWalkable(x + dx * LOOK_AHEAD, y + dy * LOOK_AHEAD * META.SYN)) {
      LlamasState.turnMs[i] = TURN_MS + rng() * TURN_MORE_MS;
      const turn = (rng() * 2 - 1) * TURN_MOST;
      const c = Math.cos(turn);
      const s = Math.sin(turn);
      let nx = dx * c - dy * s;
      let ny = dx * s + dy * c;
      if (!NavGrid.isPositionWalkable(x + nx * LOOK_AHEAD, y + ny * LOOK_AHEAD * META.SYN)) {
        nx = -nx;
        ny = -ny;
      }
      dx = nx;
      dy = ny;
      LlamasState.dirX[i] = dx;
      LlamasState.dirY[i] = dy;
    }
    const speed = (CivilState.maxSpeed[p] || 90) * PANIC_SPEED;
    RigidBody.setVelocity(p, dx * speed, dy * speed * META.SYN);
    RigidBody.sleeping[p] = 0;
    LpcAnimComponent.setFacing(p, Math.atan2(dy, dx));
    playAction(p, PANIC_RUN);
    LpcAnimComponent.setPlaybackRate(p, Math.min(2.4, speed / 110));
    if ((LlamasState.scareMs[i] -= ms) <= 0) {
      LlamasState.scareMs[i] = SCARE_EVERY_MS;
      scare(x, y, SCARE.BURNING, LlamasState.byPlayer[i] === 1);
    }
  }
}
