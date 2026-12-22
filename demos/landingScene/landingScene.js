// landingScene.js – WeedJS's home page (index.html at the repo root, served by GitHub Pages): a tour of the engine in
// six chapters along one landscape, one screen wide each (chapters.js). The wheel, the arrow keys and the page's dots
// move between them, and the time of day follows the camera. The landscape is one shader (shaders/landscape.wgsl)
// over the ground's heights (terrain.js); one Box2D chain makes the ground solid.
//
// Chapter 0: "Web Engine for Enhanced Dynamics" in Box2D bricks (bricksTitle.js) on the hills. Chapter 1: a lake fed by
// a waterfall, LiquidFun water (water.js). Chapter 2: LiquidFun soft bodies a swipe cuts in two (jelly.js). Chapter 3:
// lanterns and crates on ropes and a rope bridge, cut by the same swipe, lit by ray-cast lights (ropes.js). Chapter 4:
// a night camp
// (camp.js). A click blows up the spot (fx.js: GPU particle fire, smoke and embers) and the nearest bodies burn in
// burningBoxesScene's fire.
//   ?backend=webgl   Pixi's WebGL backend (default WebGPU where the browser has it; the fire needs WebGPU)

import { fireAssets, fireLayer } from '../burningBoxesScene/fireLayer.js';
import { Brick, BrickState, FIRE_LAYER, KICK, MAX_BRICKS, TRAILS_LAYER, layoutWord } from './bricksTitle.js';
import { Camp, CampLight, CampLog, CampProp } from './camp.js';
import { CHAPTERS, ChapterTour } from './chapters.js';
import { fxAssets, fxExplosion, fxLayers } from './fx.js';
import { Blade, BladeState, JELLY_LAYER, jellyAssets, jellyLayer, pokeJellies, spawnJellies } from './jelly.js';
import { Beam, HungCrate, Lantern, Plank, RopeLink, RopeWorks } from './ropes.js';
import { Floater, Paddle, WATER_LAYER, WATER_RADIUS, Waterworks, waterAssets, waterLayer } from './water.js';
import {
  Ground,
  TERRAIN_STEP,
  TerrainMap,
  Wall,
  groundChain,
  groundChainPoints,
  terrainSamples,
  terrainSchema,
  writeHeights,
} from './terrain.js';

const { Scene, Layer, Mouse, Camera, Sun, LiquidFun, LAYER_KIND, BLEND_MODES } = WEED;

function param(name, fallback) {
  const search = globalThis.location?.search;
  const value = typeof search === 'string' ? new URLSearchParams(search).get(name) : null;
  return value == null || value === '' ? fallback : value;
}

// The page's values. Workers get the scene's config from the page, and what their ticks need from the spawns.
const BACKEND = param('backend', globalThis.navigator?.gpu ? 'webgpu' : 'webgl') === 'webgl' ? 'webgl' : 'webgpu';
/** One chapter is one screen. */
const VIEW_W = typeof globalThis.innerWidth === 'number' ? globalThis.innerWidth : 1920;
const VIEW_H = typeof globalThis.innerHeight === 'number' ? globalThis.innerHeight : 1080;
const WORLD_W = VIEW_W * CHAPTERS.length;
const WORLD_H = VIEW_H;
const LOGIC_WORKERS = 4; // they share the bricks' ticks

const LANDSCAPE = 'landscape';
/** The fire is a WebGPU compute layer: on WebGL the bricks blast without burning. */
const FIRE_ON = BACKEND === 'webgpu';
/** World px per fire cell; the lattice covers the whole world. */
const FIRE_CELL = 4;
/**
 * Bricks burning at once: a blast lights the nearest within BURN_BRICKS brick sizes (a few hundred), while the count stays
 * under this. The fire's stamp tests every cell against every body it packs, so the count is also its GPU cost.
 */
const MAX_BURNING = 448;
/** Bodies the fire packs a frame: a fast brick takes up to 9 (itself and 8 sweep samples along its motion). */
const FIRE_BODIES = MAX_BURNING * 9;
/** How long a brick burns (ms), and how far from the blast (in brick sizes, the same count on any screen) it lights them. */
const BURN_MS = [6000, 10000];
const BURN_BRICKS = 18;
/**
 * The blast's flames (fx.js) fly past its reach and fall on the letters around it: every brick within SCORCH_REACH times
 * the reach chars too, SCORCH dark out to half of it and lighter beyond, and takes its color back as a burnt one does.
 */
const SCORCH_REACH = 2.2;
const SCORCH = 0.75;
/** The chapters the scene acts in. */
const HERO = 0;
const FLUIDS = 1;
const SOFT = 2;
const ROPES = 3;
const CAMP = 4;

/** The fragment's file for this backend, next to this scene. */
const shaderUrl = (name) => new URL(`./shaders/${name}`, import.meta.url).href;

/** burningBoxesScene's fire, its smoke paled (soot does not show on a dark sky) and its flames shorter. */
function landingFire() {
  const layer = fireLayer({
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    cellSize: FIRE_CELL,
    lfRadius: 6,
    maxBodies: FIRE_BODIES,
    maxParticles: 64, // no LiquidFun in it: only burning bodies feed it
  });
  const u = layer.shader.uniforms;
  u.uSmokeLift.value = 0.75;
  u.uSmokeDens.value = 1;
  // Small bodies: shorter, livelier flames than burningBoxesScene's crates.
  u.uRise.value = -600;
  u.uFireCool.value = 3;
  u.uFireNoise.value = 0.35;
  u.uSwirlForce.value = 0.85;
  // A faint ember over a burning brick: the brick itself chars dark under it (bricksTitle.js).
  u.uEmberAlpha.value = 0.3;
  return layer;
}

export class LandingScene extends Scene {
  static config = {
    worldWidth: WORLD_W,
    worldHeight: WORLD_H,
    seed: 7,
    // A blast of the whole word kicks every brick: two commands each.
    physics: {
      // Fast clicks loose the whole word: in a second or two 11,000 bricks pile on the ground in up to 108,000
      // contacts, and in that surge Box2D's memory peaks at 188 to 196 MB with the engine's block (live: 128 MB;
      // 20 clicks a second, 1920x1000 and 900x1300, 2026-12-22). The default 128 MB ran out and physics stopped.
      // The peak (less the 27 MB block) and a quarter more, rounded up.
      wasmMemoryMB: 256,
      commandRingCapacity: 32768,
      maxChainPoints: groundChainPoints(WORLD_W) + 64,
      maxJoints: 1024, // the ropes and the bridge, twice over while a rebuild waits for the old ones to go
      // No world gravity: the title's bricks float at their places. Water falls by setRadialGravity (water.js).
      liquidFun: { enabled: true, radius: WATER_RADIUS, maxCount: 16000, subSteps: 2 },
    },
    spatial: { numberOfSpatialWorkers: 0, maxNeighbors: 0 },
    logic: { numberOfLogicWorkers: LOGIC_WORKERS },
    particle: { maxParticlesPerThread: 0, decals: false },
    // A side view: its lights (the lanterns, the campfire) pool on the backdrop, seen face on (a floor of 1, not sin(0)).
    // The ambient follows the camera (chapters.js): 1 leaves the picture as drawn, lower lets the lights show.
    // The sun is only that ambient (Sun.intensity, written every frame): nothing casts its shadows.
    camera: { pitch: 0, floorScaleY: 1 },
    lighting: {
      enabled: true,
      // Walls: the planks, the hung crates and the beam (ropes.js: shadowCaster.setWall) stop the lights.
      walls: true,
      shadows: false,
      baseAmbient: 0,
      maxPolygonVertices: 4096,
      resolution: 0.5,
      sun: { enabled: true, intensity: 1 },
    },
    renderer: { backend: BACKEND },
    layers: {
      // Sky, sun and moon, stars, clouds, mountains and the ground, behind everything.
      [LANDSCAPE]: {
        zIndex: 0,
        shader: {
          fragment: { webgpu: shaderUrl('landscape.wgsl'), webgl: shaderUrl('landscape.frag') },
          worldRect: { width: WORLD_W, height: WORLD_H },
          textures: [{ name: 'heights', format: 'rgba8unorm', size: { width: terrainSamples(WORLD_W), height: 1 } }],
          uniforms: {
            uDay: { value: CHAPTERS[0].day, type: 'f32' },
            uTerrain: { value: [TERRAIN_STEP, terrainSamples(WORLD_W), WORLD_W, WORLD_H], type: 'vec4<f32>' },
          },
        },
      },
      [TRAILS_LAYER]: {
        kind: LAYER_KIND.PARTICLES,
        zIndex: 2.8,
        maxParticlesPerThread: 32768, // of each logic worker's bricks
        blendMode: BLEND_MODES.ADD,
      },
      [WATER_LAYER]: waterLayer(),
      [JELLY_LAYER]: jellyLayer(WATER_RADIUS),
      ...fxLayers(),
      ...(FIRE_ON ? { [FIRE_LAYER]: landingFire() } : {}),
    },
  };

  static assets = {
    textures: {
      ...fxAssets.textures,
      campCrate: '/demos/img/box_100_100.png',
      campBarrel: '/demos/img/barrel1.png',
    },
    shaders: { ...fireAssets.shaders, ...waterAssets.shaders, ...jellyAssets.shaders },
  };

  static entities = [
    [Brick, MAX_BRICKS],
    [Ground, 1],
    [Wall, 3],
    [CampProp, 16],
    [CampLog, 4],
    [Floater, 16],
    [Paddle, 1],
    [Blade, 1],
    [RopeLink, 320],
    [Plank, 48],
    [Lantern, 8],
    [HungCrate, 6],
    [Beam, 16],
    [CampLight, 1],
  ];

  static sharedResources = [[TerrainMap, terrainSchema(WORLD_W)]];

  create() {
    Camera.setZoom(1); // the view: the chapter tour's follow (chapters.js) puts it on the first chapter
    writeHeights(WORLD_W, VIEW_W, VIEW_H);
    this.landscape = Layer.get(LANDSCAPE);
    this.landscape.updateTexture('heights', TerrainMap.heights);
    this.word = layoutWord(VIEW_W, VIEW_H);
    this.unit = Math.min(VIEW_W, VIEW_H) / 1000; // sizes that follow the screen
    this.tour = new ChapterTour(VIEW_W, VIEW_H);
    this.pressX = 0; // where the pointer went down, canvas px: a tap or a swipe
    this.pressY = 0;
    this.camp = new Camp(CAMP * VIEW_W, VIEW_W, VIEW_H, this.unit);
    this.water = new Waterworks(FLUIDS * VIEW_W, VIEW_W, VIEW_H, this.unit);
    this.waterLayer = Layer.get(WATER_LAYER);
    this.ropes = new RopeWorks(ROPES * VIEW_W, VIEW_W, VIEW_H, this.unit);
    this.buildHud();
  }

  createNewGame() {
    Ground.spawn({ x: 0, y: 0, chain: groundChain(WORLD_W, VIEW_W, VIEW_H) });
    const t = 200; // wall thickness, outside the world
    Wall.spawn({ x: -t / 2, y: WORLD_H / 2, width: t, height: WORLD_H * 3 });
    Wall.spawn({ x: WORLD_W + t / 2, y: WORLD_H / 2, width: t, height: WORLD_H * 3 });
    Wall.spawn({ x: WORLD_W / 2, y: -t / 2 - WORLD_H, width: WORLD_W + 2 * t, height: t });
    // The bricks start scattered over the first chapter and fly into the words.
    const { size, bricks } = this.word;
    for (const b of bricks) {
      Brick.spawn({
        x: Math.random() * VIEW_W,
        y: Math.random() * VIEW_H * 0.7,
        homeX: b.x,
        homeY: b.y,
        size,
        color: b.color,
      });
    }
    this.camp.spawn();
    this.water.spawn(WORLD_W);
    spawnJellies(SOFT * VIEW_W, VIEW_W, VIEW_H, this.unit);
    this.ropes.spawn();
    // The blade cuts in the soft bodies' and the ropes' chapters.
    const diameter = WATER_RADIUS * 2;
    this.blade = Blade.spawn({
      x0: SOFT * VIEW_W,
      x1: (ROPES + 1) * VIEW_W,
      particleMass: diameter * diameter, // LiquidFun density 1
      forceProcessOnLogicWorker: 0,
    });
  }

  update(dtRatio, deltaTimeMs) {
    this.tour.update(deltaTimeMs);
    const day = this.tour.day();
    Sun.intensity = this.tour.ambient();
    this.landscape.setUniform('uDay', day);
    this.waterLayer.setUniform('uDay', day);
    if (Mouse.isButton0Pressed) {
      this.pressX = Mouse.canvasXAt(0);
      this.pressY = Mouse.canvasYAt(0);
    }
    // A tap (a press and release in place) pokes the jellies; a swipe is the blade's (jelly.js).
    if (Mouse.isButton0Released && this.tour.index === SOFT) {
      const mx = Mouse.canvasXAt(0) - this.pressX;
      const my = Mouse.canvasYAt(0) - this.pressY;
      if (mx * mx + my * my < 64) pokeJellies(Mouse.x, Mouse.y, 160 * Math.max(0.7, this.unit));
    }
    if (Mouse.isButton0Pressed) {
      if (this.tour.index === HERO) this.blast(Mouse.x, Mouse.y);
      else if (this.tour.index === FLUIDS) this.water.click(Mouse.x, Mouse.y);
      else if (this.tour.index === CAMP) this.camp.blast(Mouse.x, Mouse.y);
    }
    this.camp.update(deltaTimeMs, this.near(CAMP));
    this.water.update(deltaTimeMs, this.near(FLUIDS));
    if (this.blade) this.ropes.update(deltaTimeMs, BladeState.cuts[this.blade.index]);
  }

  /** Whether chapter i is on screen or next to it. */
  near(i) {
    return Math.abs(Camera.centerX - (i + 0.5) * VIEW_W) < VIEW_W * 1.2;
  }

  /**
   * An explosion at (x, y) (fx.js). The bricks within reach fly off (the page writes their kick, their own ticks apply
   * it), the nearest ones catch fire, and the flames char every brick in and around the reach.
   */
  blast(x, y) {
    const reach = 150 * this.unit + 40;
    const lit = this.word.size * BURN_BRICKS;
    const scorchReach = reach * SCORCH_REACH;
    const list = Brick.getAllActive();
    let burning = 0;
    if (FIRE_ON) for (let k = 0; k < list.length; k++) if (BrickState.burn[list[k]] > 0) burning++;
    for (let k = 0; k < list.length; k++) {
      const i = list[k];
      const brick = Brick.get(i);
      const dx = brick.x - x;
      const dy = brick.y - y;
      const d2 = dx * dx + dy * dy;
      if (d2 > scorchReach * scorchReach) continue;
      const d = Math.sqrt(d2) || 1;
      const scorch = SCORCH * Math.min(1, 2 * (1 - d / scorchReach));
      if (scorch > BrickState.char[i]) BrickState.char[i] = scorch;
      if (d > reach) continue;
      const f = 1 - d / reach;
      const speed = (450 + 2300 * f) * Math.max(0.6, this.unit);
      const angle = Math.atan2(dy, dx) + (Math.random() - 0.5) * 0.7;
      BrickState.kickX[i] = Math.cos(angle) * speed;
      BrickState.kickY[i] = Math.sin(angle) * speed - 500 * this.unit;
      BrickState.spin[i] = (Math.random() - 0.5) * 50 * f;
      BrickState.timer[i] = 2300 + Math.random() * 1000 + 600 * f;
      // A brick already burning burns longer; a new one only while fewer than MAX_BURNING burn.
      const alreadyBurning = BrickState.burn[i] > 0;
      if (FIRE_ON && d < lit && (alreadyBurning || burning < MAX_BURNING)) {
        if (!alreadyBurning) burning++;
        BrickState.burn[i] = BURN_MS[0] + Math.random() * (BURN_MS[1] - BURN_MS[0]);
      }
      BrickState.mode[i] = KICK;
    }
    fxExplosion(x, y, Math.max(0.6, this.unit));
    Camera.shake(7 * Math.max(0.6, this.unit), 300);
  }

  async destroy() {
    clearInterval(this.hudTimer);
    this.tour?.destroy();
    await super.destroy();
  }

  /**
   * Live numbers: the HUD (entities, fluid particles, threads, fps) and the hood card's thread bars, each worker's
   * ms of work per frame (readWorkerStepMs) against a 60 fps frame.
   */
  buildHud() {
    const hud = document.getElementById('weed-hud');
    const bars = document.getElementById('weed-threads');
    const w = this.workers;
    const logicN = w.logicWorkers.length;
    const physicsN = w.physics ? this.config.physics.numberOfPhysicsWorkers : 0;
    const threads =
      1 + logicN + w.spatialWorkers.length + w.preRenderWorkers.length + (w.misc ? 1 : 0) + (w.renderer ? 1 : 0) +
      physicsN;
    const fmt = (n) => n.toLocaleString('en-US');
    // [label, key in readWorkerStepMs, workers it sums]
    const rows = [
      ['main thread', 'main', 1],
      [`logic ×${logicN}`, 'logic', logicN],
      [`physics ×${physicsN}`, 'physics', 1],
      ['misc', 'misc', 1],
      ['pre-render', 'preRender', 1],
      ['renderer', 'renderer', 1],
    ];
    const fills = [];
    const values = [];
    if (bars) {
      bars.textContent = '';
      for (const [label] of rows) {
        const name = document.createElement('span');
        name.textContent = label;
        const bar = document.createElement('span');
        bar.className = 'bar';
        const fill = document.createElement('i');
        bar.append(fill);
        const ms = document.createElement('span');
        ms.className = 'ms';
        bars.append(name, bar, ms);
        fills.push(fill);
        values.push(ms);
      }
    }
    this.hudTimer = setInterval(() => {
      if (hud) {
        const views = LiquidFun.getViews();
        const fluid = views && views.count ? views.count[0] : 0;
        hud.innerHTML =
          `<b>${fmt(this.countActiveTransforms())}</b> entities · <b>${fmt(fluid)}</b> fluid particles<br>` +
          `<b>${threads}</b> threads · <b>${Math.round(this.mainFPS || 0)}</b> fps`;
      }
      if (bars && document.body.dataset.chapter === 'hood') {
        const step = this.readWorkerStepMs();
        for (let k = 0; k < rows.length; k++) {
          const [, key, n] = rows[k];
          const ms = (step[key] || 0) / Math.max(1, n); // a worker's average
          fills[k].style.width = `${Math.min(100, (ms / 16.7) * 100).toFixed(1)}%`;
          values[k].textContent = `${ms.toFixed(2)} ms`;
        }
      }
    }, 250);
  }
}
