# The map of edges, 2026-12 (BACKLOG_END_PLAN.md, stage 1)

What breaks first, scene by scene, when the load grows: the stress scenes of the plan's stage 1.1, each pushed by one
knob until a worker's frame or the GPU stops holding 60 frames a second, on the two GPUs of the owner's PC and with
both renderer backends. The register row is E-679 (the map of edges); its records hold the sittings.

## How it was measured

- **Capacity** (`tests/bench/runCapacity.mjs`, one search a scene and a cell): the largest load at which the renderer
  draws ≥ 59 frames a second and every worker's own work a frame (`STEP_MS − WAIT_MS`, each frame of a 10 s window
  after 9 s of warm-up) has p99 ≤ 16.7 ms. The knob grows geometrically until a pass and a fail bracket the edge, is
  bisected to 5 %, and the edge is run again. "Breaks" names what failed at the first load above the capacity.
  One search a cell: the plan's three runs a side are for a change's verdict, not for the map. Capacity is noisy
  (the same build read 405 000 and 460 000 bunnies on 2026-12-16, R-2906): two searches of the same cell can differ
  by 10 %, so a difference under about 15 % between cells is no difference.
- **The four cells**: the GTX 1650 (the installed Chrome, `--channel chrome`) and the Radeon iGPU (Playwright's
  Chromium, `--channel chromium`), each with WebGL and with WebGPU (`--backend`, the scene's own `?backend=` and the
  bench page's `?rendererBackend=`). 1920 x 1080, headed, `--src`.
- **The revision**: the engine of 85dde271 in every cell. The scenes whose knob held its max in the first column were
  given knobs that reach past it (92ad4065), and every cell ran at the pin f4fdfc19 from then on: 85dde271's tree with
  only the map's tool and scene files from main (`git diff --stat 85dde271 f4fdfc19`: nine files under `tests/` and
  Predator's `?shadowsPerEntity=`).
- **The trace kit** at each GTX WebGL edge, at the capacity load (items 1 to 4 and 8 of the plan's kit, from the pool
  tree at the pin): the critical path (`runFramePhase.mjs`), the CPU trace per worker (`summarizeChromeCpuTrace.mjs`),
  deopts and code tiers in the steady state (`summarizeV8Deopt.mjs`, `summarizeV8Code.mjs`), bytes allocated per site
  after 70 s of warm-up (`heapSampleWorkers.mjs`), and the GL frame draw by draw (`glFrameRecorder.mjs --gpu-draws`).
- **Interference**: an installer outside the bench took every core on 2026-12-17 from 03:08 (CPU 86-100 % with no run
  of ours); four GTX WebGPU searches of that hour were set aside and run again, and every sitting after it started only
  with the CPU under 35 %.
- **The Radeon columns** ran at 5ed21f71 (f4fdfc19 and three scenes' knobs, N-693; no engine change), from
  2026-12-20 to 2026-12-21. lpcBlast's two WebGPU cells ran at main 5cf4e786: at the pin its ground had no WGSL and
  the scene did not load on WebGPU (12a416cf gave it one). Two Radeon WebGL searches hung for two hours each at their
  first run (lpcCrowd, neighborAggregates) and were not run again: their cells are empty.

## The map

Each cell: the capacity (the knob's value), what broke first at the next load, and the revision. "none": the lowest
load already failed; "holds the max": nothing broke up to the knob's largest value (the busiest worker's p99 in
brackets). An empty cell was not measured.

| Scene (knob) | gtx-webgl | gtx-webgpu | radeon-webgl | radeon-webgpu |
|---|---|---|---|---|
| animatedSprite (sprites) | 210 000: preRender p99 19.51 [85dde271] | 230 000: preRender p99 18.39 [85dde271] | 150 000: drawn 57.95 fps [5ed21f71] | 150 000: preRender p99 17.64 [5ed21f71] |
| ballsHeavy (balls) | 19 000: physics p99 16.87 [85dde271] | 16 500: physics p99 16.75 [f4fdfc19] | 24 500: physics p99 16.87 [5ed21f71] | 15 000: physics p99 18.5 [5ed21f71] |
| bigWorldCull (sprites) | 1 048 575: holds the max (preRender 7.59) [85dde271] | 1 048 575: holds the max (preRender 7.08) [85dde271] | 1 048 575: holds the max (preRender 8.44) [5ed21f71] | 1 048 575: holds the max (preRender 9.59) [5ed21f71] |
| bigWorldCullStatic (sprites) | 1 048 575: holds the max (preRender 4.33) [85dde271] | 1 048 575: holds the max (preRender 4.08) [85dde271] | 1 048 575: holds the max (preRender 5.08) [5ed21f71] | 1 048 575: holds the max (preRender 5.46) [5ed21f71] |
| boids (boids) | 80 000: spatial0 p99 20.63 [85dde271] | 77 000: spatial0 p99 20.63 [85dde271] | 107 000: spatial0 p99 21.25 [5ed21f71] | 85 000: spatial0 p99 28.76 [5ed21f71] |
| bulletStorm (bullets) | 115 712: misc p99 17.12 [f4fdfc19] | 155 648: misc p99 17.37 [f4fdfc19] | 111 616: misc p99 18.75 [5ed21f71] | 74 752: misc p99 19 [5ed21f71] |
| bunnyMark (bunnies) | 480 000: renderer p99 20.29 [85dde271] | 480 000: renderer p99 17.75 [85dde271] | 125 000: drawn 58.25 fps [5ed21f71] | 110 000: drawn 56.46 fps [5ed21f71] |
| bunnyMarkRoam (bunnies) | 480 000: preRender p99 17.51 [85dde271] | 460 000: preRender p99 16.76 [85dde271] | 355 000: drawn 57.26 fps [5ed21f71] | 305 000: preRender p99 17.64 [5ed21f71] |
| bunnyMarkRoamSorted (bunnies) | 390 000: preRender p99 18.63 [85dde271] | 390 000: preRender p99 17.01 [85dde271] | 340 000: preRender p99 18 [5ed21f71] | 350 000: preRender p99 19.14 [5ed21f71] |
| decalStamp (resolution) | 3.4: holds the max (renderer 5.86) [f4fdfc19] | 3.4: holds the max (renderer 5.63) [f4fdfc19] | 3.25: drawn 52.27 fps [5ed21f71] | 3.4: holds the max (renderer 5.34) [5ed21f71] |
| depthSort (people) | 46 200: logic0 p99 19 [f4fdfc19] | 92 000: logic0 p99 17 [5ed21f71] | 70 600: drawn 58.94 fps [5ed21f71] | 73 000: drawn 58.87 fps [5ed21f71] |
| freeBodies (bodies) | 71 000: physics p99 17.13 [85dde271] | 62 000: physics p99 19.75 [f4fdfc19] | 81 000: physics p99 17.12 [5ed21f71] | 62 000: physics p99 19.88 [5ed21f71] |
| gpuParticles (count) | 5 700: drawn 57.77 fps [85dde271] | 5 000: drawn 58.27 fps [f4fdfc19] | 2 150: drawn 58.27 fps [5ed21f71] | 2 200: drawn 57.56 fps [5ed21f71] |
| keyedPack (n) | 340 000: preRender p99 16.88 [85dde271] | 325 000: preRender p99 16.94 [85dde271] | 265 000: preRender p99 19.39 [5ed21f71] | 260 000: preRender p99 17.76 [5ed21f71] |
| lampShadow (walkers) | 83 500: logic0 p99 16.88 [f4fdfc19] | 101 750: logic0 p99 17.62 [f4fdfc19] | 98 500: logic0 p99 17.5 [5ed21f71] | 80 750: logic0 p99 18.5 [5ed21f71] |
| lampShadowLamps (lamps) | 3 444: lighting p99 17.13 [f4fdfc19] | 4 096: holds the max (lighting 14.88) [f4fdfc19] | 1 568: drawn 58.67 fps [5ed21f71] | 2 104: drawn 57.27 fps [5ed21f71] |
| liquidFun (water) | 8: holds the max (physics 12.63) [5ed21f71] | 8: holds the max (physics 13.37) [5ed21f71] | 8: holds the max (physics 12.87) [5ed21f71] | 4: physics p99 18.63 [5ed21f71] |
| lpcBlast (crowd) | 150: drawn 56.97 fps [85dde271] | 115: drawn 58.07 fps [5cf4e786] | none: drawn 58.06 fps [5ed21f71] | 25: drawn 49.87 fps [5cf4e786] |
| lpcCrowd (characters) | 179 000: error [85dde271] | 179 000: error [85dde271] |  | 179 000: error [5ed21f71] |
| mistyField (mist) | 800 000: drawn 56.15 fps [f4fdfc19] | 701 000: drawn 58.98 fps [5ed21f71] | none: drawn 46.86 fps [5ed21f71] | none: drawn 48.56 fps [5ed21f71] |
| nav (agents) | 25 856: logic0 p99 17.13 [85dde271] | 34 560: logic0 p99 17.12 [f4fdfc19] | 26 624: logic0 p99 17.88 [5ed21f71] | 24 320: logic0 p99 17.81 [5ed21f71] |
| neighborAggregates (entities) | 18 000: spatial0 p99 18.25 [85dde271] | 18 000: spatial0 p99 18.25 [85dde271] |  | 16 000: spatial0 p99 22.19 [5ed21f71] |
| painterMove (sprites) | 300 000: renderer p99 17.25 [85dde271] | 260 000: renderer p99 17.88 [85dde271] | 350 000: renderer p99 17.63 [5ed21f71] | 350 000: renderer p99 19.02 [5ed21f71] |
| painterSort (sprites) | 290 000: preRender p99 17.13 [85dde271] | 355 000: preRender p99 17.38 [85dde271] | 525 000: preRender p99 20.64 [5ed21f71] | 400 000: preRender p99 17.69 [5ed21f71] |
| particleEmit (shots) | 6 550: renderer p99 17.01 [f4fdfc19] | 9 725: renderer p99 17.89 [f4fdfc19] | 10 375: renderer p99 30.7 [5ed21f71] | 9 100: renderer p99 30.51 [5ed21f71] |
| predator (crowd) | 2.75: physics p99 19 [85dde271] | 2.65: physics p99 17.25 [85dde271] | 2.65: physics p99 17 [5ed21f71] | 2.45: physics p99 17.03 [5ed21f71] |
| predatorHeavy (crowd) | 2.6: physics p99 24.64 [85dde271] | 2.75: physics p99 19.38 [f4fdfc19] | none: drawn 47.48 fps [5ed21f71] | none: drawn 50.61 fps [5ed21f71] |
| predatorNight (crowd) | 2.75: physics p99 18.56 [85dde271] | 2: physics p99 18.38 [85dde271] | 1.85: spatial0 p99 17 [5ed21f71] | 1.65: spatial0 p99 16.88 [5ed21f71] |
| predatorShadowLights (shadowLights) | none: physics p99 18.75 [f4fdfc19] | 112: physics p99 18.37 [f4fdfc19] | none: drawn 36.17 fps [5ed21f71] | none: drawn 34.17 fps [5ed21f71] |
| predatorShadows (shadowsPerLight) | 15 040: physics p99 17.12 [f4fdfc19] | 16 384: holds the max (physics 12.92) [f4fdfc19] | none: drawn 34.07 fps [5ed21f71] | none: drawn 33.04 fps [5ed21f71] |
| selfShadow (n) | 6 800: drawn 58.36 fps [85dde271] | 6 150: drawn 57.98 fps [5ed21f71] | 150: drawn 55.17 fps [5ed21f71] | 200: drawn 57.86 fps [5ed21f71] |
| spawnStorm (storm) | 8 100: logic0 p99 18.37 [85dde271] | 8 600: logic0 p99 21.63 [f4fdfc19] | 10 800: logic0 p99 22.06 [5ed21f71] | 8 600: logic0 p99 17.5 [5ed21f71] |
| spotLight (cars) | 4 096: holds the max (renderer 5.19) [5ed21f71] | 3 480: drawn 58.37 fps [5ed21f71] | 848: drawn 58.17 fps [5ed21f71] | 1 104: drawn 58.06 fps [5ed21f71] |
| stationarySpatialWide (entities) | 180 000: spatial0 p99 16.75 [5ed21f71] | 180 000: spatial1 p99 18.88 [5ed21f71] | 175 000: spatial0 p99 18.81 [5ed21f71] | 160 000: spatial1 p99 19.19 [5ed21f71] |
| sunShadowMap (casters) | 8 100: drawn 58.38 fps [85dde271] | 7 600: drawn 58.98 fps [f4fdfc19] | 2 000: drawn 57.47 fps [5ed21f71] | 1 700: drawn 57.87 fps [5ed21f71] |
| tilemap (queriers) | 96: logic0 p99 17.62 [85dde271] | 104: logic0 p99 18.33 [f4fdfc19] | 104: logic0 p99 17 [5ed21f71] | 112: logic0 p99 17.37 [5ed21f71] |
| tilemapMap (mapTiles) | 256: logic0 p99 28.06 [f4fdfc19] | 256: logic0 p99 22.35 [f4fdfc19] | 256: logic0 p99 20.1 [5ed21f71] | 256: logic0 p99 21.37 [5ed21f71] |

## What breaks first

The columns agree on the CPU's limits: the four cells run on the same CPU (a Ryzen with 16 logical CPUs), so a scene
that a worker holds back breaks at about the same load on both GPUs and both backends (within the 10-15 % that two
searches of one cell differ by). The GPUs differ where the GPU draws the limit, and there the Radeon iGPU holds a
fraction of the GTX's load.

By what breaks first on the GTX with WebGL (the first column):

| Breaks first | Scenes (capacity on the GTX, WebGL) |
|---|---|
| Physics (Box2D) | ballsHeavy 19 000 balls, freeBodies 71 000 bodies, Predator 2.75 (crowd), predatorHeavy 2.6, predatorNight 2.75, predatorShadows 15 040 shadows a light, predatorShadowLights (fails at its lowest load) |
| Spatial | boids 80 000, neighborAggregates 18 000, stationarySpatialWide 180 000 |
| Logic (logic0) | depthSort 46 200 people, lampShadow 83 500 walkers, nav 25 856 agents, spawnStorm 8 100 a storm, tilemap 96 queriers, tilemapMap 256 tiles |
| Pre-render | animatedSprite 210 000, bunnyMarkRoam 480 000, bunnyMarkRoamSorted 390 000, keyedPack 340 000, painterSort 290 000 |
| The renderer's CPU | bunnyMark 480 000, painterMove 300 000, particleEmit 6 550 shots |
| Misc | bulletStorm 115 712 bullets |
| Lighting | lampShadowLamps 3 444 lamps |
| The GPU (drawn frames under 59) | gpuParticles 5 700, lpcBlast 150 (crowd), mistyField 800 000, selfShadow 6 800, sunShadowMap 8 100 |
| Memory | lpcCrowd 179 000 characters: past it the scene does not load (the engine block and Box2D's memory pass 2 048 MB; N-685, E-678) |
| Nothing up to the knob's max | bigWorldCull and bigWorldCullStatic (1 048 575 sprites), decalStamp (resolution 3.4), liquidFun (water 8), spotLight (4 096 cars) |

What the cells change:

- **The Radeon iGPU** draws the limit wherever lights, shadows or many pixels are drawn: selfShadow 150-200 against
  6 800, sunShadowMap 1 700-2 000 against 8 100, spotLight 848-1 104 against 4 096 (the GTX holds the max),
  lampShadowLamps 1 568-2 104 against 3 444, gpuParticles 2 150-2 200 against 5 700, bunnyMark 110 000-125 000 against
  480 000. predatorHeavy, predatorShadows, predatorShadowLights and mistyField do not draw 59 frames even at their lowest
  load (33-51 drawn). Where a worker is the limit, the Radeon's capacities are the GTX's (boids 85 000-107 000, nav
  24 320-26 624, freeBodies 62 000-81 000).
- **WebGPU against WebGL**, on the GTX: the same within noise for most scenes. Larger gaps: bulletStorm 155 648 against
  115 712 and depthSort 92 000 against 46 200, both limited by a CPU worker the backend does not touch (misc, logic0),
  so the gap is the run's and not the backend's (depthSort's logic0 took 11.4 ms at 46 200 on the GTX with WebGL and
  8.7 ms at 70 600 on the Radeon). The stage-4 kit runs depthSort again on current main. On the Radeon, WebGPU held
  half WebGL's water in liquidFun (4 against 8; physics broke, p99 18.6 ms) and two thirds of bulletStorm's bullets (misc).

## What the edges were spent on (the kit at the pin, GTX WebGL)

At the pin the kit ran on four scenes before the map stopped for the barrio (the rest ran on current main: stage 4, at the end):

- **animatedSprite** (210 000): pre-render is the last to finish in 91 % of frames, 738 ms/s busy:
  `persist_frame` 66 %, `persist_plain` 21 %, `collect_plain` 11 % (all WebAssembly). No garbage, all TurboFan.
- **ballsHeavy** (19 000): physics in 92 % of frames; Box2D's solver (wasm-function[38]) 41 %, [313] 13 %; the pool
  threads' wait ([109]) is counted as busy.
- **bigWorldCull, bigWorldCullStatic** (1 048 575, the max): pre-render at 6.1 and 3.4 ms; nothing near the edge.

## Since the pin

The map measures the engine of 85dde271 (2026-12-16) in every cell. Since then, main took changes that move some of
these edges: logic's frame hand-off copies only what moved, in WebAssembly SIMD and by column group (E-692, E-697,
E-699: bunnyMark's logic −18 % and −13 %), children under still parents and still bodies cost no copy (E-698, E-695),
a still world's copy reads only its marks (E-701), pre-render stopped walking every row for a drawn pose (E-702),
each column a line apart (E-691), Box2D's thread count by default half the logical CPUs (E-663), and a cached
worldRect layer scrolls under a moving camera (E-703). The table is the pin's; stage 4's kit ran on current main (below).

## Stage 4: the kit on current main (2026-12-21, GTX 1650, WebGL)

The kit ran again at each GTX WebGL edge on main of 2026-12-21 (5cf4e786, before E-704), 23 scenes, with the capacity
search first (the load column is that search's last good load). The rule (BACKLOG_END_PLAN, stage 4): a change only
where one engine function in JavaScript holds the edge's worker; a WebAssembly kernel, Box2D or the scene's own code is
written here and gets no row.

| scene (load) | the edge | where the worker's time goes | what it got |
|---|---|---|---|
| nav (25 856 agents) | logic0 | `_isPendingRequestFresh` 58 %: a `performance.now()` per waiting agent | **E-704**: the frame's wall time. Logic −68 %, 25 856 → 101 888 agents |
| particleEmit (6 550 shots) | renderer | `gpuParticleCalls._list` 63 %, `_look` 16 %: the ring's list rewritten and sent from the first call that ended | E-705 rejected: the list as a queue on the ring (E-674's item 3) moved nothing (−3.9 %, then +0.2 %), because a shot's muzzle calls (50 ms) end before older spark calls (up to 100 ms) |
| tilemap (96 queriers), tilemapMap (256) | logic0 | `getTileId` 80 %, 1.58 million lookups a frame at about 7 ns each | nothing: no game asks that many (E-142 rejected, E-83 answered) |
| lampShadow (83 500 walkers) | logic0 | the scene's `tick` 70 % | nothing: scene code |
| depthSort (46 200 people) | logic0 | the scene's stroller 38 %, logic's tick dispatch 26 % | nothing: scene code and the per-entity call |
| spawnStorm (storm 8 100) | logic0 | spread over the spawn path, nothing over 7 % | nothing (E-657 parked by the owner) |
| boids (80 000) | spatial | `gather_batch_u32` 38 %, `rebuildOwnedRows` (JS) 27 %, `publish_batch_agg_u32` 22 % | the JS → WebAssembly plan |
| bulletStorm (115 712) | misc | `bullet_tick_lean_slots32` 73 %, the pool's `_find*` scans (JS) 16 % | the JS → WebAssembly plan |
| lampShadowLamps (3 444 lamps) | lighting | `stamp_light_range` 63 %, `stampLightOrder` (JS) 14 % | the JS → WebAssembly plan |
| painterMove (300 000) | renderer | `reinsert_simd_inplace` 58 % | nothing: a SIMD kernel |
| animatedSprite, bunnyMarkRoam(Sorted), keyedPack, painterSort | pre-render | `persist_*`, `collect_*`, `emit_rows`: 95 % or more in WebAssembly | nothing: SIMD kernels |
| neighborAggregates, stationarySpatialWide | spatial | `gather_batch*`, `publish_batch*` | nothing: SIMD kernels |
| ballsHeavy, freeBodies, predator, predatorHeavy, predatorNight | physics | Box2D's solver and island work, every pool thread busy | nothing here: Box2D |

No scene made garbage a frame worth a collection (the most: logic0's 26 KB a frame in predator), and no function with
self time deopted in the steady state. One tier note: `texRangeGl` (the GPU ring's texture upload) runs in Maglev,
4 % of particleEmit's renderer. depthSort held 46 200 people here against 92 000 on WebGPU in the map: logic0 is its
limit on both, by its p99 (19 ms) with the thread busy 558 ms a second, so the gap is the run's tail and not the backend.
