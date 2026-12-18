// A blast in the barrio (a rocket, a grenade, a car): Big Blast's fire, smoke, dust and clods (bigBlastScene/bigBlast.js),
// a flash of the engine's light, Box2D's push on every body in reach, the people near enough dead (the nearest blown
// apart, LPC Blast's gore; the rest thrown through the air: vuelos.js), and the cars in
// reach hurt by how near they are (danos.js).

import { bigBlast } from '../bigBlastScene/bigBlast.js';
import { AutoState, PersonaState } from '../buenosAiresScene/town.js';
import { damageCar } from './vidaAuto.js';
import { BandoState, byPlayerSide, hurtPlayer, playerIndex } from './busqueda.js';
import { Civil, GIB_KICK, SCARE, burstCivil, byPolice, scare } from './civil.js';
import { ignite } from './quemados.js';
import { throwCivil } from './vuelos.js';

const { Box2d, Flash, Grid, GameObject, Transform, rng } = WEED;
/** Ids out of Grid.overlapCircle (nothing allocated a call). */
const BLAST_NEAR = new Int32Array(1024);

/** The blast's light: big, warm, short. */
const BLAST_FLASH = Flash.define({ lifespan: 160, color: 0xffa040, radius: 700, glow: 0.6, elevation: 30 });

/**
 * People die this many fireball radii from the middle, and nearer than BURST_REACH they are torn apart (gore); Box2D
 * pushes this many.
 */
const KILL_REACH = 2.5;
const BURST_REACH = 1.3;
/** Past the dead, out to this many radii, the blast sets one in IGNITE_SHARE alight (quemados.js). */
const IGNITE_REACH = 3.3;
const IGNITE_SHARE = 0.5;
/** The kick (px/s) that throws a person past the torn apart: this × (1.4 − its share of KILL_REACH). */
const THROW_KICK = 420;
const PUSH_REACH = 4;
/** Cars are hurt this many fireball radii out, the most at the middle (a car at the middle loses CAR_HURT_AT_MIDDLE). */
const CAR_REACH = 4;
const CAR_HURT_AT_MIDDLE = 0.75;
/** Box2D's push: a share of a body's width a px of it (a person at the middle takes about 400 px/s). */
const IMPULSE_PER_LENGTH = 3000;

/**
 * Set off a blast at (x, y) on the floor: its fireball `radius` px, `particles` particles. From a logic worker.
 * `byPlayer`: its dead and the cars it hurts are the player's doing (a car the police blew up: not). `owner`, who set it
 * off (-1: nobody, a car): an officer's spares the town (civilians and officers), one of the player's side spares the
 * allies, and an ally's the player too (facu, 2026-12-18: no friendly fire).
 */
export function explosion(x, y, radius, particles, byPlayer = true, owner = -1) {
  bigBlast(x, y, { particles, radius });
  Flash.spawnPreset(BLAST_FLASH, x, y, 20);
  const kills = radius * KILL_REACH;
  const hurtsCars = radius * CAR_REACH;
  const nearCount = Math.min(BLAST_NEAR.length, Grid.overlapCircle(x, y, hurtsCars, BLAST_NEAR));
  const near = BLAST_NEAR;
  const player = playerIndex();
  const police = byPolice(owner);
  const ours = !police && byPlayerSide(owner);
  const spareThePlayer = ours && owner !== player;
  for (let k = 0; k < nearCount; k++) {
    const i = near[k];
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    if (AutoState.car[i] === 1) {
      // The car's middle may be off the blast by half its length: it is hurt as if it were that much nearer.
      const reached = Math.max(0, distance - AutoState.floorHalfLength[i] * 0.5);
      if (reached < hurtsCars) damageCar(i, CAR_HURT_AT_MIDDLE * (1 - reached / hurtsCars), byPlayer);
      continue;
    }
    if (i === player) {
      if (spareThePlayer) continue;
      // The player on foot: hurt by how near (dead at the middle's fireball).
      if (distance < kills) hurtPlayer(1.4 * (1 - distance / kills));
      continue;
    }
    if (PersonaState.person[i] !== 1 || !GameObject.is(i, Civil)) continue;
    if (BandoState.ally[i] === 1 ? ours : police) continue;
    if (distance > kills) {
      if (distance < radius * IGNITE_REACH && rng() < IGNITE_SHARE) ignite(i, byPlayer);
      continue;
    }
    if (distance < radius * BURST_REACH) {
      // The nearer, the harder the kick: from twice the threshold at the middle to the threshold at the edge.
      const kick = GIB_KICK * (2 - distance / (radius * BURST_REACH));
      burstCivil(i, (dx / distance) * kick, (dy / distance) * kick, byPlayer);
    } else {
      // Thrown through the air (vuelos.js), harder the nearer.
      const kick = THROW_KICK * (1.4 - distance / kills);
      throwCivil(i, (dx / distance) * kick, (dy / distance) * kick, byPlayer);
    }
  }
  scare(x, y, SCARE.BLAST, byPlayer);
  Box2d.explode({ x, y, radius: radius * PUSH_REACH, impulsePerLength: IMPULSE_PER_LENGTH });
}
