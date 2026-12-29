# WEED Engine Workers Architecture

A WeedJS scene runs on several threads at once: the page (the main thread), a fixed set of engine workers, the
browser's audio thread and, when the game declares them, its own workers. They share the game's state through
SharedArrayBuffers: component columns, the pools, rings and double-buffered queues. Messages (`postMessage`,
`MessagePort`) carry the setup, the controls, and the rare case a ring has no room for. Most shared data has a single
writer, so the hot paths take no locks.

**Deep dives:** [Docs index](../README.md) · [Memory structure](./MEMORY_STRUCTURE.md) (each buffer's layout) ·
[Spatial hashing & neighbors](./SPATIAL_HASHING.md) · [Physics pipeline](./PHYSICS.md) · [Particles](./PARTICLES.md) ·
[Custom workers](./CUSTOM_WORKERS.md) · [Choosing workers and renderer paths](./CHOOSING_WORKERS.md)

---

## Worker Overview

| Worker                     | Count | Runs game code | Job                                                                                       |
| -------------------------- | ----: | -------------- | ----------------------------------------------------------------------------------------- |
| `spatialWorker`            |  0..N | No             | The spatial hash grid and each entity's neighbor list. **0** makes no grid                |
| `physics`                  |  0..1 | No             | Box2D 3.2 and LiquidFun (WebAssembly): steps the world, contacts, joints, the published pose. **0** when `physics.enabled` is `false` |
| `logicWorker`              |  1..N | **Yes**        | `tick()`, hooks, collision callbacks, entity messages; logic 0 also sets up what the page and the custom workers spawn |
| `miscWorker`               |     1 | No             | Bullets' flight and hits, attached and swaying decorations, navigation, cell sleeping |
| `preRenderWorker`          |     1 | No             | Culling and the render queues: sprite rows with their shadow terms, animation records, the frame's light inputs |
| `lightingWorker`           |  0..1 | No             | In a scene whose light is on with shadows or walls: packs the shadow casters and sweeps the walls from the newest queue |
| `pixiWorker` (the renderer) |    1 | No             | Draws the frame with PixiJS on an OffscreenCanvas, WebGL or WebGPU                        |
| `audioMixerProcessor`      |     1 | No             | An AudioWorklet on the browser's audio thread that mixes the sounds                       |
| `customWorkerHost`         |  0..8 | **Yes**        | A game's own worker class (`static customWorkers`), off the frame's path                   |

Box2D splits each step over `physics.numberOfPhysicsWorkers` threads (the physics worker among them; by default half the
machine's logical CPUs, 1 to 4: 2 on a 2-core / 4-thread laptop, 4 from 8 logical CPUs up); the
others only solve. Short-lived workers also run while a scene loads (the atlas worker packs the atlas, a tilemap worker
parses each Tiled map), and `weed-sw.js`, a service worker, adds the headers SharedArrayBuffer needs on hosts that
cannot send them. None of these takes part in a frame.

All workers live in `src/workers/`. `Scene.createWorkers()` starts them through `src/util/sceneWorkerBootstrap.js`.
Each gets a `boot` message as soon as it exists (the config, the game's scripts to start loading and, for the renderer,
its canvas, moved there with `transferControlToOffscreen()`), then `init` once the assets and the shared buffers are
ready.

A scene's `static sharedResources` are allocated in `sceneSharedBuffers.js` (`buffers.sharedResources[ClassName]`). The
init payload carries `{ name, sab, schema, scriptUrl }[]`. Each worker `import()`s the scene module
(`loadScene('/path/to/scene.js')`), then `SharedResource.bindFromInit` attaches typed views on the class
(`WorldGrid.cells`); a class still missing after that import throws. Teardown calls `SharedResource.resetAll()`.
Layout: [MEMORY_STRUCTURE.md](./MEMORY_STRUCTURE.md) §1b.

---

## How a Frame Flows

Every worker runs its own loop, woken on the display's refresh (or at its `fixedFps`). Every worker on the frame's
path has the whole refresh for its own work, and none waits for another inside it: physics steps with the commands of
the logic frame of the refresh before, pre-render draws the pose of physics' step of the refresh before, and the
renderer the newest queue pre-render published, each up to a refresh earlier. Each logic frame starts with a mark in
physics' command ring stamped with its start, and a step takes the commands past a mark only once that frame began half
a frame or more before its own: a body moved by its pose setters every tick then moves a tick a step, where it moved
0, 1 or 2 as the two workers' frames fell. Pre-render picks the pose by when its step began
(half a frame or more before its own frame), not the newest published: in a light scene physics' step of this refresh
ends before or after pre-render starts by chance, and the newest drew a step twice or skipped one in a third of the
frames. What logic moves without a body (an entity with no RigidBody, a child, the camera) pre-render draws the same
way, from logic's frame of the refresh before: the last logic worker to end a frame copies Transform's pose, life and
active columns and the camera into one of three slots of the render-queue memory (`src/util/logicCapture.js`), and
pre-render holds the newest begun half a frame or more before its own while it builds its frame. Read live, those
columns were this refresh's logic frame or the last one by chance, and the camera, latched first, could come from
another frame than the entity it follows: the followed entity shook on the screen. A scene whose logic stopped (paused:
no capture for 200 ms) is drawn from the live columns, so an editor's moves show. Every time these picks compare is the
frame's vsync (`requestAnimationFrame`'s time, the same in every worker), not when each worker woke. An input takes about two frames to reach the screen (33 to
39 ms in the scenes measured).

One short wait stays: each logic worker waits for the page's frame, under a millisecond, so it reads the input of this
refresh (`logic.waitForInput`). A wait that runs out four frames in a row turns itself off for 120 frames. The time
spent waiting is counted apart from the work in each worker's stats.

What each thread hands to the others:

| From                         | To                              | What                                              | Through                                         |
| ---------------------------- | ------------------------------- | ------------------------------------------------- | ----------------------------------------------- |
| Page                         | every thread                    | keyboard, mouse, gamepads, camera                 | shared buffers the page writes                  |
| Page, logic, custom workers  | logic 0                         | spawns and despawns                               | the spawn ring (a message when it is full)      |
| Logic, page                  | physics                         | forces, velocities, poses, joints                 | component columns and the command ring          |
| Physics                      | logic                           | contacts, hits, joint breaks                      | the contact, hit and joint-break rings          |
| Physics                      | pre-render, renderer, misc, lighting | the pose after each step                 | the pose snapshot (two buffers)                 |
| Physics                      | pre-render, renderer            | LiquidFun's particles                             | LiquidFun's buffers                             |
| Spatial                      | logic, misc                     | grid cells and neighbor lists                     | `gridBuffer`, `neighborData`                    |
| Logic, page                  | renderer, misc                  | particle emits and bullet shots                   | a particle ring per layer for each of these threads |
| Logic                        | misc                            | path and flowfield requests                       | one request ring per logic worker               |
| Misc                         | logic                           | bullet impacts                                    | the impact ring                                 |
| Misc                         | pre-render                      | the decorations the CPU draws, in view            | a published list                                |
| Misc                         | renderer                        | the bullets' ends                                 | the table of ends                               |
| Any thread                   | renderer                        | `Decal.stamp` calls                               | the decal stamp ring                            |
| Pre-render                   | renderer                        | the render queues, the camera                     | two buffers and `renderQueueSync`               |
| Pre-render                   | lighting                        | the newest queue, its camera and light inputs; the frame it has begun | the same buffers, `renderQueueSync` |
| Lighting                     | renderer                        | the shadow rows; the walls' rows and the lamps each sweep looked at | the light slots and their state word (the renderer's holds); the two wall-row buffers and their serials |
| Renderer                     | lighting                        | a light frame it forced, to pack out of turn      | the lighting controls' request word             |
| Any thread                   | audio thread                    | sounds to play                                    | the sound slots                                 |

---

## Per-Worker Detail

### Spatial Worker (0..N)

Rebuilds the spatial hash grid and each entity's neighbor list, which game code reads (`neighborCount`,
`getNeighbor`, `Grid`, queries) and the bullets' hit test walks.

`spatial.numberOfSpatialWorkers: 0` creates no spatial worker and allocates no grid, neighbor, position or cell-sleep
buffer. Debug Inspect then picks entities with a click-time scan of `Transform` (the hover overlay stays grid-only).

**Each frame:**

1. Rebuild the grid rows it owns: insert every active entity whose cell is in them. When physics moved few bodies, it
   rewrites only the cells of the entities that moved.
2. For each entity in its rows, list the neighbors within its `visualRange`: `[count, neighbors...]` in `neighborData`.

**Row ownership:** each worker owns one contiguous range of grid rows and writes only those. Every 30 frames worker 0
compares the workers' frame times and moves the range edges (on multiples of `spatial.rowsPerBlock`, default 2) when
one worker takes more than 1.5 % over the mean; a row changes owner only after its old owner has let it go. A read of
another worker's rows may see the previous frame's data; distance checks and `Transform.active` filter it.

It reads `Transform`, `Collider` (shape, radius, visual range), `RigidBody` and `colliderFixtureData` (compound
shapes), and lists for itself who is alive. It writes `gridBuffer`, `neighborData`, `entityPosData` (each entity's cached
`[x, y, halfExtent, pad]`), `spatialStats` and its frame-rate slot.

Details: [SPATIAL_HASHING.md](./SPATIAL_HASHING.md)

---

### Physics Worker (0..1)

Runs Box2D 3.2 and LiquidFun in WebAssembly, in a module worker of its own. It is not made when `physics.enabled` is `false` (see
[PHYSICS.md, scenes without Box2D](./PHYSICS.md#scenes-without-box2d)); the pose columns are then a plain shared buffer
bound at init.

Once physics is ready, `Transform`'s x, y and rotation and `RigidBody`'s velocities and sleeping flag live in Box2D's
memory: every thread reads and writes those columns there.

**Each frame:**

1. Take what the game changed by now: new or changed bodies and colliders, the command ring (poses, velocities and
   rotations set from any thread), `Joint` slots. It does not wait for the logic workers: what a logic frame still
   running writes later is the next step's.
2. Answer the queued synchronous queries (AABB, overlap, ray casts, LiquidFun queries). It answers them between steps
   too, as soon as one is asked; a logic worker that asks while physics steps waits for the step to end (see
   [PHYSICS.md, gameplay QueryAABB](./PHYSICS.md#gameplay-queryaabb)).
3. Prepare the step: a kinematic body with a `moveKinematicTo` target gets the velocity that reaches it by the step's
   end; while any `transform.parent` link exists, each kinematic child gets the velocity that keeps it on its parent;
   the accelerations logic wrote (`RigidBody.ax`, `ay`, `angularAccel`) are applied.
4. Step the world (`physics.subStepCount` sub-steps).
5. Write each body-less child's pose from its parent's (parents before children, at any depth), and queue the children
   whose parent despawned for logic 0 to despawn.
6. Publish the display pose (`poseDataA/B` + `poseSync`), unless pre-render has not taken the last one yet: then the
   publish waits, never the step (see [PHYSICS.md, display pose](./PHYSICS.md#display-pose-publish)).
7. Publish the contacts and sensor events, the hits and the joint breaks into their rings for the logic workers, and
   LiquidFun's particles into the buffers pre-render and the renderer read.

Spatial `neighborData` is visual-range only: Box2D does its own broad and narrow phase.

It reads and writes the `Transform` and `RigidBody` hot columns, the `Transform` link columns (`parent`, local offsets;
it writes each linked child's pose), `Joint` and the command ring. It reads `Collider` and `colliderFixtureData`. It
writes the pose snapshot, the contact, hit and joint-break rings, LiquidFun's buffers, `physicsStats` and its
frame-rate slot.

Details: [PHYSICS.md](./PHYSICS.md)

---

### Logic Worker (1..N)

Where the game's code runs: every entity's `tick()` (or a type's `static tickAll`), the hooks, collision callbacks,
entity messages, screen enter and exit, spawn and despawn.

**Each frame:**

1. Run the tweens, and emit for the particle emitters that follow an entity (`ParticleEmitter.follow`) into this
   worker's particle ring.
2. Read the bullet impacts the misc worker published since this worker's last read: a ring, so each impact is
   handled once however the two workers' frames fall (see [MEMORY_STRUCTURE.md](./MEMORY_STRUCTURE.md)).
3. **(Logic 0 only)** Despawn the children physics found orphaned and drain the spawn ring. Then every worker lists its
   own entities of each type that had a birth or a death since its last frame.
4. Snapshot the mouse's edge flags (`isButton0Pressed` and the like stay stable for the whole frame).
5. Dispatch collision, hit and joint-break callbacks (`onCollisionEnter`, `onCollisionStay`, `onCollisionExit`), before
   any tick, and fill the frame's pair set that `isCollidingWith()` reads.
6. Deliver the entity messages that arrived (`sendFast`, then `send`).
7. Run `tick(dtRatio)` on the living entities this worker owns, type by type and by index, then the screen enter and
   exit hooks.
8. `Mouse.snapshotPreviousFrame()`, for the next frame's deltas.

**Entity partition:** one logic worker owns each entity and runs all its code from its spawn to its despawn: `tick`, the
collision, hit, joint-break and impact callbacks, its messages, its screen and animation hooks. (`onSpawned` runs on the
thread that spawns it and `onDespawned` on the one that despawns it.) An entity pinned with `forceProcessOnLogicWorker`
(the class's or the spawn field) is that worker's. The others' worker is the one their slot is of
(`src/util/logicOwner.js`): each has a stretch of the type's pool, and a spawn takes a slot of the stretch with the fewest
alive (`src/core/entityPool.js`). So the workers have as many of a type each, and of those that tick on one frame with a
`tickInterval`, and each one's lie together in the columns.

Each worker keeps a list of its own living entities of each type and makes it again at its frame's start when one of the
type was born or died since. An entity born during a frame ticks from the next one.

**Who is alive:** no list of the living is shared. A spawn and a despawn write `Transform.active` and move their type's
number in `typeListVersions`; a thread that wants the entities of some types (a query, `getAllActive()`, spatial's grid,
pre-render's sprites) keeps a list of its own, and makes it again by a scan of those slots at its first look of a frame
after one of the numbers moved (`src/core/livingList.js`; in WebAssembly, 16 slots a step, on the threads that do it every
frame: logic, spatial and pre-render). A list holds for the thread's whole frame, so a loop over it
may spawn and despawn: who is born or dies meanwhile shows in the next frame's, and `Transform.active` says of each
whether it lives still.

**Collision set:** every logic worker records every physics pair (normalized `min,max` key) so `isCollidingWith()` works
during `tick()` on any worker. Pairs the worker fires callbacks for are checked against the bodies' generations and
`Transform.active` every frame (when some type defines `onCollisionStay`); the others only when `isCollidingWith()` asks
for them, plus a sweep every 30 frames. Skipped entirely when no entity type has `CollisionListener`.

**Collision callback partition:** each of the two entities of a pair hears of it on its own worker, so with two or more
workers the pair's two callbacks may run at the same moment, or one after the other has ended its entity. So do not end
or change `other` in that hook because you touched it: who takes a thing is said by the call that takes it, in ONE of the
two hooks (`if (Coin.despawn(coin)) score++` in the player's, nothing in the coin's). The engine checks that both are still
the ones that touched, then calls the hook. If another worker ends one and gives its slot to a newborn in between, the hook
is about the newborn: seen twice in some 50 million, on machines whose thread had lost its core right there, with 200 slots
changing hands every frame. Listener gating applies to the callbacks only, not to the pair set.

**Tickless types:** a type with no `tick()`, no `tickAll` and no state machines (or with `tickInterval === 0`, which
stops all three: the explicit opt-out for an empty `tick(){}` override) runs nothing per frame. Its queries, spatial,
physics, rendering and collision and impact callbacks stay.

**tickAll:** a class that defines `static tickAll(list, count, dtRatio)` and does not override `tick()` gets one call
a type a frame, with the ids this worker would tick in an `EntityIdArray` (`Uint16` or `Uint32`, as wide as the
scene's ids). It is the worker's own list, not a copy: read it, do not write in it. With `tickInterval > 1` and
`logic.staggeredUpdates`, the list is that frame's bucket. A type with FSM components and neither `tick()` nor
`tickAll` runs `FSM.tickAll` this way. A type without `tick()` that lists `CameraInOutListener` gets its screen hooks
from a pass after the ticks.

**What is only seen:** `tickOnAllScreens()`, or `static tickAllOnAllScreens(list, count, dtRatio)` for a crowd, runs after every
type's ticks, each frame whatever the `tickInterval`, on the worker that ticks the entity. In a scene played over the network it runs
on every player's page, where `tick()` runs on the host's alone ([MULTIPLAYER.md](./MULTIPLAYER.md)).

**Hooks:** each entity hook has a static form (`static onCollisionEnter(entityIndex, otherIndex)`, the class as `this`;
`src/core/entityHooks.js` lists them). Where a type has the static form, every dispatch calls it with no instance;
otherwise it calls the instance's method, making the instance on first use.

**Tick decimation:** entities with `tickInterval > 1` count down in `nextTickData`. Logic zeroes
`RigidBody.ax/ay/angularAccel` only on a frame where the entity ticks, and the tick writes the px/s² it wants. Off-tick
frames keep the last values, so Box2D keeps applying them every step. One-shot kicks belong in `addVelocity`: impact and
collision callbacks run before the tick and would be wiped by the zeroing.

It reads and writes the component columns (the entities' state), `nextTickData`, `screenVisibilityData` (who was on
screen at the last look), `cameraData` (keep a single writer) and `Joint` (`Joint.addDistance`, `addRevolute`,
`addPrismatic`, `addWeld`). It reads the contact ring, the impact ring, `inputData`, `mouseData`, `gamepadData`, the
grid and neighbor lists, `colliderFixtureData` (ray casts walk the extra shapes) and the navigation results. It writes
its particle rings (emits and bullet shots), the spawn ring, its navigation request ring, the entity inboxes, the sound
slots, `logicStats` and its frame-rate slot.

**Logic 0 special duties:**

- **The spawn ring** (many writers, one reader): the page, the custom workers and the other workers push spawns and
  despawns for logic 0 (`tryPushSpawn` / `tryPushDespawn`); a spawn pinned to another logic worker goes to that worker
  by message. A spawn or despawn on the entity's own thread (`Type.spawn`, `despawn()`) takes effect in place.
- Before `start` or the first `stepFrame`, `create()` / `createNewGame()` spawns are set up behind a barrier: the
  workers that got pinned ones acknowledge them, then logic 0 drains the ring, runs `onSpawned` and acknowledges.
- **`config.entityIdWidth`** `'auto'` (default) | 16 | 32: 16-bit entity ids while the scene's pools hold at most
  65 535 entities, 32-bit past that (up to 1 048 575). The scene writes the width it chose back into its config, so
  every worker binds the same one. Decoration and bullet pools size their own slot ids from their own maximum.

Every thread updates the keyboard's and the gamepads' edge flags once a frame; the page polls `navigator.getGamepads()`
before the workers look.

---

### Misc Worker (1)

It does not move particles: the GPU does (see [PARTICLES.md](./PARTICLES.md)). It runs the engine's
side jobs that need no game code.

**Each frame:**

1. **Decorations.** Those attached to an entity (`addDecoration`) take their parent's published pose (a decoration
   whose parent is gone is despawned). Then the screen test of the decorations the CPU draws, published as a list for
   pre-render. The renderer draws every decoration with no parent that stays on the entities' layer from its own copy
   on the GPU, so that list holds only the attached ones and those routed to a custom layer.
2. **Bullets** (`BulletPool`, in WebAssembly): each bullet moves and its step is cast as a ray against the spatial
   grid. A hit writes an impact (target, damage, point, shooter) into the impact ring, then publishes the ring's count
   for the logic workers (`onGotShot`). A frame writes at most `bullet.maxImpactsPerFrame`: a bullet that hits past them
   waits where it was and hits a frame later, so no hit is lost. A bullet that hit, ran out its lifespan, left the world
   or was despawned ends, and its end goes into the table the renderer reads: the bullet itself is drawn as a GPU
   particle.
3. **Sway** of the decorations the CPU draws.
4. **Navigation.** The logic workers' path and flowfield requests (a ring per logic worker; a message when the sender
   has no ring or it is full) are computed into `navigationData`: flowfields in WebAssembly, A\* paths. Walkability is
   rebuilt on request (`REBUILD_FROM_INDICES`).
5. **Cell sleeping** flags, when `spatial.cellSleeping` is on.

It reads the pose snapshot (without marking it taken: that is pre-render's), `DecorationComponent`, `BulletComponent`,
`Transform`, `Collider`, the grid, the particle rings and the camera. It writes the visible decorations' list, the
impact ring, the bullets' table of ends, `navigationData`, `cellSleepingBuffer`, `miscStats` and its frame-rate slot. Its cull uses the same camera pre-render draws (a follow
snapped to the latched pose) and the same `preRender.cullingRatio` margin.

---

### Pre-Render Worker (1)

Turns the game's state into the render queues. It is the one writer of every queue, and there is only ever one
pre-render worker. It does no light work: the lighting worker packs the shadows and sweeps the walls from the queues it
publishes.

**Each frame:**

1. If the renderer has not yet taken the queue before the last one, skip this frame: the renderer redraws the newest
   complete queue. Otherwise store the frame it begins (`renderQueueSync` word 2) before it writes any of the frame's
   buffers: the lighting worker reads a published queue in place and checks that word to tell when pre-render has
   begun to write over it.
2. Latch, once, the pose of physics' step of the refresh before (the newest published whose step began half a frame or
   more before this frame): every sprite, shadow and attached decoration of the frame is drawn from that snapshot (live
   `Transform` before physics' first publish). `preRender.interpolation: true` takes the newest and blends the last two
   physics poses (the display then lags by up to one physics frame; it does not guess ahead): with it, physics can step at
   30 and the bodies still move at the display's rate ([PHYSICS.md](./PHYSICS.md#physics-at-30-steps-a-second-drawn-at-60)).
3. Step the drawn camera (`Camera.stepDrawnCamera`: a follow eased toward the followed entity's drawn pose, by its
   smoothing on the time since the last drawn frame), publish it for every thread's getters, add the shake and write it
   beside the queue, so the renderer draws the queue with the camera it was built for.
4. Collect what is in view: LiquidFun particles; sprites (culled in WebAssembly against the view plus
   `preRender.cullingRatio`, against the box around the turned view when the camera turns, and kept past it while the
   shadow they cast, from its foot to its top, may fall in the view; `preRender.skipCull` changes that); Adobe Animate
   and `.lpc` characters, one row each (the GPU expands their pieces); mesh poses; and the decorations in the misc
   worker's list. A body-less child of a `transform.parent` link is drawn where its parent's row was collected this
   frame, composed from it, not at its own `Transform` (logic wrote that from the parent's pose of another moment, at the
   end of its frame).
5. Emit the main queue, in WebAssembly. Each row carries its pose, its look, a `sortKey` for the painter (nothing is
   sorted here) and its shadow terms. A sprite's row carries an animation record (which animation, when it started,
   its rate) instead of a frame: the GPU works the frame out from the scene's clock. Rows go to the queue their
   `layerMask` bits pick: the entities' queue, another sprite-queue layer's own
   queue, or none (density layers). A main queue that overflows warns once (raise `renderer.maxVisibleRenderables`).
6. Build the custom layers' queues (the same layout, sized by `config.layers[name].maxItems`; an overflow warns once).
7. Write the light pass's inputs beside the queue (`QUEUE_LIGHT` in the camera block: the camera the frame was built
   with, in doubles, the canvas, and the piece roots the emit left to the GPU), and, when `preRender.packGpuSprites` is
   `'preRender'`, pack the sprites' rows into the GPU queue (by default the renderer packs those).
8. Publish: the frame went into the buffer of the pair the renderer is not reading; `Atomics.store` and `notify` on
   `renderQueueSync` tell the renderer (and the lighting worker reads the same word).

`preRender.fixedFps` slows this whole worker: the sprites then move at that rate. Custom-layer iteration is cached at
init as a flat array, so the hot path makes no `Object.entries()`.

**URL parameters in a scene.** Inside a worker `location` is the worker script's URL, not the page's: a scene that
reads `location.search` works on the main thread and reads nothing in `tick`. Use `WEED.params`, a `URLSearchParams`
that is the same on every thread and already set when a module's top level runs:

```javascript
const hour = Number(WEED.params.get('hour') ?? 12);
game.loadScene('/game/menu.js', { params: { level: 3 } }); // instead of the page's query
```

It reads the pose snapshot and marks it taken (`poseSync`), the component columns it draws from (`Transform`,
`SpriteRenderer`, `Collider`, `ShadowCaster`, `LightEmitter`, `DecorationComponent`, the character and mesh
components), the misc worker's visible decorations, LiquidFun's particles, `cameraData`, the sun (a flying caster's
shadow can fall in view) and the layers' config. It writes the render queues (`renderQueueDataA/B` with their camera
and light inputs, the main and each custom layer's), the GPU queue, the mesh poses, `entityTextureData`,
`renderQueueSync` (frame begun, frame published), `preRenderStats` and its frame-rate slot.

---

### Lighting Worker (0..1)

`src/workers/lightingWorker.js`. A scene has one when, once its config is resolved, its light is on with shadows or
walls: `lighting.enabled` with `lighting.shadows`, or `lighting.enabled` with `lighting.walls` (`sceneUsesLightingWorker`,
`src/util/lightingWorkerRule.js`). The scene reads that once, when it is made. There is no setting for it: a scene
without shadows or walls starts no thread for it, and `scene.workers.lighting` is `null` there.

It runs the light's CPU work, from the queues pre-render publishes, a frame or two behind the sprites. It runs a frame
on each queue pre-render publishes: it waits on `renderQueueSync` word 0, which pre-render notifies to every waiter
(`Atomics.waitAsync`, armed again every half second while nothing comes), so it misses none of the frames its schedule
packs, and a queue published while it steps is stepped on at once. No key sets its rate, and the `lighting` section's
keys are the light's, not this worker's.

**Each frame:**

1. Take the newest queue pre-render published (`renderQueueSync` word 0) that it has not stepped on yet; none: nothing
   to do. Read that queue's light inputs (its camera in doubles, the canvas, the piece roots). When pre-render has
   already begun the frame that writes over that queue (the begun word two or more past it), it uses none of it.
2. **Shadows** (`lighting.shadows`): on the frames `lighting.updateInterval` asks for, counted from the frame the
   renderer will draw them on (the queue frame plus two running free, the queue frame itself in lockstep), or out of
   turn when the renderer asked for one (a light frame it forced: a camera jump, a resize, a new interval) or a pack is
   owed: the keyed caster scan for the sun, the lamps' stamp and the casters' ways, in WebAssembly on the render-queue
   memory with column tables and results of its own, into the light slot that is not the newest. A slot the renderer
   holds is not written: nothing is packed, it is counted and owed. After the scan it reads the begun word again: if
   pre-render began to write over the queue meanwhile, the pack is thrown away, counted and owed, and the last light
   frame stands. Otherwise it writes the slot's header (the counts and flags, the queue frame, the camera) and
   publishes the slot. With the shadows off each frame publishes an empty pack.
3. **Walls** (`lighting.walls`), on the same schedule: its own list of the lights in view of the queue's camera (with
   the `preRender.cullingRatio` margin, and 32 screen px past it, the renderer's follow margin: a lamp it draws as it
   comes into view was swept), the newest physics pose latched (no interpolation), each light's walls swept
   into a visibility polygon and written as a row into the walls' buffer that does not hold the newest rows, with the
   list of the lamps it looked at; the sweep's number goes in last. The sweep's pools are bounded: an overflow gives
   that light full-circle visibility (no wall stops it), with a one-time warning, instead of a corrupt polygon. If
   physics published twice while it swept (it may have written over the pose read), the rows are not published, the
   sweep is counted, and the next frame sweeps again.

A lockstep `step` runs it after pre-render and before the renderer, on the queue pre-render just published, so the
renderer draws rows made from the queue it draws (age 0). Running free, the rows it draws were made from the queue two
frames before.

It reads the newest queue in place (its rows and its camera block), `renderQueueSync`, the component columns the pass
reads (`Transform`, `LightEmitter`, `ShadowCaster`, `DirectionalSprite`, `FlashComponent`, `Collider`,
the walls' columns, the fixture pool), the neighbor rows, the pose snapshot (without marking it taken), the sun and the
lighting controls (the interval, and the renderer's request, which it clears). It writes the light slots and their state
word, the walls' rows with their lists of lamps, its own regions (in the render-queue memory the stamp's scratch, the
keyed sun frames, the casters' ways, its pack tables and results; with walls the visibility memory and the gather's
table, results and events: [MEMORY_STRUCTURE.md](./MEMORY_STRUCTURE.md)), `lightingStats` (frame time, wait, idle,
message time, the pass's timers `SHADOW_Q_MS`, `STAMP_LIGHTS_MS` and `VISIBILITY_MS`, and the counts `PACKS_DROPPED`,
`PACKS_HELD`, `PACKS_FORCED` and `SWEEPS_DROPPED`), its frame-rate slot and its frame-clock slot; the Performance tab
shows its row. At the scene's end it lets go of the queue's views, its passes with their kernels and queries, the pose
views and the light slots.

---

### Pixi Worker (the renderer, 1)

Draws the frame on the OffscreenCanvas, with WebGL or WebGPU. It runs no game code, but it is where every visual feed
meets: besides pre-render's queues it reads several feeds directly, each with its own handshake.

**Each frame:**

1. With no GPU (lost, or the canvas not presenting) it takes no queue and draws nothing.
2. **The light, before the queue** (with lighting): the work that needs no new queue, done before it takes one, on
   the camera it drew with last. It works out which halves of the light (the shadow maps, the light itself) the next
   frame does (`lighting.updateInterval`). On a maps' frame it takes a light slot whose
   pack was made from a queue no newer than the one after the last one it drew (the lighting worker
   packs only a published queue, so that one is out and the next queue the renderer takes is it or a newer one: shadow
   rows are never drawn with sprites older than they are). That is the newest slot the lighting worker published
   (`lightSlotAcquire`, so the worker writes the other one), or the one before it (`lightSlotAcquireBefore`) when the
   newest is too new, as a renderer slower than pre-render finds it at every frame. When its maps were not drawn from
   that pack yet, it lays out the lamps' tiles and draws the shadow maps around that camera, the sun's
   map reaching the follow margin (32 screen px) further each way. Then it keeps a copy of what it read besides the
   rows (the slot's header, camera and lamps) and gives the slot back at once, so the lighting worker may write either
   slot while the renderer draws. Any other pack goes back at once, and the maps wait until after the
   sprites. On a light's frame whose maps stand it also makes its list of lights in view (with the same margin) and
   packs their data. A lockstep step, a scene without a queue and the frames before the first camera do all of this
   after the queue instead.
3. **Take the next queue.** It does not wait for one. It takes the oldest unread queue, not the newest (pre-render publishes inside the same refresh, and
   jumping to the newest would skip one queue and repeat the next), and with it the matching camera, the pose snapshot
   pre-render built that queue from and the mesh poses. The world decorations that changed since (their dirty marks,
   which it clears) are copied into its copy of them on the GPU. The queue goes back to pre-render once the frame has
   read it.
4. **Every frame:** apply the renderer's live controls (`renderer.renderScale`, `renderer.autoQuality`,
   `renderer.atlasMipmapFilter`), move the camera, read the GPU particles of every thread's ring and the bullets' ends,
   apply the layers' alpha, blend and z changes (each a dirty flag it clears), and keep the floor's decals: it drains
   the decal stamp ring, works out where each `stayOnTheFloor` particle lands (the GPU does, from the same recipe it
   draws the particle from) and draws both into its pages of decal tiles, on the GPU, before the passes that draw them.
5. **On a new queue** (or on resume, or before the first one): the layers' resolution, the texture lookup, then the
   lights (`lighting.updateInterval` may spread them over frames), the sprites, the shadow maps it did not draw
   before the queue, the custom layers, the lighting into its texture and the glows. A frame with no new queue skips
   this work, which would draw the same pixels. Maps drawn before the queue stand while this queue's camera is within
   the follow margin of the one they were drawn around (moved or zoomed by less, not turned, the canvas the same
   size); past it they are drawn again after the sprites, from the copy kept and the rows already on the GPU, without
   taking the slot. Maps not drawn before the queue are drawn after the sprites from a slot picked then in the same
   way, for the queue it draws, and given back right after them; when both slots' rows are from a newer queue, or the
   lighting worker is writing over the older one, the maps it has stand and the next frame draws both halves. Its stats say how old the rows drawn are (`LIGHT_ROWS_AGE`: the queue frame it
   draws minus the one the rows were made from) and count the maps not drawn before the queue (`MAPS_LATE`: those, a
   light frame drawn out of `lighting.updateInterval`'s turn, a resize, every lockstep step). The lights in view are
   its own list, made from the camera it draws with (the `preRender.cullingRatio` margin; the list made before the
   queue serves while the maps stand and the camera stayed within the margin); with `lighting.walls` a lamp the
   lighting worker's newest sweep did not look at (one that came into view since) is held dark until a sweep has, since
   without its walls it would light through them. The lighting worker sweeps the lamps up to the follow margin past
   its view for that. A light frame drawn out of turn (a camera jump, a resize, a new interval) asks the lighting
   worker to pack at its next frame.
6. Present. No frame holds a light slot past its shadow maps, nor past a throw.

**Sprites.** The entities' sprites are keyed: each sprite's statics (its picture, size, tint and the like) stay on the
GPU by key, and a frame sends the poses and only the statics that changed. With `ySort` or a sprite `zIndex`, the
painter keeps last frame's order and reinserts only the slots whose `sortKey` changed, then draws them back to front in
one blend: `zIndex` is the coarse band, `ySort` orders by y inside it. World decorations, LiquidFun particles, character
pieces and particles that stand among the sprites join that order. Glow is a later additive batch on the `lightGlows`
layer when `lighting.lightGlow` is `'add'`; `'sorted'` (the default) keeps the glow quads in the entities' list, a little
in front of the body. Without `ySort` and with every `zIndex` at 0, nothing is sorted. By default the renderer packs the
rows and runs the painter; `preRender.packGpuSprites` and `preRender.sortSprites` move that work to pre-render. The
instance buffers are two Pixi buffers swapped each upload, so an upload never writes the buffer the previous draw still
reads.

**Particles.** The renderer sends each emit's row to the GPU and a vertex shader works each particle out from it
([PARTICLES.md](./PARTICLES.md)); the ones that stand among the sprites test a depth the sprites leave. Bullets are
drawn the same way, their heads stopped where the misc worker says they ended.

**What it reads, beside pre-render's queues:**

- the pose snapshot pre-render used, live `Transform` for meshes, and the live `Collider`, `RigidBody`, `MeshGeometry`
  and `MeshRenderer` columns for MESH layers (collider fills and meshes);
- the `SpriteRenderer.zIndex` and `DecorationComponent.owner` columns (the painter, the lighting's entity ids);
- the decorations' dirty marks and `DecorationComponent`, for its copy of the world's decorations;
- the particle rings of every thread and the bullets' table of ends;
- the decal stamp ring (the floor itself lives on the GPU, in its own pages);
- LiquidFun's particles (density layers, the liquid's light);
- the lighting worker's light slots (the shadow rows) and walls' rows with their lists of lamps, `LightEmitter` for its
  list of lights, the sun, the lighting and renderer controls, the layers' config and shader uniforms (each with a dirty
  flag);
- `cameraData`, only before the first queue arrives.

It writes `rendererStats`, its frame-rate slot, the queue's release word, its hold on a light slot (the light state
word) and the lighting controls' request word, and clears the dirty flags it consumed.

**Present:** after `PIXI.Application.init`, the engine takes `app.render` off the ticker and presents the frame
itself. On WebGPU it configures the swapchain at init, on a resize and when the surface is bound again; WebGL has no
swapchain to bind again.

#### Presenting vs pause

`pause` / `resume` freeze the **game**: every worker gets the message. Pixi stops its ticker (`ticker.stop()`). Debug UI
Play/Pause.

`setPresenting` freezes the **canvas**, not the sim. `GameEngine` listens for `visibilitychange` and `pagehide` /
`pageshow`. Not `blur` / `focus`: DevTools steals window focus and would freeze the canvas. Chrome behind another app
with this tab still selected may stay `document.visibilityState === 'visible'`; that is accepted.

A hidden tab (`visibilitychange`) stores `0` on the presenting buffer immediately, so the renderer can skip the rest of
the current frame. The `{ msg: 'presenting', value: false }` post is deferred one turn: F5 also fires `pagehide` in that
same turn, and `GPUCanvasContext.unconfigure()` on a busy compute queue hangs Chrome. If `pagehide` is a real unload
(`persisted === false`), the engine terminates every worker synchronously and never unconfigures. `pagehide` into the
back-forward cache (`persisted`) only stops presenting. Default `presentWhenHidden: false`. Physics, logic and the
misc worker keep stepping while the tab is merely hidden; pre-render builds at most one queue past the last one the
renderer took, so it idles until the canvas presents again.

On the renderer, `presenting: false` stops the ticker (unless `pause()` already did); the current `update()` returns
before taking a queue or doing any GPU work: compute layers, lighting targets, the decal stamps, the present. The
presenting flag stops the clock; it does not `unconfigure`. The presenting message is what releases the swapchain.
Skipping only the present is not enough: a WebGPU fluid dispatch in a background tab will reset the GPU process.
`presenting: true` sends `{ msg: 'rebindSurface' }` first (WebGPU `configure`; WebGL nothing), then starts the ticker if
the game is not paused.

A 0×0 resize (minimize) is ignored (`usableCanvasSize`). A WebGPU `device.lost` (reason other than `destroyed`) and a
WebGL `webglcontextlost` go through `reportError`. A hung GPU process that never returns will not log.

See `GameEngine.setPresenting` / `rebindSurface` and `ENGINE_DEFAULTS.presentWhenHidden`.

#### Custom layers with a look shader

A custom layer draws its rows (sprites, particles, collider fills, LiquidFun splats) at its `zIndex`. A layer with a
`shader` draws them off screen first and composites the result:

```
the layer's rows (sprites, particles, fills, LiquidFun splats)
        │ drawn with containerBlendMode (e.g. 'add'), at layer.resolution
        ▼
   layer target       the gathered picture (density, accumulation)
        │ sampled as uTexture
        ▼
   look shader        a full-screen pass: the layer's fragment shader and its uniforms
        │
        ▼
   output target      the layer's final picture
        │ drawn as a sprite at layer.zIndex
        ▼
   the stage
```

This makes effects like metaball water, fog accumulation or heat distortion: anything that gathers, then processes.
The uniforms come from the layer's shared buffer with a dirty flag. WebGPU compute layers and the layers' extra passes
are in [COMPUTE_LAYERS.md](./COMPUTE_LAYERS.md) and [LAYER_ROUTING.md](./LAYER_ROUTING.md).

---

### Custom Worker Host (0..8)

One per copy of each class in the scene's `static customWorkers` (all copies together at most 8), named after its class
and copy (`HeatWorker0`, `SlowMathWorker1`); the guide is [CUSTOM_WORKERS.md](./CUSTOM_WORKERS.md).
`src/workers/customWorkerHost.js` is a worker like the engine's: boot, init, the shared buffers, pause, the frame clock
(slots after pre-render's). After init has loaded the scene module it finds the game's class by name, makes it, awaits
its `create()` (after `box2dReady` when physics is on) and reports ready.

**Off the frame's path.** Nothing waits for it. Its frames run at the declaration's pace (`fixedFps`, `noLimitFPS`, else
`requestAnimationFrame`); a class without `update` runs no frames and wakes only for messages.

**Messages.** `MyWorker.send(data, workerIndex?)` posts `{ msg: 'weedCustomSend', data }` on a `MessagePort` to the
copy: the page, every logic worker and every copy hold one to each copy, and a copy's send to itself goes round a
loopback channel. With no `workerIndex` the sender picks the copy with the fewest unfinished messages, ties in turn,
from a counter per copy in `customWorkerCounters` (the sender adds 1, the host subtracts 1 when `onMessage` returns).
Messages wait while paused and before `start`; a lockstep `step` delivers them.

**The way back and the rest.** A copy has a port to each logic worker for `Type.send(data, i)`, writes the entity inbox
rings for `sendFast`, and posts `weedSceneSend` for `Scene.send`. Its spawns and despawns go as the page's do (the spawn
ring, else a `spawn` message to the owner logic worker), its `RigidBody` calls through Box2D's command ring;
`GameObject.get(i)` makes instances on first use, as a logic worker does. Box2D counts the copies among the engine's
threads when it decides how its helper threads wait.

It reads and writes the components and shared resources the game's code touches and its counter in
`customWorkerCounters`, and writes `customStats` (its own stride: frame time, wait, idle, message time, messages,
unfinished) and its frame-rate slot.

---

### AudioMixerProcessor (AudioWorklet, 1)

Not a Web Worker: an `AudioWorkletProcessor` on the browser's **audio render thread**, called every 128 samples (about
2.9 ms at 44.1 kHz). It talks to the rest of the engine through a SharedArrayBuffer of sound slots that `SoundManager`
manages; nothing is posted per sound.

**How a sound plays:**

1. Any thread (the page, a logic worker, a custom worker) calls `play()`. A slot moves free → claiming → playing with
   `Atomics.compareExchange`. When the scene has channels, the writer first takes that channel's short lock, so the
   channel's voice list and the stealing of its quietest voice stay consistent; the worklet takes no lock.
2. Each `process()` mixes the playing slots: pitch, volume and an equal-power pan, from PCM it holds.
3. A voice with a place is heard from the ear (the camera, which the page writes once a frame) every block, so it pans
   and fades as the camera or the sound moves; one that follows an entity reads that entity's position. Channels add
   their volume, mute, pause, ducking and low-pass.
4. When a non-looping sound ends, the worklet frees its slot.

Each channel plays at most `maxVoices` at once (the default `main` channel: 32); at the cap a louder play replaces that
channel's quietest voice and a quieter one is dropped. `audio.maxSlots` (default 128) is shared by all channels. A
one-shot past its sound's radius is not played; a loop there keeps its slot, silent, and sounds when the camera comes.
The play API, channels and spatial rules: [the bible's audio channels](./bible_of_weed_js.md#audio-channels).

**PCM assets** are decoded on the main thread (`AudioContext.decodeAudioData`) and moved to the worklet with
`postMessage({ type: 'load', id, channels, length })`. The page's other messages to it: `init` (the shared buffers and
the voice caps), `channels` (the channel layout changed), `unload` and `entities` (the position columns of the entities a
sound can follow).

---

## Messages

Per-frame data goes through shared memory; these are the messages that remain.

### Page → workers

| Message                          | To                  | What                                                                                   |
| -------------------------------- | ------------------- | -------------------------------------------------------------------------------------- |
| `boot`                           | all but physics     | Config, worker name, the game's scripts to start loading; the renderer's canvas         |
| `init`                           | all                 | Shared buffers, registered classes, assets                                             |
| `start`, `pause`, `resume`, `step` | all               | Run, freeze or step the game (a lockstep `step` runs one frame)                         |
| `resize`                         | all                 | The canvas's new size                                                                  |
| `presenting`, `rebindSurface`    | renderer            | Canvas presenting on or off; reconfigure WebGPU's surface when the page is shown again |
| `setLayerContent`, `setLayerProps` | renderer          | A layer's picture (`static`, `cover`, `tiling`, `tilemap`, `none`), its run-time properties |
| `spawn`, `despawn`, `despawnAll` | logic workers       | A spawn the ring could not take (full, or pinned to another worker), a despawn, `Type.despawnAll()` |
| `updatePhysicsConfig`            | physics             | A physics setting changed at run time                                                  |
| `reset`                          | kept workers        | A scene change with `keepWorkers`: let the scene go and wait for the next one          |

### Workers → page

| Message                    | From      | What                                                                 |
| -------------------------- | --------- | -------------------------------------------------------------------- |
| `workerReady`              | any       | Init finished                                                        |
| `log`, `error`             | any       | A console line, an error                                             |
| `entityError`              | any       | A throw in an entity's code, with the entity                         |
| `weedSceneSend`            | any       | `MyScene.send(data)`, delivered to the scene's `onMessage(data)`     |
| `gpuInfo`, `gpuLost`, `gpuRestored` | renderer | The GPU the canvas draws on; a lost device or context, and its return |
| `spawnBatchComplete`, `drainSpawnCommandsComplete`, `restoreSaveComplete`, `stepDone`, `barrierDone`, `resetDone` | logic, all | The answers to the scene's barriers: the first spawns, a loaded save, a lockstep step, a reset |

Frame rates are not messages: each worker writes its own slot of `frameRateData`.

### Worker ↔ worker (MessagePort)

| From                     | To            | Message                                           | Purpose                                                    |
| ------------------------ | ------------- | ------------------------------------------------- | ---------------------------------------------------------- |
| Logic 1..N               | Logic 0       | `despawnAll`                                      | `Type.despawnAll()` called on another logic worker         |
| Page, logic, custom      | Logic 0..N    | `weedSend`                                        | `Type.send(data, i)` to an entity, queued for the target worker's next frame |
| Page, logic, custom      | Custom        | `weedCustomSend`                                  | `MyWorker.send(data, workerIndex?)`, to the copy's `onMessage(data)` |
| Custom                   | Logic 0..N    | `spawn`, `despawn`, `despawnAll`                  | A custom worker's spawns and despawns, as the page posts them |
| Logic, custom            | Misc          | `REQUEST_FLOWFIELD`, `REQUEST_PATH`               | A navigation request the sender's ring could not take (a custom worker has none) |
| Logic, custom            | Misc          | `REBUILD_FROM_INDICES`                            | Rebuild walkability from these entities                    |

---

## Scaling Rules

### Spatial Workers

- Grid rows split into one contiguous range per worker, the edges on multiples of `spatial.rowsPerBlock` (default 2).
- Every 30 frames worker 0 moves the edges when one worker's frames take more than 1.5 % over the mean.
- Each worker clears and rebuilds only the rows it owns. No overlap.

### Logic Workers

- Each entity is one worker's, for its ticks, its callbacks and its messages: the one it is pinned to, or the one its index
  says (`src/util/logicOwner.js`). Each side of a collision is told on its own entity's worker.
- Tweens split by their slot.
- Logic worker 0 has the extra duties above: list changes, spawn and despawn processing.
- Keyboard, mouse and gamepads: the page writes their shared buffers; every worker reads them.

### Physics

- One physics worker; Box2D spreads each step over `physics.numberOfPhysicsWorkers` threads.

### Single-Instance Workers

The misc worker, pre-render and the renderer are one each; the lighting worker is one or none. `createSceneWorkerInstances` makes one
`preRenderWorker`, `Scene.numberOfPreRenderWorkers` returns `1`, and there is no setting for more.

---

## Frame Rate Indexing

Each worker gets a slot in `frameRateData` for the FPS monitor:

| Slot Range     | Worker                                     |
| -------------- | ------------------------------------------ |
| `0 .. N-1`     | Spatial workers                            |
| `N`            | Physics                                    |
| `N+1`          | Pixi (renderer)                            |
| `N+2`          | Misc                                       |
| `N+3 .. N+2+L` | Logic workers                              |
| `N+3+L`        | Pre-render                                 |
| `N+4+L ..`     | Custom worker copies, in declaration order |
| `N+4+L+C`      | The lighting worker, when the scene has one |

Where `N = numberOfSpatialWorkers`, `L = numberOfLogicWorkers` and `C` the custom worker copies. The bootstrap assigns these indexes in
`initializeSceneWorkers`.

---

## Scene and Engine Teardown

**Scene `destroy()`** (also runs when switching scenes via `loadScene`): terminates the workers. On a scene change with
`keepWorkers` (the default) the spatial, logic, misc, pre-render, lighting and renderer workers are reset instead
and wait in the engine's pool (`core/workerPool.js`) for the next scene's boot, which terminates those it does not take
(a lighting worker, when the next scene has none): each kept worker releases the scene, clears the engine's module
state (the same reset the page's teardown runs) and the names the scene put on the worker global, and a new instance of
the worker class takes the global's messages. The
renderer destroys its Pixi application, which loses its GPU context, and makes a new one on the next scene's canvas.
Physics and the custom workers are always terminated. Then the scene runs `teardownSceneSharedState()`
(`Layer.reset()`, pool resets, registry clears), `NavGrid.reset()` (closes the misc worker's port), and
closes the transferred `ImageBitmap`s and drops its atlas references. `SoundManager.reset()` clears the
sound slots but keeps the `AudioContext` open.

**`GameEngine.destroy()`**: destroys the active scene, terminates the workers kept in the pool, then
`SoundManager.dispose()` (closes the `AudioContext`, disconnects the worklet) and removes the canvas.

Worker script URLs use a single per-page cache-bust token (`WORKER_CACHE_BUST` in `sceneWorkerBootstrap.js`), so scene
cycles within one session reuse compiled worker modules.

---

## Performance Notes

- There is no global frame barrier: each worker runs its own loop and takes the newest its upstream published, so a
  slow stage makes the next one draw older data, never stall.
- Atomics guard the places where workers share mutable coordination state: the render queues' double buffer
  (pre-render ↔ renderer), the physics pose publish (physics ↔ pre-render; the misc worker reads it without marking
  it taken), the rings (spawns, contacts, impacts, navigation requests, entity messages), the free-list
  heads, the layers' dirty flags, the sound slots, the types' versions, and assorted stats and debug fields. Component
  columns rely on single-writer ownership instead of per-field atomics.
- A few short sections take a lock in one shared word: the decoration list and grid, the joints' list, the mesh spans, a
  layer's feed list and a sound channel's voice list. A worker that finds one taken spins briefly (10 to 100 µs,
  by CPU), then sleeps on the word until the holder lets go, so a holder the OS deschedules (more threads than cores,
  as on a phone) does not make its waiters burn their time slices. The page's main thread cannot sleep there: it spins.
- If your game stutters, check `frameRateData` in the debug UI to find which worker is the bottleneck. A worker whose
  frame is mostly waiting is not the bottleneck: the stage before it is.
- A play is a compare-and-swap on a slot; the channel's voice list takes a short lock first. If `droppedCount` rises,
  check the channel's cap first: raise `audio.channels.<name>.maxVoices`. Raise `audio.maxSlots` only when the total of live
  voices reaches it, or `stop()` looping sounds.
