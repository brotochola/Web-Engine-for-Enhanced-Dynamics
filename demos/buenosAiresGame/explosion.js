// A blast in the barrio (a rocket, a grenade): Big Blast's fire, smoke, dust and clods (bigBlastScene/bigBlast.js), a
// flash of the engine's light, Box2D's push on every body in reach, and the people near enough dead.

import { bigBlast } from '../bigBlastScene/bigBlast.js';
import { PersonaState } from '../buenosAiresScene/town.js';
import { Civil, DEATH, killCivil } from './civil.js';

const { Box2d, Flash, Grid, GameObject, Transform } = WEED;

/** The blast's light: big, warm, short. */
const BLAST_FLASH = Flash.define({ lifespan: 160, color: 0xffa040, radius: 700, glow: 0.6, elevation: 30 });

/** People die this many fireball radii from the middle; Box2D pushes this many. */
const KILL_REACH = 2.5;
const PUSH_REACH = 4;
/** Box2D's push: a share of a body's width a px of it (a person at the middle takes about 400 px/s). */
const IMPULSE_PER_LENGTH = 3000;

/** Set off a blast at (x, y) on the floor: its fireball `radius` px, `particles` particles. From a logic worker. */
export function explosion(x, y, radius, particles) {
  bigBlast(x, y, { particles, radius });
  Flash.spawnPreset(BLAST_FLASH, x, y, 20);
  const reach = radius * KILL_REACH;
  const near = Grid.getEntitiesInRadius(x, y, reach);
  for (let k = 0; k < near.count; k++) {
    const i = near.entities[k];
    if (PersonaState.person[i] !== 1 || !GameObject.is(i, Civil)) continue;
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    killCivil(i, (dx / distance) * 400, (dy / distance) * 400, DEATH.PUSHED);
  }
  Box2d.explode({ x, y, radius: radius * PUSH_REACH, impulsePerLength: IMPULSE_PER_LENGTH });
}
