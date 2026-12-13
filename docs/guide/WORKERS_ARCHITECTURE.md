# WEED Engine Workers Architecture

Six specialized Web Workers. Game state and frame data flow mostly through shared memory, while control messages still use `postMessage` and `MessagePort`s where appropriate.
Each worker owns its data region so hot paths can avoid broad locking and per-frame serialization.

**Deep dives:** [Docs index](../README.md) · [Spatial hashing & neighbors](./SPATIAL_HASHING.md) · [Physics pipeline](./PHYSICS.md)

---

## Worker Overview

| Worker                | Count | Scalable | Runs Entity Scripts | Primary Job                                              |
| --------------------- | ----: | -------- | ------------------- | -------------------------------------------------------- |
| `spatialWorker`      |  0..N | Yes      | No                  | Spatial hash grid + neighbor lists. **0** skips worker and grid/neighbor SABs |
| `physics` (classic)   |  0..1 | No       | No                  | Box2D 3.2.0 WASM host (`box2dWasm` + `physicsHost`), contacts, joints. **0** when `config.physics.enabled === false` |
| `logicWorker`        |  1..N | Yes      | **Yes**             | Entity `tick()`, callbacks, lifecycle                    |
| `particleWorker`     |     1 | No       | No                  | Bullets, decorations, decals, navigation, visibility lists |
| `preRenderWorker`   |     1 | No       | No                  | Animation, visibility, render queue assembly             |
| `pixiWorker`         |     1 | No       | No                  | PixiJS on OffscreenCanvas. Draws the frame.              |
| `audioMixerProcessor` |     1 | No       | No                  | Real-time PCM mixing on audio thread (AudioWorklet)      |
| `customWorkerHost`   |  0..8 | Per copy | **Yes**             | A game's own worker class (`static customWorkers`), off the frame chain |

All workers live in `src/workers/`. They are bootstrapped by `src/util/sceneWorkerBootstrap.js`, invoked from `src/core/scene.js` (`createWorkers()`).

`Scene.static.sharedResources` is allocated in `sceneSharedBuffers.js` (`buffers.sharedResources[ClassName]`). The init payload carries `{ name, sab, schema, scriptUrl }[]`. Each worker `import()`s the scene module URL (`loadScene('/path/to/scene.js')`), then `SharedResource.bindFromInit` attaches typed views on the class (`WorldGrid.cells`). Missing class after that import throws. Teardown calls `SharedResource.resetAll()`. Layout: [MEMORY_STRUCTURE.md](./MEMORY_STRUCTURE.md) §1b.

---

## Per-Worker Detail

### Spatial Worker (1..N)

Rebuilds the spatial hash grid and computes neighbor lists. The foundation everything else reads from.

`numberOfSpatialWorkers === 0` creates no spatial worker and does not allocate `gridBuffer`, `neighborData`, `entityPosData`, or cell sleep/version SABs. Debug Inspect then picks with a click-time scan of `Transform` (not the hover overlay, which stays grid-only).

**The frame chain (E-198):** every worker wakes on the same vsync, so what a stage finds at its frame's start is its
upstream's output of a vsync earlier, and an input took about three frames to reach the screen. Three waits chain the
stages inside one vsync instead: physics waits for every logic worker to finish this vsync's frame before it steps
(`physics.waitForLogic`; it answers sync queries while it waits), pre-render waits for the pose physics publishes this
vsync (`preRender.waitForPose`), and Pixi for the queue pre-render publishes this vsync (`renderer.waitForQueue`). Each
waits at most the frame less its own step and room downstream; a wait that runs out turns that stage's waits off for
120 frames, so a chain that does not fit the frame goes back to the vsync-old reads. The waits count in `WAIT_MS`. Boids
and Predator (2026-11-12): from an input to the frame drawn with it, about 51 → 24 ms. The chain starts on the main
thread (E-219): Chrome dispatches a frame's pointer events just before its animation frame callbacks, about 0.2 ms after
the workers wake, so each logic worker waits for main's frame (`logic.waitForInput`, under a millisecond, off for 120
frames after four waits in a row run out) and reads the inputs of this vsync, not the one before.

**What it does each frame:**

1. Clear owned grid rows
2. Insert active entities into grid cells
3. For each entity in owned rows, find neighbors within `visualRange`
4. Write `totalCount` + neighbor indices

**Row ownership:** one contiguous range of rows per worker, its edges (multiples of `rowsPerBlock`) moved now and then so
the workers' frames take about as long; a row changes owner only after the old owner has let it go.

Each worker writes only its own rows. No overlap.

| Buffer                              | Access                             | Notes                                        |
| ----------------------------------- | ---------------------------------- | -------------------------------------------- |
| `gridBuffer`                        | **Write** (owned rows)             | Cell counts + entity indices                 |
| `neighborData`                      | **Write** (entities in owned rows) | `[totalCount, neighbors...]`                 |
| `entityPosData`                     | **Write**                          | Cached `[x, y, halfExtent, pad]` per entity  |
| `activeEntitiesData`                | Read                               | Knows which entities exist                   |
| Transform, Collider, SpriteRenderer | Read                               | Source positions, radii, visual ranges       |
| `colliderFixtureData`               | Read                               | Compound extras: cheap OBB for cells; tight verts for point queries |
| `spatialStats`                      | **Write**                          | FPS, neighbor checks, cells checked          |
| `frameRateData`                     | **Write**                          | Own slot                                     |

Details: [SPATIAL_HASHING.md](./SPATIAL_HASHING.md)

---

### Physics Worker (1)

Owns the Box2D tick. Scene’s `workers.physics` **is** the classic `box2dWasm.js` worker (`physicsHostImpl.js` + `weedjsPost.js`); steps via in-process `weedjsDoStep` (no nested ESM / Atomics handshake). Omitted entirely when `config.physics.enabled === false` — see [PHYSICS.md scenes without Box2D](./PHYSICS.md#scenes-without-box2d). Pose then binds at init to a Weed SAB; ticks do not test the flag.

**What it does each frame:**

1. Call `weedjsDoStep` (WASM HEAP holds pose/vel; Weed binds `Transform`/`RigidBody` hot views onto those channels via `bindBox2dHotFields`)
2. Drain the command ring (set pose/vel, fixedRotation, etc.)
3. After the step, contact begin/end (+ sensors) land in the sequenced contact ring for logic workers
4. Sync Weed `Joint` slots into Box2D joints
5. Before the step, give each kinematic body with a `moveKinematicTo` target the velocity that reaches it by the step's end (zeroed after the step). While any `transform.parent` link exists: before the step, give each kinematic child the velocity that takes it to the pose its parent will have after the step; after it, write each body-less child's pose (its parent's pose plus its local offset, turned by the parent), parents before children at any depth, queue the children whose parent despawned (and their subtrees) for logic0 to despawn, and publish the child list pre-render composes (rebuilt, in depth order, only when a link changed)
6. Publish display pose into `poseDataA/B` + `poseSync` (dense bodies only) **unless** `poseFrame > consumedFrame` — skip publish, never skip the step (see [PHYSICS.md display pose](./PHYSICS.md#display-pose-publish))

Spatial `neighborData` is visual-range only — Box2D does narrowphase itself.

| Buffer / channel                   | Access         | Notes                                                                                |
| ---------------------------------- | -------------- | ------------------------------------------------------------------------------------ |
| Transform / RigidBody hot fields   | **Write** HEAP | `x,y,rotation,vx,vy,ω,sleeping` — HEAP after `box2dReady` (`bindBox2dHotFields`). If physics is off, pose is a Weed SAB at init (`bindWeedPoseFields`); vel stays unbound |
| `poseDataA/B` + `poseSync`         | **Write**      | Post-step display snapshot for pre_render / particle (not mid-step HEAP)             |
| Transform link region              | Read/**Write** | `parent`, `localX`, `localY`, `localRotation`, `localZ` read; each linked child's pose and `z`, the child list and the orphan ring written (`Transform.parent`) |
| Collider                           | Read (sync)    | Shapes, radii, `friction`, layers/masks/`groupIndex`                                 |
| `colliderFixtureData`              | Read (sync)    | Extra convex polys on the same body (`replacePolygons*`); default pool size 0        |
| Command ring (`commandSab`)        | **Write** (logic/main) / drain (Box2D) | MPSC sequence-slot pose/vel commands                            |
| Contact ring (`contactSab`)        | **Write** (Box2D) / read (logic) | Begin/end + sensor events with body generations                             |
| `Joint` SAB                        | Read/**Write** | Dense active list → Box2D distance / revolute / prismatic / weld                    |
| `activeEntitiesData`               | Read           | Alive entities                                                                       |
| `physicsStats`                     | **Write**      | FPS, body/joint/contact counters                                                     |
| `frameRateData`                    | **Write**      | Own slot                                                                             |

Details: [PHYSICS.md](./PHYSICS.md), [box2d README](../../src/box2d/README.md)

---

### Logic Worker (1..N)

Where your game code runs. Every entity's `tick()` executes here. Also handles collision callbacks, screen visibility events, and spawn/despawn lifecycle.

**What it does each frame:**

1. **(Logic 0 only)** Process `listUpdates` from other logic workers (despawns first, then spawns)
2. **(Logic 0 only)** Process spawn/despawn messages from main thread
3. Process impacts from `impactBuffer`: a ring read from where this worker stopped up to the published count, so each impact is handled once even when logic and particle workers run at different frame rates (see `MEMORY_STRUCTURE.md`)
4. Dispatch collision callbacks (`onCollisionEnter`, `onCollisionStay`, `onCollisionExit`) and populate `frameCollisions` for `isCollidingWith()`
5. Run `tick(dtRatio)` on owned entity partition
6. Handle on-screen enter/exit callbacks
7. `Mouse.snapshotPreviousFrame()` — snapshot position/wheel for next-frame deltas

**Entity partition:** `for (idx = myIndex; idx < count; idx += totalWorkers)` over per-type active lists.

**Collision Set:** every logic worker records **every** physics pair (`collisionPairKey` on normalized `min,max`) so `isCollidingWith()` works during `tick()` on any worker; `frameCollisions.has(key)` is the lookup. Pairs the worker owns (see the partition below) are checked against `bodyGeneration` and `Transform.active` every frame, in the stay pass. Pairs another worker owns are checked only when `has()` asks for them, plus a sweep every 30 frames that drops stale ones. Skipped entirely when no entity type has `CollisionListener`.

**Collision callback partition:** enter/stay/exit dispatch runs only on the worker where `minEntity % totalWorkers === myIndex`. Listener gating (`collisionListenerByType`) applies to callbacks only, not to Set population.

**Tickless types:** if `GameObject.typeNeedsLogicTick(EntityClass)` is false and the type has no `CameraInOutListener`, that type is not pushed onto `nonDecimatedTypes` / `decimatedTypes`. Active lists, queries, spatial, physics, render, and collision / impact callbacks stay. `tickInterval === 0` is the explicit opt-out for an empty `tick(){}` override.

**tickAll:** if the class defines `static tickAll` and does not override `tick()`, logic packs live indices (stride / forced worker) into a scratch `EntityIdArray` (`Uint16` or `Uint32`, same width as the scene) and calls `EntityClass.tickAll(list, count, dtRatio)` once per type. RigidBody accel is zeroed only when the type has `RigidBody`. With `tickInterval` > 1 and `logic.staggeredUpdates`, the list is the frame's bucket, the ids `tick()` would tick on it (`tickAllBucketTypes`, `_runTickAllBucketTypes`), and only those have their accel zeroed; `dtRatio` is the frame's, as for `tick()`. A type with FSM components and neither `tick()` nor `tickAll` takes this path with `FSM.tickAll` as its `tickAll` (`typeRunsFsmTickAll`; the type entry's `ticker` is `FSM`, else the class): its FSMs tick entity by entity, components order, the instance made on its first tick (E-526). A type without `tick()` that lists `CameraInOutListener` (a `tickAll` one included) gets its screen hooks from a pass after the ticks (`screenTypes`, `_runScreenTypes`), split as the tick loops split the list.

**Hooks:** each entity hook has a static form (`static onCollisionEnter(entityIndex, otherIndex)`, the class as `this`); `src/core/entityHooks.js` lists them. `createGameObjectInstances` resolves each type's static forms into `staticHooks` (per hook, a function or null by entity type), and every dispatch site calls the static form when there is one, with no instance, else the instance's method (`gameObjects[i] ?? _makeInstance(i)`). The contact events read which form from the per-type collision flag they already load (bit 0 listens, the others a static enter, exit, hit), and the stay walk from its stay flag (1 the method, 2 the static form), so the method path loads nothing more than before.

**Tick decimation:** entities with `tickInterval > 1` use `nextTickData[entityIndex]` countdown. Logic zeros `RigidBody.ax/ay/angularAccel` only when a tick actually runs, then the entity writes the desired px/s². Off-tick frames leave the last values so Box2D keeps applying them every physics step. One-shot kicks belong in `addVelocity` (impact/collision callbacks run before tick and would be wiped by the zero).

| Buffer                   | Access                               | Notes                                                                                  |
| ------------------------ | ------------------------------------ | -------------------------------------------------------------------------------------- |
| All component SABs       | Read/**Write**                       | Entity state (positions, velocities, custom components)                                |
| Contact ring (`contactSab`) | Read                              | Box2D begin/end + sensor events (private cursor per logic worker)                      |
| `impactBuffer`           | Read                                 | From particle: a ring of impacts after a count of the published ones                   |
| `activeEntitiesData`     | Read/**Write** (logic 0)             | Logic 0 maintains the global active list                                               |
| `perTypeActiveLists`     | Read/**Write** (logic 0)             | Per-type active lists                                                                  |
| `nextTickData`           | Read/**Write**                       | Tick decimation countdown per entity                                                   |
| `screenVisibilityData`   | Read/**Write**                       | Whether each entity was on screen at the last look (`onScreenEnter` / `onScreenExit`)  |
| `inputData`              | Read                                 | Keyboard held state + press counters (shared across all workers via `Keyboard`)        |
| `mouseData`              | Read                                 | Mouse position + buttons                                                               |
| `gamepadData`            | Read                                 | Multipad axes/buttons + press counters (`Gamepad`; main thread writes via `poll()`)    |
| `cameraData`             | Read/**Write**                       | Camera state SAB, 17 slots, layout in MEMORY_STRUCTURE.md (`zoom, x, y, followTarget*, targetZoom, followEntity+1, followUsed*, rotation, deadzone*, shake*, followSeq`). Prefer a single writer. |
| `queryResultsSAB`        | Read, **published write** (logic 0)  | Triple-buffered pre-computed active query snapshots                                    |
| `queryVersionSAB`        | Read/**Write** (logic 0 maintenance) | Shared invalidation counter for cached non-precomputed active queries                  |
| `Joint` SAB              | **Write**                            | Create joints via `Joint.addDistance` / `addRevolute` / `addPrismatic` / `addWeld`    |
| `colliderFixtureData`    | Read                                 | Logic rays (`Ray.castWithInfo`) walk extras; `fixtureIndex` −1 = primary               |
| `raycastDebugData`       | **Write**                            | Debug ray visualization                                                                |
| `logicStats`             | **Write**                            | FPS, entities processed                                                                |
| `frameRateData`          | **Write**                            | Own slot                                                                               |

**Logic 0 special duties:**

- Receives leftover spawn/despawn `postMessage` escapes (ring full or unbound)
- Receives `listUpdates` from logic workers 1..N
- **SAB spawn command ring** (MPSC, like Box2D): the page and other workers `tryPushSpawn` / `tryPushDespawn` for logic0, which drains it. Only spawns owned by logic0 (or not pinned) ride it; the entry carries the resolved `forceProcessOnLogicWorker`. A spawn pinned to another worker goes to that worker by `postMessage`, never through logic0. Slot `entityIndex` is i32. Capacity is `totalEntityCount`. Owner-thread `Type.spawn` / `despawn()` stay in-place — no ring hop (SpawnStorm / BunnySpawner).
- **`config.entityIdWidth` 'auto' | 16 | 32** (default **'auto'**: 16 while the scene's declared pools hold at most 65535 entities, 32 past that; the scene writes the width it chose back into its config, so every worker binds the same one): ECS entity ids in active lists, queries, neighbor/grid slots, and entity Treiber stacks. Width 16 keeps the product ceiling at `MAX_ENTITIES` 65535 (`Uint16`). Width 32 turns on the measured compose **FL4 + PAIR3 + NBR1 + GRID1 + LIST-U32** with ceiling `MAX_ENTITIES_U32` 1048575. FL4 is one `Int32` CAS (20-bit index + 11-bit tag, bit 31 a copy of bit 30: always a Smi) on the entity free-list head; the joint slot stack stays `Uint16`. Decoration and bullet pools do not follow the entity width: each sizes its slot ids from its own maximum (`Uint16` up to 65535 slots, FL4 and `Uint32` lists past that, up to 1048575). Joint *entity* pairs, decoration parents, and fixture→entity become two `Uint32` columns / `EntityIdArray` when the flag is 32 (leftover hygiene so ids ≥65536 do not alias). Bind once via `bindEntityIdWidth` when SABs are created; do not scatter `=== 32` in hot loops. Box2D takes up to 1048575 entities too (its slot and joint tables sized from the scene, N-253), about 1.1 KB of its memory a body. Demos up to 65535 entities get 16 on their own (bunnyMark, 250k, gets 32).
- `create()` / `createNewGame()` push the ring (xy-only stays on the slot / Transform SAB); pinned spawns go to their worker by message. Each such worker answers a `spawnBarrier` with its list updates (`spawnBatchComplete`). Then one `drainSpawnCommands` (extras sidecar for non-xy ring configs, plus those list updates): logic0 runs `onSpawned`, then `processListUpdates()` (O(n) merge, count written last) and acks `drainSpawnCommandsComplete`. Scene waits for every ack — same barrier as `restoreSaveComplete` — before `start` / the first `stepFrame`.
- Phase 0: drain the ring, then `processListUpdates()` before any ticks (despawns first, spawns second)
- Updates `activeEntitiesData` and per-type active lists, then publishes complete pre-computed active query snapshots
- All logic workers call `Mouse.updateEdgeFlags()` before entity ticks (per-worker edge detection for `isButton0Pressed` etc.) and `Mouse.snapshotPreviousFrame()` after ticks
- All workers call `Gamepad.updateEdgeFlags()` once per frame in `AbstractWorker.gameLoop` (same SAB counter pattern as Keyboard/Mouse). Main thread polls `navigator.getGamepads()` in `Scene.updateInternal` before edge flags.

**Active query snapshots:** pre-computed `Query.queryActiveEntities()` results use complete published snapshots in `queryResultsSAB`. Readers may see a slightly stale active-query result, but they do not observe logic0 shifting the same list in place.

---

### Particle Worker (1)

The multitasker. Handles bullets, decorations, decals (`Decal.stamp`'s and those of the particles that land), navigation computation, visibility lists, and derived rigid body values.

**What it does each frame:**

1. Stamp decals onto tile buffers: `Decal.stamp`'s, and the particles that land (the GPU moves every particle: see `docs/guide/PARTICLES.md`)
2. Tick bullets (movement, trail, screen visibility, impact detection → `impactBuffer`; the frame's impacts written after the last ones, then their count published via Atomics)
3. Update decoration sway; resolve parented decorations from latched `posePublish` (no consume — pre_render owns `consumedFrame`)
4. Build compact active + visible lists for decorations, bullets
5. Compute cell sleeping flags
6. Handle navigation requests (flowfields via Dijkstra, A\* paths)
7. Update walkability grid on rebuild requests
8. Compute derived rigid body values used downstream

| Buffer                         | Access         | Notes                                                              |
| ------------------------------ | -------------- | ------------------------------------------------------------------ |
| `poseDataA/B` + `poseSync`     | Read           | Latch display pose for parented decorations (no consume store)     |
| `DecorationComponent`          | Read           | Sway animation                                                     |
| `BulletComponent`              | Read/**Write** | Bullet physics + impacts                                           |
| `activeDecorationsData`        | Read           | From DecorationPool                                                |
| `visibleDecorationsData`       | **Write**      | Visible decoration index list                                      |
| `activeBulletsData`            | **Write**      | Active bullet index list                                           |
| `impactBuffer`                 | **Write**      | A ring of `[targetId, damage, hitX, hitY, ownerId, shooterType + life]` |
| `cellSleepingBuffer`           | **Write**      | Per-cell sleeping state                                            |
| `decalsTilesRGBA`               | **Write**      | Decal pixel data                                                   |
| `decalsTilesDirty`              | **Write**      | Dirty tile flags                                                   |
| `navigationData`               | Read/**Write** | Flowfields, A\* paths, walkability                                 |
| Transform, RigidBody, Collider | Read           | Entity state for visibility/bullet checks                          |
| `cameraData`                   | Read           | Camera bounds for visibility                                       |
| `activeEntitiesData`           | Read           | Which entities are alive                                           |
| `particleStats`                | **Write**      | FPS, active counts                                                 |
| `frameRateData`                | **Write**      | Own slot                                                           |

---

### Pre-Render Worker (1)

Reads visibility lists, advances animations, builds the render queues that pixi consumes (shadow casters are rows with `shadowH > 0`). **Sprite animation is owned entirely here** (main ENTITIES queue and custom-layer queues) — `pixiWorker` only consumes resolved `textureId` values from the render queue.

**What it does each frame:**

1. Latch published physics pose (`poseSync` / `poseDataA/B`) once — entities, adobe, shadows, parented deco compose from that snapshot (boot: live `Transform` if `ready===0`). Then, while links exist, each child physics published (`Transform.parent`) is composed from its parent's drawn pose, in a pass of its own. `preRender.interpolation: true` blends the last two physics poses while packing. That is not display-rate smoothing. `preRender.fixedFps` slows this whole worker: the sprites then move at that rate. Viewport AABB uses `preRender.cullingRatio` (same key for the particle worker's cull of decorations and bullets) around the drawn camera (`Camera.resolveDrawnCamera`), which both workers compute the same way. A turned camera grows the box to the one around the turned view (`src/util/viewBounds.js`); rotation 0 gives the plain view. Decoration fade/hide zooms live here too.
2. Read compact visible lists (entities, decorations, bullets)
3. Advance sprite animation frames (including custom-layer entities)
4. Collect visible renderables -- entities routed by `layerMask` bits:
   - ENTITIES bit → main render queue
   - other sprite-queue bits → per-layer custom collector
   - density bits skip sprite collect
5. Build main render queue (SoA packed via `renderQueueLayout.js`). Each item gets a `sortKey` (`worldY * 128`; a world-owned decoration adds its `sortOffsetY` to its y and its `innerZ` to the key, and an attached one takes its parent's own key, its foot line rounded in its zIndex band, plus its `sortOffsetY` and `innerZ`; with no layer y-sorting, decorations take none). No CPU sort here.
6. Build per-layer custom render queues (same `sortKey`, no CPU sort). Emits `console.warn` if a layer's queue overflows `maxItems`
7. Write each caster row's `shadowH` / `shadowOffX` / `shadowOffY`; the GPU sun and point-light caster lists are packed from them, with the `maxShadowsPerEntity` budget applied there
8. If more than 1 frame ahead of pixi, skip this pre-render tick and let pixi reuse the latest complete queue
9. Write to alternating double buffer (`renderQueueFrame % 2`)
10. Signal pixi via `Atomics.store` + `Atomics.notify` on `renderQueueSync`

With walls (`lighting.walls`), pre-render sweeps each light's walls into a visibility polygon and publishes it as a row the light pass reads. The sweep uses bounded event/active pools. If those caps overflow, that light falls back to full-circle visibility (no wall stops it), with a one-time warning, instead of a corrupted polygon.

**URL parameters in a scene.** Inside a worker `location` is the worker script's URL, not the page's: a scene that reads `location.search` works on the main thread and reads nothing in `tick`. Use `WEED.params`, a `URLSearchParams` that is the same on every thread and already set when a module's top level runs:

```javascript
const hour = Number(WEED.params.get('hour') ?? 12);
game.loadScene('/game/menu.js', { params: { level: 3 } }); // instead of the page's query
```

**Custom layer iteration** is pre-cached at init time as a flat array (`_customLayerEntries`), avoiding `Object.entries()` allocations in the hot path.

| Buffer                     | Access         | Notes                                                                                 |
| -------------------------- | -------------- | ------------------------------------------------------------------------------------- |
| `poseDataA/B`              | Read           | Latched post-step display pose (SoA x/y/rotation); consume via `poseSync`             |
| `poseSync`                 | Read/**Write** | Atomics: readyFrame (physics) + consumedFrame (pre_render, like pixi on render queue) |
| `renderQueueDataA/B`       | **Write**      | Alternating double buffer (layout from `renderQueueLayout.js`)                        |
| `renderQueueCameraA/B`     | **Write**      | Per-buffer camera snapshot, Float32 `[zoom,x,y,rotation]` + Int32 `poseReady` (20 bytes), frame-locked to render queue generation       |
| Per-layer `dataA/B`        | **Write**      | Custom layer render queues (same SoA layout, sized to `config.layers[name].maxItems`) |
| `renderQueueSync`          | Read/**Write** | Atomics: readyFrame + consumedFrame                                                   |
| `entityTextureData`        | **Write**      | Per-entity texture ID                                                                 |
| `visibleLightsData`        | **Write**      | Visible light index list                                                              |
| `visibleDecorationsData`   | Read           | From particle worker                                                                  |
| `activeEntitiesData`       | Read           | Entity list                                                                           |
| All component SABs         | Read           | Positions, sprites, animation state                                                   |
| `Layer._configSAB`         | Read           | Layer properties (hasRenderQueue, ySort, etc.)                                     |
| `cameraData`               | Read           | Live camera state (used to latch a per-frame snapshot)                                |
| `sunData`                  | Read           | Lighting/shadow config                                                                |
| `preRenderStats`           | **Write**      | FPS, visible counts, queue size                                                       |
| `frameRateData`            | **Write**      | Own slot                                                                              |

---

### Pixi Worker (1)

Consumes the render queues and draws to an OffscreenCanvas. Never touches game state. **No per-entity sprite animation** — textures and frames are resolved in `preRenderWorker` and written into the queue as `textureId`.

**OffscreenCanvas:** transferred from main thread at init via `canvas.transferControlToOffscreen()`.

**Present:** after `PIXI.Application.init`, Weed removes `app.render` from the ticker and presents itself (`_presentStage`). WebGPU swapchain `configure` lives in `_bindWebGpuSwapchain` (init, resize, `rebindSurface`). WebGL has no swapchain rebind.

**What it does each frame:**

1. `Atomics.load(renderQueueSync, 0)` — check for new frame; with `renderer.waitForQueue` (default on, E-198) it first waits for the queue pre-render publishes this vsync and draws that one (see "The frame chain" below)
2. If new: take the oldest unread queue (`lastReadFrame + 1`, not the newest — pre-render publishes inside the same vsync and would otherwise be skipped then repeated; with `preRender.backpressure: false` it takes the newest), switch read buffer to `(frame - 1) % 2`, latch `renderQueueCamera`. `Atomics.store(renderQueueSync, 1, readyFrame)` + notify runs after shadows, sprites, and custom layers have read that buffer. A canvas that is not presenting releases immediately so pre-render does not wait.
3. **Stale-frame gating:** frame-locked GPU passes (visible lights, lighting/shadow RTs, main + custom sprite queue sync, offscreen lighting mesh) run only when a new queue frame arrived, on resume, or before the first frame. When pixi outpaces pre_render, it skips redundant work that would be pixel-identical. Always-on passes: camera transform, layer alpha dirty poll, decal tile upload (driven by particle_worker dirty flags).
4. When frame-locked passes run:
   - Sync main sprites (ENTITIES layer) from the main render queue. With `ySort` or a sprite `zIndex`, Pixi keeps last frame's order and reinserts only the slots whose `sortKey` changed, then draws them back to front in one blend. `zIndex` is the coarse band. `ySort` orders by Y inside that band. Decorations, bullets, Adobe pieces, and liquid join that list. Glow is a later ADD batch on the `lightGlows` layer when `lighting.lightGlow` is `'add'`. `'sorted'` (the default) does not create that layer: the glow quads stay in the entity list, a little in front of the body, and composite source-over (the soft edge can go gray, and the lighting multiply sits on top of them). Custom sprite layers use the same `_uploadSortedSprites` / `orderPainterSlots` path. Without `ySort` and with every zIndex at 0, nothing is sorted (bunny). With no painter and lighting off, the upload is dense: no `idxE` walk. The instance vertex buffer is two Pixi buffers swapped each upload, so `bufferSubData` does not hit the buffer the previous draw is still reading. Sprites are always ordered by that CPU painter; there is no depth-buffer path.
   - Update shadows, lights, decorations, bullets
   - Draw the particles: the renderer sends each emit's row to the GPU and a vertex shader works each particle out from it (`docs/guide/PARTICLES.md`); the ones that stand among the sprites test a depth the sprites leave
   - **For each custom layer** (see pipeline below):
     - Read the layer's double-buffered render queue
     - Update `ParticleContainer` sprites from the SoA data
     - If the layer has **no shader**: render the `ParticleContainer` directly to screen at its `zIndex`
     - If the layer has a **shader**: run the two-RT pipeline (see below)
   - Check `Atomics.load(uniformDirty, 0)` for each shader layer; if dirty, upload new uniform values to the GPU shader and clear the flag
   - `LAYER_KIND.MESH` packs `ColliderFixture` fans (else the primary collider) via `packColliderFill` in world space. Same fixture revision and presence: `packColliderFillPoseOnly` rewrites pose/paint on the resident 17-float tris. A look-shader MESH layer writes `cl.rt` only and puts the NDC look mesh on the stage.

**It never waits** on pre_render. Pre-render is the worker that may block when it is more than one frame ahead.

#### Presenting vs pause

`pause` / `resume` freeze the **game**: every worker gets the message. Pixi stops its ticker (`ticker.stop()`). Debug UI Play/Pause.

`setPresenting` freezes the **canvas**, not the sim. `GameEngine` listens for `visibilitychange` and `pagehide` / `pageshow`. Not `blur` / `focus`: DevTools steals window focus and would freeze the canvas. Chrome behind another app with this tab still selected may stay `document.visibilityState === 'visible'` — that is accepted.

Hidden tab (`visibilitychange`) stores `0` on the presenting SAB immediately so pixi can skip the rest of the current frame. The `{ msg: 'presenting', value: false }` post is deferred one turn: F5 also fires `pagehide` in that same turn, and `GPUCanvasContext.unconfigure()` on a hot compute queue hangs Chrome. If `pagehide` is a real unload (`persisted === false`), the engine terminates every worker synchronously and never unconfigures. `pagehide` into the bfcache (`persisted`) still only stops presenting. Default `presentWhenHidden: false`. Physics, logic, particle, and pre-render keep stepping while the tab is merely hidden.

On the renderer, `presenting: false` stops the ticker (unless `pause()` already did) and the current `update()` still consumes the render queue, then returns before any GPU work: compute layers, lighting/vis-poly RTs, decal uploads, swapchain present. The SAB poll stops the clock; it does not `unconfigure`. The presenting message is what releases the swapchain. Skipping only the present is not enough — a WebGPU fluid dispatch in a background tab will TDR the process. `presenting: true` sends `{ msg: 'rebindSurface' }` first (WebGPU `configure`; WebGL no-op), then starts the ticker if the game is not paused.

A 0×0 resize (minimize) is ignored (`usableCanvasSize`). WebGPU `device.lost` (reason other than `destroyed`) and WebGL `webglcontextlost` go through `reportError`. A hung GPU process that never returns will not log.

See `GameEngine.setPresenting` / `rebindSurface` and `ENGINE_DEFAULTS.presentWhenHidden`.

#### Two-RT Shader Pipeline (custom shader layers)

Custom layers with a `shader` use a two-RenderTexture pipeline for off-screen compositing:

```
ParticleContainer (entity sprites)
        │
        │ render with containerBlendMode (e.g. 'add')
        ▼
   ┌─────────────┐
   │  rawRT       │  Density / accumulation texture
   │  (offscreen) │  Resolution controlled by layer.resolution
   └──────┬──────┘
          │ sampled as uTexture (uSampler is the sampler)
          ▼
   ┌─────────────┐
   │  Fullscreen  │  Custom fragment shader (e.g. metaball threshold)
   │  Mesh pass   │  Reads rawRT + uniforms from SAB
   └──────┬──────┘
          │ render
          ▼
   ┌─────────────┐
   │  outputRT    │  Final composited layer result
   │  (offscreen) │
   └──────┬──────┘
          │ displayed as Sprite on stage at layer.zIndex
          ▼
      Main Stage
```

This enables effects like metaball water, fog accumulation, heat distortion -- anything that needs a gather-then-process pattern.

| Buffer                     | Access         | Notes                                                             |
| -------------------------- | -------------- | ----------------------------------------------------------------- |
| `renderQueueDataA/B`       | Read           | Main sprite queue (layout from `renderQueueLayout.js`)            |
| `renderQueueCameraA/B`     | Read           | Camera snapshot matched to the consumed render queue buffer       |
| Per-layer `dataA/B`        | Read           | Custom layer render queues (same SoA layout)                      |
| `renderQueueSync`          | Read/**Write** | Atomics: consume frame + notify                                   |
| `Layer._configSAB`         | Read           | Layer properties (zIndex, blendMode, hasShader, resolution, etc.) |
| `Layer._uniformSABs[id]`   | Read           | Shader uniform values + dirty flag (Atomics)                      |
| `decalsTilesRGBA`           | Read           | Decal tile pixels                                                 |
| `decalsTilesDirty`          | Read           | Which tiles to re-upload                                          |
| `entityTextureData`        | Read           | Texture IDs                                                       |
| `visibleLightsData`        | Read           | Light indices                                                     |
| `cameraData`               | Read           | Fallback only when renderQueue camera snapshots are unavailable   |
| `sunData`                  | Read           | Ambient/shadow config                                             |
| `rendererStats`            | **Write**      | FPS, draw calls, sprite counts                                    |
| `frameRateData`            | **Write**      | Own slot                                                          |

---

### Custom Worker Host (0..8)

One per copy of each class in the scene's `static customWorkers` (all copies together at most 8), named after its
class and copy (`HeatWorker0`, `SlowMathWorker1`); the guide is [CUSTOM_WORKERS.md](./CUSTOM_WORKERS.md).
`src/workers/customWorkerHost.js` is an `AbstractWorker` like the others: boot, init, the shared buffers, pause, the
frame clock (slots `custom0`…`custom7`, after the spatial ones). After init has loaded the scene module it finds the
game's class by name, makes it (the game's object is a façade apart from the worker), awaits its `create()` (after
`box2dReady` when physics is on) and reports ready.

**Off the frame chain.** Nothing waits for it. Its frames run at the declaration's pace (`fixedFps`, `noLimitFPS`, else
`requestAnimationFrame`); a class without `update` runs no frames and wakes only for messages.

**Messages.** `MyWorker.send(data, workerIndex?)` posts `{ msg: 'weedCustomSend', data }` on a `MessagePort` to the
copy: the page, every logic worker and every copy hold one to each copy (`createCustomWorkerPorts`,
`src/core/customWorkerRoutes.js`), and a copy's send to itself goes round a loopback channel. With no `workerIndex`
the sender picks the copy with the fewest unfinished messages, ties in turn, from an `Int32` per copy in
`customWorkerCounters` (the sender adds 1, the host subtracts 1 when `onMessage` returns). Messages wait while paused
and before `start`; a lockstep `step` delivers them.

**The way back and the rest.** A copy has a port to each logic worker for `Type.send(data, i)` (DX-MESSAGES), writes
the entity inbox rings for `sendFast`, posts `weedSceneSend` for `Scene.send`. Its spawns and despawns go as the
page's (the spawn ring, else a `spawn` message on its port to the owner logic worker), its `RigidBody` calls through
Box2D's command ring; `GameObject.get(i)` makes instances on first use, as a logic worker does. Box2D's pool counts
the copies among the engine's threads (`stepSpinPays`, E-298).

| Buffer                 | Access    | Notes                                              |
| ---------------------- | --------- | -------------------------------------------------- |
| Components, SharedResources | Read/Write | What the game's code touches                  |
| `customStats`          | **Write** | Own stride (`CUSTOM_STATS`): STEP_MS, WAIT_MS, IDLE_MS, MSG_MS, MESSAGES, UNFINISHED |
| `customWorkerCounters` | Read/Write | Own counter down; every sender adds to the copy it picks |
| `frameRateData`        | **Write** | Own slot                                           |

---

### AudioMixerProcessor (AudioWorklet, 1)

Not a Web Worker — an `AudioWorkletProcessor` running on the browser's **audio render thread** at hardware sample rate (typically 44.1/48 kHz, ~128 samples per `process()` call). Communicates with the rest of the engine through a SharedArrayBuffer slot array managed by `SoundManager`.

**How sound gets played:**

1. Any thread (logic worker, main thread) calls `SoundManager.play()`. The slot state still moves free → claiming → playing with `Atomics.compareExchange`.
2. When the scene has buses, the writer first takes that bus's spinlock (`_lockBus`) so the voice list and the quietest-voice steal stay consistent. The worklet does not take that lock. It reads slot state.
3. The worklet's `process()` scans slots every ~2.9 ms, picks up `state === 1` (playing)
4. Worklet reads pre-loaded PCM buffers, applies pitch interpolation + equal-power stereo pan, advances cursor
5. When a sound finishes (non-looping), worklet sets `state = 0` to free the slot

Slot word `+7` is the bus in bits 0..7 and that bus's list index in bits 8..23. Up to 8 buses. No postMessage in the hot path.

**PCM assets** are decoded on the main thread (`AudioContext.decodeAudioData`) and transferred to the worklet via `postMessage({ type: 'load', id, channels, length })`. Once loaded, asset data stays local to the worklet process.

**Spatial audio:** `SoundManager._computeSpatial()` runs on the caller's thread before writing the slot. It derives `gain` (distance attenuation from camera viewport) and `pan` (stereo position relative to viewport center). Sounds a full viewport-width outside the camera are culled and never written. Both are measured on the screen through `Camera.worldToScreen` (the drawn camera), so pan follows screen x when the camera is turned.

| Buffer / Data                        | Access    | Notes                                       |
| ------------------------------------ | --------- | ------------------------------------------- |
| Audio mixer SAB (slot array)         | Read      | Scans all slots per `process()` call        |
| Audio mixer SAB (slot cursor, state) | **Write** | Advances cursor, frees finished slots       |
| PCM asset buffers (local `Map`)      | Read      | `Float32Array[]` per loaded sound           |
| Audio output (stereo)                | **Write** | `outputs[0][0]` (L) and `outputs[0][1]` (R) |

**Messages received (from main thread via `port.postMessage`):**

| Message  | Payload                    | Purpose           |
| -------- | -------------------------- | ----------------- |
| `init`   | `{ sab, maxSlots, processMsSab, levelsSab, channelSab, channelCount, maxVoices, voiceCap }` | Attach SAB views |
| `load`   | `{ id, channels, length }` | Store decoded PCM |
| `unload` | `{ id }`                   | Free asset memory |
| `channels` | `{ channelCount, maxVoices, voiceCap }` | Bus count or voice caps changed |

---

## Dataflow Diagram

```
                    ┌──────────────┐
                    │  Main Thread │
                    │  (input,     │
                    │   camera,    │
                    │   debug)     │
                    └──────┬───────┘
                           │ SABs + spawn/despawn messages
           ┌───────────────┼───────────────┐
           ▼               ▼               ▼
   ┌──────────────┐ ┌─────────────┐ ┌─────────────┐
   │   Spatial     │ │   Physics   │ │   Logic     │
   │   Worker(s)   │ │   Worker    │ │   Worker(s) │
   │               │ │             │ │             │
   │ grid +        │ │ Box2D step  │ │ tick() +    │
   │ neighbors     │ │ (nested WASM│ │ callbacks   │
   │               │ │  + rings)   │ │             │
   └───────┬───────┘ └──────┬──────┘ └──────┬──────┘
           │                │               │
           │ neighborData   │ contact ring  │ component state
           │ gridBuffer     │ HEAP pose/vel │ active lists
           ▼                ▼               ▼
         ┌─────────────────────────────────────┐
         │          Particle Worker             │
         │                                      │
         │  bullets, decorations, decals,       │
         │  navigation, visibility lists,       │
         │  query results, impacts              │
         └──────────────────┬──────────────────┘
                            │ visible lists
                            ▼
                  ┌────────────────────┐
                  │  Pre-Render Worker │
                  │                    │
                  │  animation,        │
                  │  render queues,    │
                  │  shadow columns,   │
                  │  custom layer      │
                  │  queues            │
                  └─────────┬──────────┘
                            │ double-buffered queues (Atomics)
                            │ + per-layer SABs
                            ▼
                  ┌────────────────────┐
                  │    Pixi Worker     │
                  │                    │
                  │  OffscreenCanvas   │
                  │  main render +     │
                  │  custom layer      │
                  │  two-RT pipeline   │
                  └────────────────────┘

   ═══════════════════════════════════════════════════
   Audio path (orthogonal to the render pipeline):

   Main Thread / Logic Workers
        │
        │  SoundManager.play() writes SAB slot
        │  (Atomics.compareExchange, lock-free)
        │
        ▼
   ┌──────────────────────────┐
   │  AudioMixerProcessor     │
   │  (AudioWorklet thread)   │
   │                          │
   │  reads SAB slots every   │
   │  ~128 samples, mixes     │
   │  PCM → stereo output     │
   └──────────────────────────┘
        ▲
        │ postMessage (init / load / unload)
        │ (one-time setup, not per-frame)
        │
   Main Thread (decode + transfer PCM)
```

---

## Message Protocol

### Main Thread → Workers

| Message               | Target      | Payload                                                                           |
| --------------------- | ----------- | --------------------------------------------------------------------------------- |
| `init`                | All workers | `buffers`, `config`, `scriptsToLoad`, `registeredClasses`, spritesheet data, etc. |
| `start`               | All workers | --                                                                                |
| `pause`               | All workers | --                                                                                |
| `resume`              | All workers | --                                                                                |
| `presenting`          | Pixi        | `{ value }` — canvas present + GPU work on/off; other workers no-op               |
| `rebindSurface`       | Pixi        | Reconfigure the WebGPU swapchain after the document is shown again                |
| `spawn`               | Logic 0     | `{ className, spawnConfig, entityIndex }`                                         |
| `despawn`             | Logic 0     | `{ entityIndex }`                                                                 |
| `despawnAll`          | Logic 0     | `{ className, lives }` (the entities there when it was called; later ones stay)   |
| `clearAll`            | Logic 0     | --                                                                                |
| `updatePhysicsConfig` | Physics     | `{ config }`                                                                      |
| `setLayerContent`     | Pixi        | `{ type: static\|cover\|tiling\|tilemap\|none, layerId, textureId, parallaxX, parallaxY, margin, zoomParallax, tileScale, tilemapId, options }` |

### Main Thread → AudioWorklet

| Message  | Payload                                    | When                                                 |
| -------- | ------------------------------------------ | ---------------------------------------------------- |
| `init`   | `{ sab, maxSlots, processMsSab, levelsSab, channelSab, channelCount, maxVoices, voiceCap }` | Once, during `SoundManager.initializeAudioWorklet()` |
| `load`   | `{ id, channels: Float32Array[], length }` | Per sound, after `decodeAudioData`                   |
| `unload` | `{ id }`                                   | On `SoundManager.unload()` / `reset()`               |
| `channels` | `{ channelCount, maxVoices, voiceCap }`  | When the scene's bus layout changes                  |

### Workers → Main Thread

| Message       | Source | Payload                       |
| ------------- | ------ | ----------------------------- |
| `workerReady` | Any    | `{ worker: constructorName }` |
| `log`         | Any    | `{ message, when }`           |
| `fps`         | Any    | FPS + active entity counts    |
| `error`       | Any    | `{ title, message, stack }`   |
| `playSound`   | Logic  | `{ name, options }`           |
| `weedSceneSend` | Any  | `{ data }`: `MyScene.send(data)`, delivered to the scene's `onMessage(data)` |

### Worker ↔ Worker (MessagePort)

| From       | To       | Message                | Purpose                                                    |
| ---------- | -------- | ---------------------- | ---------------------------------------------------------- |
| Logic 1..N | Logic 0  | `listUpdates`          | `{ spawns, despawns }` -- merged by logic 0 at frame start |
| Main, Logic 0..N, Custom | Logic 0..N | `weedSend`     | `{ target, gen, data }`: `Type.send(data, i)` to an entity, queued for the target worker's next frame (the page and each custom worker copy have a port to each logic worker; the logic workers have one to each other) |
| Main, Logic 0..N, Custom | Custom | `weedCustomSend` | `{ data }`: `MyWorker.send(data, workerIndex?)`, to the copy's `onMessage(data)` |
| Custom     | Logic 0..N | `spawn`, `despawn`, `despawnAll` | A custom worker's spawns and despawns, as the page posts them |
| Logic 0..N | Particle | `REQUEST_FLOWFIELD`    | Request flowfield for `targetCell`                         |
| Logic 0..N | Particle | `REQUEST_PATH`         | Request A\* path `fromCell → toCell`                       |
| Logic 0..N | Particle | `REBUILD_FROM_INDICES` | Rebuild walkability from specific entity indices           |
| Logic 0..N | Pixi     | (game-specific)        | Custom renderer messages from entity code                  |

---

## Scaling Rules

### Spatial Workers

- Grid rows split into one contiguous range per worker, the edges on multiples of `rowsPerBlock` (default 2)
- Every 30 frames the first worker moves the edges when one worker's frames take over 1.5 % more than the mean
- Each worker clears + rebuilds only its owned rows. Zero overlap.

### Logic Workers

- Active entities partitioned by: `idx % totalWorkers === workerIndex` (over per-type active lists)
- Collision pairs partitioned by: `min(entityA, entityB) % totalWorkers === myIndex`
- Impact processing: `targetId % totalWorkers === myIndex`
- Logic worker 0 has extra duties: list mutations, spawn/despawn processing
- Keyboard / Mouse / Gamepad: main thread writes SAB; all workers read (Gamepad via `poll()` each frame)

### Single-Instance Workers

Physics, particle, pre-render, and pixi stay single-owner. `createSceneWorkerInstances` pushes one `preRenderWorker`. `Scene.numberOfPreRenderWorkers` returns `1`. There is no `preRender.numberOfPreRenderWorkers` and no join between pre-render workers.

---

## Frame Rate Indexing

Each worker gets a slot in `frameRateData` for aggregate FPS monitoring:

| Slot Range     | Worker          |
| -------------- | --------------- |
| `0 .. N-1`     | Spatial workers |
| `N`            | Physics         |
| `N+1`          | Pixi (renderer) |
| `N+2`          | Particle        |
| `N+3 .. N+2+L` | Logic workers   |
| `N+3+L` | Pre-render |
| `N+4+L ..` | Custom worker copies, in declaration order |

Where `N = numberOfSpatialWorkers` and `L = numberOfLogicWorkers`. Pre-render is one slot. Bootstrap assigns these indexes in `initializeSceneWorkers`.

---

## Scene and Engine Teardown

**Scene `destroy()`** (also runs when switching scenes via `loadScene`): terminates the workers (on a scene change with
`keepWorkers`, the default, the spatial, logic, particle, pre-render and renderer workers are reset instead (the
renderer destroys its Pixi application, which loses its GPU context, and makes a new one on the next scene's canvas) and wait in the
engine's pool, `core/workerPool.js`, for the next scene's boot: `AbstractWorker._resetForNextScene` releases the scene,
clears the engine's module state (`util/engineModuleReset.js`, the same function the page's teardown runs) and the
names the scene put on the worker global, and a new instance of the worker class takes the global's messages), runs `teardownSceneSharedState()` (`Layer.reset()`, pool resets, registry clears), `NavGrid.reset()` (closes the particle-worker MessageChannel port), and `_releaseBootAssets()` (closes transferred `ImageBitmap`s and drops atlas references). `SoundManager.reset()` clears audio slots but keeps the `AudioContext` open.

**`GameEngine.destroy()`**: destroys the active scene, terminates the workers kept in the pool, then `SoundManager.dispose()` (closes `AudioContext`, disconnects worklet), removes the canvas.

Worker script URLs use a single per-page cache-bust token (`WORKER_CACHE_BUST` in `sceneWorkerBootstrap.js`) so scene cycles within one session reuse compiled worker modules.

Regression harness: `node tests/bench/sceneCycleSmoke.mjs`.

---

## Performance Notes

- Workers are asynchronous. There's no global frame barrier. Each worker runs at its own pace.
- Atomics are used where workers share mutable coordination state: render-queue double buffer (pre_render ↔ pixi), physics pose publish (`poseSync`: physics ↔ pre_render; particle latches without consume), Treiber free-list heads (`atomicFreeList.js`), `impactBuffer` count, NavGrid slot `status` publication, layer alpha/uniform dirty flags, audio slot CAS, query snapshot versioning, and assorted stats/debug fields. Most component SABs rely on single-writer ownership instead of per-field atomics.
- Single-writer ownership eliminates the need for locks on frame-critical data.
- If your game stutters, check `frameRateData` in debug UI to find which worker is the bottleneck.
- A play claim is still a CAS on the slot. The per-bus voice list takes a short spinlock first. The worklet reads the SAB at hardware sample rate with zero postMessage overhead per frame. If you see `droppedCount` rising, check the bus cap first. Each bus plays at most `maxVoices` at once (the default `main` bus: 32). At the cap a louder play replaces that bus's quietest voice and a quieter one is dropped. Raise `audio.channels.<bus>.maxVoices`. Raise `audio.maxSlots` (default 128, shared by all buses) only when the total of live voices reaches it, or `stop()` looping sounds.
