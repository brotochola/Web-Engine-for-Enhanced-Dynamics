// towerDefenseScene.js: Hold the Barn, a tower defense on the farm of Cops & Crops. The police come down the road, up to
// fifteen thousand at once; what the farm has lying about is built into towers. See README.md.

import { bigBlastLayers, bigBlastTextures } from '../bigBlastScene/bigBlast.js';
import { goreLayers } from '../lpcBlastScene/gore.js';
import { feedFire, lightFireflies, mistLayers, mistTextures } from '../mistyFieldScene/mist.js';
import { Crops } from '../survivorsScene/crops.js';
import { effectLayers } from '../survivorsScene/effects.js';
import { Prop, Thing, Tree, farmAssets, plough } from '../survivorsScene/farm.js';
import { el } from '../survivorsScene/hud.js';
import { MAX_DECORATIONS } from '../survivorsScene/crops.js';
import { Bot, Builder, MOST_TOWERS } from './building.js';
import { COP_POOL, Cop, copAssets } from './cops.js';
import { Director } from './director.js';
import { FIELDS, POOLS, buildField, paintGround } from './field.js';
import { Hud } from './hud.js';
import {
  BACKEND, BOT, DAY_MINUTES, FLOOR_Y, HEIGHT_Y, MAX_COPS, SHADOWS, SPEED, START_HOUR, START_MONEY, START_WAVE,
} from './params.js';
import { BARN, LINES, WORLD_H, WORLD_W } from './route.js';
import { Fire, Shot } from './shots.js';
import { ORDERS, PHASE, Siege } from './siege.js';
import { TORCHES, Torch } from './torches.js';
import { Tower } from './tower.js';
import { POWERS, TOWERS, towerStats } from './towers.js';
import { BARN_HEALTH, BEGINNINGS, earnedBy, waveOf } from './waves.js';

const { Camera, GameObject, LAYER_KIND, Scene, SoundManager, Sun, Time, rng } = WEED;

const CORES = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
const SPEEDS = [1, 2, 3];
const BEST_KEY = 'hold-the-barn-best';
/** A press that moves less than this is a click, px of page. */
const CLICK_PX = 9;

/** The fireflies of the night, and the barn's smoke once it is badly hurt. */
export class Weather extends GameObject {
  static components = [];
  static forceProcessOnLogicWorker = 0;

  dueMs = 0;

  tick(dtRatio, deltaTimeMs) {
    this.dueMs -= deltaTimeMs;
    if (this.dueMs > 0) return;
    this.dueMs += 120;
    if (Sun.nightFactor > 0.4) lightFireflies(5, WORLD_W, WORLD_H);
    const hurt = 1 - Siege.barn.load() / BARN_HEALTH;
    if (Siege.phase[0] !== PHASE.TITLE && rng() < (hurt - 0.35) * 1.4) feedFire(BARN.x + (rng() - 0.5) * 170, BARN.y - 20 - rng() * 90);
  }
}

const sound = (files, channel, volume, low = 0.92, high = 1.08) => ({ src: files, channel, volume, pitch: [low, high] });
const own = (name) => `/demos/towerDefenseScene/sounds/${name}.mp3`;
const crops = (name) => `/demos/survivorsScene/sounds/${name}.mp3`;
const shared = (name) => `/demos/audios/${name}.mp3`;

export class TowerDefenseScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 1922,
    assets: { maxAtlasWidth: 8192, maxAtlasHeight: 8192 },
    // No bodies: the crowd keeps apart by the separation its neighbour lists give (cops.js), looked up every other frame.
    physics: { enabled: false },
    spatial: {
      cellSize: 32, maxNeighbors: 28, maxEntitiesPerCell: 240, neighborTickInterval: 2, numberOfSpatialWorkers: CORES >= 8 ? 2 : 1,
    },
    logic: { numberOfLogicWorkers: CORES >= 8 ? 3 : 2, staggeredUpdates: true },
    particle: { maxParticlesPerThread: 32768, decals: true, decalsTileSize: 256, decalsResolution: 1 },
    bullet: { maxBullets: 4096, maxImpactsPerFrame: 1024 },
    decoration: { maxDecorations: MAX_DECORATIONS, maxAttachedDecorationsPerEntity: 8 },
    preRender: { startFadingDecorationsAtZoom: 0.3, hideDecorationsAtZoom: 0.15 },
    audio: {
      channels: {
        main: { volume: 1, pan: 0, maxVoices: 8 },
        sfx: { volume: 0.7, pan: 0, maxVoices: 40, compressor: { threshold: 0.5, ratio: 12, attack: 0, release: 0.12 } },
        ui: { volume: 0.8, pan: 0, maxVoices: 8 },
      },
    },
    renderer: { backend: BACKEND, ySort: true, atlasScaleMode: 'linear' },
    camera: { floorScaleY: FLOOR_Y, heightScaleY: HEIGHT_Y },
    layers: {
      floor: { kind: LAYER_KIND.TILING, texture: 'fieldFloor', tileScale: 1, parallax: 1, zIndex: 0 },
      ...goreLayers({ zIndex: 3.3, maxParticlesPerThread: 65536 }),
      ...bigBlastLayers(24000),
      ...mistLayers(0),
      ...effectLayers,
    },
    lighting: {
      enabled: true,
      baseAmbient: 0.03,
      shadows: SHADOWS,
      particleLights: true,
      maxFlashes: 32,
      maxShadowCastingLights: 8,
      maxShadowsPerLight: 96,
      resolution: 0.5,
      shadowResolution: 0.5,
      sun: {
        enabled: true, angle: (3 * Math.PI) / 4, elevation: 0.7, intensity: 1, shadowAlpha: 0.5, startHour: START_HOUR,
        maxElevation: 1.05, skyLight: 0.5,
        dayCycle: { enabled: DAY_MINUTES > 0, dayDurationMinutes: DAY_MINUTES || 7 },
        // Dark, but the whole field has to be read from far: a little lighter than Cops & Crops' night.
        night: { intensity: 0.36, color: 0x5a7ae0, from: 0.5, to: 0.12 },
        colors: [
          { hour: 0, color: 0x243058 }, { hour: 4.8, color: 0x3c5290 }, { hour: 5.6, color: 0x8a7a9c }, { hour: 6.4, color: 0xff9a60 },
          { hour: 8, color: 0xffe6c4 }, { hour: 12, color: 0xffffff }, { hour: 17, color: 0xffd9a0 }, { hour: 18.6, color: 0xff8a50 },
          { hour: 20.5, color: 0x3a4a78 }, { hour: 24, color: 0x243058 },
        ],
      },
    },
  };

  static sharedResources = [[Siege, Siege.schema], [Crops, Crops.schema]];

  static entities = [
    [Director, 1],
    [Weather, 1],
    [Tower, MOST_TOWERS],
    [Shot, 700],
    [Fire, 260],
    [Torch, TORCHES],
    [Thing, POOLS.things],
    [Prop, POOLS.props],
    [Tree, POOLS.trees],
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
      saw: '/demos/towerDefenseScene/img/saw.png',
      ...Object.fromEntries(TOWERS.flatMap(({ key }) => [1, 2].map((n) => [`${key}${n}`, `/demos/towerDefenseScene/img/${key}${n}.png`]))),
    },
    LpcCharacters: copAssets,
  };

  static audios = {
    rifle: sound(shared('ametralladora_disparo'), 'sfx', 0.2),
    explosion: sound([shared('explosion_corta'), shared('explosion_larga')], 'sfx', 0.5),
    mortar: sound(own('mortar'), 'sfx', 0.5),
    water: sound(own('water'), 'sfx', 0.3),
    saw: sound(own('saw'), 'sfx', 0.25),
    zap: sound(own('zap'), 'sfx', 0.35),
    gate: sound(own('gate'), 'sfx', 0.6),
    laser: sound(crops('laser'), 'sfx', 0.35, 0.5, 0.6),
    orbital: sound(crops('orbital'), 'sfx', 0.4),
    burst: sound(crops('burst'), 'sfx', 0.5),
    hurt: sound([1, 2, 3, 4].map((n) => shared(`dolor${n}`)), 'sfx', 0.24, 0.9, 1.15),
    horn: sound(own('horn'), 'ui', 0.4, 1, 1),
    build: sound(own('build'), 'ui', 0.8, 0.95, 1.05),
    buy: sound(crops('buy'), 'ui', 0.6, 1, 1),
    empty: sound(crops('empty'), 'ui', 0.5, 1, 1),
    evolve: sound(crops('evolve'), 'ui', 0.6, 1, 1),
  };

  _painting = { at: 0 };
  _ploughing = { field: 0, at: 0 };
  _stopped = false;
  _frame = 0;
  _lastWave = 0;
  _speed = 0;
  _pointer = { x: 0, y: 0, on: false };
  _touches = new Map();

  create() {
    Sun.setTimeOfDay(START_HOUR);
    Camera.setZoom(0);
    // The whole road over the bar of towers.
    Camera.centerOn(WORLD_W / 2, 1150);
    Camera.setFree(true, { maxZoom: 2.4, panSpeed: 13, smoothing: 0.25 });
    this.builder = new Builder();
    this.bot = BOT ? new Bot(this.builder) : null;
    this.hud = new Hud({
      tower: (k) => this.hold({ tower: k }),
      power: (k) => this.hold({ power: k }),
      upgrade: () => this.builder.selected && this.builder.upgrade(this.builder.selected),
      sell: () => this.builder.selected && this.builder.sell(this.builder.selected),
      deselect: () => { this.builder.selected = null; },
      call: () => this.callWave(),
      speed: () => this.nextSpeed(),
      pause: () => this.showPause(),
    });
    this.listen();
  }

  createNewGame() {
    this.builder.taken = buildField();
    Director.spawn();
    Weather.spawn();
    for (let number = 0; number < TORCHES; number++) Torch.spawn({ x: 100, y: 100, number });
    this.reset();
    this.showTitle();
  }

  update(dtRatio, deltaTimeMs) {
    this._frame++;
    // The ground's paint, some of it a frame: the furrows under the crops first.
    if (this._frame > 3 && this._ploughing.field >= 0) {
      if (plough(this._ploughing, 60, FIELDS)) this._ploughing.field = -1;
    } else if (this._frame > 3 && this._painting && paintGround(this._painting)) this._painting = null;
    const phase = Siege.phase[0];
    if (phase === PHASE.TITLE) return;
    const { builder, hud } = this;
    hud.update(builder, Cop.activeCount, SPEEDS[this._speed]);
    this.showAim();
    if (phase === PHASE.LOST) {
      if (performance.now() - this._lostAt > 2200 && !this._ended) this.showEnd();
      return;
    }
    if (Siege.wave[0] !== this._lastWave) this.tellWave();
    if (Siege.barn.load() <= 0) {
      Siege.phase[0] = PHASE.LOST;
      this._lostAt = performance.now();
      hud.tell('They are in the barn.');
      Camera.shake(10, 900);
      return;
    }
    this.bot?.play((deltaTimeMs || 16) * Time.scale, LINES);
  }

  tellWave() {
    this._lastWave = Siege.wave[0];
    if (this._lastWave < 1) return;
    const { text, count } = waveOf(this._lastWave);
    this.hud.tell(text || `Wave ${this._lastWave}: ${count.toLocaleString('en-US')} of them.`);
  }

  // ---- a siege ----

  reset() {
    for (const Class of [Cop, Shot, Fire]) Class.despawnAll();
    this.builder.forget();
    Siege.phase[0] = PHASE.TITLE;
    for (const box of ['money', 'kills', 'call']) Siege[box].store(0);
    Siege.barn.store(BARN_HEALTH);
    this._ended = false;
    this.setSpeed(0);
  }

  /** From wave `first`, with what a player has been paid by then. */
  start(first = START_WAVE) {
    Siege.first[0] = first;
    this._lastWave = Siege.wave[0] = first - 1;
    Siege.money.store(START_MONEY || earnedBy(first));
    Siege.round[0]++;
    Siege.phase[0] = PHASE.PLAYING;
    this.hud.run(true);
    this.hud.close(this.playKeys());
  }

  playKeys() {
    const keys = {
      n: () => this.callWave(), f: () => this.nextSpeed(), p: () => this.showPause(), u: () => this.builder.selected && this.builder.upgrade(this.builder.selected),
      escape: () => {
        if (this.builder.holding || this.builder.selected) this.builder.holding = this.builder.selected = null;
        else this.showPause();
      },
    };
    TOWERS.forEach((tower, k) => { keys[String(k + 1)] = () => this.hold({ tower: k }); });
    POWERS.forEach((power, k) => { keys[power.hotkey] = () => this.hold({ power: k }); });
    return keys;
  }

  /** Takes a tower or a power in hand; the same one again lets it go. */
  hold(what) {
    const { builder } = this;
    const same = builder.holding && builder.holding.tower === what.tower && builder.holding.power === what.power;
    builder.selected = null;
    if (what.power >= 0 && Siege.loadMs[what.power] > 0) {
      SoundManager.play('empty');
      return;
    }
    builder.holding = same ? null : what;
  }

  callWave() {
    if (Siege.toCome[0] === 0) Siege.call.store(1);
  }

  setSpeed(k) {
    this._speed = k;
    Time.scale = SPEED * SPEEDS[k];
  }

  nextSpeed() {
    this.setSpeed((this._speed + 1) % SPEEDS.length);
  }

  // ---- the pointer ----

  /** The world's place under the page's (x, y). */
  under(x, y) {
    const ratio = innerWidth / (Camera.canvasWidth || innerWidth);
    const at = Camera.screenToWorld(x / ratio, y / ratio);
    return { x: at.x, y: at.y };
  }

  /** The ring, the ghost and the panel, each frame. */
  showAim() {
    const { builder, hud, _pointer: p } = this;
    const { holding, selected } = builder;
    hud.showPanel(builder, holding ? null : selected);
    if (holding && p.on) {
      const at = this.under(p.x, p.y);
      if (holding.tower >= 0) {
        builder.free = builder.fits(at.x, at.y);
        const bad = !builder.free || !builder.canPay(builder.price(holding.tower));
        hud.showGhost(holding.tower, at.x, at.y, bad);
        hud.showRing(at.x, at.y, towerStats(holding.tower, 1).range, bad);
      } else {
        hud.showGhost(-1);
        hud.showRing(at.x, at.y, POWERS[holding.power].key === 'big' ? 310 : 130);
      }
      return;
    }
    builder.free = true;
    hud.showGhost(-1);
    if (selected) hud.showRing(selected.x, selected.y, towerStats(selected.k, selected.level).range);
    else hud.showRing(0, 0, null);
  }

  /** A click on the field: builds, throws or chooses. */
  click(x, y, again) {
    if (Siege.phase[0] !== PHASE.PLAYING || this._stopped) return;
    const { builder } = this;
    const at = this.under(x, y);
    const { holding } = builder;
    if (holding?.tower >= 0) {
      const built = builder.build(holding.tower, at.x, at.y);
      // With Shift the next one is in hand already.
      if (built && !again) builder.holding = null;
      return;
    }
    if (holding?.power >= 0) {
      const slot = Siege.ordered.load() % ORDERS;
      Siege.orderKind[slot] = holding.power;
      Siege.orderX[slot] = at.x;
      Siege.orderY[slot] = at.y;
      Siege.ordered.add(1);
      builder.holding = null;
      return;
    }
    builder.selected = builder.at(at.x, at.y);
  }

  /** The mouse and the fingers: a click acts, a drag moves the view, two fingers zoom it. */
  listen() {
    const touches = this._touches;
    let moved = 0;
    let spread = 0;
    const onField = (event) => !event.target.closest?.('.hb-screen, .hb button, .hb-panel, .debug-ui-header');
    const down = (event) => {
      if (!onField(event)) return;
      if (touches.size === 0) moved = 0;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY, button: event.button });
      Object.assign(this._pointer, { x: event.clientX, y: event.clientY, on: true });
      spread = 0;
    };
    const move = (event) => {
      if (event.pointerType === 'mouse' || touches.has(event.pointerId)) Object.assign(this._pointer, { x: event.clientX, y: event.clientY, on: onField(event) || touches.size > 0 });
      const from = touches.get(event.pointerId);
      if (!from) return;
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      from.x = event.clientX;
      from.y = event.clientY;
      moved += Math.sqrt(dx * dx + dy * dy);
      // A finger with a tower in hand carries it.
      const carries = event.pointerType === 'touch' && touches.size === 1 && this.builder.holding;
      if (carries || moved < CLICK_PX) return;
      const zoom = Camera.zoom * (innerWidth / (Camera.canvasWidth || innerWidth));
      this.look(Camera.centerX - dx / zoom / touches.size, Camera.centerY - dy / zoom / touches.size);
      if (touches.size !== 2) return;
      const [a, b] = [...touches.values()];
      const now = Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);
      if (spread > 0) Camera.setZoom(Math.min(2.4, (Camera.zoom * now) / spread));
      spread = now;
    };
    const up = (event) => {
      const from = touches.get(event.pointerId);
      touches.delete(event.pointerId);
      if (!from || event.type === 'pointercancel' || touches.size > 0) return;
      const carried = event.pointerType === 'touch' && this.builder.holding;
      if (from.button === 2) {
        if (moved < CLICK_PX) this.builder.holding = this.builder.selected = null;
      } else if (from.button === 0 && (moved < CLICK_PX || carried)) this.click(event.clientX, event.clientY, event.shiftKey);
      if (event.pointerType === 'touch') this._pointer.on = false;
    };
    const quiet = (event) => { if (onField(event)) event.preventDefault(); };
    const listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['contextmenu', quiet]];
    for (const [type, listener] of listeners) addEventListener(type, listener);
    this._stopListening = () => listeners.forEach(([type, listener]) => removeEventListener(type, listener));
  }

  /** The view's middle at once, kept inside the world. */
  look(x, y) {
    Camera.centerOn(x, y);
  }

  // ---- the screens ----

  halt() {
    if (this._stopped) return;
    this._stopped = true;
    this.pause();
  }

  go() {
    this.hud.close(this.playKeys());
    if (!this._stopped) return;
    this._stopped = false;
    this.resume();
  }

  showTitle() {
    this.hud.run(false);
    if (BOT) {
      this.start();
      return;
    }
    const best = readBest();
    const go = el('div', 'hb-row');
    for (const wave of BEGINNINGS) {
      const button = el('button', 'hb-go', wave === 1 ? 'Hold it' : `From wave ${wave}<small>$${earnedBy(wave).toLocaleString('en-US')} to spend</small>`);
      button.addEventListener('click', () => this.start(wave));
      go.append(button);
    }
    const touch = matchMedia('(pointer: coarse)').matches;
    this.hud.open([
      el('h1', '', 'HOLD THE BARN'),
      el('p', '', `They are coming down the road, and they never stop.${best ? ` Your best: wave ${best}.` : ''}`),
      go,
      el('p', '', touch
        ? 'Tap a tower below, then its place by the road. Tap one that stands to upgrade it. Drag to look round, pinch to zoom.'
        : 'Towers: 1 to 8, then a click by the road. Click one that stands to upgrade it. Z, X and C throw fire and bombs. Drag or WASD to look round, the wheel zooms, N brings the next wave.'),
    ], { enter: () => this.start(), ' ': () => this.start() }, true);
  }

  showPause() {
    if (Siege.phase[0] !== PHASE.PLAYING || this._stopped) return;
    this.halt();
    const resume = el('button', '', 'Resume');
    resume.addEventListener('click', () => this.go());
    const quit = el('button', '', 'Give up the barn');
    quit.addEventListener('click', () => {
      this.go();
      this.again();
    });
    this.hud.open([el('h2', '', 'Paused'), resume, quit], { escape: () => this.go(), p: () => this.go(), enter: () => this.go() });
  }

  showEnd() {
    this._ended = true;
    const wave = Siege.wave[0];
    const best = Siege.first[0] === 1 ? Math.max(readBest(), wave) : readBest();
    if (Siege.first[0] === 1 && !BOT) writeBest(best);
    const table = el('div', 'hb-table', [
      ['Wave', wave], ['Cops down', Siege.kills.load().toLocaleString('en-US')], ['Towers', this.builder.towers.length], ['Best from the start', best ? `wave ${best}` : 'none yet'],
    ].map(([what, value]) => `<span>${what}</span><b>${value}</b>`).join(''));
    const again = el('button', 'hb-go', 'Again');
    again.addEventListener('click', () => this.again());
    this.hud.open([el('h2', '', 'They took the barn'), table, again], { enter: () => this.again() });
  }

  again() {
    this.reset();
    this.showTitle();
  }

  destroy() {
    this._stopListening?.();
    Camera.setFree(false);
    Time.scale = 1;
    this.hud?.destroy();
    this.hud = null;
    return super.destroy();
  }
}

function readBest() {
  try {
    return Number(localStorage.getItem(BEST_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeBest(wave) {
  try {
    localStorage.setItem(BEST_KEY, String(wave));
  } catch { /* a page that keeps nothing */ }
}
