# Finishing the backlog: the plan of 2026-12-16

Asked for by the owner on 2026-12-16, after v0.22.0: "terminar el backlog (lo que no es importante, estacionado o
cerrado explicando por qué), no optimizar cosas que en mi compu tardan 3 ms, medir todo con escenas de estrés para cada
caso". The plan was reviewed the same day and the owner answered; this version holds his answer:

- measure more rather than less ("prefiero medir de más y tardar más tiempo", "quiero que midas todo lo posible");
- a stress scene that is missing is made ("si querés hacer nuevas stress scenes, hacelas");
- a bunnyMark whose world is larger than the view, with the camera moving;
- the traces never run on bunnyMark, or on a Predator with more shadows per light: d8, machine code, ANGLE.

Written, not started: each stage starts on the owner's word. It holds every open and parked row of the register on this
date (21 open, 12 parked), the bunnyMark levers left by E-675 (the pacer of frames in flight), and what is left of the
outside architecture review (`reports/ARCHITECTURE_REVIEW_2026-12-14.md`, called "the review" below).

It is written for the agents that will do the work: one who has read this file and `CLAUDE.md` knows, for each item,
why it is there, what to touch, what to run and how the item ends.

## The rules of this plan

1. **Every row ends.** Done, parked with the event that reopens it, or closed with the reason. No row stays open
   because nobody decided.
2. **Only edges count, for gains.** A speed change is worth doing only where it moves an edge: a stress scene's
   capacity (the largest load at which the renderer draws ≥ 59 frames a second and every worker's own work a frame has
   p99 ≤ 16.7 ms), or the drawn frames of a scene already past its edge. A worker at 3 ms that gets 10 % faster is at
   2.7 ms, still far under 16.67 ms: no row is opened for it, and a row whose only gain is of that kind is closed.
3. **A loss is judged as it always was.** Rule 2 is about what is worth doing, never about what may get worse. A change
   of this plan (a refactor of stage 6 above all) that makes any worker 3 % slower or more in its own scene is a
   regression, whether or not that worker is an edge today: a slower machine, a phone above all, has its edge where
   this PC has none. The guards are
   `CLAUDE.md`'s: the owner scene's ABAB for the worker the change touches, the Predator gate for a batch, measure:all
   for a release.
4. **Measured where it is the limit.** Each speed item is measured on the stress scene where its worker or its GPU pass
   is what breaks first (stage 1 says which). Plain Predator stays a regression guard, never the ruler.
5. **Measure more rather than less** (the owner, 2026-12-16). For this plan it goes before "measure economically": the
   whole matrix of stage 1, the whole trace kit at each edge, an A/A before each pair, three runs a side for a
   capacity. A run that costs only machine time is run. What stays: a number on record for the same revision and load
   is quoted, not read again.
6. **A gain must hold in a game's regime.** A change that wins only where nothing changes from one frame to the next
   (a still camera, a fixed draw order) is a benchmark's gain. It is also measured where the camera moves and the
   sprites are sorted by Y (`bunnyMarkRoamStressScene`, stage 1; Predator), and its record says in which regimes it pays
   and that it costs nothing in the others.
7. **The GTX judges, the Radeon is the second reading** (`HOW_WE_MEASURE.md`, "Which GPU ran it"). Every number names
   its GPU and its backend (GTX 1650 = the installed Chrome, `--channel chrome`; Radeon = Playwright's Chromium,
   `--channel chromium`; WebGL and WebGPU). The Radeon is always measured and nothing may get worse on it. A GPU edge
   that only the Radeon has is written in the map with what would lower it; code for it waits for the owner's word,
   because on a weak GPU the first lever is the quality governor, which is the phone plan's.
8. **A stress scene that is missing is made** (the owner, 2026-12-16). A subsystem that no scene can push to an edge
   with one knob gets a scene or a knob, in a tools commit before the measure ("New stress scenes and knobs" below).
9. **What a tool shows becomes a row at once.** A redundant bind, an upload sent twice, a slow pass, a deopt in a hot
   loop: written in the register as a hypothesis the day it is seen, with the number that showed it. It is tested later,
   under rule 2.
10. **Records the same day**, one per sitting, with the numbers that decided it, the loss as plainly as the gain.

### How a measure is judged here

- **Capacity** (`tests/bench/runCapacity.mjs`, `--rev` per side, alternated a/b/a/b/a/b): for effects of 10 % or more.
  Its noise is large: the same build read 405 000 and 460 000 bunnies on 2026-12-16 (R-2906). **Three runs a side, and
  a change wins on capacity only when all three of its runs are above all three of the base's** (by chance alone that
  happens 1 time in 20; with two runs a side it happens 1 time in 6, so two a side is a screen, never a verdict).
- **A fixed load just past the edge** (ABAB pairs, `runPredatorAbab.mjs --scene … --owner …` or `--owner presented`
  where the renderer draws under the page's rate): for effects of 3 to 10 %, and as the second proof of a capacity win.
  Judged on the drawn frames and on the limiting worker's p99 and `STEP_MS − WAIT_MS`. An A/A of that scene and load
  first (`--vs HEAD --hyp-rev HEAD`), so the bar is that scene's own noise. Keep: `CLAUDE.md`'s bar (≥ 3 %, 7 pairs of
  8 or better, load keys within 5 %).
- **GPU**: `glFrameRecorder.mjs --gpu-draws` (WebGL), `webgpuFrameRecorder.mjs --gpu-passes`, `gpuPassAbab.mjs`: ms
  per draw and per pass, on both GPUs. A pass benchmarked alone is not the frame: a gain there must also be seen in two
  scenes. Pictures compared on both GPUs (`compareCaptures.mjs`); anything that moves on screen also filmed
  (`filmScene.mjs`, `filmJumps.mjs`).
- **Garbage**: a change whose reason is allocation (a Pixi patch that removes a frame's garbage, a pooled object) is
  judged by bytes allocated a frame and by GC pauses (`heapSampleWorkers.mjs` with `--warmup-ms 70000`, the trace's GC
  per thread), not by an edge: a pause is a late frame even where the mean never moves.
- **Guards**: a kept change is run again at the edges of the scenes it can touch, on both GPUs, and none may drop.
- **Not speed** (bugs, API, code health): the suites, the demos' tests, and one scene that shows the change.

### The trace kit: what "all the traces" means at an edge

Run at the edge load of the scene, on the revision being studied. "Limit" is the worker or the GPU pass that breaks
first. Every item's output goes in the sitting's record: the numbers, and what they changed in the reading.

| # | Instrument | What it answers | How |
|---|---|---|---|
| 1 | Critical path | Which worker finishes last in most frames, and by how much | `node tests/bench/runFramePhase.mjs` with the scene's flags and `--query` |
| 2 | CPU trace per worker | Self and inclusive ms per function, hottest lines, GC per thread | `pnpm bench:headed:trace-cpu --scene … --scene-export …`, then `pnpm trace:summary <engine_trace.json>` (`--vs` for a second trace) |
| 3 | The sweep's passes | Per worker: self ms per function (`cpu`), KB/s per site (`heap`), tiers, inlining and recompiles (`code`), deopts in the steady state (`deopt`) | `node tests/bench/profileSceneSweep.mjs --pass cpu\|heap\|code\|deopt --only <scene> --query <edge load>` (`summarizeV8Code.mjs`, `summarizeV8Deopt.mjs` read them) |
| 4 | Allocation | Bytes a frame per site, in Chrome's V8 | `node tests/bench/heapSampleWorkers.mjs --scene … --workers … --warmup-ms 70000` (code called once a frame reaches TurboFan after about 50 s) |
| 5 | Machine code (d8) | What TurboFan emits for a hot function: bounds checks left in a loop, boxed doubles, map checks, calls it did not inline | The debug d8 (`D:\perf-tools\v8\debug\v8-debug.exe`) on the kernel built by `tests/bench/d8/build.mjs`, read with `asmD8.mjs` (`--print-opt-code --code-comments --print-opt-code-filter=<fn>`); timings only in the release d8 (`runD8.mjs --release`). For every function over 2 % of the limiting worker's self time |
| 6 | Wasm kernels | Each kernel's tier and code in V8, its SIMD and f32 variants in place | `tests/bench/wasmTierCompare.mjs`, the kernel's own microbench, the debug d8's wasm code print |
| 7 | Hardware counters | Instructions, cache fills and cross-core line moves per JS and wasm function; each thread's real time on a CPU (Chrome's GPU process too), preemptions, migrations | `D:\perf-tools\weed-scripts\`: `wprScene.sh`, `wprPmc.mjs` (`--kind timer` for time), `pmcDiff.mjs`, `cswitchStats.mjs`; counters `TotalIssues`, `DCRefillFromSystem`, `DCRefillFromSystemShared`. Check first that the counters answer (the hypervisor off); `falseSharingAudit.mjs` when they point at shared lines |
| 8 | The GL frame | Every GL call and upload of a frame (bytes per buffer), each draw's GPU time, fill against vertices and setup | `node tests/bench/glFrameRecorder.mjs --scene … --gpu-draws [--probe-scissor <regex>] [--channel chromium]`; it logs the GTX's power state and clock |
| 9 | The WebGPU frame | Each pass's GPU time, the commands of a frame | `node tests/bench/webgpuFrameRecorder.mjs --scene … --query backend=webgpu --gpu-passes` |
| 10 | Chrome's GPU process | What the command stream costs outside the worker (no `STEP_MS` sees it) | `node tests/bench/gpuProcessTrace.mjs --scene … [--decoder]` |
| 11 | ANGLE | The HLSL that ANGLE writes for a program and what the D3D compiler makes of it: instructions, temporaries, texture fetches | `tests/bench/angleHlslDump.mjs`, then `d3dShaderStats.ps1` (PowerShell: outside a sitting). Written for the light pass; stage 1.0 makes it take any program by name |
| 12 | GPU metrics | The GPU's busy share and what its units wait on, when the draws alone do not explain a GPU-limited frame | Nsight Systems (`D:\perf-tools\NsightSystems-2026.6.1`, elevated, Chrome driven over CDP), read from its sqlite export |
| 13 | The picture | That the change draws the same, still and moving | `compareCaptures.mjs --vs <rev>` on both GPUs and both backends, `filmScene.mjs` |

Items 1 to 4 and 8 (or 9) run at **every** edge of the map. Items 5 to 7 and 10 to 12 run where a worker or a pass is
the limit and a row is about to be opened for it, and always on the two cases the owner named: bunnyMark (stage 2.0)
and Predator with more shadows per light (stage 3.2).

### New stress scenes and knobs

- A stress scene lives in `tests/bench/stressScenes/`, uses the public API only, and its header says what it stresses,
  its knobs with their defaults, its primary worker and its load key. Its code is readable: descriptive names, a
  comment where the reason is not obvious.
- One load knob that alone crosses the edge (a count), with a default that keeps today's sittings as they are. A knob's
  name says what it sets (`bunnies`, `shadowsPerLight`), never `n2` or `mode`.
- It joins every list the others are in: `profileSceneSweep.mjs`'s `STRESS`, a `CAPACITY_SCENES` entry in
  `runCapacity.mjs` (so `nightlyCapacity.mjs --set` can run it), and whatever else `rg keyedPackStressScene tests
  scripts` shows.
- Its own commit, before the measure that uses it; `npm run test:node` green.

### How agents work this plan

- **One measurement lane.** One browser at a time on this PC: the agent that measures holds
  `tests/results/SITTING.lock` for all the runs of its sitting (made with noclobber, released only by its holder), on
  AC power (check the battery's state first), with no PowerShell call during the sitting and a visible window tailing
  any long run. A sitting's times come from its result files. Another session or the owner's own Chrome may be
  running: an A/A that reads wide says so, and the sitting waits or says it in its record.
- **Coding lanes in parallel**, on separate files: the scenes and tools of stage 1.0, the guide's text for E-666, the
  CI entries for E-671, the code reading for N-671, the API shapes the owner must approve. Never two writers on one
  file. An agent that needs its own tree makes the worktree by hand (`--rev` and `--pool` do it for the runners), with
  no junction inside a tree that will be removed, and cleans only the exact paths it made.
- **Premise first.** Before any code for a speed item: its row in the register with the number that shows the cost, the
  production caller, the gain expected and the edge it should move. `node scripts/hypotheses.mjs find <words>` first:
  what was already tried is evidence.
- **Commits.** Tools and scenes in their own commit before the change they measure; one change per commit; a
  performance commit's message carries its numbers; no AI trailers; the register only through its tool and alone in
  its commit; `npm run test:node` green (and `npm run test:demos` when a game can see the change); a commit of docs,
  plans or the register needs no suite.
- **The owner decides the API.** An export, a type, a config key or value, a rename: proposed, then coded on his word.
- **Reports.** Per item: the idea, what was done, the numbers, the verdict, and what was lost. Every id named to the
  owner carries its title or a few words of description.

### The owner's decisions this plan waits for

Collected here so no stage stops to ask. Each can be answered at any time before the stage that needs it.

| Decision | Needed by | Until he answers |
|---|---|---|
| DX-QUERYHOOK's shape: the hook's name, a tag component or not, the request id, the result buffer | Stage 5 | **Done**: decided under the owner's delegation and merged (DX-QUERYHOOK kept) |
| DX-GRIDQUERY: the box query's name and signature on the Grid | Stage 5 | **Done**: decided under the owner's delegation and merged (DX-GRIDQUERY kept) |
| F10's leftovers: keep the emitter's `with*` chain (its leak was fixed on 12-14, 5d225769) or make it arguments; take `DecorationPool` out of `WEED` and the types (`channel`, `maxParticlesPerThread` and private decoration columns were done by DX-APIUNITS, R-2816) | Stage 6.8 | **Done**: the chain stays (decided 2026-12-17, delegated), `DecorationPool` out of `WEED` and the types (2026-12-17), the mixer's inside says channel (2026-12-18); API_PROPOSALS_2026-12.md, section 3 |
| WebGPU alone? (the review's question 2) | — | **Answered by the owner, 2026-12-19: both backends stay, the developer picks.** Closed; not asked again |
| Code for a GPU edge that only the Radeon has | After stage 1 | Written in the map; no code (rule 7) |
| E-657 (logic0's lists kept by the MiscWorker) if logic0 is no scene's limit | After stage 1 | Parked, his option (c) |
| The start of stage 7 (DX-BARRIOS' final pass) and of stage 8 (the phone plan) | When he says | Not started |

## What we already know about the edges (2026-12-16, GTX 1650, WebGL, 1920 x 1080)

| Scene and load | Drawn | Limit | Workers (STEP_MS) |
|---|---|---|---|
| bunnyMark 595 000-620 000 | 57-59 | Pixi's own frame, p99 15-18 ms | renderer 12.8, pre-render 6.1, logic0 5.1 |
| keyedPack 385 000 | 60 | pre-render's p99 | (R-2908) |
| LPC Blast `crowd=500&autoblast=400&mega=1&zoom=1&lamps=24&shadowsPerLight=192` | 38 | the GPU | renderer 4.1 (p99 11), the rest under 1 |
| Heavy Predator `light3d=1&hour=22&lightingRes=1&shadowRes=1&shadowLights=96&shadowsPerLight=1024&lightInterval=1&crowd=2` | 60 | none | spatial 4.8, renderer 4.7, pre-render 4.0, physics 3.7, lighting 2.5 |
| Misty Field `people=4000&mist=100000&grass=150000&zoom=1` | 60 | none | renderer 2.3, logic0 1.3, the rest under 1 |

On the Radeon (WebGL): heavy Predator draws 37 and LPC Blast heavy 12.5, both GPU-limited.

What this table does **not** say yet, and stage 1 must:

- **Where the CPU is the limit.** boids (spatial and logic) and plain Predator on its `crowd` knob (physics, spatial,
  logic) are capacity scenes whose edge is a worker by construction, and neither is in the table. No scene of rigid
  bodies, of sorting by Y, of the tilemap or of the navigation is in it either. "The CPU only matters in bunnyMark and
  keyedPack" is not known.
- **Whether bunnyMark's edge is JavaScript or the GPU.** The 12.8 ms is Pixi's whole step, its GL calls included, and
  R-2906 read bunnyMark as GPU-limited on the GTX (a third frame in flight raised its capacity about 20 %). A worker
  that waits inside `bufferSubData` for Chrome's GPU process looks busy. Stage 2.0 answers it before any lever.
- **What heavy Predator's lights cost past today's load**: it holds 60 with 1 024 shadows a light, so its edge on the
  shadows' knobs has never been read (stage 3.2).

## Stage 0: the released version's correctness, then the small closings

The first two are possible bugs in v0.22.0, which is published: they go before any speed work.

### 0.1 Do the renderer's inputs stay together? (the review's question 3)

**Why.** E-661 (the simulation of frame N+1 runs while frame N is drawn) and E-675 (the pacer of frames in flight) put
more frames between what the renderer reads: the poses, the particles, the meshes, the decorations, the camera. If two
of them come from different frames, a trail or a hat lags its owner by a frame's travel. Nothing has filmed it since.

**What to touch.** A new scene, `tests/bench/stressScenes/inputsTogetherScene.js` (tools commit): one entity on a
straight line and one on a circle, both at a speed that makes a frame's lag plain (1 200 px/s is 20 px a frame), each
with a particle trail that follows it (`follow`), a mesh, an attached decoration and a light; the camera follows one of
them. `?still=1` for the captures.

**What to measure.** `filmScene.mjs` and `filmJumps.mjs`, with the workers at 60 Hz and at 30 Hz (the runner page's
`sceneFixedFps`), on both GPUs and both backends. Per filmed frame, the offset in pixels between the sprite and each
thing attached to it, and between the camera and its target.

**How it ends.** Every offset constant from frame to frame (within 1 px): answered, the film linked in the record. The
light may be one or two frames late by design (E-563, the lighting worker): its lag is written down, not a bug. Any
other offset that changes: a bug row, fixed with a test before stage 2 starts.

### 0.2 N-671 (a sprite drawn once with an animation its sheet lacks)

**Why.** Predator warned once in 7 runs: `[PRE_RENDER] no global anim for sheetId=1 animState=31 entity=40500`. A
sheet and an animation that do not belong together smell of a slot read while it is recycled, the same family as 0.1.
One run that does not see a 1-in-7 event proves nothing.

**What to do, in this order.**
1. Read the code: every writer of a slot's sheet and of its animation state (spawn, despawn, the recycle of a slot, a
   change of animation), the order they write in, and where pre-render reads the pair. Is there a window where it sees
   the new entity's sheet with the old one's state? Did E-661 widen it?
2. If the reading finds a window: a behavioural test on real code (`tests/bench/workerHarness.mjs`) that puts the
   recycle between the two reads, then the fix.
3. Whatever the reading says: 20 Predator runs at `crowd=2.5` with the warnings counted (20 runs see a 1-in-7 event
   with 95 % chance), and one 60-minute `soak.mjs`.

**How it ends.** Fixed with its test; or closed as not reproduced only when the reading shows no window **and** the 20
runs and the soak are clean. The warning stays in the engine and names the entity: seeing it again reopens the row.

### 0.3 The small closings

| Row | What to do | Why | What to touch | What to measure |
|---|---|---|---|---|
| E-666 (a sync query mid-step waits for the whole step) | The owner chose option 3 on 2026-12-16: the guide says, with numbers, how long a sync query can wait. Option 1 (service points inside Box2D's step) is rejected. Option 2 (an answer with no wait, a frame later) is DX-QUERYHOOK, stage 5. Then close E-666. | The `...Async` calls exist; the wait comes with a function that answers at once. | `docs/guide/PHYSICS.md`, `RAYCASTING.md`, `LIQUIDFUN.md`, the JSDoc of `Box2d.queryAABB`, `overlapCircle`, `castRayAll`, `rayCast` and LiquidFun's in `types/weed.d.ts`. | Nothing new: the numbers are on record (liquidfunQuery: logic waits 5.34 ms a frame against 1.28 ms in v0.20.0, R-2884). The guide's examples must run. |
| E-671 (SwiftShader's WebGPU lost on CI) | measure:all runs destructibleTerrain, gearChain and ySortOverlay with `?renderer=webgl` on CI. | measure:all reads nothing in those three today. | measure:all's scene entries for CI. | The next measure:all reads all three. |
| E-672 (bake-time deopts) | Time the bake of the five scenes; close if each is under 300 ms, else one loop over the pixels per pass, with a parity test on a real atlas. | Load time, not a frame's: it only matters if a player waits for it. | The bake functions named in the row. | Three loads of each scene on each GPU, the bake's ms from the page's log. |
| E-660 (WebGPU builds the landing pipelines at the first landing) | Measure first; fix only if the first landing makes a hitch longer than one frame. | A hitch at the first blood is visible; anything shorter is not. | `src/render/webgpu/` (the pipelines built ahead). | landingScene on WebGPU from its start, on both GPUs, five starts each: the frame gap at the first landing. |
| E-524 (no sitting on a tile-based phone GPU) | Close: answered by DX-ANDROID's sittings on the Moto g84 (R-2774 to R-2806). | The sitting it asked for happened; what it found is in PHONE_PLAN.md's rows. | Nothing. | Nothing. |
| E-659 (Predator's decal pages, 0.16 ms) | Close, "on the PC". | Rule 2: 0.16 ms in a renderer far under budget. Reopens if the phone's map (stage 8) shows the renderer as its limit. | Nothing. | Nothing. |
| E-606 (the clip table's video memory) | Close, "on the PC". | No scene runs short of video memory. Reopens if a phone does. | Nothing. | Nothing. |
| E-478 (indexed collider fans) | Close. | It draws the collider fill batch; no edge is limited by it. | Nothing. | Nothing. |
| measure:all v0.21.0 against v0.22.0 | Read, save (`scripts/measures.mjs save`) and record. | Every release gets one. | Nothing. | Running on GitHub since 2026-12-16 19:05. |

The parked rows the owner parked himself stay parked: DX-TREEHEIGHTS, DX-BARRIOSTREETS, AU-9 and DX-PIXIUPSTREAM
(that one is looked at again after stage 6.6). E-592 (pre-render's keyed pack made exact) stays parked: it only pays
for a game that sets `packGpuSprites: 'preRender'`; it reopens if stage 4's kit on keyedPack names it.

## Stage 1: the map of edges (tools, scenes and measurement; no engine change)

**Why.** Rule 2 needs to know, for each kind of load a game can put on the engine, what breaks first. Today we know it
for five scenes on one GPU and one backend. This map decides which rows below are worth doing, and gives the review's
question 2 (WebGPU alone?) its data.

### 1.0 Tools and scenes first (coding lanes, in parallel with stage 0)

1. **`bunnyMarkRoamStressScene`** (the owner's ask): bunnyMark's bunnies over a world several views large, with the
   camera moving, so the set in view and the draw order change every frame as in a game. Knobs: `?bunnies=` (the
   load), `?view=` (the share of the world the view covers, default 0.25, as `bigWorldCullStressScene`'s),
   `?panSpeed=` (px/s along a closed path, default one view a second; 0 holds the camera still), `?ySort=0|1` (the
   bunnies sorted by Y, default 1). Primary: the renderer and pre-render. Load key: the bunnies in view.
2. **`inputsTogetherScene`** (stage 0.1).
3. **A knob where the load is a constant today**: `bulletStormScene` (bullets alive and spawned a tick),
   `painterSortStressScene` and `painterMoveStressScene` (the sprites), `tilemapStressScene` (the map's size and its
   queriers), `ballsHeavyStressScene` (the balls), `spawnStormScene` (its `storm` stops at 6 000 because the pool is
   8 192: the pool grows with the knob). Defaults stay today's values.
4. **Capacity entries** in `runCapacity.mjs` for every scene of 1.1 that has none, with the fixed part of its query.
   Among them `predatorHeavy` (knob `crowd`, the heavy light query of the table above), `predatorShadows` (knob
   `shadowsPerLight`, with `crowd=2` and the same lights; a second entry on `shadowLights`), `lpcBlast` (knob
   `crowd`, with `autoblast`, `mega`, `lamps` and `shadowsPerLight` fixed) and `mistyField` (the knob that stresses
   it, found first: `people`, `mist` or `grass`, since at today's load nothing is above 2.3 ms).
5. **The runner's reach**: `runCapacity.mjs` passes the channel (`--channel chrome|chromium`) and the backend through
   where it does not yet, and its summary names the GPU it ran on.
6. **The recorders' reach**: `glFrameRecorder.mjs` prints, per buffer, the bytes uploaded a frame and whether they
   equal the frame before (a hash), which stage 2 needs; `angleHlslDump.mjs` takes any program by name (the sprite
   programs, the opaque pass, the shadow casters), not the light pass alone.

### 1.1 The scenes of the map

The fixed queries are starting points (most from R-2906): the agent adjusts them so the knob alone crosses the edge,
and writes the query it used in the record.

| What it loads | Scene (capacity entry or file) | Knob | Fixed |
|---|---|---|---|
| Sprites, still camera | `bunnyMark` | `bunnies` | |
| Sprites, moving camera | `bunnyMarkRoamStressScene`, twice | `bunnies` | `ySort=0`; `ySort=1` |
| Pixi's keyed pack | `keyedPack` | `n` | |
| Pre-render's cull in a big world | `bigWorldCullStressScene`, twice | `sprites` | `view=0.05`; with `static=1` |
| Animated sprites | `animatedSpriteStressScene` | `sprites` | |
| Sorting by Y | `painterSortStressScene`, `painterMoveStressScene` | new | |
| Characters of layers | `lpcCrowdScene` | `characters` | `variety=8` |
| Spatial and logic | `boids` | `boids` | |
| Spatial queries | `neighborAggregatesStressScene`, `stationarySpatialWideScene` | `entities` | |
| Gameplay: physics, spatial, logic | `predator` | `crowd` | `zoom=0.216` |
| Rigid bodies | `freeBodiesStressScene`, `ballsHeavyStressScene` | `bodies`; new | |
| Fluid | `liquidFunStressScene` | `water` | |
| Spawns and despawns | `spawnStormScene` | `storm` | |
| Bullets and rays | `bulletStormScene` | new | |
| Navigation | `navStressScene` | `agents` | |
| Tilemap | `tilemapStressScene` | new | |
| Particles | `particleEmitStressScene`; `gpuParticlesStressScene` | `shots`; `count` | `columns=6` |
| Decals | `decalStampStressScene` | its stamps a tick | `resolution=1` |
| Lights by night, gameplay | `predatorNight`, `predatorHeavy` | `crowd` | |
| Shadows a light, lights with shadows | `predatorShadows`, twice | `shadowsPerLight`; `shadowLights` | `crowd=2` |
| Lamps' shadow maps | `lampShadowStressScene` | `walkers`; `lamps` | |
| The sun's shadow map | `sunShadowMapStressScene` | `casters` | `mapRes=1` |
| Self shadow | `selfShadowStressScene` | `n` | `lamps=24&shadows=1` |
| Cones of light | `spotLightStressScene` | `cars` | `shadowLights=192&cone=1` |
| Depth per pixel | `depthSortStressScene` | `people` | `tables=3600` |
| Characters, blasts, landings, lamps | `lpcBlast` | `crowd` | as in 1.0 |
| Mist, grass, a crowd | `mistyField` | found first | |

The rest of `profileSceneSweep.mjs`'s `STRESS` list is swept once at its default load (`--pass cpu --set stress`, on
the GTX and on the Radeon): a scene with a worker over 8 ms or under 60 drawn frames joins the table with a knob.

### 1.2 What to measure

For every row of 1.1, in four cells: **GTX with WebGL, GTX with WebGPU, Radeon with WebGL, Radeon with WebGPU.** The
GTX's WebGL column first for every scene (it opens the rows of the stages below), then the other three.

- the capacity, and what breaks at the first load above it: which worker's p99, or the GPU when the drawn frames fall
  with every worker under budget;
- the trace kit's items 1 to 4 at the edge, and item 8 (WebGL) or 9 (WebGPU);
- where a worker is the limit: its CPU trace's top functions with their share; where the GPU is: its three largest
  draws or passes with their ms.

A search is 6 to 9 runs and 4 to 6 minutes, and the table is 37 searches a cell, so the map is about 150 searches: 10
to 15 hours of machine time for the capacities, and as much again for the kit. It is split in sittings, a record each.

### 1.3 Output

`reports/EDGE_MAP_2026-12.md`: one table, a row a scene and a column a cell, with the capacity, the limit and its
top three costs; under it, the edges only the Radeon has, with what would lower each. A row of the stages below that
the map shows is no one's limit is closed with that reason. An edge the map finds that no row covers gets a row
(stage 4).

## Stage 2: bunnyMark: Pixi's frame and the bytes per bunny (E-675's next step)

**Why.** At 595 000 to 620 000 bunnies Pixi's frame (12.8 ms, p99 15-18 ms) is what breaks. Two levers are on the
table: a shorter Pixi frame at this load (A), and fewer bytes uploaded per bunny (B, today about 27 bytes a bunny a
frame: 16 of pose, about 12 of the opaque pass's rows; about 15 MB a frame). B also feeds A, and B is one of E-669's
levers (less data crossing from its writer to Pixi). Neither has a premise yet: Pixi's frame was never profiled.

### 2.0 The whole trace kit on bunnyMark, before any code

At 595 000 and at 620 000, on both GPUs, WebGL and WebGPU; and the same on `bunnyMarkRoamStressScene` at its own edge
(`ySort=0` and `ySort=1`). Each line is a question the record must answer with a number:

1. **JavaScript or the GPU?** The kit's 8 (the frame's GPU ms, and `--probe-scissor` on the bunnies' draws: if the
   drawn frames rise under a 1 px scissor the limit is fill), 10 (how busy Chrome's GPU process is), 7's
   `cswitchStats.mjs` (the Pixi thread's real time on a CPU against its `STEP_MS`: the difference is time blocked in a
   GL call), and the same load on a canvas of half the pixels. One sentence in the record: what share of the 12.8 ms is
   the worker's own code, what share is waiting.
2. **Where Pixi's own time goes** (kit 2 and 3): the pose diff, the poses texture, the opaque rows' kernel and its
   upload, each GL call (`bufferSubData`, `texSubImage2D`, the draws). The same for pre-render (6.1 ms) and logic0
   (5.1 ms), the next to break.
3. **The bytes** (kit 8 with 1.0's hash): per buffer, the bytes uploaded a frame and whether they equal the frame
   before. The code suggests the opaque rows (about 6.7 MB) are sent again every frame with no check that they
   changed. In which regime are they really unchanged: the still camera, the moving camera, the moving camera sorted by
   Y? (The rows follow the draw order, nearest first.)
4. **Garbage and tiers** (kit 3 and 4): bytes allocated a frame in the three workers; any hot function not in
   TurboFan, recompiled, or deopting in the steady state.
5. **Machine code** (kit 5 and 6): for each function over 2 % of the Pixi worker's and pre-render's self time, what
   TurboFan emitted (bounds checks in the loop over the poses, boxed doubles, a call over the 460-byte inline limit);
   for the wasm kernels on the path (the keyed pack, `opaque_keyed_rows`), their tier, their SIMD and their f32
   variants.
6. **The memory** (kit 7): instructions, cache fills and cross-core fills per function at the edge. About 15 MB a
   frame are written by one thread and read by another: how much of Pixi's and pre-render's time is waiting for those
   lines (E-669's premise, with its number).
7. **The shaders** (kit 11): ANGLE's HLSL for the bunnies' programs and the opaque pass's rows program: instructions,
   and the texture fetches a vertex makes for its pose and its statics.
8. **WebGPU beside WebGL** (kit 9): where the two frames differ at the same load.

Then the premise of each lever in the register, before code: what it costs today, the gain expected, the edge it
should move. What the kit shows beyond A and B becomes rows too (rule 9).

### 2.1 B1: the opaque rows sent only when they change

Only if 2.0's third answer confirms it. Cheap, the picture stays bit for bit (a golden test), about 45 % of the bytes
where it applies. Touches `src/render/instancedSpriteBatch.js` (the opaque keyed buffers' upload) and its kernel's
caller. Rule 6 decides how it is written: if the rows change every frame once the camera moves or the sprites are
sorted, a whole-buffer check pays only in the still case; then 2.0's bytes say whether the moving case wants its own
lever (the changed range alone, or narrower rows), with its own premise.

### 2.2 A: Pixi's frame, where the profile points

Whatever 2.0's second and fifth answers rank first. Splitting `PixiRenderer` along its inputs (the review's F2) goes
with it when the profile points at a part that has its own input.

### 2.3 B2: a smaller pose (16 bytes to 6-8)

Only if B1 and A leave Pixi the limit. It trades precision: films compared on both GPUs, at the far corners of a large
world (`bunnyMarkRoamStressScene` with a small `view`).

**What to measure for each of 2.1 to 2.3.** Capacity, three runs a side, of bunnyMark and of both
`bunnyMarkRoamStressScene` rows, on the GTX (WebGL and WebGPU) and the Radeon; ABAB at 595 000 after its A/A (drawn
frames, Pixi's p99 and step); the bytes a frame (B's direct proof); Chrome's GPU process time. Guards: keyedPack, LPC
Blast heavy, heavy Predator and plain Predator at their edges. The record says in which regimes the change pays.

## Stage 3: the GPU edges: LPC Blast, and Predator with more shadows per light

### 3.1 LPC Blast's GPU frame

**Why.** At its heavy load LPC Blast draws 38 frames on the GTX and 12.5 on the Radeon, with Pixi at 4.1 ms: the GPU
is the limit.

**What to do.** The kit's 8, 9, 10 and 11 at the edge: the frame pass by pass and draw by draw (the shadow casters of
24 lamps with 192 shadows each, the decal stamps, the landings, the sprites, the light), `--probe-scissor` on the
largest draws (fill, or vertices and setup), ANGLE's HLSL for the programs of the largest pass. The biggest pass gets a
row of its own, with its premise.

**What to measure.** GPU ms per pass and per draw on both GPUs and both backends; drawn frames at the edge; capacity.

### 3.2 Predator with more shadows per light (the owner's ask)

**Why.** Heavy Predator holds 60 frames on the GTX with 96 lights of 1 024 shadows each, so its edge was never read,
and on the Radeon it draws 37. The lights are the engine's first priority and nothing of the trace kit past the GL
recorder has been run on them at this load.

**What to do.**
1. The ladder: `shadowsPerLight` 512 (the scene's default), 1 024, 2 048 and on to the engine's cap
   (`maxShadowsPerLight`), then `shadowLights` 96 and up, at `crowd=2`; the capacity on each knob (`predatorShadows`).
   At each step: the drawn frames, every worker's step and p99, the frame's GPU ms.
2. At the edge of each knob, the whole kit:
   - the lighting worker's CPU trace, its garbage, its tiers and deopts (kit 2 to 4): choosing a light's casters is
     its hot loop, and its cost per light and per caster is the number wanted;
   - the machine code of that worker's functions over 2 % (kit 5), and its counters (kit 7: the casters' data is
     written by other workers);
   - the GPU's frame draw by draw (kit 8, and 9 on WebGPU): the shadow casters' pass, the light pass, their share of
     the frame, with `--probe-scissor` to split fill from vertices;
   - ANGLE's HLSL for the casters' programs and the light pass (kit 11), and the GPU's metrics (kit 12) if the draws do
     not explain the frame: E-406 (the light3d pass's register use) is judged here;
   - pre-render's and Pixi's part of the lights at this load (kit 2).
3. A row with its premise for whatever breaks first on each knob, CPU or GPU.

**What to measure.** As 3.1, plus the capacity on both knobs, three runs a side for any change. E-664 (the light's
early part in Pixi, which lost its reason) is measured here too: removed in 6.6 if these edges do not move.

### 3.3 E-674 (the renderer's 1.5 ms of landing lists in LPC Blast)

Done only if the map shows LPC Blast's renderer as its limit at some load on some cell; otherwise closed with that
reason.

## Stage 4: every other edge the map finds

For each scene of the map whose edge is a worker or a GPU pass and that no stage above covers: a row with its premise,
the whole trace kit at its edge, then the change, measured like stage 2 (capacity three runs a side, ABAB past the
edge, the guards). What we expect to find there, to be confirmed by the map:

- **keyedPack**: pre-render's p99 at 385 000 (R-2908). The kit on pre-render at that load.
- **boids and plain Predator**: spatial, logic or physics. A change in Box2D keeps both builds (SIMD and no-SIMD) and
  is gated on `liquidFunStressScene` too.
- **Rigid bodies, sorting by Y, the tilemap, navigation, spawns**: unknown until the map.
- **Misty Field**: unknown until its knob is found.

A scene where nothing breaks before another scene's limits do gets nothing: written in the map, no row. A plain port of
JavaScript to wasm is not a lever here (the owner closed that move on 2026-12-11).

## Stage 5: queries with no wait, and the rows that wait for the map

- **DX-QUERYHOOK** (E-666's option 2: the answer a frame later, through a method of the entity, with nothing
  allocated a query). The owner approves the shape first (the decisions' table). Then the code: physics' query slots
  and its async service (`src/box2d/`), the hook's dispatch in logic, `types/weed.d.ts`, the guide. Measured on
  liquidFunQueryStressScene and rayStressScene: logic's wait a frame (5.34 ms today with the sync calls, about 0
  expected), the heap a frame (0 bytes a query), physics' step no worse.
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
F12 (N-668: CI builds the bundle and opens a browser), part of F13 (DX-GPUDECO, N-669). The review's question 3 is
stage 0.1.

Every item here is under rule 3: the worker a refactor touches is measured in its own scene before and after, whether
or not it is an edge.

1. **F13, the spins left.** The seqlock writers and the Box2D command ring's lap wait spin with no bound; they take a
   bounded spin and then `Atomics.wait`, as `src/util/wordLock.js` does (on Windows: no wait in slices under 1 ms). It
   matters wherever there are more threads than cores. Measured: predator's and bunnyMark's capacities unchanged; a
   test that a held lock sleeps.
2. **Question 2: WebGPU alone?** Answered by the owner on 2026-12-19: WebGL and WebGPU both stay and the developer
   picks. Nothing to do; not asked again.
3. **N-303's CR-39 first (the Box2D glue as an ES module, the review's question 6).** A short trial before anything
   else of F4: does Box2D's glue run as a module worker with its threads? If it does, the `src/box2d/*Impl.js` twins
   and the schemas kept by hand for the physics host go, and F4 is half its size.
4. **F4, one schema per shared layout**, for what 6.3 leaves. A build step writes the JS constants, the C header, the
   GLSL and WGSL blocks and the physics host's prelude from one file. First the particle record, the kernels' column
   tables and the component schemas the physics host copies (layouts are appended to, never moved). Measured: suites
   and bundles; no run-time change, proved by the Predator gate.
5. **F2 and F11, the big classes.** `PixiRenderer` split along its inputs (after stage 2's profile), `PreRenderWorker`
   (N-256), `GameObject._spawnAt`. No shared helper or loop-invariant branch goes into a hot loop. Each commit keeps the
   renderer's and pre-render's edges (bunnyMark, keyedPack) and their steps in Predator.
6. **F3, the Pixi patches.** Each patch family and `src/render/webgpu/frameEncoder.js` switched off at the stress
   edges: one that moves no edge **and** adds no garbage or GC pause when off (the garbage bar above) goes (less code,
   an easier Pixi upgrade). E-664 (the light's early part in Pixi) goes here if 3.2's edges do not move without it.
   DX-PIXIUPSTREAM is looked at after.
7. **F12, tests on source text.** The ones that read `src/` become ESLint rules on the syntax tree or behavioural
   tests; the ones that pin a comment or a deletion go.
8. **F10, the API left (each needs the owner's word; the decisions' table).** Mostly done by DX-APIUNITS on 12-14
   (R-2816): the `with*` chain's leak fixed and tested (5d225769), `channel` everywhere a developer sees,
   `maxParticlesPerThread` (c7917b3c), a world decoration's columns private (only its setters change it). Left, in
   API_PROPOSALS_2026-12.md section 3: the chain kept or made arguments (recommended: kept), "bus" swept out of about
   170 internal lines (mechanical), `DecorationPool` out of `WEED` and the types.

N-303 (less code) takes what is left of it into 3 to 6 (CR-17's shader fetch table, CR-5's and CR-21's pre-render
pieces, CR-39). E-406 (the light3d pass's register use): reopened only if 3.2 shows that pass as a GPU edge, otherwise
closed.

## Stage 7: DX-BARRIOS' final pass (the owner's order of 2026-12-14: after the review's plan)

Buenos Aires (Parque Chas) with the same method: a load knob, its edge on both GPUs and both backends, the trace kit on
what limits it, and only that optimized. With it DX-FACESBENCH and the relief map left in DX-MAPSBENCH.

The knobs (2026-12-19): `?people=` (5 000 by default, now up to 100 000: 100 000 boot with physics at 87 ms a step,
200 000 run Box2D out of memory) loads the workers, every person a Box2D body, a neighbour list and a tick, about 1 % of them in view at zoom 1.2;
`?view=` (the share of the barrio's area in view, the zoom from the canvas's size; zoom 1.2 is about 0.009 on 1 920 x
1 080) loads the drawing: faces, lamps, trees and people in view. Capacity entries `barrio` and `barrioNight` (people),
`barrioView` and `barrioViewNight` (view, at 5 000 people), with the clock stopped at 17.5 h or 22 h and the camera
drifting 40 px a second. DX-FACESBENCH's leftover is the barrio's faces draw by draw by day and by night, at zoom 1.2
and at a wide view (`glFrameRecorder --gpu-draws`, `webgpuFrameRecorder --gpu-passes`). DX-MAPSBENCH's relief map was
answered (R-1288: a relief map costs what a height map does); what the barrio added since is the floor's relief
(DX-CURBS' normalFragment, 2026-12-13), never timed: `?relief=0` against the default, draw by draw.

## Stage 8: the phone plan, when the owner says

`PHONE_PLAN.md` as it is: N-661, N-662, DX-PHONEFPS, E-653, E-654, E-655, E-656 and E-523, with E-662 (each light on
its own frame) and E-663 (threads by load) moved into it. DX-ANDROID stays open as its umbrella. The phone gets its own
map of edges, which may reopen what stage 0 closed "on the PC".

## Every row, at a glance

| Row | Ends in |
|---|---|
| N-671 | Stage 0.2: fixed, or closed after the code reading, 20 runs and a soak |
| E-666 | Stage 0.3: the guide with numbers (option 3), closed; option 2 is DX-QUERYHOOK |
| E-671, E-672, E-660 | Stage 0.3: done or closed after one short measure |
| E-524, E-659, E-606, E-478 | Stage 0.3: closed |
| E-675's next (bunnyMark A and B) | Stage 2 |
| E-674 | Stage 3.3, only if LPC Blast's renderer is its limit; else closed |
| E-406, E-664 | Stage 3.2 measures them; they end in stage 6 |
| DX-QUERYHOOK, DX-GRIDQUERY | Stage 5, shapes approved first |
| E-657 | Stage 5, only if logic0 is a limit; else parked (c) |
| N-303 | Stage 6 |
| DX-BARRIOS | Stage 7 |
| DX-ANDROID, N-661, N-662, DX-PHONEFPS, E-653, E-654, E-655, E-656, E-523, E-662, E-663 | Stage 8 (the phone plan) |
| E-592, DX-TREEHEIGHTS, DX-BARRIOSTREETS, AU-9, DX-PIXIUPSTREAM | Stay parked (the owner's, or no game uses it) |

Rows this plan will file when their stage starts, premise first: the renderer's inputs together (0.1), the map and its
new scenes (1), bunnyMark's levers by name (2), LPC Blast's largest GPU pass (3.1), Predator's shadows a light and
lights with shadows (3.2), and one for each other edge the map finds (4).
