// People a blast throws through the air, as LPC Blast throws them (lpcBlastScene.js's Person.launch and fly): the push
// slides the body along the floor (Box2D, with less damping in the air) while it flies on its Transform.z, a height with
// a vertical speed that gravity pulls down, playing blast_launch and then blast_fly, bleeding a streak behind it
// (gore.js's bleedInFlight). It lands dead (blast_land, a splash: bleedOnLanding), and its death ends as any other
// (civil.js's dyingStep: its body is stamped on the last frame). A person ticks every CIVIL_EVERY frames, too few for a
// flight: each one thrown gets a Vuelo, which flies it every frame and goes when it lands.

import { bleedInFlight, bleedOnLanding } from '../lpcBlastScene/gore.js';
import { PersonaState } from '../buenosAiresScene/town.js';
import { Civil, CivilState, DEATH, killCivil } from './civil.js';

const { Component, GameObject, LpcAnimComponent, RigidBody, Transform } = WEED;

/** LPC Blast's numbers: lift a px/s of kick, gravity (px of height/s²), damping in the air and on the floor (1/s). */
const LIFT_PER_KICK = 0.94;
const GRAVITY_Z = 960;
const AIR_DAMPING = 1.5;
const FLOOR_DAMPING = 3;
/** blast_launch at least this long, then blast_fly until it lands (ms). */
const LAUNCH_MS = 280;

/** A flight's person (an entity index) and how long it has flown (ms). */
export class VueloState extends Component {
  static ARRAY_SCHEMA = {
    person: Float32Array,
    flownMs: Float32Array,
  };
}

/**
 * Person `index` is killed by a blast's kick (kickX, kickY: px/s on the screen, away from the blast) and thrown through
 * the air. Without a Vuelo left in the pool it dies pushed, on the floor. False when it was dead already.
 */
export function throwCivil(index, kickX, kickY, byPlayer = true) {
  if (PersonaState.person[index] !== 1 || Transform.active[index] !== 1 || !GameObject.is(index, Civil)) return false;
  if (!killCivil(index, kickX, kickY, DEATH.THROWN, byPlayer)) return false;
  const kick = Math.sqrt(kickX * kickX + kickY * kickY);
  if (!Vuelo.spawn({ x: Transform.x[index], y: Transform.y[index], person: index })) {
    LpcAnimComponent.play(index, 'fall_backward', false);
    return true;
  }
  // It faces the way it flies (LPC Blast's awayFromBlast).
  LpcAnimComponent.setFacing(index, Math.atan2(kickY, kickX));
  CivilState.flying[index] = 1;
  CivilState.vz[index] = LIFT_PER_KICK * kick;
  RigidBody.setLinearDamping(index, AIR_DAMPING);
  RigidBody.setVelocity(index, kickX, kickY);
  RigidBody.sleeping[index] = 0;
  return true;
}

/** A thrown person's flight, every frame, until it lands. */
export class Vuelo extends GameObject {
  static components = [VueloState];

  onSpawned({ person = -1 } = {}) {
    VueloState.person[this.index] = person;
    VueloState.flownMs[this.index] = 0;
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    const p = VueloState.person[i];
    if (!(p >= 0) || Transform.active[p] !== 1 || CivilState.flying[p] !== 1) {
      this.despawn();
      return;
    }
    const ms = deltaTimeMs || 16.67;
    const s = ms * 0.001;
    const flown = (VueloState.flownMs[i] += ms);
    CivilState.vz[p] -= GRAVITY_Z * s;
    let z = Transform.z[p] + CivilState.vz[p] * s;
    const x = Transform.x[p];
    const y = Transform.y[p];
    if (z <= 0 && CivilState.vz[p] < 0) {
      // Down: a splash, blast_land, and its death goes on on the floor.
      bleedOnLanding({ x, y, vx: RigidBody.vx[p], vy: RigidBody.vy[p], impactSpeed: -CivilState.vz[p] });
      Transform.setZ(p, 0);
      CivilState.vz[p] = 0;
      CivilState.flying[p] = 0;
      CivilState.dyingMs[p] = 0;
      RigidBody.setLinearDamping(p, FLOOR_DAMPING);
      LpcAnimComponent.play(p, 'blast_land', false);
      this.despawn();
      return;
    }
    if (z < 0) z = 0;
    Transform.setZ(p, z);
    bleedInFlight({ x, y, z, vx: RigidBody.vx[p], vy: RigidBody.vy[p], vz: CivilState.vz[p], dtMs: ms });
    if (flown >= LAUNCH_MS && flown - ms < LAUNCH_MS) LpcAnimComponent.play(p, 'blast_fly', true);
  }
}
