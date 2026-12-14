// The barrio's people, as the Buenos Aires demo walks them (walkers.js), and one thing more: a bullet kills them. The
// dead one becomes a stain on the floor at once, its LPC body lying down (the last frame of `hurt`) stamped into the
// decals with its blood, and the entity goes back to the pool: no sprite, no collider, nothing left to tick (as in
// Predators).

import { Persona } from '../buenosAiresScene/walkers.js';
import { PersonaState } from '../buenosAiresScene/town.js';
import { DEATH_BLOOD } from './effects.js';

const { Decal, ParticleEmitter, SpriteRenderer, rng } = WEED;

/** The body's stamp sits this far above the feet (px): the lying figure's middle, not its heels. */
const BODY_LIFT = 6;

export class Civil extends Persona {
  onGotShot() {
    const index = this.index;
    // Two bullets in one frame: the first one killed it.
    if (PersonaState.person[index] !== 1) return;
    PersonaState.person[index] = 0;
    const x = this.x;
    const y = this.y;
    ParticleEmitter.emitPreset(DEATH_BLOOD, x, y, 8, 8 + Math.floor(rng() * 6));
    Decal.stamp({
      spritesheet: this.getSpritesheetName(),
      animation: 'hurt',
      frame: -1,
      x,
      y: y - BODY_LIFT,
      scaleX: SpriteRenderer.scaleX[index],
      scaleY: SpriteRenderer.scaleY[index],
    });
    this.despawn();
  }
}
