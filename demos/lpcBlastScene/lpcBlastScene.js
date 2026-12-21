// lpcBlastScene.js – LPC people on Blastforge's grass at night, under street lamps, and Blastforge's explosions among
// them. Click (or tap, or press Space) to set one off at the pointer: the blast pushes every body near it through Box2D,
// and each person reacts to how hard it was pushed: a small kick knocks it down, a bigger one throws it through the air,
// and only a very hard one bursts it into its body parts, guts and blood, which fly along the push and stay on
// the ground. A thrown person bleeds as it flies and where it lands, and anyone bleeds on a hard hit. Whoever is knocked
// down or thrown and lands gets up again (the .lpc's get_up).
//
// Who does what:
//   - The panel (main thread, lpcBlastPanel.js) writes its choices into LpcBlastSettings: the blast, and every knob of
//     how people take a kick.
//   - Detonator (one entity, on a logic worker) turns clicks into blasts: Blastforge's explode() for the look (fire,
//     smoke, sparks, debris, and on the ground the light, shockwave, haze and scorch: ../blastforgeScene), a flash of
//     the engine's light, and Box2d.explode() with the same centre for the push.
//   - Each Person is a Box2D circle at its feet with its state (BlastedPeople); the .lpc character it shows is a child
//     entity, PersonFigure, which rides on it. A thrown Person flies on its Transform.z (its height above the floor),
//     which its figure takes as a child: its shadows stay on the floor and its light comes from its height.
//   - StreetLamp: the lamp posts whose light and shadows (the 3D light mode) fall on the people.
//   - gore.js throws the parts and the blood, and makes people bleed: a thrown person leaves a trail of drops and a
//     splash where it lands, and a person that hits another or a lamp post faster than the panel's speed bleeds at the
//     contact (Box2D's contact-hit events: Person.onCollisionHit). They are particles in a layer of their own, so
//     hundreds of people can burst in one tick.
//
// How hard a blast pushed a person: what Box2D did, read back. Box2d.explode() changes the bodies' velocities but says
// nothing of how much it gave each one, and the push is the change: a person still sliding from the last blast, or
// walking into this one, has a velocity of its own. So just before the Detonator asks Box2D for the explosion it writes
// down, for each person in reach, the velocity its body has (BlastedPeople.startVx/Vy). For the next KICK_WATCH_MS each
// person compares its body's velocity with that one (Box2D applies the push a physics step or two later, on its own
// worker): the difference is the kick the blast gave it (px/s), Box2D's impulse divided by the body's mass. Every person
// has the same body, so the same kick means the same impulse. The kick's size picks the reaction (the panel's
// thresholds, each person a little tougher or weaker than the next: LpcBlastSettings.toughnessSpread). While a person
// waits for its kick it does not steer, and it only ever steers with a capped acceleration, never by setting its
// velocity, so nothing overwrites the push before it is read.
//
// A thrown person flies as a particle does (gore.js's parts): a height (its Transform.z, px of height, positive up) and a
// vertical speed vz, which gravity pulls down, in px/s and px/s² as the parts' (the default gravity is theirs: gore.js's
// GORE_GRAVITY). Its body stays a circle on the ground, which Box2D slides along the push, with less damping in the air
// than on the grass. The engine draws the figure (a child: its z is composed) z × heightScaleY px higher, sorts it by
// its floor point and casts its shadows from its height, so they stay on the floor.
//
// Knobs (query parameters of the page):
//   ?people=m01,w04,police-man  only those of demos/img/lpc's 47 (default: 6 men, 6 women and the 4 police; all: all 47)
//   ?crowd=<n>                  how many people (default 18, at most 500). Past 40 the arena and the world grow with
//                               them, so they stand as far apart
//   ?autoblast=<ms>             a blast every <ms> on a random person, and a new crowd when nobody is left: the scene
//                               plays by itself (films, and a look without a mouse)
//   ?mega=1                     every blast bursts everybody at once, wherever they stand, with explosions all over the
//                               arena
//   ?zoom=<n>                   the camera's zoom (default 2; 1 shows four times the ground: a big crowd whole)
//   ?preset=fireball            the panel's start values: the blast (a key of blastforgeScene/explosionPresets.js's
//   ?size=0.5                   PRESETS), its size and the kicks (px/s) past which people fall, fly and burst, so a
//   ?fall=70&fly=250&burst=1100 link opens the scene as someone left it
//   ?allActions=1               every action of the files loaded, none excluded (to weigh what excludedActions saves)
//   ?lamps=<n>                  street lamps (default 6, at most 64): past 6 they stand in rows inside the arena
//   ?shadowsPerLight=<n>        the people's shadows one lamp may cast (default 96)
//   ?backend=webgpu             draws on WebGPU (default WebGL): every look shader has its WGSL twin

import {
  explode,
  explosionAssets,
  explosionLayers,
  setExplosionPalette,
  updateExplosions,
} from '../blastforgeScene/explosions.js';
import { PRESETS } from '../blastforgeScene/explosionPresets.js';
import { GROUND_LAYER, ScorchMap, groundLayer, scorchSchema } from '../blastforgeScene/blastGround.js';
import { allActionsBut } from '../img/lpc/fileActions.js';
import { bleedInFlight, bleedOnHit, bleedOnLanding, burstIntoGibs, goreLayers, readyToBurst } from './gore.js';

const { Scene, GameObject, Component, SharedResource, LpcAnimComponent, RigidBody, Collider, Transform } = WEED;
const { SpriteRenderer, LightEmitter, ShadowCaster, Flash, Box2d, Mouse, Keyboard, Camera, CollisionListener } = WEED;

// ---------------------------------------------------------------------------------------------------------------------
// The people
// ---------------------------------------------------------------------------------------------------------------------

const two = (k) => String(k).padStart(2, '0');
const MEN = Array.from({ length: 22 }, (_, k) => `m${two(k + 1)}`);
const WOMEN = Array.from({ length: 21 }, (_, k) => `w${two(k + 1)}`);
const POLICE = ['police-man', 'police-woman', 'police-classic-man', 'police-classic-woman'];
/** demos/img/lpc's 47 characters, as its index.json lists them: a man and a woman in turn, then the police. */
export const LPC_PEOPLE = [...MEN.flatMap((man, k) => (k < WOMEN.length ? [man, WOMEN[k]] : [man])), ...POLICE];
/** The crowd's people by default: 6 men and 6 women in turn, then the police. */
export const DEFAULT_PEOPLE = [...LPC_PEOPLE.slice(0, 12), ...POLICE];

/** The actions a person plays. */
export const ACTIONS_PLAYED = ['idle', 'walk', 'fall_forward', 'blast_launch', 'blast_fly', 'blast_land', 'get_up'];
/** The rest of the files' actions: their pieces take no room in the atlas. */
export const EXCLUDED_ACTIONS = allActionsBut(ACTIONS_PLAYED);
/** ?allActions=1: no action excluded. */
const ALL_ACTIONS = WEED.params?.get('allActions') === '1';
const BACKEND = WEED.params?.get('backend') === 'webgpu' ? 'webgpu' : 'webgl';

/**
 * The scene's LpcCharacters for the ?people= parameter: a comma list of some of the 47, `all`, or (nothing, or no name
 * of the 47) DEFAULT_PEOPLE. Each is an asset of its own (its parts are `${name}_part_blown_...` frames), loaded with
 * only the actions the scene plays.
 * @param {string|null|undefined} people
 * @returns {Record<string, { url: string, excludedActions: string[] }>}
 */
export function pickPeople(people) {
  const asked = (people ?? '').trim();
  const wanted = asked.split(',').map((name) => name.trim()).filter((name) => LPC_PEOPLE.includes(name));
  const names = asked === 'all' ? LPC_PEOPLE : wanted.length > 0 ? wanted : DEFAULT_PEOPLE;
  const excludedActions = ALL_ACTIONS ? [] : EXCLUDED_ACTIONS;
  return Object.fromEntries(names.map((name) => [name, { url: `/demos/img/lpc/${name}.lpc`, excludedActions }]));
}

const PEOPLE_ASSETS = pickPeople(WEED.params?.get('people'));
const PEOPLE = Object.keys(PEOPLE_ASSETS);
const CROWD = Math.min(Math.max(parseInt(WEED.params?.get('crowd') ?? '', 10) || 18, 1), 500);
const PERSON_POOL = Math.max(512, CROWD * 2); // room for a full crowd while the one before is despawned
/** ?autoblast=<ms>: the time between blasts the scene sets off by itself; 0 waits for clicks. */
const AUTOBLAST_MS = Math.max(0, parseInt(WEED.params?.get('autoblast') ?? '', 10) || 0);
/** An automatic blast lands this far (px, at most) from the person it picks, so it is not always dead centre. */
const AUTOBLAST_MISS = 14;
/** ?mega=1: every blast bursts everybody; one explosion is shown for each MEGA_PEOPLE_PER_BLAST people. */
const MEGA = WEED.params?.get('mega') === '1';
const MEGA_PEOPLE_PER_BLAST = 25;
/** The kick a mega blast gives everybody, times the one the toughest person bursts at. */
const MEGA_KICK = 1.5;

// ---------------------------------------------------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------------------------------------------------

/** Camera zoom: each world pixel is drawn 2 × 2, so the 64-px LPC frames read well and the whole crowd fits. */
const PIXEL_ZOOM = parseFloat(WEED.params?.get('zoom') ?? '') || 2;
/** How much wider and taller than the view of a crowd of 40 the arena is, so a bigger crowd stands as far apart. */
const ARENA_SCALE = Math.sqrt(Math.max(1, CROWD / 40));
const ARENA_WIDTH = Math.round(560 * ARENA_SCALE);
const ARENA_HEIGHT = Math.round(300 * ARENA_SCALE);
const WORLD_WIDTH = ARENA_WIDTH + 1488;
const WORLD_HEIGHT = ARENA_HEIGHT + 1236;
/** Where people stand and stroll: the middle of the world, about the size of the view. */
const ARENA = {
  left: (WORLD_WIDTH - ARENA_WIDTH) / 2,
  top: (WORLD_HEIGHT - ARENA_HEIGHT) / 2,
  width: ARENA_WIDTH,
  height: ARENA_HEIGHT,
};
/** People start at least this far apart (px). */
const MIN_SPACING = 42;
/** LPC_DIRECTIONS' order: BlastedPeople.facing's index (LpcAnimComponent.direction reads the same names). */
const DIRECTIONS = ['up', 'left', 'down', 'right'];
const DOWN = 2;

// A person's body: a circle at its feet (the .lpc ground point is the entity's position).
const PERSON_RADIUS = 7;
const WALK_SPEED = 24; // px/s
/** How hard a walker corrects its velocity toward the one it wants (1/s), and the most acceleration it uses (px/s²). */
const STEER_GAIN = 4;
const MAX_STEER = 320;
const ARRIVED = 6; // px from the walk's target
const MAX_WALK_MS = 12000;
const IDLE_MS = { min: 1200, max: 5000 };

// The light: night, the street lamps and a flash at each blast. The camera LPC art is drawn with (a floor foreshortened to
// 0.736, a px of height rising 0.752 px: predatorScene/light3d.js), so the lamps light the people as the standing
// figures they are and their shadows fall on the grass.
const ART_FLOOR_SCALE_Y = 0.7364193217154872;
const ART_HEIGHT_SCALE_Y = 0.7516549042792687;
const LAMP_BULB_HEIGHT = 110; // px above the post's foot (demos/img/tallLight.png)
// A light up there spreads its pool: the engine lights the floor brightness × I / (I + h² + d²), I = (radius / 10)²,
// ending at the radius. 600 and 2.4 give about 0.65 at a post's foot and 0.3 in the middle of the arena from the six
// together (with the moonlight, 0.9 and 0.5): pools of light, the middle dim. Predator's 1414 lit it all as by day.
// A bigger arena's lamps reach as much further, so its middle is as lit.
const LAMP_RADIUS = 600 * ARENA_SCALE ** 1.5;
const LAMP_SHADOW_RANGE = 400; // px the people's shadows reach: the light goes further, the shadow tiles stay small
const LAMP_COLOR = 0xffc987;
const LAMP_BRIGHTNESS = 2.4;
/** Where the scene's own posts stand: round the arena, a little outside it. */
const EDGE_LAMP_SPOTS = [
  [ARENA.left - 50, ARENA.top - 200],
  [ARENA.left + ARENA.width / 2, ARENA.top - 450],
  [ARENA.left + ARENA.width + 50, ARENA.top - 200],
  [ARENA.left - 50, ARENA.top + ARENA.height - 100],
  [ARENA.left + ARENA.width / 2, ARENA.top + ARENA.height],
  [ARENA.left + ARENA.width + 50, ARENA.top + ARENA.height],
];
/**
 * ?lamps=<n>: how many street lamps (default the 6 round the arena, at most 64). A stress knob: past 6 the others stand
 * in rows inside the arena, among the people, so more lights, shadow maps and people's shadows load the renderer.
 */
const LAMPS_ASKED = parseInt(WEED.params?.get('lamps') ?? '', 10);
const LAMP_COUNT = Number.isFinite(LAMPS_ASKED) ? Math.min(Math.max(LAMPS_ASKED, 0), 64) : EDGE_LAMP_SPOTS.length;
/** ?shadowsPerLight=<n>: the people's shadows one lamp may cast (lighting.maxShadowsPerLight; 96 without it). */
const SHADOWS_PER_LIGHT = Math.max(1, parseInt(WEED.params?.get('shadowsPerLight') ?? '', 10) || 96);

/** `count` spots spread in even rows over the arena, its proportions kept (the lamps past the six round it). */
function arenaLampSpots(count) {
  const spots = [];
  if (count <= 0) return spots;
  const columns = Math.ceil(Math.sqrt((count * ARENA.width) / ARENA.height));
  const rows = Math.ceil(count / columns);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns && spots.length < count; column++) {
      spots.push([ARENA.left + (ARENA.width * (column + 0.5)) / columns, ARENA.top + (ARENA.height * (row + 0.5)) / rows]);
    }
  }
  return spots;
}

/** Where every post stands: the scene's own round the arena first, then the rest inside it. */
const LAMP_SPOTS = [
  ...EDGE_LAMP_SPOTS.slice(0, LAMP_COUNT),
  ...arenaLampSpots(LAMP_COUNT - EDGE_LAMP_SPOTS.length),
];

// ---------------------------------------------------------------------------------------------------------------------
// The blasts
// ---------------------------------------------------------------------------------------------------------------------

/** Presets in panel order. LpcBlastSettings.preset holds an index into this list. */
export const PRESET_LIST = Object.values(PRESETS);
const DEFAULT_EXPLOSION_SIZE = 4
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
/** How long after a blast a person keeps reading its kick: Box2D applies it on a physics step a frame or two later. */
const KICK_WATCH_MS = 300;
/** A thrown person shows blast_launch at least this long, then blast_fly until it lands. */
const LAUNCH_MS = 280;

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
 * engine's default), so the kick is impulsePerLength × 2 / (π r). This only picks the push; what decides a reaction is
 * the kick read back from the body.
 */
function impulsePerLengthFor(coreKick) {
  const magicNumber = 10
  return (coreKick * Math.PI * PERSON_RADIUS) / magicNumber;
}

/**
 * The panel's knobs, their defaults and their ranges (the panel's sliders read them). The kicks are px/s; the defaults
 * are the owner's (2026-12-08): a grenade bursts the people at its core, throws the ones around it high and knocks down
 * the ones further out, and they bleed twice the blood. A knob with a section starts a new heading in the panel.
 */
export const KNOBS = {
  fallKick: { label: 'Fall past a kick of', min: 10, max: 600, step: 5, value: 10, unit: 'px/s' },
  flyKick: { label: 'Fly past a kick of', min: 50, max: 1500, step: 10, value: 80, unit: 'px/s' },
  burstKick: { label: 'Burst past a kick of', min: 100, max: 3000, step: 25, value: 250, unit: 'px/s' },
  toughnessSpread: { label: 'Toughness varies ±', min: 0, max: 0.6, step: 0.05, value: 0.2, unit: '%' },
  liftPerKick: { label: 'Lift a px/s of kick', min: 0, max: 1.5, step: 0.01, value: 0.94, unit: 'px/s' },
  gravityZ: { label: 'Gravity', min: 100, max: 4000, step: 20, value: 960, unit: 'px/s²' },
  airDamping: { label: 'Damping in the air', min: 0, max: 8, step: 0.1, value: 1.5, unit: '1/s' },
  groundDamping: { label: 'Damping on the grass', min: 0.5, max: 12, step: 0.1, value: 4, unit: '1/s' },
  lieMs: { label: 'Lies on the ground for', min: 0, max: 5000, step: 100, value: 1200, unit: 'ms' },
  bleedHitSpeed: {
    section: 'Blood', label: 'Bleed on a hit past', min: 60, max: 1000, step: 10, value: 210, unit: 'px/s',
  },
  bloodAmount: { label: 'Blood', min: 0, max: 2, step: 0.05, value: 2, unit: '×' },
};

/**
 * The panel's choices. One writer: the panel, on the main thread. Readers: the Detonator (preset, size, respawn) and
 * every Person (the knobs).
 */
export class LpcBlastSettings extends SharedResource {
  static schema = {
    preset: Uint8Array, // index into PRESET_LIST
    size: Float32Array, // scales the whole blast: its look, its reach and its push
    respawn: Uint32Array, // the panel adds 1 to ask for a new crowd
    fallKick: Float32Array, // px/s: a kick past this knocks a person down
    flyKick: Float32Array, // px/s: past this it throws the person through the air
    burstKick: Float32Array, // px/s: past this the person bursts into its parts
    toughnessSpread: Float32Array, // each person's thresholds are theirs × (1 ± this), the same person always as tough
    // In px of height (Transform.z), drawn heightScaleY (0.75 here) px a px on the screen: 0.94 and 960 fly as the
    // 0.71 and 720 screen px did when the demo lifted its figure by hand.
    liftPerKick: Float32Array, // a thrown person leaves the ground at this × the kick, px/s
    gravityZ: Float32Array, // px/s², pulling a thrown person down
    airDamping: Float32Array, // the body's linear damping (1/s) while it flies
    groundDamping: Float32Array, // and on the grass: how far a kick slides it
    lieMs: Float32Array, // how long a fallen or landed person lies before it gets up
    bleedHitSpeed: Float32Array, // px/s: a person that hits something faster than this bleeds
    bloodAmount: Float32Array, // times the blood of bursts, flights, landings and hits (0: none)
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Person
// ---------------------------------------------------------------------------------------------------------------------

const MODE_IDLE = 0;
const MODE_WALK = 1;
const MODE_FALLEN = 2; // knocked down: fall_forward, then lying
const MODE_THROWN = 3; // in the air
const MODE_LANDED = 4; // blast_land, then lying
const MODE_GETTING_UP = 5;

// The reactions to a kick, mildest first.
const REACT_NONE = 0;
const REACT_FALL = 1;
const REACT_FLY = 2;
const REACT_BURST = 3;

const ACTION_NONE = 255;
const ACTION_INDEX = Object.fromEntries(ACTIONS_PLAYED.map((action, k) => [action, k]));

/**
 * A blasted person's state: what is specific to these people. In a component (shared memory) rather than in fields of
 * the instance: the Detonator, on another logic worker, writes the kick fields, and a person may be set up on one
 * worker and ticked on another.
 */
export class BlastedPeople extends Component {
  static ARRAY_SCHEMA = {
    figure: Int32Array, // the PersonFigure riding on it, which draws it (-1: none)
    character: Uint8Array, // its character: an index into LPC_PEOPLE
    action: Uint8Array, // what the figure plays (an index into ACTIONS_PLAYED; ACTION_NONE before the first)
    facing: Uint8Array, // and facing which way (an index into DIRECTIONS)
    mode: Uint8Array, // MODE_IDLE, MODE_WALK, MODE_FALLEN, MODE_THROWN, MODE_LANDED, MODE_GETTING_UP
    modeMs: Float32Array, // time in that mode (lying: time since it came to rest)
    lying: Uint8Array, // fallen or landed: 1 once its fall or landing ended
    idleMs: Float32Array, // how long this idle lasts
    targetX: Float32Array, // where this walk goes
    targetY: Float32Array,
    toughness: Float32Array, // -1..1: where it stands in the crowd's spread (LpcBlastSettings.toughnessSpread)
    // Written by the Detonator before a blast near: how long to keep reading the kick, the velocity before the blast
    // and the blast's centre.
    kickWatchMs: Float32Array,
    startVx: Float32Array,
    startVy: Float32Array,
    blastX: Float32Array,
    blastY: Float32Array,
    // The largest kick read since that blast: its size and its components, px/s; and the part of it already turned into
    // lift (a kick read growing over two ticks lifts once).
    kick: Float32Array,
    kickX: Float32Array,
    kickY: Float32Array,
    liftedKick: Float32Array,
    // Its vertical speed, px of height a second, positive up (its height is its Transform.z).
    vz: Float32Array,
  };
}

/** The .lpc character a Person shows: a child of its Person, at its height (the engine composes the child's z). */
export class PersonFigure extends GameObject {
  static components = [LpcAnimComponent, ShadowCaster];

  onSpawned({ characterName = PEOPLE[0], startDirection = 'down' } = {}) {
    this.lpcAnimComponent.setAsset(characterName, 'idle');
    this.lpcAnimComponent.facing = facingOfDirection(Math.max(0, DIRECTIONS.indexOf(startDirection)));
    // Its layers cast as drawn, at their own height (a character of layers: the guide's ShadowCaster).
    this.shadowCaster.setSprite({ heightScale: 1 });
    // The bottom rows of the boots lie on the floor, so a standing person's shadow starts under both feet (N-492).
    this.shadowCaster.footLength = 3;
  }
}

export class Person extends GameObject {
  // CollisionListener: Box2D's hard hits reach onCollisionHit (a lamp post, another person).
  static components = [RigidBody, Collider, CollisionListener, BlastedPeople];

  onSpawned({ characterName = PEOPLE[0], startDirection = 'down' } = {}) {
    this.collider.radius = PERSON_RADIUS;
    // Box2D reports this body's hits faster than the scene's physics.hitEventThreshold (read when it makes the body).
    this.collider.enableHitEvents = 1;
    this.rigidBody.linearDamping = LpcBlastSettings.groundDamping[0];
    this.setFixedRotation(1); // an .lpc character does not turn: it changes direction
    const i = this.index;
    const figure = PersonFigure.spawn({ parent: this, characterName, startDirection });
    BlastedPeople.figure[i] = figure ? figure.index : -1;
    BlastedPeople.character[i] = Math.max(0, LPC_PEOPLE.indexOf(characterName));
    BlastedPeople.action[i] = ACTION_INDEX.idle;
    BlastedPeople.facing[i] = Math.max(0, DIRECTIONS.indexOf(startDirection));
    BlastedPeople.toughness[i] = Math.random() * 2 - 1;
    BlastedPeople.vz[i] = 0;
    BlastedPeople.kickWatchMs[i] = 0;
    BlastedPeople.kick[i] = 0;
    BlastedPeople.liftedKick[i] = 0;
    setMode(i, MODE_IDLE);
    BlastedPeople.idleMs[i] = randomBetween(IDLE_MS);
    readyToBurst(characterName);
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    if (BlastedPeople.kickWatchMs[i] > 0 && this.readKick(i, deltaTimeMs)) return; // burst: gone
    const mode = BlastedPeople.mode[i];
    // Waiting for a blast's kick, a person on its feet does not steer: only the blast changes its velocity until the
    // kick is read.
    if (BlastedPeople.kickWatchMs[i] > 0 && (mode === MODE_IDLE || mode === MODE_WALK)) return;
    BlastedPeople.modeMs[i] += deltaTimeMs;
    if (mode === MODE_IDLE) this.standAround(i);
    else if (mode === MODE_WALK) this.walk(i);
    else if (mode === MODE_THROWN) this.fly(i, deltaTimeMs);
    else if (mode === MODE_GETTING_UP) this.finishGettingUp(i);
    else this.lieDown(i);
  }

  /**
   * A hard hit (Box2D's contact-hit): faster than the panel's speed, it bleeds at the contact, toward what it hit. A hit
   * between two people calls both, and both bleed.
   */
  onCollisionHit(otherIndex, px, py, nx, ny, approachSpeed) {
    const threshold = LpcBlastSettings.bleedHitSpeed[0];
    if (approachSpeed < threshold) return;
    bleedOnHit({
      x: px,
      y: py,
      z: Transform.z[this.index],
      nx,
      ny,
      speed: approachSpeed,
      threshold,
      amount: LpcBlastSettings.bloodAmount[0],
    });
  }

  /** The kick the last blast gave the body so far, and what it does. Bursts: returns true, despawned. */
  readKick(i, deltaTimeMs) {
    const kickX = RigidBody.vx[i] - BlastedPeople.startVx[i];
    const kickY = RigidBody.vy[i] - BlastedPeople.startVy[i];
    const kick = Math.sqrt(kickX * kickX + kickY * kickY);
    if (kick > BlastedPeople.kick[i]) {
      BlastedPeople.kick[i] = kick;
      BlastedPeople.kickX[i] = kickX;
      BlastedPeople.kickY[i] = kickY;
    }
    const reaction = reactionTo(i, BlastedPeople.kick[i]);
    if (reaction === REACT_BURST) {
      this.burst(i);
      return true;
    }
    if (reaction === REACT_FLY) this.launch(i);
    else if (reaction === REACT_FALL) this.knockDown(i);
    BlastedPeople.kickWatchMs[i] -= deltaTimeMs;
    return false;
  }

  burst(i) {
    const figure = BlastedPeople.figure[i];
    burstIntoGibs({
      x: this.x,
      y: this.y,
      z: Transform.z[i],
      character: LPC_PEOPLE[BlastedPeople.character[i]],
      direction: DIRECTIONS[BlastedPeople.facing[i]],
      kickX: BlastedPeople.kickX[i],
      kickY: BlastedPeople.kickY[i],
      gibKick: LpcBlastSettings.burstKick[0],
      bloodAmount: LpcBlastSettings.bloodAmount[0],
    });
    // The figure goes with it on this frame (a parent's despawn takes its children a frame later).
    if (figure >= 0) PersonFigure.despawn(figure);
    this.despawn();
  }

  /** Thrown, or thrown higher if it flies already: it faces away from the blast, the way the push sends it flying. */
  launch(i) {
    const lift = BlastedPeople.kick[i] - BlastedPeople.liftedKick[i];
    if (lift > 0) {
      BlastedPeople.vz[i] += LpcBlastSettings.liftPerKick[0] * lift;
      BlastedPeople.liftedKick[i] = BlastedPeople.kick[i];
    }
    if (BlastedPeople.mode[i] === MODE_THROWN) return;
    setMode(i, MODE_THROWN);
    this.rigidBody.linearDamping = LpcBlastSettings.airDamping[0];
    this.play(i, 'blast_launch', this.awayFromBlast(i), false);
  }

  /** Knocked down where it stands, falling away from the blast. A person already down or in the air stays as it is. */
  knockDown(i) {
    const mode = BlastedPeople.mode[i];
    if (mode !== MODE_IDLE && mode !== MODE_WALK && mode !== MODE_GETTING_UP) return;
    setMode(i, MODE_FALLEN);
    this.play(i, 'fall_forward', this.awayFromBlast(i), false);
  }

  /**
   * In the air: gravity first, then the height (Transform.z, which the figure takes as its child), as a particle with
   * height flies; it lands at 0. It bleeds all the way, and splashes blood where it lands.
   */
  fly(i, deltaTimeMs) {
    const s = deltaTimeMs * 0.001;
    BlastedPeople.vz[i] -= LpcBlastSettings.gravityZ[0] * s;
    let z = Transform.z[i] + BlastedPeople.vz[i] * s;
    const landed = z <= 0 && BlastedPeople.vz[i] < 0;
    if (landed) z = 0;
    this.z = z;
    if (landed) {
      bleedOnLanding({
        x: this.x,
        y: this.y,
        vx: RigidBody.vx[i],
        vy: RigidBody.vy[i],
        impactSpeed: -BlastedPeople.vz[i], // still the speed it came down at
        amount: LpcBlastSettings.bloodAmount[0],
      });
      BlastedPeople.vz[i] = 0;
      this.rigidBody.linearDamping = LpcBlastSettings.groundDamping[0];
      setMode(i, MODE_LANDED);
      this.play(i, 'blast_land', BlastedPeople.facing[i], false);
      return;
    }
    // Drops from its chest, slower than it, fall behind it: a streak of blood along its flight.
    bleedInFlight({
      x: this.x,
      y: this.y,
      z: Transform.z[i],
      vx: RigidBody.vx[i],
      vy: RigidBody.vy[i],
      vz: BlastedPeople.vz[i],
      dtMs: deltaTimeMs,
      amount: LpcBlastSettings.bloodAmount[0],
    });
    if (BlastedPeople.modeMs[i] >= LAUNCH_MS) this.show(i, 'blast_fly', BlastedPeople.facing[i]);
  }

  /** On the ground after a fall or a landing: once it ends, LpcBlastSettings.lieMs lying there, then it gets up. */
  lieDown(i) {
    if (BlastedPeople.lying[i] === 0) {
      if (!this.figureDone(i)) return;
      BlastedPeople.lying[i] = 1;
      BlastedPeople.modeMs[i] = 0;
      return;
    }
    if (BlastedPeople.modeMs[i] < LpcBlastSettings.lieMs[0]) return;
    // get_up is the same drawing whichever way it faced (LPC draws hurt facing the camera only): it ends facing it.
    setMode(i, MODE_GETTING_UP);
    BlastedPeople.liftedKick[i] = 0;
    this.play(i, 'get_up', DOWN, false);
  }

  finishGettingUp(i) {
    if (!this.figureDone(i)) return;
    this.show(i, 'idle', DOWN);
    setMode(i, MODE_IDLE);
    BlastedPeople.idleMs[i] = randomBetween(IDLE_MS);
  }

  standAround(i) {
    if (BlastedPeople.modeMs[i] < BlastedPeople.idleMs[i]) return;
    // Off for a stroll to some spot of the arena.
    BlastedPeople.targetX[i] = ARENA.left + Math.random() * ARENA.width;
    BlastedPeople.targetY[i] = ARENA.top + Math.random() * ARENA.height;
    setMode(i, MODE_WALK);
  }

  walk(i) {
    const dx = BlastedPeople.targetX[i] - this.x;
    const dy = BlastedPeople.targetY[i] - this.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance < ARRIVED || BlastedPeople.modeMs[i] > MAX_WALK_MS) {
      this.show(i, 'idle', BlastedPeople.facing[i]);
      setMode(i, MODE_IDLE);
      BlastedPeople.idleMs[i] = randomBetween(IDLE_MS);
      return;
    }
    // The velocity it wants, reached with a capped acceleration that also beats the damping: never setVelocity, which
    // would wipe out a blast's push on a frame the kick is not read yet.
    const damping = LpcBlastSettings.groundDamping[0];
    const wantVx = (dx / distance) * WALK_SPEED;
    const wantVy = (dy / distance) * WALK_SPEED;
    let ax = damping * wantVx + STEER_GAIN * (wantVx - RigidBody.vx[i]);
    let ay = damping * wantVy + STEER_GAIN * (wantVy - RigidBody.vy[i]);
    const accel = Math.sqrt(ax * ax + ay * ay);
    if (accel > MAX_STEER) {
      ax *= MAX_STEER / accel;
      ay *= MAX_STEER / accel;
    }
    this.addAcceleration(ax, ay);
    this.show(i, 'walk', directionOf(wantVx, wantVy));
    // The grass's damping as the panel has it now (a walker is on the ground).
    this.rigidBody.linearDamping = damping;
  }

  /** The direction away from the last blast (DIRECTIONS index). */
  awayFromBlast(i) {
    return directionOf(this.x - BlastedPeople.blastX[i], this.y - BlastedPeople.blastY[i]);
  }

  /** The figure plays `action` facing `facing` from its first frame (a turn keeps the phase of the action it plays). */
  play(i, action, facing, loop) {
    BlastedPeople.action[i] = ACTION_INDEX[action];
    BlastedPeople.facing[i] = facing;
    const figure = BlastedPeople.figure[i];
    if (figure >= 0) {
      LpcAnimComponent.setFacing(figure, facingOfDirection(facing));
      LpcAnimComponent.play(figure, action, loop);
    }
  }

  /** A looping action, unless the figure already plays it that way (play() would start it over). */
  show(i, action, facing) {
    if (BlastedPeople.action[i] !== ACTION_INDEX[action] || BlastedPeople.facing[i] !== facing) this.play(i, action, facing, true);
  }

  /** Whether the figure's play-once action is on its last frame. */
  figureDone(i) {
    const figure = BlastedPeople.figure[i];
    return figure < 0 || LpcAnimComponent.currentFrame(figure) >= LpcAnimComponent.frameCount(figure);
  }
}

function setMode(i, mode) {
  BlastedPeople.mode[i] = mode;
  BlastedPeople.modeMs[i] = 0;
  BlastedPeople.lying[i] = 0;
}

/** What a kick of this size does to person i: the panel's thresholds, scaled by how tough this person is. */
function reactionTo(i, kick) {
  const toughness = 1 + LpcBlastSettings.toughnessSpread[0] * BlastedPeople.toughness[i];
  if (kick >= LpcBlastSettings.burstKick[0] * toughness) return REACT_BURST;
  if (kick >= LpcBlastSettings.flyKick[0] * toughness) return REACT_FLY;
  if (kick >= LpcBlastSettings.fallKick[0] * toughness) return REACT_FALL;
  return REACT_NONE;
}

/** The .lpc direction closest to a heading (a DIRECTIONS index): the larger of its two axes. */
function directionOf(dx, dy) {
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 1 : 3;
  return dy < 0 ? 0 : 2;
}

/** The facing (world radians, y down) that draws DIRECTIONS index d: up 3π/2, left π, down π/2, right 0. */
function facingOfDirection(d) {
  return (3 - d) * Math.PI * 0.5;
}

/** A new crowd in the arena, people at least MIN_SPACING apart, the characters dealt in turn from a random one. */
function spawnCrowd() {
  const taken = LAMP_SPOTS.map(([x, y]) => ({ x, y }));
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
// Street lamps
// ---------------------------------------------------------------------------------------------------------------------

/** A lamp post (predatorScene's tall light): a warm light up on its bulb, casting the people's shadows; its post stops
 * people and the other lamps' light. */
export class StreetLamp extends GameObject {
  static components = [Collider, SpriteRenderer, LightEmitter, ShadowCaster];

  onSpawned() {
    this.setSprite('tallLight');
    this.setAnchor(0.5, 0.9);
    const light = this.lightEmitter;
    light.color = LAMP_COLOR;
    light.radius = LAMP_RADIUS;
    light.brightness = LAMP_BRIGHTNESS;
    // The bulb: the pool is lit from up there (centred on the foot, flatter than a light on the ground), the glow on it.
    light.elevation = LAMP_BULB_HEIGHT;
    light.glowOffsetY = -LAMP_BULB_HEIGHT;
    light.glow = 0.3; // times the brightness: about the halo predatorScene's lamps show
    light.castShadows = 1;
    light.shadowRange = LAMP_SHADOW_RANGE;
    this.collider.radius = 12;
    // this.setAnchor(0.5, 0.9)
  }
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
    const size = LpcBlastSettings.size[0] > 0 ? LpcBlastSettings.size[0] : DEFAULT_EXPLOSION_SIZE;
    if (preset.palette !== this.palette) {
      this.palette = preset.palette;
      setExplosionPalette(preset.palette);
    }
    explode(x, y, preset, { size });

    const blastRadius = blastRadiusOf(preset, size);
    const pushRadius = blastRadius * PUSH_REACH;
    // The blast lights the people and the lamp posts round it for a moment, and throws their shadows away from it.
    Flash.spawn({
      x, y, radius: blastRadius * 14, color: 0xffb35c, brightness: 2.5, glow: 0, lifespan: 260,
      castShadows: true, elevation: blastRadius,
    });
    // Everyone Box2D may reach (its radius, the falloff past it, the body's own radius) notes its velocity first: the
    // kick is the change Box2D makes to it (see the top of this file). Nothing can be pushed before this: the explosion is
    // queued for the physics worker after it.
    const reach = MEGA ? Infinity : pushRadius * 1.5 + PERSON_RADIUS;
    const people = Person.getAllActive();
    for (let k = 0; k < people.length; k++) {
      const i = people[k];
      const dx = Transform.x[i] - x;
      const dy = Transform.y[i] - y;
      if (dx * dx + dy * dy > reach * reach) continue;
      // ?mega=1: the velocity before the blast is written as if a deadly kick away from it had been given already, so
      // everybody reads it, and bursts, on their next tick.
      const megaKick = MEGA ? megaKickSpeed() / Math.max(1, Math.sqrt(dx * dx + dy * dy)) : 0;
      BlastedPeople.startVx[i] = RigidBody.vx[i] - dx * megaKick;
      BlastedPeople.startVy[i] = RigidBody.vy[i] - dy * megaKick;
      BlastedPeople.blastX[i] = x;
      BlastedPeople.blastY[i] = y;
      BlastedPeople.kick[i] = 0;
      BlastedPeople.kickX[i] = 0;
      BlastedPeople.kickY[i] = 0;
      BlastedPeople.liftedKick[i] = 0;
      BlastedPeople.kickWatchMs[i] = KICK_WATCH_MS; // last: the person reads its kick once the rest is written
    }
    if (MEGA) explodeOverTheCrowd(people, preset, size);
    Box2d.explode({ x, y, radius: pushRadius, impulsePerLength: impulsePerLengthFor(coreKickOf(blastRadius)) });
  }
}

/** ?mega=1: what a blast looks like, again and again over the arena, on people picked at random. */
function explodeOverTheCrowd(people, preset, size) {
  for (let shown = 1; shown < people.length / MEGA_PEOPLE_PER_BLAST; shown++) {
    const i = people[Math.floor(Math.random() * people.length)];
    explode(Transform.x[i], Transform.y[i], preset, { size });
  }
}

/** ?mega=1: a kick (px/s) that bursts even the toughest person, as the panel's knobs are now. */
function megaKickSpeed() {
  return LpcBlastSettings.burstKick[0] * (1 + LpcBlastSettings.toughnessSpread[0]) * MEGA_KICK;
}

// ---------------------------------------------------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------------------------------------------------

/** How many people can burst in one tick and still have every particle of their gore drawn, and every call kept. */
export const GORE_PEOPLE_AT_ONCE = 300;
/**
 * The most particles one body throws: at the panel's default Blood (2×) and a kick twice the burst threshold (the most
 * gore burstIntoGibs gives), 12 parts (the most any of the 47 people has) with their trails, bits of guts, and the
 * mist, spray and splats of blood. The test counts it again for every person.
 */
export const GORE_PARTICLES_PER_BODY = 1067;
/**
 * The gore layer's particles, 320 100: how many it draws at once (those in view, of calls that have not ended) of the
 * people a logic worker ticks, and the scene runs one (the default). The engine rounds it up to a power of two.
 */
export const GORE_MAX_PARTICLES = GORE_PEOPLE_AT_ONCE * GORE_PARTICLES_PER_BODY;

/** ?<name>=<number>: a knob's start value from the page's query, else its default. */
function knobFromQuery(param, knob) {
  const v = parseFloat(WEED.params?.get(param) ?? '');
  return Number.isFinite(v) && v >= 0 ? v : knob.value;
}

export class LpcBlastScene extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    // As Blastforge: hard pixels, and the y-sort that orders the people and each blast among them.
    // Physics stays on with its defaults (no gravity: a top-down floor).
    renderer: { backend: BACKEND, atlasScaleMode: 'nearest', ySort: true },
    // Box2D's contact-hit events (Person.onCollisionHit) faster than the lowest speed the panel's "Bleed on a hit past"
    // offers: the knob picks among them. People walking into each other meet at 48 px/s at most, under it.
    physics: { hitEventThreshold: KNOBS.bleedHitSpeed.min },
    particle: {
      decals: true, // landed parts, blood and debris stay on the ground (the scorch is the ground layer's own picture)
      decalsResolution: 1, // one decal texel per world pixel: the parts' stains as sharp as the parts
    },
    // The 3D light mode: LPC art's camera (see ART_FLOOR_SCALE_Y), the lamps' shadows from shadow maps, at night.
    camera: { floorScaleY: ART_FLOOR_SCALE_Y, heightScaleY: ART_HEIGHT_SCALE_Y },
    lighting: {
      enabled: true,
      baseAmbient: 0.02, // moonlight: the grass between the lamps still reads
      shadows: true,
      pixelArt: true, // each pixel of the art lit or shaded whole, the shadows' edges on the LPC pixel grid
      // Room for every lamp (?lamps) and the blasts' flashes beside them: the scene's six lamps take 16 and 12.
      maxLights: Math.max(16, LAMP_COUNT + 10),
      maxShadowCastingLights: Math.max(12, LAMP_COUNT + 6),
      maxShadowsPerLight: SHADOWS_PER_LIGHT,
      resolution: 1,
      shadowResolution: 1,
      maxFlashes: 32,
      sun: { enabled: false },
    },
    layers: {
      [GROUND_LAYER]: groundLayer({ worldWidth: WORLD_WIDTH, worldHeight: WORLD_HEIGHT }),
      ...explosionLayers({ pixelZoom: PIXEL_ZOOM, palette: PRESET_LIST[DEFAULT_PRESET].palette }),
      // Under the explosions' field (3.5): a blast's fire and smoke pass over the blood, not the other way round. Where
      // a pixel is solid, which is nearly all of the gore, the depth decides and this order does not matter.
      ...goreLayers({ zIndex: 3.4, maxParticlesPerThread: GORE_MAX_PARTICLES }),
    },
  };

  static entities = [
    [Detonator, 1],
    [Person, PERSON_POOL],
    [PersonFigure, PERSON_POOL],
    [StreetLamp, Math.max(1, LAMP_SPOTS.length)],
  ];

  static sharedResources = [
    [LpcBlastSettings, LpcBlastSettings.schema],
    [ScorchMap, scorchSchema(WORLD_WIDTH, WORLD_HEIGHT)],
  ];

  static assets = {
    LpcCharacters: PEOPLE_ASSETS,
    textures: { ...explosionAssets.textures, tallLight: '/demos/img/tallLight.png' },
  };

  async create() {
    LpcBlastSettings.preset[0] = START_PRESET;
    LpcBlastSettings.size[0] = parseFloat(WEED.params?.get('size') ?? '') || DEFAULT_EXPLOSION_SIZE;
    for (const [name, knob] of Object.entries(KNOBS)) LpcBlastSettings[name][0] = knob.value;
    LpcBlastSettings.fallKick[0] = knobFromQuery('fall', KNOBS.fallKick);
    LpcBlastSettings.flyKick[0] = knobFromQuery('fly', KNOBS.flyKick);
    LpcBlastSettings.burstKick[0] = knobFromQuery('burst', KNOBS.burstKick);

    Camera.setZoom(PIXEL_ZOOM);
    Camera.centerOn(WORLD_WIDTH / 2, WORLD_HEIGHT / 2);

    // The panel is DOM: main thread only, so it is loaded here rather than imported by the workers.
    const { buildLpcBlastPanel } = await import('./lpcBlastPanel.js');
    this._removePanel = buildLpcBlastPanel({
      presets: PRESET_LIST,
      settings: LpcBlastSettings,
      knobs: KNOBS,
      coreKick: (presetIndex, size) => coreKickOf(blastRadiusOf(PRESET_LIST[presetIndex], size)),
    });
  }

  createNewGame() {
    Detonator.spawn();
    for (const [x, y] of LAMP_SPOTS) StreetLamp.spawn({ x, y });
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
