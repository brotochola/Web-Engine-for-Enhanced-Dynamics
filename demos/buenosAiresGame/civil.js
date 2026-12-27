// The barrio's people, walking the Buenos Aires demo's errands (walkers.js's Caminante's, by index), with changes: they are .lpc characters
// (demos/img/lpc), and they die. A bullet kills them, and so does a blast, a fire or the player's car when it comes
// fast enough (AutoJugador, as Car Scene's people are run over). The one hit plays a death (shot in the gut, knocked
// back, spun round, or a fall back or forward), and on its last frame becomes a stain on the floor: its body, lying,
// stamped into the decals, and the entity goes back to the pool: no sprite, no collider, nothing left to tick (as in
// Predators).
//
// The lying body is the character's own: every .lpc file carries its body cut into loose parts (`parts.blown`, the ones
// LPC Blast's gore throws: lpcBlastScene/gore.js), each a frame of the atlas the decals can stamp. Laid down as they
// sit on the standing body, turned a quarter, they are the person lying on its back or on its face.

import { TUNE } from './ajustes.js';
import { PERSON_RADIUS, WALK_FIELDS } from '../buenosAiresScene/walkers.js';
import { META, AutoState, PersonaState } from '../buenosAiresScene/town.js';
import { metresPerWorldPx } from '../buenosAiresScene/traffic.js';
import { blownParts, burstIntoGibs } from '../lpcBlastScene/gore.js';
import { DEATH_BLOOD, DEATH_DROPS, DROP_SCALE, hitPerson } from './effects.js';
import { BandoState, LAYER, byPlayerSide, hurtPlayer, killed, playerHealth, playerIndex } from './busqueda.js';
import { dropWeapon } from './armasTiradas.js';
import { WEAPONS, fire } from './armas.js';
import { actionsOf } from './animacion.js';
import { dropMoney } from './plata.js';
import { ENEMY_DOT, addDot, showDot } from './marcas.js';
import { WHOLE, takeHealth } from './vida.js';

const {
  Collider, Component, Decal, FSM, FSMState, GameObject, Grid, LpcAnimComponent, NavGrid, ParticleEmitter, Ray, RigidBody,
  ShadowCaster, Time, Transform, rng,
} = WEED;
/** Ids out of Grid.overlapCircle (nothing allocated a call). */
const NEAR_SCARE = new Int32Array(1024);
/** Ids out of Grid.overlapCircle (nothing allocated a call). */
const NEAR_COVER = new Int32Array(1024);
const NEAR_PUNCH = new Int32Array(64);
const NEAR_LANE = new Int32Array(512);

const two = (k) => String(k).padStart(2, '0');
/** The game's everyday people (demos/img/lpc): 15 men and 15 women, a man and a woman in turn. */
// facu, 2026-12-17: the people wear no red (red is the player's side): c01 to c30, made for the game (characters.lpc).
const ALL_CIVILIANS = Array.from({ length: 30 }, (_, k) => `c${two(k + 1)}`);
const ASKED = Number.parseInt(String(WEED.params?.get('lpcPeople') ?? ''), 10);
/** The characters the barrio's people are (?lpcPeople=1 to 30; 12 by default: each one loaded is about 1 MB). */
export const CIVILIANS = ALL_CIVILIANS.slice(0, Number.isFinite(ASKED) ? Math.min(Math.max(ASKED, 1), ALL_CIVILIANS.length) : 12);
/** The police's characters (policia.js's officers), after the civilians in PEOPLE. */
export const POLICE_CHARACTERS = ['police-man', 'police-woman'];
/** The riot police (policia.js, from 4 stars): helmet and armour, made for the game. After the police in PEOPLE. */
export const RIOT_CHARACTERS = ['riot-man', 'riot-woman'];
/**
 * The characters that carry guns (the armed civilians here, the player's allies in aliados.js): loaded as their own
 * assets, with the guns' poses (GUN_PEOPLE_ACTIONS), after the civilians and the police in PEOPLE.
 */
export const GUN_CHARACTERS = ['c05', 'c10', 'c17', 'c22'];
export const GUN_ASSETS = GUN_CHARACTERS.map((name) => `armado-${name}`);
/** The player's allies (aliados.js): all in red, as the player (red01 to red08). */
export const RED_CHARACTERS = Array.from({ length: 8 }, (_, k) => `red${two(k + 1)}`);
export const RED_ASSETS = RED_CHARACTERS.map((name) => `aliado-${name}`);
/** Everyone a person can be: CivilState.character is an index in it. */
export const PEOPLE = [...CIVILIANS, ...POLICE_CHARACTERS, ...RIOT_CHARACTERS, ...GUN_ASSETS, ...RED_ASSETS];
/** The actions they play: the rest of their files' take no room in the atlas. */
export const CIVILIAN_ACTIONS = [
  'idle', 'walk', 'panic_run', 'die_shot_gut', 'die_shot_knockback', 'die_shot_spin', 'fall_forward', 'fall_backward',
  'blast_launch', 'blast_fly', 'blast_land',
];

/** How it dies, by what killed it (killCivil's `cause`). */
export const DEATH = { SHOT: 0, PUSHED: 1, BURNT: 2, THROWN: 3 };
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
    /** The action it plays now (a number of ACTIONS, 0 none yet). */
    action: Uint8Array,
    // Innate: how brave (0 to 1: how easily scared, whether it fights), its top speed (px/s), how hard it hits, how
    // long it can run (s), whether it glances back as it runs.
    courage: Float32Array,
    maxSpeed: Float32Array,
    strength: Float32Array,
    stamina: Float32Array,
    looksBack: Uint8Array,
    // Now: fear and rage (0 to 1), health (vida.js), breath left (s), the last threat it noticed (where, when),
    // when it next glances back (or punches).
    fear: Float32Array,
    rage: Float32Array,
    health: Int32Array,
    breath: Float32Array,
    threatX: Float32Array,
    threatY: Float32Array,
    threatMs: Float32Array,
    glanceMs: Float32Array,
    /** Innate: what it does when terrified (STYLE: run, hands up, cower, hide behind a car). */
    style: Uint8Array,
    /** The sidewalk field it runs away along (a number of WALK_FIELDS; NO_FIELD straight away), the car it hides behind. */
    fleeField: Uint8Array,
    coverCar: Float32Array,
    /** 1 while it burns (quemados.js's Llamas runs it then, not its machine); 1 once burnt, for its dark body. */
    burning: Uint8Array,
    burnt: Uint8Array,
    /** 1 for a mission's person (misiones.js): the crowd does not send it home. */
    keep: Uint8Array,
    /** The gun it carries and drops when it dies (armasTiradas.js): WEAPONS' index + 1, 0 none. */
    armed: Uint8Array,
    /** Its dot over the head (marcas.js: red enemy, green ally), a decoration index; -1 none yet. */
    dot: Int32Array,
    /** 1 while a blast throws it through the air (vuelos.js's Vuelo flies it: Transform.z, and vz px of height/s). */
    flying: Uint8Array,
    vz: Float32Array,
  };
}

/** What a person does when terrified (CivilState.style), born with it, by its courage and speed (bornAs). */
export const STYLE = Object.freeze({ RUN: 0, HANDS_UP: 1, COWER: 2, COVER: 3 });
/** A burnt body is stamped this dark (and the burning darken to it). */
export const BURNT_TINT = 0x4a4a4a;

/**
 * The body of `character` stamped lying on the floor, its middle at (x, y) (where an .lpc death's last frame lays it:
 * over the anchor) and its head along (fallX, fallY) (a unit vector on the floor), `size` its scale: its parts as they
 * sit on the standing body seen from the front (`down`, lying on its back) or from behind (`up`, on its face), laid along
 * that way. Up and down the screen the floor is drawn SYN deep. False when the character has no parts.
 */
export function stampLyingBody(character, faceUp, x, y, fallX, fallY, size, tint = 0xffffff) {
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
      tint,
    });
  }
  return true;
}

/**
 * Person `index` stops being one. True for one caller alone, though a blast and a bumper get there in the same instant on
 * two logic workers: read and written in one step (compareExchange), it dies once, counts once and drops its money once.
 */
const stopBeingOne = (index) => Transform.active[index] === 1 && Atomics.compareExchange(PersonaState.person, index, 1, 0) === 1;

/**
 * Person `index` is killed: blood, and its death starts (Civil.tick plays it and stamps the body at its end). The
 * person stops being one at once (cars, bullets and blasts leave it be) and its body stops blocking. (dirX, dirY) is the
 * way it was pushed (from the shooter, the car, the blast; px/s, or any length): it faces where the push came from and
 * falls the other way; with no push it falls any way. A car's or a blast's push also throws blood along it. False when
 * it was already dead (two bullets, or a bullet and a bumper, in one frame).
 */
export function killCivil(index, dirX = 0, dirY = 0, cause = DEATH.SHOT, byPlayer = true) {
  if (!stopBeingOne(index)) return false;
  showDot(CivilState.dot[index], false);
  // Its last steering stops pushing it (a person that ticks every CIVIL_EVERY frames keeps its push till then).
  RigidBody.ax[index] = 0;
  RigidBody.ay[index] = 0;
  if (byPlayer) killed(CivilState.officer[index] === 1);
  const x = Transform.x[index];
  const y = Transform.y[index];
  dropMoney(x, y, CivilState.officer[index] === 1);
  if (CivilState.armed[index] > 0) dropWeapon(x, y, CivilState.armed[index] - 1);
  CivilState.armed[index] = 0;
  // Those round it see it.
  scare(x, y, SCARE.DEATH, byPlayer);
  CivilState.burning[index] = 0;
  if (cause !== DEATH.BURNT) ParticleEmitter.emitPreset(DEATH_BLOOD, x, y, 8, DEATH_DROPS.min + Math.floor(rng() * (DEATH_DROPS.max - DEATH_DROPS.min + 1)));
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
  const forward = cause !== DEATH.SHOT && cause !== DEATH.THROWN && rng() < 0.25;
  const action = cause === DEATH.SHOT ? SHOT_DEATHS[Math.floor(rng() * SHOT_DEATHS.length)]
    : cause === DEATH.THROWN ? 'blast_launch' : forward ? 'fall_forward' : 'fall_backward';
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
  if (!stopBeingOne(index)) return false;
  if (byPlayer) killed(CivilState.officer[index] === 1);
  dropMoney(Transform.x[index], Transform.y[index], CivilState.officer[index] === 1);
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
    CivilState.size[index] || SIZE_MIN, CivilState.burnt[index] === 1 ? BURNT_TINT : 0xffffff);
  CivilState.dying[index] = 0;
  GameObject.despawn(index);
}

// ---------------------------------------------------------------------------------------------------------------------
// How a person behaves: what it is (innate, CivilState: courage, top speed, strength, stamina, whether it looks back) and
// how it is now (fear, rage, health, breath left, the last threat it noticed), and a state machine (CivilFSM) on them:
//
//   PASEAR   the demo's errands: a walk along a sidewalk field, a rest, another field; it waits at the kerb for cars.
//   MIRAR    something happened, not near enough to run: it stops and looks that way a while.
//   HUIR     it runs away from the threat as fast as it can while its breath lasts, then jogs; some glance back at it
//            as they run (run_look_*), now and then.
//   PELEAR   brave and angry enough, it runs at the player and punches (the player on foot only).
//   RENDIRSE terrified near the threat, one born to give up (STYLE.HANDS_UP) puts its hands up, standing or on its knees.
//   AGACHARSE terrified, one born to cower (STYLE.COWER) crouches where it is and covers its head.
//   REFUGIARSE one born to hide (STYLE.COVER) runs to the far side of a stopped car near it and crouches there.
//
// Terrified (fear past RUN_FEAR), each does what it was born to (STYLE, from its courage and speed) where it can: the
// rest run (HUIR) along the sidewalks' flowfields (WALK_FIELDS: the one that leads most away from the threat), round the
// houses. Once the fear eases, those who froze or hid get up and run.
//
// They tick every CIVIL_EVERY frames (a crowd of hundreds): each tick sets the velocity to keep until the next one and
// the push that holds it against the damping (go()). One on fire is run by its fire (quemados.js), not by its machine.
//
// Violence (a shot, a blast, a death, a crash) scares the people round it (scare()): fear grows by how near and how loud,
// less in the brave; the brave grow angry at the player instead. Fear and rage fade with time. The machines tick from
// Civil's static tickAll (FSM.tickAll), with no instance; a dying person skips them and dies (dyingStep).
// ---------------------------------------------------------------------------------------------------------------------

/** What scares how much (scare()'s strength) and how far (px). */
export const SCARE = Object.freeze({
  SHOT: { radius: 380, strength: 0.6 },
  POLICE_SHOT: { radius: 300, strength: 0.35 },
  DEATH: { radius: 220, strength: 0.9 },
  BLAST: { radius: 900, strength: 1.6 },
  CRASH: { radius: 200, strength: 0.4 },
  BURNING: { radius: 160, strength: 0.45 },
});
/** Fear and rage fade this much a second. */
const FEAR_FADE = 0.06;
const RAGE_FADE = 0.04;
/** Fear past these: it runs, or it looks. Rage past this (and fear under RUN_FEAR): it fights. */
const LOOK_FEAR = 0.12;
/** It stops running once fear is under this and it is this far from the threat (px). */
const SAFE_FEAR = 0.18;
const SAFE_PX = 420;
/** A punch: this near (px), this often (ms), this much of the player's health times its strength. */
const PUNCH_PX = 13;
/** A glance back while it runs: every 1.2 to 3 s, for 0.7 s. */
const GLANCE_EVERY_MS = 1200;
const GLANCE_MORE_MS = 1800;
const GLANCE_MS = 700;
/** Out of breath it runs at this share of its top speed; breath comes back at this share of the time it ran. */
const WINDED_SHARE = 0.45;
/** facu, 2026-12-17: people walk 1.5 times as fast as the demo's, and run twice as fast as they did. */
export const WALK_PACE = 1.5;
export const RUN_PACE = 2;
/** The run plays at 1 for this many px/s (its playback rate follows the speed, at most RUN_RATE_MOST). */
const RUN_RATE_SPEED = 110;
const RUN_RATE_MOST = 2.4;
const BREATH_BACK = 0.5;
/** People see their neighbours within this (px): keeping apart, the cars at the kerb. */
const SIGHT_PX = 52;
const MOVING_CAR_SPEED = 20;
/** People tick this often (frames): Civil.tickInterval. */
export const CIVIL_EVERY = 30;
/** A tick's seconds at dtRatio 1. */
const TICK_S = CIVIL_EVERY / 60;
/** The body's linear damping (setUpBody): go() pushes against it. */
const DAMPING = 3;
/** Near the threat this (px), one born to give up does; terrified past COWER_FEAR, one born to cower does. */
const SURRENDER_PX = 220;
const COWER_FEAR = 0.55;
/** Frozen or hidden, it gets up and runs once its fear is under this. */
const GET_UP_FEAR = 0.3;
/** One born to hide looks for a stopped car this near (px), and crouches this far past its side. */
const COVER_SEEK_PX = 220;
const COVER_GAP = 9;
/** Running along a field: it keeps it while it leads at least this much away (a cosine), and takes one only past FIELD_LEAST. */
const FIELD_KEEP = 0.1;
const FIELD_LEAST = 0.2;
export const NO_FIELD = 255;
const LOOK_FOR_CARS_PX = 160;
const KERB_LOOKAHEAD_M = 1.2;

/** Every action a person plays, by number (CivilState.action); its atlas loads these. */
export const ACTIONS = [
  '', 'idle', 'walk', 'run', 'panic_run', 'run_look_up', 'run_look_left', 'run_look_down', 'run_look_right', '1h_slash',
  'idle_look_up', 'idle_look_left', 'idle_look_down', 'idle_look_right', 'hands_up', 'kneel_hands_up', 'cower',
];
const A = Object.fromEntries(ACTIONS.map((name, k) => [name, k]));
const SIDES = ['right', 'down', 'left', 'up'];
CIVILIAN_ACTIONS.push(...ACTIONS.filter((name) => name && !CIVILIAN_ACTIONS.includes(name)));
/** Every action of a character that carries guns: a civilian's, the guns' poses and the punches. */
/** The long guns' butt strokes (the allies hit with them up close, aliados.js's DEFENDER). */
export const GUN_BUTTS = Object.freeze({ ak47: 'ak47_butt', m16: 'm16_butt', shotgun: 'shotgun_butt' });
export const GUN_PEOPLE_ACTIONS = [...new Set([...CIVILIAN_ACTIONS, ...actionsOf(['pistol', 'ak47', 'm16', 'shotgun', 'bazooka']), ...Object.values(GUN_BUTTS), 'throw'])];

/** The number of `name` in ACTIONS (added at the end when it is not there yet: the police's and the allies' poses). */
/**
 * Whether a shot by `shooter` along the unit vector (ux, uy) could hit someone `spares(t)` says to keep alive: anyone
 * from its muzzle to `reach` px ahead and within LANE_PX of the line, wider the farther by `spread` radians (the gun's
 * scatter). `also` (an index, -1 none) is looked at too, in case the grid does not hold it (the player).
 */
export function friendInLane(shooter, ux, uy, reach, spread, spares, also = -1) {
  const x = Transform.x[shooter];
  const y = Transform.y[shooter];
  const half = reach * 0.5;
  const count = Math.min(NEAR_LANE.length, Grid.overlapCircle(x + ux * half, y + uy * half, half + LANE_PX, NEAR_LANE));
  for (let k = -1; k < count; k++) {
    const t = k < 0 ? also : NEAR_LANE[k];
    if (t < 0 || t === shooter || Transform.active[t] !== 1 || !spares(t)) continue;
    const dx = Transform.x[t] - x;
    const dy = Transform.y[t] - y;
    const along = dx * ux + dy * uy;
    if (along < -PERSON_RADIUS || along > reach) continue;
    const across = Math.abs(dx * uy - dy * ux);
    if (across < LANE_PX + Math.max(0, along) * spread) return true;
  }
  return false;
}
/** How near the line of a shot (px) someone counts as in it: a body and a little more. */
const LANE_PX = 12;

/** Whether `t` is the town's (a civilian or an officer, alive, not one of the player's allies): the police spare them. */
export function ofTheTown(t) {
  return PersonaState.person[t] === 1 && GameObject.is(t, Civil) && BandoState.ally[t] !== 1;
}

/** Whether `owner` (a bullet's or a blast's) is an officer: the police never kill the town (facu, 2026-12-18). */
export function byPolice(owner) {
  return owner >= 0 && Transform.active[owner] === 1 && CivilState.officer[owner] === 1 && BandoState.ally[owner] !== 1
    && GameObject.is(owner, Civil);
}

export function actionId(name) {
  const k = ACTIONS.indexOf(name);
  return k >= 0 ? k : ACTIONS.push(name) - 1;
}
const PISTOL_RUN = actionId('pistol_run');
const PISTOL_AIM = actionId('pistol_aim');
const PISTOL_SHOOT = actionId('pistol_shoot');

const _way = { x: 0, y: 0 };
/** A flowfield's direction, filled by NavGrid.sampleStaticFlowfield: [0] x, [1] y. */
const _street = new Float64Array(2);

/**
 * The flowfields the people sample every tick, by handle, not by name: WALK_FIELDS' by their number, then the
 * streets' ('calles', at STREETS_FIELD). A handle is this thread's and lasts until the scene unloads, so Civil's class
 * field (fieldHandles) fills the table on every logic worker's copy of a Civil, on each load.
 */
const FIELD_HANDLES = new Int32Array(WALK_FIELDS.length + 1).fill(-1);
const STREETS_FIELD = WALK_FIELDS.length;

/** This thread's handles into FIELD_HANDLES (Civil's class field asks for them). */
function lookUpFieldHandles() {
  for (let k = 0; k < WALK_FIELDS.length; k++) FIELD_HANDLES[k] = NavGrid.getStaticFlowfieldHandle(WALK_FIELDS[k]);
  FIELD_HANDLES[STREETS_FIELD] = NavGrid.getStaticFlowfieldHandle('calles');
  return FIELD_HANDLES;
}
const _flee = { x: 0, y: 0 };

/** The screen side (right, down, left, up) of a way on the floor. */
function sideOf(dx, dy) {
  const angle = Math.atan2(dy / META.SYN, dx);
  return SIDES[(Math.round(angle / (Math.PI / 2)) + 4) % 4];
}

/** Person i plays `action` (a number of ACTIONS) if it is not already; `loop` unless a one-off. */
export function playAction(i, action, loop = true) {
  if (CivilState.action[i] === action) return;
  CivilState.action[i] = action;
  LpcAnimComponent.play(i, ACTIONS[action], loop);
}

/** Person i faces the way it moves (on the floor) and plays `action` at its pace. */
function moveLook(i, action, ratePerSpeed) {
  const vx = RigidBody.vx[i];
  const vy = RigidBody.vy[i];
  const speed = Math.sqrt(vx * vx + vy * vy);
  if (speed < 4) {
    playAction(i, A.idle);
    LpcAnimComponent.setPlaybackRate(i, 1);
    return;
  }
  LpcAnimComponent.setFacing(i, Math.atan2(vy / META.SYN, vx));
  playAction(i, action);
  LpcAnimComponent.setPlaybackRate(i, Math.min(2.2, speed * ratePerSpeed));
}

/**
 * Person i goes at velocity (vx, vy) (screen px/s) until its next tick: that velocity now, and the push that holds it
 * against the damping (with no push it would be down to a fifth of it by the next tick).
 */
export function go(i, vx, vy) {
  RigidBody.setVelocity(i, vx, vy);
  RigidBody.addAcceleration(i, vx * DAMPING, vy * DAMPING);
  if (vx || vy) RigidBody.sleeping[i] = 0;
}

/** go() at (wantX, wantY) on the floor (px/s; up and down the screen it covers the floor's SYN of it). */
function steer(i, wantX, wantY) {
  go(i, wantX, wantY * META.SYN);
}

/**
 * Something violent at (x, y) (SCARE's kinds): the people within its radius take fear by how near (less the braver
 * they are), the brave take rage instead when the player did it, and all of them now know where it was.
 * `byPlayer`: the player did it (a fight is with the player only).
 */
export function scare(x, y, kind, byPlayer = true) {
  const { radius, strength } = kind;
  const nearCount = Math.min(NEAR_SCARE.length, Grid.overlapCircle(x, y, radius, NEAR_SCARE));
  const near = NEAR_SCARE;
  const now = Time.simNowMs;
  for (let k = 0; k < nearCount; k++) {
    const i = near[k];
    if (PersonaState.person[i] !== 1 || CivilState.officer[i] === 1 || CivilState.dying[i] === 1) continue;
    if (!(CivilState.maxSpeed[i] > 0)) continue; // not one of ours (the player)
    if (BandoState.ally[i] === 1) continue; // the player's allies are not scared (aliados.js)
    const dx = Transform.x[i] - x;
    const dy = Transform.y[i] - y;
    const closeness = 1 - Math.sqrt(dx * dx + dy * dy) / radius;
    if (closeness <= 0) continue;
    const hit = strength * closeness;
    const courage = CivilState.courage[i];
    CivilState.fear[i] = Math.min(1, CivilState.fear[i] + hit * (1.25 - courage));
    if (byPlayer) CivilState.rage[i] = Math.min(1, CivilState.rage[i] + hit * courage * courage * 1.5);
    CivilState.threatX[i] = x;
    CivilState.threatY[i] = y;
    CivilState.threatMs[i] = now;
  }
}

/** A punch reaches a body this far ahead of the puncher's feet (px), within PUNCH_REACH_RADIUS of that point. */
const PUNCH_AHEAD = 9;
const PUNCH_REACH_RADIUS = 9;

/**
 * Entity `puncher` at (x, y) punches along (ux, uy) (a unit vector on the screen): the first living person there (not the
 * puncher, not on `spare`'s side: 1 spares the player's allies and the player, 0 no one) takes `damage` of its health
 * (1: all of it) and bleeds; at 0 it dies, thrown back the way of the punch. The player's or an ally's
 * punch (`byPlayer`) angers who it hits. The one hit, or -1.
 */
export function punchAt(puncher, x, y, ux, uy, damage, byPlayer, spare = 1) {
  const count = Math.min(NEAR_PUNCH.length, Grid.overlapCircle(x + ux * PUNCH_AHEAD, y + uy * PUNCH_AHEAD, PUNCH_REACH_RADIUS, NEAR_PUNCH));
  const player = playerIndex();
  for (let k = 0; k < count; k++) {
    const i = NEAR_PUNCH[k];
    if (i === puncher || PersonaState.person[i] !== 1 || CivilState.dying[i] === 1) continue;
    if (i === player) {
      if (spare === 1) continue;
      hitPerson(Transform.x[i], Transform.y[i], puncher);
      hurtPlayer(damage * 0.1);
      return i;
    }
    if (!(CivilState.maxSpeed[i] > 0)) continue;
    if (spare === 1 && BandoState.ally[i] === 1) continue;
    hitPerson(Transform.x[i], Transform.y[i], puncher);
    if (takeHealth(CivilState.health, i, damage) <= 0) {
      killCivil(i, ux, uy, DEATH.SHOT, byPlayer);
      return i;
    }
    RigidBody.addVelocity(i, ux * 60, uy * 60);
    if (byPlayer && BandoState.ally[i] !== 1) {
      CivilState.rage[i] = Math.min(1, CivilState.rage[i] + 0.4 * CivilState.courage[i]);
      CivilState.fear[i] = Math.min(1, CivilState.fear[i] + 0.5 * (1.25 - CivilState.courage[i]));
      CivilState.threatX[i] = x;
      CivilState.threatY[i] = y;
      CivilState.threatMs[i] = Time.simNowMs;
    }
    return i;
  }
  return -1;
}

/** Fear, rage and breath for `seconds`; the way to the threat in _way (a unit vector), its distance returned. */
function feel(i, seconds) {
  CivilState.fear[i] = Math.max(0, CivilState.fear[i] - FEAR_FADE * seconds);
  CivilState.rage[i] = Math.max(0, CivilState.rage[i] - RAGE_FADE * seconds);
  const dx = CivilState.threatX[i] - Transform.x[i];
  const dy = CivilState.threatY[i] - Transform.y[i];
  const distance = Math.sqrt(dx * dx + dy * dy) || 1;
  _way.x = dx / distance;
  _way.y = dy / distance;
  return distance;
}

/** What it should be doing now, from how it feels and how far the threat is (px): the state, or null to stay. */
function mood(i, fsm, distance) {
  const fear = CivilState.fear[i];
  if (fear > TUNE.runFear) return terrified(i, fsm, distance);
  const target = playerIndex();
  if (CivilState.rage[i] > TUNE.fightRage && target >= 0 && AutoState.car[target] !== 1 && playerHealth() > 0) return fsm.states.PELEAR;
  if (fear > LOOK_FEAR) return fsm.states.MIRAR;
  return null;
}

/** Terrified: what it was born to do, where it can (a car to hide behind, the threat near enough to give up to); else it runs. */
function terrified(i, fsm, distance) {
  switch (CivilState.style[i]) {
    case STYLE.HANDS_UP:
      if (distance < SURRENDER_PX) return fsm.states.RENDIRSE;
      break;
    case STYLE.COWER:
      if (CivilState.fear[i] > COWER_FEAR) return fsm.states.AGACHARSE;
      break;
    case STYLE.COVER: {
      const car = findCover(i);
      if (car >= 0) {
        CivilState.coverCar[i] = car;
        return fsm.states.REFUGIARSE;
      }
      break;
    }
    default:
  }
  return fsm.states.HUIR;
}

/** Whether car `car` still is one to hide behind: there, stopped, not the player's. */
function coverStillThere(car) {
  if (!(car >= 0) || Transform.active[car] !== 1 || AutoState.car[car] !== 1 || car === playerIndex()) return false;
  const vx = RigidBody.vx[car];
  const vy = RigidBody.vy[car];
  return vx * vx + vy * vy < MOVING_CAR_SPEED * MOVING_CAR_SPEED * 4;
}

/** The nearest stopped car to hide behind within COVER_SEEK_PX of person i, or -1. */
function findCover(i) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const nearCount = Math.min(NEAR_COVER.length, Grid.overlapCircle(x, y, COVER_SEEK_PX, NEAR_COVER));
  const near = NEAR_COVER;
  let best = -1;
  let bestSq = Infinity;
  for (let k = 0; k < nearCount; k++) {
    const car = near[k];
    if (!coverStillThere(car)) continue;
    const dx = Transform.x[car] - x;
    const dy = Transform.y[car] - y;
    const distanceSq = dx * dx + dy * dy;
    if (distanceSq < bestSq) {
      bestSq = distanceSq;
      best = car;
    }
  }
  return best;
}

/** Field k's way at (x, y) on the floor, a unit vector in _street; false where the field has none. */
function floorField(k, x, y) {
  NavGrid.sampleStaticFlowfield(FIELD_HANDLES[k], x, y, _street);
  const fx = _street[0];
  const fy = _street[1] / META.SYN;
  const length = Math.sqrt(fx * fx + fy * fy);
  if (!(length > 0)) return false;
  _street[0] = fx / length;
  _street[1] = fy / length;
  return true;
}

/**
 * Person i's way to run (on the floor, a unit vector in _flee), away along (ax, ay): along the sidewalk field that leads
 * most that way (round the houses: the one it runs along while it still leads away), or straight on if none does.
 */
function fleeWay(i, ax, ay) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const current = CivilState.fleeField[i];
  if (current !== NO_FIELD && floorField(current, x, y) && _street[0] * ax + _street[1] * ay > FIELD_KEEP) {
    _flee.x = _street[0];
    _flee.y = _street[1];
    return;
  }
  let best = NO_FIELD;
  let bestDot = FIELD_LEAST;
  let bx = ax;
  let by = ay;
  for (let k = 0; k < WALK_FIELDS.length; k++) {
    if (!floorField(k, x, y)) continue;
    const dot = _street[0] * ax + _street[1] * ay;
    if (dot > bestDot) {
      bestDot = dot;
      best = k;
      bx = _street[0];
      by = _street[1];
    }
  }
  CivilState.fleeField[i] = best;
  _flee.x = bx;
  _flee.y = by;
}

/** It gets up and runs (frozen or hidden, once the fear eases): scared enough to run, away from the threat. */
function runNow(i, fsm) {
  CivilState.fear[i] = Math.max(CivilState.fear[i], TUNE.runFear + 0.05);
  fsm.changeState(i, fsm.states.HUIR);
}

/** Keep 10 px from the other people and out of the cars' way (the demo's Caminante.keepApart, by index). */
function keepApart(i) {
  let pushX = 0;
  let pushY = 0;
  const x = Transform.x[i];
  const y = Transform.y[i];
  const neighbours = Grid.getNeighborCount(i);
  for (let n = 0; n < neighbours; n++) {
    const other = Grid.getNeighbor(i, n);
    if (!Transform.active[other]) continue;
    const dx = x - Transform.x[other];
    const dy = y - Transform.y[other];
    const distanceSquared = dx * dx + dy * dy;
    if (AutoState.car[other] === 1) {
      const reach = AutoState.halfLength[other] + 22;
      const reachSquared = reach * reach;
      if (distanceSquared < reachSquared && distanceSquared > 1) {
        const closeness = (reachSquared - distanceSquared) / reachSquared;
        const distance = Math.sqrt(distanceSquared);
        pushX += (dx / distance) * closeness * 3;
        pushY += (dy / distance) * closeness * 3;
      }
      continue;
    }
    if (distanceSquared < 100 && distanceSquared > 0.01) {
      const closeness = (100 - distanceSquared) / 100;
      const distance = Math.sqrt(distanceSquared);
      pushX += (dx / distance) * closeness;
      pushY += (dy / distance) * closeness;
    }
  }
  if (pushX || pushY) RigidBody.addAcceleration(i, pushX * 40, pushY * 40);
}

/** Whether its next step along (wx, wy) is onto the street with a car coming (the demo's waitsAtTheKerb, by index). */
function waitsAtTheKerb(i, wx, wy) {
  const x = Transform.x[i];
  const y = Transform.y[i];
  const reach = KERB_LOOKAHEAD_M / metresPerWorldPx(META, wx, wy);
  NavGrid.sampleStaticFlowfield(FIELD_HANDLES[STREETS_FIELD], x + wx * reach, y + wy * reach, _street);
  if (_street[0] === 0 && _street[1] === 0) return false;
  const neighbours = Grid.getNeighborCount(i);
  for (let n = 0; n < neighbours; n++) {
    const car = Grid.getNeighbor(i, n);
    if (AutoState.car[car] !== 1 || !Transform.active[car]) continue;
    const carVx = RigidBody.vx[car];
    const carVy = RigidBody.vy[car];
    if (carVx * carVx + carVy * carVy < MOVING_CAR_SPEED * MOVING_CAR_SPEED) continue;
    const dx = x - Transform.x[car];
    const dy = y - Transform.y[car];
    const distanceSquared = dx * dx + dy * dy;
    if (distanceSquared > LOOK_FOR_CARS_PX * LOOK_FOR_CARS_PX) continue;
    const over = AutoState.halfLength[car] + 2;
    if (dx * carVx + dy * carVy > 0 || distanceSquared < over * over) return true;
  }
  return false;
}

/** The demo's errands: rest a while, walk a field a while, another field. */
class Pasear extends FSMState {
  static onEnter(i) {
    LpcAnimComponent.setPlaybackRate(i, 1);
  }

  static onUpdate(i, dt) {
    const seconds = dt * TICK_S;
    const distance = feel(i, seconds);
    const next = mood(i, this.fsm, distance);
    if (next) {
      this.fsm.changeState(i, next);
      return;
    }
    const state = PersonaState;
    state.timer[i] -= seconds;
    if (state.walking[i] === 0) {
      steer(i, 0, 0);
      if (state.timer[i] <= 0) {
        state.walking[i] = 1;
        state.timer[i] = 15 + rng() * 45;
      }
    } else {
      NavGrid.sampleStaticFlowfield(FIELD_HANDLES[state.field[i]], Transform.x[i], Transform.y[i], _street);
      if ((_street[0] === 0 && _street[1] === 0) || state.timer[i] <= 0) {
        state.walking[i] = 0;
        state.timer[i] = 1 + rng() * 7;
        state.field[i] = Math.floor(rng() * WALK_FIELDS.length);
      } else {
        const speed = waitsAtTheKerb(i, _street[0], _street[1]) ? 0 : state.walkSpeed[i];
        go(i, _street[0] * speed, _street[1] * speed);
      }
    }
    breathe(i, seconds);
    moveLook(i, A.walk, WALK_RATE_PER_SPEED);
  }
}

/** It stops and looks toward what happened, until it calms down or it gets worse. */
class Mirar extends FSMState {
  static onEnter(i) {
    LpcAnimComponent.setPlaybackRate(i, 1);
  }

  static onUpdate(i, dt, timeInState) {
    const seconds = dt * TICK_S;
    const distance = feel(i, seconds);
    const next = mood(i, this.fsm, distance);
    if (next && next !== this) {
      this.fsm.changeState(i, next);
      return;
    }
    if (CivilState.fear[i] < LOOK_FEAR * 0.5 && timeInState > 2500) {
      this.fsm.changeState(i, this.fsm.states.PASEAR);
      return;
    }
    steer(i, 0, 0);
    LpcAnimComponent.setFacing(i, Math.atan2(_way.y / META.SYN, _way.x));
    playAction(i, A.idle);
    breathe(i, seconds);
  }
}

/** Away from the threat, as fast as its breath lets it; glancing back now and then, if it is one who looks. */
class Huir extends FSMState {
  static onEnter(i) {
    CivilState.glanceMs[i] = Time.simNowMs + GLANCE_EVERY_MS * rng();
    CivilState.fleeField[i] = NO_FIELD;
  }

  static onUpdate(i, dt) {
    const seconds = dt * TICK_S;
    const distance = feel(i, seconds);
    if (CivilState.fear[i] < SAFE_FEAR && distance > SAFE_PX) {
      PersonaState.walking[i] = 1;
      PersonaState.timer[i] = 10 + rng() * 20;
      this.fsm.changeState(i, this.fsm.states.PASEAR);
      return;
    }
    if (CivilState.rage[i] > TUNE.fightRage && CivilState.fear[i] < TUNE.runFear * 0.7) {
      this.fsm.changeState(i, this.fsm.states.PELEAR);
      return;
    }
    // Away from the threat, a little to its side so a crowd fans out.
    const sideways = (i & 1 ? 0.35 : -0.35);
    const wx = _way.x;
    const wy = _way.y / META.SYN;
    const ax = -wx - wy * sideways;
    const ay = -wy + wx * sideways;
    const length = Math.sqrt(ax * ax + ay * ay) || 1;
    // Along the sidewalks that lead that way, round the houses.
    fleeWay(i, ax / length, ay / length);
    const winded = CivilState.breath[i] <= 0;
    const speed = CivilState.maxSpeed[i] * (winded ? WINDED_SHARE : 1);
    steer(i, _flee.x * speed, _flee.y * speed);
    if (!winded) CivilState.breath[i] -= seconds;
    keepApart(i);
    // Its look: the panic run, or a glance back at the threat as it runs.
    const now = Time.simNowMs;
    const vx = RigidBody.vx[i];
    const vy = RigidBody.vy[i];
    LpcAnimComponent.setFacing(i, Math.atan2(vy / META.SYN, vx));
    LpcAnimComponent.setPlaybackRate(i, Math.min(RUN_RATE_MOST, Math.sqrt(vx * vx + vy * vy) / RUN_RATE_SPEED));
    if (CivilState.looksBack[i] === 1 && now >= CivilState.glanceMs[i]) {
      if (now < CivilState.glanceMs[i] + GLANCE_MS) {
        playAction(i, A[`run_look_${sideOf(_way.x, _way.y)}`]);
        return;
      }
      CivilState.glanceMs[i] = now + GLANCE_EVERY_MS + rng() * GLANCE_MORE_MS;
    }
    playAction(i, winded ? A.run : A.panic_run);
  }
}

/** At the player, and a punch when it gets there. */
class Pelear extends FSMState {
  /** Fighting the player, an enemy: its red dot shows (marcas.js), hung the first time. */
  static onEnter(i) {
    if (CivilState.officer[i] === 1 || BandoState.ally[i] === 1) return;
    if (CivilState.dot[i] < 0) CivilState.dot[i] = addDot(i, ENEMY_DOT);
    else showDot(CivilState.dot[i], true);
  }

  static onExit(i) {
    if (CivilState.officer[i] === 1 || BandoState.ally[i] === 1) return;
    showDot(CivilState.dot[i], false);
  }

  static onUpdate(i, dt) {
    const seconds = dt * TICK_S;
    feel(i, seconds);
    const target = playerIndex();
    if (CivilState.fear[i] > TUNE.runFear * 1.3) {
      this.fsm.changeState(i, this.fsm.states.HUIR);
      return;
    }
    if (target < 0 || AutoState.car[target] === 1 || playerHealth() <= 0 || CivilState.rage[i] < TUNE.fightRage * 0.4) {
      this.fsm.changeState(i, this.fsm.states.MIRAR);
      return;
    }
    const dx = Transform.x[target] - Transform.x[i];
    const dy = Transform.y[target] - Transform.y[i];
    const distance = Math.sqrt(dx * dx + dy * dy) || 1;
    LpcAnimComponent.setFacing(i, Math.atan2(dy / META.SYN, dx));
    // Its anger keeps it going: rage fades slower while it fights.
    CivilState.rage[i] = Math.min(1, CivilState.rage[i] + RAGE_FADE * 0.5 * seconds);
    if (CivilState.armed[i] > 0 && distance < ARMED_SHOOT_PX) {
      if (shootAtPlayer(i, target, dx, dy, distance)) return;
    }
    if (distance > PUNCH_PX) {
      const winded = CivilState.breath[i] <= 0;
      const speed = CivilState.maxSpeed[i] * (winded ? WINDED_SHARE : 0.9);
      steer(i, (dx / distance) * speed, (dy / distance) * speed / META.SYN);
      if (!winded) CivilState.breath[i] -= seconds;
      playAction(i, CivilState.armed[i] > 0 ? PISTOL_RUN : A.run);
      LpcAnimComponent.setPlaybackRate(i, 1.2);
      return;
    }
    steer(i, 0, 0);
    const now = Time.simNowMs;
    if (now >= CivilState.glanceMs[i]) {
      CivilState.glanceMs[i] = now + TUNE.civilPunchMs;
      CivilState.action[i] = 0; // the punch plays again from its first frame
      playAction(i, A['1h_slash'], false);
      LpcAnimComponent.setPlaybackRate(i, 1.4);
      hitPerson(Transform.x[target], Transform.y[target], i);
      hurtPlayer(TUNE.civilPunch * CivilState.strength[i]);
    }
  }
}

/** An armed civilian shoots at the player this near (px), when it sees them, every so often (ms). */
const ARMED_SHOOT_PX = 230;
const ARMED_SHOT_EVERY_MS = 650;
const ARMED_SHOT_MORE_MS = 700;
const ARMED_AIM_ERROR = 0.12;
const ARMED_GUN_HEIGHT = 20;

/**
 * An armed civilian at the player (dx, dy, distance away): where it sees them it stands and shoots its pistol now and
 * then. False where it does not see them (it runs at them as the rest).
 */
function shootAtPlayer(i, target, dx, dy, distance) {
  if (!Ray.hasLineOfSight(i, target)) return false;
  steer(i, 0, 0);
  const now = Time.simNowMs;
  if (now >= CivilState.glanceMs[i]) {
    CivilState.glanceMs[i] = now + ARMED_SHOT_EVERY_MS + rng() * ARMED_SHOT_MORE_MS;
    const turn = (rng() * 2 - 1) * ARMED_AIM_ERROR;
    const ux = dx / distance;
    const uy = dy / distance;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const dirX = ux * c - uy * s;
    const dirY = ux * s + uy * c;
    fire(WEAPONS[CivilState.armed[i] - 1], Transform.x[i] + dirX * (PERSON_RADIUS + 2), Transform.y[i] + dirY * (PERSON_RADIUS + 2), ARMED_GUN_HEIGHT, dirX, dirY, i);
    CivilState.action[i] = 0;
    playAction(i, PISTOL_SHOOT, false);
  } else if (CivilState.action[i] !== PISTOL_SHOOT || LpcAnimComponent.currentFrame(i) >= LpcAnimComponent.frameCount(i) - 1) {
    playAction(i, PISTOL_AIM);
  }
  return true;
}

/** Person i stands still, facing the threat (_way, from feel()). */
function standFacing(i) {
  steer(i, 0, 0);
  LpcAnimComponent.setFacing(i, Math.atan2(_way.y / META.SYN, _way.x));
}

/** It gives up where it stands, facing the threat: hands up (the braver of them) or on its knees with them up. */
class Rendirse extends FSMState {
  static onEnter(i) {
    CivilState.action[i] = 0;
    LpcAnimComponent.setPlaybackRate(i, 1);
    playAction(i, CivilState.courage[i] > 0.2 ? A.hands_up : A.kneel_hands_up, false);
  }

  static onUpdate(i, dt) {
    const seconds = dt * TICK_S;
    feel(i, seconds);
    standFacing(i);
    breathe(i, seconds);
    if (CivilState.fear[i] < GET_UP_FEAR) runNow(i, this.fsm);
  }
}

/** It crouches where it is and covers its head. */
class Agacharse extends FSMState {
  static onEnter(i) {
    CivilState.action[i] = 0;
    LpcAnimComponent.setPlaybackRate(i, 1);
    playAction(i, A.cower, false);
  }

  static onUpdate(i, dt) {
    const seconds = dt * TICK_S;
    feel(i, seconds);
    standFacing(i);
    breathe(i, seconds);
    if (CivilState.fear[i] < GET_UP_FEAR) runNow(i, this.fsm);
  }
}

/** It runs to the far side of a stopped car (from the threat) and crouches there, until the fear eases. */
class Refugiarse extends FSMState {
  static onUpdate(i, dt) {
    const seconds = dt * TICK_S;
    feel(i, seconds);
    const car = CivilState.coverCar[i];
    if (!coverStillThere(car)) return runNow(i, this.fsm);
    // The spot: past the car's side away from the threat.
    const awayX = Transform.x[car] - CivilState.threatX[i];
    const awayY = (Transform.y[car] - CivilState.threatY[i]) / META.SYN;
    const away = Math.sqrt(awayX * awayX + awayY * awayY) || 1;
    const reach = AutoState.halfLength[car] * 0.8 + COVER_GAP;
    const toX = Transform.x[car] + (awayX / away) * reach - Transform.x[i];
    const toY = Transform.y[car] + (awayY / away) * reach * META.SYN - Transform.y[i];
    const floorY = toY / META.SYN;
    const distance = Math.sqrt(toX * toX + floorY * floorY);
    if (distance > 6) {
      // There by the next tick or as fast as it can.
      const speed = Math.min(CivilState.maxSpeed[i], distance / TICK_S);
      steer(i, (toX / distance) * speed, (floorY / distance) * speed);
      CivilState.breath[i] = Math.max(0, CivilState.breath[i] - seconds);
      LpcAnimComponent.setFacing(i, Math.atan2(floorY, toX));
      playAction(i, A.panic_run);
      LpcAnimComponent.setPlaybackRate(i, Math.min(RUN_RATE_MOST, speed / RUN_RATE_SPEED));
      return;
    }
    standFacing(i);
    if (CivilState.action[i] !== A.cower) {
      LpcAnimComponent.setPlaybackRate(i, 1);
      playAction(i, A.cower, false);
    }
    breathe(i, seconds);
    if (CivilState.fear[i] < GET_UP_FEAR) this.fsm.changeState(i, this.fsm.states.MIRAR);
  }
}

/** Breath comes back while it does not run. */
function breathe(i, seconds) {
  const most = CivilState.stamina[i];
  if (CivilState.breath[i] < most) CivilState.breath[i] = Math.min(most, CivilState.breath[i] + seconds * BREATH_BACK);
}

export class CivilFSM extends FSM {
  static states = {
    PASEAR: Pasear, MIRAR: Mirar, HUIR: Huir, PELEAR: Pelear, RENDIRSE: Rendirse, AGACHARSE: Agacharse,
    REFUGIARSE: Refugiarse,
  };
  static initial = this.states.PASEAR;
}

/**
 * Dying person i for `ms`: it slides to a stop, its death plays, and on its last frame (or after DYING_MAX_MS) its body
 * goes to the floor and the entity to the pool.
 */
export function dyingStep(i, ms) {
  // In the air, its flight runs it (vuelos.js). On the floor the damping stops its slide: no push of its own (a push
  // held for a decimated tick's 30 frames overshoots and sends it back and forth).
  if (CivilState.flying[i] === 1) return;
  RigidBody.ax[i] = 0;
  RigidBody.ay[i] = 0;
  CivilState.dyingMs[i] += ms;
  const done = LpcAnimComponent.currentFrame(i) >= LpcAnimComponent.frameCount(i);
  if (done || CivilState.dyingMs[i] >= DYING_MAX_MS) endOfDeath(i);
}

/**
 * The living of a tickAll's list (the dying die on their own: dyingStep; the burning are run by their fire), into a
 * scratch list. `every`: the frames a tick stands for.
 */
let _living = new Int32Array(256);
export function livingOf(list, count, dtRatio, every = 1) {
  if (_living.length < count) _living = new Int32Array(count * 2);
  let n = 0;
  const ms = (dtRatio || 1) * 16.67 * every;
  for (let k = 0; k < count; k++) {
    const i = list[k];
    if (!Transform.active[i]) continue;
    if (CivilState.dying[i] === 1) dyingStep(i, ms);
    else if (CivilState.burning[i] !== 1) _living[n++] = i;
  }
  _livingCount = n;
  return _living;
}
let _livingCount = 0;
export const livingCount = () => _livingCount;

/** What person i is born with: its character, size, courage, top speed, strength, stamina; calm, healthy. */
export function bornAs(i, character, size) {
  CivilState.character[i] = character;
  CivilState.dot[i] = -1;
  CivilState.officer[i] = 0;
  CivilState.size[i] = size;
  CivilState.dying[i] = 0;
  CivilState.action[i] = 0;
  // Most are not brave: courage leans low.
  const courage = Math.pow(rng(), TUNE.cowardice);
  CivilState.courage[i] = courage;
  CivilState.maxSpeed[i] = (60 + rng() * 60) * TUNE.runPace;
  CivilState.strength[i] = 0.5 + rng();
  CivilState.stamina[i] = 3 + rng() * 9;
  CivilState.breath[i] = CivilState.stamina[i];
  CivilState.looksBack[i] = rng() < 0.45 ? 1 : 0;
  CivilState.fear[i] = 0;
  CivilState.rage[i] = 0;
  CivilState.health[i] = WHOLE;
  CivilState.glanceMs[i] = 0;
  CivilState.threatX[i] = Transform.x[i];
  CivilState.threatY[i] = Transform.y[i];
  CivilState.fleeField[i] = NO_FIELD;
  CivilState.coverCar[i] = -1;
  CivilState.burning[i] = 0;
  CivilState.burnt[i] = 0;
  CivilState.keep[i] = 0;
  CivilState.armed[i] = 0;
  CivilState.flying[i] = 0;
  CivilState.vz[i] = 0;
  Transform.setZ(i, 0);
  LpcAnimComponent.tint[i] = 0xffffff;
  // What it does when terrified: the fast run, the brave hide, the timid give up or cower.
  const fast = (CivilState.maxSpeed[i] / TUNE.runPace - 60) / 60;
  const run = 0.4 + 0.4 * fast;
  const handsUp = 0.25 * (1 - courage);
  const cower = 0.2 * (1 - fast);
  const cover = 0.15 + 0.35 * courage;
  let pick = rng() * (run + handsUp + cower + cover);
  CivilState.style[i] = (pick -= run) < 0 ? STYLE.RUN : (pick -= handsUp) < 0 ? STYLE.HANDS_UP : (pick -= cower) < 0 ? STYLE.COWER : STYLE.COVER;
}

/** A person's body: an .lpc character, a circle round its feet that sees its neighbours, upright. */
export function setUpBody(entity, characterName, size) {
  const i = entity.index;
  LpcAnimComponent.setAsset(i, characterName, 'idle');
  LpcAnimComponent.setFacingFrom(i, 'manual');
  LpcAnimComponent.setFacing(i, Math.PI / 2); // facing the camera
  ShadowCaster.setFootLength(i, 3);
  Collider.setIsTrigger(i, 0);
  entity.setScale(size, size);
  entity.rigidBody.linearDamping = 3;
  entity.setFixedRotation(1);
  entity.collider.radius = PERSON_RADIUS;
  entity.collider.visualRange = SIGHT_PX;
  const state = PersonaState;
  state.person[i] = 1;
  state.field[i] = Math.floor(rng() * WALK_FIELDS.length);
  state.walking[i] = 0;
  state.timer[i] = rng() * 4;
  state.walkSpeed[i] = (17 + rng() * 9) * TUNE.walkPace;
}

/** The share of the people born with a pistol. */
export const ARMED_SHARE = 0; // facu, 2026-12-18: no armed civilians after all (the code stays, at 0)

export class Civil extends GameObject {
  static deriveSpeed = true;
  static tickInterval = CIVIL_EVERY;
  static components = [RigidBody, Collider, ShadowCaster, PersonaState, LpcAnimComponent, CivilState, CivilFSM];

  /**
   * The flowfields' handles of this thread (FIELD_HANDLES, the module's table that the behaviour reads by index): a class
   * field, since it runs on every logic worker's copy of a Civil (onSpawned only on the spawning worker's).
   */
  fieldHandles = lookUpFieldHandles();

  onSpawned() {
    Collider.setCollisionLayer(this.index, LAYER.TOWN);
    const size = SIZE_MIN + rng() * SIZE_MORE;
    // Now and then one carries a pistol (facu, 2026-12-17): one of the characters with the guns' poses, brave, and it
    // drops the pistol when it dies.
    if (rng() < ARMED_SHARE) {
      const k = Math.floor(rng() * GUN_ASSETS.length);
      setUpBody(this, GUN_ASSETS[k], size);
      bornAs(this.index, PEOPLE.indexOf(GUN_ASSETS[k]), size);
      CivilState.armed[this.index] = 1;
      CivilState.courage[this.index] = 0.75 + rng() * 0.25;
      return;
    }
    const character = Math.floor(rng() * CIVILIANS.length);
    setUpBody(this, CIVILIANS[character], size);
    bornAs(this.index, character, size);
  }

  onDespawned() {
    PersonaState.person[this.index] = 0;
  }

  /** Every person of this worker: the dying die, the living run their behaviour (CivilFSM) and keep apart. */
  static tickAll(list, count, dtRatio) {
    const living = livingOf(list, count, dtRatio, CIVIL_EVERY);
    const n = livingCount();
    CivilFSM.tickAll(living, n, dtRatio, this);
    for (let k = 0; k < n; k++) {
      const i = living[k];
      if (CivilFSM.isInState(i, CivilFSM.states.HUIR)) continue; // HUIR keeps apart itself
      keepApart(i);
    }
  }

  /** A bullet of the player's side or of an armed neighbour: the police's fly through the town (armas.js's HITS). */
  onGotShot(damage, hitX, hitY, ownerId) {
    if (PersonaState.person[this.index] !== 1) return;
    hitPerson(this.x, this.y, ownerId);
    // Pushed away from the shooter.
    const shooter = ownerId >= 0 && Transform.active[ownerId] === 1;
    // The police's and the armed people's stray bullets are not the player's doing (the allies' are).
    const byPlayer = byPlayerSide(ownerId);
    killCivil(this.index, shooter ? this.x - Transform.x[ownerId] : 0, shooter ? this.y - Transform.y[ownerId] : 0, DEATH.SHOT, byPlayer);
  }
}
