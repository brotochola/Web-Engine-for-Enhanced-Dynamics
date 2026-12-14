// LPC Crowd: every character of demos/img/lpc (its index.json) in one crowd, each person doing random actions: walking,
// running or backing off in a direction of its own, standing in place (idling, talking, aiming, sitting...), a shot or a
// punch played once, or a fall, a moment on the ground and a get_up. A slider sets how many people there are, 0 to
// 100 000, for testing how the engine copes (the debug overlay shows each worker's time).
//
//   wheel / right drag   zoom / pan
//   F or "Fit"           the whole crowd in view
//   H                    hide the panel
//   ?people=<n>          how many at the start (default 10 000)
//   ?characters=<n>      load only the first n characters (default all): packs an atlas of its own
//   ?baked=0             pack the atlas on the spot from the .lpc files instead of loading the baked one (baked/)
//   ?backend=webgpu      the renderer's backend (default webgl)
//
// How it is built:
//   - The panel (main thread, lpcCrowdPanel.js) writes the count it wants into CrowdSettings.target.
//   - The CrowdDirector (one entity, pinned to logic worker 0, so CrowdSettings has one writer) spawns or despawns people
//     towards it, a few thousand a frame, and writes how many are alive into CrowdSettings.alive.
//   - 47 characters are 54 MB of .lpc files and about 65 000 pieces, which many have in common. The baked atlas (BAKED) has
//     each piece and each animation table once: 12 MB, and none of the .lpc files is downloaded. A loading screen
//     (crowdLoading.js) says what the load is doing until the first frame is drawn.
//   - Each CrowdPerson keeps its state in the CrowdPersonState component (shared memory: its tick may run on any logic
//     worker), and picks a new action when the one it plays is over.
import { CrowdLoading } from './crowdLoading.js';

const { Scene, GameObject, Component, SharedResource, LpcAnimComponent, Camera, Keyboard, Mouse, LAYER_KIND } = WEED;

const param = (name) => WEED.params?.get(name) ?? null;

// ---------------------------------------------------------------------------------------------------------------------
// The characters and their actions
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Every character in demos/img/lpc, by asset name, in its index.json's order: a man and a woman in turn (m01, w01, ...,
 * m22), then the police. demos/tests/lpcCrowdDemo.test.js checks the list against index.json. Not imported from it: the
 * bundle's workers compile a scene module without import attributes (`with { type: 'json' }`).
 */
export const CHARACTERS = [
  ...Array.from({ length: 43 }, (_, k) => `${k % 2 ? 'w' : 'm'}${String((k >> 1) + 1).padStart(2, '0')}`),
  'police-man', 'police-woman', 'police-classic-man', 'police-classic-woman',
];
/** The ones this load deals: all of them, or the first ?characters=. */
const LOADED = CHARACTERS.slice(0, Math.min(Math.max(parseInt(param('characters') ?? '', 10) || CHARACTERS.length, 1), CHARACTERS.length));

/**
 * All the characters' pieces packed beforehand into one atlas (baked/), loaded instead of their .lpc files. A load of fewer
 * characters (?characters=) packs its own, and so does ?baked=0: after changing an .lpc, until it is baked again (demos/tests/lpcCrowdDemo.test.js fails while the bake is older than the .lpc files):
 *   node scripts/bakeBigAtlas.mjs --scene /demos/lpcCrowdDemo/lpcCrowdDemo.js --export LpcCrowdDemo --out demos/lpcCrowdDemo/baked --ffmpeg
 */
const BAKED = LOADED.length === CHARACTERS.length && param('baked') !== '0';

/**
 * The actions people pick from, by what they do with them. Every action of the generator's characters is in one group
 * (demos/tests/lpcCrowdDemo.test.js checks it against the files), so a new action shows up as a failing test.
 */
export const ACTION_GROUPS = {
  // Walks: forward, at a walking pace, facing where they go.
  walk: [
    'walk', 'walk_look_up', 'walk_look_left', 'walk_look_down', 'walk_look_right', 'phone_walk', 'phone_look_walk',
    'bag_walk', 'hurt_walk', 'shotgun_walk', 'shotgun_aim_walk', 'm16_walk', 'm16_aim_walk', 'ak47_walk',
    'ak47_aim_walk', 'pistol_walk', 'pistol_aim_walk', 'revolver_walk', 'revolver_aim_walk', 'bazooka_walk',
    'bazooka_aim_walk',
  ],
  // Runs: forward, faster.
  run: [
    'run', 'run_look_up', 'run_look_left', 'run_look_down', 'run_look_right', 'panic_run', 'shotgun_run', 'm16_run',
    'ak47_run', 'pistol_run', 'revolver_run', 'bazooka_run',
  ],
  // Backing off while aiming: they move the other way from where they face.
  backOff: ['shotgun_aim_back', 'm16_aim_back', 'ak47_aim_back', 'pistol_aim_back', 'revolver_aim_back',
    'bazooka_aim_back'],
  // Looping actions played standing, facing one of the four directions.
  stand: [
    'idle', 'idle_look_up', 'idle_look_left', 'idle_look_down', 'idle_look_right', 'phone_idle', 'phone_look_idle',
    'bag_idle', 'talk', 'guard', 'hands_up', 'kneel_hands_up', 'cower', 'sit', 'emote', 'jump', 'climb', 'watering',
    'combat', 'spellcast', 'thrust', 'slash', 'shoot', '1h_slash', '1h_backslash', '1h_halfslash', 'shotgun_aim',
    'm16_aim', 'ak47_aim', 'pistol_aim', 'revolver_aim', 'bazooka_aim',
  ],
  // Played once, standing; then the next action.
  once: [
    'jab', 'cross', 'kick', 'shove', 'baton_strike', 'hit_front', 'hit_back', 'shotgun_shoot', 'shotgun_butt',
    'm16_shoot', 'm16_butt', 'ak47_shoot', 'ak47_butt', 'pistol_shoot', 'pistol_whip', 'revolver_shoot', 'revolver_whip',
    'shotgun_raise', 'shotgun_lower', 'm16_raise', 'm16_lower', 'ak47_raise', 'ak47_lower', 'pistol_raise', 'pistol_lower',
    'revolver_raise', 'revolver_lower', 'bazooka_raise', 'bazooka_lower', 'bazooka_shoot', 'throw',
  ],
  // Played once, ending on the ground: a moment lying there, then GET_UP.
  fall: ['fall_forward', 'fall_backward', 'die_shot_gut', 'die_shot_knockback', 'die_shot_spin', 'hurt'],
};

/** What a person does after a fall. */
export const GET_UP = 'get_up';

/** Actions nobody plays here (a blast's flight needs its height above the floor), left out of the atlas. */
export const UNPLAYED_ACTIONS = ['blast_launch', 'blast_fly', 'blast_land'];

/** How often each group is picked (shares of 1): mostly moving, so the crowd goes every way. */
const GROUP_SHARES = { walk: 0.36, run: 0.12, backOff: 0.04, stand: 0.3, once: 0.13, fall: 0.05 };

/** Speeds, px a frame at 60 fps. */
const WALK_SPEED = 0.9;
const RUN_SPEED = 2.1;
const BACK_OFF_SPEED = 0.6;
/** How long a looping action lasts before the next one (ms). */
const LOOP_MS = { min: 1500, max: 6000 };
/** How long a fallen person lies on the ground (ms). */
const LIE_MS = { min: 800, max: 2500 };
/** How long a once action's last frame stays before the next action (ms). */
const LAST_FRAME_MS = 150;

// What a person is doing, in CrowdPersonState.step.
const STEP_LOOP = 0; // a looping action, until its time is up
const STEP_ONCE = 1; // a once action (a fall, get_up), until its last frame
const STEP_HOLD = 2; // on that last frame, until its time is up

// What comes after a once action, in CrowdPersonState.after.
const AFTER_NEXT = 0; // the next random action
const AFTER_GET_UP = 1; // get_up (it fell)

// Each action as a flat table: its name, its group's step and its speed, picked by an index.
const PICKS = [];
for (const [group, actions] of Object.entries(ACTION_GROUPS)) {
  for (const action of actions) PICKS.push({ group, action });
}
/** Cumulative shares, one per pick: a random number in [0, 1) finds its pick by the first share above it. */
const PICK_UPTO = new Float32Array(PICKS.length);
{
  let upTo = 0;
  PICKS.forEach((pick, k) => {
    upTo += GROUP_SHARES[pick.group] / ACTION_GROUPS[pick.group].length;
    PICK_UPTO[k] = upTo;
  });
  PICK_UPTO[PICKS.length - 1] = 1;
}

function randomPick() {
  const r = Math.random();
  let k = 0;
  while (PICK_UPTO[k] <= r) k++;
  return PICKS[k];
}

function randomBetween({ min, max }) {
  return min + Math.random() * (max - min);
}

// ---------------------------------------------------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------------------------------------------------

/** The most people the slider offers (and the pool holds). */
export const MAX_PEOPLE = 100000;
/** The floor each person gets, px²: the crowd's area grows with the count, about 40 px between people. */
const AREA_PER_PERSON = 40 * 40;
/** A 16:9 world that holds MAX_PEOPLE at that density. */
const WORLD_WIDTH = Math.ceil(Math.sqrt((MAX_PEOPLE * AREA_PER_PERSON * 16) / 9));
const WORLD_HEIGHT = Math.ceil((WORLD_WIDTH * 9) / 16);
/** How close to the world's edge a person turns back (px). */
const EDGE = 40;

const START_PEOPLE = Math.min(Math.max(parseInt(param('people') ?? '', 10) || 10000, 0), MAX_PEOPLE);
const BACKEND = param('backend') === 'webgpu' ? 'webgpu' : 'webgl';

/** The 16:9 rectangle about the world's centre where a crowd of `count` stands (spawns land in it). */
export function crowdArea(count) {
  const width = Math.min(WORLD_WIDTH - 2 * EDGE, Math.sqrt((Math.max(count, 1) * AREA_PER_PERSON * 16) / 9));
  const height = Math.min(WORLD_HEIGHT - 2 * EDGE, (width * 9) / 16);
  return { x: (WORLD_WIDTH - width) / 2, y: (WORLD_HEIGHT - height) / 2, width, height };
}

// ---------------------------------------------------------------------------------------------------------------------
// The panel's settings
// ---------------------------------------------------------------------------------------------------------------------

/** One writer each: the panel writes target, the CrowdDirector writes alive. */
export class CrowdSettings extends SharedResource {
  static schema = {
    target: Uint32Array, // how many people the panel asks for
    alive: Uint32Array, // how many there are now
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// A person
// ---------------------------------------------------------------------------------------------------------------------

/** A person's state: in a component, since its tick may run on any logic worker from one frame to the next. */
export class CrowdPersonState extends Component {
  static ARRAY_SCHEMA = {
    step: Uint8Array, // STEP_LOOP, STEP_ONCE, STEP_HOLD
    after: Uint8Array, // after a once action: AFTER_NEXT or AFTER_GET_UP
    leftMs: Float32Array, // a looping action's or a held last frame's time left
    vx: Float32Array, // px a frame (0 standing)
    vy: Float32Array,
    backwards: Uint8Array, // 1: it faces away from where it moves (backing off)
  };
}

export class CrowdPerson extends GameObject {
  static components = [LpcAnimComponent, CrowdPersonState];

  onSpawned({ character = 0 } = {}) {
    // A little faster or slower than the next person, so the crowd does not step in time.
    this.lpcAnimComponent.setAsset(LOADED[character % LOADED.length], 'idle', { playbackRate: 0.85 + Math.random() * 0.3 });
    this.startRandomAction();
  }

  tick(dtRatio, deltaTimeMs) {
    const i = this.index;
    const vx = CrowdPersonState.vx[i];
    const vy = CrowdPersonState.vy[i];
    if (vx !== 0 || vy !== 0) this.move(i, vx * dtRatio, vy * dtRatio);

    if (CrowdPersonState.step[i] === STEP_ONCE) {
      // On its last frame (currentFrame counts from 1) it holds there: a moment, or lying a while after a fall.
      if (LpcAnimComponent.currentFrame(i) < LpcAnimComponent.frameCount(i)) return;
      CrowdPersonState.step[i] = STEP_HOLD;
      CrowdPersonState.leftMs[i] = CrowdPersonState.after[i] === AFTER_GET_UP ? randomBetween(LIE_MS) : LAST_FRAME_MS;
      return;
    }
    CrowdPersonState.leftMs[i] -= deltaTimeMs;
    if (CrowdPersonState.leftMs[i] > 0) return;
    if (CrowdPersonState.step[i] === STEP_HOLD && CrowdPersonState.after[i] === AFTER_GET_UP) this.getUp(i);
    else this.startRandomAction();
  }

  /** A step of (dx, dy); at the world's edge it turns back. */
  move(i, dx, dy) {
    const x = this.x + dx;
    const y = this.y + dy;
    this.x = x;
    this.y = y;
    const outX = (x < EDGE && dx < 0) || (x > WORLD_WIDTH - EDGE && dx > 0);
    const outY = (y < EDGE && dy < 0) || (y > WORLD_HEIGHT - EDGE && dy > 0);
    if (!outX && !outY) return;
    if (outX) CrowdPersonState.vx[i] = -CrowdPersonState.vx[i];
    if (outY) CrowdPersonState.vy[i] = -CrowdPersonState.vy[i];
    // Facing by its velocity turns a walker round by itself; one backing off faces the other way, by hand.
    if (CrowdPersonState.backwards[i] === 1) {
      this.lpcAnimComponent.facing = Math.atan2(-CrowdPersonState.vy[i], -CrowdPersonState.vx[i]);
    }
  }

  startRandomAction() {
    const i = this.index;
    const { group, action } = randomPick();
    const lpc = this.lpcAnimComponent;
    const moving = group === 'walk' || group === 'run' || group === 'backOff';
    const speed = group === 'run' ? RUN_SPEED : group === 'backOff' ? BACK_OFF_SPEED : WALK_SPEED;
    const heading = Math.random() * Math.PI * 2;
    CrowdPersonState.vx[i] = moving ? Math.cos(heading) * speed : 0;
    CrowdPersonState.vy[i] = moving ? Math.sin(heading) * speed : 0;
    CrowdPersonState.backwards[i] = group === 'backOff' ? 1 : 0;
    if (group === 'walk' || group === 'run') {
      lpc.facing = heading;
      lpc.facingFrom = 'velocity';
    } else {
      lpc.facingFrom = 'manual';
      // Backing off faces away from its heading; the rest face one of the four directions.
      lpc.facing = group === 'backOff' ? heading + Math.PI : Math.floor(Math.random() * 4) * Math.PI * 0.5;
    }
    const loops = moving || group === 'stand';
    CrowdPersonState.step[i] = loops ? STEP_LOOP : STEP_ONCE;
    CrowdPersonState.after[i] = group === 'fall' ? AFTER_GET_UP : AFTER_NEXT;
    CrowdPersonState.leftMs[i] = loops ? randomBetween(LOOP_MS) : 0;
    lpc.play(action, loops);
  }

  getUp(i) {
    CrowdPersonState.step[i] = STEP_ONCE;
    CrowdPersonState.after[i] = AFTER_NEXT;
    this.lpcAnimComponent.play(GET_UP, false);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The director
// ---------------------------------------------------------------------------------------------------------------------

/** At most this many spawns or despawns a frame, so a big jump of the slider does not stall a frame. */
const SPAWNS_PER_FRAME = 2500;
const DESPAWNS_PER_FRAME = 10000;

/** Brings the crowd to the panel's count. Pinned to logic worker 0: its list of people lives on that thread. */
export class CrowdDirector extends GameObject {
  static components = [];
  static forceProcessOnLogicWorker = 0;

  /** The people it spawned, in order (the newest go first). */
  people = new Int32Array(MAX_PEOPLE);
  count = 0;
  /** The next character to deal: they take turns, so every character loaded is in any crowd at least that big. */
  nextCharacter = 0;

  tick() {
    const target = Math.min(CrowdSettings.target[0], MAX_PEOPLE);
    if (this.count < target) this.spawnPeople(Math.min(target - this.count, SPAWNS_PER_FRAME), target);
    else if (this.count > target) this.despawnPeople(Math.min(this.count - target, DESPAWNS_PER_FRAME));
    CrowdSettings.alive[0] = this.count;
  }

  spawnPeople(n, target) {
    const area = crowdArea(target);
    for (let k = 0; k < n; k++) {
      const person = CrowdPerson.spawn({
        x: area.x + Math.random() * area.width,
        y: area.y + Math.random() * area.height,
        character: this.nextCharacter,
      });
      if (person === null) return; // the pool is full
      this.people[this.count++] = person.index;
      this.nextCharacter = (this.nextCharacter + 1) % LOADED.length;
    }
  }

  despawnPeople(n) {
    for (let k = 0; k < n; k++) CrowdPerson.despawn(this.people[--this.count]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The scene
// ---------------------------------------------------------------------------------------------------------------------

export class LpcCrowdDemo extends Scene {
  static config = {
    worldWidth: WORLD_WIDTH,
    worldHeight: WORLD_HEIGHT,
    // Nobody has a body: without physics, no Box2D memory sized for 100 000 entities (over 1 GB).
    physics: { enabled: false },
    particle: { maxParticlesPerThread: 0, decals: false },
    // 100 000 people's ticks took 12 ms on one logic worker: three share them.
    logic: { numberOfLogicWorkers: 3 },
    renderer: { ySort: true, backend: BACKEND },
    lighting: { enabled: false },
    // 47 characters' pieces take about 38 M atlas px: one 8192 page holds them.
    assets: { maxAtlasWidth: 8192, maxAtlasHeight: 8192 },
    layers: { ground: { kind: LAYER_KIND.TILING, texture: 'grass', tileScale: 1, parallax: 1, zIndex: 0 } },
  };

  static entities = [
    [CrowdDirector, 1],
    [CrowdPerson, MAX_PEOPLE],
  ];

  static sharedResources = [[CrowdSettings, CrowdSettings.schema]];

  static assets = {
    LpcCharacters: Object.fromEntries(LOADED.map((name) => [
      name,
      { url: `/demos/img/lpc/${name}.lpc`, excludedActions: UNPLAYED_ACTIONS },
    ])),
    textures: { grass: '/demos/lightBenchScene/assets/pasto.png' },
    ...(BAKED ? { bigAtlas: { data: '/demos/lpcCrowdDemo/baked/bigAtlas.bin', image: '/demos/lpcCrowdDemo/baked/bigAtlas.webp' } } : {}),
  };

  _panel = null;
  _pan = null;
  /** The loading screen: on the page only (the workers import this module too), until the first frame is drawn. */
  _loading = typeof document !== 'undefined' ? new CrowdLoading(LOADED.length, BAKED) : null;

  /** One of the engine's load steps ended (main thread). */
  onLoadProgress(done, total, stage) {
    this._loading?.stepDone(stage);
  }

  async create() {
    CrowdSettings.target[0] = START_PEOPLE;
    this.fitCrowd(START_PEOPLE);
    // The panel is DOM: main thread only, so it is loaded here rather than imported by the workers.
    const { buildCrowdPanel } = await import('./lpcCrowdPanel.js');
    this._panel = buildCrowdPanel({
      settings: CrowdSettings,
      max: MAX_PEOPLE,
      characters: LOADED.length,
      onFit: () => this.fitCrowd(CrowdSettings.target[0]),
    });
  }

  createNewGame() {
    CrowdDirector.spawn();
  }

  update() {
    // Gone once the renderer has drawn a frame.
    if (this._loading !== null && this.readWorkerStepMs().renderer > 0) {
      this._loading.remove();
      this._loading = null;
    }
    if (Keyboard.isPressed('h')) this._panel?.toggle();
    if (Keyboard.isPressed('f')) this.fitCrowd(CrowdSettings.target[0]);
    this._panel?.showAlive(CrowdSettings.alive[0]);
    this.moveCamera();
  }

  async destroy() {
    this._loading?.remove();
    this._loading = null;
    this._panel?.remove();
    this._panel = null;
    await super.destroy();
  }

  /** The camera on the area a crowd of `count` stands in, all of it in view. */
  fitCrowd(count) {
    const area = crowdArea(count);
    const zoom = Math.min(4, Camera.canvasWidth / (area.width + 200), Camera.canvasHeight / (area.height + 200));
    Camera.setZoom(zoom);
    Camera.centerOn(WORLD_WIDTH / 2, WORLD_HEIGHT / 2);
  }

  /** Right drag pans; the wheel zooms about the cursor. */
  moveCamera() {
    if (Mouse.isButton2Down) {
      const px = Mouse.canvasXAt(0);
      const py = Mouse.canvasYAt(0);
      if (this._pan !== null) {
        const zoom = Camera.zoom || 1;
        Camera.centerOn(Camera.centerX - (px - this._pan.x) / zoom, Camera.centerY - (py - this._pan.y) / zoom);
      }
      this._pan = { x: px, y: py };
    } else {
      this._pan = null;
    }
    const wheel = Mouse.wheel;
    if (wheel === 0) return;
    const mx = Mouse.x;
    const my = Mouse.y;
    const z0 = Camera.zoom || 1;
    const z1 = Math.min(4, z0 * Math.exp(-wheel * 0.0015));
    const cx = Camera.centerX;
    const cy = Camera.centerY;
    Camera.setZoom(z1);
    Camera.centerOn(mx + ((cx - mx) * z0) / z1, my + ((cy - my) * z0) / z1);
  }
}
