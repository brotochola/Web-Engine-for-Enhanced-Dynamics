# The lighting worker: the light's CPU work one or two frames late (E-563): a plan

Status: started 2026-12-15 on branch `lighting-worker`. LW-0 measured (R-2850: the pass is 15 to 43 % of pre-render's
own step in the heavy Predator cases, go). LW-1 done (the scenes' knobs). LW-4 kept on its own (E-658, R-2851:
pre-render −48.4 % in visPolyStressScene at interval 2), done before LW-2 because it stands alone. LW-5 built
(the worker kind, empty). LW-2 built (the pass as `ShadowPack` and `WallRowsPass`, golden byte for byte); LW-2
and LW-5 kept as hygiene (R-2852). LW-3 built and checked (R-2855: 16 captures of 16 byte for byte, Predator neutral at
intervals 1 and 2). LW-6 built and checked in the browser (R-2856: 16 captures of 16 byte for byte). LW-7 kept (R-2857: the renderer's part after pre-render's publish −9 to −13 %). LW-8 passed (R-2858: no shadow rows
older than 2 frames, after two fixes). LW-12 (each light on its own frame of the interval, the owner's idea) parked on its premise (R-2861: no frame lost to the light's every-other-frame work on either GPU). LW-9 kept (R-2862: pre-render's own step −21 to −40 % in Predator's heavy cases). LW-10 done, and the final trace pass. Next: the merge to main. Register row E-563 (a lighting worker of its own) was closed "not done" on 2026-12-13 (R-2722, the closing
record) and reopened by the owner on 2026-12-14 (R-2834) with the decisions below.

The first plan (2026-11-28) put the light's CPU work in a worker that ran **in the same frame**: it waited for
pre-render's emit, and Pixi waited for it. This plan drops both waits. The lighting worker reads a render queue that
is already published, in the one vsync in which nobody writes it. Pixi draws with what the worker finished the vsync
before. The shadows are two frames late and nobody waits for anybody.

**The owner's decisions (2026-12-14):**

1. The light work gets a worker of its own, `src/workers/lightingWorker.js`. Not the particle worker.
2. No public key. The engine decides when the worker exists.
3. A delay of one or two frames is fine for lights, shading and shadows, in any mix. Margin to run in parallel is
   worth more than freshness.

Related: [`HOW_WE_MEASURE.md`](./HOW_WE_MEASURE.md) ("Before any code: the premise", "What counts as faster"),
[`ENGINE_CODE_RULES.md`](./ENGINE_CODE_RULES.md), [`ELASTIC_WORKERS_PLAN.md`](./ELASTIC_WORKERS_PLAN.md) (DX-ELASTIC:
workers parked and woken at run time), [`PHONE_PLAN.md`](./PHONE_PLAN.md) (DX-ANDROID: what a phone needs from the
engine), [`LOGIC_TO_PARTICLE_WORKER_PLAN.md`](./LOGIC_TO_PARTICLE_WORKER_PLAN.md) (E-657: logic0's entity lists kept
by the particle worker, which may become the `MiscWorker`).

## In short

- **What moves to the lighting worker.** Everything of the light that pre-render does today: the sun's caster rows,
  the lamps' stamp, the lamps' frames, the stamp's ids and fades, and the walls' sweep. This plan calls them **the
  pass**. Pre-render keeps no light code.
- **How.** The worker steps on its own `requestAnimationFrame`, like every worker. At its start it reads the newest
  published queue slot. Pre-render writes the other slot for that whole vsync, so the read races nothing. The worker
  writes its rows into its own two light slots.
- **Pixi takes the worker's rows at the start of its own frame**, before it waits for the queue. So its light
  preparation (uploads, the light data, the lamps' map plan, the shadow maps' draws) runs in time it spends waiting
  today: 4.7 ms a frame in Predator on record, more in the heavy case.
- **Ages.** Caster rows: two frames. The lamps the stamp picked and the walls' rows: one to two. The lights'
  positions: as today, read half a frame earlier. All steady; none depends on a race.
- **What it should buy.** Pre-render's light share leaves its step: 21.5 % at `lighting.updateInterval` 2 and 35.9 %
  at 1 in the heavy Predator case (R-2719). Pixi's light share leaves the path after the publish: 0.64 to 1.85 ms
  there. Scenes with little light work gain nothing (0.1 to 0.5 ms, R-2717).
- **What it costs in the picture.** A moving caster's shadow is drawn where the caster was two frames ago. A new lamp
  or a flash shows one frame late. After a camera cut, two frames draw the old view's shadows. "Visible
  consequences" lists each one.
- **When the worker exists.** Proposed engine rule: when the scene's config has `lighting.enabled` and
  `lighting.shadows` or `lighting.walls`. One path: no second mode, no key.
- **The MiscWorker.** The lighting worker and the chores worker of E-657 stay two workers and two plans. The reasons
  and an inventory of what a helper could take are in "The lighting worker and the MiscWorker".
- **LW-0 measures before any code.** The work is judged in scenes where the light work is heavy, not by which worker
  gates the demos.

## What is on record

The heavy case is Predator `crowd=3.5&light3d=1&hour=22&zoom=0.01`: about 54 000 entities in view, 48 lamps that cast
shadows. Times are each worker's step without its waits, in ms (R-2719, 2026-12-13).

| GPU, backend, interval | pre-render (its light work) | Pixi (its light work) | slowest worker |
| --- | --- | --- | --- |
| GTX 1650, WebGL, 2 | 7.76 (1.67, 21.5 %) | 3.45 (0.64) | spatial 10.55 |
| GTX 1650, WebGL, 1 | 9.36 (3.36, 35.9 %) | 3.49 (0.88) | not recorded |
| GTX 1650, WebGPU, 2 | 9.17 (1.75) | 4.98 (1.19) | physics 14.71 |
| Radeon, WebGL, 2 | 16.09 (3.99, 24.8 %) | 8.78 (1.85) | physics 29.87 |
| Radeon, WebGPU, 2 | 13.95 (2.82) | 7.87 (1.80) | not recorded |

- **Where pre-render's light time goes** (R-2497, Predator crowd 2.5 by night, interval 1, under the profiler):
  `_packGpuShadows` 3.52 ms, of which the stamp kernel `stamp_light_range` 2.00, the sun rows `_packGpuSun` 1.00 and
  the lamps' frames 0.34. The walls cost 0.00 there: Predator has none by default. R-2769 (the stamp kernel's
  branchless gather) has since taken 11 % off the kernel.
- **Where Pixi's light time goes** (R-2497, R-2719): `LIGHTS_MS` 0.43 and `SHADOWS_MS` 0.75 at crowd 2.5. Most of
  it is the submission of GL draws. On the CPU: `compactKeyedColumnRows` 0.49 ms, `binLightTiles` 0.18.
- **Pixi waits for the queue 4.68 ms a frame** at crowd 2.5 (R-2497).
- **When each worker ends** (R-2497, crowd 2.5, after the frame's start): pre-render 6.2 ms at the median and 9.2 at
  p95; Pixi 8.8 and 12.0. Logic's step is 2.04 ms.
- **Scenes with little light work**: 0.06 to 0.37 ms in the light stress scenes (R-2624), 0.1 to 0.5 ms in Buenos
  Aires and Misty (R-2717). The pass moves nothing worth moving there.
- **More threads are not free.** A third spatial worker in Boids took 12.4 % off each spatial worker and added 0.8 ms
  to physics (R-2676). On the ASUS laptop's 4 threads, Predator's workers read cheaper with fewer Box2D threads
  (R-1250, 2 pairs). The owner's position: a worker that works a few tenths of a ms does not take a core, so this is
  for LW-9 to measure, not a limit on the design.

## The frame today

Read in the code on 2026-12-14 (branch `dx-gpudeco`).

### The chain inside a vsync

- Every worker runs its frame from its own `requestAnimationFrame`. They start within about 0.1 ms of each other.
- E-198 (the wake chain) makes each stage wait for this vsync's output of the one before it. Pre-render waits for the
  pose (`_waitForPose` on `poseSync`). Pixi waits for the queue (`_waitForQueue` on `renderQueueSync[0]`).
- Pixi's wait is bounded: the period minus its own step minus 1 ms, at most 0.75 of the period. After a timeout its
  waits are off for 2 frames, and for twice as many after each further timeout, up to a cap (E-563's step 0, kept:
  Pixi waits on 99.9 % of Predator's frames, R-2623).
- The queue has two slots. Frame F lives in slot `(F − 1) & 1`. `publishFrame` stores F in `renderQueueSync[0]` and
  notifies every waiter on that word. Pixi stores the frame it gave back in `renderQueueSync[1]`.
- Pre-render skips its frame when the published frame is more than one ahead of the frame Pixi gave back
  (`pixiIsMoreThanOneFrameBehind`).

### Pre-render's frame (`PreRenderWorker.update`), in order

1. The skip test above. `selectWriteBuffers`. `latchPhysicsPose` (the wait for the pose). `latchCamera`.
2. The collect: the visible entities, LiquidFun, the Adobe and LPC lists, the mesh and parent poses.
3. `buildRenderQueue`: the emit, into this frame's queue slot.
4. `collectVisibleLights`: the list of lights in view, into `visibleLightsData`. It reads live Transform, LightEmitter
   and FlashComponent. About 0.05 ms.
5. `packSpriteAndShadowQueues` (`_packGpuQueues`): `clearGpuQueueHeader`, the sprites' pack, **the shadows' pack**
   (`_packGpuShadows`), then `writeGpuQueueHeader`, which writes the sprites' and the shadows' words together.
6. `buildVisibilityPolygons`: **the walls' sweep**, one row a lamp, into this slot's rows buffer.
7. `publishFrame`.

The shadows' pack, `_packGpuShadows`, in order:

- The tick's test (DX-LIGHTTICK, `lighting.updateInterval`: the light and its maps computed every N frames). On a
  frame the tick skips, `_republishGpuShadows` copies the last pack's rows into this slot.
- `_packGpuSun`: one row a caster in view, 8 floats, from the queue slot's columns (the kernel `casters_keyed_scan`).
  The frame of each sprite that the sun sees comes from `_keyedSunFrames`. The casters' "ways" updates go beside the
  rows.
- `_collectStampLights`: the lamps that cast, from live Transform and LightEmitter, culled with the frame's camera.
- `_stampAgainstSun`: the stamp, which picks each lamp's casters (`stamp_light_range`), under the budgets of N-413
  (a fading budget of shadows for each lamp).
- `_applyLampFrames`, then `_writeStampLightIds`: the lamps' ids and fades.

### Pixi's frame (`PixiRenderer.update`), in order

1. `consumeNextRenderQueue`: the wait, the slot, the pose that slot was made from, the slot's camera.
2. The camera's transform, `particleLayers.update`, `decalTiles.update`.
3. `tick.begin`: which halves this frame computes (see below).
4. `lighting.drawFrameLights`: on a light frame, `computeVisibleLights`, then `updateLighting`: the lamps' map plan
   (`lampMap.readTiles`), the walls' rows (`readWallRows`), the light data (`packLightData`), the light tiles
   (`binLightTiles`), the uploads.
5. `drawFrameSprites`, then `drawFrameShadows`: on a maps frame, the sun's map and the lamps' map from the rows. The
   sprites go first so that the statics the keyed caster rows point at are this frame's (E-191, casters keyed by
   entity).
6. `drawFrameCustomLayers`, then `lighting.renderLightingToTexture`: the light pass and its helpers, the LiquidFun
   light, the particles' lights.
7. `presentStage`, then the slot is given back.

### The tick today (`src/render/pixi/lightTick.js`)

- At interval 1 both halves run every frame.
- At interval N the **maps** half runs on frames where `frame % N === 0` and the **light** half where
  `frame % N === 1`. On the other frames Pixi shifts a kept copy of the light with the camera, and the light pass
  reads the sun's map as it was drawn, around the camera of that frame (`sunMapFollowCamera`).
- Both halves are forced on the first frame, on a resume, on a new N, on a resize, and when the camera turned or
  moved more than 32 px (`LIGHT_FOLLOW_MAX_PX`) since either half ran.
- Pre-render reads the interval in one place only, `_packGpuShadows`. It packs on the frames where Pixi draws maps.
- DX-AUTOQUALITY (the engine lowers quality by itself when frames run long) can raise the interval through its own
  word. Both sides read `LightingControl.frameInterval`, the larger of the two.
- The engine's default interval is 1. Predator and Buenos Aires set 2.

## Why the GPU work does not move

Unchanged from the first plan, and not read again for this one. A GPU context lives on one thread. A second context
would hold the atlas and the instances twice, and its commands would go through the same thread of Chrome's GPU
process. So every upload and every draw stays in Pixi. Software lighting on the CPU is out of scope.

## What the code says

Each point was checked in the code. The design is built on these.

**About the design as it was first asked for:**

1. **No CPU pack of particle lights exists.** `packParticleLights` is not in `src/`. The particles' lights are one
   more GPU draw of the particle layer (`particleLayers.drawLights`). There is nothing to move.
2. **The backward dependency of E-312 is gone.** E-312 (the emit skips a sprite row's statics when Pixi does not read
   them) once read the last pack's result. Today `_gpuSunKeyed` is written and returned by the pack and read by
   nothing in the collect or the emit. A pass that runs late changes no emit decision.
3. **Translating a wall's polygon by its lamp's move is wrong.** A row holds its own lamp point in its first texel
   and its vertices as offsets from that point. The shader tests a floor point against the row from that point
   (`wallVisibility` in `lightingBasic.frag.glsl`). So an old row, drawn as it is, keeps every wall's edge exactly on
   the wall. Only the place the light is cast from is old. Nothing is translated.
4. **A third or fourth queue slot is not possible, and not needed.** The emit keeps rows in place between frames
   R and R + 2 (the persist path, the keyed header's `SAME0/1` words, the `emitPersist*` regions). All of it assumes
   two alternating slots.
5. **The walls ignore the tick today.** `buildVisibilityPolygons` runs every frame at any interval. Pixi reads the
   rows only on light frames. At interval 2, half of the sweeps are never read (less what OL-9, the cache of a still
   lamp's row, already skips). LW-4 fixes this with or without the worker.
6. **Some inputs of the pass are single buffers that the next frame overwrites.** The collector's type and index
   arrays, `visibleLightsData`, and the older pose buffer. "Data lifetime" says what each one needs.
7. **The frame clock has custom workers' slots after spatial's.** The first plan put a new worker's slot there. A
   new fixed slot goes after the custom slots, or logic's and spatial's indices move (a test pins them).

**About the margin of two frames:**

8. **The queue of F − 2 cannot be read during frame F.** Its slot is frame F's slot: pre-render begins to rewrite it
   when vsync F starts. It **can** be read during the whole of vsync F − 1, when pre-render writes the other slot. So
   the worker reads it then, and everything that must live longer goes into the worker's own buffers.
9. **Pixi's shadow maps do not need this frame's queue.** `_drawMaps` reads the caster rows, the camera and zoom
   (for the sun map's fit), and the volumes' batch. It runs before this frame's custom layers are updated
   (`drawFrameShadows` comes before `drawFrameCustomLayers`), so the volumes in the maps already are the batch's
   last ones. With rows two frames old, the maps can be drawn before the queue arrives.
10. **The reason the sprites go before the shadows stops applying.** E-191's order makes the statics this frame's
    for rows of this frame. Rows of F − 2 point at statics Pixi uploaded when it drew F − 2 or F − 1. The rule
    that replaces the order: the early maps draw only rows no newer than the last queue frame Pixi drew (LW-8: no newer
    than the frame after it, which the renderer's next frame takes or passes).
11. **Work before the queue wait has been tried once.** The decal tiles went up before the wait (E-339) and were
    moved back (N-518): the upload ran while the particle worker stamped the same tiles, and both paid. The flush
    alone cost nothing. The lesson for this plan: what Pixi does early must not touch memory another worker is
    writing. The light slot Pixi reads early is the one the worker finished a vsync ago.
12. **The light tiles and the light pass need this frame.** `binLightTiles` bins in screen space with the frame's
    camera. The light pass reads this frame's sprites (the face map, the floor normals). Both stay after the queue.
13. **The lamps' map plan is Pixi's.** `lampMap.readTiles` handles at most `maxShadowCastingLights` lamps and reads
    Pixi's own state: the render target that exists, the size it settled on (`LAMP_MAP_SETTLE_FRAMES`), whether
    volumes cast (`shadowMaps._volumesCast`). It writes each tile's lamp point from live Transform.
14. **LiquidFun's light slabs are packed in screen space** with the frame's camera and LiquidFun's live heap
    (`packLiquidFunLightSlabs`). They stay after the queue unless their layout becomes world space.
15. **`compactKeyedColumnRows` reads Pixi's own state** (the entity batch's mirror of the statics, the casters' ways
    records, the texture table). It does not need to move: it goes early with the maps.

## The design

### The idea

- **Pre-render** does no light work. It publishes F as soon as the sprites' pack is done.
- **The lighting worker** steps on `requestAnimationFrame`. At the start of vsync V it takes the newest published
  frame, V − 1, reads that slot and live components, and writes one **light frame** into its own buffers. It waits
  for nobody and nobody notifies it. *(LW-8 changed the wake: on its own vsync it missed a scheduled frame now and
  then, so it steps on each publish instead, woken by the notify pre-render already sends every waiter. It still
  blocks nobody and holds no thread waiting.)*
- **Pixi** takes the newest complete light frame at the start of its frame, before its wait for the queue. During
  the wait it uploads the rows, packs the light data, plans the lamps' map and draws the shadow maps. After the
  queue arrives it draws the sprites, bins the light tiles and runs the light pass.
- **The age** of the caster rows is Pixi's queue frame minus the frame the rows were made from. In the steady state
  it is 2.

### Timing

Two periods at 60 Hz. Not to scale, and not a measurement of this design.

```
vsync         V                                 V+1                               V+2
pre-render    [build V]publish V                [build V+1]publish V+1            [build V+2]
lighting      [pack from slot V-1]              [pack from slot V]                [pack from slot V+1]
Pixi          [early: rows of V-2]..[draw V]    [early: rows of V-1]..[draw V+1]
slot of V-1   |<- nobody writes it ---------->| rewritten for V+1
```

- The worker and pre-render run side by side from the vsync's start. They write different slots.
- The worker has the whole period. Its heaviest step on record is about 4 ms.
- Pixi's early part uses the light frame the worker finished during the vsync before.
- In the heavy case pre-render publishes about 1.7 to 3.4 ms sooner than today (its light share), and Pixi has less
  to do after the publish.

### What is how old

At Pixi's frame F, in the steady state:

| What | Made from | Age |
| --- | --- | --- |
| The caster rows (sun, stamp, lamps' frames) | queue F − 2, read during vsync F − 1 | 2 frames |
| Which casters each lamp took, and its fade | the lamps where they were during vsync F − 1 | 1 to 2 frames |
| The walls' rows | the lamps and the walls' poses during vsync F − 1 | 1 to 2 frames; exact for still lamps among still walls |
| The lights in view, their positions, the lamps' tiles | live, read by Pixi at the start of vsync F | as today, about half a frame earlier |
| The light tiles, the light pass, the sprites | frame F | none |

### How the ages stay steady

- **Nothing races in the usual frame.** The worker reads a slot nobody writes for a period. Pixi reads a light slot
  the worker finished a period ago.
- **Latest wins.** At its start the worker takes the newest published frame it has not packed. It never queues one.
- **When the worker runs over a period**, it packs every other frame. The rows' age is 3 on some frames. Pixi counts
  it.
- **A guard for the torn read.** `renderQueueSync` gains one word: the frame pre-render has begun to write. The
  worker checks it after the scan. If pre-render began to rewrite the slot (the worker ran over), the pack is thrown
  away and counted, and the last light frame stays.
- **Pixi's early part draws only rows no newer than the last queue frame it drew** (point 10; LW-8: the frame after it). Otherwise the maps
  wait until after the sprites, where they are today.
- **A camera jump** past `LIGHT_FOLLOW_MAX_PX` is seen only after the queue arrives. That frame redraws the maps
  after the sprites with the frame's camera, as today. It is the rare path and keeps today's code.
- **Counters** are part of the design: the rows' age each frame (2, 3, more), packs thrown away, frames whose maps
  were redrawn late.
- **Lockstep** (`{ msg: 'step' }`, used by tests and captures) and the paused start (`Scene._drawPausedStart`) step
  pre-render, then the lighting worker, then Pixi. The age is 0 there and the result is the same on every run.

### The tick's schedule

- At interval N the worker packs the **shadows** from published frame P when `(P + 2) % N === 0`, so the rows arrive
  for the frame where Pixi draws maps. It sweeps the **walls** when `(P + 2) % N === 1`. At N = 1 it does both every
  step. At N = 2 it alternates, so its load is even.
- `lightTick.js` keeps its light half, its camera test and its shift. Its maps half changes its trigger: Pixi draws
  the maps in its early part when a newer pack has arrived, or after the sprites when the frame is forced.
- Pre-render's half of the tick goes away: the skip test and `_republishGpuShadows`. The light slot keeps the last
  pack, so nothing is copied on a skipped frame.
- A forced frame draws the newest rows it has: up to N + 1 frames old, where today they are up to N − 1. Pixi also
  sets a request word, and the worker packs at its next step out of schedule.
- DX-AUTOQUALITY's interval reaches the worker through the same `LightingControl.frameInterval`.

## Piece by piece

"Early" is Pixi's part before its wait for the queue. "Late" is after the queue arrived.

| Work | Reads | Owner today | Owner after | Age after |
| --- | --- | --- | --- | --- |
| The sun's caster rows (`_packGpuSun`, `casters_keyed_scan`, `_keyedSunFrames`, the ways updates) | the slot's columns; `entityFrameIndex`; ShadowCaster, DirectionalSprite and SpriteRenderer columns; the keyed header | pre-render | lighting worker | 2 |
| The lamps that cast (`_collectStampLights`) | live Transform and LightEmitter; the slot's camera | pre-render | lighting worker | 1 to 2 |
| The stamp (`_stampAgainstSun`, `stamp_light_range`) | this pack's sun rows and lamps | pre-render | lighting worker | 2 |
| The lamps' frames, ids and fades (`_applyLampFrames`, `_writeStampLightIds`) | the stamp's rows, components | pre-render | lighting worker | 2 |
| The walls' rows (`_buildVisibilityPolygonsSwept`) | its own list of lamps; the newest pose; Grid, Collider, LightOccluder; the row cache (OL-9) | pre-render, every frame | lighting worker, on the tick, last in its step | 1 to 2 |
| The list of lights in view (`_collectVisibleLights`) | live Transform, LightEmitter, FlashComponent; a camera | pre-render | Pixi, early, with its last camera and a margin | as today |
| The light data (`computeVisibleLights`, `packLightData`), its upload | live Transform, LightEmitter; tags from the tiles and the rows | Pixi, late | Pixi, early | as today |
| The lamps' map plan (`lampMap.readTiles`) | the stamp's ids; live Transform; Pixi's state | Pixi, late | Pixi, early | ids 2; lamp points as today |
| The rows' and the walls' uploads (`readWallRows`, the commits) | the light slots | Pixi, late | Pixi, early | — |
| The shadow maps (`_fitSunMap`, `compactKeyedColumnRows`, the draws) | the rows; Pixi's statics mirror; a camera | Pixi, late, after the sprites | Pixi, early, around its last camera; late on a jump | 2 |
| The light tiles (`binLightTiles`) | the light data, the frame's camera | Pixi, late | Pixi, late | none |
| LiquidFun's light slabs (`packLiquidFunLightSlabs`) | LiquidFun's heap, the frame's camera | Pixi, late | Pixi, late (LW-11 may move it) | none |
| The light pass, the particles' lights, the glow | the GPU, this frame's sprites | Pixi, late | Pixi, late | none |

**What the margin changed here.** With one frame of delay, Pixi's small CPU pieces looked like candidates for the
worker. With the light frame ready before Pixi's frame starts, they do not need another thread: they move **in
time**, into Pixi's wait, with no new shared buffer and no second caller. The worker takes the kernels (the scan, the
stamp, the sweep); Pixi keeps what touches the GPU and its own state.

## Data lifetime

### Where the margin is spent

The three choices, and why this plan takes the third:

- **A copy of the queue for each slot, made by pre-render at publish.** About 2.5 MB of copying a frame in the heavy
  case (the scan reads about 46 bytes a row), on the worker this plan wants to relieve. Rejected.
- **A longer life for the queue slot** (a third slot). Not possible (point 4).
- **The worker reads the slot in the vsync after its publish and keeps what it made.** The slot is stable for that
  whole vsync at no cost. Only the scan reads the queue; the stamp and the lamps' frames read the worker's own sun
  rows. So the queue is needed for about a quarter of the pass (1.00 of 3.52 ms on record), at its start.

### What each input is, and what it needs

Sizes are for the heavy case: about 54 000 rows, 48 lamps that cast, 512 shadows a lamp. They are computed from the
layouts' constants, not measured.

| Input | Where it lives | When it is overwritten | What the worker does |
| --- | --- | --- | --- |
| The queue slot's columns (about 99 bytes a row, 5.3 MB in use) | one set a slot | when pre-render begins the frame after the next | reads in place during the vsync after the publish; checks the guard word |
| The slot's camera, in float32 (28 bytes a slot) | one a slot | the same | needs the camera in doubles and the roots' count: the slot's header grows by about 64 bytes |
| The collector's type and index (5 bytes a row, 270 KB) | single | by the collect that runs in the same vsync as the worker's read | cannot read them: the sun's frames take the row's type and entity from the slot's `type` and `key` columns |
| `entityFrameIndex` (2 bytes an entity) | single, live | every emit | reads it live; a 16-bit store does not tear |
| `visibleLightsData` (4 bytes a light) | single | every frame | goes away: Pixi makes its list itself, the worker makes its own for the walls |
| The pose buffers | two, physics publishes | the older one, at physics's next publish | latches the newest pose itself and reads it without interpolation, so it never reads the older one; checks `poseSync` after the gather |
| Components (Transform, LightEmitter, ShadowCaster, Collider…) | single, live | any time | reads live, as pre-render does today |
| The stamp's scratch, `keyedSun`, `casterWays`, the visibility memory | single, owner pre-render | by their one user | becomes their one user |
| The pack kernel's column tables and results | single, used by the sprites' pack | every sprites' pack | gets a set of its own, the third (Pixi has had its own set since W9d) |

### The light slots

- **Two light slots**, each with the sun rows and their ways updates, the stamp rows and their lamp index, the
  lamps' ids and fades, and **a header of its own**: the counts, the flags, the queue frame the rows were made from,
  the camera they were made with, and the layout's version.
- **One state word**: the newest complete slot, and whether Pixi is reading. The worker writes the slot that is not
  the newest and then makes it the newest. Pixi reads the newest, or the one before it when the newest was made from a
  queue frame past the one it draws (N-726: LW-6 had left that half of LW-3's pick out, and a renderer slower than
  pre-render, always a queue frame behind, drew no shadow maps at `updateInterval: 1`, nor at a longer one after a
  camera jump).
- The margin is what makes two enough. Pixi reads the newest slot in the first ms of its frame. The worker writes the
  other one for the rest of the period. They can only meet when Pixi runs a whole period late; then the worker finds
  the slot held, packs nothing that step and counts it.
- **The walls' rows** keep their two buffers (`wallRowsDataA/B`) and get a state word of their own, because at an
  interval above 1 they are swept on other frames than the shadows. Each buffer keeps its cache state (OL-9) and its
  signature (OL-10, which lets Pixi skip the upload).
- The casters' ways updates survive a skipped pack: each scan lists every change since the frame Pixi last drew
  (`WAYS_DRAWN`).

Sizes: a light slot is about 4 MB in the heavy case (sun rows and ways 52 bytes a caster, 2.8 MB; stamp rows 50 bytes
a row for 24 576 rows, 1.2 MB). Two slots are about 8 MB: the same bytes that are inside the two GPU queue slots
today. **The net is zero.** With one frame of delay the plan needed a third slot (+4 MB). `visibleLightsData` and
`_republishGpuShadows`' copy go away.

### Who writes the queue's header

- Today `clearGpuQueueHeader` and `writeGpuQueueHeader` write the sprites' words and the shadows' words in one go.
- After: the GPU queue's header holds the sprites' words only, and pre-render is its only writer. The shadows' words
  (`GPU_HDR_SUN`, `GPU_HDR_STAMP`, `GPU_HDR_CASTER_WAYS`, `GPU_HDR_STAMP_LIGHTS`) and the two shadow flags
  (`GPU_FLAG_KEYED_CASTERS`, `GPU_FLAG_PIECE_CASTERS`) move to the light slot's header. The lighting worker is their
  only writer.
- No word has two writers. The retired words keep their indices, unused. `GPU_QUEUE_VERSION` goes from 9 to 10.

### Release and backpressure

- The worker holds no queue slot. The queue's rule (`pixiIsMoreThanOneFrameBehind`) does not change.
- A frame pre-render skips publishes nothing, so the worker finds nothing new and does nothing.
- The light slots are regions of the render queue's one memory and are freed with it. The worker's views and kernel
  instances are new and ship with their release and its test (LW-6).

## Visible consequences

What changes in the picture, at 60 Hz and interval 1. None of it is measured or filmed yet.

1. **A moving caster's own shadow trails it by two frames**, from the sun and from lamps: about 20 px at 600 px/s.
   It shows under fast cars and runners. Predator and Buenos Aires draw one frame of this on every other frame
   today, because they run at interval 2.
2. **A moving lamp's shadows of still casters stay exact.** The tile's lamp point is live. Which casters the stamp
   picked for the lamp is one to two frames old: a caster that just came into a lamp's reach gets its shadow late.
3. **A wall's shadow is cast from where its lamp was one to two frames ago.** The edge on the wall is exact. The
   shadow's far edge swings by about the lamp's move times the distance past the wall's corner, divided by the
   distance from the lamp to the corner.
4. **A moving wall's shadow trails the wall** by one to two frames (the cars that cut the beams in the headlights
   scene).
5. **A new lamp among walls.** Pixi finds a lamp's row by the lamp's entity index, and a lamp without a row is lit
   through walls. The worker sees a new lamp one or two frames after Pixi does. The fix costs nothing: the walls'
   buffer lists every lamp the worker looked at, and Pixi holds a lamp dark until it is there. So in a scene with
   walls a flash shows one or two frames late. In a scene without walls it shows on time.
6. **A dead caster's shadow stays two frames.** If its key is reused in that time, those frames draw the new sprite's
   shadow at the old place.
7. **A camera cut draws two frames with the old view's shadows**: most of the new view has none for those frames.
8. **Casters that scroll into view** are covered by the collect's margin (`cullingRatio`, 10 % of the view) for two
   frames of camera travel.
9. **At interval N** the shadows' worst age goes from N − 1 frames to N + 1.

A correction for point 1 exists and is not in the first build: the worker writes each row moved by its body's
velocity times the rows' age. It costs a read a row, and it overshoots when a body stops or bounces. The film decides
whether it is wanted (LW-11).

## When the engine uses the worker

No config key. The rule below is this plan's proposal, as an engine decision.

- **The worker exists when the scene's config has `lighting.enabled` and either `lighting.shadows` or
  `lighting.walls`.** These are known when the scene loads, which is when workers are made.
- **Then it always runs the pass.** Pre-render has no light code in any scene. There is no second mode and no
  handover.
- **A scene with lights and neither shadows nor walls gets no worker.** Its only CPU light work is the list of
  lights and the light data, and Pixi does both in its early part in every scene.
- **A scene whose config allows shadows but has none on screen** pays a worker that wakes and finds nothing.
- **The machine is not in the rule.** If LW-9's run on 4 cores or on the phone loses, the owner decides between
  accepting that and adding a machine test. A machine test means pre-render must keep a way to run the pass, which
  is the second mode this plan avoids.

## The lighting worker and the MiscWorker

The owner's proposal of 2026-12-14 (E-657, `LOGIC_TO_PARTICLE_WORKER_PLAN.md`): the particle worker keeps only bullets
and navigation once decals and decorations are on the GPU, so it takes logic0's entity lists and becomes the
engine's chores worker. `MiscWorker` is the name proposed; it is not decided.

### What a helper could take

From each worker's timed phases (`src/util/workersUtils.js`), the code this plan read (pre-render, Pixi, the particle
worker, the base worker) and E-657's own reading of `logicWorker.js`. The logic, spatial and physics workers were not
read for this plan. Costs are Predator's on record (R-2497, R-2507) where one exists.

| Work | Today | Reads | Can start | Delay it tolerates | Cost on record | Goes to |
| --- | --- | --- | --- | --- | --- | --- |
| The entity lists' merge and the queries' publish (E-657) | logic0, in series | every logic worker's spawn and despawn rings | at logic's frame-end bell | none: ready before the next logic frame, logic waits under 1 ms | not measured (E-657's LTP-0) | MiscWorker |
| The contact ring's split by worker (E-657's "Not in this plan") | each logic worker walks the whole ring | physics's contact ring | when physics has published the contacts | none: the callbacks run this frame | not measured | MiscWorker, if LTP-0's trace shows it |
| Bullets | particle worker | the bullets' pool, colliders | its own frame | none: logic polls the impacts at its next start | part of 0.07 to 0.34 ms | MiscWorker (there already) |
| Navigation: flowfields, A*, the walkability rebuild | particle worker | the grid, the request rings | on a request, in bursts, a fixed budget a frame | frames: requests are asynchronous | part of the same | MiscWorker (there already) |
| Cell sleeping | particle worker | the cells' activity | its own frame | frames | small | MiscWorker (there already) |
| The shadows' pack | pre-render | a published queue slot, components | the vsync after the slot's publish | 2 frames | 0.87 to 2.25 ms; 1.67 to 3.99 in the heavy case | lighting worker |
| The walls' sweep | pre-render | lamps, the pose, colliders | any time | 1 to 2 frames | 0 in Predator; LW-0 reads the walls' scenes | lighting worker |
| The list of lights, the light data, the lamps' map plan, the keyed columns' pick | pre-render 0.05; Pixi, part of 0.43 + 0.75 | live components, Pixi's state | the frame's start | half a frame | 0.49 for the pick | neither: Pixi, moved into its wait |
| The light tiles, LiquidFun's light slabs | Pixi | the frame's camera | after the queue | none as they are built | 0.18 for the tiles | neither today; the lighting worker if LW-0 shows a cost and the layout changes |
| The collect, the emit, the sort, the sprites' pack, the Adobe, mesh and parent poses, the custom layers' queues | pre-render and Pixi | the pose, components | after the pose | none: they are this frame's sprites | 2.13 + 2.18 ms for the collect and the emit | neither |
| A share of spatial's neighbour search | spatial | the grid | — | none | rejected: a third spatial worker took 6 % off the frame in Boids (R-2522, R-2676) | neither: `spatial.numberOfSpatialWorkers` does it |
| The pose's publish, the bodies' sync | the physics thread | Box2D's world | — | none | — | neither: inside Box2D's world |
| Logic's passes that end in game code (collisions, messages, screen, directions, animation ends, impacts), `Tween.tick`, `GpuParticleFollow.tick` | each logic worker | — | — | none | — | neither (E-657's plan) |
| Uploads, draws, the decal tiles, the particle layers, the decorations' statics | Pixi | the GPU context | — | — | — | neither |
| Saves, loading, audio | not read | not read | — | seconds, by their nature | not read | open: not read for this plan |

### The split

- **Lighting worker:** the shadows' pack and the walls' sweep. Later, only if measured: LiquidFun's slabs in world
  space.
- **MiscWorker:** the entity lists and the queries' publish, bullets, navigation, cell sleeping. Later, only if
  measured: the contact ring's split.
- **Neither:** everything that is this frame's sprites, physics's own work, logic's passes that call game code, and
  Pixi's GPU work. Pixi's light preparation moves in time, not to a worker.

**Why the light work does not belong in the MiscWorker** (the owner's decision; the code agrees):

- **Their deadlines clash.** The lists must be merged between logic's bell and the next logic frame, and logic waits
  for them under 1 ms. Logic's step is about 2 ms, so the bell rings about 2 ms into the vsync. The pass starts at
  the vsync's start and holds its thread for 1 to 4 ms, up to 2 ms of it inside one kernel call
  (`stamp_light_range`). One thread cannot be on time for both.
- **Their clocks differ.** The MiscWorker is woken by logic's bell (E-657's LTP-1) and by navigation requests. The
  lighting worker steps on pre-render's publish (since LW-8) and blocks nobody.
- **Their memory differs.** The lighting worker binds the render queue's memory and the light kernels. The MiscWorker
  binds the lists, the navigation grids and the bullets' pool. Nothing is shared.
- **Their tolerance differs.** The lists must be bit-identical and on time. The light may be two frames late and
  changes the picture.

No hard reason was found to put light work back in the particle worker.

**What the split changes in E-657's proposal:** nothing in its substance. Four things at its edges:

1. E-646 (the particle worker's free time) left "a part of pre-render" as a candidate for the particle worker. The
   lighting worker takes it. Nothing of the light or the render queue remains a candidate for the MiscWorker.
2. Both plans touch the same lists of worker kinds (the appendix): this one adds a kind, a rename to `MiscWorker`
   changes one. They are done one after the other, never at once: LW-5 first, the rename when the owner decides it.
3. LW-0 and E-657's LTP-0 use the same tools and three of the same scenes (Predator calm, fight, and by night). One
   sitting, two records.
4. The particle worker's late start (16 ms late on 37 % of Predator's frames, R-2507) matters to E-657 only. The
   lighting worker steps on pre-render's publish (since LW-8), not on a late display frame.

### One plan or two

**Two plans, with one shared measurement at the start and one agreed order for the worker-kind lists.**

- **Each has its own verdict.** E-657 goes ahead only if the merge is 3 % of logic0's step or 1 ms on its long
  frames. This plan goes ahead on the pass's share of pre-render. One file would tie the fate of one to the other.
- **They share no code.** Different memory, kernels, wake and deadline. The only shared files are the worker-kind
  lists.
- **They have different owners in the measurements.** Logic0's step and the frame's tail there; pre-render's step
  and Pixi's end here.
- **They fail differently.** A wrong list breaks a game. A late light changes a picture. Their tests and their
  reviews are different work.
- **What to share:** the first sitting (point 3), the order of the worker-kind edits (point 2), and one run at the
  end with both built, on 4 cores and on the phone, since both add work that runs beside the rest.

## Other plans this touches

- **DX-LIGHTTICK.** Stays. See "The tick's schedule". LW-4 also makes the walls follow it.
- **DX-AUTOQUALITY.** Today the renderer's governor steps a quality level from the frame rate
  (`renderer.autoQuality`). One of its steps is the interval, which the worker follows. `PHONE_PLAN.md` plans a
  governor that lowers what limits the frame. When that one reads the workers' steps, it must read the lighting
  worker's too.
- **DX-ELASTIC** (rejected on 2026-11-17 as a nice-to-have). Its finding holds here: a worker with nothing to do
  costs no CPU, and workers are not made at run time. So the rule reads the scene's config at load.
- **Phones** (`PHONE_PLAN.md`). The Moto g84 runs Predator with 11 busy threads on 8 cores and is CPU-bound there;
  the light's levers buy least (R-2795). LW-9 runs there once. The phone's wireless pairing needs the owner.

## Work items

Each item is one or more commits of one change each. Sizes are files and lines, not hours. The engine's code rules
apply to every item; the ones that bite here are listed after LW-11. The items run in order. LW-2, LW-3 and LW-4 are
worth having without the rest: smaller files, the rows out of the queue slots, half the walls' sweeps at interval 2.

### LW-0: measure before any code

No code. One record in the register. It measures only what the records above do not have. It can share its sitting
with E-657's LTP-0.

- **The premise.** The gain is the pass's share of pre-render's step, plus Pixi's light share after the publish. On
  record: 21.5 % and 35.9 % of pre-render (R-2719), from before R-2769 and DX-GPUDECO (every decoration on the GPU).
- **Runs**, installed Chrome on the GTX 1650, WebGL, `--src` (the source, not the bundle), with detailed stats:
  - Predator `crowd=3.5&light3d=1&hour=22&zoom=0.01` with `lightInterval=1` and `lightInterval=2`.
  - The same two with `walls=1`.
  - `visPolyStressScene` (the walls' owner scene, 360 lights among 700 occluders).
  - `lampShadowStressScene` `lamps=48&walkers=8000&perEntity=3` and `sunShadowMapStressScene` `lamps=48&hour=22`.
  - One run of the first case on the Radeon (Playwright's Chromium), where pre-render took 16 ms.
- **What is read:**
  - Pre-render's sub-timers `SHADOW_Q_MS`, `STAMP_LIGHTS_MS`, `VISIBILITY_MS`, `VISIBLE_LIGHTS_MS`, and Pixi's
    `LIGHTS_MS`, `SHADOWS_MS` and `WAIT_MS` (`runIntegratedWorkerBenchmark.mjs`).
  - **The distribution a frame**, not the mean: `runFramePhase.mjs` (every worker's start and end in each frame)
    and `frameTotalsWindow.mjs` (p50, p95, p99 and the longest a worker). At interval 2 the pack frames and the
    skipped frames are read apart: the pack frames set pre-render's p95.
  - How long Pixi waits each frame, and how long its light work takes: does the second fit in the first.
  - A CPU trace of the first case: `_packGpuShadows`, `_buildVisibilityPolygonsSwept`, `lampMap.readTiles`,
    `compactKeyedColumnRows`, `binLightTiles`, `packLightData`. One of `liquidFunStressScene` with lit groups:
    `packLiquidFunLightSlabs`.
- **Go:** the pass is 15 % or more of pre-render's step in two of the scenes, with pre-render at 6 ms or more.
  **Stop:** it is under 10 % in all of them. Between the two, the owner decides from the table.
- Which worker gates each scene is recorded (`criticalPath.mjs`) but does not decide.

### LW-1: the scenes' knobs (measurement tools, their own commit)

- `?lightInterval=` in `visPolyStressScene`, `lampShadowStressScene`, `sunShadowMapStressScene` and
  `headlightsScene`. `?cuts=` in `lightMotionScene`: a camera jump every so many seconds.
- Files: 5 scene files, about 60 lines. Tests: the demos' suite (`npm run test:demos`) for `headlightsScene`; each
  stress scene loads once in the bench runner. No measurement: they are tools.

### LW-2: the pass as code of its own, still in pre-render, bit-identical

- **What changes.** The shadows' pack moves from `preRenderWorker.js` into a class `ShadowPack`
  (`src/render/shadowPack.js`). The walls' sweep moves into a class `WallRowsPass`
  (`src/render/visibility/wallRowsPass.js`). Every input becomes explicit: the slot's views, the camera in a
  `Float64Array`, the kernels, the scratch regions. Pre-render calls them where it calls its methods today. The sun's
  frames read the row's type and entity from the slot's columns.
- **Files.** 2 new (about 1 100 lines moved), `preRenderWorker.js` (about 1 000 lines fewer), 3 test files (about
  300 lines).
- **Tests.**
  - A golden, recorded before the move: `tests/bench/workerHarness.mjs` (the real worker class in Node, over real
    shared buffers) runs recorded frames and compares the bytes of the sun rows, the ways, the stamp rows, the ids,
    the fades and the walls' rows.
  - A parity test for the sun's frames read from the slot's columns against the collector's arrays.
  - The existing `shadowStamp*`, `castFramesParity`, `gpuShadowCasters` and `lampWallRow` tests, unchanged.
  - `tests/node/workerShape.test.js` (every field declared in the constructor with its final type) covers the two
    classes.
- **Measure.** A move, so a hygiene change: Predator's heavy case and `visPolyStressScene`, ABAB from two worktrees
  (`runPredatorAbab.mjs --vs <base> --hyp-rev <rev>`; `--scene` and `--scene-export` name a scene other than
  Predator), 4 pairs. It stays unless pre-render is 3 % worse. The kernels are the same binaries, so no microbench.
- **Drop** if the move costs 3 % or more and the cause cannot be removed: the code stays where it is and the plan
  stops.

**Built and kept 2026-12-15** (R-2852, with LW-5): pre-render 5 426 → 3 600 lines; the golden
(`tests/node/lightPassGolden.test.js`) passes with the hashes it recorded before the move. The sun's frames from the
slot's columns went to the kernel instead (`gpuPack.c`: a row's type from the queue's type column, a sprite row's entity
from its key without the flag bits), merged as LW-6's first part.

### LW-3: the rows leave the queue slots, pre-render still writes them

**Started 2026-12-15.** `src/render/lightSlots.js` holds the state word (bit 0 the newest slot, bits 1 and 2 the
reader's holds, bits 3 and up the publish's number) and a slot's layout (a header of 16 words: the counts, the flags, the
frame the rows were made from, the version; the camera in doubles; then the GPU queue's shadow regions by the same
names, so the kernels and the maps read them unchanged). Its test walks every interleaving of three writer and three
reader cycles and runs two real threads. **How Pixi picks a slot in LW-3**, while pre-render is still the writer: the
newest if it was made from a frame no newer than the one Pixi draws, else the other one. That is today's pick exactly
(the pack of the frame, or at an interval above 1 the last pack before it), and the queue's backpressure keeps the other
slot from being rewritten while Pixi draws, as it kept the walls' buffers before E-658. The holds start with LW-6, when
the writer no longer waits for the queue.

**Built and checked 2026-12-15** (merge 327163d8, R-2855). As built: the slots live in the render-queue memory
(`renderQueueMemory.js`: `lightState`, `lightSlotA`, `lightSlotB`), pre-render packs into `lightSlotToWrite` and
publishes, Pixi takes `lightSlotForFrame`. The retired header words and flags of the GPU queue keep their indices,
unused. Checks: 4 still scenes × both GPUs × WebGL and WebGPU, every target, 0 texels differ against 2684ee43;
Predator heavy at intervals 1 and 2 neutral (pre-render 5.88 → 5.78 and 6.03 → 5.80 ms).

- **What changes.** Where the rows live, not who writes them or when. The two light slots with their header, the
  state words, the queue header's split and `GPU_QUEUE_VERSION` 10. The slot's header grows (camera in doubles, the
  roots' count). `renderQueueSync` gains the "begun to write" word. The pack kernel gets its third set of tables.
  Pixi reads the rows, their header and the walls through the state words, and counts the rows' age (0 for now).
- **Files.** `gpuQueueLayout.js`, `renderQueueLayout.js`, `wasmMemoryMap.js`, `renderQueueMemory.js`,
  `sceneSharedBuffers.js`, `preRenderWorker.js`, `pixiWorker.js`, `shadowMaps.js`, `lampMap.js`, `lighting.js`,
  `workersUtils.js` (the stats), a new `src/render/lightSlots.js`, `docs/guide/MEMORY_STRUCTURE.md`. About 13
  files, 500 lines.
- **Tests.**
  - `lightSlots.test.js`: every interleaving of the writer's and the reader's steps on the state word; the reader
    never gets a slot being written; a held slot makes the writer skip.
  - `gpuQueueLayout.test.js` for the new layout and version.
  - The read in place depends on a slot's bytes staying the same from its publish until pre-render begins the frame
    after the next. A harness test proves it through pre-render's next frame. A lockstep run in the browser hashes
    the slot before and after Pixi's step (Pixi's whole frame does not run in Node).
- **The picture** must not change at all: `compareCaptures.mjs` (two revisions of a scene, byte for byte) on
  `lampShadowStressScene?still=1`, `spotLightStressScene?still=1`, `wallShadowScene` and `houseLightScene`, on both
  GPUs (`--channel chrome` is the installed Chrome on the GTX 1650; `--channel chromium` is Playwright's on the
  Radeon) and on WebGL and WebGPU.
- **Measure.** Hygiene, ABAB, 4 pairs: Predator's heavy case at intervals 1 and 2. It stays unless pre-render or Pixi
  is 3 % worse or the presented frames fall.
- **Drop** if the picture cannot be kept byte for byte, or a primary worker is 3 % worse.

### LW-4: the walls follow the tick

Its own register row, E-658 (the walls' sweep follows DX-LIGHTTICK): the owner decided it ships without the worker.

**Built and kept 2026-12-15** (d207fc5c, R-2851: pre-render 6.00 → 3.10 ms in visPolyStressScene
`lights=800&move=40&lightInterval=2`). As built, the walls' state word is a word in each buffer's header: the number
of the sweep that wrote it (`wallRowsLayout`'s `serialAt`), stored last. The reader takes the buffer with the larger
number (`newestWallRows`); the next sweep writes the other one. LW-6's worker reuses it as it is.

- **What changes.** The sweep runs only on the frame whose rows a light frame reads. Pixi reads the buffer swept
  last (the walls' state word), so a forced frame draws the newest rows. It ships on its own, and the worker's
  schedule inherits it.
- **Files.** `preRenderWorker.js`, `wallRowsPass.js`, `lighting.js`, 1 test. About 80 lines.
- **Tests.** A harness test at interval 2: the sweep runs on alternate frames, and a forced frame draws the newest
  rows. `lightTick.test.js` extended.
- **Measure.** `visPolyStressScene?lightInterval=2`, ABAB, pre-render's step without its waits. Expected:
  `VISIBILITY_MS` about halves. Keep at 3 % or more in 75 % of the pairs. Films of `lightMotionScene?walls=1` and
  `headlightsScene?hour=22&lightInterval=2`, before and after.
- **Drop** if the gain is under 3 % (the row cache may already skip most of it).

### LW-5: the worker kind, empty

**Built 2026-12-15** (merge f4b93142). As built: the rule is `sceneUsesLightingWorker` (`src/util/lightingWorkerRule.js`,
the resolved `shadows || walls`), read once in the Scene's constructor. The worker steps on its own
requestAnimationFrame and reads no `fixedFps` or `noLimitFPS` (`AbstractWorker._frameRateConfigSection` returns null
for it). Its frame-clock slot is 29, after the custom workers' slots, so no slot moved. It loads the game's scripts at
init as every engine worker does. Where the appendix did not match the code: `src/core/sceneBridge.js` does not exist
(`SceneWorkers` is only in `types/weed.d.ts`), and the error handlers and boot messages have no lists of their own.
For LW-9: the A/B gate reads a side without the worker as 0, below its floor, so it reports the lighting kind and does
not judge it; the claim compares pre-render plus the lighting worker by hand.

- **What changes.** `src/workers/lightingWorker.js`, a worker that steps and does nothing, made by the rule of "When
  the engine uses the worker". Every list of the appendix. Its stats block; the pass's sub-timers
  (`SHADOW_Q_MS`, `STAMP_LIGHTS_MS`, `VISIBILITY_MS`) will move to it in LW-6.
- **Files.** About 22, 450 lines (the appendix).
- **Tests.** `workerShape.test.js`, `frameClock.test.js`, `startupBundleFileMode.test.js`; a test that a scene
  without shadows and walls makes no lighting worker; the scene's end releases it (`tests/bench/soak.mjs`: minutes
  of play, resizes and scene changes, what each thread still holds).
- **Measure.** Hygiene, ABAB on Predator, 4 pairs: an empty worker must cost nothing. The scene's start time, before
  and after (DX-STARTUP's measure). It stays unless a worker is 3 % worse or the start is slower past its noise.

### LW-6: the pass in the lighting worker

**Found while building LW-2 (2026-12-15), for this item.** The sun's frames cannot read the collector's two arrays from
the worker (pre-render's next collect overwrites them in the vsync the worker reads the slot), and LW-2 found that the
slot's `key` column is not the entity as it stands: the emit ORs its change flags (`KEY_CHANGED`, `KEY_TEX_ONLY`) into
a changed row's key. The kernel already strips them: `gpuPack.c`'s keyed caster scan computes `s = key[i] & ~KEY_FLAGS`
(a sprite row's entity) a few lines before it reads `rowEntity[i]`, and its sun-frames pass can do the same. So the
change is in the kernel (the entity from the masked key, the row's type from the slot's `type` column, the two inputs
`KS_TYPES` and `KS_ENTITIES` gone), with a parity test of the rows against today's and a rebuild of engine.wasm; no
per-slot copies.

- **What changes.** The worker's step: the newest published frame, the guard word, the schedule of "The tick's
  schedule", the request word, the counters. It binds the render queue's memory, the kernels and the scratch.
  Pre-render's light code is deleted: `collectVisibleLights`, the call of the pack, the call of the sweep,
  `_republishGpuShadows`, the tick's test. Pixi makes the list of lights itself and takes the light frame at the
  start of its frame; its light work stays where it is for now (late). The walls' buffer lists every lamp the worker
  looked at, and Pixi holds a lamp dark until it is there. Lockstep and the paused start step the worker between
  pre-render and Pixi.
- **Files.** `lightingWorker.js` (about 300 lines), `preRenderWorker.js` (about 200 fewer), `pixiWorker.js`,
  `lighting.js`, `shadowMaps.js`, `lampMap.js`, `lightTick.js` (about 150 together), `sceneWorkerBootstrap.js` and
  `sceneSharedBuffers.js` (the init data; `visibleLightsData` removed), `workersUtils.js`, the bench readers of the
  moved sub-timers, 3 test files (about 400).
- **Tests** (harness, real classes over real buffers):
  - Free running: pre-render publishes R, the worker packs R at its next start, the reader two frames later gets age
    2.
  - With nothing moving, the worker's rows are byte for byte LW-2's golden.
  - A slot rewritten in the middle of the scan: the pack is thrown away and counted, and the last light frame stays.
  - Two publishes between two steps: the worker packs the newest.
  - A light slot still held: the worker skips and counts.
  - Pre-render's frame touches no light region; the stamp's scratch has one writer.
  - A lamp the worker has not seen is not drawn in a scene with walls.
  - Release: the worker's views and kernel instances are dropped at the scene's end.
- **Measure.** None yet: LW-9 is its sitting.

**Built 2026-12-15** (merge 67a5ae30; checked in the browser, R-2856). As built: the "begun to write" word is
`renderQueueSync` word 2 (a scene with walls and no shadows has no light state line); the queue slot's camera block
carries the pass's inputs (`QUEUE_LIGHT`: zoom, position, rotation, canvas, the pieces); the worker's step and bind are
`lightingWorker.js` and `lightingWorkerBind.js`, the queue's reader `lightQueueSlots.js`, the walls' pose
`wallPoseLatch.js`; Pixi asks for a pack out of schedule through `LightingControl` word 4 (LIGHT_REQUEST). A lamp is held
dark until a sweep has looked at it (one swept with no wall in reach is drawn). LW-2's golden kept every hash but the
sun's, re-recorded once: with the `collectedRows` gate gone, frame 9's one row over the collect gets its frames.
Pictures: 16 of 16 still captures byte for byte against afab107d. First look at interval 1 (2 pairs): pre-render 6.93 →
4.42 ms, the pass 3.77 ms beside it. Found: the renderer held the slot for its whole frame, so the worker skipped about
6 % of its packs at interval 1 (LW-7 shortens the hold).

### LW-7: Pixi's light preparation before its wait

- **What changes.** Pixi's early part: take the light frame; upload the rows and the walls; the list of lights and
  the light data from live components; the lamps' map plan; the shadow maps, fitted around the last camera Pixi drew
  with, with the follow margin. After the queue: the camera test; on a jump, or when the rows are newer than the
  last frame drawn, the maps are redrawn after the sprites. The light pass reads the sun's map through
  `sunMapFollowCamera`, as it does today on frames that draw no map.
- **Files.** `pixiWorker.js`, `lighting.js`, `shadowMaps.js`, `lampMap.js`, `lightTick.js`, 2 test files. About 250
  lines.
- **Tests.** `lightTick.test.js` for the new trigger and the jump path. A harness test of the order rule (rows no
  newer than the last frame drawn). Byte for byte captures of the still scenes against LW-6.
- **Measure.** Pixi's work does not shrink, it moves earlier. So the claim is the frame's end: Pixi's end time in
  `runFramePhase.mjs` (p50 and p95), the presented frames, and `INPUT_LAG_MS`. ABAB from two worktrees, Predator's
  heavy case and `lampShadowStressScene`, the session's A/A first (`--aa`). Keep: Pixi ends 3 % or more sooner in 75 %
  of the pairs, and no worker is 3 % worse (N-518's lesson: work in the wait can make another worker pay). One
  recording of the frame's draws a backend (`glFrameRecorder.mjs --gpu-draws`, `webgpuFrameRecorder.mjs`): the same
  draws, in the new order.
- **Drop** if Pixi does not end sooner, or another worker pays. LW-6 stands without it.

**Built and kept 2026-12-15** (merge e41303c4, R-2857). As built: `_lightBeforeQueue` plans the frame after the last one
drawn from the last camera (`PixiLightTick.plan`), takes the slot, draws the maps only from a pack newer than the last
maps' and from rows no newer than the last frame drawn, and gives the slot back at once, keeping a copy of the header,
camera and stamp ids for a redraw; the light data is packed early, its upload and the tiles stay after the queue. A
jump redraws early maps after the sprites from the copy; maps the early part could not draw are drawn late (MAPS_LATE).
The walls' lamps and the early light list reach LIGHT_FOLLOW_MAX_PX past the view. Measured: the renderer's end in
the frame −4.5 % (median of 5 pairs, 3 of 5 at 3 % or more), its part after pre-render's publish −9 to −13 % in 5 of 5;
no worker worse with matched loads; packs skipped on a held slot gone (2 in a run, from about 6 %); the same draws; the
sun map 11 % larger (its follow margin on every early frame), the GPU not busier.

### LW-8: the picture

- Byte for byte, against the revision before LW-6, on scenes where nothing moves (the four of LW-3), both GPUs, both
  backends. The age cannot show in a still scene, so any difference is a bug.
- In motion: "Visual checks in motion" below. The owner sees the films before LW-9.
- The counters over 60 s of each film scene: the rows' age, packs thrown away, maps redrawn late.
- One `soak.mjs` run.
- **Stop** if the rows' age is over 2 on more than 1 % of frames at 60 Hz in the heavy case on the GTX 1650, or if
  the owner rejects the films and no listed fix helps.

**Passed 2026-12-15** (R-2858). The films beside the revision before LW-6 (D:/tmp/films/lw8/): mostly the same or fewer
jumps; more small ones in Predator's heavy case at interval 1 (a shadow two frames behind its mover), with the owner to
see. The first counters crossed the stop rule: Predator heavy at interval 2 drew 46 of 1852 map frames from rows older
than 2 frames, since the worker stepped on its own requestAnimationFrame and now and then missed the frame its schedule
packs. Two fixes: the worker steps on each publish of the render queue (2c0a5a1f: a wait on the ready word pre-render
notifies to every waiter), and the renderer's early maps take rows from the frame after the last one drawn too
(a33c9773: that frame is out, and the renderer takes it or a newer one). After both: 0 of 1859 map frames at interval
2, 0 of 3667 at 1; maps drawn after the sprites fewer than on LW-7 in three of the four scenes (heavy i2 the exception: 59 on LW-7,
82 now; i1 84 → 42; lightMotion walls 2797 → 6; lampShadow 267 → 3). The soak, again on the wake: nothing grew.

### LW-9: the sitting

- **The claim** (work that moves between workers; `HOW_WE_MEASURE.md`, "What counts as faster"): the larger of
  pre-render's and the lighting worker's step, without their waits, falls. Expected from the record: about −21 % at
  interval 2 and −36 % at interval 1 in the heavy case. That is a big plain change, so each scene runs with `--early`
  (the sitting stops as soon as the pairs decide).
- **How.** Two revisions from worktrees: the one before LW-6 against the one after LW-7
  (`runPredatorAbab.mjs --vs <base> --hyp-rev <rev>`), ABAB, the session's A/A first.
- **Scenes.** Predator's heavy case at intervals 1 and 2. The same with `walls=1`. `visPolyStressScene`.
  `lampShadowStressScene` with LW-0's load. One of them on the Radeon. One on WebGPU.
- **Keep:** 3 % or more in 75 % of the pairs in at least two of the scenes, the load keys within 5 %, and every guard
  holds.
- **Guards:** no other worker 3 % worse; the presented frames do not fall; the process's CPU time a presented frame
  (`e34ProcessTreeCpu.ps1`) is declared, since the work now runs beside pre-render; pre-render's and Pixi's end times
  in the frame; the age counters.
- **The whole machine** (`HOW_WE_MEASURE.md`, "What counts as faster"). One run pinned to 4 cores, and one on the
  phone if the owner pairs it. They are measurements, not conditions of the design; a loss there goes to the owner.
- **Drop** if no light-heavy scene reaches the bar, or a guard fails. Then pre-render calls the classes again (the
  state after LW-4), and LW-2 to LW-4 stay: they stand on their own measurements.

**Kept 2026-12-15** (R-2862).

- **The claim.** Pre-render's own step fell in Predator's heavy case:
  - interval 2: 8.74 → 5.27 ms (−39.8 %);
  - interval 1: 7.64 → 4.98 (−35.1 %, 6 of 6 pairs);
  - with walls: −23.2 % at interval 2 and −38.3 % at interval 1;
  - on the Radeon: −21.0 % (5 of 6 pairs);
  - on WebGPU: −9.4 %.
  
  The lighting worker took 1.4 to 3.5 ms beside it. Presented frames held at 60, and the Radeon drew 4 % more.
- **Pixi's own time read 0.2 to 1.1 ms higher.** CPU traces of both sides show the same work outside its queue wait
  (611 against 611 ms/s), so the rise is not work.
- **Four cores.** Physics and spatial read about 10 to 15 % worse there, after the session's A/A shift (N-674: side
  B played a busier battle from the same save, physics +17 % on identical code). That goes to the owner.

### LW-10: the documents

- `docs/guide/` (the lighting page and `WORKERS_ARCHITECTURE.md`: the worker, the rule, the ages), `types/weed.d.ts`
  if the worker shows in `SceneWorkers` (an open decision below), `NEXT_RELEASE.md`, `DEVLOG.md`, the register's
  record, a note in `PHONE_PLAN.md` for its governor.
- About 6 files, 150 lines.

**Done 2026-12-15.**

- The bible: the worker's row, the warnings, the shadows' age and what it shows.
- `WORKERS_ARCHITECTURE.md`: kept up with LW-6 to LW-8. `types/weed.d.ts`: since LW-5.
- `PHYSICS.md`: the pose's readers.
- `PHONE_PLAN.md`, `NEXT_RELEASE.md`, `DEVLOG.md`, the README.

**The final trace pass** (CPU traces of both sides, Predator heavy at interval 1, two rounds each):

- The lighting worker spends its time in kernels already tuned: `stamp_light_range` 53 %, the keyed caster scan 22 %,
  `lamp_frames` 9 % and `radix_select` 8 %.
- Pixi does the same work as before (611 ms/s).
- Pre-render went from 818 to 528 ms/s busy.
- Nothing new to take. The candidates stay in LW-11, each on its own measurement.

### LW-11: later, each on its own measurement

- The velocity correction of a mover's shadow (point 1 of "Visible consequences").
- The light tiles binned early, with the last camera and a margin of `LIGHT_FOLLOW_MAX_PX`, and binned again late
  only on a jump (0.18 ms off Pixi's late part).
- LiquidFun's light slabs in world space, in the worker, if LW-0 found a cost.
- The walls with a fresher pose: the worker waits for this vsync's pose, as pre-render does (physics would have to
  notify every waiter, not one).

### LW-12: each light on its own frame of the interval (the owner's idea, E-662): parked on its premise

**The idea (owner, 2026-12-15).** At `lighting.updateInterval` 2 the worker packs every lamp's shadows on one frame
and idles on the other. Pixi draws every lamp's map on one frame and the light pass on the next (DX-LIGHTTICK's two
halves, `lightTick.js`). Instead, half the lamps would update on even frames and half on odd frames. Each lamp would
still update every N frames, but the work would be the same on every frame.

**The premise, measured before any code (R-2861).** Predator by night, interval 2:

- **The worker (CPU), heavy case (GTX run).**
  - It packs 3.91 ms on the pack frames (p50) and 0.02 ms on the others.
  - A lamp half needs the keyed caster scan on every frame (about a third of the pack, 1.3 ms). Its peak would fall
    to about 2.6 ms and its total would rise by about a third.
  - The worker is off the frame's critical path: it finishes at 9.8 ms p50 into the vsync, and its rows are drawn
    two frames later. So no frame gets faster.
- **The GPU, heavy case (`glFrameRecorder --gpu-passes`).** The figures are upper bounds: a pass's time counts its
  idle gaps.
  - GTX: the lamps' map costs about 6.3 ms on its frame. The light pass (0.9 ms) and the face map (1.2 ms) go on
    the next frame, so the two halves are about 6.3 against 2.1 ms. The GPU is 41 % busy.
  - Radeon: the lamps' map costs about 5.6 ms on its frame, and the light pass (about 4.1 ms) and the face map
    (about 3.0 ms) about 7.1 on the other. The halves are already about even.
- **Frames lost to that unevenness: none seen.**
  - GTX, heavy: the renderer's step is the same on both kinds of frame (10.55 against 10.74 ms p50).
  - Radeon, normal load: Pixi takes 7.1 against 6.3 ms on the two kinds of frame and ends at 10.4 ms p95 on the
    longer; 5 frames of 298 are over the budget, and the main frame's interval is 16.67 ms p50 and 17.35 p95.
  - Radeon, heavy: every frame is over the budget (about 30 fps), map frame or not.

**What it would take.** Three parts, all needed for the gain:

- The worker's lamps in N groups.
- A lamps' map per group.
- A light target per group, summed where the light is drawn.

The light pass and the face map would also run every frame, each light pass over its group's lights (at interval 2
they run on one frame of two). That is more GPU work in all (about +0.6 ms a frame on the GTX and +1.5 on the
Radeon, averaged) to lower the peak. The gain is evenness, not throughput: it pays only for a scene whose map frames miss the vsync while the average fits. No measured scene is in
that band.

**Parked**, to reopen when a scene loses frames to the map frames. The likeliest is a phone's tiled GPU (DX-ANDROID,
`PHONE_PLAN.md`): its governor raises the interval, and a peak every N frames is what it would see. The measure that
reopens it is the drawn frames by parity at the governor's interval.

### The engine's rules that bite here

- Every field of the new classes and of the worker is declared in its constructor with its final type; a typed array
  is never `null`.
- The camera, the lamps' points and any other double that crosses a call live in typed arrays, not in object fields.
- LW-2 moves loops whole. It merges no helper into a hot loop and adds no branch that is the same on every turn; the
  rare case gets its own copied loop.
- No `Math.hypot`.
- Waits: this design adds none.
- LW-2 and LW-3 keep the output bit-identical, with the golden and the captures.
- Everything created ships with its release and a test of it.
- Tests run the real classes (`workerHarness.mjs`), not assertions on source text.

## Visual checks in motion

A still picture cannot show any of the consequences. Each check is a film of the revision before LW-6 beside the
revision after LW-7 (`filmScene.mjs --vs <rev>`, side by side), and a count of one-frame jumps in each film
(`--jumps`). Every film runs on the installed Chrome (GTX 1650) with WebGL. The first four also run with WebGPU and
on Playwright's Chromium (Radeon).

| Scene and query | What to look at |
| --- | --- |
| `headlightsScene?hour=15&carSpeed=12` | a fast car's sun shadow: how far it trails, and whether it vibrates |
| `headlightsScene?hour=22&carSpeed=12` | the beams cut by moving cars and by houses; the lamps' shadows of the cars |
| `lightMotionScene?walls=1` | a flash behind a wall: it must never shine through; lamps that cross the screen's edge; a moving lamp's wall shadows |
| `lightMotionScene?walls=1&cuts=2` | the two frames after each camera jump |
| `sunStreetScene` | walkers' and cars' sun shadows at walking speed: no difference should show |
| Predator `crowd=2.5&mix=1&hour=22` (the fight) | shadows of the dead and the newly spawned; a shadow of the wrong sprite |
| Predator's heavy case, intervals 1 and 2 | the crowd's shadows while the camera scrolls and zooms; the sun's map at the screen's edge |
| `lampShadowStressScene` (lamps swaying, walkers) | the lamps' shadows on movers under a moving lamp |
| `liquidFunStressScene` with lit groups | the water's light: it stays late in Pixi, so no difference should show |

## Risks, and what stops the work

- **The gain is the pass's share and no more.** Kernels have got faster since the record (R-2769). LW-0 stops the
  plan under 10 %.
- **The work is not removed, it runs beside pre-render's build.** Every worker is busy at the vsync's start. LW-9's
  guards and its 4-core and phone runs say what that costs. By the owner's decision it is measured, not designed
  around.
- **Pixi's early part rests on three readings of the code** (points 9 to 11): the maps need no queue, the statics are
  there, and nothing else writes what it touches. Each is an inference until LW-7's tests. If one fails, LW-7 drops
  and LW-6 stands.
- **The sun's map fitted around the last camera.** A camera that moves more than the margin each frame redraws the
  maps late every frame: no gain there, no harm.
- **Two frames of ghosts.** Dead casters, reused keys and camera cuts show for two frames, not one. LW-8's films
  decide whether a fix is wanted.
- **A torn read that the guard misses** would draw garbage shadows for a frame. The guard is the pattern the camera's
  read uses (`readQueueCamera`); LW-6's test forces the tear.
- **Pixi may write into the slot it reads.** This plan found no such write, but did not prove there is none. LW-3's
  test proves it or finds it.
- **The sun's frames from the slot's columns** assume a sprite row's key holds its entity and its type is 0, and that
  no other row looks the same. LW-2's parity test decides. If it fails, the collector's two arrays become one a slot
  (5 bytes a row).
- **A second instance of a kernel on the shared memory** may need more of its own scratch than the tables and
  results this plan lists. LW-3 lists every region each kernel writes, from `wasmMemoryMap.js`.
- **Physics faster than the display** can publish twice in a vsync and overwrite the pose the walls read. The check
  on `poseSync` throws that sweep away.
- **Lockstep hides the delay** (age 0). The tests of the ages must run the workers free.
- **No second mode.** If the worker loses on small machines, there is nothing to fall back to without building one.

## Decisions for the owner

**Decided by the owner on 2026-12-14:**

1. **The host.** A worker of its own, `src/workers/lightingWorker.js`. The particle worker runs flowfield and A*
   navigation, which has nothing to do with light. A worker whose step is a few tenths of a ms does not take a core
   from the system, so one more thread is not a cost to design around; LW-9 measures the cores, the design does not
   depend on them.
2. **The key.** None. No `lighting.lateShadows`, no `lighting.ownWorker`.
3. **`'auto'`.** No such value. The engine decides and does its best. This plan's proposed rule is in "When the
   engine uses the worker".
4. **The default.** There is none to choose: with the rule, the worker is the only path where it exists.

Also decided that day: one or two frames of delay are fine for lights, shading and shadows, in any mix.

**Decided by the owner later on 2026-12-14** (he took this plan's recommendations):

5. **The picture.** A mover's shadow two frames behind; a flash one or two frames late among walls; two frames of old
   shadows after a cut. Decided from LW-8's films; new lamps among walls stay dark until the worker has seen them.
6. **LW-4 on its own.** Yes: it ships without the worker, as its own register row. At an interval above 1 a forced
   frame draws walls' rows up to N − 1 frames old, as the maps already are.
7. **Memory.** Two light slots, no change from today. A third (+4 MB in the heavy case) only if the worker's skips show
   in LW-8's counters. (Taken with the rest of the recommendations; not put to him on its own.)
8. **The rule.** `lighting.enabled` and (`lighting.shadows` or `lighting.walls`), read at load, with no machine test.
9. **The worker in the public types.** Yes: `SceneWorkers` in `types/weed.d.ts` and the performance panel list the
   lighting worker beside the others.
10. **The MiscWorker.** Two plans, two workers, one shared first sitting, as in "One plan or two".
    `LOGIC_TO_PARTICLE_WORKER_PLAN.md` (E-657) carries the MiscWorker's side.

Decided 2026-12-15: the name is `MiscWorker` (R-2854), and E-657's plan starts right after this one is done (R-2853).
The films of LW-4 (E-658) were seen and approved by the owner the same day.

## What was verified in code, and what is inferred

Verified by reading the code on 2026-12-14:

- Both workers' frame order; `publishFrame`'s notify to every waiter; the two slots and the skip rule; that a slot is
  rewritten only two frames later.
- What the pack and the sweep read; that pre-render reads the interval only in `_packGpuShadows`; that the walls run
  every frame and Pixi reads them on light frames only; that a row is found by its lamp's entity index and holds its
  own lamp point.
- That nothing in the collect or the emit reads the pack's results; that no CPU pack of particle lights exists; that
  the lamps' map plan writes its lamp points from live Transform; which regions are one a slot and which are single.
- That physics publishes into the buffer pre-render holds as the older pose once pre-render marked the newer one
  consumed; that physics notifies one waiter on the pose word.
- What `_drawMaps` reads; that the shadows are drawn before the custom layers' update and after the sprites, and why
  (E-191's comment); `sunMapFollowCamera`; the decal tiles' history before the wait (N-518's comment).
- The frame clock's slots; the particle worker's step; the base worker's loop; the lighting config's keys.

Inferred, to be proven by the item named:

- The timing diagram and the steady ages: reasoned from the frame's order and R-2497's medians (LW-0, LW-8).
- The byte sizes: from the layouts' constants and R-2719's counts (LW-3).
- The sun's frames from the slot's columns (LW-2). Pixi not writing into its slot (LW-3). The kernels' scratch (LW-3).
- That the walls' gather can read the newest pose alone (LW-2).
- That Pixi's early part is sound (LW-7), and that Pixi can make the list of lights itself (LW-6).
- Every visible consequence: reasoned from the data's age, not seen (LW-8).
- The expected gain: the record's share, not a measurement of this design (LW-9).
- The inventory's rows for logic, spatial and physics: from the register and E-657's plan, not from their code.

## Not in the plan

- Any GPU work in another thread, and any second GPU context.
- Software lighting on the CPU.
- A public key, a second mode, or a switch at run time.
- A third queue slot, or a copy of the queue at publish.
- The light work in the particle worker or the MiscWorker.
- E-657's own work: it stays in its plan.

## Appendix: adding a worker kind (LW-5)

From the first plan's list, checked against today's names where this plan read them.

- **Making it:** `createSceneWorkerInstances` and `createSceneWorkerFactory` (`src/util/sceneWorkerBootstrap.js`),
  the scene's `workers` and `totalWorkers` (`src/core/scene.js`), the early error handlers, the boot messages.
- **Its init data:** `buildSceneSharedBuffers`, `buildSceneWorkerInitData`, `initializeSceneWorkers`, the frame
  rates' `maxWorkers` (`sceneSharedBuffers.js`), the workers' ports, the lockstep `stepFrame` (its order: pre-render,
  lighting, Pixi).
- **The frame clock** (`src/util/frameClock.js`): a fixed slot **after** the custom workers' slots, so `SLOT_COUNT`
  and `FRAME_CLOCK_BYTES` grow and no index moves (`tests/node/frameClock.test.js` pins logic's and spatial's).
- **Its frame rate.** The base worker reads `fixedFps` and `noLimitFPS` from the config section named after its
  class. The lighting worker reads neither: it steps on pre-render's publish (LW-8), and a key for it would be a public
  knob.
- **Stats:** a stats block, `WORKER_ROW_ORDER` and `WORKER_DISPLAY_CONFIG` (`src/util/workersUtils.js`), the stats
  collector, the performance panel's schema and CSS, `scene.readWorkerStepMs`.
- **Bench:** `workerBenchmarkMetrics.js`, `runIntegratedWorkerBenchmark.mjs`, the worker kinds in
  `runPredatorAbab.mjs` and `ci/sceneAb.mjs` and their decision tests, `framePhaseSummary.mjs`.
- **Build:** `webpack.config.js`'s worker entries, `scripts/buildBundle.js`'s `SCENE_WORKER_NAMES`.
- **Tests:** `workerShape.test.js`, `startupBundleFileMode.test.js`.
- **Types:** `types/weed.d.ts`'s `SceneWorkers`, `src/core/sceneBridge.js` (decision 9).
- **Documents:** `docs/guide/WORKERS_ARCHITECTURE.md`, `MEMORY_STRUCTURE.md`, the worker list in `CLAUDE.md`.
