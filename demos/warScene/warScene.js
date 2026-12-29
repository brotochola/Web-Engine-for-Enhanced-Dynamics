// warScene.js: Red Harvest, a real-time war on the pampas: red against blue, thousands a side, with bases, fields to harvest
// and eight-wheeled tanks. See README.md.

import { bigBlastLayers, bigBlastTextures, blastInto } from '../bigBlastScene/bigBlast.js';
import { goreLayers } from '../lpcBlastScene/gore.js';
import { mistLayers, mistTextures } from '../mistyFieldScene/mist.js';
import { Crops, MAX_DECORATIONS } from '../survivorsScene/crops.js';
import { effectLayers } from '../survivorsScene/effects.js';
import { Prop, Tree, farmAssets } from '../survivorsScene/farm.js';
import { el } from '../survivorsScene/hud.js';
import { Fire, Shot } from './arms.js';
import { Building } from './base.js';
import { Bench } from './bench.js';
import { BUILDINGS, POWERS, building } from './buildings.js';
import { Commander, demolish, slots } from './commander.js';
import { Controls } from './controls.js';
import { Debug } from './debug.js';
import { Director } from './director.js';
import { Film } from './film.js';
import { Fog, fogLayers } from './fog.js';
import { Hud, PAGES } from './hud.js';
import { BOT_LEVEL, LEVELS, PURSES, TRUCES } from './levels.js';
import { Deposit, POOLS, STARTS, buildMap, paintGround, restock, solidThings } from './map.js';
import { ROOM, mazeWalls, roomAt } from './maze.js';
import { BARS, Bar, RINGS, Ring, SIGNS, Sign, markLayers, markTextures } from './marks.js';
import { MISSIONS, Mission, clock, isOpen, keep, keepPicks, kept } from './missions.js';
import { CELL as NAV_CELL } from './params.js';
import { COLUMNS, Gates, forgetGrid } from './nav.js';
import {
  ARMY as ARMY_SIZE, BACKEND, BENCH, BLUE, BOT, COMPARE, DAY_MINUTES, DEPTH, FILM, FLOOR_Y, FOG, FOR_TWO, HEIGHT_Y, KNOBS_TEXT, MARCH, MAZE, PANEL, LEVEL, MEN_POOL, MIP_BIAS, MISSION, MODE, MOST_BUILDINGS, MOST_MEN, MOST_PIECES, MOST_THROWN, MOST_VEHICLES, MOST_WALLS, MOST_WRECKS, NO_STEEL, PHYSICS_FPS, PURSE, RED, RICH, SHADOWS,
  SIDE, SIDE_NAMES, SIZE, SPEED, START_HOUR, SUBSTEPS, TRUCE, WORLD_H, WORLD_W, ZOOM, grassFor, sizeFor,
} from './params.js';
import { Knobs, fromText, publish, turned } from './knobs.js';
import { Rival } from './rival.js';
import { pageFor, roomOf } from './room.js';
import { BANKS, BRIDGES, Bank, Bridge, RiverBed, fillRiver, riverLayers } from './river.js';
import { BlueSoldier, RedSoldier, armyAssets } from './soldier.js';
import { ORDER, Unit } from './unit.js';
import { FIRST_BUILDING, GOODS, MAN_ROOM, WORKER } from './units.js';
import { Turret, Vehicle } from './vehicle.js';
import { flameSheets } from './flames.js';
import { LooseTurret, Piece, Wreck } from './wreck.js';
import { NARROW, Wall, Walls, gatePicture, solidWalls } from './walls.js';
import { Nodes, PHASE, War, nearestNode } from './war.js';
import { Watch } from './watch.js';

const { Camera, LAYER_KIND, NavGrid, Network, Scene, SoundManager, Sun, Time } = WEED;

const CORES = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
const IMG = '/demos/warScene/img/';
const SPEEDS = [0.5, 1, 1.5, 2, 3];
const ARMIES = [500, 2000, 5000, 10000, 20000];
/** For two over the network. */
const DUELS = [500, 2000, 5000, 10000];
const MAPS = [[1, 'Small'], [2, 'Large'], [3, 'Huge']];
/**
 * The misty field's, for its fires and fireflies, but the carpet of mist; and the blasts' fire and smoke in two of them, drawn
 * alike: the engine holds sixteen layers.
 */
const { mistCarpet: _carpet, ...air } = mistLayers(0);
blastInto({ fire: 'sparks', smoke: 'vapour' });
const blasts = bigBlastLayers(48000);
for (const name of ['sparks', 'vapour']) air[name].maxParticlesPerThread += blasts[name].maxParticlesPerThread;

/** How near a base is looked at first: less on a small screen. */
const nearZoom = () => Math.max(0.75, Math.min(1.25, 1.25 * Math.min(innerWidth / 1280, innerHeight / 720) ** 0.7));

const sound = (files, channel, volume, low = 0.92, high = 1.08) => ({ src: files, channel, volume, pitch: [low, high] });
const own = (name) => `/demos/warScene/sounds/${name}.mp3`;
const farms = (name) => `/demos/survivorsScene/sounds/${name}.mp3`;
const siege = (name) => `/demos/towerDefenseScene/sounds/${name}.mp3`;
const shared = (name) => `/demos/audios/${name}.mp3`;
const sheets = (json, name, more) => Object.fromEntries(SIDE_NAMES.map((side) => [`${name}_${side}`, { json: `${IMG}${json}.json`, png: `${IMG}${name}_${side}.png`, ...more }]));

/** What the title's pickers say: the page's parameters, else what was picked last, else the easiest. */
function picked() {
  const last = typeof localStorage === 'undefined' ? {} : kept().picks;
  const level = Math.min(LEVELS.length - 1, LEVEL >= 0 ? LEVEL : last.level ?? 0);
  const { truce } = LEVEL < 0 && TRUCES.includes(last.truce) ? last : LEVELS[level];
  return {
    side: SIDE, level, army: ARMY_SIZE, size: SIZE, fog: FOG ? 1 : 0,
    truce: TRUCE >= 0 ? TRUCE : truce,
    purse: PURSE >= 0 ? PURSE : last.purse ?? 1,
  };
}

/** ?maze=1: (x, y), or a place in the free cell next to it when that is wall, and not where another stands already. */
function offWalls(x, y) {
  const wall = (px, py) => Walls.of[Math.floor(py / NAV_CELL) * COLUMNS + Math.floor(px / NAV_CELL)] !== 0;
  if (!wall(x, y)) return { x, y };
  const middle = (v) => (Math.floor(v / NAV_CELL) + 0.5) * NAV_CELL + (Math.random() - 0.5) * NAV_CELL * 0.6;
  for (const [c, r] of [[0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const at = { x: middle(x + c * NAV_CELL), y: middle(y + r * NAV_CELL) };
    if (!wall(at.x, at.y)) return at;
  }
  return { x, y };
}

export class WarScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 1996,
    assets: { maxAtlasWidth: 8192, maxAtlasHeight: 8192 },
    // Soldiers and tanks are bodies: nobody stands on anybody. What is drawn goes smoothly from one step to the next.
    // The greatest armies take twice the threads, where there are: 25 to 28 steps a second become 28 to 30 (README.md).
    physics: {
      enabled: true, publishContactRing: false, subStepCount: SUBSTEPS, fixedFps: PHYSICS_FPS, wasmMemoryMB: 256 + Math.round(ARMY_SIZE * 0.012), commandRingCapacity: 65536,
      ...(ARMY_SIZE > 12000 && CORES >= 16 ? { numberOfPhysicsWorkers: 8 } : {}),
    },
    // No soldier has a list of neighbours (soldier.js, `list: false`), so 128 are plenty. The enemies named stand for some frames,
    // longer in the greatest armies.
    spatial: {
      cellSize: 32, maxNeighbors: 128, maxEntitiesPerCell: 200, neighborTickInterval: ARMY_SIZE > 12000 ? 12 : 6, numberOfSpatialWorkers: CORES >= 8 ? 2 : 1,
    },
    navigation: { enabled: true, cellSize: NAV_CELL, maxFlowfields: SIZE > 2 ? 32 : 64, maxPaths: 1, maxProcessingMsPerFrame: 4 },
    bullet: { maxBullets: Math.min(24576, 6144 + ARMY_SIZE), maxImpactsPerFrame: 2048 },
    logic: { numberOfLogicWorkers: CORES >= 8 ? 3 : 2, staggeredUpdates: true },
    particle: { maxParticlesPerThread: 32768, decals: true, decalsTileSize: 256, decalsResolution: 0.75 },
    decoration: { maxDecorations: MAX_DECORATIONS, maxAttachedDecorationsPerEntity: 8 },
    preRender: { startFadingDecorationsAtZoom: 0.3, hideDecorationsAtZoom: 0.2, interpolation: PHYSICS_FPS > 0 },
    audio: {
      channels: {
        main: { volume: 1, pan: 0, maxVoices: 8 },
        sfx: { volume: 0.7, pan: 0, maxVoices: 44, compressor: { threshold: 0.5, ratio: 12, attack: 0, release: 0.12 } },
        ui: { volume: 0.8, pan: 0, maxVoices: 8 },
      },
    },
    // No autoQuality: at half the pixels the crops' stalks go, and the fields turn lighter as one zooms out.
    // With pixelDepth a tank by a wall, or among people, is before or behind each of them where it should.
    // A linear atlas has mip levels; the engine reads them a whole level sharper, which leaves a crowd from far too grainy.
    renderer: { backend: BACKEND, ySort: true, atlasScaleMode: 'linear', mipmapBias: MIP_BIAS, autoQuality: false, pixelDepth: DEPTH, noLimitFPS: COMPARE },
    camera: { floorScaleY: FLOOR_Y, heightScaleY: HEIGHT_Y },
    layers: {
      floor: { kind: LAYER_KIND.TILING, texture: 'fieldFloor', tileScale: 1, parallax: 1, zIndex: 0 },
      ...riverLayers,
      ...goreLayers({ zIndex: 3.3, maxParticlesPerThread: 65536 }),
      ...blasts,
      ...air,
      ...effectLayers,
      ...fogLayers,
      ...markLayers,
    },
    lighting: {
      enabled: true,
      baseAmbient: 0.03,
      shadows: SHADOWS,
      unshaded: true,
      particleLights: true,
      // The light on every other frame: half its cost.
      updateInterval: 2,
      maxFlashes: 96,
      maxShadowCastingLights: 0,
      resolution: 0.5,
      shadowResolution: 0.5,
      sun: {
        enabled: true, angle: (3 * Math.PI) / 4, elevation: 0.7, intensity: 1, shadowAlpha: 0.45, startHour: START_HOUR,
        maxElevation: 1.05, skyLight: 0.55,
        dayCycle: { enabled: DAY_MINUTES > 0, dayDurationMinutes: DAY_MINUTES || 12 },
        // A war has to be read from far by night too.
        night: { intensity: 0.95, color: 0x7c94e8, from: 0.5, to: 0.12 },
        colors: [
          { hour: 0, color: 0x2c3868 }, { hour: 4.8, color: 0x46609c }, { hour: 5.6, color: 0x8a7a9c }, { hour: 6.4, color: 0xff9a60 },
          { hour: 8, color: 0xffe6c4 }, { hour: 12, color: 0xffffff }, { hour: 17, color: 0xffd9a0 }, { hour: 18.6, color: 0xff8a50 },
          { hour: 20.5, color: 0x44568a }, { hour: 24, color: 0x2c3868 },
        ],
      },
    },
  };

  static sharedResources = [[War, War.schema], [Nodes, Nodes.schema], [Watch, Watch.schema], [Fog, Fog.schema], [RiverBed, RiverBed.schema], [Walls, Walls.schema], [Gates, Gates.schema], [Knobs, Knobs.schema], [Crops, Crops.schema]];

  static entities = [
    [Director, 1],
    [Building, MOST_BUILDINGS],
    [Wall, MOST_WALLS],
    [Vehicle, MOST_VEHICLES],
    [Turret, MOST_VEHICLES + MOST_BUILDINGS],
    [Wreck, MOST_WRECKS],
    [LooseTurret, MOST_THROWN],
    [Piece, MOST_PIECES],
    [Shot, 1400],
    [Fire, 420],
    [Prop, POOLS.props],
    [Deposit, POOLS.deposits],
    [Bank, BANKS],
    [Bridge, BRIDGES.length],
    [Tree, POOLS.trees],
    [BlueSoldier, MEN_POOL],
    [RedSoldier, MEN_POOL],
    [Ring, RINGS],
    [Bar, BARS],
    [Sign, SIGNS],
  ];

  static assets = {
    spritesheets: {
      ...farmAssets.spritesheets,
      // How high each pixel of a tank is (tools/tanks.py): by it the renderer knows what stands before what, pixel by pixel.
      ...sheets('apc', 'apc', { heightMap: `${IMG}apc_h.png` }),
      ...sheets('turret_apc', 'turret_apc', { heightMap: `${IMG}turret_apc_h.png` }),
      // With how high each pixel is, a wall casts the solid it shows, in one piece with its neighbours. The engine takes a sheet's
      // pictures for solids when there are eight directions or more: here, the sixteen ways to join.
      ...sheets('walls', 'walls', { heightMap: `${IMG}walls_h.png`, directions: { joined: { count: 16, anims: 'wood_{i}' } } }),
      ...Object.assign({}, ...['light', 'heavy', 'titan', 'rockets'].map((name) => sheets('turret', `turret_${name}`, { heightMap: `${IMG}turret_${name}_h.png` }))),
      // What is left of them, of either side (wreck.js, tools/burnt.py).
      apc_burnt: { json: `${IMG}apc_burnt.json`, png: `${IMG}apc_burnt.png`, heightMap: `${IMG}apc_burnt_h.png` },
      turrets_burnt: { json: `${IMG}turrets_burnt.json`, png: `${IMG}turrets_burnt.png`, heightMap: `${IMG}turrets_burnt_h.png` },
      ...flameSheets,
      // A bunker's, on a roof and not on a hull: it stands whole where the bunker does.
      ...Object.fromEntries(SIDE_NAMES.map((side) => [`turret_bunker_${side}`, { json: `${IMG}turret.json`, png: `${IMG}turret_heavy_${side}.png` }])),
    },
    textures: {
      ...farmAssets.textures,
      ...mistTextures,
      ...bigBlastTextures,
      blood: '/demos/img/blood.png',
      smoke: '/demos/img/smoke.png',
      gold: `${IMG}gold.png`,
      bridge: `${IMG}bridge.png`,
      ripple: `${IMG}ripple.png`,
      ...markTextures,
      ...Object.fromEntries(BUILDINGS.filter((b) => !b.wall).flatMap(({ key }) => SIDE_NAMES.map((side) => [`${key}_${side}`, `${IMG}${key}_${side}.png`]))),
    },
    LpcCharacters: armyAssets,
  };

  static audios = {
    rifle: sound(shared('ametralladora_disparo'), 'sfx', 0.13, 0.85, 1.15),
    metal: sound([shared('bala_golpea_metal'), shared('bala_golpea_metal_2')], 'sfx', 0.2),
    explosion: sound([shared('explosion_corta'), shared('explosion_larga')], 'sfx', 0.42, 0.85, 1.15),
    cannon: sound(own('cannon'), 'sfx', 0.42, 0.88, 1.12),
    rocket: sound(own('rocket'), 'sfx', 0.3),
    plane: sound(own('plane'), 'sfx', 0.8),
    zap: sound(siege('zap'), 'sfx', 0.35),
    hurt: sound([1, 2, 3, 4].map((n) => shared(`dolor${n}`)), 'sfx', 0.2, 0.9, 1.15),
    chop: sound(own('chop'), 'sfx', 0.25),
    dig: sound(own('dig'), 'sfx', 0.16),
    reap: sound(own('reap'), 'sfx', 0.2),
    select: sound(own('select'), 'ui', 0.28, 0.97, 1.03),
    order: sound(own('order'), 'ui', 0.3, 0.96, 1.04),
    ready: sound(own('ready'), 'ui', 0.4, 1, 1),
    alarm: sound(own('alarm'), 'ui', 0.26, 1, 1),
    raise: sound(own('raise'), 'ui', 0.6),
    buy: sound(farms('buy'), 'ui', 0.4, 1, 1),
    empty: sound(farms('empty'), 'ui', 0.45, 1, 1),
    won: sound(own('won'), 'ui', 0.6, 1, 1),
    lost: sound(own('lost'), 'ui', 0.6, 1, 1),
  };

  _painting = { at: 0 };
  _frame = 0;
  _halted = false;
  _menu = false;
  /** Whether this war's end was shown here. */
  _ended = true;
  _speed = 1;
  _solids = 0;
  _solidsAt = 0;
  _solidsFrame = 0;
  _mends = 0;
  _alarm = 0;
  _alarmAt = 0;
  _mapAt = 0;
  _judgedAt = 0;
  _last = 0;
  _overAt = 0;
  _began = 0;
  _startedAt = 0;
  _raf = 0;
  _won = false;
  _why = '';
  _word = '';
  _truce = 0;
  _picks = picked();

  /** What the next click does: { build }, { power }, or null. A wall stays in hand till it is let go. */
  holding = null;
  /** The debug panel's: the clock stands still, or goes so many times as fast; and nobody wins. */
  frozen = false;
  pace = 1;
  endless = false;
  /** The mission that is played (missions.js), or null. */
  mission = null;
  /** The two players' room (room.js), or null in a war for one. */
  room = null;

  create() {
    forgetGrid();
    // What was turned on this page stays so in its next war.
    fromText(KNOBS_TEXT);
    if (turned().length > 0) publish();
    Sun.setTimeOfDay(START_HOUR);
    Camera.maxZoom = 4;
    this.heads = [new Commander(BLUE), new Commander(RED)];
    this.head = this.heads[SIDE];
    this.rivals = [];
    this.controls = new Controls(this);
    this.hud = new Hud({
      head: () => this.head,
      thing: (thing, back, many) => this.want(thing, back, many),
      loop: (thing) => this.wantLoop(thing),
      field: (wide, high) => {
        if (this.game.canvasWidth !== wide || this.game.canvasHeight !== high) this.game.resize(wide, high);
      },
      order: (key) => (key === 'down' ? this.demolish() : this.controls.order(key)),
      only: (kind, out) => this.controls.only(kind, out),
      group: (k) => this.controls.group(k),
      pause: () => this.showPause(),
      speed: () => this.setSpeed((this._speed + 1) % SPEEDS.length),
      mapClick: (x, y) => this.mapClick(x, y),
      mapOrder: (x, y) => this.running() && this.controls.smart(x, y),
    });
    this.debug = new Debug(this);
    if (PANEL) this.debug.show(true);
  }

  createNewGame() {
    buildMap();
    if (MAZE) this.raiseMaze();
    Director.spawn({ x: 100, y: 100 });
    War.phase[0] = PHASE.TITLE;
    if (FILM) {
      this.film = new Film(this);
      return;
    }
    this._raf = requestAnimationFrame(this.frame);
    this.controls.view.zoom = this.controls.want.zoom = 0.8;
    this.controls.look(WORLD_W / 2, WORLD_H / 2);
    const mission = MISSIONS.find((m) => m.key === MISSION);
    if (mission && SIZE === 1) this.startMission(mission);
    else if (FOR_TWO) this.room = roomOf(this);
    else if (MODE === 'base' || MODE === 'battle') this.start(MODE === 'battle');
    else if (BENCH) this.bench = new Bench(this);
    else this.showTitle();
  }

  running() {
    return War.phase[0] === PHASE.PLAYING && !this._halted;
  }

  // ---- a war ----

  /** What is this page's own of the last war. */
  clear() {
    this.controls.clear();
    this.controls.reset();
    for (const Class of [LooseTurret, Piece, Shot, Fire, Ring, Bar, Sign]) Class.despawnAll();
    this.hud?.marks.reset();
    this.holding = null;
    this._alarm = 0;
    this._solids = -1;
  }

  reset() {
    this.clear();
    for (const Class of [BlueSoldier, RedSoldier, Vehicle, Wreck, Building]) Class.despawnAll();
    // A maze stands from one battle to the next.
    if (!MAZE) {
      Wall.despawnAll();
      Walls.of.fill(0);
      Walls.entity.fill(-1);
      Gates.of.fill(0);
      Gates.near.fill(0);
      Gates.entity.fill(-1);
    }
    War.takes.fill(1);
    War.won[0] = 0;
    if (this._began > 0) restock();
    for (const box of [War.stock, War.earned]) for (let k = 0; k < 2 * GOODS.length; k++) box.store(0, k);
    for (const box of [War.lostMen, War.lostSteel, War.lostBase, War.alarm]) for (let k = 0; k < 2; k++) box.store(0, k);
    War.asked.store(0);
    // What the debug panel changed of the last war is over with it; the numbers it turned stay.
    this.frozen = this.endless = false;
    this.pace = 1;
    this.debug?.rest();
    for (const head of this.heads) {
      head.pace = head.quick = 1;
      head.free = false;
      head.reset();
    }
    this.mission = null;
    War.round[0]++;
  }

  /** The war that the host of a room began, on the other page: `side`'s. */
  join(side) {
    this.clear();
    const battle = War.battle[0] === 1;
    if (this._began++ > 0) restock();
    this.take(side, battle ? 0 : this._picks.fog);
    fillRiver(!battle);
    if (battle) this.lookAtArmy(ARMY_SIZE);
    this.launch(battle);
    this.hud.say(battle ? 'Leave none of them standing.' : 'Harvest, build, and bring their base down.');
  }

  /**
   * What the title's buttons do. The land and the pools are as large as the page was opened with: for more it is opened
   * again.
   */
  begin(battle) {
    const { side, level, army, truce, purse } = this._picks;
    keepPicks({ level, truce, purse });
    const size = Math.max(this._picks.size, battle ? sizeFor(army) : 1);
    if (size === SIZE && (!battle || army <= MOST_MEN)) {
      this.start(battle);
      return;
    }
    this.openAgain({ mode: battle ? 'battle' : 'base', side: SIDE_NAMES[side], level, truce, purse, size, grass: grassFor(size), ...(battle ? { army } : {}) });
  }

  openAgain(asked) {
    const url = new URL(location.href);
    if (url.searchParams.has('scene')) url.searchParams.set('scene', 'WarScene');
    for (const key of ['mode', 'mission', 'army']) url.searchParams.delete(key);
    for (const [key, value] of Object.entries(asked)) url.searchParams.set(key, value);
    location.href = url.href;
  }

  /** Mission `spec` (missions.js) begins. */
  startMission(spec) {
    const { level } = this._picks;
    keepPicks({ ...kept().picks, level });
    if (SIZE !== 1) {
      this.openAgain({ mission: spec.key, level, size: 1, grass: grassFor(1) });
      return;
    }
    this.prepare(BLUE, false, 1);
    fillRiver(true);
    this.controls.view.zoom = this.controls.want.zoom = nearZoom();
    this.controls.look(STARTS[BLUE].x + 90, STARTS[BLUE].y + 20);
    this.mission = new Mission(this, spec, level);
    War.takes[BLUE] = LEVELS[level].takes;
    this.mission.begin();
    if (BOT) this.rivals.push(new Rival(this.head, BOT_LEVEL));
    this.launch(spec.bare === true);
    this.hud.say(spec.name);
  }

  /** `battle`: two armies and no bases; `forever`: with nobody dying (bench.js). */
  start(battle, forever = false) {
    const { side, level, army, truce } = this._picks;
    this.prepare(side, battle, battle ? 0 : this._picks.fog);
    this.rivals = [new Rival(this.heads[1 - side], battle ? BOT_LEVEL : level, battle ? 0 : truce)];
    if (!battle) War.takes[side] = LEVELS[level].takes;
    if (BOT || forever) this.rivals.push(new Rival(this.head, BOT_LEVEL));
    fillRiver(!battle);
    if (battle) this.drawUp(army, forever ? 240 : 560, forever ? 1000 : 1);
    else this.settle();
    this.launch(battle);
    this.hud.say(battle ? 'Leave none of them standing.' : 'Harvest, build, and bring their base down.');
  }

  /** The field cleared for a new war of `side`'s. */
  prepare(side, battle, fog) {
    this.reset();
    this._began++;
    War.battle[0] = battle ? 1 : 0;
    this.take(side, fog);
    this.rivals = [];
    this._truce = 0;
  }

  /** This page's player leads `side`, and sees with its eyes. */
  take(side, fog) {
    this.head = this.heads[side];
    this.hud.dress(side);
    Fog.mine[0] = side;
    Fog.seen.fill(0);
    Fog.on[0] = fog;
    this.hud.fog.reset();
  }

  /** It runs; `bare`: with no base to show in the bar. */
  launch(bare) {
    if (Network.isHost) War.phase[0] = PHASE.PLAYING;
    War.solids.add(1);
    this.hud.run(true, bare);
    this.hud.closeScreen();
    this.setSpeed(1);
    this._last = 0;
    this._startedAt = performance.now();
    this._overAt = 0;
    this._ended = this._menu = false;
    if (this._halted) this.go();
  }

  /** Each side's headquarters, its first workers and a squad. */
  settle() {
    for (const { side } of this.heads) this.settleOne(side);
    const home = STARTS[this.head.side];
    this.controls.view.zoom = this.controls.want.zoom = nearZoom();
    this.controls.look(home.x + 90, home.y + 20);
  }

  settleOne(side) {
    const head = this.heads[side];
    const { x, y } = STARTS[side];
    head.raise(building('hq'), x, y, -1, 1);
    // The player's as was picked; the rival's always the same.
    const { goods: purse } = PURSES[head === this.head ? this._picks.purse : 1];
    if (!this.mission) purse.forEach((n, good) => War.stock.store(RICH ? 30000 : n, head.side * GOODS.length + good));
    const to = head.side === BLUE ? 1 : -1;
    const Soldier = head.side === BLUE ? BlueSoldier : RedSoldier;
    const goods = [0, 0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2];
    goods.forEach((good, k) => {
      const px = x + (k - 5.5) * 17;
      const node = nearestNode(good, px, y + 100, 2200, 2);
      Soldier.spawn({ x: px, y: y + 84, kind: WORKER, order: node >= 0 ? ORDER.GATHER : ORDER.GUARD, aim: node });
    });
    for (const [gx, gy] of slots(8, x + 190 * to, y - 130 * to, to, -to, MAN_ROOM + 3)) Soldier.spawn({ x: gx, y: gy, kind: 1, facing: to > 0 ? 0 : Math.PI });
    Vehicle.spawn({ x: x + 250 * to, y: y - 50 * to, side: head.side, vehicle: 0, facing: to > 0 ? -0.6 : 2.5 });
  }

  /** ?maze=1: its walls, each half its side's, so hard that nobody breaks through. */
  raiseMaze() {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (const at of mazeWalls(random)) this.heads[at.x < WORLD_W / 2 ? BLUE : RED].raiseWall(building('wall'), at, 0, 1, 1000);
    War.solids.add(1);
  }

  /** Two armies face to face, `gap` px from the middle, each with `health` times its own. */
  drawUp(army, gap = 560, health = 1) {
    const middle = WORLD_W / 2;
    const parts = [[5, 0.05], [1, 0.48], [2, 0.2], [3, 0.12], [4, 0.13], [6, 0.02]];
    const steel = NO_STEEL ? 0 : Math.max(6, Math.min(170, Math.round(army / 42)));
    for (const head of this.heads) {
      if (MARCH === 1 && head.side === RED) continue;
      const to = head.side === BLUE ? 1 : -1;
      const Soldier = head.side === BLUE ? BlueSoldier : RedSoldier;
      // Ranks across the way to the enemy, the short arms ahead; no deeper than there is room for.
      const most = Math.floor((WORLD_H - 500) / 16);
      const deepest = Math.floor((middle - 700) / 16);
      const rows = Math.max(24, Math.min(most, Math.max(Math.round(Math.sqrt(army) * 2.3), Math.ceil(army / deepest))));
      let placed = 0;
      for (const [kind, share] of parts) {
        for (let n = Math.round(army * share); n > 0; n--, placed++) {
          const column = Math.floor(placed / rows);
          const x = middle - to * (gap + column * MAN_ROOM) + (column % 2) * 4;
          const y = WORLD_H / 2 + ((placed % rows) - rows / 2) * 16 + (column % 2) * 8;
          Soldier.spawn({ ...(MAZE ? offWalls(x, y) : { x, y }), kind, health, facing: to > 0 ? 0 : Math.PI });
        }
      }
      const deep = Math.ceil(placed / rows) * MAN_ROOM;
      const mix = [0, 1, 1, 2, 1, 2, 0, 2, 3];
      for (let n = 0; n < steel; n++) {
        // In a maze, one to a room.
        const perColumn = Math.max(3, Math.floor((rows * 16) / (MAZE ? ROOM : 86)));
        const last = n % 7 === 6;
        const column = Math.floor(n / perColumn);
        const x = Math.max(120, Math.min(WORLD_W - 120, middle - to * (MAZE ? gap + column * ROOM : last ? gap + 60 + deep + column * 90 : gap - 120 - column * 84)));
        const y = WORLD_H / 2 + ((n % perColumn) - (perColumn - 1) / 2) * (MAZE ? ROOM : 86);
        Vehicle.spawn({
          ...(MAZE ? roomAt(x, y) : { x, y: y + (Math.random() - 0.5) * 20 }), side: head.side, health,
          vehicle: last ? 4 : mix[n % mix.length], facing: to > 0 ? 0 : Math.PI,
        });
      }
    }
    this.lookAtArmy(army);
  }

  /** The player's side of the field, as a battle begins. */
  lookAtArmy(army) {
    this.controls.view.zoom = this.controls.want.zoom = ZOOM || (army > 3000 ? 0.62 : 0.85);
    this.controls.look(WORLD_W / 2 + (this.head.side === BLUE ? -430 : 430), WORLD_H / 2);
  }

  update(_dtRatio, ms) {
    this._frame++;
    if (this._frame > 3 && this._painting && paintGround(this._painting)) this._painting = null;
    this.mendGrid();
    this.film?.update(ms);
  }

  /** The page's own frame, whether the game stands still or not: the engine calls update() only while it runs. */
  frame = (now) => {
    this._raf = requestAnimationFrame(this.frame);
    const s = Math.min(0.1, (now - (this._last || now)) / 1000);
    this._last = now;
    if (!this.controls || !Camera.isInitialized) return;
    this.controls.move(s);
    this.debug.update(now);
    this.room?.follow();
    if (War.phase[0] === PHASE.TITLE) return;
    this.play(s * 1000, now);
    this.bench?.update(s * 1000);
  };

  play(ms, now) {
    const { controls, head, hud } = this;
    const runs = this.running();
    if (runs) {
      const gone = ms * Time.scale;
      // In a war for two the host's heads are the ones that count.
      for (const one of Network.isHost ? this.heads : []) {
        const came = War.battle[0] === 1 ? [] : one.update(gone);
        if (one !== head) continue;
        for (const it of came) {
          // What comes with no end comes without a word.
          if (!it.loops) SoundManager.play('ready');
          if (it === 'site') {
            const { b } = one.site;
            hud.say(`${BUILDINGS[b].name}: ready to be put`);
            hud.news(BUILDINGS[b].defence ? 1 : 0);
          }
        }
      }
      for (const rival of this.rivals) rival.update(gone);
      this.tellTruce();
      if (this.mission) this.follow(gone);
    }
    // The host's war may be over before this page has shown its end.
    if ((runs || (War.phase[0] === PHASE.OVER && !this._ended)) && now - this._judgedAt > 600) {
      this._judgedAt = now;
      this.judge();
    }
    controls.prune();
    controls.point();
    this.aim();
    hud.update(head, this.holding, SPEEDS[this._speed], this.truceMs());
    hud.showChosen(controls.units, controls.building, controls.mode);
    hud.showGroups(controls.groups);
    hud.draw({ units: controls.units, building: controls.building, box: controls.box, hover: controls.hover, side: head.side, places: this.mission?.places() ?? [] });
    if (now - this._mapAt > 160) {
      this._mapAt = now;
      hud.drawMap(head.side);
      this.hear(now);
    }
  }

  /** Ms till the rival may attack. */
  truceMs() {
    return this.rivals.find((rival) => rival.head !== this.head)?.truceMs ?? 0;
  }

  /** Says when the truce is about to end, and when it does. */
  tellTruce() {
    const s = Math.ceil(this.truceMs() / 1000);
    const was = this._truce;
    if (s === was) return;
    if (was > 60 && s <= 60) this.hud.say('A minute more of truce');
    if (was > 0 && s === 0) {
      this.hud.say('The truce is over: they may come now', true, 4200);
      SoundManager.play('alarm');
    }
    this._truce = s;
  }

  /** Somebody of ours is hurt out of sight. */
  hear(now) {
    const { side } = this.head;
    const alarm = War.alarm.load(side);
    if (alarm === this._alarm) return;
    this._alarm = alarm;
    const { x, y } = this.controls.alarmPlace();
    if (now - this._alarmAt < 9000 || this.mission?.spec.bare || Camera.isOnScreen(x, y, 60) || War.battle[0] === 1) return;
    this._alarmAt = now;
    this.hud.ping(x, y);
    SoundManager.play('alarm');
    this.hud.say(this.head.bases.some((b) => (b.x - x) ** 2 + (b.y - y) ** 2 < 500 ** 2) ? 'Our base is under attack (Space)' : 'Our people are under attack (Space)', true);
  }

  /** The mission goes on: what was done, what is next, and its end. */
  follow(ms) {
    const { mission, hud } = this;
    const what = mission.update(ms);
    if (what === 'step') SoundManager.play('ready');
    if (what === 'won' || what === 'lost') this.end(what === 'won', what === 'won' ? mission.spec.won : mission.why);
    hud.showGoals(mission.spec.name, mission.list(), mission.places());
    hud.point(mission.point);
  }

  end(won, word) {
    if (Network.isHost) War.won[0] = (won ? this.head.side : 1 - this.head.side) + 1;
    this._won = won;
    this._word = word;
    this._overAt = performance.now();
    SoundManager.play(won ? 'won' : 'lost');
    this.hud.say(word, !won);
  }

  /** Whether it is over. */
  judge() {
    if (this._overAt > 0) {
      if (performance.now() - this._overAt > 2600) this.showEnd();
      return;
    }
    if (this.mission || this.endless) return;
    if (!Network.isHost) {
      if (War.won[0] > 0) this.endBattle(War.won[0] - 1 === this.head.side);
      return;
    }
    if (performance.now() - this._startedAt < 4000) return;
    const lives = [0, 1].map((side) => {
      if (War.battle[0] === 0) return this.heads[side].bases.length > 0;
      if ((side === BLUE ? BlueSoldier : RedSoldier).activeCount > 0) return true;
      return Vehicle.getAllActive().some((i) => Unit.side[i] === side);
    });
    if (lives[0] && lives[1]) return;
    this.endBattle(lives[this.head.side]);
  }

  endBattle(won) {
    this.end(won, won ? 'The field is ours.' : 'We have lost.');
  }

  /** The navigation knows of what came and went, at most twice a second. */
  mendGrid() {
    const now = performance.now();
    const solids = War.solids.load();
    if (solids !== this._solids) {
      this._solids = solids;
      this._mends = 2;
    }
    if (this._mends === 0 || now - this._solidsAt < 450 || this._frame - this._solidsFrame < 8 || Building.activeCount + Tree.activeCount + Wall.activeCount === 0) return;
    // Twice: what was put a moment ago may not be in the lists yet.
    this._mends--;
    this._solidsAt = now;
    this._solidsFrame = this._frame;
    NavGrid.updateNavGrid([...solidThings(), ...Building.getAllActive(), ...solidWalls()]);
  }

  // ---- what the player wants ----

  /** A click on a thing of the bar; `back`: with the right button. */
  want(thing, back, many) {
    if (!this.running()) return;
    const { head, hud } = this;
    let why = '';
    if (thing.sky !== undefined) {
      if (head.loads[thing.sky] !== 0) why = head.lacks(POWERS[thing.sky].needs).length > 0 ? `Needs: ${head.lacks(POWERS[thing.sky].needs).join(', ')}` : 'Not ready yet';
      else this.holding = this.holding?.power === thing.sky ? null : { power: thing.sky };
    } else if (thing.train !== undefined) {
      if (back) {
        if (head.untrain(thing.train)) SoundManager.play('empty');
        return;
      }
      for (let n = many ? 5 : 1; n > 0 && why === ''; n--) why = head.train(thing.train);
    } else if (thing.it.wall) {
      const lacks = head.lacks(thing.it.needs);
      if (back) this.letGo();
      else if (lacks.length > 0) why = `Needs: ${lacks.join(', ')}`;
      else if (this.wallInHand === thing.build) this.letGo();
      else {
        this.holding = { build: thing.build };
        const price = thing.it.cost.map((n, good) => (n > 0 ? `${n * (thing.it.gate ? NARROW : 1)} ${GOODS[good]}` : '')).join('');
        hud.say(thing.it.gate ? `Click on a wall, or where it goes: ${price}` : `Drag to put it: ${price} a piece`);
      }
      if (back) return;
    } else if (back) {
      if (head.site?.b !== thing.build) return;
      head.cancel();
      this.holding = null;
      SoundManager.play('empty');
      return;
    } else if (head.site?.b === thing.build && head.site.ready) {
      this.holding = this.holding?.build === thing.build ? null : { build: thing.build };
    } else why = head.start(thing.build);
    if (why === '') {
      SoundManager.play('buy');
      return;
    }
    if (why === 'Not enough') hud.lackOf(head, thing.it.cost);
    hud.say(why, true);
    SoundManager.play('empty');
  }

  /** One of the bar's soldiers or tanks over and over, or no more. */
  wantLoop(thing) {
    if (!this.running()) return;
    const { head, hud } = this;
    const why = head.loop(thing.train);
    if (why !== '') hud.say(why, true);
    else hud.say(head.loops(thing.train) ? `${thing.it.name}: one after another, with no end` : `${thing.it.name}: no more after these`);
    SoundManager.play(why === '' ? 'buy' : 'empty');
  }

  /** The selected building or piece of wall comes down. */
  demolish() {
    const { building: i } = this.controls;
    if (i < 0 || !this.running()) return;
    if (this.head.bases.length === 1 && this.head.bases[0].i === i) {
      this.hud.say('It is the last one we have', true);
      SoundManager.play('empty');
      return;
    }
    demolish(this.head, i);
    this.controls.clear();
  }

  /** The wall (in BUILDINGS) that the hand has, -1 for none. */
  get wallInHand() {
    const b = this.holding?.build ?? -1;
    return b >= 0 && BUILDINGS[b].wall ? b : -1;
  }

  /** A line of the wall in hand from `from` to `to`, { x, y } of world. */
  putWall(from, to) {
    const b = this.wallInHand;
    if (b < 0) return;
    const { put, why } = this.head.wall(b, from.x, from.y, to.x, to.y);
    if (put > 0) {
      SoundManager.play('raise');
      // One gate is enough most times; of a wall there is always more.
      if (BUILDINGS[b].gate) this.letGo();
    }
    if (why === '') return;
    if (why === 'Not enough') this.hud.lackOf(this.head, BUILDINGS[b].cost);
    this.hud.say(put > 0 ? `${why} for the rest` : why, true);
    if (put === 0) SoundManager.play('empty');
  }

  /** Lets go of what is in hand. Returns whether there was something. */
  letGo() {
    if (!this.holding) return false;
    this.holding = null;
    return true;
  }

  /** The ghost of what is in hand, under the pointer. */
  aim() {
    const { controls, head, hud } = this;
    if (this.holding?.build >= 0 && !head.site && this.wallInHand < 0) this.holding = null;
    const b = this.holding?.build ?? -1;
    if (b < 0 || !controls.pointer.on) {
      hud.marks.ghost(-1);
      return;
    }
    const at = controls.under(controls.pointer.x, controls.pointer.y);
    if (this.wallInHand < 0) {
      const fit = head.fits(b, at.x, at.y);
      this._why = fit.why;
      hud.marks.ghost(b, head.side, [fit]);
      return;
    }
    const from = controls.line ?? at;
    const { line, upward } = head.wallCells(b, from.x, from.y, at.x, at.y);
    const cells = new Set(line.map(({ cell }) => cell));
    const own = head.side + 1;
    const joined = (cell) => (cells.has(cell) || Walls.of[cell] === own ? 1 : 0);
    const { cost: each, gate } = BUILDINGS[b];
    let paid = 0;
    hud.marks.ghost(b, head.side, line.map((one, k) => {
      const does = head.wallAt(b, one);
      if (does === 'new' || does === 'over') paid++;
      return {
        x: one.x, y: one.y, ok: does === 'is' || (does !== 'no' && each.every((n, good) => n * paid <= head.stock(good))),
        mask: gate ? gatePicture(upward, (k === 0 ? 1 : 0) | (k === line.length - 1 ? 2 : 0)) : joined(one.cell - COLUMNS) | (joined(one.cell + 1) << 1) | (joined(one.cell + COLUMNS) << 2) | (joined(one.cell - 1) << 3),
      };
    }));
  }

  /** A click on the field with something in hand: whether it was used. */
  use(x, y) {
    const { head, holding, hud } = this;
    if (!holding) return false;
    if (holding.power >= 0) {
      if (head.strike(holding.power, x, y)) hud.mark(x, y, 'attack');
      this.holding = null;
      return true;
    }
    if (this.wallInHand >= 0) {
      this.putWall({ x, y }, { x, y });
      return true;
    }
    if (head.place(x, y)) {
      this.holding = null;
      SoundManager.play('raise');
    } else {
      hud.say(this._why || 'Not there', true);
      SoundManager.play('empty');
    }
    return true;
  }

  mapClick(x, y) {
    if (this.holding?.power >= 0) {
      this.use(x, y);
      return false;
    }
    if (this.controls.mode === 'hunt') {
      this.controls.smart(x, y, true);
      this.controls.mode = '';
      return false;
    }
    this.controls.look(x, y);
    return true;
  }

  chose(i) {
    const page = { hq: 2, barracks: 2, factory: 3 }[BUILDINGS[Unit.kind[i] - FIRST_BUILDING].key];
    if (page !== undefined) this.hud.open(page);
  }

  setSpeed(k) {
    // For two, the clock is not one's own.
    this._speed = FOR_TWO ? 1 : k;
    this.tick();
  }

  /** The war's clock: by the player's speed, and by the debug panel's. */
  tick() {
    Time.scale = this.frozen ? 0 : SPEED * SPEEDS[this._speed] * this.pace;
  }

  /** The player commands `side` from now on (debug.js): whoever played it rests, and whoever plays the other goes on. */
  takeSide(side) {
    if (side === this.head.side) return;
    this.controls.clear();
    this.controls.groups.forEach((group) => { group.length = 0; });
    this.holding = null;
    this.head = this.heads[side];
    Fog.mine[0] = side;
    for (const rival of this.rivals) rival.asleep = rival.head.side === side;
    this.hud.dress(side);
  }

  /** A key: whether it meant something. */
  key(name, event) {
    const { controls, hud } = this;
    if (name === 'f2') {
      if (!FOR_TWO) this.debug.show(!this.debug.open);
      return true;
    }
    if (hud.open_) {
      if (name === 'escape' && (this._halted || this._menu)) this.go();
      else if (name === 'enter') hud.screen.querySelector('.rh-go')?.click();
      else return false;
      return true;
    }
    if (War.phase[0] !== PHASE.PLAYING) return false;
    const digit = event.code?.startsWith('Digit') ? Number(event.code.slice(5)) : NaN;
    if (digit >= 1 && digit <= 9) {
      controls.group(digit, event.ctrlKey || event.altKey || event.metaKey, event.shiftKey);
      return true;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    const page = PAGES.findIndex((p) => p.key === name);
    if (page >= 0) {
      if (!hud.bare) hud.open(page);
      return true;
    }
    const thing = hud.bare ? undefined : hud.thingAt(name);
    if (thing) {
      if (!event.repeat || thing.train !== undefined) this.want(thing, false, event.shiftKey);
      return true;
    }
    const does = {
      a: () => controls.order('hunt'),
      s: () => controls.order('stop'),
      h: () => controls.order('hold'),
      u: () => controls.order('open'),
      delete: () => this.demolish(),
      backspace: () => this.demolish(),
      f: () => controls.army(),
      i: () => controls.nextIdle(),
      ' ': () => { const { x, y } = controls.alarmPlace(); if (x > 0) controls.look(x, y, true); },
      home: () => { const home = this.head.bases[0]; if (home) controls.look(home.x, home.y, true); },
      '+': () => this.setSpeed(Math.min(SPEEDS.length - 1, this._speed + 1)),
      '-': () => this.setSpeed(Math.max(0, this._speed - 1)),
      p: () => this.showPause(),
      escape: () => {
        if (this.debug.layDown()) return;
        if (this.letGo() || controls.mode !== '') controls.mode = '';
        else if (controls.units.length > 0 || controls.building >= 0) controls.clear();
        else this.showPause();
      },
    }[name];
    if (!does || (event.repeat && name !== '+' && name !== '-')) return false;
    does();
    return true;
  }

  // ---- the screens ----

  /** The game stands still behind the menu; for two it goes on. */
  halt() {
    this._menu = true;
    if (this._halted || FOR_TWO) return;
    this._halted = true;
    this.pause();
  }

  go() {
    this._menu = false;
    this.hud.closeScreen();
    if (!this._halted) return;
    this._halted = false;
    this.resume();
  }

  /** Buttons to pick `_picks[key]` with: `row.pick(value)` picks one; `then(value)` is told what was clicked. */
  picker(list, key, name, extra = () => '', then = () => {}) {
    const row = el('div', 'rh-row');
    const buttons = list.map((value) => {
      const button = el('button', `rh-pick ${extra(value)}${this._picks[key] === value ? ' on' : ''}`, name(value));
      button.addEventListener('click', () => {
        row.pick(value);
        if (key === 'side') this.hud.root.classList.toggle('red', value === RED);
        SoundManager.play('select');
        then(value);
      });
      return button;
    });
    row.pick = (value) => {
      this._picks[key] = value;
      buttons.forEach((b, k) => b.classList.toggle('on', list[k] === value));
    };
    row.append(...buttons);
    return row;
  }

  /** A screen of the title: what it holds under the picture. */
  titleScreen(parts) {
    this.hud.run(false);
    this.hud.root.classList.toggle('red', this._picks.side === RED);
    this.hud.openScreen([el('h1', '', 'RED HARVEST'), ...parts], true);
  }

  /** A button of the title: `does` when it is clicked. */
  button(what, does, kind = '') {
    const button = el('button', kind, what);
    button.addEventListener('click', () => {
      SoundManager.play('select');
      does();
    });
    return button;
  }

  showTitle() {
    const won = MISSIONS.filter((m) => kept().done[m.key] !== undefined).length;
    const row = el('div', 'rh-row');
    row.append(
      this.button(`Campaign<small>${won === 0 ? 'Five missions; the first one teaches you' : `${won} of ${MISSIONS.length} missions won`}</small>`, () => this.showCampaign(), 'rh-go'),
      this.button('Skirmish<small>Harvest, build a base, and take theirs</small>', () => this.showPicks(false), 'rh-go'),
      this.button('Battle<small>Two armies, up to 20,000 a side</small>', () => this.showPicks(true), 'rh-go'),
      this.button('Two players<small>A battle against a friend, each on a computer</small>', () => this.showRoom(), 'rh-go'),
    );
    const more = el('div', 'rh-row');
    more.append(this.button('How to play', () => this.titleScreen([WarScene.keysTable(), this.button('Back', () => this.showTitle())])));
    this.titleScreen([row, more]);
  }

  showCampaign() {
    const { done, levels } = kept();
    const list = el('div', 'rh-missions');
    MISSIONS.forEach((spec, k) => {
      const open = isOpen(k, done);
      const time = done[spec.key];
      const card = this.button(
        `<b>${k + 1}</b><span>${spec.name}<small>${open ? spec.about : 'Win the one before'}</small></span><i>${time !== undefined ? `&#10003; ${clock(time * 1000)}<small>${LEVELS[levels[spec.key] ?? 0].name}</small>` : ''}</i>`,
        () => this.showBrief(spec), `rh-mission${time !== undefined ? ' done' : ''}`,
      );
      card.disabled = !open;
      list.append(card);
    });
    const hard = el('div', 'rh-line', '<span>They play</span>');
    hard.append(this.picker(LEVELS.map((_, k) => k), 'level', (v) => LEVELS[v].name));
    this.titleScreen([el('h2', '', 'Campaign'), hard, list, this.button('Back', () => this.showTitle())]);
  }

  /** What a mission is about, before it. */
  showBrief(spec) {
    const row = el('div', 'rh-row');
    row.append(this.button('To the front', () => this.startMission(spec), 'rh-go'), this.button('Back', () => this.showCampaign()));
    this.titleScreen([
      el('h2', '', `${MISSIONS.indexOf(spec) + 1}. ${spec.name}`),
      ...spec.brief.map((text) => el('p', '', text)),
      row,
    ]);
  }

  /** What a skirmish or a battle is to be like. */
  showPicks(battle) {
    const line = (name, picker) => {
      const box = el('div', 'rh-line', `<span>${name}</span>`);
      box.append(picker);
      return box;
    };
    const picks = el('div', 'rh-lines');
    // Another level, another truce: until one is picked by hand.
    const truces = this.picker(TRUCES, 'truce', (v) => (v === 0 ? 'None' : `${v} min`));
    const about = el('p', '', LEVELS[this._picks.level].about);
    picks.append(
      line('You are', this.picker([BLUE, RED], 'side', (v) => (v === BLUE ? 'Blue' : 'Red'), (v) => SIDE_NAMES[v])),
      ...(battle
        ? [line('Soldiers a side', this.picker(ARMIES, 'army', (v) => v.toLocaleString('en-US')))]
        : [
          line('They play', this.picker(LEVELS.map((_, k) => k), 'level', (v) => LEVELS[v].name, () => '', (v) => {
            about.textContent = LEVELS[v].about;
            truces.pick(LEVELS[v].truce);
          })),
          line('Truce at first', truces),
          line('You start with', this.picker(PURSES.map((_, k) => k), 'purse', (v) => PURSES[v].name)),
          line('Map', this.picker(MAPS.map(([size]) => size), 'size', (v) => MAPS.find(([size]) => size === v)[1])),
          line('Fog of war', this.picker([1, 0], 'fog', (v) => (v === 1 ? 'On' : 'Off'))),
        ]),
    );
    const row = el('div', 'rh-row');
    row.append(this.button('Start', () => this.begin(battle), 'rh-go'), this.button('Back', () => this.showTitle()));
    this.titleScreen([el('h2', '', battle ? 'Battle' : 'Skirmish'), picks, ...(battle ? [] : [about]), row]);
  }

  /** A room for two: to make one, or to go into another's. */
  showRoom() {
    const army = el('div', 'rh-line', '<span>Soldiers a side</span>');
    this._picks.duel ??= DUELS[1];
    army.append(this.picker(DUELS, 'duel', (v) => v.toLocaleString('en-US')));
    const make = el('div', 'rh-row');
    make.append(this.button('Make a room', () => {
      const { duel } = this._picks;
      location.href = pageFor({ room: 'new', mode: 'battle', army: duel, size: sizeFor(duel), grass: grassFor(sizeFor(duel)) });
    }, 'rh-go'), this.button('Back', () => this.showTitle()));
    const code = el('input', 'rh-pick');
    Object.assign(code, { placeholder: 'The code of a room', ariaLabel: 'The code of a room', maxLength: 12, size: 18 });
    const join = el('div', 'rh-row');
    join.append(code, this.button('Go in', () => code.value.trim() && (location.href = pageFor({ join: code.value.trim() }))));
    this.titleScreen([el('h2', '', 'Two players'), el('p', '', 'Whoever makes the room plays the blue, and the war runs on that computer.'), army, make, join]);
  }

  static keysTable() {
    const fingers = matchMedia('(pointer: coarse)').matches;
    const keys = fingers ? [
      ['Tap', 'select; with somebody selected: go, attack, harvest or get in'], ['Drag', 'moves the view'], ['Hold, then drag', 'draws a box: whoever is in it is selected'],
      ['Two fingers', 'zoom'], ['Attack, then a tap', 'go there and fight whoever is on the way'], ['&#8734; on a picture', 'one after another, with no end'], ['A wall', 'drag it; its picture again lets go of it'], ['A gate', 'tap a wall of yours, or where it goes; it opens for your own'], ['The map', 'a tap looks there'], ['A base building', 'tap it, then the ground: where it sends its own'],
    ] : [
      ['Left button', 'select; drag a box; twice: all of a kind'], ['Right button', 'go, attack, harvest, or where a building sends its own'],
      ['A, then click', 'attack whoever is on the way'], ['S / H', 'stop / hold and fire'], ['&#8734; on a picture', 'one after another, with no end (or Ctrl and a click)'], ['A wall', 'drag it; the right button lets go of it'], ['A gate', 'click on a wall of yours, or where it goes; it opens for your own'], ['Del', 'the selected building or wall comes down'], ['U', 'everybody out of the APC; the right button on one gets soldiers in'], ['Ctrl or Alt + 1 to 9', 'make a group; the number takes it, twice goes there'],
      ['F', 'all soldiers and tanks'], ['I', 'next idle worker'], ['Q W E R', 'the pages of the bar; Z X C V B N M its things'], ['Shift', 'adds to the selection; five at a time in the bar'],
      ['Space / Home', 'the last alarm / the base'], ['Arrows, edges, middle button', 'move the view'], ...(FOR_TWO ? [] : [['+ / -', 'faster, slower'], ['F2', 'the debug panel: puts anything anywhere, and turns every number']]),
    ];
    return el('div', 'rh-keys', keys.map(([key, what]) => `<b>${key}</b><span>${what}</span>`).join(''));
  }

  showPause() {
    if (War.phase[0] !== PHASE.PLAYING || this._halted || this._menu) return;
    this.halt();
    const resume = el('button', 'rh-go', 'Resume');
    resume.addEventListener('click', () => this.go());
    const quit = el('button', '', 'Leave this war');
    quit.addEventListener('click', () => {
      this.go();
      if (this.room) this.room.leave();
      else this.again();
    });
    const row = el('div', 'rh-row');
    row.append(resume);
    const { mission } = this;
    if (mission) {
      row.append(this.button('Start over', () => {
        this.go();
        this.startMission(mission.spec);
      }));
    }
    row.append(quit);
    if (!this.room) {
      row.append(this.button('Debug panel<small>F2</small>', () => {
        this.go();
        this.debug.show(true);
      }));
    }
    this.hud.openScreen([el('h2', '', this.room ? 'The war goes on' : 'Paused'), WarScene.keysTable(), row]);
  }

  showEnd() {
    if (Network.isHost) War.phase[0] = PHASE.OVER;
    this._overAt = 0;
    this._ended = true;
    const { side } = this.head;
    const { mission } = this;
    const rows = [['Soldiers lost', War.lostMen], ['Tanks lost', War.lostSteel], ...(War.battle[0] === 1 ? [] : [['Buildings lost', War.lostBase]])]
      .map(([what, box]) => [what, box.load(side), box.load(1 - side)]);
    if (!this.hud.bare) GOODS.forEach((good, k) => rows.push([`${good[0].toUpperCase()}${good.slice(1)} brought in`, War.earned.load(side * GOODS.length + k), War.earned.load((1 - side) * GOODS.length + k)]));
    const table = el('div', 'rh-table', `<span></span><span>Us</span><span>Them</span>${rows.map((row) => row.map((v) => `<span>${typeof v === 'number' ? v.toLocaleString('en-US') : v}</span>`).join('')).join('')}`);
    const row = el('div', 'rh-row');
    const parts = [el('h2', '', this._won ? 'Victory' : 'Defeat')];
    if (mission) {
      const { spec } = mission;
      parts.push(el('p', '', this._word));
      if (this._won) {
        const s = mission.field.ms / 1000;
        const first = kept().done[spec.key] === undefined;
        const best = keep(spec.key, s, mission.level);
        parts.push(el('p', 'rh-time', `${clock(s * 1000)}${best && !first ? ': your best time' : ''}`));
        const next = MISSIONS[MISSIONS.indexOf(spec) + 1];
        if (next) row.append(this.button(`Next: ${next.name}`, () => { this.again(); this.showBrief(next); }, 'rh-go'));
      }
      row.append(this.button(this._won ? 'Play it again' : 'Try again', () => this.startMission(spec), this._won ? '' : 'rh-go'));
      row.append(this.button('Campaign', () => { this.again(); this.showCampaign(); }));
    } else if (this.room) row.append(...this.room.buttons());
    else row.append(this.button('Again', () => this.again(), 'rh-go'));
    this.hud.openScreen([...parts, table, row]);
  }

  again() {
    War.phase[0] = PHASE.TITLE;
    Fog.on[0] = 0;
    this._overAt = 0;
    this.reset();
    this.controls.view.zoom = this.controls.want.zoom = 0.8;
    this.controls.look(WORLD_W / 2, WORLD_H / 2);
    this.showTitle();
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    this.controls?.destroy();
    this.debug?.destroy();
    Time.scale = 1;
    this.hud?.destroy();
    this.hud = this.controls = null;
    return super.destroy();
  }
}
