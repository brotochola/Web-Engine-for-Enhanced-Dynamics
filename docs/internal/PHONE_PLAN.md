# WeedJS on phones: one game on phones and PCs (DX-ANDROID's plan)

Made with the owner on 2026-12-14, after the phone's measurements (DX-ANDROID,
[the report](./reports/ANDROID_MEASURE_ALL_2026-12.md), R-2768 to R-2806). **Saved, not started: the owner starts it
in a few days.** Nothing in it is built yet.

## What the phone taught (Moto g84, Adreno 619)

- **The screen sets the rate.** Android holds Chrome at 45 or 60 Hz; no web API asks for 30. A page can only pace itself.
- **Predator is CPU-bound.** The page uses 3.4 of 8 cores at top clocks; 11 busy threads share 8 cores and the busiest
  spend half their time on the small ones (R-2798). On WebGL the GPU is busy under half the time at a low clock (R-2806).
- **The whole scene at 30** halves the CPU, saves 17 % of the battery and keeps the touch (R-2796), but its frames are
  uneven: about 3 in 10 reach the screen 33 ms after the last (N-661).
- **main's governor sticks at its last level** (N-662); fixed on branch `dx-android-profile`.
- **GPU:** the opaque pass cuts bunnyMark's GPU cycles 5.8x and costs Predator nothing (E-502, R-2806); WebGPU costs
  Predator 2.5x the GPU cycles of WebGL; the lamps' atlas clear is about 0.9 ms a frame (E-653); Predator's shaders wait
  on texture fetches 17 % of the time.
- **What does not help:** Box2D or logic thread counts (R-2791, R-2800, R-2801); the light's levers buy least in Predator
  (R-2795).

## The owner's decisions (2026-12-14)

1. **Lowering to 30 holds the whole scene** (logic, physics, every worker), not only the drawing.
2. **One governor for every device, choosing by what limits the frame**, not a fixed phone profile.
3. **E-502: the opaque pass goes on for Adreno on WebGL only.** Mali and Apple remove hidden surfaces themselves and
   are unmeasured: they stay as they are.
4. **`dx-android-profile` merges** (renderScale 'auto', autoQuality 'auto', N-662's fixes).

## The idea: the governor lowers what limits the frame

Today (`src/render/qualityGovernor.js`, `src/render/pixi/renderQuality.js`) it steps down under `autoQualityMinFps` (55)
in one order: the light at half resolution, the light every other frame, the frame at 3/4, then 1/2. That order fits a
GPU limit; this phone's limit is the CPU.

- **CPU-limited** (the workers' `STEP_MS − WAIT_MS` against the frame's interval): first the frame rate, to a divisor of
  the screen's (60 → 30; 90 → 45 → 30; 120 → 60 → 40 → 30). It is the only lever that frees CPU.
- **GPU-limited** (frames in flight, E-97's `GpuFramePacer`): first the pixels (renderScale), then the light.
- **Every step is measured, and undone when it buys nothing** (already on the branch).
- A phone is known by its GPU class (`src/render/gpuClass.js`: 'tiled'), never by the user agent.

A strong PC never steps down; a laptop's integrated GPU loses pixels; a phone loses frame rate.

## Work, in order

### Stage 1: fixes every device gets
1. **N-661, steady held rates.** The renderer draws on the screen's refreshes (requestAnimationFrame in the worker) and
   skips refreshes to hold a rate that divides the screen's, instead of its own timer. Files:
   `src/workers/abstractWorker.js` (`scheduleNextFrame`), `src/workers/pixiWorker.js` (its ticker, `GpuFramePacer`),
   `src/util/fixedRate.js`. Measure: SurfaceFlinger's frame gaps on the phone (`tests/bench/android/perfettoRead.mjs`), 9
   in 10 at 33 ms at 60 and 90 Hz; the frame recorder on the PC.
2. **N-662: merge `dx-android-profile`** (`git merge --no-ff`): `test:node`, `test:demos`, and a Predator ABAB against
   main first. Measured on the phone already (R-2776, R-2786).
3. **E-502 on Adreno and WebGL:** `opaquePassSuits` (`src/render/opaquePass.js`) turns the pass on where the maker is
   Qualcomm and the backend WebGL (`gpuVendorOf` exists); `gpuClass.js`'s note that Adrenos remove hidden surfaces
   themselves is corrected. A unit test of the rule, a phone ABAB with the profiler's counters, captures on both PC GPUs.

### Stage 2: the governor lowers the frame rate (an API change: the owner approves the key)
4. **DX-PHONEFPS.** On a CPU-limited frame the first step is a rate that divides the screen's, for the whole scene. A new
   config key (the lowest rate the governor may hold; proposed 30), its name and default approved by the owner before
   the merge; the rate readable by the game like `AutoQuality.level`. Measure: 10 minutes each of Predator, car,
   selfShadow and bunnyMark on the phone (fps, gaps, watts, levels, heat); on the PC (GTX 1650 and the Radeon) that it
   never steps down without cause.
5. **Heat:** whether Chrome on Android has the Compute Pressure API (`PressureObserver`, 'cpu'); one line on the phone.
   If it has, the governor can step down before the phone heats.

### Stage 3: the phone's GPU (no API change)
6. **E-653:** the lamps' atlas cleared and drawn only where lamps in view use it.
7. **E-523:** depth and stencil no later pass reads discarded on tiled GPUs (`invalidateFramebuffer`; WebGPU's
   `storeOp: 'discard'`).
8. **E-654:** half precision (mediump) in fragment shaders where the picture does not change (Qualcomm's guide:
   "maximize half precision"); 39 of the engine's 40 shaders declare highp.
9. **E-655:** Predator's texture-fetch stalls: mipmaps used when zoomed out (`atlasMipmapFilter`), then compressed
   atlases (ASTC on phones needs another format on PCs, so a transcoder): research.
10. **E-656:** why WebGPU costs the Adreno 2.5x WebGL's cycles. WebGL stays the default backend.

### Stage 4: the CPU (every device)
11. The usual CPU lane, measured on the PC and confirmed on the phone: spatial (0.6 of a core), Box2D (a fifth of its
    main thread waiting on its task threads), pre-render's `collect_sprites_aloft`, logic's directions.

### Stage 5: the guide and the routine
12. **A guide page, "Games on phones":** zoom 0.5 to play, 0.35 at most for action, 0.25 for an overview only; about half
    Predator's crowd at 30; WebGL, renderScale 'auto', autoQuality; touch.
13. **The phone in each release's measure:all**, with the profiler's table (the owner present for the pairing).

## The owner's three ideas, answered

- **The light at 30 as a governor step:** it exists (level 2, `lighting.updateInterval`); it stays, after the rate and
  the pixels, because in Predator it buys least.
  - The lighting worker (E-563, `LIGHTING_WORKER_PLAN.md`) changes what that step saves. The shadows' and walls' CPU
    work no longer runs in pre-render: a thread of its own does it, one or two frames behind the sprites. So on a
    phone the step saves that thread's work and the GPU's.
  - A shadow at interval N is up to N + 1 frames old: 3 at the step's 2.
  - The renderer draws the lamps' map on one frame of N and the light pass on the next. Measure the phone's drawn
    frames by their parity at the governor's interval. A loss on the map frames reopens E-662 (each light on its own
    frame of the interval, LW-12).
- **The farthest zoom on phones:** 0.5 to play by touch, 0.35 at most to follow action, 0.25 for an overview. Zooming out
  costs no frame rate; the guide says it, the engine does not impose it.
- **The whole scene at 30:** yes, as the governor's first step when the CPU limits, after N-661.

## Not in the plan

Root (the owner's no); keeping workers on the big cores (the web cannot); fewer workers on phones (measured neutral);
WebGPU as the phone default (2.5x the GPU's cycles).

## How each step is checked

- Suites: `npm run test:node`; `npm run test:demos` when a game sees the change.
- Phone: `phoneBench.mjs` runs, `perfettoRead.mjs` for frame gaps, Snapdragon Profiler for the GPU (the owner drives its
  window; its `sdp.db` is read with node:sqlite), `--power` for watts, 10-minute runs for heat.
- PC: `runPredatorAbab.mjs` as the guard; `gpuPassAbab.mjs` and `compareCaptures.mjs` on the GTX 1650 and the Radeon for
  GPU changes.
- Each step's record in the register, with its numbers.
