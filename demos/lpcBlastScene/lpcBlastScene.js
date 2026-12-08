// lpcBlastScene.js – LPC people on Blastforge's grass, and Blastforge's explosions among them. Click (or tap, or press
// Space) to set one off at the pointer: the blast pushes every body near it through Box2D, and a person pushed harder
// than the threshold bursts into its body parts and a lot of blood, which fly along the push and stay on the ground.
//
// Who does what:
//   - The panel (main thread, lpcBlastPanel.js) writes its choices into LpcBlastSettings.
//   - Detonator (one entity, on a logic worker) turns clicks into blasts: Blastforge's explode() for the look (fire,
//     smoke, sparks, debris, and on the ground the light, shockwave, haze and scorch: ../blastforgeScene), and
//     Box2d.explode() with the same centre for the push.
//   - Each Person (an .lpc character with a Box2D circle at its feet) wanders, and judges the push it got: see below.
//   - gore.js throws the parts and the blood.
//
// How hard a blast pushed a person: what Box2D did, read back. Just before the Detonator asks Box2D for the explosion
// it writes down, for each person in reach, the velocity its body has (PersonState.startVx/Vy). For the next
// KICK_WATCH_MS each person compares its body's velocity with that one: the difference is the kick the blast gave it
// (px/s), Box2D's impulse divided by the body's mass. Every person has the same body, so the same kick means the same
// impulse. Past LpcBlastSettings.gibKick the person bursts, on the tick it sees it; a smaller kick past KNOCKDOWN_KICK
// throws it (the .lpc's blast_launch, blast_fly and blast_land) and it gets up again. While a person waits for its kick
// it does not steer, and it only ever steers with a capped acceleration, never by setting its velocity, so nothing
// overwrites the push before it is read.
//
// Knobs (query parameters of the page):
//   ?people=male_01,female_04   only those of the 12 people (default: all 12, demos/lpc/)
//   ?crowd=<n>                  how many people (default 18, at most 40)
//   ?autoblast=<ms>             a blast every <ms> on a random person, and a new crowd when nobody is left: the scene
//                               plays by itself (films, and a look without a mouse)
//   ?preset=fireball            the panel's start values: the blast (a key of blastforgeScene/explosionPresets.js's
//   ?size=0.5                   PRESETS), its size and the kick past which people burst (px/s), so a link
//   ?burst=2000                 opens the scene as someone left it

import WEED from '/src/index.js';
import {
  explode,
  explosionAssets,
  explosionLayers,
  setExplosionPalette,
  updateExplosions,
} from '../blastforgeScene/explosions.js';
import { PRESETS } from '../blastforgeScene/explosionPresets.js';
import { GROUND_LAYER, ScorchMap, groundAssets, groundLayer, scorchSchema } from '../blastforgeScene/blastGround.js';
import { burstIntoGibs } from './gore.js';

const { Scene, GameObject, Component, SharedResource, LpcAnimComponent, RigidBody, Collider, Transform } = WEED;
const { Box2d, Mouse, Keyboard, Camera } = WEED;

// ---------------------------------------------------------------------------------------------------------------------
// The people
// ---------------------------------------------------------------------------------------------------------------------

const MEN = ['male_01', 'male_02', 'male_03', 'male_04', 'male_05', 'male_06'];
const WOMEN = ['female_01', 'female_02', 'female_03', 'female_04', 'female_05', 'female_06'];
/** The 12 LPC people, a man and a woman in turn, so the crowd (dealt in this order) mixes them. demos/lpc/<name>.lpc */
export const LPC_PEOPLE = MEN.flatMap((man, k) => [man, WOMEN[k]]);

/**
 * The scene's LpcCharacters (asset name -> .lpc path) for the ?people= parameter: a comma list of some of the 12, or
 * (nothing, or no name of the 12) all 12. Each is an asset of its own: its parts are `${name}_part_blown_...` frames.
 * @param {string|null|undefined} people
 * @returns {Record<string, string>}
 */
export function pickPeople(people) {
  const wanted = (people ?? '').split(',').map((name) => name.trim()).filter((name) => LPC_PEOPLE.includes(name));
  const names = wanted.length > 0 ? wanted : LPC_PEOPLE;
  return Object.fromEntries(names.map((name) => [name, `/demos/lpc/${name}.lpc`]));
}

const PEOPLE_ASSETS = pickPeople(WEED.params?.get('people'));
const PEOPLE = Object.keys(PEOPLE_ASSETS);
const PERSON_POOL = 64; // room for a full crowd while the one before is despawned
const CROWD = Math.min(Math.max(parseInt(WEED.params?.get('crowd') ?? '', 10) || 18, 1), 40);
/** ?autoblast=<ms>: the time between blasts the scene sets off by itself; 0 waits for clicks. */
const AUTOBLAST_MS = Math.max(0, parseInt(WEED.params?.get('autoblast') ?? '', 10) || 0);
/** An automatic blast lands this far (px, at most) from the person it picks, so it is not always dead centre. */
const AUTOBLAST_MISS = 14;

// ---------------------------------------------------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------------------------------------------------

const WORLD_WIDTH = 2048;
const WORLD_HEIGHT = 1536;
/** Camera zoom: each world pixel is drawn 2 × 2, so the 64-px LPC frames read well and the whole crowd fits. */
const PIXEL_ZOOM = 2;
/** Where people stand and stroll: the middle of the world, about the size of the view. */
const ARENA = { left: WORLD_WIDTH / 2 - 280, top: WORLD_HEIGHT / 2 - 150, width: 560, height: 300 };
/** People start at least this far apart (px). */
const MIN_SPACING = 42;
const DIRECTIONS = ['up', 'left', 'down', 'right'];

// A person's body: a circle at its feet (the .lpc ground point is the entity's position).
const PERSON_RADIUS = 7;
/** Linear damping (1/s): the grass a pushed body slides on. A kick of 400 px/s slides it about 100 px. */
const PERSON_DAMPING = 4;
const WALK_SPEED = 24; // px/s
/** How hard a walker corrects its velocity toward the one it wants (1/s), and the most acceleration it uses (px/s²). */
const STEER_GAIN = 4;
const MAX_STEER = 320;
const ARRIVED = 6; // px from the walk's target
const MAX_WALK_MS = 12000;
const IDLE_MS = { min: 1200, max: 5000 };

// ---------------------------------------------------------------------------------------------------------------------
// The blasts
// ---------------------------------------------------------------------------------------------------------------------

/** Presets in panel order. LpcBlastSettings.preset holds an index into this list. */
export const PRESET_LIST = Object.values(PRESETS);
const DEFAULT_PRESET = 0; // Grenade
/** ?preset=<key>: the preset the panel starts on (unknown keys: the default). */
const START_PRESET = Math.max(0, Object.keys(PRESETS).indexOf(WEED.params?.get('preset') ?? ''));

/**
 * Box2D's push reaches PUSH_REACH × the blast's fireball radius at full strength, and half as far again fading out
 * (Box2d.explode's falloff is half its radius). The fireball radius alone (20 px for a grenade) is less than a person
 * is tall; the blast's shockwave and dust go well past it.
 */
const PUSH_REACH = 2.2;
/**
 * The kick a body at the blast's core gets, px/s, per √px of fireball radius: about 700 px/s from a grenade, 1 400 from
 * the mega blast. Bigger blasts push harder and further.
 */
const CORE_KICK_PER_SQRT_RADIUS = 156;
/** Default threshold, px/s: a grenade bursts the people in its core and throws the ones around. */
const DEFAULT_GIB_KICK = 500;
/** A kick past this (px/s), under the threshold, throws the person to the ground. */
const KNOCKDOWN_KICK = 90;
/** How long after a blast a person keeps reading its kick: Box2D applies it on a physics step a frame or two later. */
const KICK_WATCH_MS = 300;
// The throw: blast_launch for at least LAUNCH_MS, blast_fly while faster than LANDING_SPEED (px/s), then blast_land and
// LIE_MS on the ground before standing up again.
const LAUNCH_MS = 280;
const LANDING_SPEED = 45;
const LIE_MS = 1600;

/** The fireball radius explode() gives a preset at a size (explosions.js). */
export function blastRadiusOf(preset, size) {
  return Math.max(2, preset.radius * size);
}

/** The kick a body at the core of a blast of this fireball radius gets, px/s. */
export function coreKickOf(blastRadius) {
  return CORE_KICK_PER_SQRT_RADIUS * Math.sqrt(blastRadius);
}

/**
 * The impulsePerLength to ask Box2D for, so that a person at the core gets `coreKick`. Box2D gives a shape
 * impulsePerLength × its width across the push (2 r for a circle), and a body's mass is its collider's area (π r², the
 * engine's default), so the kick is impulsePerLength × 2 / (π r). This only picks the push; what decides a burst is the
 * kick read back from the body.
 */
function impulsePerLengthFor(coreKick) {
  return (coreKick * Math.PI * PERSON_RADIUS) / 2;
}

/**
 * The panel's choices. One writer: the panel, on the main thread. Readers: the Detonator (preset, size, respawn) and
 * every Person (gibKick).
 */
export class LpcBlastSettings extends SharedResource {
  static schema = {
    preset: Uint8Array, // index into PRESET_LIST
    size: Float32Array, // scales the whole blast: its look, its reach and its push
    gibKick: Float32Array, // px/s: a person whose body a blast kicks harder than this bursts
    respawn: Uint32Array, // the panel adds 1 to ask for a new crowd
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Person
// ---------------------------------------------------------------------------------------------------------------------

const MODE_IDLE = 0;
const MODE_WALK = 1;
const MODE_THROWN = 2;
const MODE_LANDED = 3;

/**
 * A person's state. In a component (shared memory) rather than in fields of the instance: the Detonator, on another
 * logic worker, writes the kick fields, and a person may be set up on one worker and ticked on another.
 */
export class PersonState extends Component {
  static ARRAY_SCHEMA = {
    mode: Uint8Array, // MODE_IDLE, MODE_WALK, MODE_THROWN, MODE_LANDED
    modeMs: Float32Array, // time in that mode
    idleMs: Float32Array, // how long this idle lasts
    targetX: Float32Array, // where this walk goes
    targetY: Float32Array,
    // Written by the Detonator before a blast near: how long to keep reading the kick, the velocity before the blast
    // and the blast's centre.
    kickWatchMs: Float32Array,
    startVx: Float32Array,
    startVy: Float32Array,
    blastX: Float32Array,
    blastY: Float32Array,
    // The largest kick read since that blast: its size and its components, px/s.
    kick: Float32Array,
    kickX: Float32Array,
    kickY: Float32Array,
  };
}

export class Person extends GameObject {
  static components = [LpcAnimComponent, RigidBody, Collider, PersonState];

  onSpawned({ characterName = PEOPLE[0], startDirection = 'down' } = {}) {
    this.collider.radius = PERSON_RADIUS;
    this.rigidBody.linearDamping = PERSON_DAMPING;
    this.setFixedRotation(1); // an .lpc character does not turn: it changes direction
    this.lpcAnimComponent.setAsset(characterName, 'idle', startDirection);
    const i = this.index;
    setMode(i, MODE_IDLE);
    PersonState.idleMs[i] = randomBetween(IDLE_MS);
    PersonState.kickWatchMs[i] = 0;
    PersonState.kick[i] = 0;
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    if (PersonState.kickWatchMs[i] > 0) {
      if (this.readKick(i, deltaTimeMs)) return; // burst: gone
      // Waiting for the blast's kick, it does not steer: only the blast changes its velocity until the kick is read.
      if (PersonState.mode[i] !== MODE_THROWN) return;
    }
    PersonState.modeMs[i] += deltaTimeMs;
    const mode = PersonState.mode[i];
    if (mode === MODE_IDLE) this.standAround(i);
    else if (mode === MODE_WALK) this.walk(i);
    else if (mode === MODE_THROWN) this.fly(i);
    else this.lieDown(i);
  }

  /** The kick the last blast gave the body so far. Past the threshold the person bursts: returns true, despawned. */
  readKick(i, deltaTimeMs) {
    const kickX = RigidBody.vx[i] - PersonState.startVx[i];
    const kickY = RigidBody.vy[i] - PersonState.startVy[i];
    const kick = Math.sqrt(kickX * kickX + kickY * kickY);
    if (kick > PersonState.kick[i]) {
      PersonState.kick[i] = kick;
      PersonState.kickX[i] = kickX;
      PersonState.kickY[i] = kickY;
    }
    const gibKick = LpcBlastSettings.gibKick[0];
    if (PersonState.kick[i] >= gibKick) {
      const lpc = this.lpcAnimComponent;
      burstIntoGibs({
        x: this.x,
        y: this.y,
        character: lpc.assetName,
        direction: lpc.direction,
        kickX: PersonState.kickX[i],
        kickY: PersonState.kickY[i],
        gibKick,
      });
      this.despawn();
      return true;
    }
    if (PersonState.kick[i] >= KNOCKDOWN_KICK && PersonState.mode[i] !== MODE_THROWN) this.getThrown(i);
    PersonState.kickWatchMs[i] -= deltaTimeMs;
    return false;
  }

  standAround(i) {
    if (PersonState.modeMs[i] < PersonState.idleMs[i]) return;
    // Off for a stroll to some spot of the arena.
    PersonState.targetX[i] = ARENA.left + Math.random() * ARENA.width;
    PersonState.targetY[i] = ARENA.top + Math.random() * ARENA.height;
    setMode(i, MODE_WALK);
  }

  walk(i) {
    const dx = PersonState.targetX[i] - this.x;
    const dy = PersonState.targetY[i] - this.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance < ARRIVED || PersonState.modeMs[i] > MAX_WALK_MS) {
      this.show('idle', this.lpcAnimComponent.direction);
      setMode(i, MODE_IDLE);
      PersonState.idleMs[i] = randomBetween(IDLE_MS);
      return;
    }
    // The velocity it wants, reached with a capped acceleration that also beats the damping: never setVelocity, which
    // would wipe out a blast's push on a frame the kick is not read yet.
    const wantVx = (dx / distance) * WALK_SPEED;
    const wantVy = (dy / distance) * WALK_SPEED;
    let ax = PERSON_DAMPING * wantVx + STEER_GAIN * (wantVx - RigidBody.vx[i]);
    let ay = PERSON_DAMPING * wantVy + STEER_GAIN * (wantVy - RigidBody.vy[i]);
    const accel = Math.sqrt(ax * ax + ay * ay);
    if (accel > MAX_STEER) {
      ax *= MAX_STEER / accel;
      ay *= MAX_STEER / accel;
    }
    this.addAcceleration(ax, ay);
    this.show('walk', directionOf(wantVx, wantVy));
  }

  /** Thrown by a blast: it faces away from the blast, the way the push sends it flying (the owner, 2026-12-08). */
  getThrown(i) {
    setMode(i, MODE_THROWN);
    const facing = directionOf(this.x - PersonState.blastX[i], this.y - PersonState.blastY[i]);
    this.lpcAnimComponent.play('blast_launch', facing, false);
  }

  fly(i) {
    if (PersonState.modeMs[i] < LAUNCH_MS) return;
    const vx = RigidBody.vx[i];
    const vy = RigidBody.vy[i];
    if (vx * vx + vy * vy > LANDING_SPEED * LANDING_SPEED) {
      this.show('blast_fly', this.lpcAnimComponent.direction);
      return;
    }
    this.lpcAnimComponent.play('blast_land', undefined, false);
    setMode(i, MODE_LANDED);
  }

  lieDown(i) {
    if (PersonState.modeMs[i] < LIE_MS) return;
    this.show('idle', this.lpcAnimComponent.direction);
    setMode(i, MODE_IDLE);
    PersonState.idleMs[i] = randomBetween(IDLE_MS);
  }

  /** Plays a looping action, unless it already plays it in that direction (play() would start it over). */
  show(action, direction) {
    const lpc = this.lpcAnimComponent;
    if (lpc.action !== action || lpc.direction !== direction) lpc.play(action, direction, true);
  }
}

function setMode(i, mode) {
  PersonState.mode[i] = mode;
  PersonState.modeMs[i] = 0;
}

/** The .lpc direction closest to a heading: the larger of its two axes. */
function directionOf(dx, dy) {
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'up' : 'down';
}

/** A new crowd in the arena, people at least MIN_SPACING apart, the characters dealt in turn from a random one. */
function spawnCrowd() {
  const taken = [];
  const first = Math.floor(Math.random() * PEOPLE.length);
  for (let k = 0; k < CROWD; k++) {
    const spot = freeSpot(taken);
    taken.push(spot);
    Person.spawn({
      x: spot.x,
      y: spot.y,
      characterName: PEOPLE[(first + k) % PEOPLE.length],
      startDirection: DIRECTIONS[Math.floor(Math.random() * DIRECTIONS.length)],
    });
  }
}

function freeSpot(taken) {
  let x = 0;
  let y = 0;
  for (let tries = 0; tries < 80; tries++) {
    x = ARENA.left + Math.random() * ARENA.width;
    y = ARENA.top + Math.random() * ARENA.height;
    if (taken.every((spot) => (spot.x - x) ** 2 + (spot.y - y) ** 2 >= MIN_SPACING * MIN_SPACING)) break;
  }
  return { x, y };
}

// ---------------------------------------------------------------------------------------------------------------------
// Detonator
// ---------------------------------------------------------------------------------------------------------------------

/** Turns clicks, taps and Space into blasts, and the panel's Respawn (or R) into a new crowd. */
export class Detonator extends GameObject {
  static components = [];

  onSpawned() {
    this.palette = PRESET_LIST[DEFAULT_PRESET].palette; // the palette the explosion layers have now
    this.respawnsSeen = Atomics.load(LpcBlastSettings.respawn, 0);
    this.untilAutoblastMs = AUTOBLAST_MS;
  }

  tick(dtRatio, deltaTimeMs) {
    const respawns = Atomics.load(LpcBlastSettings.respawn, 0);
    if (respawns !== this.respawnsSeen || Keyboard.isPressed('r')) {
      this.respawnsSeen = respawns;
      for (const i of Array.from(Person.getAllActive())) Person.despawn(i);
      spawnCrowd();
    }
    if (Mouse.isButton0Pressed || (Keyboard.isPressed('space') && Mouse.isPresent)) this.detonate(Mouse.x, Mouse.y);
    if (AUTOBLAST_MS > 0) this.autoblast(deltaTimeMs);
    // Smoke, embers and follow-up blasts that start later, and the ground's lights and waves (blastGround.js).
    updateExplosions(deltaTimeMs);
  }

  /** ?autoblast: every AUTOBLAST_MS a blast near a random person; once nobody is left, a new crowd. */
  autoblast(deltaTimeMs) {
    this.untilAutoblastMs -= deltaTimeMs;
    if (this.untilAutoblastMs > 0) return;
    this.untilAutoblastMs = AUTOBLAST_MS;
    const people = Person.getAllActive();
    if (people.length === 0) {
      spawnCrowd();
      return;
    }
    const i = people[Math.floor(Math.random() * people.length)];
    const missX = (Math.random() * 2 - 1) * AUTOBLAST_MISS;
    const missY = (Math.random() * 2 - 1) * AUTOBLAST_MISS;
    this.detonate(Transform.x[i] + missX, Transform.y[i] + missY);
  }

  detonate(x, y) {
    const preset = PRESET_LIST[LpcBlastSettings.preset[0]] ?? PRESET_LIST[DEFAULT_PRESET];
    const size = LpcBlastSettings.size[0] > 0 ? LpcBlastSettings.size[0] : 1;
    if (preset.palette !== this.palette) {
      this.palette = preset.palette;
      setExplosionPalette(preset.palette);
    }
    explode(x, y, preset, { size });

    const blastRadius = blastRadiusOf(preset, size);
    const pushRadius = blastRadius * PUSH_REACH;
    // Everyone Box2D may reach (its radius, the falloff past it, the body's own radius) notes its velocity first.
    // Nothing can be pushed before this: the explosion is queued for the physics worker after it.
    const reach = pushRadius * 1.5 + PERSON_RADIUS;
    const people = Person.getAllActive();
    for (let k = 0; k < people.length; k++) {
      const i = people[k];
      const dx = Transform.x[i] - x;
      const dy = Transform.y[i] - y;
      if (dx * dx + dy * dy > reach * reach) continue;
      PersonState.startVx[i] = RigidBody.vx[i];
      PersonState.startVy[i] = RigidBody.vy[i];
      PersonState.blastX[i] = x;
      PersonState.blastY[i] = y;
      PersonState.kick[i] = 0;
      PersonState.kickX[i] = 0;
      PersonState.kickY[i] = 0;
      PersonState.kickWatchMs[i] = KICK_WATCH_MS; // last: the person reads its kick once the rest is written
    }
    Box2d.explode({ x, y, radius: pushRadius, impulsePerLength: impulsePerLengthFor(coreKickOf(blastRadius)) });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------------------------------------------------

export class LpcBlastScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    // As Blastforge: GLSL look shaders, hard pixels, and the y-sort that orders the people and each blast among them.
    // Physics stays on with its defaults (no gravity: a top-down floor).
    renderer: { backend: 'webgl', atlasScaleMode: 'nearest', ySort: true },
    particle: {
      // A burst throws about 1 100 to 2 600 particles (parts, blood, trails), a blast a few hundred sparks and debris:
      // a mega blast bursting a crowd of 18 at once stays under this, and it keeps the pool's ids 16-bit.
      maxParticles: 65000,
      decals: true, // landed parts and blood stay on the ground (the scorch is the ground layer's own picture)
      decalsResolution: 1, // one decal texel per world pixel: the parts' stains as sharp as the parts
    },
    layers: {
      [GROUND_LAYER]: groundLayer({ worldWidth: WORLD_WIDTH, worldHeight: WORLD_HEIGHT }),
      ...explosionLayers({ pixelZoom: PIXEL_ZOOM, palette: PRESET_LIST[DEFAULT_PRESET].palette }),
    },
  };

  static entities = [
    [Detonator, 1],
    [Person, PERSON_POOL],
  ];

  static sharedResources = [
    [LpcBlastSettings, LpcBlastSettings.schema],
    [ScorchMap, scorchSchema(WORLD_WIDTH, WORLD_HEIGHT)],
  ];

  static assets = {
    LpcCharacters: PEOPLE_ASSETS,
    textures: { ...explosionAssets.textures },
    shaders: { ...explosionAssets.shaders, ...groundAssets.shaders },
  };

  async create() {
    LpcBlastSettings.preset[0] = START_PRESET;
    LpcBlastSettings.size[0] = parseFloat(WEED.params?.get('size') ?? '') || 1;
    LpcBlastSettings.gibKick[0] = parseFloat(WEED.params?.get('burst') ?? '') || DEFAULT_GIB_KICK;

    Camera.setZoom(PIXEL_ZOOM);
    Camera.centerOn(WORLD_WIDTH / 2, WORLD_HEIGHT / 2);

    // The panel is DOM: main thread only, so it is loaded here rather than imported by the workers.
    const { buildLpcBlastPanel } = await import('./lpcBlastPanel.js');
    this._removePanel = buildLpcBlastPanel({
      presets: PRESET_LIST,
      settings: LpcBlastSettings,
      coreKick: (presetIndex, size) => coreKickOf(blastRadiusOf(PRESET_LIST[presetIndex], size)),
    });
  }

  createNewGame() {
    Detonator.spawn();
    spawnCrowd();
  }

  async destroy() {
    if (this._removePanel) this._removePanel();
    this._removePanel = null;
    await super.destroy();
  }
}

function randomBetween({ min, max }) {
  return min + Math.random() * (max - min);
}
