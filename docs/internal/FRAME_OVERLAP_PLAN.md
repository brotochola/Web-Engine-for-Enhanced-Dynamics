# The simulation of frame N+1 beside the drawing of frame N (E-661): a plan

Status: plan only, 2026-12-15, read on main `70c20153`. Nothing built or measured for it. FO-0 comes first and can
stop the plan.

The frame chain (E-198, kept 2026-11-12, R-0927) makes each stage wait for this vsync's output of the stage before it.
It wins input lag and CPU under normal load. At the edge it holds about 15 % fewer people than a free-running pipe (one
capacity search a side, R-2859). This plan keeps the chain's order and its lag, and lets the stages run past the
vsync: physics starts on logic's bell instead of the vsync, pre-render on physics' publish. The presentation of frame
N then runs while logic and physics run frame N+1.

**The owner's decisions (R-2860, 2026-12-15):** the engine must really work in parallel; this plan before E-657 (the
MiscWorker), right after E-563 (the lighting worker, merged 2026-12-15). **The lag he accepts** (R-2864, later the same
day, after reading this plan): one frame of input lag when everything fits the vsync, two at the edge, as in any
engine (16.7 and 33.3 ms at 60 Hz). That replaces R-2860's "no more than the chain gives today". The pipe's 36 ms
under normal load is still over it.

Related: [`HOW_WE_MEASURE.md`](./HOW_WE_MEASURE.md), [`ENGINE_CODE_RULES.md`](./ENGINE_CODE_RULES.md),
[`LIGHTING_WORKER_PLAN.md`](./LIGHTING_WORKER_PLAN.md) (a worker that already steps on a publish),
[`LOGIC_TO_PARTICLE_WORKER_PLAN.md`](./LOGIC_TO_PARTICLE_WORKER_PLAN.md) (E-657),
[`../guide/WORKERS_ARCHITECTURE.md`](../guide/WORKERS_ARCHITECTURE.md) ("How a Frame Flows").

## In short

- **What starts a frame.** Logic stays on the vsync and reads this vsync's input, as today. Physics starts when every
  logic worker has finished (logic's bell). Pre-render starts when physics publishes the pose. The lighting worker
  already starts on pre-render's publish. Pixi stays on its vsync and its queue wait.
- **What overlaps.** When the four stages do not fit in a vsync, they no longer drop to last vsync's data. Physics' step
  may run past the next vsync while logic's next frame starts on time. Pre-render and Pixi of N run beside logic and
  physics of N+1. Physics gets a whole vsync for one step (the pipe's limit); the input's path stays the chain's.
- **The capture.** Physics, at its wake, copies the frame's positions (every entity's Transform pose, the activity
  bytes, the spawn generation, the camera, the clock) into the pose slot it will publish. The presentation reads
  positions only from there. About 26 bytes an entity, 1.5 MB a frame in Predator heavy. Sprite statics stay live:
  their dirty marks already tolerate a setter racing the emit (N-459), and a copy of them would be about 7 MB.
- **Lag.** Normal load: today's timeline plus the capture, 5.2 to 5.9 ms predicted (5.2 and 5.6 on record). Heavy: 27
  to 29 ms predicted on both paths, against 28.3 and 28.5 on record for the faster path only.
- **Frame rate.** Heavy: physics' own step (15.4 to 16.4 ms) limits every model; 57 to 59.5 fps as today. The gain is
  at the edge: the pipe's capacity (crowd 2.75 on record) with the chain's lag.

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
| Capacity (`runCapacity` predatorNight, one search a side) | crowd 2.4; at 2.5 physics p99 27.39 ms | crowd 2.75; at 2.85 physics p99 18.5 |

- **At crowd 2.5 physics does not wait for logic** (R-1104): its budget is below zero; it starts on the vsync and
  publishes about 14 ms in. **Heavy, after LW-9** (R-2862): pre-render's own step 4.98 ms, lighting 2.80, Pixi 4.09.
  Logic's own step at crowd 2.5: 2.04 ms (R-2497).
- **N-674** (side B of a Predator sitting played a busier battle), kept 2026-12-15 (16698549, R-2863): the fight drifts
  from the save (physics' awake bodies 2 660 to 13 596 in one A/A), so the ABAB runner reports physics and spatial, not
  judged, when the two sides' battles differ by more than 25 %. Physics' own step is judged on a physics stress scene.

## The frame today

### Who starts each frame

- **Every worker runs on its own `requestAnimationFrame`**: `AbstractWorker.scheduleNextFrame` (logic, spatial,
  pre-render, particle), the physics host's `gameLoop` (`physicsHostImpl.js`), Pixi through Pixi's ticker
  (`onCustomSchedulerStart`), main through `Scene.startMainLoop`. They fire within 0.1 to 0.2 ms of each other (R-0927,
  R-1218). `fixedFps` and `noLimitFPS` replace the rAF with a timer; Predator uses neither.
- **The exception:** the lighting worker steps on pre-render's publish (`LightingWorker.scheduleNextFrame`,
  `Atomics.waitAsync`, LW-8).
- **No fixed timestep.** Logic's dt is its wall time since its last frame, 0 to 100 ms (`updateFrameTiming`).
  Physics' dt is its own wall delta, capped at 1/20 s and split into steps of at most 1/30 s (`splitFrameDt`, B7; one
  step once a step costs over 16.7 ms, N-264). After a missed vsync the next frame steps a double dt. The sim clock
  (`Time.simNowMs`) moves at main's frame (`Time._stepSimFrame`).

### The waits, in order

1. **Logic waits for main's frame** (`LogicWorker.beforeUpdate`, E-219): at most `min(period / 8, about 0.95 ms)` on
   `frameChain[1]`. Chrome dispatches pointer events just before main's rAF.
2. **Logic's frame end** (`afterUpdate`): `frameChain[0]` plus one, and the bell `frameChain[2]` rings.
3. **Physics waits for every logic worker** (`waitForLogic`, `weedjsPost.js`): asleep on the bell, answering sync
   queries between rings (`serviceChainQueries`). Budget `min(period − step − 6, 0.4 · period)`, none under 0.5 ms; a
   timeout turns it off for 120 steps.
4. **Pre-render waits for the pose** (`PreRenderWorker._waitForPose`): budget `min(period − step − 4, 0.6 · period)`;
   it marks the pose out consumed first; a timeout turns it off for 120 frames. Before it, `pixiIsMoreThanOneFrameBehind`
   may skip the frame.
5. **Pixi waits for the queue** (`PixiRenderer._waitForQueue`): budget `period − step − 1`, at most 0.75 of the period;
   a timeout turns it off for 2 frames, doubling, up to `QUEUE_WAIT_OFF_MAX`.
6. **Spatial** starts on the vsync, or on logic's bell (`spatial.startOn: 'logicDone'`, E-328); logic reads its rows
   `TYPED_NEIGHBOR_LEAD` (2) frames later. **The particle worker** waits for nobody.

On Windows a timed `Atomics.wait` of 1 ms or more that nobody notifies sleeps to the timer's period, about 15 ms. A
budget that runs out can cost a vsync. A frame that runs past the vsync misses the next rAF.

### What the presentation reads, and how it is buffered

| Data | Written by | Read by | Buffering | Under the overlap |
| --- | --- | --- | --- | --- |
| Bodies' pose | physics (`publishPose`) | pre-render, Pixi, logic, lighting | two slots; physics skips a publish while the last is unconsumed (`posePublishBlocked`) | safe |
| The slot before (interpolation) | physics | pre-render with `preRender.interpolation` (off by default) | the same two slots | rewritten under it |
| Transform pose of bodiless entities | logic, particle (bullets) | the collect and the emit | live | torn |
| Transform of bodies (Box2D's heap) | physics, at each step | the emit's glow rows (`tX`, `tY`), `collectVisibleLights`, Pixi's meshes (`liveX`), the lighting worker's children | live | torn |
| LiquidFun particles (`lf.x`, `lf.y`) | physics | pre-render, Pixi | live | torn |
| Activity bytes, slot reuse | logic0 (spawns, despawns) | the collect | live | a reborn slot drawn at the old place |
| Sprite statics, lights, casters, Adobe and LPC columns, meshes | logic | the emit, Pixi | live; dirty marks taken by atomic exchange, with the late mark (N-459) | a frame early |
| The precomputed queries | logic0 | pre-render | a ring of 3 snapshots | safe |
| The camera | logic or the page | pre-render (`latchCamera`) | a sequence lock | a frame newer than the positions |
| The sim clock | main | pre-render (the animation clock) | a sequence lock | a frame newer |
| The render queue | pre-render | Pixi, lighting | two slots and backpressure | safe |
| Decal stamps, GPU particle bursts | any thread | Pixi | rings | a frame early |

In the chain's normal case nothing tears: the stages run one after another inside the vsync. The same rows tear in
the pipe and whenever a chain wait runs out. Until E-198 every worker woke together, so the engine tolerates these
races; the overlap would make them routine at the edge.

## What the code says about the first reading

1. **Confirmed:** every worker starts on its own rAF and nothing fixes dt. No new clock is needed; physics can take its
   dt from logic's frame.
2. **Not as stated: "the simulation of N+1 starts when the presentation takes its snapshot."** Pointer events are
   dispatched aligned to Chrome's frame (R-0925, E-219): an earlier logic reads nothing newer, and when both stages fit
   in a vsync it would run the simulation ahead of the display. Logic stays on the vsync.
3. **What gives physics the whole vsync is its start on logic's bell instead of the vsync.** It steps this frame's
   forces as soon as logic is done, and its step may cross the next vsync. The path stays logic, physics, pre-render,
   Pixi.
4. **At the edge the chain already does not wait for logic** (R-1104): physics starts on the vsync and steps the forces
   of logic's previous frame. The chain's body path is a frame longer there, and its 15 % loss is not physics waiting
   for logic. Where it goes is FO-0's question.
5. **The meter follows the faster path.** `latchPhysicsPose` gives the queue the newer of logic's stamp and the pose's.
   At heavy load the chain draws logic's live state a vsync after logic, without waiting for physics: 28 ms is
   logic's path. An input that moves a body through forces takes longer, and nothing measures it.
6. **The camera is latched at pre-render's start already.** In the overlap that start can fall after logic's next frame
   began: the camera would be a frame ahead of the positions, and the world would jitter under a camera that follows a
   bodiless entity. The camera goes into the capture instead.
7. **One frame in flight already holds** between physics and pre-render (two slots, the consume gate) and between
   pre-render and Pixi (two slots, backpressure), except for interpolation's slot.

## The design

```
        vsync k                          vsync k+1                        vsync k+2
logic   |[L N]                           |[L N+1]                         |[L N+2]
physics      [capture][step N ............ ]  [capture][step N+1 ..........]
pre-render                                 [pre-render N]                   [pre-render N+1]
Pixi                                     |  wait  [draw N]                |  wait  [draw N+1]
lighting                                          [pass, behind]                   [pass]
```

At the edge physics' step crosses the vsync; logic N+1 starts on time; physics N+1 starts at logic N+1's end, or at
physics N's end if later. Under normal load every bracket ends inside its vsync, as today.

### Where each wait goes

- **logic.waitForInput (E-219)** stays.
- **New: logic's capture guard.** Logic waits at its frame's start while physics copies, one bounded wait under 1 ms
  (the Windows rule). Under normal load it never waits.
- **physics.waitForLogic becomes physics' wake**: `Atomics.waitAsync` on the bell. No budget, no 120-step switch;
  sync queries are answered by the query wake (`pumpQueryWake`), as between steps.
- **preRender.waitForPose becomes pre-render's wake**, on `poseSync[0]`; without physics, on logic's bell. The
  backpressure skip becomes a wait on Pixi's release word (`renderQueueSync[1]`), then the newest pose.
- **renderer.waitForQueue** stays until FO-6. **posePublishBlocked** stays: physics skips a publish, never waits.
- Every wait left on the path ends on a notify. Timeouts are safety nets of LW-8's kind (500 ms).

### Pacing: one frame in flight per link

- **Logic** runs once a vsync: the simulation never runs ahead of real time.
- **Physics** steps once per logic frame, with that frame's dt (logic0's frame starts, from the frame clock). If
  logic's next frame ends during a step, the next step takes the newest finished frame and the time since the last
  step (`splitFrameDt`, N-264's cut). Forces are state and commands a ring, so nothing queues: today's missed vsync.
- **Pre-render** takes the newest pose; physics publishes N+2 only after pre-render latched N+1. **Pixi** takes the
  next queue.

### The capture

Physics wakes on the bell, checks the guard, and copies into the slot it will publish (`poseFrame & 1`, held by no
reader):

- Transform's x, y, rotC, rotS of every entity into the slot's four channels, and z (DX-WORLD3D) into a fifth. The
  layout is mirrored by hand in `physicsHostImpl.js`: the channel is appended.
- `Transform.active`, `SpriteRenderer.active` and `Messages.spawnGen`: the collect drops a row whose generation changed,
  so a slot reborn in N+1 is not drawn at N's place.
- In the slot's header: the camera (with the follow snapshot), logic0's frame time (the animation clock), logic's
  latency stamp.
- The step's `publishPose` writes the bodies' rows over it, as today. E-327's skipped rotations stay right: the
  capture wrote the newer values.
- LiquidFun's positions go into a published pair beside the pose, about 8 bytes a particle.
- Without physics, pre-render makes the same capture at its wake into a pair of its own: one function, two callers.

**The guard:** two words of the frame chain, logic's frames begun and "capturing". Physics sets the flag, then compares
begun with done; if a logic frame runs (overload), it clears the flag and takes the next ring. Logic adds to begun,
then reads the flag. Both sequentially consistent.

**Readers:** the collect reads every row's position from the latched slot, not only the bodies'; so do the glow rows,
`collectVisibleLights`, Pixi's meshes and the lighting worker's children. `latchCamera` and the animation clock read
the header. **Interpolation** needs a third slot, or the consume mark moved to the end of the reads: FO-3 picks.

**Cost:** about 26 bytes an entity. Predator normal, about 16 000 people: 0.4 MB. Heavy, about 56 000: 1.5 MB.
Estimated 0.05 to 0.5 ms; FO-0 measures it.

### What a game sees

Input, tick order, dt, `Time` and the page's reads of positions are unchanged. The camera and the animation clock are
logic N's, from the capture.

1. **Under normal load: nothing.** Every stage ends inside the vsync, as today.
2. **When physics' step crosses the next vsync:** logic's next frame sees bodies at N−1 until physics' finalize, then at
   N; that step's collision callbacks come a frame later; its Box2D sync queries wait for the step's end. Today at the
   edge logic always runs during physics' step, so this is less than today.
3. **When the presentation of N runs after logic N+1 began:** statics or light settings set in N+1 can show on N's
   positions; a decal or a GPU particle burst stamped in N+1 can show with N. The pipe does this today.
4. **The pointer's world position and `isOnScreen`** use the newest drawn frame: at the edge a frame older than today.

## The lag budget

ms after the vsync in which the input is read. On record: R-2859, R-2862, R-2497. Predicted: the design's arithmetic,
which FO-0's numbers replace.

| Stage | normal, today | normal, overlap | heavy, today | heavy, overlap |
| --- | --- | --- | --- | --- |
| Main's frame, logic's input wait | under 1 | the same | under 1 | the same |
| Logic's own step | FO-0 | the same | FO-0 (2.04 at crowd 2.5) | the same |
| The capture | none | 0.05 to 0.1 | none | 0.15 to 0.5 |
| Physics | after logic | on logic's bell, the same place | on the vsync, logic's previous forces, 15.4 to 16.4 | on logic's bell, this frame's forces |
| Pre-render | after the pose | on the publish | on its vsync, the last pose, about 5.0 | on the publish, about 5.0 |
| Pixi | waits for the queue | the same | 4.1 | the queue about 8 ms into its vsync, inside its budget (about 11.6), 4.1 |
| Path's end | 6.47 p50, 9.31 p95 | the same plus the capture | 15.71 p50, 28.97 p95 | about 29, across a vsync by design |
| INPUT_LAG_MS | 5.2, 5.6 | 5.2 to 5.9 | 28.3, 28.5 (logic's path) | 27 to 29, both paths |
| The body's path (FO-1) | as above | as above | about two vsyncs more (est.) | 27 to 29 |

- **Heavy, the arithmetic:** logic done at about 3.5 ms; the capture to 3.8; physics' step to 19.7; pre-render done at
  24.9, 8.2 ms into the next vsync; Pixi waits 8.2 and draws 4.1: 29.0. The meter read about 1.2 ms under the path's
  end under normal load: 27 to 29.
- **The frame rate heavy:** 57 to 59.5 fps, as both today; no presentation frame lost to a wait that runs out.
  `runFramePhase`'s "frames over 16.7" no longer means a lost frame: frames presented and each stage's own step judge.
- **The edge (crowd 2.4 to 2.75):** physics' step, 12 to 16 ms, fits a vsync; the path is about 26 ms. Capacity
  predicted at the pipe's, if FO-0 finds the chain's loss where this design removes it.
- **Heavy is inside the owner's limit** (two frames, 33.3 ms, R-2864) by about 4 ms; normal load inside one frame by
  about 11 ms.

## Work items

One change a commit. The rules that bite: no per-frame allocation (each `Atomics.waitAsync` makes a promise; the
lighting worker took one a frame, FO-5's heap trace checks); waits on Windows never in sub-ms slices; worker fields
declared in the constructor with their final type (`workerShape.test.js`).

### FO-0: measure before any code

No code but FO-1's tools. One record. Installed Chrome on the GTX 1650, WebGL, `--src`, AC power, `SITTING.lock`.
Chain against pipe is one tree with `?frameChain=0`, so N-674 does not apply.

- **Capacity again:** `runCapacity` predatorNight, three searches a side, alternated.
- **Where the chain loses at the edge:** `runFramePhase` at crowd 2.4, 2.6 and 2.75, both modes: each worker's start and
  end against the vsync; physics' steps a frame (FO-1); E-581's wait totals (waits past their budget, by 1 ms or more);
  frames presented. Timed waits overrunning on Windows, double steps after a missed vsync, or contention?
- **The lag on both paths** (FO-1's meter), `--input-every 50`, 30 s, two runs a side: normal, crowd 2.6, heavy.
- **The timeline:** each worker's own step, p50 and p95, at crowd 1, 2.4 and 3.5; the share of frames where logic +
  physics exceeds the vsync, and where physics + pre-render does.
- **The capture's cost:** FO-1's kernel at Predator's entity counts (crowd 1, 2.4, 3.5, the pool), full columns against
  bodiless rows only.
- **The wake:** `Atomics.waitAsync` notify to callback, p50 and p99 (the lighting worker's frame start after
  pre-render's publish, from the frame clock).
- **Go:** the pipe beats the chain by 8 % or more in all three pairs; the capture 0.3 ms or less (p95) heavy; the wake
  0.3 ms or less (p99). **Stop:** under 5 %: the chain stays and E-661 closes with the numbers. **If one timed wait's
  overrun explains the loss**, that fix goes first as its own row, then FO-0 again.

### FO-1: the measurement tools (their own commits)

The body's path lag (a second `LagMeter` on the pose's stamp, `INPUT_LAG_POSE_*`); physics' steps a frame and frames
with more than one; frames whose pre-render reads ran after logic's next frame began;
`tests/bench/framePositionsCaptureMicrobench.mjs`. Files: `latencyStamp.js`, `pixiWorker.js`, `physicsHostImpl.js`,
the stats schemas, the runners. Tests: the meter's unit test, the counters under `workerHarness.mjs`.

### FO-2: physics steps on logic's bell

- The physics host's `gameLoop` is scheduled by `Atomics.waitAsync` on `frameChain[2]` until `frameChain[0]` reaches
  the logic workers' count; dt from logic0's frame start; overload as in "Pacing". `waitForLogic` and
  `serviceChainQueries` go. Lockstep (`stepOnce`), `fixedFps` and a scene without logic workers keep today's clock.
- Files: `physicsHostImpl.js`, `weedjsPost.js`, `box2dSyncSlotImpl.js`, `logicWorker.js`.
- Tests: `physicsChainWait.test.js` rewritten: one step per logic frame with its dt; never two for one logic frame; a
  frame that ends during a step starts the next at once; pause and resume; a sync query during the wait answered.
- Measure (`--early`): Predator normal and `liquidFunQueryStressScene` (sync queries every tick). Gate: lag and
  physics' own step within the A/A band, no double steps. The edge is not judged alone: pre-render still waits.

### FO-3: the capture

- As in "The capture": the copy and its guard, z's channel, the header, LiquidFun's pair, the readers, interpolation's
  slot; without physics, pre-render captures.
- Files: `weedjsPost.js` (`pose_publish.c` if a C copy is faster), `physicsHostImpl.js`, `preRenderWorker.js`,
  `preRenderCollectClient.js`, `preRenderEmitClient.js`, `wasm/preRenderCollect.c` (the generation's drop),
  `pixiWorker.js`, `wallPoseLatch.js`, `sceneSharedBuffers.js`.
- Tests: **the scribble test.** Under `workerHarness.mjs`, after the capture a second thread writes sentinels into every
  Transform pose column and LiquidFun's positions; pre-render's queue (collector, emit rows, glow rows) is byte-identical
  to the one built without them. A reborn slot is not drawn. The guard holds against a racing logic frame.
- Measure: the capture's time, Predator normal and heavy. Gate: 0.3 ms or less (p95) heavy; normal lag within 0.1 ms of
  FO-2's.

### FO-4: pre-render steps on the publish

- `PreRenderWorker.scheduleNextFrame` waits on `poseSync[0]` as `LightingWorker.scheduleNextFrame` waits on the queue
  (one `AbstractWorker` helper for both, if it stays small). `_waitForPose` and its switch go.
- Tests: `frameChainWait.test.js` rewritten for pre-render: one frame per publish, never a stale pose, Pixi's release
  waited for, pause and resume, the scene's end lets the wait go.

### FO-5: the sitting

FO-2 to FO-4 against main: ABAB, both sides from worktrees, `--src`. Predator's physics and spatial are judged only
when the two sides' battles match (N-674's check); physics' own step is judged on `liquidFunQueryStressScene` and a
physics stress scene.

- Predator by night, normal and heavy: both lag paths, every worker's `STEP_MS − WAIT_MS`, frames presented, CPU a
  frame; a heap trace of pre-render and physics.
- `runCapacity` predatorNight, three searches a side. `liquidFunQueryStressScene`; BoidsScene (R-0927's spatial gain
  holds).
- **Keep:** lag within one frame (16.7 ms) under normal load and two (33.3 ms) heavy, on both paths (R-2864); capacity 8 % or more above main's;
  no worker 3 % or more worse; frames presented not fewer. **Stop:** lag above main's after the knobs are tried.

### FO-6: Pixi's wait

The queue now reaches Pixi at any phase of its vsync. If FO-5 shows Pixi's waits running out: its budget first, then
Pixi on the publish. That draws outside rAF (OffscreenCanvas commits at the task's end), so it goes only with
`glFrameRecorder` (frames presented, pacing) on both GPUs and both backends, `compareCaptures` and films in motion.

### FO-7: the documents and the record

`WORKERS_ARCHITECTURE.md` ("How a Frame Flows": four waits become a guard and three wakes), `configDefaults.js` and
`types/weed.d.ts` as the owner decides, `DEVLOG.md`, the register.

## Risks, and what stops the work

- **The capacity gap is noise** (one search a side so far): FO-0 stops the plan under 5 %. **Or it is elsewhere**: if
  one wait's Windows overrun takes the 15 %, a small fix gets most of it first.
- **The capture eats the gain** or adds lag under normal load: bodiless rows only, then the copy beside physics' step
  in another worker (below), then stop.
- **Heavy lag over two frames (33.3 ms).** Predicted 27 to 29; today's meter follows logic's path only. FO-5 reads both.
- **Sync queries serialize.** A logic frame that queries Box2D while physics' step crosses the vsync waits for the step;
  physics' next start moves later. Predator's rays are the grid's (`Ray`); `liquidFunQueryStressScene` is the test.
- **More overlap, more contention.** On 4 cores (R-2862 read physics and spatial worse beside the lighting worker, but
  on Predator's drifting battle: not firm, R-2863) and on the phone it is measured, not assumed.
- **`waitAsync` wake latency** on Windows: two wakes on the path; FO-0's p99 gates.
- **Torn statics** stay at the edge, as the pipe has them. If films show them, the copy grows (about 120 bytes an
  entity).

## The MiscWorker (E-657) afterwards

- Logic stays on the vsync, so the MiscWorker's window (logic's bell to the next logic frame) is unchanged.
- **The bell changes owner.** Physics wakes on logic's bell and syncs bodies first (`syncBodies`). Once the list merge
  leaves logic0, physics (and pre-render without physics) must wake on "logic done and lists merged": the MiscWorker
  rings the bell. E-657's plan takes this.
- **The capture can move to it.** If the copy costs too much on physics' path, the MiscWorker copies beside physics'
  step, in its own window: physics writes Transform only at its step's end. The lighting worker stays as it is.

## Decisions for the owner

1. **The three wait keys** (`physics.waitForLogic`, `preRender.waitForPose`, `renderer.waitForQueue`) and the bench
   page's `?frameChain=0`. After FO-2 and FO-4 the first two mean nothing. Proposed: remove them, one path. They are
   config keys in the guide: an API change.
2. **Statics live: decided** (R-2864): a change set in N+1 may show on N's positions at the edge, as in the pipe today;
   a frame or two of that is fine. The alternative copied about 7 MB a frame heavy.
3. **The lag measure: decided** (R-2864): both paths measured from FO-1 on, judged against one frame under normal load
   and two at the edge.

## What was verified in code, and what is inferred

- **Read in the code:** the rAF scheduling of every worker and the lighting worker's publish wake; physics' dt
  (`gameLoop`, `splitFrameDt`) and logic's (`updateFrameTiming`); the waits, their budgets and switches; the pose
  publish, its gate and latch; the collect's columns (`writeCollectColumns`) and the emit's (`EMIT_SLOTS`); the dirty
  marks' atomic exchange (`preRenderEmit.c`); the query snapshot ring; the camera's latch; the meter's stamp
  (`latchPhysicsPose`); main's input publish and sim clock step.
- **Inferred:** that the pose slots are indexed by entity for every entity (FO-3 checks); the byte counts and copy
  times; Pixi's live reads beyond meshes, G-buffer flags and the decorations' owner (the scribble test finds the rest);
  that Predator's logic makes no Box2D sync query; the lag arithmetic.
