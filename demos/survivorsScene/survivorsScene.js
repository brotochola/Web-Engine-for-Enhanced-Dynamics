// survivorsScene.js: Cops & Crops, a survivors game on a farm. The police come across the fields, more and more of them,
// up to ten thousand at once; your weapons fire by themselves; what the dead leave makes you stronger. See README.md.

import { goreLayers } from '../lpcBlastScene/gore.js';
import { bigBlastLayers, bigBlastTextures } from '../bigBlastScene/bigBlast.js';
import { driftMist, layMistCarpet, lightFireflies, mistLayers, mistTextures } from '../mistyFieldScene/mist.js';
import { EVOLVED, MAX_LEVEL, UPGRADES, WEAPONS, candidates, cardText, heroStats, offers, take, weaponIndex, xpFor } from './catalog.js';
import { COP_POOL, Cop, copAssets } from './cops.js';
import { CREW_MOST, Mate, crewAssets } from './crew.js';
import { Crops, MAX_DECORATIONS } from './crops.js';
import { Director, blockSolids } from './director.js';
import { effectLayers } from './effects.js';
import { FARM_POOLS, Prop, Thing, Tree, buildFarm, farmAssets, plough } from './farm.js';
import { Hero, heroAssets } from './hero.js';
import { Hud, el } from './hud.js';
import {
  BACKEND, BOT, DAY_MINUTES, FLOOR_Y, HEIGHT_Y, MAX_COPS, MIST_PUFFS, SHADOWS, SPEED, START_HOUR, START_MINUTE, WORLD_H, WORLD_W,
} from './params.js';
import { PICKUPS, Pickup } from './pickups.js';
import { PHASE, Run } from './run.js';
import { Blade, Fire, Shot } from './shots.js';
import { Sentry } from './specials.js';
import { COP_TORCHES, Torch } from './torches.js';
import { clockText } from './waves.js';

const { Camera, GameObject, LAYER_KIND, Layer, Scene, SoundManager, Sun, Time, Transform, seededRandom } = WEED;

const CORES = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
/** The yard, where a run starts. */
const HOME = { x: 2600, y: 1920 };
/** What a run may start with. */
const FIRST = ['pistol', 'shotgun', 'laser', 'blades', 'ricochet', 'molotov'];
const HEAL_CARD = 40;
const CASH_CARD = 200;
const BEST_KEY = 'cops-and-crops-best';

/** Lays the mist once, and keeps its banks and the night's fireflies coming. */
export class Weather extends GameObject {
  static components = [];
  static forceProcessOnLogicWorker = 0;

  dueMs = 0;

  onSpawned() {
    this.dueMs = 0;
    if (MIST_PUFFS > 0) layMistCarpet(seededRandom(5), MIST_PUFFS, WORLD_W, WORLD_H);
  }

  tick(dtRatio, deltaTimeMs) {
    this.dueMs -= deltaTimeMs;
    if (this.dueMs > 0) return;
    this.dueMs += 120;
    if (MIST_PUFFS > 0 && mistAt(Sun.hour) > 0.05) driftMist(5, WORLD_W, WORLD_H);
    if (Sun.nightFactor > 0.4) lightFireflies(9, WORLD_W, WORLD_H);
  }
}

/** How thick the mist is by the hour: it comes up before dawn, lies till the sun is well up, and is gone by day. */
export function mistAt(hour) {
  const up = Math.min(1, Math.max(0, (hour - 2.5) / 2.2));
  const gone = Math.min(1, Math.max(0, (hour - 7) / 2.6));
  return hour < 12 ? up * (1 - gone) : 0;
}

const sound = (files, channel, volume, low = 0.92, high = 1.08) => ({ src: files, channel, volume, pitch: [low, high] });
const own = (name) => `/demos/survivorsScene/sounds/${name}.mp3`;
const shared = (name) => `/demos/audios/${name}.mp3`;

export class SurvivorsScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 1810,
    assets: { maxAtlasWidth: 8192, maxAtlasHeight: 8192 },
    // Nobody reads neighbour lists: what looks round itself asks the grid.
    spatial: { cellSize: 48, maxNeighbors: 8, maxEntitiesPerCell: 240 },
    logic: { numberOfLogicWorkers: CORES >= 8 ? 3 : 2, staggeredUpdates: true },
    physics: {
      gravity: { x: 0, y: 0 }, sleeping: true, subStepCount: 1, wasmMemoryMB: 192,
      commandRingCapacity: Math.max(65536, 2 ** Math.ceil(Math.log2(4 * MAX_COPS + 32768))),
    },
    particle: { maxParticlesPerThread: 32768, decals: true, decalsTileSize: 256, decalsResolution: 1 },
    bullet: { maxBullets: 2048, maxImpactsPerFrame: 512 },
    decoration: { maxDecorations: MAX_DECORATIONS, maxAttachedDecorationsPerEntity: 8 },
    preRender: { startFadingDecorationsAtZoom: 0.3, hideDecorationsAtZoom: 0.15 },
    navigation: { enabled: true, cellSize: 48 },
    audio: {
      channels: {
        main: { volume: 1, pan: 0, maxVoices: 8 },
        sfx: { volume: 0.8, pan: 0, maxVoices: 40, compressor: { threshold: 0.5, ratio: 12, attack: 0, release: 0.12 } },
        ui: { volume: 0.8, pan: 0, maxVoices: 8 },
      },
    },
    renderer: { backend: BACKEND, ySort: true, atlasScaleMode: 'nearest' },
    camera: { floorScaleY: FLOOR_Y, heightScaleY: HEIGHT_Y },
    layers: {
      floor: { kind: LAYER_KIND.TILING, texture: 'fieldFloor', tileScale: 1, parallax: 1, zIndex: 0 },
      ...goreLayers({ zIndex: 3.3, maxParticlesPerThread: 65536 }),
      ...bigBlastLayers(24000),
      ...mistLayers(MIST_PUFFS),
      ...effectLayers,
    },
    lighting: {
      enabled: true,
      baseAmbient: 0.03,
      shadows: SHADOWS,
      particleLights: true,
      maxFlashes: 32,
      maxShadowCastingLights: 12,
      maxShadowsPerLight: 96,
      resolution: 0.5,
      shadowResolution: 0.5,
      sun: {
        enabled: true, angle: (3 * Math.PI) / 4, elevation: 0.7, intensity: 1, shadowAlpha: 0.5, startHour: START_HOUR,
        maxElevation: 1.05, skyLight: 0.5,
        dayCycle: { enabled: DAY_MINUTES > 0, dayDurationMinutes: DAY_MINUTES || 6 },
        // A dark night: what one sees is what the torches, the lamps, the fires and the lasers light.
        night: { intensity: 0.1, color: 0x5470d0, from: 0.5, to: 0.12 },
        colors: [
          { hour: 0, color: 0x1a2440 }, { hour: 4.8, color: 0x3c5290 }, { hour: 5.6, color: 0x8a7a9c }, { hour: 6.4, color: 0xff9a60 },
          { hour: 8, color: 0xffe6c4 }, { hour: 12, color: 0xffffff }, { hour: 17, color: 0xffd9a0 }, { hour: 18.6, color: 0xff8a50 },
          { hour: 20.5, color: 0x3a4a78 }, { hour: 24, color: 0x1a2440 },
        ],
      },
    },
  };

  static sharedResources = [[Run, Run.schema], [Crops, Crops.schema]];

  static entities = [
    [Director, 1],
    [Weather, 1],
    [Hero, 1],
    [Mate, CREW_MOST],
    [Blade, 32],
    [Shot, 400],
    [Fire, 220],
    [Sentry, 8],
    [Torch, 1 + COP_TORCHES],
    [Pickup, PICKUPS],
    [Thing, FARM_POOLS.things],
    [Prop, FARM_POOLS.props],
    [Tree, FARM_POOLS.trees],
    [Cop, COP_POOL],
  ];

  static assets = {
    spritesheets: farmAssets.spritesheets,
    textures: {
      ...farmAssets.textures,
      ...mistTextures,
      ...bigBlastTextures,
      blood: '/demos/img/blood.png',
      smoke: '/demos/img/smoke.png',
      money: '/demos/img/drops/money.png',
      ...Object.fromEntries(['gem', 'knife', 'bolas', 'mine', 'medkit', 'magnet', 'sentry'].map((name) => [name, `/demos/survivorsScene/img/${name}.png`])),
    },
    LpcCharacters: { ...copAssets, ...heroAssets, ...crewAssets },
  };

  static audios = {
    pistol: sound(shared('pistola_disparo'), 'sfx', 0.35),
    rifle: sound(shared('ametralladora_disparo'), 'sfx', 0.32),
    shotgun: sound(shared('pistola_disparo'), 'sfx', 0.6, 0.62, 0.7),
    explosion: sound([shared('explosion_corta'), shared('explosion_larga')], 'sfx', 0.55),
    burst: sound(own('burst'), 'sfx', 0.5),
    laser: sound(own('laser'), 'sfx', 0.3),
    orbital: sound(own('orbital'), 'sfx', 0.4),
    hurt: sound([1, 2, 3, 4].map((n) => shared(`dolor${n}`)), 'sfx', 0.28, 0.9, 1.15),
    buy: sound(own('buy'), 'ui', 0.6, 1, 1),
    empty: sound(own('empty'), 'ui', 0.5, 1, 1),
    pickup: sound(own('pickup'), 'ui', 0.5, 1, 1),
    levelUp: sound(own('levelup'), 'ui', 0.6, 1, 1),
    evolve: sound(own('evolve'), 'ui', 0.7, 1, 1),
  };

  _solids = [];
  _ploughing = { field: 0, at: 0 };
  _rerolls = 0;
  _stopped = false;
  _night = false;
  _frame = 0;

  create() {
    Sun.setTimeOfDay(START_HOUR);
    Camera.centerOn(HOME.x, HOME.y);
    Camera.setZoom(Math.max(innerWidth / 760, innerHeight / 430));
    if (SPEED !== 1) Time.scale = SPEED;
    this.hud = new Hud();
    this.hud.stop.addEventListener('click', () => this.showPause());
    this.listenToTouch();
    this.hud.onSpecial = (k, fire) => {
      Run.special[0] = k;
      if (fire) Run.tapped.add(1);
    };
    this._onWheel = (event) => {
      if (!this._stopped && Run.phase[0] !== PHASE.TITLE) Run.zoom[0] = Math.min(1.6, Math.max(0.3, Run.zoom[0] * Math.exp(-event.deltaY * 0.001)));
    };
    addEventListener('wheel', this._onWheel, { passive: true });
  }

  createNewGame() {
    this._solids = buildFarm();
    Weather.spawn();
    Director.spawn();
    for (let number = 0; number <= COP_TORCHES; number++) Torch.spawn({ x: HOME.x, y: HOME.y, number });
    this.reset();
    this.showTitle();
  }

  update() {
    this._frame++;
    const ploughed = this._ploughing.field >= 0;
    if (ploughed && this._frame > 3 && plough(this._ploughing)) this._ploughing.field = -1;
    // Their bodies are made in the first frames; then the crowd is told to walk round them.
    if (this._solids.length > 0 && this._frame > 20 && blockSolids(this._solids) > 0) this._solids = [];
    const mist = mistAt(Sun.hour);
    if (MIST_PUFFS > 0) {
      const carpet = Layer.get('mistCarpet');
      if (Math.abs(carpet.alpha - mist) > 0.01 || (mist === 0 && carpet.alpha !== 0)) carpet.alpha = mist;
    }
    if (Run.phase[0] === PHASE.TITLE) return;
    const hero = Run.hero[0];
    if (hero < 0) return;
    this.hud.update(Run, Transform.x[hero], Transform.y[hero], Cop.activeCount);
    if (Run.phase[0] === PHASE.DEAD) {
      if (this._deadAt === 0) this._deadAt = performance.now();
      else if (performance.now() - this._deadAt > 1700 && !this._ended) this.showEnd();
      return;
    }
    this.tellNight();
    if (Run.levelUps.load() > 0) this.levelUp();
  }

  tellNight() {
    const night = Sun.nightFactor > 0.5;
    if (night === this._night) return;
    this._night = night;
    this.hud.tell(night ? 'Night falls. More of them are coming.' : 'You made it to the morning.');
  }

  // ---- a run ----

  /** Nothing of the last run left but the marks on the field. */
  reset() {
    for (const Class of [Cop, Pickup, Shot, Fire, Sentry, Blade, Mate, Hero]) Class.despawnAll();
    Run.hero[0] = -1;
    Run.phase[0] = PHASE.TITLE;
    Run.timeMs[0] = START_MINUTE * 60000;
    Run.level[0] = 1;
    Run.xp[0] = 0;
    Run.xpNeeded[0] = xpFor(1);
    Run.health[0] = Run.maxHealth[0] = heroStats(new Uint8Array(UPGRADES.length)).maxHealth;
    for (const box of ['levelUps', 'money', 'kills', 'hits', 'gained', 'loose', 'healed']) Run[box].store(0);
    for (const box of ['clicks', 'broke', 'tapped', 'closed']) Run[box].store(0);
    Run.special[0] = 0;
    Run.ammo.fill(0);
    Run.bought.fill(0);
    Run.zoom[0] ||= 1;
    Run.weapons.fill(0);
    Run.upgrades.fill(0);
    Run.inHand[0] = -1;
    Run.pickup[0] = 1;
    Run.pullUntilMs[0] = 0;
    Run.aimX[0] = 1;
    Run.aimY[0] = 0;
    Run.revision[0]++;
    this._rerolls = 0;
    this._deadAt = 0;
    this._ended = false;
    this._night = Sun.nightFactor > 0.5;
    Hero.spawn({ x: HOME.x, y: HOME.y });
  }

  start(first) {
    const k = weaponIndex(first);
    Run.weapons[k] = 1;
    if (WEAPONS[k].gun) Run.inHand[0] = k;
    if (START_MINUTE > 0) this.catchUp(Math.round(3.2 * START_MINUTE));
    Run.revision[0]++;
    Run.phase[0] = PHASE.PLAYING;
    this.hud.run(true);
    this.hud.close(this.playKeys());
    Run.closed.add(1);
    this.hud.tell('They are coming.');
  }

  /** ?minute: the levels a run has by then, picked at random. */
  catchUp(levels) {
    for (let l = 0; l < levels; l++) {
      Run.level[0]++;
      const [card] = offers(Run.weapons, Run.upgrades, Math.random, 1);
      take(card, Run.weapons, Run.upgrades);
    }
    Run.xpNeeded[0] = xpFor(Run.level[0]);
  }

  playKeys() {
    return { escape: () => this.showPause(), p: () => this.showPause() };
  }

  /** Stops the engine under a screen; `go` starts it again. */
  halt() {
    if (this._stopped) return;
    this._stopped = true;
    this.pause();
  }

  go() {
    this.hud.close(this.playKeys());
    Run.closed.add(1);
    if (!this._stopped) return;
    this._stopped = false;
    this.resume();
  }

  // ---- the screens ----

  showTitle() {
    this.hud.run(false);
    if (BOT) {
      this.start(FIRST[Math.floor(Math.random() * FIRST.length)]);
      return;
    }
    const best = readBest();
    const cards = FIRST.map((key) => ({ kind: 'weapon', k: weaponIndex(key), level: 1 }));
    const { node, keys } = this.hud.cards(cards, cards.map((card) => ({ ...cardText(card), tag: '' })), (n) => this.start(FIRST[n]), 'cc-first');
    this.hud.open([
      el('h1', '', 'COPS &amp; CROPS'),
      el('p', '', `Hold the farm. They never stop coming.${best ? ` Your best: ${clockText(best)}.` : ''}`),
      el('h2', '', 'Pick your first weapon'),
      node,
      el('p', '', Run.touch[0] ? 'Drag anywhere to move. Your weapons fire by themselves; tap a special weapon at the bottom to buy and fire it.' : 'WASD or the arrows move you, the mouse aims. Your weapons fire by themselves. The money they drop buys special weapons: choose one with 1 to 6, click to fire it. The wheel zooms, Q changes the gun in hand, Esc pauses.'),
    ], keys, true);
  }

  levelUp() {
    Run.levelUps.add(-1);
    if (BOT) {
      this.choose(botPick(offers(Run.weapons, Run.upgrades, Math.random, 4)), false);
      return;
    }
    this.halt();
    this.showCards();
  }

  showCards() {
    const luck = heroStats(Run.upgrades).fourthChoice;
    const cards = offers(Run.weapons, Run.upgrades, Math.random, Math.random() < luck ? 4 : 3);
    const { node, keys } = this.hud.cards(cards, cards.map(cardText), (n) => this.choose(cards[n], true));
    const price = 25 * (this._rerolls + 1);
    const reroll = el('button', '', `Reroll $${price}`);
    reroll.disabled = Run.money.load() < price || candidates(Run.weapons, Run.upgrades).length <= cards.length;
    const again = () => {
      if (reroll.disabled) return;
      Run.money.add(-price);
      this._rerolls++;
      this.showCards();
    };
    reroll.addEventListener('click', again);
    keys.r = again;
    const evolves = cards.some((card) => card.kind === 'evolve');
    this.hud.open([el('h2', '', evolves ? 'Something is changing' : `Level ${Run.level[0] - Run.levelUps.load()}`), node, reroll], keys);
  }

  choose(card, goOn) {
    const fresh = card.kind === 'weapon' && card.level === 1;
    if (!take(card, Run.weapons, Run.upgrades)) {
      if (card.kind === 'heal') Run.healed.add(HEAL_CARD);
      else Run.money.add(CASH_CARD);
    }
    // A new gun goes to the hand.
    if (fresh && WEAPONS[card.k].gun) Run.inHand[0] = card.k;
    Run.revision[0]++;
    if (card.kind === 'evolve') {
      SoundManager.play('evolve');
      this.hud.tell(WEAPONS[card.k].evolve.name);
    }
    if (!goOn) return;
    if (Run.levelUps.load() > 0) {
      Run.levelUps.add(-1);
      this.showCards();
    } else this.go();
  }

  showPause() {
    if (Run.phase[0] !== PHASE.PLAYING || this._stopped) return;
    this.halt();
    const resume = el('button', '', 'Resume');
    resume.addEventListener('click', () => this.go());
    const quit = el('button', '', 'End the run');
    quit.addEventListener('click', () => {
      this.go();
      this.again();
    });
    this.hud.open([el('h2', '', 'Paused'), this.recap(), resume, quit], { escape: () => this.go(), p: () => this.go(), enter: () => this.go() });
  }

  /** What the hero carries, and what would make each weapon evolve. */
  recap() {
    const lines = [];
    Run.weapons.forEach((level, k) => {
      if (level === 0) return;
      const { name, evolve } = WEAPONS[k];
      const partner = UPGRADES.find((u) => u.key === evolve.with).name;
      lines.push(level === EVOLVED ? `${evolve.name}` : `${name}, level ${level} of ${MAX_LEVEL}. Evolves with ${partner}.`);
    });
    return el('p', '', lines.join('<br>'));
  }

  showEnd() {
    this._ended = true;
    const seconds = Run.timeMs[0] / 1000;
    const best = Math.max(readBest(), seconds);
    if (START_MINUTE === 0 && !BOT) writeBest(best);
    const table = el('div', 'cc-table', [
      ['Survived', clockText(seconds)], ['Cops down', Run.kills.load().toLocaleString('en-US')], ['Level', Run.level[0]], ['Best', clockText(best)],
    ].map(([what, value]) => `<span>${what}</span><b>${value}</b>`).join(''));
    const again = el('button', '', 'Play again');
    again.addEventListener('click', () => this.again());
    this.hud.open([el('h2', '', 'They got you'), table, again], { enter: () => this.again(), ' ': () => this.again() });
  }

  again() {
    this.reset();
    this.showTitle();
  }

  // ---- touch ----

  /** By touch: a finger anywhere is a stick, centred where it went down. */
  listenToTouch() {
    Run.touch[0] = matchMedia('(pointer: coarse)').matches ? 1 : 0;
    let id = null;
    let x = 0;
    let y = 0;
    const reach = () => Math.min(innerWidth, innerHeight) * 0.09;
    const move = (event) => {
      if (event.pointerId !== id) return;
      const d = Math.max(reach(), Math.sqrt((event.clientX - x) ** 2 + (event.clientY - y) ** 2));
      Run.stickX[0] = (event.clientX - x) / d;
      Run.stickY[0] = (event.clientY - y) / d;
    };
    const up = (event) => {
      if (event.pointerId !== id) return;
      id = null;
      Run.stickX[0] = Run.stickY[0] = 0;
    };
    const down = (event) => {
      Run.touch[0] = event.pointerType === 'touch' ? 1 : 0;
      const onField = !event.target.closest?.('.cc-screen, button, .debug-ui-header');
      if (event.pointerType !== 'touch' && event.button === 0 && onField && Run.phase[0] === PHASE.PLAYING) Run.clicks.add(1);
      if (event.pointerType !== 'touch' || id !== null || event.target.closest?.('.cc-screen, button')) return;
      id = event.pointerId;
      x = event.clientX;
      y = event.clientY;
    };
    const listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]];
    for (const [type, listener] of listeners) addEventListener(type, listener);
    this._stopTouch = () => listeners.forEach(([type, listener]) => removeEventListener(type, listener));
  }

  destroy() {
    this._stopTouch?.();
    removeEventListener('wheel', this._onWheel);
    this.hud?.destroy();
    this.hud = null;
    return super.destroy();
  }
}

/** The bot's taste: what evolves, then a better weapon, then a new one, then the rest. */
function botPick(cards) {
  const worth = (card) => (card.kind === 'evolve' ? 9 : card.kind === 'weapon' ? 3 + card.level * 0.2 : card.kind === 'upgrade' ? 3.4 : 0) + Math.random();
  return cards.reduce((best, card) => (worth(card) > worth(best) ? card : best));
}

function readBest() {
  try {
    return Number(localStorage.getItem(BEST_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeBest(seconds) {
  try {
    localStorage.setItem(BEST_KEY, String(Math.round(seconds)));
  } catch { /* a page that keeps nothing */ }
}
