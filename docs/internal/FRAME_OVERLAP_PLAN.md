# A pipeline across the workers (E-661): a plan

**Where it ended (2026-12-16: merged, released in v0.21.0; the register is ahead of this file).** FO-0 is done (R-2867): the
free pipe gains only where pre-render and Pixi limit (keyedPack +18 % capacity), and physics-, spatial- and GPU-bound
scenes hold the same. The owner's decision (R-2869): each worker on the frame's path gets the whole vsync, so the waits
go instead of building the pipeline. All three are removed (branch `e661-remove-waits`, merged in 009a03c6 with the
owner's word, released in v0.21.0): `renderer.waitForQueue` (11a01cb1), `physics.waitForLogic` (433ad2ab) and
`preRender.waitForPose` (cf0e5584), each measured alone first (R-2868, R-2871); the pose setters send only the axes they
wrote (24fac202), or a step's export between two setters lost a teleport. The published pose is a ring of six slots
(R-2882) and `physics.stepSpin` is off by default (R-2879). Measured whole the night of 2026-12-16 (R-2884 to R-2899):
capacity bunnyMark +11.8 %, keyedPack +13.5 to +18.9 %, Predator, predatorNight and boids even (R-2899); every worker
runs the same instructions slower with all of them at once (E-669, R-2898), whose lever is `E-663`. Box2D's sync
queries stay, with a warning in the guide (DX-QUERYHOOK and DX-GRIDQUERY are their follow-ups). FO-2 to FO-8 (the
capture ring, the staged stages) are not built. The rest of this file is the plan as written before FO-0.

Status: plan only, 2026-12-15, read on main `814d5ae0`. Rewritten for the owner's direction of R-2865. Nothing built
or measured for it. FO-0 comes first, across every kind of scene, and can narrow or stop the plan.

The frame chain (E-198, kept 2026-11-12, R-0927) makes each stage wait for this vsync's output of the stage before it.
It wins input lag and CPU under normal load; at the edge Predator holds about 15 % fewer people than a free-running pipe
(one capacity search a side, R-2859). This plan turns the chain into a pipeline: each stage wakes on its predecessor's
publish and works on its own frame, so a loaded frame costs its slowest stage, not the sum of the stages. Under normal
load the stages still run one after another inside the vsync, as the chain does.

**The owner's decisions.** R-2860: the engine must really work in parallel; this plan before E-657 (the MiscWorker),
right after E-563 (the lighting worker, merged). R-2864 (one frame of lag, two at the edge) is replaced by **R-2865**:
lag is no gate. Up to three frames (50 ms at 60 Hz) of input lag, of shadows behind sprites, or of physics behind the
render is fine: measured and reported, three frames the ceiling. The goal is the most work in parallel, judged on every
kind of scene (stress scenes, `bench:scoreboard`, measure:all, kernels), not on Predator alone.

Related: [`HOW_WE_MEASURE.md`](./HOW_WE_MEASURE.md), [`LIGHTING_WORKER_PLAN.md`](./LIGHTING_WORKER_PLAN.md) (a stage
that steps on a publish), [`LOGIC_TO_PARTICLE_WORKER_PLAN.md`](./LOGIC_TO_PARTICLE_WORKER_PLAN.md) (E-657),
[`../guide/WORKERS_ARCHITECTURE.md`](../guide/WORKERS_ARCHITECTURE.md) ("How a Frame Flows").

## In short

- **Stages and their frames at load:** logic N+2 (on the vsync, this vsync's input), physics N+1 (wakes on logic's
  bell), pre-render N (wakes on the pose's publish), Pixi N (or N−1 if it becomes its own stage), lighting's casters
  N−1 or N−2 (as today). Spatial and the particle worker (bullets, navigation; later the MiscWorker) run beside the
  path, waited for by nobody. Frames are merged, never queued. Under normal load every stage is on N in one vsync.
- **Tear-free reads:** the last logic worker to finish copies the frame's positions into a ring of five capture slots
  (about 24 bytes an entity: 0.4 MB a frame in Predator normal, 1.3 MB heavy).
- **The pipe's waste is not repeated:** a stage runs only on a new input, and under normal load the wakes keep the
  stages in sequence, as the chain does (the pipe's ~6 ms more CPU a frame looks like every worker contending on
  the same vsync; FO-0 attributes it).
- **Particles and bullets are a freedom:** emits are drawn by age from their birth stamp, so Pixi needs no order
  against the same frame's sprites; drawn at the drawn frame's clock, a burst shows with its own frame's sprites.
- **Where it pays:** where the path's stages sum past a vsync while each fits one: physics-bound gameplay (Predator
  crowd 2.5: sum 21.7 ms, largest 10.4), render-bound scenes at their edge. Logic-, spatial-, lighting- and GPU-bound
  scenes gain little; FO-0 shows that none loses.

## What is on record

Predator by night (`light3d=1&hour=22`), GTX 1650, headless Chromium, `--src` (R-2859). The pipe is the bench page's
`?frameChain=0` (the three chain waits off). Heavy is `crowd=3.5&zoom=0.01`.

| | chain | pipe |
| --- | --- | --- |
| Critical path's end after the vsync, normal, p50 / p95 | 6.47 / 9.31 ms | 4.87 / 16.08 ms |
| The same, heavy | 15.71 / 28.97 ms, 110 of 300 frames over 16.7 | 27.18 / 42.00 ms, 226 over |
| INPUT_LAG_MS (an input every 50 ms), normal / heavy | 5.2, 5.6 / 28.3, 28.5 ms | 36.5, 35.9 / 42.3, 38.8 ms |
| Process CPU a presented frame, normal | 22.0, 23.6 ms | 30.1, 28.3 ms |
| Physics' own step, heavy | 15.4 to 16.4 ms, 57 to 59.5 fps | the same |
| Capacity (`runCapacity` predatorNight, one search a side) | crowd 2.4 | crowd 2.75 |

- **R-0927** (the chain's keep): chained, each worker's own step fell 20 to 36 % (spatial 3.75 to 2.90 ms, physics 4.40
  to 3.24, pre-render 2.88 to 1.80, Pixi −30.5 %, logic −27.4 %): the same work costs more when every worker runs at once.
- **At crowd 2.5 physics does not wait for logic** (R-1104): its budget is below zero; it starts on the vsync, steps
  logic's previous forces and publishes about 14 ms in. **Heavy, after LW-9** (R-2862): pre-render 4.98 ms, lighting
  2.80, Pixi 4.09. Logic at crowd 2.5: 2.04 ms (R-2497).
- **N-674** (16698549, R-2863): the ABAB runner leaves Predator's physics and spatial unjudged when the two sides'
  battles differ by more than 25 %; physics is judged on physics stress scenes.

## The frame today

- **Every worker runs on its own `requestAnimationFrame`** (`AbstractWorker.scheduleNextFrame`; the physics host's
  `gameLoop`; Pixi through Pixi's ticker; main through `Scene.startMainLoop`), within 0.1 to 0.2 ms of each other
  (R-0927, R-1218). The lighting worker steps on pre-render's publish (`Atomics.waitAsync`, LW-8, `FREE_RUNNING_LAG` 2).
- **No fixed timestep.** Logic's dt is its wall time since its last frame, 0 to 100 ms. Physics' dt is its own wall
  delta, capped at 1/20 s, split into steps of at most 1/30 s (`splitFrameDt`; one step once a step costs over 16.7 ms,
  N-264). The sim clock (`Time.simNowMs`) moves at main's frame.
- **The waits:** logic up to `min(period / 8, ~0.95 ms)` for main's input (E-219); its frame end adds to
  `frameChain[0]` and rings the bell `frameChain[2]`; physics waits for every logic worker (`waitForLogic`, answering
  sync queries meanwhile), pre-render for the pose, Pixi for the queue, each on a budget whose overrun turns the wait off
  for a while. Spatial and the particle worker wait for nobody (the particle worker starts about 16 ms late on a third
  of Predator's frames, R-2507). On Windows a timed wait of 1 ms or more that nobody notifies sleeps about 15 ms.

What the presentation reads, and what tears once it runs beside the next frame's logic:

| Data | Written by | Read by | Buffering today | In the pipeline |
| --- | --- | --- | --- | --- |
| Bodies' pose | physics (`publishPose`) | pre-render, Pixi, lighting | two slots; physics skips a publish while the last is unconsumed | two slots; a third if Pixi trails pre-render |
| Transform of bodiless entities | logic | the collect, the emit | live | the capture ring |
| Transform of bodies (Box2D's heap) | physics, each step | glow rows, `collectVisibleLights`, Pixi's meshes, the lighting worker's children | live | the pose slot |
| LiquidFun positions | physics | pre-render, Pixi | live | a published pair beside the pose |
| Activity bytes, slot reuse | logic0 | the collect | live | the capture (with `spawnGen`) |
| Statics, lights, casters, meshes | logic | the emit, Pixi | live; dirty marks by atomic exchange (N-459) | live (decided, R-2864) |
| The precomputed queries | logic0 | pre-render | a ring of 3 (`QUERY_SNAPSHOT_COUNT`) | a ring of 4 |
| The camera, the sim clock | logic or the page; main | pre-render | sequence locks | the capture's header |
| The render queue | pre-render | Pixi, lighting | two slots and backpressure | the same |
| Particle and decal emits | any thread | Pixi | rings | rings, drawn by age |

## Why the pipe spends about 6 ms more CPU a frame

The pipe (`?frameChain=0`) is every worker on its own rAF with no wait: all of them start on the same vsync and read
whatever the stage before last published. Under normal load it burnt 30.1 and 28.3 ms of process CPU a presented
frame against the chain's 22.0 and 23.6 (R-2859). What the code and the records point at, for FO-0 to weigh:

1. **Contention.** Seven workers plus Box2D's pool threads start together. R-0927 read each worker's own step 20 to 36 %
   cheaper chained: spatial, physics and pre-render alone 3.1 ms, plus logic's and Pixi's shares (an older build).
2. **The pool's spin.** With `physics.stepSpin` 'auto' (E-426) the pool threads spin through a step wherever every
   engine thread has a logical CPU; in the pipe that spin runs beside the other workers instead of while they sleep.
3. **Work on a stale input** (inferred): a stage that wakes on its rAF and finds nothing new may still build. Pixi skips
   its frame-locked passes without a new queue (`shouldDrawFrameLockedPasses`); pre-render's and spatial's behaviour on
   an unchanged input is FO-0's to read.

**How the pipeline avoids it:** a stage wakes only on a publish, so it never runs on a stale input; under normal load
the stages then run in sequence inside the vsync and pay the chain's own times. They overlap only when a frame's stages
do not fit a vsync, where the overlap buys frames. No wait spins; every wait on the path ends on a notify. FO-0 checks
that the excess is contention and staleness, not something the pipeline keeps (a wake's cost, the capture).

## The pipeline

```
          vsync k                    vsync k+1                  vsync k+2
logic     |[L N][cap]                |[L N+1][cap]              |[L N+2][cap]
physics          [step N ..................][step N+1 ..............][step N+2 ...
pre-render                                  [pre-render N]             [pre-render N+1]
Pixi                                        |   [draw N]                    [draw N+1]
lighting                                            [casters N−1 or N−2]
spatial, particle worker: on logic's bell, beside the path; nobody waits for them
```

### The stages and the frame each works on

| Stage | Wakes on | Works on, at load | Reads | Publishes |
| --- | --- | --- | --- | --- |
| Main | its rAF | input k | the pointer | `frameChain[1]`, the sim clock |
| Logic (every worker) | the vsync, then E-219's bounded wait | N+2 | input k; live state; contacts of physics' last finished step (N); spatial rows of N | its Transforms, commands, emits; the last one the capture, then the bell |
| Physics | logic's bell, once its last step is done | N+1 (merges: the newest finished logic frame) | commands and forces up to N+1 | the pose of N+1, its LiquidFun pair, contacts |
| Pre-render | the pose's publish (without physics: the bell) | N | pose N, capture N, query snapshot N, statics live | queue N |
| Pixi | its rAF, then the queue (today's wait); FO-6 may make it a stage of its own | N (or N−1) | queue N, pose slot of N, particle rings | the frame |
| Lighting | the queue's publish | casters of N−1 or N−2 | queue, its own caster history | its pass |
| Spatial | the vsync (default) or logic's bell (E-328) | rows logic reads two frames later | live; the capture (FO-2) | its rows |
| Particle worker, later the MiscWorker | logic's bell | N+1 or N+2: bullets' ends, navigation | the capture slot, its rings | bullets' ends, impacts |

**Frames are merged, never queued.** Physics takes the newest finished logic frame and the time since its last step
(`splitFrameDt`; commands are a ring, forces are state, so two logic frames step as one, as after a missed vsync
today). Pre-render takes the newest pose; Pixi the newest queue. So the frames in flight never exceed the stages on
the path, and each stage runs once per new input.

**Pacing to real time.** Logic runs once a vsync, so the simulation never runs ahead of the clock; physics steps one
logic frame's dt. Logic's E-219 wait stays bounded under 1 ms; every other wait on the path ends on a notify, with
timeouts as safety nets of LW-8's kind (500 ms).

### Which stages split, and which stay together

- **Split:** logic | physics (physics steps N+1 while logic computes N+2); physics | pre-render; pre-render | Pixi
  (already two queue slots); pre-render | lighting (already); spatial and the particle worker (already off the path).
- **Together, by the code:**
  - **The logic workers among themselves:** one frame, modulo entity ownership, Messages between them.
  - **Logic and Box2D's sync queries** (`queryAabb`, `overlapCircle`, `rayCast`, LiquidFun's query): physics answers
    only between steps (`Box2dSyncSlot`, `pumpQueryWake`), so a logic frame that queries waits for the step in flight.
    In a scene that queries Box2D every tick, logic and physics stay one stage. Predator's rays are the grid's.
  - **Box2D's pool threads** inside a step; **pre-render's collect and emit**; **Pixi and its GPU submission**.
- **How old logic's reads are at three frames in flight** (logic on N+2): input, fresh; contacts and collision
  callbacks, physics' last finished step: N (two frames; the chain at the edge gives the same, R-1104), never older,
  since physics merges; bodies' positions, live from Box2D's heap: N, or N+1 once physics' finalize ran (as today at
  the edge); spatial rows: N; bullets' impacts: one or two frames; the pointer's world position and `isOnScreen`: the
  newest drawn frame, up to three frames old.

### The capture: tear-free positions

The pose already carries the bodies. The rest of the positions are written by logic, which starts N+1 while pre-render
may still be on N−1. The old plan's capture at physics' wake no longer works: physics may still be stepping when the
next logic frame starts. So **the last logic worker to finish** (the one whose `frameChain[0]` add completes the count)
copies, then rings the bell:

- Transform's x, y, rotC, rotS and z of every entity in use, `Transform.active`, `SpriteRenderer.active` and
  `Messages.spawnGen`: about 24 bytes an entity. The collect drops a row whose generation changed, so a slot reborn
  later is not drawn at the old place.
- In the slot's header: the frame number, the camera (with the follow snapshot), logic0's sim time (the animation clock
  and the particles' clock), logic's latency stamp.
- **A ring of five slots:** the one being written, the one physics is stepping, the one whose pose is published and not
  yet latched, the one pre-render reads, one free. Each is a pinned frame number; the writer takes the oldest unpinned.
  65 536 entities: 1.6 MB a slot, 7.9 MB in all. The copy is of the rows in use: Predator normal (about 16 000) 0.4 MB,
  heavy (about 56 000) 1.3 MB, an estimated 0.05 to 0.4 ms (FO-1's kernel measures it).
- **The guard:** logic workers wait at their frame's start while a capture runs (one bounded wait under 1 ms; never
  under normal load, where logic ends well before the vsync).
- **Readers:** the collect, the glow rows, `collectVisibleLights`, Pixi's meshes and the lighting worker's children read
  positions from capture N and pose N; `latchCamera` and the animation clock read the header. Spatial and the particle
  worker may read the newest slot instead of live rows (a tear fix, not needed for the pipeline).
- **Other rings:** the pose stays two slots while Pixi draws what pre-render just built; a third slot (16 bytes a body)
  if FO-6 lets Pixi trail pre-render, or interpolation's slot before (`preRender.interpolation`). The query snapshot
  ring grows from 3 to 4 (pre-render may trail logic by three frames). The render queue stays two slots.

### Particles and bullets: drawn by age, never waited for

Since 662431cc there is one `ParticleEmitter.emit` (and `define`, `emitPreset`): the emitting thread (the page or a logic
worker) writes the emit once into its layer's ring, a call row stamped with its birth (`Time.readSimNowInto` minus the
ring's epoch) and published with `Atomics.store` on the ring's `CALLS`; the GPU computes every particle from its age
each frame, and the shader skips an age under 0 or past the life (`gpuParticleLandings.js`). The particle worker keeps
bullets (their ends) and navigation.

**What ties a ring's new emits to the frame they were written in today: nothing but the birth stamp.** Pixi reads
every call published since its last read (`RingCalls._look`) at the start of its update, and draws at its own clock:
`ParticleLayers.update` reads `Time.readSimNowInto` there, not the drawn queue's clock (pre-render's animation clock,
`renderQueueAnimClockBuffers`). So at the edge and in the pipe a burst emitted during logic N+1 already shows with N's
sprites, and a burst read a frame late shows aged by a frame, at the right place in time. Three things to keep in mind:

- **The clock.** In the pipeline the drawn sprites trail the sim clock by up to three frames, and bursts drawn at
  Pixi's clock would run ahead of them (a muzzle flash before the gun reaches it). FO-5 draws the particle layers and
  the decal landings at the drawn frame's clock (the capture's sim time, carried in the queue): a burst emitted in logic
  N+2 is unborn (age under 0) while Pixi draws N, and shows with N+2's sprites. No order is needed, whenever it is read.
- **The ring's room.** A reader late by k frames needs k frames of calls in the ring; older ones are "written over" and
  skipped. A ring holds about half its capacity in calls (`gpuCallRows`), so only a layer taking that many emits in a
  frame or two would lose calls; FO-5 reads the overflow stats.
- **Bullets' ends.** The particle worker writes a bullet's end (ms after its birth) and lists the slot; Pixi uploads the
  rows listed since its last frame (`GpuParticleEnds.update`). An end that arrives after Pixi's clock passed it draws the
  head past the hit until it lands (inferred). Drawing at the drawn frame's clock gives the particle worker the
  pipeline's depth as slack.

**What it frees.** The emitting threads never wait for anyone (already). The particle worker (bullets, navigation;
later the MiscWorker) becomes a stage nobody waits for and that waits for nobody: it wakes on logic's bell (E-657 wants
that) and may run across the vsync; impacts reach logic through the impact ring, read each logic frame (N-129), one or
two frames after the hit, inside the ceiling. Pixi never orders emits against sprites. **On the GPU, little:** the
upload is a row per emit, not per particle, and each live particle is drawn from its age every frame, so moving a
burst's upload to a lighter frame saves almost nothing; the GPU's cost is the live particles, wherever they came from.

### Lighting, and Pixi as a stage of its own

- **Lighting** stays its own stage behind the sprites, on the queue's publish with casters one or two frames old
  (`FREE_RUNNING_LAG` 2): under N's sprites the shadows are N−1's or N−2's, whatever the depth upstream. Its children's
  positions move from live Transform to their frame's pose and capture, to match its casters.
- **Pixi as a separate stage from pre-render pays only where pre-render and Pixi together pass a vsync**: render-bound
  scenes at their edge (keyedPack: pre-render p99 10.4 to 10.9 ms at 275 000, R-1824; bunnyMark; `preRender`,
  `meshFill`). In physics-bound scenes they fit one vsync together (Predator heavy: 4.98 + 4.09 ms), and a split only
  adds lag. Two forms: Pixi woken by the queue's publish (no added lag, but drawing outside rAF must prove its pacing,
  the OffscreenCanvas commit), or Pixi on its rAF taking the newest queue without waiting (up to one frame more).
  FO-6 is conditional on FO-0 finding such a scene.

## Lag: measured and reported, three frames the ceiling

The pipeline adds no lag of its own beyond the capture: the path is still logic, physics, pre-render, Pixi, each
starting as soon as its input is published. **No arrangement beats the sum of the stages' own steps on the path**: a
scene whose stages sum past three vsyncs has more than three frames of lag under the chain too (the chain drops frames
instead). The pipeline reports it; the fix there is a cheaper stage.

| | normal, chain (R-2859) | normal, pipeline | heavy, chain | heavy, pipeline |
| --- | --- | --- | --- | --- |
| Logic, the capture | under 1; logic's step | plus 0.05 to 0.1 | logic 2 to 3.5 | plus 0.15 to 0.4 |
| Physics | after logic | on the bell, the same place | on the vsync, logic's previous forces, 15.4 to 16.4 | on the bell, this frame's forces |
| Pre-render, Pixi | waits, then 5 to 9 | on the publish | about 5.0 and 4.1 | about 5.0 and 4.1 |
| INPUT_LAG_MS, logic's path | 5.2, 5.6 | 5.3 to 5.8 | 28.3, 28.5 | 27 to 29 |
| The body's path (FO-1) | as above | as above | about two vsyncs more (est.) | 27 to 29; up to 45 if Pixi trails |

All rows but R-2859's are the arrangement's arithmetic, replaced by FO-0's numbers. Physics' step bounds the frame rate
heavy (57 to 59.5 fps either way); the gain is at the edge, where each stage gets a whole vsync.

## Where it pays, by bottleneck

Own-step medians from measure:all on the GTX 1650 (main 3a75ddb0, 2026-12-14, before the lighting worker), ms. "Path"
is logic + physics + pre-render + Pixi; spatial and the particle worker are off the path. The ratio path ÷ largest
stage bounds the capacity gain at the scene's edge if the stages grow together; R-2859 shows it loose (Predator: 2.1
bound, +15 % found, as the chain's waits already give up at the edge).

| Kind | Scene | Own steps | Path | Largest | Bound | On record |
| --- | --- | --- | --- | --- | --- | --- |
| Physics, gameplay | predatorCrowd (2.5) | L 1.79, Ph 10.39, PR 5.97, Px 3.59, Sp 8.36 | 21.7 | Ph 10.4 | 2.1 | +15 % capacity (R-2859, one search) |
| Physics, stress | balls; scoreboard `box2d`, `liquidfun` | Ph 5.17, the rest ≤ 0.46 | 6.3 | Ph 5.2 | 1.2 | FO-0 |
| Spatial + logic | littleCity | L 2.34, Ph 2.73, Sp 3.47 | 5.8 | Sp 3.5 | 1.7 | FO-0 |
| Spatial | boids; scoreboard `spatial` | Sp 5.80, Ph 4.21, PR 1.53 | 6.9 | Sp 5.8 | 1.2 | FO-0 (spatial already off the path) |
| Gameplay, normal | predator (0.4) | Sp 1.86, Ph 1.22, PR 0.99 | 3.5 | Sp 1.9 | fits | lag and CPU guard only |
| Logic | ray; `spawn`, `emit`, `contactDrain` | L 2.29, the rest ≤ 0.2 | 2.7 | L 2.3 | 1.2 | logic does not split |
| Logic + Box2D queries | `liquidfunQuery`, `queryAabb`, `box2dRayJs` | logic waits for the step | | | about 1 | guard: no loss |
| Render CPU | bunnyMark 60 000; `preRender`, `meshFill` | Px 1.71, L 0.68, PR 0.65 | 3.0 | Px 1.7 | 1.8 | FO-0; FO-6's case |
| Render, GPU | keyedPack 275 000 | PR p99 10.4 to 10.9 | | | GPU-limited (R-1824) | FO-0 |
| Particle | decals; `bullets`, `nav` | particle 2.06, off the path | 1.4 | | none | nobody waits on it |
| Lighting | `visPoly`, `flashlights` | lighting off the path (E-563) | | | none | no change |
| GPU | `sunShadowMap`, `depthSort`, `selfShadow` | the GPU | | | none | guard: no loss |

At measure:all's loads only predatorCrowd's path passes a vsync; every other gain is at the scene's edge load, which
FO-0 sets per scene.

## What in the code limits how far the pipeline goes

1. **Box2D's sync queries** are answered only between steps: a scene that queries every tick keeps logic and physics
   one stage, and the wait grows with the step.
2. **Bodies' Transform is Box2D's heap** (Phase 4): game code reads bodies live, so a logic frame during a step sees
   N's or N+1's positions depending on the finalize, as today at the edge. A copy would cost per body per frame.
3. **Fixed ring depths:** the pose's two slots and its publish gate, the query ring of 3, the queue's two slots,
   spatial's lead of 2 frames: each bounds how far its two stages may drift. The plan grows the query ring and the
   capture ring; a third pose slot only if Pixi trails pre-render.
4. **Pixi's frame is tied to its rAF** and the OffscreenCanvas commit; drawing on a publish is unproven (FO-6).
5. **Windows waits:** any timed wait of 1 ms or more that nobody notifies costs a timer period; each `Atomics.waitAsync`
   makes a promise (an allocation a frame per stage; FO-7's heap trace checks).
6. **Cores:** about 14 engine threads plus the pool; more overlap is more contention (R-0927), and on 4-core machines
   (the CI's VMs, the phone) the pool's spin is already off. Measured there, not assumed.
7. **Lag's floor** is the sum of the stages' own steps (above).

## Work items

One change a commit. The rules that bite: no per-frame allocation; waits on Windows never in sub-ms slices; worker
fields declared in the constructor with their final type (`workerShape.test.js`).

### FO-0: measure across scenes before any code

No code but FO-1's tools. One record. Installed Chrome on the GTX 1650, WebGL, `--src`, AC power, `SITTING.lock`.
Chain against pipe is one tree, `?frameChain=0` on one side (`runPredatorAbab.mjs --vs HEAD --query-a frameChain=0
--scene … --owner …`), 4+4 pairs, more only near a verdict.

- **Scenes:** measure:all's nine (bunnyMark, predator, predatorCrowd, boids, balls, littleCity, particleEmit, decals,
  ray); `runCapacity`'s five (predator, predatorNight, boids, bunnyMark, keyedPack), two searches a side; the
  scoreboard's rows of kinds those miss: `liquidfunQuery` and `queryAabb` (sync queries), `liquidfun`, `bullets`,
  `nav`, `steadyCombat`, `preRender`, `spotLights`, `visPoly`, `sunShadowMap`, one `meshFill`, `depthSort`.
- **Two loads a scene:** the catalog's (does the pipe cost CPU or lag where everything fits?) and an edge load, the one
  where the owner stage's own step reads 12 to 15 ms (does it present more frames?).
- **Per run:** every stage's own step, p50 and p95; frames presented; process CPU a frame; both lag paths; for
  `runFramePhase` scenes, each stage's start and end against the vsync. **Eligible** for a pipeline gain: the path's
  stages sum past a vsync at the edge load and the second-largest is 3 ms or more.
- **The pipe's CPU:** at the catalog load, each worker's own step chain against pipe, the pool's spin on and off
  (`physics.stepSpin`), and whether pre-render and spatial build on an unchanged input. Which of the three causes it is.
- **Kernels:** the capture's copy (FO-1's microbench) at 16 000, 56 000 and 65 536 entities; `Atomics.waitAsync` notify
  to callback, p50 and p99 (the lighting worker's start after pre-render's publish).
- **Go:** the pipe presents 5 % more frames at the edge load, or holds 8 % more in `runCapacity`, in at least two
  bottleneck kinds beyond Predator's; the capture 0.3 ms or less (p95) at 56 000; the wake 0.3 ms or less (p99).
  **Narrow:** only physics-bound scenes gain: the plan stops after FO-3. **Stop:** no scene beyond Predator gains 5 %:
  the chain stays and E-661 closes with the numbers. **Every scene where the pipe loses 3 % or more** is listed with its
  cause; the pipeline must not repeat it (FO-7 gates on it).

### FO-1: the measurement tools (their own commits)

The body's path lag (a second `LagMeter` on the pose's stamp, `INPUT_LAG_POSE_*`); each stage's frame number and the
frames in flight; physics' steps a frame and merges; frames whose pre-render read ran after logic's next frame began;
`tests/bench/framePositionsCaptureMicrobench.mjs`. Files: `latencyStamp.js`, `pixiWorker.js`, `physicsHostImpl.js`,
the stats schemas, the runners. Tests: the meter's unit test, the counters under `workerHarness.mjs`.

### FO-2: the capture ring

- As in "The capture": the copy by the last logic worker and its guard, the header, the ring's pins, the readers, the
  query ring of 4, LiquidFun's pair; without physics, the same capture feeds pre-render.
- Files: `logicWorker.js`, `sceneSharedBuffers.js`, `preRenderWorker.js`, `preRenderCollectClient.js`,
  `preRenderEmitClient.js`, `wasm/preRenderCollect.c` (the generation's drop), `pixiWorker.js`, `wallPoseLatch.js`,
  `querySystem.js`.
- Tests: **the scribble test**: under `workerHarness.mjs`, after the capture a second thread writes sentinels into every
  Transform pose column and LiquidFun's positions; pre-render's queue is byte-identical to the one built without them.
  A reborn slot is not drawn; the ring never hands out a pinned slot; the guard holds against a racing logic frame.
- Measure (`--early`): Predator normal and heavy, bunnyMark. Gate: the capture 0.3 ms or less (p95) heavy; lag and CPU
  within the A/A band at the catalog load.

### FO-3: physics on its own frame

- The physics host's `gameLoop` is scheduled by `Atomics.waitAsync` on the bell once `frameChain[0]` reaches the logic
  workers' count; dt from logic0's frame; merges as in "The pipeline". `waitForLogic` and `serviceChainQueries` go;
  sync queries are answered by the query wake between steps. Lockstep (`stepOnce`), `fixedFps` and a scene without
  logic workers keep today's clock.
- Files: `physicsHostImpl.js`, `weedjsPost.js`, `box2dSyncSlotImpl.js`, `logicWorker.js`.
- Tests: `physicsChainWait.test.js` rewritten: one step per logic frame with its dt; never two for one logic frame; a
  frame that ends during a step starts the next at once; pause and resume; a sync query during the wait answered.
- Measure: balls, `liquidfun`, `liquidfunQuery`, predatorCrowd at their edge loads. Gate: frames presented up, physics'
  own step within the A/A band, no double steps, `liquidfunQuery` not worse.

### FO-4: pre-render on the pose's publish

- `PreRenderWorker.scheduleNextFrame` waits on `poseSync[0]` as the lighting worker waits on the queue (one
  `AbstractWorker` helper for both, if it stays small); the backpressure skip becomes a wait on Pixi's release word.
  `_waitForPose` and its switch go.
- Tests: `frameChainWait.test.js` rewritten: one frame per publish, never a stale pose, the capture matching the pose's
  frame, Pixi's release waited for, pause and resume, the scene's end lets the wait go.
- Measure: `preRender`, keyedPack, Predator heavy. Gate as FO-3's.

### FO-5: particles at the drawn frame's clock; the particle worker on the bell

- `ParticleLayers.update` and the decal landings take the queue's clock instead of `Time.readSimNowInto`; the particle
  worker wakes on logic's bell (as E-657's plan wants) and is waited for by nobody.
- Tests: a burst emitted two frames ahead of the drawn frame is unborn in the call list; a call read three frames late
  draws aged; impacts reach logic within three frames (a counter under `workerHarness.mjs`).
- Measure: `bullets`, `nav`, particleEmit, decals; films in motion of a muzzle flash and a hit, old and new.

### FO-6: Pixi as its own stage (only if FO-0 found a scene for it)

On the queue's publish, or on its rAF taking the newest queue; the pose's third slot. Gated by `glFrameRecorder`
(frames presented, pacing) on both GPUs and both backends, `compareCaptures`, films in motion.

### FO-7: the sitting

FO-2 to FO-6 against main: ABAB, both sides from worktrees, `--src`, every FO-0 scene at both loads, plus
`bench:scoreboard` and measure:all. Predator's physics and spatial judged only when the battles match (N-674).
**Keep:** no scene worse (the owner stage's own step 3 % or more worse, fewer frames presented, or CPU a frame 3 % more
at the catalog load); frames presented or capacity up by 5 % or 8 % where FO-0 found the pipe's gain; a heap trace
of pre-render, physics and Pixi flat. **Reported, not gated:** both lag paths per scene, with every scene past three
frames named and its stage sum.

### FO-8: the documents and the record

`WORKERS_ARCHITECTURE.md` ("How a Frame Flows": waits become wakes), `configDefaults.js` and `types/weed.d.ts` as the
owner decides, `DEVLOG.md`, the register.

## Risks, and what stops the work

- **The gain is Predator's alone,** or noise (one search a side so far), or **contention eats it** at the edge (R-0927's
  20 to 36 %): FO-0's edge loads read both before any code, and narrow or stop the plan.
- **The capture costs more than estimated:** a C copy (`pose_publish.c`), then the copy on the MiscWorker, then stop.
- **Sync-query scenes serialize** (`liquidfunQuery`, `queryAabb` guard it); **`waitAsync` wakes** on Windows, three on
  the path (FO-0's p99 gates); **torn statics** at the edge (accepted, R-2864; if films show them, the copy grows to
  about 120 bytes an entity); **bursts ahead of the sprites** if FO-5 is skipped.

## The MiscWorker (E-657) afterwards

- Logic stays on the vsync, so the MiscWorker's window (logic's bell to the next logic frame) is unchanged; it is the
  particle worker's stage grown. **The bell changes owner:** once the list merge leaves logic0, physics and pre-render
  wake on "logic done and lists merged", rung by the MiscWorker (E-657's plan takes this).
- **The capture can move to it,** off logic's path, if FO-2's copy costs too much there.

## Decisions for the owner

1. **The three wait keys** (`physics.waitForLogic`, `preRender.waitForPose`, `renderer.waitForQueue`) and the bench
   page's `?frameChain=0`. After FO-3 and FO-4 the first two mean nothing. Proposed: remove them when the steps land,
   one path. They are config keys in the guide: an API change. Not answered yet.
2. **Statics live: decided** (R-2864), and it holds under R-2865: a change set in N+2 may show on N's positions.
3. **Lag: decided** (R-2865): both paths measured from FO-1 on and reported, three frames the ceiling, no gate.
4. **Proposed: particles drawn at the drawn frame's clock** (FO-5): a burst shows with its own frame's sprites, up to
   three frames after the emit in wall time, instead of ahead of them.

## What was verified in code, and what is inferred

- **Read in the code:** the workers' rAF and the lighting worker's wake; both dt; the waits and their switches; the pose
  publish, gate and latch; the collect's and emit's columns; the dirty marks; the query ring; the camera's latch; the
  meter's stamp; logic's entity split (index modulo the workers); sync queries answered between steps; `stepSpinPays`;
  the particle rings (birth stamp, `CALLS`, `RingCalls._look`, the age test, `gpuCallRows`), Pixi's particle clock and
  the queue's animation clock (`_queueAnimClock`), the bullets' ends and their upload.
- **Inferred:** the pipe's CPU causes; pre-render and spatial building on an unchanged input; the byte counts and copy
  times; a late bullet end drawn past the hit; Pixi's live reads beyond meshes and the lighting worker's children (the
  scribble test finds the rest); no Box2D sync query in Predator's logic; the lag arithmetic and every scene's gain.
