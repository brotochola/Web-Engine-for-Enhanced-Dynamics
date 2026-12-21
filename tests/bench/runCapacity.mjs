#!/usr/bin/env node
/**
 * Capacity: how many entities a scene holds at 60 fps with every worker's frame tail inside the vsync budget.
 *
 * A change used to be judged by one worker's mean STEP_MS in one scene. What the engine is for is "the most entities
 * on the web at 60 fps, smooth": so for a scene with a load knob, this ramps the knob and finds the largest load where,
 * over a measured window after warm-up,
 *   - the page presents ≥ 59 fps (main thread, exact frames over the window) and the renderer draws ≥ 59 frames a
 *     second (its exact frames: in a GPU-bound scene main can read 60 while far fewer are drawn), and
 *   - every worker's own work a frame (frameTotals: STEP_MS − WAIT_MS, every frame of the window) has p99 ≤ 16.7 ms
 *     (`--tail p95` judges p95 instead; both are always reported).
 * The frame's critical path is read as the max over workers (the slowest worker sets the frame), and the worker that
 * breaks the rule at the first load above the capacity is the limiting one.
 *
 * The search (searchCapacity): grow (or shrink) the knob geometrically from `start` until a pass and a fail bracket
 * the edge, bisect in log space to `--resolution` (5 %), then run the edge again (`--confirm`, once): the capacity is
 * the largest load that passed every run it had, at least two. An edge that fails its retest is noise: the search
 * resumes below it. A run that errors counts as a fail.
 *
 * Each run is one runIntegratedWorkerBenchmark (headed, --src, detailed stats off, warm-up 9 s, window 10 s by
 * default) and its JSON; a scene's search is about 6 to 9 runs, 4 to 6 minutes. Run it through the bench lock.
 *
 *   node tests/bench/runCapacity.mjs --scene predator
 *   node tests/bench/runCapacity.mjs --scene bunnyMark --rev main [--pool capacity] [--tail p95]
 *   node tests/bench/runCapacity.mjs --scene boids --start 60000 --growth 1.15 --json D:\out\boids.json
 *   node tests/bench/runCapacity.mjs --scene-path /tests/bench/stressScenes/x.js --scene-export X --knob n \
 *       --min 1000 --max 500000 [--step 1000] [--query "a=1&b=2"]
 *   node tests/bench/runCapacity.mjs --list
 *
 * The GPU and the backend (the four cells of a map's row; on the owner's PC the installed Chrome draws on the GTX 1650
 * and Playwright's Chromium on the Radeon iGPU):
 *   node tests/bench/runCapacity.mjs --scene bunnyMark                                   GTX, WebGL
 *   node tests/bench/runCapacity.mjs --scene bunnyMark --backend webgpu                  GTX, WebGPU
 *   node tests/bench/runCapacity.mjs --scene bunnyMark --channel chromium                Radeon, WebGL
 *   node tests/bench/runCapacity.mjs --scene bunnyMark --channel chromium --backend webgpu   Radeon, WebGPU
 *
 * Options: --rev <rev> measures that revision whole (its src, scenes and runner) in a worktree of its own
 * (revWorktree.mjs; --pool <name> reuses ../weed-ab/pool-<name> instead of making and removing one); without it, this
 * tree. --channel chrome|chromium: the browser every run starts (the runner's default: chrome, the installed one).
 * --backend webgl|webgpu: every run's query gets the scene's own ?backend= (where it has one) and the bench page's
 * ?rendererBackend= (renderer.backend in any scene); without it, the scene's own. The summary names the GPU the runs
 * drew on (the bench page's metadata.gpu: scene.gpu), the backend and the browser, and says so when the runs did not
 * all draw on the same one. --warmup-ms, --duration-ms; --budget-ms (16.7), --fps-min (59), --tail p99|p95; --start,
 * --min, --max, --step, --growth (2), --resolution (0.05), --confirm (1), --max-trials (16); --json <file> (default
 * tests/results/capacity-runs/<stamp>/<scene>.json, beside each run's own JSON; raw results are not kept).
 * On Windows each run also samples the processor's clock and the hottest thermal zone (cpuClock.mjs): its line and its
 * trial say "clock 55 % of base (low 48), 97 °C, THROTTLED" when heat or power held the run under 70 % of base, and the
 * summary warns; --no-cpu-clock leaves the sampler off.
 * scripts/nightlyCapacity.mjs runs the reference set and keeps one line a scene in a history file.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { MAX_ENTITIES_U32 } from '../../src/util/entityIdWidth.js';
import * as frameTotals from '../../src/util/frameTotals.js';
import { formatHistMs } from './frameTotalsWindow.mjs';

// N-320: "≥127.9" at the histogram's ceiling; an A/B side whose src/ predates it prints plain numbers.
const HIST_CEILING_MS = frameTotals.HIST_CEILING_MS ?? Infinity;
import { describeCpuClock, startCpuClock, summarizeCpuClock } from './cpuClock.mjs';
import { repoRoot, runIntegratedWithRetry } from './measureLib.mjs';
import { isCli, parseArgs } from './microbenchHelpers.mjs';

/** The vsync budget at 60 Hz, the presented-frame floor and the tail the search judges. */
export const DEFAULT_RULE = Object.freeze({ budgetMs: 16.7, fpsMin: 59, tail: 'p99' });
export const DEFAULT_WARMUP_MS = 9000;
export const DEFAULT_DURATION_MS = 10000;

/** The catalog's entries, each with its key and, unless it says otherwise, no fixed query and a load counted in the
 * knob's own units. */
function catalog(entries) {
  const out = {};
  for (const [key, def] of Object.entries(entries)) out[key] = { key, query: '', entities: (n) => n, ...def };
  return Object.freeze(out);
}

const PREDATOR = { path: '/demos/predatorScene/predatorScene.js', exportName: 'PredatorScene' };
/** Predator's civilians and soldiers at a crowd (predatorScene.js: 10 000 and 6 000 a unit). */
const predatorCrowd = (crowd) => Math.round(10000 * crowd) + Math.round(6000 * crowd);
const BUNNY_ROAM = {
  path: '/tests/bench/stressScenes/bunnyMarkRoamStressScene.js',
  exportName: 'BunnyMarkRoamStressScene',
};
const BIG_WORLD = {
  path: '/tests/bench/stressScenes/bigWorldCullStressScene.js',
  exportName: 'BigWorldCullStressScene',
};
const LAMP_SHADOW = { path: '/tests/bench/stressScenes/lampShadowStressScene.js', exportName: 'LampShadowStressScene' };
const BARRIO = { path: '/demos/buenosAiresScene/buenosAiresScene.js', exportName: 'BuenosAiresScene' };
/** The barrio's own entities besides its people: houses, trees, the objects that stop a car, traffic lights, fountains
 * and cars (its package's meta.js, nEntidades). */
const BARRIO_ENTITIES = 15167;
/**
 * The barrio's fixed regime: the clock stopped (a running one lights the lamps in the middle of a window; the engine
 * draws the sun's map every frame either way, R-2757) and the camera drifting 40 px a second, as one following a
 * player, so the floor is painted every frame.
 */
const BARRIO_DAY = 'dayMinutes=0&hour=17.5&pan=40';
const BARRIO_NIGHT = 'dayMinutes=0&hour=22&pan=40';

/**
 * The reference scenes and their load knobs. `entities(load)` is the population the knob spawns (the count the
 * capacity is quoted in); `query` is the fixed part of the page query; `start` is a cold search's first load.
 */
export const CAPACITY_SCENES = catalog({
  predator: {
    label: 'Predator',
    covers: 'physics (Box2D), spatial, logic: gameplay',
    ...PREDATOR,
    knob: 'crowd',
    // The scene's crowd cap (PREDATOR_CROWD_MAX, predatorScene.js): crowd 5, 97 633 entities, 32-bit ids from crowd 3
    // (E-546); the camera pinned as the Predator sittings pin it.
    min: 0.25, max: 5, start: 1.5, step: 0.05,
    query: 'zoom=0.216',
    entities: predatorCrowd,
    entitiesNote: 'civilians and soldiers',
  },
  predatorNight: {
    label: 'Predator by night (light3d)',
    covers: 'physics, spatial, logic, pre-render lamps',
    ...PREDATOR,
    knob: 'crowd',
    min: 0.25, max: 5, start: 1.5, step: 0.05,
    query: 'zoom=0.216&light3d=1&hour=22',
    entities: predatorCrowd,
    entitiesNote: 'civilians and soldiers',
  },
  boids: {
    label: 'Boids',
    covers: 'spatial (2 workers), logic (4 workers)',
    path: '/demos/boidsScene/boidsScene.js',
    exportName: 'BoidsScene',
    knob: 'boids',
    // N-253: physics scenes take up to 1 048 575 entities (Box2D's tables sized from the scene), and `?boids=` past
    // 65 000 grows the scene's pool and Box2D's memory; 65 000 held 60 fps with every p99 under 12.4 ms on 2026-11-16.
    min: 5000, max: 400000, start: 40000, step: 1000,
    entitiesNote: 'boids',
  },
  bunnyMark: {
    label: 'BunnyMark',
    covers: 'render (pre-render, Pixi, GPU), logic',
    path: '/demos/bunnyMarkScene/bunnyMarkScene.js',
    exportName: 'BunnyMarkScene',
    knob: 'bunnies',
    // The engine's ceiling is 1 048 575 entities (32-bit ids, src/util/entityIdWidth.js MAX_ENTITIES_U32; 500 000 until
    // DX-ENT1M), and the spawner is one of them. 499 999 held (R-1240), so the search starts at 500 000.
    min: 10000, max: MAX_ENTITIES_U32 - 1, start: 500000, step: 5000,
    entitiesNote: 'bunnies',
  },
  keyedPack: {
    label: 'Keyed pack stress',
    covers: "Pixi's keyed pack, logic",
    path: '/tests/bench/stressScenes/keyedPackStressScene.js',
    exportName: 'KeyedPackStressScene',
    knob: 'n',
    // The scene's cap, 1 048 573 (the engine's 1 048 575 less two entities a mix can add: DX-ENT1M).
    min: 10000, max: 1048573, start: 150000, step: 5000,
    entitiesNote: 'sprites',
  },

  // BACKLOG_END_PLAN.md's map of edges (stage 1.1), in its table's order. The starts come from the plan's edge table,
  // R-2906 and the scenes' defaults: cold searches, which the stage-1 sittings move to the edges they find. A max is
  // the scene's own cap where it has one (past it the scene would run its cap).
  bunnyMarkRoam: {
    label: 'BunnyMark roaming',
    covers: 'render (pre-render cull, Pixi, GPU), logic: a moving camera over a world several views large',
    ...BUNNY_ROAM,
    knob: 'bunnies',
    // The view covers a quarter of the world (?view=, default 0.25) and pans a view a second (?panSpeed=): pre-render's
    // VISIBLE_ENTITIES, the load key, is about bunnies x view x 1.44. The scene's cap is 1 048 574 bunnies; a camera
    // driver is the one more entity.
    min: 10000, max: MAX_ENTITIES_U32 - 1, start: 500000, step: 5000,
    query: 'ySort=0',
    entities: (n) => n + 1,
    entitiesNote: 'bunnies and the camera driver',
  },
  bunnyMarkRoamSorted: {
    label: 'BunnyMark roaming, sorted by Y',
    covers: 'render (pre-render cull and Y sort, Pixi, GPU), logic: the draw order changes every frame',
    ...BUNNY_ROAM,
    knob: 'bunnies',
    min: 10000, max: MAX_ENTITIES_U32 - 1, start: 300000, step: 5000,
    query: 'ySort=1',
    entities: (n) => n + 1,
    entitiesNote: 'bunnies and the camera driver',
  },
  bigWorldCull: {
    label: 'Big-world cull',
    covers: "pre-render's linear cull over every sprite of a world 20 views large",
    ...BIG_WORLD,
    knob: 'sprites',
    // 500 000 sprites, 2.5 % in view: pre-render 4.2 ms (E-127). The props are the scene's only entities.
    min: 50000, max: MAX_ENTITIES_U32, start: 500000, step: 5000,
    query: 'view=0.05',
    entitiesNote: 'sprites (5 % in view)',
  },
  bigWorldCullStatic: {
    label: 'Big-world cull, static props',
    covers: "pre-render's cull by the cells in view (static isStatic)",
    ...BIG_WORLD,
    knob: 'sprites',
    // The same 500 000 with static=1: pre-render 1.35 ms (E-127).
    min: 50000, max: MAX_ENTITIES_U32, start: 800000, step: 5000,
    query: 'view=0.05&static=1',
    entitiesNote: 'static sprites (5 % in view)',
  },
  animatedSprite: {
    label: 'Animated sprites',
    covers: "pre-render's persist path with a frame change a sprite, Pixi",
    path: '/tests/bench/stressScenes/animatedSpriteStressScene.js',
    exportName: 'AnimatedSpriteStressScene',
    knob: 'sprites',
    // 100 000: pre-render 4.6 ms.
    min: 10000, max: 500000, start: 250000, step: 5000,
    entitiesNote: 'animated sprites',
  },
  painterSort: {
    label: 'Y-sort painter, still sprites',
    covers: "pre-render's Y sort (reinsert) of still sprites, Pixi drawing every row",
    path: '/tests/bench/stressScenes/painterSortStressScene.js',
    exportName: 'PainterSortStressScene',
    knob: 'sprites',
    // The default is 300 000; skipCull keeps every sprite in the queue. The sprites are the scene's only entities.
    min: 50000, max: MAX_ENTITIES_U32, start: 300000, step: 5000,
    entitiesNote: 'sprites',
  },
  painterMove: {
    label: 'Y-sort painter, moving sprites',
    covers: "pre-render's Y sort (reinsert) as one sprite in ten crosses a neighbour, Pixi, logic0's ticks",
    path: '/tests/bench/stressScenes/painterMoveStressScene.js',
    exportName: 'PainterMoveReinsertScene',
    knob: 'sprites',
    // The module's only scene (the sweep's too); the default is 300 000, every sprite ticked.
    min: 50000, max: MAX_ENTITIES_U32, start: 300000, step: 5000,
    entitiesNote: 'sprites (a tenth moving)',
  },
  lpcCrowd: {
    label: 'LPC crowd, 8 characters',
    covers: 'characters of layers: pre-render, Pixi (keyed frames), GPU',
    path: '/tests/bench/stressScenes/lpcCrowdScene.js',
    exportName: 'LpcCrowdScene',
    knob: 'characters',
    min: 500, max: 400000, start: 20000, step: 500,
    query: 'variety=8',
    entitiesNote: 'characters',
  },
  neighborAggregates: {
    label: 'Neighbour aggregates',
    covers: 'spatial: neighbour lists and their aggregates (about 78 neighbours each)',
    path: '/tests/bench/stressScenes/neighborAggregatesStressScene.js',
    exportName: 'NeighborAggregatesStressScene',
    knob: 'entities',
    // 8 000 (the default): spatial 3.8 to 4.9 ms on GitHub's machines.
    min: 1000, max: 500000, start: 16000, step: 500,
    entitiesNote: 'flockers',
  },
  stationarySpatialWide: {
    label: 'Stationary spatial, wide',
    covers: "spatial's 32-bit publish and gather (two workers)",
    path: '/tests/bench/stressScenes/stationarySpatialWideScene.js',
    exportName: 'StationarySpatialWideScene',
    knob: 'entities',
    // 145 000: spatial 4.5 to 7.4 ms.
    min: 10000, max: MAX_ENTITIES_U32, start: 200000, step: 5000,
    entitiesNote: 'entities',
  },
  freeBodies: {
    label: 'Free bodies',
    covers: "physics: bodies that all move and never touch (the step's integration, exports, published pose)",
    path: '/tests/bench/stressScenes/freeBodiesStressScene.js',
    exportName: 'FreeBodiesStressScene',
    knob: 'bodies',
    // The pool is 1.6 times the bodies, inside the engine's 1 048 575 entities; 40 000: physics 5.5 ms.
    min: 5000, max: 600000, start: 100000, step: 1000,
    entitiesNote: 'bodies',
  },
  ballsHeavy: {
    label: 'Balls, heavy',
    covers: 'physics: balls falling into a pile (contacts), the view holding about the default 12 000',
    path: '/tests/bench/stressScenes/ballsHeavyStressScene.js',
    exportName: 'BallsHeavyStressScene',
    knob: 'balls',
    // The world widens past 12 000 (the default), with the pool, Box2D's command ring and its memory.
    min: 2000, max: 40000, start: 16000, step: 500,
    entitiesNote: 'balls',
  },
  liquidFun: {
    label: 'LiquidFun',
    covers: "physics: LiquidFun's particle step",
    path: '/tests/bench/stressScenes/liquidFunStressScene.js',
    exportName: 'LiquidFunStressScene',
    knob: 'water',
    // The water block's height and LiquidFun's maxCount times the knob: 1 runs physics 5.5 ms, 1.5 7.3 ms.
    min: 0.25, max: 8, start: 2.5, step: 0.05,
    // About 10 200 water particles a unit of the knob, and about 2 500 that do not grow with it.
    entities: (w) => Math.round(10200 * w) + 2500,
    entitiesNote: 'particles (about)',
  },
  spawnStorm: {
    label: 'Spawn storm',
    covers: "logic0's spawns, despawns and active lists, physics' body sync, the spatial grid",
    path: '/tests/bench/stressScenes/spawnStormScene.js',
    exportName: 'SpawnStormScene',
    knob: 'storm',
    // The scene's cap is 40 000 a tick (the pool, the rows, the grid's cells and Box2D's memory grow with it); the
    // default is 1 800, one logic worker.
    min: 500, max: 40000, start: 6000, step: 100,
    entitiesNote: 'entities despawned and spawned a tick',
  },
  bulletStorm: {
    label: 'Bullet storm',
    covers: "misc: the bullets' flight and hits; three logic workers' shots",
    path: '/tests/bench/stressScenes/bulletStormScene.js',
    // The three-logic-worker variant, the one the sweeps run (BulletStormScene1W is the other).
    exportName: 'BulletStormScene3W',
    knob: 'bullets',
    // bullet.maxBullets, the bullets alive (the shooters keep the pool full; the shots a tick grow with it). The
    // default is 8 192; load key ACTIVE_BULLETS. 150 000 held 60 with misc's p99 at 15.2 ms (GTX, WebGL, 2026-12-17):
    // the scene has no cap and the engine's bullets ring holds 4 million, so the max leaves the edge room.
    min: 2048, max: 600000, start: 150000, step: 1024,
    entitiesNote: 'bullets alive',
  },
  nav: {
    label: 'Navigation',
    covers: 'navigation (flowfields, paths), logic',
    path: '/tests/bench/stressScenes/navStressScene.js',
    exportName: 'NavStressScene',
    knob: 'agents',
    // 6 144 agents: logic 3.0 ms.
    min: 256, max: 200000, start: 16000, step: 256,
    entitiesNote: 'agents',
  },
  tilemap: {
    label: 'Tilemap queries',
    covers: "logic0's getTileId (16 500 a querier a tick) on today's 64 x 64 map",
    path: '/tests/bench/stressScenes/tilemapStressScene.js',
    exportName: 'TilemapStressScene',
    knob: 'queriers',
    // The default is 64 (1 056 000 queries a tick).
    min: 8, max: 1024, start: 256, step: 8,
    entitiesNote: 'queriers (16 500 queries a tick each)',
  },
  tilemapMap: {
    label: "Tilemap queries, the map's size",
    covers: "logic0's getTileId as the map outgrows the caches (64 queriers)",
    path: '/tests/bench/stressScenes/tilemapStressScene.js',
    exportName: 'TilemapStressScene',
    knob: 'mapTiles',
    // The map's side in tiles, at most 4 096 (64 MB). The load a tick stays 64 queriers' 1 056 000 queries: a search
    // that holds the max says the cache misses alone do not reach the budget.
    min: 64, max: 4096, start: 1024, step: 64,
    entitiesNote: 'tiles a side',
  },
  particleEmit: {
    label: 'Particle emits',
    covers: "the particle worker's emit path (Predator's shots), Pixi",
    path: '/tests/bench/stressScenes/particleEmitStressScene.js',
    exportName: 'ParticleEmitStressScene',
    knob: 'shots',
    // 1 100 shots a tick: about 47 000 particles alive. The pool grows with the knob (64 particles a shot past 65 535):
    // 1 500, the old pool's fill, held 60 with the renderer's p99 at 3.0 ms (GTX, WebGL, 2026-12-17).
    min: 25, max: 40000, start: 1500, step: 25,
    entitiesNote: "shots a tick (Predator's: 2 muzzle sprites and 10 to 19 sparks each)",
  },
  gpuParticles: {
    label: 'GPU particles',
    covers: 'GPU particle layers (smoke, fire) sorted with the entities: renderer, GPU',
    path: '/tests/bench/stressScenes/gpuParticlesStressScene.js',
    exportName: 'GpuParticlesStressScene',
    knob: 'count',
    // Six columns a second of `count` smoke particles living about 3 s (and a quarter as many fire): about 18 alive a
    // unit of the knob, against the smoke layer's 120 000 a thread. The default is 400.
    min: 100, max: 6000, start: 2000, step: 50,
    query: 'columns=6',
    entities: (n) => n * 6,
    entitiesNote: 'smoke particles started a second',
  },
  decalStamp: {
    label: 'Decal stamps',
    covers: "logic0's stamps, the renderer's decal pages (premultiply and upload at resolution 1)",
    path: '/tests/bench/stressScenes/decalStampStressScene.js',
    exportName: 'DecalStampStressScene',
    // The stamps a tick cannot carry the search: the engine's stamp ring is fixed at 8 192 records (src/core/decal.js,
    // STAMP_RING_DEFAULT_CAPACITY, no config key), the stamps past what it holds between two of the renderer's drains are
    // dropped, and 8 192 a tick held 60 with the renderer's p99 at 4.7 ms (GTX, WebGL, 2026-12-17). So the stamps stay
    // at the ring's 8 192 and the knob is decalsResolution, the tile pixels a world unit: each stamp's pixels grow with
    // its square. The decal pages' 128 MB (decalsMaxMegabytes) hold the 1 920 x 1 080 world's tiles up to about 3.4.
    knob: 'resolution',
    min: 0.25, max: 3.4, start: 1, step: 0.05,
    query: 'stamps=8192',
    entities: () => 8192,
    entitiesNote: 'stamps a tick (the ring\'s 8 192), at this many tile pixels a world unit',
  },
  predatorHeavy: {
    label: 'Heavy Predator by night',
    covers: 'physics, spatial, logic, pre-render, lighting, renderer: 96 lights with shadows at full resolution',
    ...PREDATOR,
    knob: 'crowd',
    // R-2906's heavy light query: crowd 2 draws 60 on the GTX with no worker at its limit (spatial 4.8 ms), 37 on the
    // Radeon. The camera is the scene's own (no pinned zoom), as R-2906 ran it.
    min: 0.25, max: 5, start: 2.5, step: 0.05,
    query: 'light3d=1&hour=22&lightingRes=1&shadowRes=1&shadowLights=96&shadowsPerLight=1024&lightInterval=1',
    entities: predatorCrowd,
    entitiesNote: 'civilians and soldiers',
  },
  predatorShadows: {
    label: 'Predator, shadows a light',
    covers: "the shadow stamps and their maps (pre-render, lighting, renderer, GPU): the owner's ask (stage 3.2)",
    ...PREDATOR,
    knob: 'shadowsPerLight',
    // predatorHeavy at crowd 2 with the shadows a light the knob: 1 024 draws 60 on the GTX. Predator caps each entity's
    // shadows at its 3 nearest lights, so with that cap 8 192 held 60 (GTX, WebGL, 2026-12-17) with the stamps no longer
    // growing; shadowsPerEntity=0 lifts it, so the knob alone sets the stamps a light.
    // 16 384 a light is past the entities any light has in reach at crowd 2, and keeps the shadow queue (96 x the knob
    // rows) to about 1.6 million.
    min: 64, max: 16384, start: 8192, step: 64,
    query: 'crowd=2&light3d=1&hour=22&lightingRes=1&shadowRes=1&shadowLights=96&lightInterval=1&shadowsPerEntity=0',
    entitiesNote: 'shadows a light at most (96 lights with shadows, crowd 2)',
  },
  predatorShadowLights: {
    label: 'Predator, lights with shadows',
    covers: "the lamps' shadow maps (pre-render, lighting, renderer, GPU)",
    ...PREDATOR,
    knob: 'shadowLights',
    // predatorHeavy at crowd 2 with the lights with shadows the knob: 96 draws 60 on the GTX. Lights past those the
    // night has in view cast nothing more: GPU_SHADOW_LIGHTS says how many cast. 256 held 60 (GTX, WebGL, 2026-12-17)
    // with physics' p99 at 14.8 ms (crowd 2's own) the tightest.
    min: 8, max: 1024, start: 256, step: 8,
    query: 'crowd=2&light3d=1&hour=22&lightingRes=1&shadowRes=1&shadowsPerLight=1024&lightInterval=1',
    entitiesNote: 'lights with shadows at most (1 024 shadows a light, crowd 2)',
  },
  lampShadow: {
    label: "Lamps' shadow maps, walkers",
    covers: "the lamps' shadow maps over a crowd (pre-render, renderer, GPU)",
    ...LAMP_SHADOW,
    knob: 'walkers',
    // 48 lamps (the default). The walkers' pool grows with the knob past 20 000, which held 60 with logic0's p99 at
    // 4.7 ms (GTX, WebGL, 2026-12-17).
    min: 500, max: 200000, start: 20000, step: 250,
    entitiesNote: 'walkers',
  },
  lampShadowLamps: {
    label: "Lamps' shadow maps, lamps",
    covers: "the lamps' shadow maps: a tile a lamp (renderer, GPU)",
    ...LAMP_SHADOW,
    knob: 'lamps',
    // 2 000 walkers (the default). The lamps' pool grows with the knob past 256, which held 60 with the renderer's p99 at
    // 1.5 ms (GTX, WebGL, 2026-12-17); past 256 tiles of 256 texels the map's 4 096 x 4 096 makes each lamp's tile smaller.
    min: 4, max: 4096, start: 256, step: 4,
    entitiesNote: 'lamps with shadows',
  },
  sunShadowMap: {
    label: "The sun's shadow map",
    covers: "the sun's shadow map (pre-render's sun rows, Pixi, GPU)",
    path: '/tests/bench/stressScenes/sunShadowMapStressScene.js',
    exportName: 'SunShadowMapStressScene',
    knob: 'casters',
    // The default 3 000 draws 48 to 50 frames on the GTX (R-2907).
    min: 100, max: 60000, start: 1500, step: 100,
    query: 'mapRes=1',
    entities: (n) => n + Math.round(n / 8),
    entitiesNote: 'still renders and cars (an eighth as many)',
  },
  selfShadow: {
    label: 'Self shadow',
    covers: "self-shadow's steps in the light pass towards the sun and 24 lamps (GPU)",
    path: '/tests/bench/stressScenes/selfShadowStressScene.js',
    exportName: 'SelfShadowStressScene',
    knob: 'n',
    // Past covering the view (about the default 600) more renders only overlap.
    min: 50, max: 20000, start: 600, step: 50,
    query: 'lamps=24&shadows=1',
    entitiesNote: 'renders with height maps',
  },
  spotLight: {
    label: 'Cones of light',
    covers: 'headlights as cones with shadows (pre-render, renderer, GPU)',
    path: '/tests/bench/stressScenes/spotLightStressScene.js',
    exportName: 'SpotLightStressScene',
    knob: 'cars',
    // Every car's cone casts (lighting.maxShadowCastingLights is the cars, at most 4 096). The cars' pool grows with the
    // knob past 256, which held 60 with the renderer's p99 at 1.3 ms (GTX, WebGL, 2026-12-17, 192 of them casting).
    min: 8, max: 4096, start: 256, step: 8,
    query: 'shadowLights=4096&cone=1',
    entitiesNote: 'cars (a headlight each)',
  },
  depthSort: {
    label: 'Depth per pixel',
    covers: "renderer.pixelDepth: the entity pass's depth written from the shader (GPU fill), pre-render's painter",
    path: '/tests/bench/stressScenes/depthSortStressScene.js',
    exportName: 'DepthSortStressScene',
    knob: 'people',
    // 60 000 (the scene's cap until 2026-12-17) held 60 with logic0's p99 at 12.4 ms (GTX, WebGL).
    min: 200, max: 400000, start: 60000, step: 200,
    query: 'tables=3600',
    entities: (n) => n + 3600,
    entitiesNote: 'people and tables',
  },
  lpcBlast: {
    label: 'LPC Blast, heavy',
    covers: 'characters of layers, blasts, landings, 24 lamps with shadows: the GPU',
    path: '/demos/lpcBlastScene/lpcBlastScene.js',
    exportName: 'LpcBlastScene',
    knob: 'crowd',
    // 500 people (the scene's cap) draw 38 frames on the GTX (the GPU) and 12.5 on the Radeon.
    min: 10, max: 500, start: 250, step: 5,
    query: 'autoblast=400&mega=1&zoom=1&lamps=24&shadowsPerLight=192',
    entitiesNote: 'people',
  },
  mistyField: {
    label: 'Misty Field',
    covers: 'characters of layers, mist puffs, grass tufts (renderer, logic)',
    path: '/demos/mistyFieldScene/mistyFieldScene.js',
    exportName: 'MistyFieldScene',
    // The puffs of mist: the demo caps `people` at 4 000 (which held 60 with the renderer's p99 at 3.1 ms, GTX, WebGL,
    // 2026-12-17, at 100 000 puffs and 150 000 tufts) and `grass` at 300 000, both taken at their caps here; `mist`
    // goes to 1 048 576, the knob with the room.
    knob: 'mist',
    min: 10000, max: 1048000, start: 200000, step: 1000,
    query: 'people=4000&grass=300000&zoom=1',
    entitiesNote: 'puffs of mist (4 000 people, 300 000 tufts)',
  },
  // BACKLOG_END_PLAN stage 7 (DX-BARRIOS' final pass): Parque Chas with two knobs. The people (5 000 by default) walk
  // the whole barrio, about 1 % of them in view at the scene's zoom 1.2: `people` loads the workers (every person a
  // Box2D body, a neighbour list and a tick). `view`, the share of the barrio in view, loads the drawing: the walls
  // (about 335 000 faces in all), lamps, trees and people the renderer and the GPU draw and light.
  barrio: {
    label: 'Buenos Aires (Parque Chas), its people',
    covers: 'a barrio: people with bodies (physics, spatial, logic), faces, the sun\'s shadow maps, the floor shader',
    ...BARRIO,
    knob: 'people',
    // The scene's cap: 100 000 people boot, with physics at 87 ms a step and logic0 at 34 ms (headless Chrome,
    // 2026-12-19); 200 000 run Box2D out of its memory.
    min: 1000, max: 100000, start: 20000, step: 500,
    query: BARRIO_DAY,
    entities: (n) => n + BARRIO_ENTITIES,
    entitiesNote: "people and the barrio's 15 167 houses, trees, objects and cars",
  },
  barrioNight: {
    label: 'Buenos Aires (Parque Chas) by night, its people',
    covers: 'the barrio at 22 h: lamps, headlights and windows on, as `barrio`',
    ...BARRIO,
    knob: 'people',
    min: 1000, max: 100000, start: 20000, step: 500,
    query: BARRIO_NIGHT,
    entities: (n) => n + BARRIO_ENTITIES,
    entitiesNote: "people and the barrio's 15 167 houses, trees, objects and cars",
  },
  barrioView: {
    label: 'Buenos Aires (Parque Chas), the share in view',
    covers: 'the drawing of a barrio: faces (pre-render, renderer, GPU), the sun\'s shadow maps, the floor shader',
    ...BARRIO,
    knob: 'view',
    // The scene's zoom 1.2 is about 0.009 on a 1 920 x 1 080 canvas; the camera keeps the barrio filling the screen,
    // which stops the view at about 0.8 there (the houses fade from 0.33 on, preRender.startFadingDecorationsAtZoom).
    min: 0.005, max: 0.8, start: 0.05, step: 0.001,
    query: `${BARRIO_DAY}&people=5000`,
    entities: () => 5000 + BARRIO_ENTITIES,
    entitiesNote: "people and the barrio's things (5 000 people), at this share of the barrio in view",
  },
  barrioViewNight: {
    label: 'Buenos Aires (Parque Chas) by night, the share in view',
    covers: 'the drawing of a barrio at 22 h: faces lit by lamps and headlights, the lamps\' shadow maps, the windows',
    ...BARRIO,
    knob: 'view',
    min: 0.005, max: 0.8, start: 0.05, step: 0.001,
    query: `${BARRIO_NIGHT}&people=5000`,
    entities: () => 5000 + BARRIO_ENTITIES,
    entitiesNote: "people and the barrio's things (5 000 people), at this share of the barrio in view",
  },
});

/** The set scripts/nightlyCapacity.mjs runs: physics (Predator), spatial and logic (boids), render (bunnyMark: the GPU
 * path; keyedPack: pre-render and Pixi's keyed pack). */
export const REFERENCE_SET = Object.freeze(['predator', 'boids', 'bunnyMark', 'keyedPack']);

/** `x` rounded to the knob's step and clamped to [min, max]. */
export function snapLoad(x, { min, max, step = 0 }) {
  let v = x;
  if (step > 0) {
    v = Math.round(x / step) * step;
    if (step < 1) v = Number(v.toFixed(Math.ceil(-Math.log10(step)) + 1));
  }
  return Math.min(max, Math.max(min, v));
}

/** --channel's browsers: the installed Chrome (the GTX 1650 on the owner's PC), Playwright's Chromium (the Radeon). */
export const CHANNELS = Object.freeze(['chrome', 'chromium']);
export const BACKENDS = Object.freeze(['webgl', 'webgpu']);
/** The query keys that choose the backend: a scene's own knob, and the bench page's override for any scene. */
const BACKEND_KEYS = new Set(['backend', 'rendererBackend']);

/**
 * Where the runs draw, from --channel and --backend (null: the runner's default browser, the scene's own backend).
 * @returns {{ channel: string|null, backend: string|null }}
 */
export function resolveReach(args) {
  const channel = args.channel === undefined ? null : String(args.channel);
  if (channel !== null && !CHANNELS.includes(channel)) {
    throw new Error(`--channel ${channel}: one of ${CHANNELS.join(', ')}`);
  }
  const backend = args.backend === undefined ? null : String(args.backend);
  if (backend !== null && !BACKENDS.includes(backend)) {
    throw new Error(`--backend ${backend}: one of ${BACKENDS.join(', ')}`);
  }
  return { channel, backend };
}

/**
 * The page query of one run: the scene's fixed part, the backend asked for, then the knob. A backend goes in twice: as
 * the scene's own `?backend=` (a scene that has the knob may choose more than renderer.backend with it, a shader's
 * file) and as the bench page's `?rendererBackend=` (renderer.backend in any scene); either key in the fixed part gives
 * way.
 */
export function sceneQuery(def, load, { backend = null } = {}) {
  const parts = [];
  for (const pair of String(def.query || '').replace(/^\?/, '').split('&')) {
    if (pair && !(backend && BACKEND_KEYS.has(pair.split('=')[0]))) parts.push(pair);
  }
  if (backend) parts.push(`backend=${backend}`, `rendererBackend=${backend}`);
  parts.push(`${def.knob}=${load}`);
  return parts.join('&');
}

/** A load for people: 1.85, 250 000. */
export function fmtLoad(load) {
  if (load == null) return '-';
  if (!Number.isInteger(load)) return String(Number(load.toFixed(3)));
  return load.toLocaleString('en-US').replace(/,/g, ' ');
}

const r2 = (x) => (Number.isFinite(x) ? Math.round(x * 100) / 100 : null);

/** One worker's window as a row: frames, frames a second, mean work, p50/p95/p99, longest, frames of 16 ms or more. */
function workerRow(id, type, ex, seconds) {
  return {
    id,
    type,
    frames: ex.frames,
    fps: seconds > 0 ? r2(ex.frames / seconds) : null,
    meanMs: r2(Number.isFinite(ex.workMs) ? ex.workMs : ex.stepMs - (ex.waitMs || 0)),
    stepMs: r2(ex.stepMs),
    waitMs: r2(ex.waitMs || 0),
    p50Ms: r2(ex.p50Ms),
    p95Ms: r2(ex.p95Ms),
    p99Ms: r2(ex.p99Ms),
    maxMs: r2(ex.maxMs),
    longFrames: ex.longFrames ?? null,
  };
}

/**
 * Where a run drew: the browser the runner started (metadata.browserChannel; it falls back to Chromium when Chrome does
 * not start) and the GPU and backend the renderer worker got (metadata.gpu, the scene's scene.gpu: { backend, name,
 * vendor, kind }; absent where the tree that ran has a bench page that does not record it). Pure.
 * @returns {{ channel: string|null, backend: string|null, gpu: string|null, gpuKind: string|null }}
 */
export function ranOnOf(report) {
  const md = report?.metadata || {};
  const gpu = md.gpu && typeof md.gpu === 'object' ? md.gpu : null;
  const text = (v) => (typeof v === 'string' && v !== '' ? v : null);
  return {
    channel: text(md.browserChannel),
    backend: text(gpu?.backend),
    gpu: text(gpu?.name),
    gpuKind: text(gpu?.kind),
  };
}

/** Count keys of a worker's sampled stats (bodies, entities processed, queue size): evidence the load was there. */
function loadKeysOf(worker) {
  const avg = worker.statsSamplesAverage || {};
  const out = {};
  for (const [k, v] of Object.entries(avg)) {
    if (/(_COUNT|ENTITIES|PROCESSED|QUEUE_SIZE)$/.test(k) && Number(v) > 0) out[k] = Math.round(Number(v));
  }
  return out;
}

/**
 * Judge one runIntegratedWorkerBenchmark report against the rule. Pure.
 * @returns {{ pass: boolean, passP99: boolean, passP95: boolean, presentedFps: number|null, drawnFps: number|null,
 *   workers: object[], critical: object, reasons: object[], limiting: object|null, tightest: object|null,
 *   fatalError: string|null, loadKeys: object }}
 */
export function judgeRun(report, rule = DEFAULT_RULE) {
  const { budgetMs, fpsMin } = { ...DEFAULT_RULE, ...rule };
  const tail = rule.tail === 'p95' ? 'p95' : 'p99';
  const seconds = Number(report?.measurementDurationMs) / 1000;
  const mt = report?.mainThread || {};
  const presentedFps = Number(mt.exactFPS) > 0 ? mt.exactFPS : Number(mt.averageFPS) >= 0 ? Number(mt.averageFPS) : null;
  const workers = [];
  const noWindow = [];
  if (mt.exact && mt.exact.frames > 0) workers.push(workerRow('main', 'main', mt.exact, seconds));
  let drawnFps = null;
  const loadKeys = {};
  // With the totals on, every worker with a slot counts its frames; a second pre-render has none (frameClock.js).
  const exactWindow = report?.metadata?.exactWindow !== false;
  const stuck = [];
  for (const w of report?.workers || []) {
    const keys = loadKeysOf(w);
    if (Object.keys(keys).length) loadKeys[w.id] = keys;
    if (!w.exact || !(w.exact.frames > 0)) {
      noWindow.push(w.id);
      // A worker that published no frame in the window is stuck, and its tail cannot be read: a fail.
      if (exactWindow && !/^preRender[1-9]\d*$/.test(String(w.id))) stuck.push(w.id);
      if (w.type === 'renderer' && exactWindow) drawnFps = 0;
      continue;
    }
    const row = workerRow(w.id, w.type, w.exact, seconds);
    workers.push(row);
    if (w.type === 'renderer' && seconds > 0) drawnFps = w.exact.frames / seconds;
  }

  const fpsReasons = [];
  if (!(presentedFps >= fpsMin)) fpsReasons.push({ kind: 'fps', what: 'presented', value: r2(presentedFps), limit: fpsMin });
  if (drawnFps != null && drawnFps < fpsMin) fpsReasons.push({ kind: 'fps', what: 'drawn', value: r2(drawnFps), limit: fpsMin });
  const tailReasons = (key) =>
    workers
      .filter((w) => w[key] > budgetMs)
      .map((w) => ({ kind: 'tail', what: w.id, metric: key.replace('Ms', ''), value: w[key], limit: budgetMs }));
  const p99Reasons = tailReasons('p99Ms');
  const p95Reasons = tailReasons('p95Ms');
  const fatalError = report?.metadata?.fatalError || null;
  const otherReasons = [];
  if (fatalError) otherReasons.push({ kind: 'fatal', what: String(fatalError).slice(0, 200) });
  if (!workers.length) otherReasons.push({ kind: 'noWindow', what: 'no worker published an exact window (frameTotals)' });
  for (const id of stuck) otherReasons.push({ kind: 'noFrames', what: `${id} published no frame in the window` });

  const passP99 = !fpsReasons.length && !p99Reasons.length && !otherReasons.length;
  const passP95 = !fpsReasons.length && !p95Reasons.length && !otherReasons.length;
  const reasons = [...otherReasons, ...fpsReasons, ...(tail === 'p95' ? p95Reasons : p99Reasons)];

  const maxBy = (key) => {
    let best = null;
    for (const w of workers) if (w[key] != null && (!best || w[key] > best.ms)) best = { ms: w[key], worker: w.id };
    return best;
  };
  const critical = { meanMs: maxBy('meanMs'), p95Ms: maxBy('p95Ms'), p99Ms: maxBy('p99Ms'), maxMs: maxBy('maxMs') };

  // The reason furthest past its limit: a worker's tail over the budget, or the frames short of the floor.
  const severity = (r) => (r.kind === 'tail' ? r.value / r.limit : r.kind === 'fps' ? r.limit / Math.max(r.value, 1e-9) : Infinity);
  let limiting = null;
  for (const r of reasons) if (!limiting || severity(r) > severity(limiting)) limiting = r;
  const tightest = critical[`${tail}Ms`];

  return {
    pass: tail === 'p95' ? passP95 : passP99,
    passP99,
    passP95,
    tail,
    presentedFps: r2(presentedFps),
    drawnFps: r2(drawnFps),
    seconds: r2(seconds),
    workers,
    noWindow,
    critical,
    reasons,
    limiting,
    tightest,
    fatalError,
    loadKeys,
    ranOn: ranOnOf(report),
  };
}

/** One line for a judged run: verdict, frames, the worst tail. */
export function describeJudgement(j) {
  if (!j) return 'no report';
  const worst = j.critical?.p99Ms;
  const p95 = j.critical?.p95Ms;
  let s = `${j.pass ? 'PASS' : 'FAIL'} presented ${j.presentedFps ?? '-'} drawn ${j.drawnFps ?? '-'} fps`;
  if (worst) s += ` | worst p99 ${worst.worker} ${worst.ms} ms`;
  if (p95) s += `, p95 ${p95.worker} ${p95.ms} ms`;
  if (!j.pass && j.limiting) s += ` | broke: ${describeReason(j.limiting)}`;
  return s;
}

export function describeReason(r) {
  if (!r) return '-';
  if (r.kind === 'tail') return `${r.what} ${r.metric} ${r.value} ms > ${r.limit}`;
  if (r.kind === 'fps') return `${r.what} ${r.value} fps < ${r.limit}`;
  if (r.kind === 'error') return `error: ${r.what}`;
  return `${r.kind}: ${r.what}`;
}

class TrialBudgetSpent extends Error {}

/**
 * The capacity search against an oracle (load → { pass }), pure apart from the oracle. A load is held when every
 * run of it passed; the capacity is the largest held load with at least 1 + `confirm` runs whose next tested load
 * above failed (or the knob's max). See the header.
 * @param {{ min: number, max: number, start?: number, step?: number, growth?: number, resolution?: number,
 *   confirm?: number, maxTrials?: number, oracle: (load: number, info: { index: number, purpose: string }) =>
 *   Promise<{ pass: boolean, error?: string }> | { pass: boolean, error?: string } }} opts
 * @returns {Promise<{ capacity: number|null, failAbove: number|null, capped: 'max'|'min'|null, confirmed: boolean,
 *   budgetSpent: boolean, trials: { load: number, pass: boolean, purpose: string, error?: string, result: object }[] }>}
 */
export async function searchCapacity({
  min,
  max,
  start,
  step = 0,
  growth = 2,
  resolution = 0.05,
  confirm = 1,
  maxTrials = 16,
  oracle,
}) {
  if (!(min > 0) || !(max >= min)) throw new Error(`searchCapacity: need 0 < min <= max (min ${min}, max ${max})`);
  if (!(growth > 1)) throw new Error(`searchCapacity: growth must be > 1 (${growth})`);
  if (typeof oracle !== 'function') throw new Error('searchCapacity: oracle must be a function');
  const snap = (x) => snapLoad(x, { min, max, step });
  const trials = [];
  const runsAt = new Map();
  const test = async (load, purpose) => {
    if (trials.length >= maxTrials) throw new TrialBudgetSpent();
    const r = (await oracle(load, { index: trials.length, purpose })) || {};
    const t = { load, pass: r.pass === true, purpose, ...(r.error ? { error: String(r.error) } : {}), result: r };
    trials.push(t);
    if (!runsAt.has(load)) runsAt.set(load, []);
    runsAt.get(load).push(t.pass);
    return t.pass;
  };
  const held = (load) => runsAt.has(load) && runsAt.get(load).every(Boolean);
  const closeEnough = (lo, hi) => hi <= lo * (1 + resolution) + 1e-9 || (step > 0 && hi - lo <= step + 1e-9);
  const up = (x) => snap(Math.max(x * growth, x + step));
  const down = (x) => snap(Math.min(x / growth, x - step));

  let lo = null;
  let hi = null;
  let budgetSpent = false;
  /** Shrink from a failed `hi` until a load passes (lo) or min fails too. */
  const bracketDown = async () => {
    while (lo === null && hi > min) {
      const next = down(hi);
      if (next >= hi) break;
      if (await test(next, 'bracket')) lo = next;
      else hi = next;
    }
  };

  try {
    const first = snap(start ?? Math.sqrt(min * max));
    if (await test(first, 'bracket')) {
      lo = first;
      while (hi === null && lo < max) {
        const next = up(lo);
        if (next <= lo) break;
        if (await test(next, 'bracket')) lo = next;
        else hi = next;
      }
    } else {
      hi = first;
      await bracketDown();
    }
    while (lo !== null) {
      while (hi !== null && !closeEnough(lo, hi)) {
        const mid = snap(Math.sqrt(lo * hi));
        if (mid <= lo || mid >= hi) break;
        if (await test(mid, 'bisect')) lo = mid;
        else hi = mid;
      }
      let ok = true;
      for (let n = runsAt.get(lo).length; ok && n < 1 + confirm; n++) ok = await test(lo, 'confirm');
      if (ok) break;
      // The edge failed its retest: it was noise. Resume from the largest load below it that held every run.
      hi = lo;
      lo = null;
      for (const [load] of runsAt) if (load < hi && held(load) && (lo === null || load > lo)) lo = load;
      if (lo === null) await bracketDown();
    }
  } catch (e) {
    if (!(e instanceof TrialBudgetSpent)) throw e;
    budgetSpent = true;
  }

  const capped = lo === null ? 'min' : hi === null && lo >= max ? 'max' : null;
  return {
    capacity: lo,
    failAbove: hi,
    capped,
    confirmed: lo !== null && held(lo) && runsAt.get(lo).length >= 1 + confirm,
    budgetSpent,
    trials,
  };
}

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

/** The revision a tree runs: its HEAD, and whether it carries uncommitted changes. */
export function treeRevision(root) {
  const sha = git(['rev-parse', 'HEAD'], root);
  const dirty = git(['status', '--porcelain', '--untracked-files=no'], root) !== '';
  return { sha, dirty };
}

/** YYYYMMDD-HHMMSS, local time. */
export function localStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Run one scene's search for real: each load is one headed runIntegratedWorkerBenchmark from `root`.
 * @param {object} def a CAPACITY_SCENES entry (or one built from --scene-path)
 * @param {{ root?: string, runDir: string, rule?: object, warmupMs?: number, durationMs?: number, start?: number,
 *   growth?: number, resolution?: number, confirm?: number, maxTrials?: number, channel?: string|null,
 *   backend?: string|null, cpuClock?: boolean, log?: (s: string) => void }} opts (cpuClock: false leaves the clock
 *   sampler off)
 */
export async function measureCapacity(def, opts) {
  const rule = { ...DEFAULT_RULE, ...(opts.rule || {}) };
  const root = opts.root || repoRoot;
  const warmupMs = opts.warmupMs ?? DEFAULT_WARMUP_MS;
  const durationMs = opts.durationMs ?? DEFAULT_DURATION_MS;
  const reach = resolveReach({ channel: opts.channel ?? undefined, backend: opts.backend ?? undefined });
  const log = opts.log || ((s) => console.log(s));
  const t0 = Date.now();
  fs.mkdirSync(opts.runDir, { recursive: true });
  const stamp = () => new Date().toTimeString().slice(0, 8);
  log(`=== ${stamp()} capacity ${def.key}: ${def.knob} in [${fmtLoad(def.min)}, ${fmtLoad(def.max)}], ` +
    `${rule.tail} <= ${rule.budgetMs} ms, >= ${rule.fpsMin} fps; warm-up ${warmupMs} ms, window ${durationMs} ms; ` +
    `browser ${reach.channel || "the runner's default (chrome)"}, backend ${reach.backend || "the scene's own"}`);

  let lastRanOn = '';
  const oracle = async (load, { index, purpose }) => {
    const query = sceneQuery(def, load, { backend: reach.backend });
    const out = path.join(opts.runDir, `${def.key}-t${String(index).padStart(2, '0')}-${def.knob}${load}.json`);
    log(`--- ${stamp()} ${def.key} run ${index} (${purpose}): ${query}`);
    const clock = opts.cpuClock === false ? null : startCpuClock();
    const res = runIntegratedWithRetry({ path: def.path, exportName: def.exportName }, out, {
      root,
      warmupMs,
      durationMs,
      headed: true,
      detailedStats: false,
      query,
      ...(reach.channel ? { extraArgs: ['--channel', reach.channel] } : {}),
    });
    // The clock over the window and the run's last seconds (the samples carry no phase; the teardown reads high).
    const cpuClock = clock ? summarizeCpuClock(await clock.stop(), { endMs: Date.now(), windowMs: durationMs + 5000 }) : null;
    if (!res.ok) {
      log(`[capacity] ${def.key} ${def.knob}=${fmtLoad(load)}: FAIL (run error: ${res.error})`);
      return { pass: false, error: res.error, judgement: null, cpuClock };
    }
    const j = judgeRun(res.report, rule);
    // Where the runs draw: said at the first run, and again whenever a run drew somewhere else.
    const ranOn = describeRanOn({ ranOn: j.ranOn, channel: reach.channel, backend: reach.backend });
    if (ranOn !== lastRanOn) log(`[capacity] ${lastRanOn ? 'NOW ' : ''}${ranOn}`);
    lastRanOn = ranOn;
    log(`[capacity] ${def.key} ${def.knob}=${fmtLoad(load)} (${fmtLoad(def.entities(load))} ${def.entitiesNote}): ` +
      describeJudgement(j) + (cpuClock ? ` | ${describeCpuClock(cpuClock)}` : ''));
    return { pass: j.pass, judgement: j, cpuClock };
  };

  const s = await searchCapacity({
    min: def.min,
    max: def.max,
    start: opts.start ?? def.start,
    step: def.step,
    growth: opts.growth ?? 2,
    resolution: opts.resolution ?? 0.05,
    confirm: opts.confirm ?? 1,
    maxTrials: opts.maxTrials ?? 16,
    oracle,
  });
  return summarizeSearch(def, s, { rule, warmupMs, durationMs, minutes: (Date.now() - t0) / 60000, ...reach });
}

const ranOnKey = (r) => `${r.channel}|${r.backend}|${r.gpu}`;

/** The search's outcome as the record nightlyCapacity keeps: capacity, who breaks first, the edge's workers. Pure. */
export function summarizeSearch(
  def,
  s,
  { rule = DEFAULT_RULE, warmupMs = null, durationMs = null, minutes = null, channel = null, backend = null } = {},
) {
  const at = (load) => s.trials.filter((t) => t.load === load);
  const edgeRuns = s.capacity != null ? at(s.capacity) : [];
  const edge = edgeRuns.length ? edgeRuns[edgeRuns.length - 1].result?.judgement || null : null;
  const failRuns = s.failAbove != null ? at(s.failAbove).filter((t) => !t.pass) : [];
  const failRun = failRuns.length ? failRuns[failRuns.length - 1] : null;
  let limiting = null;
  if (failRun) {
    limiting = failRun.result?.judgement?.limiting || (failRun.error ? { kind: 'error', what: failRun.error.slice(0, 200) } : null);
  }
  // The p95 rule is looser than p99: the largest load where every run passed it, a lower bound of its capacity.
  let p95Held = null;
  const byLoad = new Map();
  for (const t of s.trials) {
    const ok = t.result?.judgement?.passP95 === true;
    byLoad.set(t.load, (byLoad.get(t.load) ?? true) && ok);
  }
  for (const [load, ok] of byLoad) if (ok && (p95Held === null || load > p95Held)) p95Held = load;
  // Where the runs drew: the edge's run, else the first that reported; mixed when two runs drew on different GPUs,
  // browsers or backends (a Chrome that did not start, a WebGPU adapter refused): then it is not one measure.
  const ranOns = s.trials.map((t) => t.result?.judgement?.ranOn).filter(Boolean);
  const ranOn = edge?.ranOn || ranOns[0] || null;
  return {
    scene: def.key,
    label: def.label,
    path: def.path,
    exportName: def.exportName,
    knob: def.knob,
    query: def.query || '',
    channel,
    backend,
    ranOn,
    ranOnMixed: new Set(ranOns.map(ranOnKey)).size > 1,
    range: { min: def.min, max: def.max, step: def.step },
    rule: { budgetMs: rule.budgetMs, fpsMin: rule.fpsMin, tail: rule.tail },
    capacity: s.capacity,
    entities: s.capacity != null ? def.entities(s.capacity) : null,
    entitiesNote: def.entitiesNote,
    capped: s.capped,
    confirmed: s.confirmed,
    budgetSpent: s.budgetSpent,
    failAbove: s.failAbove,
    limiting,
    limitingText: s.capped === 'max' ? `none up to the knob's max (${fmtLoad(def.max)})` : describeReason(limiting),
    tightestAtCapacity: edge?.tightest || null,
    p95HeldUpTo: p95Held,
    atCapacity: edge
      ? {
          presentedFps: edge.presentedFps,
          drawnFps: edge.drawnFps,
          critical: edge.critical,
          workers: edge.workers,
          loadKeys: edge.loadKeys,
          runs: edgeRuns.length,
        }
      : null,
    trials: s.trials.map((t) => ({
      load: t.load,
      purpose: t.purpose,
      pass: t.pass,
      passP95: t.result?.judgement?.passP95 ?? null,
      presentedFps: t.result?.judgement?.presentedFps ?? null,
      drawnFps: t.result?.judgement?.drawnFps ?? null,
      worstP99: t.result?.judgement?.critical?.p99Ms ?? null,
      worstP95: t.result?.judgement?.critical?.p95Ms ?? null,
      broke: t.pass ? null : t.result?.judgement?.limiting ? describeReason(t.result.judgement.limiting) : t.error ? `error: ${t.error.slice(0, 200)}` : null,
      cpuClock: t.result?.cpuClock ?? null,
    })),
    throttledRuns: s.trials.filter((t) => t.result?.cpuClock?.throttled).length,
    warmupMs,
    durationMs,
    runs: s.trials.length,
    minutes: minutes != null ? Math.round(minutes * 10) / 10 : null,
  };
}

/**
 * Where the runs drew, for people: the GPU, the backend and the browser; what was asked for where a run drew elsewhere.
 * @param {{ ranOn?: object|null, ranOnMixed?: boolean, channel?: string|null, backend?: string|null }} sum
 */
export function describeRanOn(sum) {
  const r = sum.ranOn || {};
  const gpu = r.gpu
    ? `${r.gpu}${r.gpuKind ? ` (${r.gpuKind})` : ''}`
    : 'a GPU the runs did not name (the bench page that ran records no metadata.gpu)';
  const backend = r.backend || (sum.backend ? `${sum.backend} (asked)` : "the scene's own backend");
  const channel = r.channel || sum.channel || 'chrome';
  let s = `drew on ${gpu}, ${backend}, browser ${channel}`;
  if (sum.backend && r.backend && r.backend !== sum.backend) s += ` (NOT the ${sum.backend} asked for)`;
  if (sum.channel && r.channel && r.channel !== sum.channel) s += ` (NOT the ${sum.channel} asked for)`;
  if (sum.ranOnMixed) s += '; NOT one GPU: the runs drew on different GPUs, browsers or backends';
  return s;
}

/** The search's outcome for people: the capacity, who breaks, the edge's worker table, every run. */
export function formatCapacity(sum) {
  const lines = [];
  const unit = `${sum.knob}`;
  lines.push(`=== Capacity of ${sum.label} (${sum.scene}): ${sum.rule.tail} <= ${sum.rule.budgetMs} ms on every worker, ` +
    `>= ${sum.rule.fpsMin} fps presented and drawn`);
  lines.push(describeRanOn(sum));
  if (sum.capacity == null) {
    lines.push(`not even ${unit}=${fmtLoad(sum.range.min)} holds (${sum.limitingText})`);
  } else {
    lines.push(`capacity ${unit}=${fmtLoad(sum.capacity)}: ${fmtLoad(sum.entities)} ${sum.entitiesNote}` +
      (sum.capped === 'max' ? " (the knob's max: the scene holds more than it can ask for)" : '') +
      (sum.confirmed ? `, held in ${sum.atCapacity?.runs ?? 2} runs` : ', NOT confirmed (trial budget spent)'));
    if (sum.failAbove != null) {
      lines.push(`breaks first at ${unit}=${fmtLoad(sum.failAbove)}: ${sum.limitingText}`);
    }
    if (sum.p95HeldUpTo != null && sum.rule.tail !== 'p95') {
      lines.push(`p95 rule held every run up to ${unit}=${fmtLoad(sum.p95HeldUpTo)} (a lower bound: the search followed p99)`);
    }
  }
  const a = sum.atCapacity;
  if (a) {
    lines.push(`at the capacity (its last run): presented ${a.presentedFps} fps, drawn ${a.drawnFps ?? '-'} fps`);
    lines.push('| worker | frames | fps | mean work | p50 | p95 | p99 | longest | frames >= 16 ms |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const w of a.workers) {
      // A tail at the histogram's ceiling reads "at least" (frameTotals HIST_CEILING_MS).
      const t = (ms) => (ms >= HIST_CEILING_MS ? formatHistMs(ms) : ms);
      lines.push(`| ${w.id} | ${w.frames} | ${w.fps} | ${w.meanMs} | ${t(w.p50Ms)} | ${t(w.p95Ms)} | ${t(w.p99Ms)} | ${t(w.maxMs)} | ${w.longFrames} |`);
    }
    const c = a.critical;
    lines.push(`critical path (max over workers): mean ${c.meanMs?.ms} (${c.meanMs?.worker}), p95 ${c.p95Ms?.ms} ` +
      `(${c.p95Ms?.worker}), p99 ${c.p99Ms?.ms} (${c.p99Ms?.worker})`);
  }
  lines.push('runs: ' + sum.trials.map((t) => `${fmtLoad(t.load)} ${t.pass ? 'pass' : 'FAIL'}${t.purpose === 'confirm' ? ' (again)' : ''}` +
    (t.broke ? ` [${t.broke}]` : '') + (t.cpuClock?.throttled ? ' (THROTTLED)' : '')).join(', '));
  if (sum.throttledRuns > 0) {
    lines.push(`WARNING: ${sum.throttledRuns} of ${sum.runs} runs ran THROTTLED (the processor under 70 % of its base clock, ` +
      'heat or power): this capacity is the hot machine\'s, not the code\'s');
  }
  lines.push(`${sum.runs} runs, ${sum.minutes} min`);
  return lines.join('\n');
}

/** A scene definition from --scene or --scene-path; the range options override the catalog's. */
export function resolveCapacityScene(args) {
  let def;
  if (args['scene-path']) {
    const p = String(args['scene-path']);
    if (!args.knob) throw new Error('--scene-path needs --knob <query key>');
    def = {
      key: String(args['scene-export'] || path.basename(p, '.js')),
      label: String(args['scene-export'] || path.basename(p, '.js')),
      path: p,
      exportName: String(args['scene-export'] || path.basename(p, '.js')),
      knob: String(args.knob),
      min: 1,
      max: MAX_ENTITIES_U32,
      start: undefined,
      step: 0,
      query: '',
      entities: (n) => n,
      entitiesNote: String(args.knob),
    };
  } else {
    const key = String(args.scene || '');
    def = CAPACITY_SCENES[key];
    if (!def) throw new Error(`--scene ${key || '(none)'}: one of ${Object.keys(CAPACITY_SCENES).join(', ')}, or --scene-path`);
    def = { ...def };
  }
  for (const k of ['min', 'max', 'step']) if (args[k] !== undefined) def[k] = Number(args[k]);
  if (typeof args.query === 'string') def.query = args.query.replace(/^\?/, '');
  return def;
}

/** The tree the runs come from: --rev <rev> [--pool <name>] makes a worktree of that revision; else this tree. */
export async function resolveRunRoot(args) {
  if (!args.rev) return { root: repoRoot, ...treeRevision(repoRoot), rev: null, worktree: false };
  const { ensureRevWorktree } = await import('./revWorktree.mjs');
  const wt = ensureRevWorktree(String(args.rev), {
    srcOnly: false,
    workloadCounts: false,
    ...(args.pool ? { pool: String(args.pool) } : { tag: 'capacity' }),
  });
  return { root: wt.root, sha: wt.sha, dirty: false, rev: String(args.rev), worktree: true };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    for (const d of Object.values(CAPACITY_SCENES)) {
      console.log(`${d.key.padEnd(22)} ${d.knob}=[${fmtLoad(d.min)}..${fmtLoad(d.max)}] start ${fmtLoad(d.start)} ` +
        `${d.query ? `+ ${d.query} ` : ''}| ${d.covers}${REFERENCE_SET.includes(d.key) ? ' (reference)' : ''}`);
    }
    return;
  }
  const def = resolveCapacityScene(args);
  const reach = resolveReach(args);
  const rule = {
    budgetMs: args['budget-ms'] !== undefined ? Number(args['budget-ms']) : DEFAULT_RULE.budgetMs,
    fpsMin: args['fps-min'] !== undefined ? Number(args['fps-min']) : DEFAULT_RULE.fpsMin,
    tail: args.tail === 'p95' ? 'p95' : 'p99',
  };
  const tree = await resolveRunRoot(args);
  const runDir = path.join(repoRoot, 'tests', 'results', 'capacity-runs', `${localStamp()}-${def.key}`);
  console.log(`capacity: runs from ${tree.root} at ${tree.sha.slice(0, 10)}${tree.dirty ? ' (uncommitted changes)' : ''}`);
  const sum = await measureCapacity(def, {
    root: tree.root,
    runDir,
    rule,
    warmupMs: args['warmup-ms'] !== undefined ? Number(args['warmup-ms']) : undefined,
    durationMs: args['duration-ms'] !== undefined ? Number(args['duration-ms']) : undefined,
    start: args.start !== undefined ? Number(args.start) : undefined,
    growth: args.growth !== undefined ? Number(args.growth) : undefined,
    resolution: args.resolution !== undefined ? Number(args.resolution) : undefined,
    confirm: args.confirm !== undefined ? Number(args.confirm) : undefined,
    maxTrials: args['max-trials'] !== undefined ? Number(args['max-trials']) : undefined,
    cpuClock: !args['no-cpu-clock'],
    ...reach,
  });
  const record = { date: new Date().toISOString(), sha: tree.sha, dirty: tree.dirty, rev: tree.rev, ...sum };
  const out = args.json ? path.resolve(String(args.json)) : path.join(runDir, `${def.key}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(record, null, 2) + '\n');
  console.log(formatCapacity(sum));
  console.log(`capacity record: ${out}`);
}

if (isCli(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
