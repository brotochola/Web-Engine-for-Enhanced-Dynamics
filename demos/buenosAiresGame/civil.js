// The barrio's people, as the Buenos Aires demo walks them (walkers.js's Caminante), with two changes: they are .lpc characters
// (demos/img/lpc), and they die. A bullet kills them, and so does a blast, a fire or the player's car when it comes
// fast enough (AutoJugador, as Car Scene's people are run over). The one hit plays a death (shot in the gut, knocked
// back, spun round, or a fall back or forward), and on its last frame becomes a stain on the floor: its body, lying,
// stamped into the decals, and the entity goes back to the pool: no sprite, no collider, nothing left to tick (as in
// Predators).
//
// The lying body is the character's own: every .lpc file carries its body cut into loose parts (`parts.blown`, the ones
// LPC Blast's gore throws: lpcBlastScene/gore.js), each a frame of the atlas the decals can stamp. Laid down as they
// sit on the standing body, turned a quarter, they are the person lying on its back or on its face.

import { Caminante } from '../buenosAiresScene/walkers.js';
import { META, PersonaState } from '../buenosAiresScene/town.js';
import { blownParts, burstIntoGibs } from '../lpcBlastScene/gore.js';
import { DEATH_BLOOD, DEATH_DROPS, DROP_SCALE, hitPerson } from './effects.js';
import { killed } from './busqueda.js';

const {
  Collider, Component, Decal, GameObject, LpcAnimComponent, ParticleEmitter, RigidBody, ShadowCaster,
  Transform, rng,
} = WEED;

const two = (k) => String(k).padStart(2, '0');
/** demos/img/lpc's everyday people: 22 men and 21 women, a man and a woman in turn. */
const ALL_CIVILIANS = Array.from({ length: 43 }, (_, k) => `${k % 2 ? 'w' : 'm'}${two((k >> 1) + 1)}`);
const ASKED = Number.parseInt(String(WEED.params?.get('lpcPeople') ?? ''), 10);
/** The characters the barrio's people are (?lpcPeople=1 to 43; 12 by default: each one loaded is about 1 MB). */
export const CIVILIANS = ALL_CIVILIANS.slice(0, Number.isFinite(ASKED) ? Math.min(Math.max(ASKED, 1), 43) : 12);
/** The police's characters (policia.js's officers), after the civilians in PEOPLE. */
export const POLICE_CHARACTERS = ['police-man', 'police-woman'];
/** Everyone a person can be: CivilState.character is an index in it. */
export const PEOPLE = [...CIVILIANS, ...POLICE_CHARACTERS];
/** The actions they play: the rest of their files' take no room in the atlas. */
export const CIVILIAN_ACTIONS = [
  'idle', 'walk', 'panic_run', 'die_shot_gut', 'die_shot_knockback', 'die_shot_spin', 'fall_forward', 'fall_backward',
];

/** How it dies, by what killed it (killCivil's `cause`). */
export const DEATH = { SHOT: 0, PUSHED: 1, BURNT: 2 };
const SHOT_DEATHS = ['die_shot_gut', 'die_shot_knockback', 'die_shot_spin'];
/** A death on its last frame is stamped, or after this long at the most (ms), whatever the action does. */
const DYING_MAX_MS = 2500;

/** Their size, of a 64 px LPC frame: as the demo's people, each a little taller or shorter. */
const SIZE_MIN = 0.56;
const SIZE_MORE = 0.08;
/** The walk's pace for its speed: the LPC walk plays at 1 for about 30 px/s at these sizes. */
const WALK_RATE_PER_SPEED = 1 / 30;

/**
 * Which character person i is (an index in CIVILIANS) and its size, for the body it leaves; and while it dies, how
 * long it has been dying and the way its body falls on the floor (a unit vector from the feet to the head) and which
 * of its sides shows (1 its front, lying on its back; 0 its back).
 */
export class CivilState extends Component {
  static ARRAY_SCHEMA = {
    character: Uint8Array,
    /** 1 for a police officer (policia.js's Policia). */
    officer: Uint8Array,
    size: Float32Array,
    dying: Uint8Array,
    dyingMs: Float32Array,
    fallX: Float32Array,
    fallY: Float32Array,
    faceUp: Uint8Array,
  };
}

/**
 * The body of `character` stamped lying on the floor, its middle at (x, y) (where an .lpc death's last frame lays it:
 * over the anchor) and its head along (fallX, fallY) (a unit vector on the floor), `size` its scale: its parts as they
 * sit on the standing body seen from the front (`down`, lying on its back) or from behind (`up`, on its face), laid along
 * that way. Up and down the screen the floor is drawn SYN deep. False when the character has no parts.
 */
export function stampLyingBody(character, faceUp, x, y, fallX, fallY, size) {
  const pieces = blownParts(character, faceUp ? 'down' : 'up');
  if (pieces.length === 0) return false;
  // Across the body: the floor's perpendicular to its length.
  const acrossX = -fallY;
  const acrossY = fallX;
  // A piece drawn upright turns to lie along the body as the screen shows it.
  const rotation = Math.atan2(fallY * META.SYN, fallX) + Math.PI / 2;
  let top = 0;
  for (const piece of pieces) if (piece.y < top) top = piece.y;
  for (const piece of pieces) {
    // py is negative up the body: from the middle (half the body up) toward the head.
    const along = (top / 2 - piece.y) * size;
    const across = piece.x * size;
    Decal.stamp({
      texture: piece.texture,
      x: x + fallX * along + acrossX * across,
      y: y + (fallY * along + acrossY * across) * META.SYN,
      scaleX: size,
      scaleY: size,
      rotation,
    });
  }
  return true;
}

/**
 * Person `index` is killed: blood, and its death starts (Civil.tick plays it and stamps the body at its end). The
 * person stops being one at once (cars, bullets and blasts leave it be) and its body stops blocking. (dirX, dirY) is the
 * way it was pushed (from the shooter, the car, the blast; px/s, or any length): it faces where the push came from and
 * falls the other way; with no push it falls any way. A car's or a blast's push also throws blood along it. False when
 * it was already dead (two bullets, or a bullet and a bumper, in one frame).
 */
export function killCivil(index, dirX = 0, dirY = 0, cause = DEATH.SHOT, byPlayer = true) {
  if (PersonaState.person[index] !== 1 || Transform.active[index] !== 1) return false;
  PersonaState.person[index] = 0;
  if (byPlayer) killed(CivilState.officer[index] === 1);
  const x = Transform.x[index];
  const y = Transform.y[index];
  ParticleEmitter.emitPreset(DEATH_BLOOD, x, y, 8, DEATH_DROPS.min + Math.floor(rng() * (DEATH_DROPS.max - DEATH_DROPS.min + 1)));
  if (cause === DEATH.PUSHED && (dirX || dirY)) {
    ParticleEmitter.emit({
      count: 60 + Math.floor(rng() * 60),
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
      scale: DROP_SCALE,
      alpha: { min: 0.4, max: 0.9 },
      tint: { min: 0xaaaaaa, max: 0xffffff },
      stayOnTheFloor: true,
    });
  }
  // The way it falls, on the floor (the screen's y over SYN).
  let fallX = dirX;
  let fallY = dirY / META.SYN;
  let length = Math.sqrt(fallX * fallX + fallY * fallY);
  if (!(length > 0)) {
    const angle = rng() * Math.PI * 2;
    fallX = Math.cos(angle);
    fallY = Math.sin(angle);
    length = 1;
  }
  fallX /= length;
  fallY /= length;
  // It falls back, away from what hit it, mostly; now and then forward, on its face.
  const forward = cause !== DEATH.SHOT && rng() < 0.25;
  const action = cause === DEATH.SHOT ? SHOT_DEATHS[Math.floor(rng() * SHOT_DEATHS.length)] : forward ? 'fall_forward' : 'fall_backward';
  CivilState.dying[index] = 1;
  CivilState.dyingMs[index] = 0;
  CivilState.fallX[index] = fallX;
  CivilState.fallY[index] = fallY;
  CivilState.faceUp[index] = forward ? 0 : 1;
  // Facing what hit it (falling back) or the way it goes (falling forward).
  LpcAnimComponent.setFacing(index, forward ? Math.atan2(fallY, fallX) : Math.atan2(-fallY, -fallX));
  LpcAnimComponent.setPlaybackRate(index, 1);
  LpcAnimComponent.play(index, action, false);
  Collider.setIsTrigger(index, 1);
  return true;
}

/** A kick (px/s) past which a blast tears a person apart rather than throwing them down (LPC Blast's threshold). */
export const GIB_KICK = 400;

/**
 * Person `index` blown apart, as in LPC Blast (lpcBlastScene/gore.js): its parts, bits of guts and its blood fly along
 * the kick (kickX, kickY: px/s, away from the blast) and stay on the floor as stains; no body, no death to play.
 * @returns {boolean} whether it was alive to burst
 */
export function burstCivil(index, kickX, kickY, byPlayer = true) {
  if (PersonaState.person[index] !== 1 || Transform.active[index] !== 1) return false;
  PersonaState.person[index] = 0;
  if (byPlayer) killed(CivilState.officer[index] === 1);
  burstIntoGibs({
    x: Transform.x[index],
    y: Transform.y[index],
    z: Transform.z[index] || 0,
    character: PEOPLE[CivilState.character[index]] ?? PEOPLE[0],
    direction: LpcAnimComponent.directionName(index) || 'down',
    kickX,
    kickY,
    gibKick: GIB_KICK,
    size: CivilState.size[index] || SIZE_MIN,
  });
  CivilState.dying[index] = 0;
  GameObject.despawn(index);
  return true;
}

/** Person `index`, dying, on the last frame of its death (or past DYING_MAX_MS): its body stamped, the entity gone. */
function endOfDeath(index) {
  const character = PEOPLE[CivilState.character[index]] ?? PEOPLE[0];
  // The way the drawn body lies: along the side the character was drawn from (an .lpc character has four), back from
  // it when it fell back, toward it when it fell forward.
  const side = LpcAnimComponent.directionName(index);
  let fallX = side === 'left' ? -1 : side === 'right' ? 1 : 0;
  let fallY = side === 'up' ? -1 : side === 'down' ? 1 : 0;
  if (fallX === 0 && fallY === 0) {
    fallX = CivilState.fallX[index];
    fallY = CivilState.fallY[index];
  } else if (CivilState.faceUp[index] === 1) {
    fallX = -fallX;
    fallY = -fallY;
  }
  stampLyingBody(character, CivilState.faceUp[index] === 1, Transform.x[index], Transform.y[index], fallX, fallY,
    CivilState.size[index] || SIZE_MIN);
  CivilState.dying[index] = 0;
  GameObject.despawn(index);
}

export class Civil extends Caminante {
  // The demo's person (its walk, its waits), drawn as an .lpc character instead of a sheet.
  static components = [LpcAnimComponent, CivilState];

  /** The action it plays ('' none yet): play() only when it changes. */
  action = '';

  dressUp() {
    const index = this.index;
    const character = Math.floor(rng() * CIVILIANS.length);
    const size = SIZE_MIN + rng() * SIZE_MORE;
    CivilState.character[index] = character;
    CivilState.officer[index] = 0;
    CivilState.size[index] = size;
    LpcAnimComponent.setAsset(index, CIVILIANS[character], 'idle');
    LpcAnimComponent.setFacingFrom(index, 'manual');
    LpcAnimComponent.setFacing(index, Math.PI / 2); // facing the camera
    ShadowCaster.setFootLength(index, 3);
    Collider.setIsTrigger(index, 0);
    CivilState.dying[index] = 0;
    this.setScale(size, size);
    this.action = '';
  }

  /** Dying, it plays its death and slides to a stop; at the death's last frame its body goes to the floor. */
  tick(dtRatio, deltaTime) {
    const index = this.index;
    if (CivilState.dying[index] !== 1) {
      super.tick(dtRatio, deltaTime);
      return;
    }
    this.addAcceleration(-RigidBody.vx[index] * 4, -RigidBody.vy[index] * 4);
    CivilState.dyingMs[index] += deltaTime || 33;
    const done = LpcAnimComponent.currentFrame(index) >= LpcAnimComponent.frameCount(index);
    if (done || CivilState.dyingMs[index] >= DYING_MAX_MS) endOfDeath(index);
  }

  standingLook() {
    this.animation = 0;
    this.play('idle');
    LpcAnimComponent.setPlaybackRate(this.index, 1);
  }

  walkingLook() {
    const index = this.index;
    const vx = RigidBody.vx[index];
    const vy = RigidBody.vy[index];
    LpcAnimComponent.setFacing(index, Math.atan2(vy / META.SYN, vx));
    this.animation = 1;
    this.play('walk');
    LpcAnimComponent.setPlaybackRate(index, Math.sqrt(vx * vx + vy * vy) * WALK_RATE_PER_SPEED);
  }

  play(action) {
    if (this.action === action) return;
    this.action = action;
    LpcAnimComponent.play(this.index, action, true);
  }

  onGotShot(damage, hitX, hitY, ownerId) {
    if (PersonaState.person[this.index] !== 1) return;
    hitPerson(this.x, this.y, ownerId);
    // Pushed away from the shooter.
    const shooter = ownerId >= 0 && Transform.active[ownerId] === 1;
    // The police's stray bullets are not the player's doing.
    const byPlayer = !(shooter && CivilState.officer[ownerId] === 1);
    killCivil(this.index, shooter ? this.x - Transform.x[ownerId] : 0, shooter ? this.y - Transform.y[ownerId] : 0, DEATH.SHOT, byPlayer);
  }
}
