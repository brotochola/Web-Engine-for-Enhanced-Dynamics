# Finishing the backlog: the plan of 2026-12-16

Asked for by the owner on 2026-12-16, after v0.22.0: "terminar el backlog (lo que no es importante, estacionado o
cerrado explicando por qué), no optimizar cosas que en mi compu tardan 3 ms, medir todo con escenas de estrés para cada
caso". Written, not started: each stage starts on the owner's word. It holds every open and parked row of the register
on this date (21 open, 12 parked), the bunnyMark levers left by E-675, and what is left of the outside architecture
review (`reports/ARCHITECTURE_REVIEW_2026-12-14.md`, called "the review" below).

## The rules of this plan

1. **Every row ends.** Done, parked with the event that reopens it, or closed with the reason. No row stays open
   because nobody decided.
2. **Only edges count.** A speed change is worth doing only where it moves an edge: a stress scene's capacity (the
   largest load at which the renderer draws ≥ 59 frames a second and every worker's own work a frame has p99 ≤ 16.7 ms),
   or the drawn frames of a scene already past its edge. A worker at 3 ms that gets 10 % faster is at 2.7 ms, still far
   under 16.67 ms: no row is opened for it, and a row whose only gain is of that kind is closed.
3. **Measured where it is the limit.** Each speed item is measured on the stress scene where its worker or its GPU pass
   is what breaks first: bunnyMark, keyedPack, LPC Blast (heavy), Misty Field, a heavy Predator, and the scenes in
   `profileSceneSweep.mjs`'s `STRESS` list. Plain Predator stays a regression guard, never the ruler.
4. **Every number names its GPU and its backend** (GTX 1650 = the installed Chrome; Radeon = Playwright's Chromium;
   WebGL and WebGPU).
5. **Records the same day**, one per sitting, with the numbers that decided it.

### How a measure is judged here

- **Capacity** (`tests/bench/runCapacity.mjs`, `--rev` per side, alternated a/b/a/b): for effects of 10 % or more. Its
  noise is large: the same build read 405 000 and 460 000 bunnies on 2026-12-16 (R-2906). A change wins on capacity
  only when both of its runs are above both of the base's.
- **A fixed load just past the edge** (ABAB pairs, `runPredatorAbab.mjs` or the integrated runner with the scene's
  query): for effects of 3 to 10 %. Judged on the drawn frames and on the limiting worker's p99 and
  `STEP_MS − WAIT_MS`. An A/A of that scene and load first, so the bar is that scene's own noise.
- **GPU**: `glFrameRecorder.mjs --gpu-draws` (WebGL), `webgpuFrameRecorder.mjs`, `gpuPassAbab.mjs`: ms per pass.
  Pictures compared on both GPUs (`compareCaptures.mjs`); anything that moves on screen also filmed (`filmScene.mjs`).
- **Guards**: a kept change is run again at the edges of the scenes it can touch, and none of them may drop.
- **Not speed** (bugs, API, code health): the suites, the demos' tests, and one scene that shows the change.

## What we already know about the edges (2026-12-16, GTX 1650, WebGL, 1920 x 1080)

| Scene and load | Drawn | Limit | Workers (STEP_MS) |
|---|---|---|---|
| bunnyMark 595 000-620 000 | 57-59 | Pixi's own frame, p99 15-18 ms | renderer 12.8, pre-render 6.1, logic0 5.1 |
| keyedPack 385 000 | 60 | pre-render's p99 | (R-2908) |
| LPC Blast `crowd=500&autoblast=400&mega=1&zoom=1&lamps=24&shadowsPerLight=192` | 38 | the GPU | renderer 4.1 (p99 11), the rest under 1 |
| Heavy Predator `light3d=1&hour=22&lightingRes=1&shadowRes=1&shadowLights=96&shadowsPerLight=1024&lightInterval=1&crowd=2` | 60 | none | spatial 4.8, renderer 4.7, pre-render 4.0, physics 3.7, lighting 2.5 |
| Misty Field `people=4000&mist=100000&grass=150000&zoom=1` | 60 | none | renderer 2.3, logic0 1.3, the rest under 1 |

On the Radeon (WebGL): heavy Predator draws 37 and LPC Blast heavy 12.5, both GPU-limited. So, by rule 2, today the
CPU only matters in bunnyMark and keyedPack; LPC Blast and the Radeon are GPU questions; Misty Field and heavy Predator
on the GTX do not stress anything yet.

## Stage 0: small closings (no sitting, or one short one each)

| Row | What to do | Why | What to touch | What to measure |
|---|---|---|---|---|
| E-666 (a sync query mid-step waits for the whole step) | The owner chose option 3 on 2026-12-16: the guide says, with numbers, how long a sync query can wait. Option 1 (service points inside Box2D's step) is rejected. Option 2 (an answer with no wait, a frame later) is DX-QUERYHOOK, stage 5. Then close E-666. | No demo sends sync queries; the `...Async` calls exist; the wait comes with a function that answers at once. | `docs/guide/PHYSICS.md`, `RAYCASTING.md`, `LIQUIDFUN.md`, the JSDoc of `Box2d.queryAABB`, `overlapCircle`, `castRayAll`, `rayCast` and LiquidFun's in `types/weed.d.ts`. | Nothing new: the numbers are on record (liquidfunQuery: logic waits 5.34 ms a frame against 1.28 ms in v0.20.0, R-2884). |
| E-671 (SwiftShader's WebGPU lost on CI) | measure:all runs destructibleTerrain, gearChain and ySortOverlay with `?renderer=webgl` on CI. | measure:all reads nothing in those three today. | measure:all's scene entries for CI. | The next measure:all reads all three. |
| E-672 (bake-time deopts) | Time the bake of the five scenes; close if each is under 300 ms, else one loop over the pixels per pass, with a parity test on a real atlas. | Load time, not a frame's: it only matters if a player waits for it. | The bake functions named in the row. | One load of each scene, the bake's ms from the page's log. |
| E-660 (WebGPU builds the landing pipelines at the first landing) | Measure first; fix only if the first landing makes a hitch longer than one frame. | A hitch at the first blood is visible; anything shorter is not. | `src/render/webgpu/` (the pipelines built ahead). | landingScene on WebGPU from its start: the frame gap at the first landing. |
| N-671 (a sprite drawn once with an animation its sheet lacks) | One 10-minute Predator run, `crowd=2.5`, with warnings logged. Seen: find the slot's class and fix. Not seen: close as not reproduced. | Seen once in 7 runs; the warning names the entity, so a repeat can be traced. | `src/workers/preRenderWorker.js` if it shows. | The warnings of that run. |
| E-524 (no sitting on a tile-based phone GPU) | Close: answered by DX-ANDROID's sittings on the Moto g84 (R-2774 to R-2806). | The sitting it asked for happened; what it found is in PHONE_PLAN.md's rows. | Nothing. | Nothing. |
| E-659 (Predator's decal pages, 0.16 ms) | Close. | Rule 2: 0.16 ms in a renderer far under budget. | Nothing. | Nothing. |
| E-606 (the clip table's video memory) | Close. | No scene runs short of video memory. | Nothing. | Nothing. |
| E-478 (indexed collider fans) | Close. | It draws the collider fill batch; no edge is limited by it. | Nothing. | Nothing. |
| measure:all v0.21.0 against v0.22.0 | Read, save (`scripts/measures.mjs save`) and record. | Every release gets one. | Nothing. | Running on GitHub since 2026-12-16 19:05. |

The parked rows the owner parked himself stay parked: DX-TREEHEIGHTS, DX-BARRIOSTREETS, AU-9 and DX-PIXIUPSTREAM
(that one is looked at again after stage 6.6). E-592 (pre-render's keyed pack made exact) stays parked: it only pays
for a game that sets `packGpuSprites: 'preRender'`, and none does.

## Stage 1: the map of edges (measurement only)

**Why.** Rule 2 needs to know, for each stress scene, what breaks first. Today we know it for five scenes on one GPU
and one backend. This map decides which rows below are worth doing, and gives the review's question 2 (WebGPU alone?)
its data.

**What to touch.** One commit of measurement tools only: capacity entries in `runCapacity.mjs` for LPC Blast (knob
`crowd`, with `autoblast`, `mega`, `lamps` and `shadowsPerLight` fixed), Misty Field (the knob that stresses it, found
first: `people`, `mist` or `grass`, since at today's load nothing is above 2.3 ms) and a heavy Predator (knob `crowd`,
with the heavy light query above).

**What to measure.** For each scene below, on the GTX with WebGL and with WebGPU, and on the Radeon with WebGL and with
WebGPU:

- the capacity, and what breaks at the first load above it (which worker's p99, or the GPU when the drawn frames
  fall with every worker under budget);
- one CPU trace of the limiting worker at the edge, when it is a worker;
- one recording of the GPU's passes at the edge, when it is the GPU.

The scenes: bunnyMark, keyedPack, LPC Blast heavy, Misty Field, heavy Predator, predatorCrowd, lampShadowStressScene,
sunShadowMapStressScene, selfShadowStressScene, liquidFunStressScene, bulletStormScene and spawnStormScene.

**Output.** A table in `reports/` with each scene's edge and limit per GPU and backend, and a record per sitting. A
row below that the map shows is no one's limit is closed with that reason.

## Stage 2: bunnyMark: Pixi's frame and the bytes per bunny (E-675's next step)

**Why.** It is the one scene where a CPU worker is the edge: Pixi's frame (12.8 ms, p99 15-18 ms at 595 000) breaks
it. Two levers: a shorter Pixi frame at this load (A), and fewer bytes uploaded per bunny (B, today about 27 bytes a
bunny a frame: 16 of pose, about 12 of the opaque pass's rows; about 15 MB a frame). B also feeds A, and B is one of
E-669's levers (less data crossing from its writer to Pixi).

**2.0, before any code.**
- A CPU profile of the Pixi worker at 595 000, on both GPUs: how its 12-13 ms split between the pose diff, the poses
  texture, the opaque rows kernel and its upload, and the WebGL calls. It was never profiled.
- The bytes uploaded per buffer per frame (`glFrameRecorder.mjs`), to confirm what the code suggests: the opaque rows
  (about 6.7 MB) are sent again every frame unchanged (no version check before the upload).
- Chrome's GPU process time (a Chrome trace), because uploads cost there and no `STEP_MS` sees it.
- The premise of each lever written in the register before code: what it costs today, the gain expected, the edge it
  should move.

**2.1, B1: the opaque rows sent only when they change.** Only if 2.0 confirms it. Cheap, the picture stays bit for
bit (a golden test), about 45 % of the bytes. Touches `src/render/instancedSpriteBatch.js` (the opaque keyed buffers'
upload) and its kernel's caller.

**2.2, A: Pixi's frame, where the profile points.** Splitting `PixiRenderer` along its inputs (the review's F2) goes
with it when the profile points at a part that has its own input.

**2.3, B2: a smaller pose (16 bytes to 6-8).** Only if B1 and A leave Pixi the limit. It trades precision: films
compared on both GPUs, at the far corners of a large world.

**What to measure for each.** bunnyMark's capacity a/b/a/b on the GTX (WebGL and WebGPU) and the Radeon; ABAB at
595 000 (drawn frames, Pixi's p99 and step); the bytes a frame (B's direct proof); Chrome's GPU process time. Guards:
keyedPack, LPC Blast heavy and heavy Predator at their edges.

## Stage 3: LPC Blast: its GPU edge, then E-674

**Why.** At its heavy load LPC Blast draws 38 frames on the GTX and 12.5 on the Radeon, with Pixi at 4.1 ms: the GPU
is the limit, so E-674 (the renderer's 1.5 ms of landing lists) moves nothing today.

**What to do.** Record its GPU frame pass by pass at the edge (shadow casters of 24 lamps with 192 shadows each, decal
stamps, landings, sprites, the light). The biggest pass gets a row of its own, with its premise. E-674 is done only if
the map shows LPC Blast's renderer as its limit at some load; otherwise it is closed with that reason.

**What to measure.** GPU ms per pass on both GPUs and both backends; drawn frames at the edge; capacity.

## Stage 4: Misty Field

Stage 1 finds the knob that stresses it and its limit. If it is a worker or a GPU pass, it gets a row with its premise
and is measured like stage 2. If nothing in it breaks before another scene's limits do, nothing is done there.

## Stage 5: queries with no wait, and the rows that wait for the map

- **DX-QUERYHOOK** (E-666's option 2: the answer a frame later, through a method of the entity, with nothing
  allocated a query). The owner approves the shape first: the hook's name, whether it needs a tag component like
  `CollisionListener`, the request id, the result buffer. Then the code: physics' query slots and its async service
  (`src/box2d/`), the hook's dispatch in logic, `types/weed.d.ts`, the guide. Measured on liquidFunQueryStressScene
  and rayStressScene: logic's wait a frame (5.34 ms today with the sync calls, about 0 expected), the heap a frame
  (0 bytes a query), physics' step no worse.
- **DX-GRIDQUERY** (WeedJS's own queries as good as Box2D's). A parity test of `Ray` and the Grid against Box2D's casts
  and queries on the same bodies (turned polygons, chains, filters); the gaps listed for the owner; then a box query on
  the Grid (its name and signature approved first). Measured on queryAabbStressScene and rayStressScene: queries a
  frame at 60 against Box2D's sync and async calls.
- **E-657** (logic0's lists kept by the MiscWorker): done only if the map shows logic0 as a limit (bunnyMark's logic0
  is 5.1 ms at 620 000, spawnStormScene unknown). Otherwise parked, the owner's option (c).
- **E-663** (engine threads under the cores' count): moved to the phone plan. On the PC a fixed lower count lost
  capacity (R-2873); a count by load only saves CPU and battery, which is a phone's concern.

## Stage 6: the rest of the review (correctness and code health)

Already done from the review: F1 (N-657), F5 (N-666), F6 (gone with DX-GPUDECALS), F7 (N-658), F8 (N-659), F9 (N-660),
part of F4 (N-663), part of F10 (DX-APIUNITS, `emit` throwing on an unknown key, the internals out of `WEED`), part of
F12 (N-668: CI builds the bundle and opens a browser), part of F13 (DX-GPUDECO, N-669).

1. **The review's question 3: do the inputs stay together?** Film a fast entity with a `follow` trail, a mesh and an
   attached decoration, with the workers at 30 Hz (`sceneFixedFps=30`) and at 60, on both GPUs (`filmScene.mjs`). It
   matters more now: E-661 and E-675 put more frames between the renderer's inputs. If they come apart, a bug row.
2. **F13, the spins left.** The seqlock writers and the Box2D command ring's lap wait spin with no bound; they take a
   bounded spin and then `Atomics.wait`, as `src/util/wordLock.js` does. It matters on phones (more threads than
   cores). Measured: predatorCrowd and bunnyMark capacities unchanged; a test that a held lock sleeps.
3. **Question 2: WebGPU alone?** The owner's decision, from stage 1's two backends and the phone. On record against
   it today: E-656 (WebGPU costs Predator 2.5 times WebGL's GPU cycles on the Adreno 619). If it is not WebGPU alone,
   the middle route is WGSL written by hand and GLSL generated at build time (naga or tint), a plan of its own.
4. **F4, one schema per shared layout.** A build step writes the JS constants, the C header, the GLSL and WGSL blocks
   and the physics host's prelude from one file. First the particle record, the kernels' column tables and the
   component schemas the physics host copies. With N-303's CR-39 (the Box2D glue as an ES module, the review's
   question 6): if Box2D runs as a module worker, the `src/box2d/*Impl.js` twins and the hand-kept schemas go.
   Measured: suites and bundles; no run-time change.
5. **F2 and F11, the big classes.** `PixiRenderer` split along its inputs (after stage 2's profile), `PreRenderWorker`
   (N-256), `GameObject._spawnAt`. Each commit keeps the renderer's and pre-render's edges (bunnyMark, keyedPack).
6. **F3, the Pixi patches.** Each patch family and `src/render/webgpu/frameEncoder.js` switched off at the stress
   edges: one that moves no edge goes (less code, an easier Pixi upgrade). DX-PIXIUPSTREAM is looked at after.
7. **F12, tests on source text.** The ones that read `src/` become ESLint rules on the syntax tree or behavioural
   tests; the ones that pin a comment or a deletion go.
8. **F10, the API left (each needs the owner's word).** The emitter's `with*` chain, whose state leaks into the next
   emit when a branch skips one, becomes explicit arguments; a sound's `channel` and the messages' "bus" get one name;
   `maxParticles` says it is per thread; a direct write to a world decoration's columns either draws or is not
   possible (checked first after DX-GPUDECO).

N-303 (less code) takes what is left of it into 4 to 6 (CR-17's shader fetch table, CR-5's and CR-21's pre-render
pieces, CR-39). E-664 (the light's early part in Pixi, which lost its reason): removed in 6.6 if heavy Predator's edge
does not move; E-406 (the light3d pass's register use): reopened only if the map shows that pass as a GPU edge,
otherwise closed.

## Stage 7: DX-BARRIOS' final pass (the owner's order of 2026-12-14: after the review's plan)

Buenos Aires (Parque Chas) with the same method: a load knob, its edge on both GPUs, traces of what limits it, and only
that optimized. With it DX-FACESBENCH and the relief map left in DX-MAPSBENCH.

## Stage 8: the phone plan, when the owner says

`PHONE_PLAN.md` as it is: N-661, N-662, DX-PHONEFPS, E-653, E-654, E-655, E-656 and E-523, with E-662 (each light on
its own frame) and E-663 (threads by load) moved into it. DX-ANDROID stays open as its umbrella.

## Every row, at a glance

| Row | Ends in |
|---|---|
| E-666 | Stage 0: the guide with numbers (option 3), closed; option 2 is DX-QUERYHOOK |
| E-671, E-672, E-660, N-671 | Stage 0: done or closed after one short measure |
| E-524, E-659, E-606, E-478 | Stage 0: closed |
| E-675's next (bunnyMark A and B) | Stage 2 |
| E-674 | Stage 3, only if LPC Blast's renderer is its limit; else closed |
| DX-QUERYHOOK, DX-GRIDQUERY | Stage 5, shapes approved first |
| E-657 | Stage 5, only if logic0 is a limit; else parked (c) |
| E-663, E-662 | Stage 8 (the phone plan) |
| E-406, E-664, N-303 | Stage 6 |
| DX-BARRIOS | Stage 7 |
| DX-ANDROID, N-661, N-662, DX-PHONEFPS, E-653, E-654, E-655, E-656, E-523 | Stage 8 |
| E-592, DX-TREEHEIGHTS, DX-BARRIOSTREETS, AU-9, DX-PIXIUPSTREAM | Stay parked (the owner's, or no game uses it) |
