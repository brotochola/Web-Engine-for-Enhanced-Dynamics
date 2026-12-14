// The barrio's people, as the Buenos Aires demo walks them (walkers.js), and one thing more: they die. A bullet kills
// them, and so does the player's car when it comes fast enough (AutoJugador, as Car Scene's people are run over). The
// dead one becomes a stain on the floor at once, its LPC body lying down (the last frame of `hurt`) stamped into the
// decals with its blood, and the entity goes back to the pool: no sprite, no collider, nothing left to tick (as in
// Predators).

import { Persona } from '../buenosAiresScene/walkers.js';
import { PersonaState } from '../buenosAiresScene/town.js';
import { DEATH_BLOOD, hitPerson } from './effects.js';

const { Decal, GameObject, ParticleEmitter, SpriteRenderer, Transform, rng } = WEED;

/** The body's stamp sits this far above the feet (px): the lying figure's middle, not its heels. */
const BODY_LIFT = 6;

/**
 * Person `index` dies where it stands: blood round it, its body stamped on the floor, the entity despawned. With a
 * direction (a car's velocity, px/s), more blood is thrown along it, 35 to 90 % as fast (Car Scene's run-over blood).
 * False when it was already dead (two bullets, or a bullet and a bumper, in one frame).
 */
export function killCivil(index, dirX = 0, dirY = 0) {
  if (PersonaState.person[index] !== 1 || Transform.active[index] !== 1) return false;
  PersonaState.person[index] = 0;
  const x = Transform.x[index];
  const y = Transform.y[index];
  ParticleEmitter.emitPreset(DEATH_BLOOD, x, y, 8, 25 + Math.floor(rng() * 16));
  if (dirX || dirY) {
    ParticleEmitter.emit({
      count: 14 + Math.floor(rng() * 10),
      texture: 'blood',
      x,
      y,
      z: 10,
      dirX,
      dirY,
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
  }
  Decal.stamp({
    spritesheet: SpriteRenderer.getSpritesheetName(index),
    animation: 'hurt',
    frame: -1,
    x,
    y: y - BODY_LIFT,
    scaleX: SpriteRenderer.scaleX[index],
    scaleY: SpriteRenderer.scaleY[index],
  });
  GameObject.despawn(index);
  return true;
}

export class Civil extends Persona {
  onGotShot(damage, hitX, hitY, ownerId) {
    if (PersonaState.person[this.index] !== 1) return;
    hitPerson(this.x, this.y, ownerId);
    killCivil(this.index);
  }
}
