# WEED Engine Memory Structure

Most hot WeedJS state lives in `SharedArrayBuffer`. Workers still use browser messages for setup and coordination, but per-frame bulk data is shared through typed arrays instead of cloned payloads.

This doc maps every buffer: what's in it, how big it is, who writes it, who reads it.

For how spatial rebuild + neighbors and physics use these buffers in practice, see [SPATIAL_HASHING.md](./SPATIAL_HASHING.md) and [PHYSICS.md](./PHYSICS.md).

---

## How It Works

Every scene buffer is allocated by `src/util/sceneSharedBuffers.js`, invoked from `Scene.createSharedBuffers()`. Workers get SAB references at init time through `AbstractWorker`. From that point, workers read/write typed array views directly for frame data.

The golden rule: **one writer per data region**. Multiple readers are fine. This avoids Atomics overhead in frame-critical paths.

---

## 1. Component Buffers (Structure of Arrays)

Each registered component gets its own contiguous SAB. Fields are laid out SoA-style:
all X values packed together, then all Y values, etc. No per-entity objects on the heap.

**Size:** `ComponentClass.getBufferSize(poolSize)` -- iterates `ARRAY_SCHEMA`, aligns each field to its element size, packs `poolSize * bytesPerElement` per field.

**Access:** `Transform.x[entityIndex]`, `RigidBody.vx[entityIndex]`, etc.

### Core Component Schemas

| Component               | Fields (type)                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Transform**           | SoA: `active` (Uint8; 2 while a despawn runs), `entityType` (Uint8), `parent` (the scene's entity id width, `entityId: true`; none = `entityIdNone`), `localX`/`localY`/`localRotation` (Float32), `z` (Float32: height above the floor in px, positive up; a child's is its parent's plus its `localZ`, written by logic) and `localZ` (Float32). After the columns, the link region `Transform.parent` uses (its words, each child's `parentLife` (the life of its parent it was linked in), the child list logic publishes, the orphan ring logic0 drains, then `life` (Int32 per entity, moved at every despawn or undone spawn); `src/box2d/physicsHost.js` binds the same layout (`src/components/transformLayout.js`)). Pose `x`/`y`/`rotation`/`rotC`/`rotS` (Float32) bind **once**: Box2D WASM HEAP via `bindBox2dHotFields` after `box2dReady`, or a Weed SAB (`bindWeedPoseFields`) when `physics.enabled === false`. Same `Transform.x[i]` after bind. Visuals latch **pose publish** when the physics worker writes it; otherwise they read live `Transform`. |
| **RigidBody**           | SoA: `active`, `static`, `fixedRotation` (Uint8); `ax`, `ay`, `px`, `py`, `pRotation`, `angularAccel`, `mass`, `invMass`, `inertia`, `invInertia`, `linearDamping`, `angularDamping`, `sleepThreshold`, `kinematic` (Uint8). HEAP-only: `vx`, `vy`, `angularVelocity`, `sleeping`, `speed`. `px/py/pRotation` = prev sim pose (snapshot before `world.step`). |
| **Collider**            | `active`, `shapeType` (`ShapeType`: 0=Box, 1=Circle, 2=Polygon, **3=Chain**), `isTrigger` (Uint8); `offsetX`, `offsetY`, `radius`, `width`, `height`, `visualRange`, `friction` (Float32; Box2D fixture μ, pair = min), `restitution` (Float32); `enableHitEvents` (Uint8); `polyCount` (Uint8); `polyCentroidX/Y` (Float32); strided `polyVertexX/Y`, `polyNormalX/Y` (length entityCount×8); `collisionLayer` (Uint8, index 0-31); `collisionMask` (Uint32, bitmask -- 32 collision layers max); `collisionGroupIndex` (Int32, Box2D-style group: 0 = layer/mask only, same negative = never collide, same positive = always collide); `layerMask` (Uint16, bit i = Layer.id); `feedBits` (Uint8, opaque compute flags); `fixtureCount` (Uint16, compound extras). Chain points are a separate pool (`Collider.setChain`, `physics.maxChainPoints`). The physics host imports the same columns from `src/components/colliderLayout.js`. |
| **SpriteRenderer**      | `active`, `textureId`, animation fields, flip flags, etc.                                                                                                                                                                                                                                                                                   |
| **MeshRenderer**        | `active`, `tint` (Uint32 0xRRGGBB), `alpha` (Float32), `layerMask` (Uint16, bit = Layer.id), `renderVisible`, `renderDirty`, `textureId` (Uint16, `0xffff` = solid), `tileMode` / `repeatX` / `repeatY` / `tileOffsetU` / `tileOffsetV` (same packing as SpriteRenderer), `visualOutset` (Float32 world px, collider fill only), `paintEpoch` (Uint32[1], bump on tint/tile/texture), `outsetEpoch` (Uint32[1], bump on visualOutset, a mesh entity's setLayer and the shape of a collider a mesh fills). Draw is the explicit mesh in `meshGeomData` when set, else `ColliderFixture` fans or the primary box / makePolygon / display 8-gon on `LAYER_KIND.MESH`. Collider-fill instances are 18 floats/tri. Per-vertex UVs are a second mesh at 24 floats. Pose-only refill does not add SoA fields. |
| **DecorationComponent** | The engine's (a game changes a decoration with `Decoration`'s setters): `active`, `generation`, `x`, `y`, `offsetX/Y` (draw offset), `textureId`, `scaleX/Y`, `baseRotC/S`, `rotC/S`, `alpha`, `tint`, `anchorX/Y`, `isItOnScreen`, `sway`, `swayAmplitude`, `swayFrequency`, `swayPhase`, `layerMask`, `parentEntityIndex`, `localX/Y`, `inheritParentRotation`, `innerZ`, `sortOffsetY` (sort offset, Float32: 4 bytes a slot), `depthFootDy` (pre-render's: where the painter sorts it less where it is drawn, the foot pixel depth stands it on; Float32), `skewX`, `skewY` (the shear as set, Float32: 8 bytes a slot; what is drawn goes in `baseRotC/S` and `rotC/S`, a cosine in (1.01, 1.99) the sprite shader reads as a shear), `reach` (how far from its position it is drawn at most, whole px, Float32)                                                                                                                                                                |
| **BulletComponent**     | `active`, `startX/Y`, `x`, `y`, `prevX/Y`, `vx`, `vy`, `speed`, `bulletRotC/S`, `damage`, `ownerId` (an entity index: Uint32 at 32-bit ids), `ownerLife`, `shooterEntityType`, `generation`, `reach`, `despawnAsked`, `hits` (Uint32, a bit per collision layer it hits), `pierce` (Uint16: how many it can still go through, `0x100` once it has gone through one, `0x200` while it waits to hit), `through` (Uint32[8]: whom it has gone through, the kernel's). Nothing to draw: the GPU draws each bullet as a particle from its emit                                             |

| Writer                                                                                                                          | Reader      |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Logic workers (entity `tick()`), physics (RigidBody/Collider), misc (DecorationComponent/BulletComponent) | All workers |

---

## 1b. SharedResource (world blobs)

Not a Component. One SAB per **class**, sized by the schema in `Scene.static.sharedResources` — not `totalEntityCount`.

```js
static sharedResources = [
  [WorldGrid, { cells: { type: Float32Array, length: 1000 } }],
  [GameState, { score: { type: Int32Array, mailbox: true }, flags: { type: Uint8Array, length: 32 } }],
];
```

Bare ctor = length 1, not a mailbox. Unmarked fields are TypedArrays (`WorldGrid.amount[i] = v`) — one writer, same rule as Mouse / Transform. `atomic: true` / `mailbox: true` binds a `SharedResourceMailbox` (`GameState.score.add(1)`, `.load`, `.store`, `.exchange`, `.compareExchange`). Raw integer view: `GameState.score.view`. Do not treat `amount[i] = v` as atomic.

| Field | Writer | Reader |
| --- | --- | --- |
| Unmarked | Whoever the scene says (typically logic `tick` or `scene.update`) | All threads that imported the class |
| `atomic: true` / `mailbox: true` | Any thread via `GameState.score.add` / `.load` / `.store` (or `Atomics.*` on `.view`) | Same |

Workers `import()` the scene module URL from `loadScene`; the SharedResource class must be imported by that file. Scene init **throws** if the class is missing after that import (`bindFromInit`). Pin the single writer with `forceProcessOnLogicWorker` (Int16 SoA; −1 = not pinned). `entityTypeForcedLogicWorkerCount` (Uint16 per type) drives `entityTypeHasForcedLogicWorker`: a type with a `tickInterval` ticks by its countdowns, not its buckets, while one of its entities is pinned.

---

## 2. Spatial Grid + Neighbor Buffers

### `gridBuffer` -- Spatial Hash Grid

The world is divided into cells. Each cell stores a count + entity indices.

| Property           | Value                                                                |
| ------------------ | -------------------------------------------------------------------- |
| **Cell byte size** | `4 + maxEntitiesPerCell * entityIdBytes()` (width 16: `* 2`, 64 entities = 132 bytes/cell) |
| **Total size**     | `totalCells * cellByteSize`                                          |
| **Cell layout**    | `[count: Uint8, pad: 3 bytes, entities[maxEntitiesPerCell]]` |
| **Typed arrays**   | `Uint8Array` (counts). Entity slots are `Uint16Array` at width 16 and `Uint32Array` at width 32 |

| Writer                                                                                              | Reader                   |
| --------------------------------------------------------------------------------------------------- | ------------------------ |
| Spatial workers (each owns one contiguous range of grid rows, its edges moved to split their work) | Physics, logic, misc     |

### `neighborData` -- Per-Entity Neighbor List

Every entity gets a visual-range neighbor list (Box2D owns contacts).

| Property              | Value                                                                           |
| --------------------- | ------------------------------------------------------------------------------- |
| **Size**              | `totalEntityCount * (1 + maxNeighbors) * entityIdBytes()` (default `maxNeighbors` = 128; width 16 is `* 2`) |
| **Per-entity layout** | `[totalCount, neighbors[maxNeighbors]]` in the scene entity-id width                         |
| **Typed array**       | `Uint16Array` at width 16, `Uint32Array` at width 32. With spatial workers on, at either width, these rows (and the latched poses, the grid, candidate rows and per-worker lists) live in one shared `WebAssembly.Memory` (`src/util/spatialPublishMemory.js`) after a 128 KiB header, so the real buffer is larger than the size above. |

| Writer                           | Reader                                      |
| -------------------------------- | ------------------------------------------- |
| Spatial workers (per owned rows) | Logic / AI / lights (`totalCount` entries) |

### `entityPosData` -- Cached Positions for Spatial

| Property              | Value                                                                 |
| --------------------- | --------------------------------------------------------------------- |
| **Size**              | `totalEntityCount * 4 * 4` bytes (stride: 4 floats = 16 bytes/entity) |
| **Per-entity layout** | `[x: Float32, y: Float32, halfExtent: Float32, pad: Float32]`         |
| **Typed array**       | `Float32Array`                                                        |

| Writer                                | Reader                            |
| ------------------------------------- | --------------------------------- |
| Spatial workers (during grid rebuild) | Spatial workers (distance checks) |

### `cellSleepingBuffer` -- Cell Sleep State

| Property        | Value                                   |
| --------------- | --------------------------------------- |
| **Size**        | `totalCells` bytes                      |
| **Layout**      | `1 byte/cell` (0 = awake, 1 = sleeping) |
| **Typed array** | `Uint8Array`                            |

| Writer          | Reader      |
| --------------- | ----------- |
| Misc worker     | All workers |

---

## 3. Active / Visible Index Lists

Entities have no shared list. Each thread lists the living for itself, `[count, id, id, ...]` in the scene's id width and where no other thread writes (the logic, spatial and pre-render workers in the [`liveList` region](#who-is-alive-liveowner-and-livelist-in-the-render-queue-memory), the others in arrays of their own), by a scan of `Transform.active` over the slots of the types it wants, made again in the frame after one of them had a birth or a death (`typeListVersions`; `src/core/livingList.js`).

Decorations and bullets have compact lists, `[count, idx0, idx1, ...]`, so workers go through the ones that are alive or visible, in their own pool's width, `slotBytes` below: `Uint16` (2) while the pool holds at most 65535 slots (`decoration.maxDecorations`, `bullet.maxBullets`), `Uint32` (4) past that, up to 1048575. Each pool decides alone, from its own maximum, when the scene builds its buffers; its free list, the decoration spatial hash and attachment table, and the sway kernel's lists follow it.

| Buffer                         | Size                               | Writer                           | Reader                        |
| ------------------------------ | ---------------------------------- | -------------------------------- | ----------------------------- |
| `activeDecorationsData`        | `(1 + maxDecorations) * slotBytes` | `Decoration` + misc worker       | Pre_render                    |
| `visibleDecorationsData`       | `(1 + maxDecorations) * slotBytes` | Misc worker                      | Pre_render                    |
| `attachedDecorationCount`      | `totalEntityCount` bytes (`Uint8`)  | `addDecoration`, despawns        | Logic workers                 |
| `attachedDecorationIndices`    | `totalEntityCount * maxAttachedDecorationsPerEntity * slotBytes` | `addDecoration`, despawns | Logic workers |
| `activeBulletsData`            | `(1 + maxBullets) * slotBytes`     | Misc worker                      | Pre_render                    |

---

## 4. Collision + Impact Buffers

### Box2D contact events (a ring of batches)

Box2D writes its begin/end events into its own memory each step. The physics worker then **publishes** those records into a SharedArrayBuffer **contact ring**, five `Int32` words each: `(kind, a, b, genA, genB)`. A step's records are one batch: the ring's header says how far physics may be writing, then how many records are whole. Logic workers with `CollisionListener` drain it, each with its own cursor: they copy up to 64 records at a time and deliver them only if physics did not come round to them meanwhile. Contact hits and joint breaks each have a ring of the same kind (`src/util/eventRing.js`).

### `impactBuffer` -- Bullet/Projectile Impacts

| Property         | Value                                                                         |
| ---------------- | ----------------------------------------------------------------------------- |
| **Size**         | `16 + slots * 24` bytes; `slots` holds 8 frames of `bullet.maxImpactsPerFrame`, a power of two, 256 at least. By default a frame keeps a quarter of `bullet.maxBullets`, from 64 to 4 096: 2 048 bullets are 512 impacts a frame, 4 096 slots, ~98 KB |
| **Stride**       | 24 bytes (6 floats): `[targetId, damage, hitX, hitY, ownerId, shooterType + 256 * (the target's life & 0xffff)]`; an impact on a life that ended is skipped |
| **Layout**       | A ring (`src/util/impactRing.js`, on `src/util/eventRing.js` as physics' contacts, hits and broken joints): Int32 `[impacts published, slots, times a reader was lapped, impacts the misc worker may be writing]`, then the records |
| **Typed arrays** | `Int32Array` and `Float32Array` over the whole buffer: the records begin at word 4 |
| **Sync**         | A frame's impacts are one batch: the misc worker says how far it may write, writes them after the last ones, then says they are whole (Atomics, a fence a batch). Each logic worker reads from where it stopped, whatever the two frame rates: it copies 64 at a time into its own memory, checks that the misc worker cannot have come round to them meanwhile, and runs `onGotShot` from the copy, so each impact is heard whole and once. One further behind than 7 frames of the most loses the oldest, and warns |

| Writer          | Reader        |
| --------------- | ------------- |
| Misc worker     | Logic workers |

### Entity message inboxes (`Messages.inboxI32` / `inboxF64`) and `spawnGen`

One inbox per logic worker, made only when some entity type defines `onMessage` or `onTweenEnd`: what `Type.sendFast(numbers, i)` and the engine's own records (a tween's end) carry to the worker that runs `i`. `Type.send(data, i)` does not use it: it travels on `MessagePort`s (see WORKERS_ARCHITECTURE.md, Message Protocol).

| Property         | Value |
| ---------------- | ----- |
| **Size**         | 32-byte header + `units * 8` bytes. `units` = `logic.messageInboxNumbers` + 2 per 4 numbers, at least 1 032 (two 256-number records), rounded up to a power of two: 32 768 units (256 KB) for the default 16 384 |
| **Header**       | Int32 `[WRITE, READ, UNITS, OVERFLOW, NUMBERS, 3 spare]`: WRITE and READ count units and wrap past 2^31 (position = count & (units − 1)) |
| **Record**       | 2 header units, Int32 `[publish (numbers + 1, −1 for a skip record, 0 unwritten), target, spawn generation, kind]`, then the numbers as Float64, one unit each. A record never wraps: one that would cross the end leaves a skip record and starts at unit 0 |
| **Typed arrays** | `Int32Array` (header and record headers), `Float64Array` (numbers; unit 0 at Float64 index 4) |
| **Sync**         | Producers claim with `Atomics.compareExchange` on WRITE and publish with one `Atomics.store` of the publish word. The owning worker drains in order at the start of its frame: copies the numbers into its own `Float64Array` for that length, zeroes the record, stores READ, then delivers |

`spawnGen` (Uint16, one per entity) says the slot's state by its value mod 4: 0 free, 1 reserved (taken from its pool by the page, a custom worker or a logic worker, not set up yet), 2 live (set up, `Transform.active` written), 3 called off (despawned while reserved: the logic worker that was to set it up frees it instead). The thread that takes the index moves it to the next reserved value, the logic worker that sets it up to live just after `Transform.active`, and a despawn (or a spawn undone in `onSpawned`) to the next free value, so a value names one life of the slot. A sender stamps the target's value in the record (and in a `send` envelope), plus 0x10000 when the target is reserved. The receiving worker delivers a message whose target is active with the same stamp; one stamped reserved waits in the worker's own hold (a ring as large as the inbox for `sendFast`, a list for `send`) until its target is active, at most 60 of that worker's frames, and is dropped once the generation passed that life; any other is dropped.

| Writer                                | Reader                  |
| ------------------------------------- | ----------------------- |
| Page, logic workers (and their tween ends) | The owning logic worker |

---

## 5. Joint Buffers

### `jointData`

| Property   | Value |
| ---------- | ----- |
| **Size**   | `Joint.getBufferSize(maxJoints)` — type, localAnchors A/B, active, distance/revolute/prismatic/weld fields, dense active list, `revision` |
| **Pairs**  | Width 16: one packed `Uint32` per slot, `(entityA << 16) \| entityB`. Width 32: `entityA` and `entityB` as `Uint32`. Prismatic reuses revolute/weld columns (`axisAngle` in `linearHertz`, translation limits in `lowerAngle` / `upperAngle`, `maxMotorForce` in `maxMotorTorque`) |
| **Layout** | See `src/core/joint.js` `initializeArrays` |

### `jointFreeList` / `jointFreeListTop`

| Property        | Value                                                                              |
| --------------- | ----------------------------------------------------------------------------------- |
| **Free list**   | `maxJoints * 2` bytes (`Uint16Array`) -- per-slot next links (Treiber stack)  |
| **Top pointer** | 8 bytes (`Int32Array[2]`) -- `[0]` packed head (tag + index), `[1]` free count     |

| Writer                                           | Reader         |
| ------------------------------------------------ | -------------- |
| Logic workers (create), physics (resolve + free) | Logic, physics |

---

## 5b. ColliderFixture buffers

### `colliderFixtureData`

Global pool of extra convex shapes (`physics.maxFixturePoolSize`, not per body). Layout: `ColliderFixture.getBufferSize(maxFixturePoolSize, entityCount)` — active, entity, next, vertCount, verts/normals (stride 8), `head[entity]`, revision. In a scene with bullets (`bullet.maxBullets`) the pool, like the chain points' (`physics.maxChainPoints`), is a region of the engine block, where the bullet kernel reads the shapes it casts at; otherwise each has a buffer of its own.

### `colliderFixtureFreeList` / `colliderFixtureFreeListTop`

Same Treiber stack as joints.

| Writer | Reader |
| ------ | ------ |
| Logic (`replacePolygons` / `replacePolygonsFlat`) | Physics host, pixi fill, spatial / Ray / debug |

---

## 5c. MeshGeometry

### `meshGeomData`

Explicit visual mesh, one span per entity. Off unless `renderer.maxMeshVerts` > 0. Layout: `MeshGeometry.getBufferSize(maxMeshVerts, maxMeshIndices, entityCount)` — per entity `vertOffset` (`-1` = none), `vertCount`, `indexOffset` (`-1` = convex fan), `indexCount`, `hasUv`; arenas `vertexX/Y`, `uvU/V`, `indices`. `vertCount` and `indices` are `Uint16` while `maxMeshVerts` ≤ 65535 and `Uint32` past that (cap 1048576), chosen from `maxMeshVerts` when each worker binds the block; one `revision`. The free-span table sits in the same SAB behind a short lock so logic workers can allocate. Pixi only reads. The Box2D worker does not bind it.

| Writer | Reader |
| ------ | ------ |
| Logic / main (`setMesh`, `setVertices`, `setPlane`, `setRope`, `setPolygon`, despawn) | Pixi MESH pack |

---

## 6. Render Queues (Double-Buffered)

### Physics pose publish (`poseDataA` / `poseDataB` + `poseSync`)

Post-step display snapshot so pre_render / the misc worker's parent-follow never sample live HEAP mid-`world.step`. Same Atomics double-buffer idiom as the render queue.

| Buffer | Size | Layout |
|--------|------|--------|
| `poseDataA` / `poseDataB` | `N * 4 * 4` bytes each (`N = totalEntityCount`) | SoA `Float32`: `x[N]`, `y[N]`, `rotC[N]`, `rotS[N]` |
| `poseSync` | 8 bytes | `[readyFrame: Int32, consumedFrame: Int32]` |

**Protocol:**

1. Physics writes the slots that hold a body into buffer `poseFrame % 2`, then `Atomics.store(poseSync, 0, ++poseFrame)` (+ optional notify) — **skip this write** when `poseFrame > consumedFrame` so the in-use slot is not overwritten (FPS-beat rewind). Still run `world.step`.
2. Pre_render latches `(ready - 1) % 2` when `ready > 0`, then `Atomics.store(poseSync, 1, ready)` (consume)
3. The misc worker's parent-follow latches the same ready buffer **without** storing consumed (pre_render owns consume).
4. The lighting worker's walls' sweep latches the newest ready buffer without consuming and reads it without interpolation (`WallPoseLatch`). After the sweep it reads `readyFrame` again: two past the frame it latched, physics may have written over that buffer, and the sweep's rows are not published.

| Writer | Readers |
|--------|---------|
| Physics (after each step)          | Pre_render (consume), misc and the lighting worker (latch only) |

Allocated in `sceneSharedBuffers.js`; wired via `sceneWorkerBootstrap` `posePublish`.

### Main Render Queue (`renderQueueDataA` / `renderQueueDataB`)

Two identical buffers. Pre_render writes one while pixi reads the other.

**Size per buffer:** computed by `computeBufferSize(maxItems)` in `src/render/renderQueueLayout.js`

**Per-item layout (packed SoA across the buffer):**

| Field                        | Type    | Count                    |
| ---------------------------- | ------- | ------------------------ |
| `count`                      | Int32   | 1 (header)               |
| `x`, `y`                     | Float32 | max                      |
| `scaleX`, `scaleY`           | Float32 | max                      |
| `rotC`, `rotS`               | Float32 | max (cos/sin of the drawn rotation) |
| `z`                          | Float32 | max (height above the floor, px; drawn z × heightScaleY higher, sorted by the floor point) |
| `alpha`                      | Float32 | max                      |
| `tint`                       | Uint32  | max                      |
| `textureId`                  | Uint32  | max                      |
| `anchorX`, `anchorY`         | Float32 | max                      |
| `type`                       | Uint8   | max (+ 4-byte align pad) |
| `sortKey`                    | Float32 | max (painter key when the layer y-sorts) |
| `repeatX`, `repeatY`         | Uint16  | max (tile period in px; 0 = stretch) |
| `tileMode`                   | Uint8   | max (+ 4-byte align pad) |
| `tileOffsetU`, `tileOffsetV` | Uint16  | max (0..65535 = UV 0..1) |
| `tileMulX`, `tileMulY`       | Float32 | max                      |
| `shadowH`                    | Float32 | max (ShadowCaster height; 0 = casts nothing) |
| `shadowOffX`, `shadowOffY`   | Float32 | max (shadow anchor offsets) |

This layout is defined once, as the `FIELDS` array in `src/render/renderQueueLayout.js`, and used by Scene (allocation), preRenderWorker (write views), and pixiWorker (read views). That array is the source of truth; to add a field, edit it. Each queue also has an 88-byte camera sibling (`RENDER_QUEUE_CAMERA_BYTES`, `createRenderQueueCameraViews`): Float32 `[zoom, x, y, rotation]`, an Int32 `poseReady`, the Int32 latency stamp, the Uint32 animation clock, then from byte 32 the light pass's inputs, Float64 × 7 (`QUEUE_LIGHT`: `ZOOM`, `X`, `Y`, `ROTATION` (the camera the frame was built with, in doubles), `CANVAS_W`, `CANVAS_H`, `PIECES` (the piece roots' instances the frame's emit left to the GPU)).

| Writer            | Reader      |
| ----------------- | ----------- |
| Pre_render worker | Pixi worker; the lighting worker (the main queue's rows and light inputs, read in place from the newest published buffer) |

### Custom Layer Render Queues (per-layer `dataA` / `dataB`)

Each custom layer (defined in `config.layers`) gets its own double-buffered render queue with the **same SoA layout** as the main queue, sized to `config.layers[name].maxItems` (default 5000).

Entities are routed to a layer's queue when `SpriteRenderer.layerMask` includes that bit via `entity.setLayer('water')`. The preRenderWorker's `collectRenderable()` writes once per sprite-queue bit; `buildCustomLayerQueues()` Y-sorts and writes the layer's SAB.

| Writer            | Reader      |
| ----------------- | ----------- |
| Pre_render worker | Pixi worker |

### `renderQueueSync` -- Double-Buffer Coordination

| Property            | Value                                                                |
| ------------------- | -------------------------------------------------------------------- |
| **Size**            | 12 bytes (`RENDER_QUEUE_SYNC_BYTES`)                                 |
| **Layout**          | `[readyFrame: Int32, consumedFrame: Int32, begunFrame: Int32]` (`RENDER_QUEUE_SYNC_READY`, `_GIVEN_BACK`, `_BEGUN`) |
| **Synchronization** | `Atomics.store` / `Atomics.load` / `Atomics.wait` / `Atomics.notify` |

**Flow:**

1. Pre_render, at the start of its frame (`selectWriteBuffers`, before it writes any of the frame's buffers), stores the frame it begins in `begunFrame` (`renderQueueFrame + 1`).
2. Pre_render writes to buffer `renderQueueFrame % 2`, then `Atomics.store(sync, 0, renderQueueFrame)` + notify
3. Pixi reads `readyFrame`, consumes from `(readyFrame - 1) % 2`, stores `consumedFrame` + notify
4. Pre_render waits if it's more than 1 frame ahead of pixi
5. The lighting worker reads the newest published frame P from its buffer in place, without taking it (pre-render does not wait for it). Frame P + 2 writes P's buffer, so the worker checks `begunFrame` before and after its reads: once it is P + 2 or more, what it read may be torn, and it throws that pack or sweep away (`LightQueueSlots.torn`).

| Writer                                            | Reader |
| ------------------------------------------------- | ------ |
| Pre_render (`readyFrame`, `begunFrame`), pixi (`consumedFrame`) | Pre_render, pixi; the lighting worker (`readyFrame`, `begunFrame`) |

### GPU queue (A / B, in the render-queue memory)

The rows pre-render packs for the GPU: two buffers, written and read on the main queue's double buffer (`renderQueueSync`), as regions of the render-queue memory (the shared `WebAssembly.Memory` the emit and pack kernels run on; `layout.gpuAByte` / `layout.gpuBByte`). Layout: `src/render/gpuQueueLayout.js` (`createGpuQueueViews`, `computeGpuQueueBufferSize`), version `GPU_QUEUE_VERSION` 11.

| Region | Type | Holds |
| ------ | ---- | ----- |
| `header` | Int32 × 6 | `GPU_HDR_SPRITE`, `GPU_HDR_GLOW` (counts), `GPU_HDR_FLAGS` (`GPU_FLAG_*`), `GPU_HDR_VERSION`, and a keyed frame's update counts (`GPU_HDR_IXUP`, `GPU_HDR_IXUP_TEX`). Flag 4 is free, 8 and 64 reserved (the shadow flags up to version 9) |
| `spriteRows`, `spriteSlots` | Float32 | a keyed frame's instances: each one's queue row (a u32: row \| layer << 24), then each one's slot |
| `glow` | Float32 | the glows' queue rows (a u32 each) |
| `spriteGbuf` | Float32 | the G-buffer words (with a G-buffer, where the painter's zIndex bands keep them out of the slots' statics): 3 floats an instance, or with `GPU_FLAG_GBUF_BY_ROOT` (a frame that expanded piece roots) a drawn root's, the roots in draw order, which Pixi gives each of its instances |
| `spriteIxUpdates`, `spriteIxTexUpdates` | Uint32 | a keyed frame's statics updates and texture updates, a queue row's room |

| Writer            | Reader      |
| ----------------- | ----------- |
| Pre_render worker | Pixi worker |

### Light slots (`lightState`, `lightSlotA`, `lightSlotB`, in the render-queue memory)

The shadow rows: one pack of them per slot, two slots. There is no shadow queue of entities: a sprite casts a shadow when its main-queue row has `shadowH > 0` (`shadowOffX` / `shadowOffY` are its anchor offsets, from `ShadowCaster`), and the lighting worker packs those rows of the newest published queue into a slot as keyed caster rows (a row's type from the queue's `type` column, a sprite row's entity from its masked `key`). The regions exist when the scene has shadows (the stamp spec's `lightSlotBytes`, `computeLightSlotBytes` of the GPU queue's caps); they come after every other region of the memory, each on a cache line, with the lighting worker's own column tables and results for the pack kernel after them, and `layout.lightSlots` gives `{ stateByte, aByte, bByte, bytes, packTableByte, packTableSlots, packResultsByte }` (null without them). Layout: `src/render/lightSlots.js` (`createLightSlotViews`).

| Region | Size | Layout |
| ------ | ---- | ------ |
| `lightState` | 64 bytes | Int32 × 16. Word 0 is the state word: bit 0 the newest complete slot, bits 1 and 2 the reader's holds on slots 0 and 1, bit 3 the other slot written into since it was the newest (its rows are no pack's until the next publish), bits 4 and up the number of the last publish (0: nothing published; it wraps past 0 to 1). The other words are free |
| `lightPackTables` | `LIGHT_PACK_TABLE_SLOTS` (2) column tables | the lighting worker's column tables for the pack kernel, one for each queue buffer it reads (pre-render's sprite pack keeps `packTables`) |
| `lightPackResults` | 144 bytes | the lighting worker's pack results and parameters (pre-render's sprite pack keeps `packResults`) |
| `lightSlotA`, `lightSlotB` | `computeLightSlotBytes(caps)` each, whole cache lines | `header` (Int32 × 16: `LIGHT_HDR_SUN`, `LIGHT_HDR_STAMP`, `LIGHT_HDR_CASTER_WAYS`, `LIGHT_HDR_STAMP_LIGHTS` (counts), `LIGHT_HDR_FLAGS` (`LIGHT_FLAG_KEYED_CASTERS`, `LIGHT_FLAG_PIECE_CASTERS`), `LIGHT_HDR_FRAME` (the queue frame the rows were made from), `LIGHT_HDR_VERSION`), `camera` (Float64 × 4: zoom, x, y, rotation), then the rows under the names the GPU queue had for them: `sun` (the sun's keyed caster rows), `sunWaysFrame` and `sunWays` (the keyed scan's number and its casters' ways updates), `stamp` (the lamps' stamp rows), `stampLightIdx` (Uint16: each stamp row's light), `stampLightIds` and `stampLightFade` (the stamp lights' entities and fades) |

**Protocol:**

1. The lighting worker, in its frame, packs from the newest published queue frame P when `lighting.updateInterval`'s schedule says, or out of turn (Pixi's request word in the lighting controls, or a pack owed). It asks for the slot that is not the newest (`lightSlotToWrite`, which marks it written into, so Pixi does not take it for the pack it held); -1 (Pixi holds it): nothing is written, the pack is counted (`LIGHTING_STATS.PACKS_HELD`) and owed. Otherwise it packs into it, checks `renderQueueSync`'s begun word (P + 2 or more: pre-render began to write over P's buffer while the scan read it; the pack is thrown away, counted in `PACKS_DROPPED` and owed), writes the header (`writeLightSlotHeader`: `LIGHT_HDR_FRAME` = P, the camera P was built with) and then publishes it (`lightSlotPublish`, a compare-exchange on the state word). A frame the schedule skips, or whose keyed caster scan declined, publishes nothing: the newest slot keeps the last pack. With shadows off it publishes an empty pack (counts 0).
2. Pixi, on a frame that draws the maps, takes a slot whose `LIGHT_HDR_FRAME` is no newer than the queue frame it draws and holds it: the newest (`lightSlotAcquire`), or the one before it when the newest is too new (`lightSlotAcquireBefore`; none once the lighting worker wrote into it). It does so before it takes the queue, or after the sprites when no slot served then, and gives the slot back (`lightSlotRelease`) as soon as the maps are drawn, also when the frame throws; it never holds a slot across frames. Before the first publish it reads an empty slot. `RENDERER_STATS.LIGHT_ROWS_AGE` is the queue frame it draws minus the slot's `LIGHT_HDR_FRAME` (0 in lockstep, 2 running free).

| Writer            | Reader      |
| ----------------- | ----------- |
| Lighting worker (the slots, the publish); Pixi worker (its hold bits) | Pixi worker |

### `entityTextureData`

| Property   | Value                                                    |
| ---------- | -------------------------------------------------------- |
| **Size**   | `totalEntityCount * 2` bytes                             |
| **Layout** | 1 `Uint16` per entity -- last computed global texture ID |

| Writer            | Reader      |
| ----------------- | ----------- |
| Pre_render worker | Pixi worker |

### The logic capture (`logicPoseHeader`, `logicPoseA` … `logicPoseC`, in the render-queue memory)

A copy of each logic frame for pre-render to draw: the last logic worker to end a frame copies Transform's `x`,
`y`, `rotC`, `rotS`, `z` (float32), `life` (int32) and `active` (uint8) into the next of three slots, and the
camera's words and the frame's simulation clock into the header; pre-render holds one slot (the frame of the refresh
before) and points Transform's columns at it while it builds its frame. Each slot keeps the count of lives ended
(`LINK_LIVES_ENDED`, a link word `Transform.endLife` moves) as its copy began: `life` is copied again only when that
count moved since the slot's last copy, and pre-render looks for entities gone since the frame it holds only then. Only
in a scene with the collect's regions (the slots sit beside Transform, where the collect kernel reads them). Layout and
protocol: `src/util/logicCapture.js`.

| Property   | Value |
| ---------- | ----- |
| **Size**   | header `CAPTURE_HEADER_BYTES` (272 bytes: `READY`, `HELD`, a frame time and a count of lives ended per slot, then each slot's 17 camera floats and its clock); each slot `captureSlotBytes(entities)`, about 25 bytes an entity, 21 of them copied a frame while nobody dies |
| **Writer** | the last logic worker to finish a frame's ticks; never the slot pre-render holds |
| **Reader** | pre-render, and the collect kernel through Transform's columns |

### The child walk (`childWalk`, in the render-queue memory)

The list logic walks to place every `transform.parent` child where its parent is: the children in depth order,
each entry's kind (body-less, kinematic, another body), the cos and sin of its `localRotation` and the angle they are
of, a byte per entity for the orphans queued since the list was built, and the walk kernel's column table
(the walk runs in WebAssembly). A header holds the link version the list was built from and its counts, so the logic workers
share one list: one composes at a time (the last to finish a frame's ticks), and one that did not build the list takes
it. Only in a scene with the collect's regions; elsewhere each logic worker keeps its own list in JavaScript arrays and
walks it in JavaScript. Layout: `src/core/childWalkLayout.js`.

| Property   | Value |
| ---------- | ----- |
| **Size**   | `childWalkBytes(entities)`: a 16-byte header, the table (88 bytes), then 18 bytes an entity |
| **Writer** | the logic worker composing the trees (`childLinks.js` rebuild and walk, `childComposeClient.js`) |
| **Reader** | the same; no other worker |

### Who is alive (`liveOwner` and `liveList`, in the render-queue memory)

The lists of the living that a thread makes again in the frame after a birth or a death, for the threads that do it every
frame: each logic worker, each spatial worker and pre-render. `liveList` holds the table of the scan's kernel
(`wasm/liveList.c`: 16 slots a step), written once, and a slice for each of those threads, a line apart, with room for a
list of each entity type, `[count, id, id, ...]` (with several logic workers, for two: of a worker's own entities and of
everyone's; a list that finds no room left is an array of its own). `liveOwner` is the column of `liveOwnerData` (below), here because the
kernel reads it, as it reads `Transform.active`. Only in a scene with the collect's regions; elsewhere, and in the threads
that seldom make a list, the lists are arrays of their own and the scan is JavaScript (`src/util/liveList.js`). Layout:
`src/core/liveListLayout.js`.

| Property   | Value |
| ---------- | ----- |
| **Size**   | `liveOwner`: a byte an entity with two or more logic workers, else none. `liveList`: `liveListBytes(spec)`, the table (2 KB), then for each of the threads the bytes of every entity's id and 128 a type, twice with several logic workers |
| **Writer** | `liveOwner`: whoever spawns or despawns the entity. `liveList`: each thread its own slice |
| **Reader** | `liveOwner`: the logic workers. `liveList`: the thread that wrote the slice |

### The lighting worker's regions

The kernels the lighting worker runs (the pack kernel's caster scan, the shadow stamp, and with `lighting.walls` the visibility gather and sweep) write only these regions, and it is their one writer; no other thread reads them. The memory maps name it as their owner (`src/util/renderQueueMemory.js`, `src/util/wasmMemoryMap.js`).

| Region | Where | Holds |
| ------ | ----- | ----- |
| `keyedSun` | render-queue memory | the keyed caster scan's sun frames: its light table and the direction tables' pool |
| `casterWays` | render-queue memory | the keyed caster scan's block: each caster's record by entity and the frame it moved in (the moved ones go into the light slot's `sunWays`, from which Pixi keeps its own table) |
| `stampTmpIdx` … `stampScanBounds`, `stampLights`, `stampTable` | render-queue memory | the lamps' shadow stamp's scratch and its light table |
| `lightPackTables`, `lightPackResults` | render-queue memory | its column tables and results for the pack kernel (above) |
| `visibility`, `gatherTable`, `gatherResults`, `gatherEvents` | the engine block beside the walls' columns (a scene with physics), else a memory of their own | with `lighting.walls`: the sweep's memory (`visibilityMemory.js`: the gather's output, the polygon, the polar bins, the seen stamps, the scratch) and the gather kernel's table, results and event records |

There is no shared list of the lights in view: Pixi makes its own each frame from the camera it draws with, and the lighting worker its own for the walls' sweep from the queue frame's camera (`src/render/visibleLights.js`).

### Walls' rows (`visibilityPolygons.rowsA`, `rowsB`)

With `lighting.walls`: two SharedArrayBuffers of `wallRowsLayout(maxLights, maxPolygonVertices).bytes` each (`src/render/visibility/lampWallRow.js`). The lighting worker sweeps into the buffer that does not hold the newest rows and stores the sweep's number last; Pixi reads the buffer with the larger number (`newestWallRows`).

| Part | Layout |
| ---- | ------ |
| header | Int32 × `headerInts`: the rows written, each row's lamp (its entity), at `signatureAt` the frame's signature (two words), at `serialAt` the sweep's number |
| rows | Float32 from `rowsByte`: `lights` rows of `rowFloats` (a lamp's visibility polygon and the walls on it) |
| seen list | Int32 × `seenInts` from `seenByte`: the lamps the sweep looked at (`[count, entity...]`; a lamp seen with no row has no wall in its reach or casts no shadow). Pixi holds a lamp in view that the newest sweep did not look at dark (`PixiLighting.holdUnsweptLamps`) |

A sweep whose pose physics rewrote while it ran (the published pose two past the one it latched) does not store its number: the newest rows stay, and the worker sweeps again at its next frame.

| Writer            | Reader      |
| ----------------- | ----------- |
| Lighting worker | Pixi worker |

---

## 7. Layer System SABs

The layer system (`src/core/layer.js`) stores all layer configuration and shader uniforms in SharedArrayBuffers so any worker can read them without postMessage.

### Layer Config SAB

One SAB, allocated during `Layer.initializeFromConfig()`. Holds properties for up to `MAX_LAYERS` (16) layers. Most fields are written once at init and read-only after that; `alpha` and `alphaDirty` are the exception (mutable from any worker).

**Size:** ~336 bytes at MAX_LAYERS=16

**Layout (packed, with alignment pads):**

| Field                | Type    | Count      | Description                                 |
| -------------------- | ------- | ---------- | ------------------------------------------- |
| `zIndex`             | Float32 | MAX_LAYERS | Display order (lower = further back)        |
| `blendModeId`        | Uint8   | MAX_LAYERS | 0=normal, 1=add, 2=multiply, 3=screen       |
| `hasShader`          | Uint8   | MAX_LAYERS | 1 if layer has a custom fragment shader     |
| `ySort`           | Uint8   | MAX_LAYERS | 1 if Y-sort is enabled for this layer       |
| _(4-byte align pad)_ |         |            |                                             |
| `resolution`         | Float32 | MAX_LAYERS | RT resolution multiplier (default 1.0)      |
| `alpha`              | Float32 | MAX_LAYERS | Layer opacity 0..1 (**mutable** after init) |
| `alphaDirty`         | Int32   | MAX_LAYERS | Atomics dirty flag for alpha changes        |
| `containerBlendId`   | Uint8   | MAX_LAYERS | Blend mode for the ParticleContainer pass   |
| `available`          | Uint8   | MAX_LAYERS | 1 if the slot is occupied                   |
| `hasRenderQueue`     | Uint8   | MAX_LAYERS | 1 if this layer has its own render queue    |

| Writer                                                                     | Reader                                                                        |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Main thread (`Layer.initializeFromConfig`); any thread (`layer.alpha = v`) | All workers (`Layer.initializeFromBuffers`); pixi worker (polls `alphaDirty`) |

**Alpha cross-worker protocol:**

1. Any thread sets `layer.alpha = 0.5` → writes Float32 + `Atomics.store(alphaDirty, id, 1)`
2. Pixi worker checks `Atomics.load(alphaDirty, id)` each frame. If dirty, reads alpha and applies to display object
3. Pixi clears the flag: `Atomics.store(alphaDirty, id, 0)`

### Per-Layer Uniform SABs (one per layer id)

Only allocated for custom layers that have a `shader` with `uniforms`. One SAB per shader layer.

**Layout:**

| Section          | Type    | Size                                    | Description                                                |
| ---------------- | ------- | --------------------------------------- | ---------------------------------------------------------- |
| Uniform data     | Float32 | `floatCount` (sum of all uniform sizes) | `vec2` = 2 floats, `vec3` = 3, `vec4` = 4, `f32`/`i32` = 1 |
| _(4-byte align)_ |         |                                         |                                                            |
| Dirty flag       | Int32   | 1                                       | Set to 1 via `Atomics.store` on any `setUniform()` call    |

**Cross-worker protocol:**

1. Any thread calls `layer.setUniform('uThreshold', 0.4)` → writes Float32 data + `Atomics.store(dirty, 0, 1)`
2. Pixi worker checks `Atomics.load(dirty, 0)` each frame. If dirty, reads new values and uploads to GPU shader
3. Pixi clears the flag after reading: `Atomics.store(dirty, 0, 0)`

| Writer                      | Reader                              |
| --------------------------- | ----------------------------------- |
| Any thread (`setUniform()`) | Pixi worker (shader uniform upload) |

### `renderQueueLayout.js` (shared layout definition)

Not a SAB itself, but the single source of truth for all render queue memory layouts. Imported by Scene (allocation), preRenderWorker (write views), and pixiWorker (read views).

**Exports:**

| Function                      | Purpose                                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `computeBufferSize(maxItems)` | Returns total byte count for a render queue SAB                                                                                   |
| `createViews(sab, maxItems)`  | Returns `{ count, x, y, scaleX, scaleY, rotation, alpha, tint, textureId, anchorX, anchorY, type, entityIndex }` TypedArray views |

To add a new per-sprite field, add an entry to the `FIELDS` array in this file. All consumers update automatically.

---

## 7b. TileMap SABs

The TileMap system (`src/core/tileMap.js`) stores all tile data in SharedArrayBuffers so any worker can query tile GIDs without postMessage.

### Per-Tilemap SAB (one per tilemap id)

One SAB per tilemap, allocated during `TileMap.initializeFromLoaded()`. All tile layers for that tilemap are packed contiguously.

**Size:** `numLayers * mapWidth * mapHeight * 4` bytes

**Layout:**

| Section      | Type  | Count                  | Description                                        |
| ------------ | ----- | ---------------------- | -------------------------------------------------- |
| Layer 0 data | Int32 | `mapWidth * mapHeight` | Raw Tiled GIDs (includes flip flags in top 3 bits) |
| Layer 1 data | Int32 | `mapWidth * mapHeight` | ...                                                |
| Layer N data | Int32 | `mapWidth * mapHeight` | ...                                                |

Each `TileMapLayer.data` is an `Int32Array` view into its region. `Int32` (not `Uint32`) because Tiled GIDs with flip flags set use the sign bit.

Written once at init by copying from the Tiled JSON `layer.data` arrays. All fields are read-only after that. No Atomics needed.

**Example:** 100x100 map, 3 layers = `100 * 100 * 3 * 4` = 120,000 bytes (117 KB).

| Writer                                                           | Reader                                        |
| ---------------------------------------------------------------- | --------------------------------------------- |
| Main thread (`TileMap.initializeFromLoaded`, once at scene load) | All workers (`TileMap.initializeFromBuffers`) |

---

## 8. Navigation Buffers

### `navigationData`

All navigation state lives in one SAB. Size comes from `NavGrid.calculateSABSize()`.

**Layout:**

| Section             | Size                                            | Contents                                                                                                     |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Header**          | 32 bytes (8 × Uint32, `cellSize` a Float32)    | `version`, `gridWidth`, `gridHeight`, `cellSize`, `totalCells`, `maxFlowfields`, `maxPaths`, `maxPathLength` |
| **Walkability**     | `totalCells` bytes                              | 1 byte/cell (0 = blocked, 1+ = walkable)                                                                     |
| **Flowfield slots** | `maxFlowfields * (12 + ceil(totalCells*2/4)*4)` | Per slot: `[targetCell, lastUsedFrame, status]` header + 2 bytes/cell direction data (4-byte aligned)        |
| **Path slots**      | `maxPaths * (20 + maxPathLength*4)`             | Per slot: `[fromCell, toCell, lastUsedFrame, length, status]` header + `Uint32` cell indices                 |

**Typed arrays:** `Uint32Array` (header, path indices), `Uint8Array` (walkability), plus cached full-SAB `Uint32Array`/`Int8Array` views for zero-allocation hot-path access. Both slot kinds are **interleaved** (header + data per slot); all accessors use the slot stride, never the bare header size.

**Eviction:** LRU by `lastUsedFrame`, which stores `NavGrid.lruNow()` (wall-clock seconds — the only clock consistent across workers). Readers refresh it on every cache hit (compare-first store, so the shared cache line is dirtied at most once per second per slot).

**Publication:** slot `status` is written with `Atomics.store` after the data writes and read with `Atomics.load`, so a reader that sees `READY` is guaranteed to see the full flowfield/path data. On rebuild, `NavGrid.invalidate()` runs **before** walkability is rewritten so stale flowfields can never be sampled against the new grid.

| Writer                                                                | Reader                                                              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Misc worker (computes flowfields, A\* paths, walkability updates)     | Logic workers (via `NavGrid.requestVector`, `getNextAStarPosition`); they also write the `lastUsedFrame` LRU hint on read hits |

---

## 9. Decal Stamp Ring

Persistent decals (blood, scorch marks, etc.) live on the GPU, in pages of tiles that only the Pixi worker holds. No SharedArrayBuffer carries their pixels. What crosses threads is the queue of `Decal.stamp` calls, one ring shared by every thread (`config.particle.decals` on):

### `decalStampRing`

| Property       | Value                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Header**     | 4 `Int32`: the write count, the read count, the capacity (65 536, a power of two), the dropped count               |
| **Record**     | 11 `Int32` words (44 bytes): a sequence word, then the texture id, tint, blend mode and the floats of one stamp: its centre, scale, alpha and the turn's cosine and sine |
| **Typed array** | `Int32Array` over the SharedArrayBuffer; the floats are written as their bits                                      |

| Writer                                                                         | Reader                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------- |
| Any thread that calls `Decal.stamp` (page, logic workers, physics, misc worker), each claiming a slot with a compare-and-swap on the write count | Pixi worker (drains it each frame, draws the stamps into the pages) |

A full ring drops the stamp and counts it (`DECAL_STAMPS_DROPPED`). A `stayOnTheFloor` particle is not in this ring: the renderer finds where it lands from the particle layer's own ring, on the GPU. The scene's tile grid (`tilesX`, `tilesY`, `totalTiles`, the tile size and its pixels, the resolution and `particle.decalsMaxMegabytes`) reaches the Pixi worker in its init data.

---

## 9b. Particle Layers

Each layer that holds particles (the entities' layer when `particle.maxParticlesPerThread` is above 0, and every `LAYER_KIND.PARTICLES` layer) has one SharedArrayBuffer with a ring for each thread that can emit: the page and each logic worker. A thread writes only its own ring, so there are no locks. A particle has no memory of its own: an emit writes one row, and the renderer's vertex shader works each particle out from that row, its index in the emit and its age. Layout: `src/util/gpuParticleLayout.js`; what an emit writes: `docs/guide/PARTICLES.md`.

| Region of a ring | Size                           | Content                                                                                                                   |
| ---------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Header           | 64 bytes                       | Counters (`Int32`): particles ever emitted, emits ever written, times live particles were lost, the epoch's generation; the epoch (`Float64`, sim ms) births are counted from |
| Recipes          | `callRows * 144` bytes         | One row per emit: the ranges its particles are drawn from, the tween ends, the eases, the frames, the floor's rules, a seed, the birth |
| Calls            | `callRows * 32` bytes          | One row per emit, for the CPU: its first particle, its count, when the last of them is gone, the box they stay inside        |

- **Counts are absolute** (`uint32`, wrapping); a particle's slot is its count `& (capacity - 1)`, so a ring's capacity is a power of two: the next one at or above the layer's `maxParticlesPerThread`, at least 64.
- **Rows:** `callRows` is the capacity up to 8 192 and half of it above, never more than 131 072. An emit takes one row, and one more for each 4 096 particles.
- **Order:** the writer fills a row, then publishes the count with `Atomics.store`, so a reader never sees half an emit.

| Writer                                                        | Reader                                                |
| ------------------------------------------------------------- | ----------------------------------------------------- |
| The thread that owns the ring (page, logic worker) | Pixi worker (draws and stamps the landings) |

---

## 10. Entity + Decoration + Bullet Free Lists

O(1) lock-free pool allocation via a Treiber stack with an ABA tag (`src/util/atomicFreeList.js`). Every pooled type gets the same pattern:

| Buffer        | Size                 | Typed Array     | Purpose                                                                                  |
| ------------- | -------------------- | --------------- | ----------------------------------------------------------------------------------------- |
| `freeList`    | `poolSize * 2` bytes | `Uint16Array`   | Per-slot next links, value = `localIndex + 1`, `0` = end of chain                        |
| `freeListTop` | 8 bytes              | `Int32Array[2]` | `[0]` packed head: `(tag << 16) \| (localIndex + 1)`, CAS-updated; `[1]` free count (stats) |

A decoration or bullet pool past 65535 slots (up to 1048575) takes the FL4 stack instead, like entity pools at `entityIdWidth` 32: `Uint32Array` links (`poolSize * 4` bytes) and a 16-byte `Int32Array[4]` head, `[0]` = `(tag << 20) | (localIndex + 1)` with a 12-bit tag, `[2]` the free count. `SharedAtomicPool.initializeFreeList` binds the pool's stack once, from its maximum.

An entity type's pool is shared out among the logic workers, a stretch of slots each (`src/core/entityPool.js`). With several, each stretch has a stack of its own on the same links: `freeListTop` holds a head a worker, a cache line (64 bytes) apart. Any thread takes from any and gives back to any; a spawn takes from the stretch with the fewest alive, or from its pin's.

Pops and pushes retry a `compareExchange` on the packed head; the 16-bit tag is bumped on every successful operation, which defeats ABA. The previous counter+array design raced (a pop's payload read vs. a concurrent push's payload write on the same slot), so indices could be handed out twice. Entity pool links store LOCAL slot indices; pops translate to global indices via the pool's `startIndex`.

**Applied to:**

| Pool                    | Free List Writer                                        | Free List Reader |
| ----------------------- | ------------------------------------------------------- | ---------------- |
| **Entities** (per type) | Logic workers (spawn/despawn)                           | Logic workers    |
| **Decorations**         | Logic workers (spawn), misc worker                      | Logic, misc      |
| **Bullets**             | Logic workers (spawn), misc worker (impact despawn)     | Logic, misc      |
| **Joints**         | Logic workers (create), physics worker (sync)           | Logic, physics   |

---

## 11. Stats Buffers

Every worker family writes its own stats SAB. Main thread reads them for DebugUI. Main itself does not use a stats SAB: `Scene.mainStepMs` / `Scene.mainFPS` feed the Performance tab. The audio worklet writes `processMs` into a tiny SAB of its own.

Performance rows (aligned columns **Step · Fps · Msg · Details**): Main → Logic → Physics → PreRender → Lighting (a scene with the lighting worker) → Render → Spatial → Particles → Audio.

All use a strided `Float32Array` layout. The stride is per schema (`STRIDE_FLOATS` in `src/util/workersUtils.js`): renderer 56, misc 15, physics 51, spatial 17, logic 18, pre-render 19, lighting 12 floats per worker slot.

Every worker exposes **`STEP_MS`** (wall ms for that frame’s work) and **`FPS`**. DebugUI Performance tab shows **Step**, then **FPS**, then worker-specific fields. With capped FPS (~60), Step is the load signal. Every worker also writes `WAIT_MS` (wall ms blocked on a sibling inside the step; always 0 on the renderer) and `IDLE_MS` (wall ms between the end of the previous frame and the start of this one, not part of `STEP_MS`).

| Buffer            | Slots                    | Fields                                                                                                                                              |
| ----------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rendererStats`   | 1                        | FPS, …, MSG_MS, **STEP_MS**; DRAW_CALLS, VISIBLE_*, SPRITES_CREATED, ACTIVE_DECORATIONS; LIGHT_ROWS_AGE (the queue frame drawn minus the light slot's), MAPS_LATE (light frames drawn out of turn) |
| `miscStats`       | 1                        | FPS, FLASHES_UPDATED, MSG_MS, **STEP_MS**, WAIT_MS; active bullets & decorations, ACTIVE/TOTAL entities, navigation counts |
| `physicsStats`    | 1                        | FPS, **STEP_MS**, MSG_MS, BODY_COUNT, JOINT_COUNT, CONTACT_*, SENSOR_*, WEED_JOINTS, subphase timings, HEAP_*, QUERY_WAKE_MS |
| `spatialStats`    | N (1 per spatial worker) | FPS, …, MSG_MS, NEIGHBORS_REUSED, **STEP_MS**; NEIGHBOR_CHECKS, GRID_CELLS_CHECKED, ENTITIES_PROCESSED, REBUILD_MS, NEIGHBOR_MS                    |
| `logicStats`      | N (1 per logic worker)   | FPS, ENTITIES_PROCESSED, SYSTEMS_EXECUTED, MSG_MS, **STEP_MS**; PAIR_COUNT (all tracked pairs, the same on every worker), PAIR_OWN (this worker's)        |
| `preRenderStats`  | 1                        | FPS, …, MSG_MS, SKIPPED_FRAMES, **STEP_MS**; VISIBLE_*, SHADOWS_UPDATED, RENDER_QUEUE_SIZE                                                          |
| `lightingStats`   | 0..1 (`null` without the lighting worker) | FPS, **STEP_MS**, WAIT_MS, IDLE_MS, MSG_MS; SHADOW_Q_MS (the shadows' pack), STAMP_LIGHTS_MS (inside it), VISIBILITY_MS (the walls' sweep); PACKS_DROPPED, PACKS_HELD, PACKS_FORCED, SWEEPS_DROPPED (counts since the scene started) |
| `frameRateData`   | `maxWorkers`             | 1 `Float32` per worker (aggregate FPS)                                                                                                              |

| Writer                          | Reader                |
| ------------------------------- | --------------------- |
| Each worker writes its own slot | Main thread (DebugUI) |

---

### `frameClock` -- Frame-Phase Timing

`IDLE_MS` says how long a worker waited, not whether the workers ran on the same vsync or took turns. `frameClock` is a separate SAB for that: absolute start/end times of each worker's step. Absolute milliseconds (`performance.timeOrigin + performance.now()`) do not fit the Float32 stats buffers, so they are not a stats slot. `performance.now()` alone is not comparable across workers; the absolute value is. Layout (little-endian) is defined in `src/util/frameClock.js`.

| Constant       | Value | Meaning                                                   |
| -------------- | ----- | --------------------------------------------------------- |
| `HEADER_BYTES` | 32    | Header size                                               |
| `SLOT_BYTES`   | 32    | One slot per worker                                       |
| `SLOT_COUNT`   | 30    | 5 fixed + `MAX_LOGIC` (8) + `MAX_SPATIAL` (8) + `MAX_CUSTOM` (8) + the lighting worker (1) |
| total          | 992   | `FRAME_CLOCK_BYTES` = 32 + 30 x 32                        |

**Header (32 bytes)**

| Offset | Type  | Field    | Meaning                                                                        |
| ------ | ----- | -------- | ------------------------------------------------------------------------------ |
| 0      | f64   | `frameT0` | Absolute ms of the main thread's last animation-frame publish                  |
| 16     | i32   | `seq`     | Seqlock: even = `frameT0` and `gen` are stable, odd = main is writing          |
| 20     | i32   | `gen`     | Increments once per main-thread animation frame, from 1                        |

**Slot (32 bytes, at `HEADER_BYTES + slot * SLOT_BYTES`)**

| Offset | Type | Field      | Meaning                                                                    |
| ------ | ---- | ---------- | -------------------------------------------------------------------------- |
| 0      | f64  | `startAbs` | Absolute ms the step started                                               |
| 8      | f64  | `endAbs`   | Absolute ms the step ended                                                 |
| 16     | i32  | `gen`      | Main-thread `gen` the worker observed when it stamped                      |
| 20     | i32  | `seq`      | Per-slot seqlock: even = the fields above are a finished step              |

`frameClockSlot(kind, index?)` gives the slot: `main` 0, `physics` 1, `renderer` 2, `misc` 3, `preRender` 4, `logic` i = 5 + i, `spatial` i = 13 + i, `custom` i = 21 + i, `lighting` 29 (the last, so no other slot moved when it came). It returns `-1` for an unknown kind or an index of 8 or more (such a worker is not stamped).

| Writer                                                                                                                      | Reader                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Main thread: `publishFrame` once per animation frame (header), `stampStep` for slot 0. Each worker: `stampStep` on its own slot after its step (`AbstractWorker`; the physics host has its own copy of `stampStep`) | Main thread: `readPhaseSample` at the start of each animation frame, before it publishes the new frame |

One writer per slot, so slots need no cross-writer lock. Readers use `readFrame` / `readSlot`, which retry a few times on an odd `seq` and return `null` for a slot that never settles. `stampStep` ignores a call with a bad slot, a non-positive start, or an end before the start. `readPhaseSample` returns `{ mainGen, mainT0, slots }` with one `{ name, gen, start, end }` row per slot that has stamped. The engine's benchmark tools read it; nothing in a normal game does.

---

## 12. Queries

A query has no buffer of its own. Each thread finds the types that have the asked components once, and lists their living entities for itself (section 3), a list per combination.

---

## 13. Audio Mixer SAB (SoundManager ↔ AudioWorklet)

Workers and the main thread write play commands into a slot array backed by a `SharedArrayBuffer`. The `AudioMixerProcessor` worklet reads the same SAB every `process()` call (~128 samples / ~2.9 ms at 44.1 kHz) and mixes all active sounds into stereo output. The slot state change is a `compareExchange`. A scene with channels also locks that channel's voice list before the claim.

### SAB Layout

**Header and slots:** `(HEADER_SIZE + maxSlots × SLOT_SIZE) × 4` bytes. Default `audio.maxSlots = 128` → **5,136 bytes**. The listener (ear) words and each slot's voice block (position, radius, followed entity) come after the slots, in the same buffer. `SoundManager.initializeAudioWorklet`'s own default argument is 64; `Scene` passes the config default, which is 128.

#### Header (4 × Int32/Float32, 16 bytes)

| Offset | Field          | Type    | Description                                                       |
| -----: | -------------- | ------- | ----------------------------------------------------------------- |
|      0 | `maxSlots`     | Int32   | Number of sound slots                                             |
|      1 | `droppedCount` | Int32   | Incremented when all slots are full and a play request is dropped |
|      2 | `mixGain`      | Float32 | Per-sound mix multiplier (0..1, default 0.5)                      |
|      3 | `masterVolume` | Float32 | Global output multiplier (0..1, default 1.0)                      |

#### Per-Slot Layout (10 words, 40 bytes)

| Offset | Field     | Type    | Description                                           |
| -----: | --------- | ------- | ----------------------------------------------------- |
|     +0 | `state`   | Int32   | `0` = free, `1` = playing, `2` = claiming (transient) |
|     +1 | `audioId` | Int32   | Index into the loaded sound asset map                 |
|     +2 | `pitch`   | Float32 | Playback rate (0.25..4, default 1)                    |
|     +3 | `pan`     | Float32 | Stereo pan (-1 left .. +1 right)                      |
|     +4 | `volume`  | Float32 | Per-slot volume (0..1)                                |
|     +5 | `loop`    | Int32   | `0` = one-shot, `1` = loop                            |
|     +6 | (unused)  |         |                                                       |
|     +7 | `channel` | Int32   | Channel in bits 0..7, that channel's voice-list index in bits 8..23 |
| +8, +9 | `cursor`  | Float64 | Fractional sample position: the play writes its start, then the worklet. A double, so a long sound at any pitch keeps its place to the sample. |

#### Slot Claiming Protocol

The slot itself is claimed with `Atomics.compareExchange`:

1. On a named channel, the writer takes that channel's lock, then looks at the channel's own voice list (not every slot in the mixer).
2. `Atomics.compareExchange` moves a free slot from state `0` to `2` (claiming). A louder play on a full channel can take the quietest voice on that same channel.
3. Write `audioId`, `pitch`, `pan`, `volume`, `loop`, zero `cursor`, and pack the channel into word `+7`.
4. `Atomics.store` moves the slot to state `1` (playing). The channel lock is released.
5. If no slot is claimed, `Atomics.add` bumps `droppedCount` and the call returns `-1`.

Any thread (logic workers, main thread) can call `SoundManager.play` without `postMessage`. The worklet never takes the channel lock. Up to 8 channels live on a second SAB (`SoundManager.getChannelSAB`): volume, pan, mute, compressor, and the voice list. Default config is one channel, `main`.

#### Worklet-Side Read

The `AudioMixerProcessor.process()` runs on the audio render thread:

1. Iterates slots (up to the voice cap), skips any with `state !== 1`, and with channels keeps only the loudest voices per channel; the rest only advance their cursor
2. Reads PCM from pre-loaded asset buffers, applying linear interpolation for pitch
3. Equal-power pan: `gL = cos((pan+1) × π/4) × vol × mixGain`, `gR = sin(…)`
4. Advances `cursor` by `pitch` per output frame, writes it back to SAB
5. On end-of-buffer: loops (resets cursor) or frees slot (`state = 0`)
6. Applies per-channel gain and compressor, the master compressor, then `masterVolume`, and hard clips at ±1

| Writer                                                            | Reader                                       |
| ----------------------------------------------------------------- | -------------------------------------------- |
| Any thread (logic workers, main thread) via `SoundManager.play()` | `AudioMixerProcessor` worklet (audio thread) |

#### PCM Asset Transfer

Audio assets are **not** in the SAB. They are decoded on the main thread and sent to the worklet via `postMessage`:

| Message  | Direction      | Payload                                    |
| -------- | -------------- | ------------------------------------------ |
| `init`   | Main → Worklet | `{ sab, maxSlots, processMsSab, levelsSab, channelSab, channelCount, maxVoices, voiceCap }`                        |
| `load`   | Main → Worklet | `{ id, channels: Float32Array[], length }` |
| `unload` | Main → Worklet | `{ id }`                                   |
| `channels` | Main → Worklet | `{ channelCount, maxVoices, voiceCap }`  |

The worklet stores assets in a `Map<id, { ch, len, nCh }>`. Only slot state travels through the SAB; decoded PCM stays local to the worklet.

---

## 14. Input / Camera / Debug / Misc

| Buffer             | Size                        | Layout                                                                                 | Writer                    | Reader                    |
| ------------------ | --------------------------- | -------------------------------------------------------------------------------------- | ------------------------- | ------------------------- |
| `inputData`        | `inputBufferSize * 8` bytes | `[heldState[keyCount], pressCount[keyCount]]` as `Int32`                               | Main thread               | Main thread + all workers |
| `mouseData`        | 144 bytes (36 × Float32)    | Header `[isPresent, wheel, btn1, btn2, press1, rel1, press2, rel2]` (`wheel`: the sum of every turn the page's frames published; each thread reads what it grew since its last frame), then 4 × `[down, x, y, press, release, canvasX, canvasY]` (`Mouse.STRIDE` 7; x/y world through the drawn `renderQueueCamera`, canvasX/Y pixels). Slot 0 is the cursor or the first finger. | Main thread               | All workers               |
| `gamepadData`      | 624 bytes (4 × 39 × Float32)| Per pad: `[connected, axes[4], buttons[17], pressCounts[17]]`                          | Main thread (poll)        | All workers               |
| `clockData`        | 4 bytes (1 × Float32)       | `[timeScale]`. `1` real time, `0` hitstop. Sim dt only; wall `STEP_MS` / FPS do not read it. | Any realm via `Time.scale` | Workers, physics host, main |
| `tweenData`        | `config.tween.maxTweens` (default 128) slots | Paint / kinematic xy / zoom. Each logic worker ticks its own block of slots (one writer per slot); that is not necessarily the worker that ticks the entity, so do not tween a field the entity's tick also writes. Slot state 0 free, 2 claiming, 1 live. Dynamic body xy is refused. 0 skips the buffer. | Any logic worker `Tween.to` | Every logic worker (its block) |
| `cameraData`       | 104 bytes (24 × Float32 + 2 Int32 seqlocks)   | `[zoom, x, y, followPointX, followPointY, targetZoom, followEntity+1, positionGen, zoomGen, rotation, deadzoneHalfW, deadzoneHalfH, shakeAmp, shakeDur, shakeGen, smoothing, followSeq, lookAheadSec, drawnZoom, drawnX, drawnY, drawnPositionGen, drawnZoomGen, drawnSeq, zoomAnchorX, zoomAnchorY]`. Slot 16 is an Int32 seqlock over every write of words 0..17 and 24..25 (zoom, x/y, the follow fields, the generations, the zoom's anchor); pre-render's logic-frame copy takes words 0..16 as one set. Words 18..22 are the camera pre-render drew (the follow eased there once a drawn frame, no shake), under their own seqlock at 23; the getters and screen helpers read them while their generations match the words'. Words 24..25 are the screen point a follow's zoom eases about, as its offset from the canvas centre (0, 0: the centre; the free camera's wheel sets the pointer), read live like the look-ahead. | Logic `follow*` / setters / `shake`; pre-render the drawn words | Pre-render eases, packs shake; every thread's getters |
| `debugData`        | 32 bytes                    | `[flagBytes[0..17]: Uint8, pad[18..19], selectedEntityIndex: Int32 @ 20..23]`          | Main thread               | All workers               |
| `raycastDebugData` | `(1 + 100*7) * 4` bytes     | `[count, per-ray: startX, startY, endX, endY, hitX, hitY, hit]` Float32                | Logic workers             | Main thread               |
| `sunData`          | 96 bytes                    | Mixed Uint8/Float32/Uint32 (see `Sun.OFFSETS`)                                         | Main thread               | All workers               |
| `syncData`         | 20 bytes (5 × Int32)        | `Int32Array[5]`                                                                        | Main thread               | All workers               |
| `nextTickData`     | `totalEntityCount * 2` bytes | `Uint16` per entity (tick decimation countdown)                                       | Logic workers             | Logic workers             |
| `screenVisibilityData` | `totalEntityCount` bytes, when a type lists `CameraInOutListener` | 1 byte/entity: on screen when a logic worker last looked; 0 at each spawn | Logic workers | Logic workers (`onScreenEnter` / `onScreenExit`) |
| `forceProcessOnLogicWorkerData` | `totalEntityCount * 2` | Int16 per entity; −1 = not pinned | Logic spawn/despawn | Logic tick |
| `logicOwnerData` | `totalEntityCount` bytes | Uint8 per entity: the logic worker that runs its code (its pin, or what its index says) | Scene init, logic spawn/despawn of a pinned one | Logic workers |
| `liveOwnerData` | `totalEntityCount` bytes, with two or more logic workers (the render-queue memory's `liveOwner` region in a scene with the collect's regions) | Uint8 per entity: that worker + 1 while it is alive, else 0 | Whoever spawns or despawns it | Logic workers (their own lists, their tick loops) |
| `typeListVersions` | `entity types * 4` | Int32 per entity type, moved by its births and deaths (by a logic worker's once a frame) | Whoever spawns or despawns | Every thread that keeps a list of the living |
| `entityTypeHasForcedLogicWorker` | 256 bytes | Uint8 flag per entityType; 1 while any live instance is forced | Logic spawn/despawn | Logic tick |
| `entityTypeForcedLogicWorkerCount` | 512 bytes | Uint16 live forced count per entityType | Logic spawn/despawn | Logic (via the flag) |

---

## Full Ownership Map

The big picture. Who writes what, who reads what.

| Data Region                                   | Primary Writer                                                                               | Readers                                      |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Component arrays (Transform, RigidBody, etc.) | Logic workers (entity code), physics (RB/Collider), misc (decorations/bullets) | All workers                                  |
| Spatial grid (`gridBuffer`)                   | Spatial workers (owned rows)                                                                 | Logic, misc, pre-render, `Ray`               |
| Neighbor lists (`neighborData`)               | Spatial workers (owned entities)                                                             | Logic, the lighting worker (the walls' gather), `Ray` |
| Position cache (`entityPosData`)              | Spatial workers                                                                              | Spatial workers                              |
| Cell sleeping (`cellSleepingBuffer`)          | Misc worker                                                                                  | All workers                                  |
| Who is alive (`Transform.active`, `typeListVersions`) | The thread that spawns or despawns                                                 | Every thread, for its own lists              |
| Active/visible decoration lists               | Misc worker + `Decoration`                                                                   | Pre_render                                   |
| Active/visible bullet lists                   | Logic (active), misc (visible)                                                               | Pre_render                                   |
| Box2D contact/sensor events (contact ring)    | Physics worker (after each step) | Logic workers (`CollisionListener`) |
| Impact buffer                                 | Misc worker                                                                                  | Logic workers                                |
| Joint data                               | Logic workers (create), physics (sync)                                                    | Logic, physics                               |
| Render queues (main + custom layers)          | Pre_render worker                                                                            | Pixi worker; the lighting worker (the main queue's rows and light inputs) |
| Custom layer render queues                    | Pre_render worker                                                                            | Pixi worker                                  |
| Render queue sync                             | Pre_render (ready, begun) + pixi (given back) (Atomics)                                      | Pre_render, pixi, the lighting worker        |
| GPU queue (A / B)                             | Pre_render worker                                                                            | Pixi worker                                  |
| Light slots (shadow rows) and their state word | Lighting worker (the slots and their publish); Pixi worker (its hold bits)                 | Pixi worker                                  |
| The lighting worker's regions (`keyedSun`, `casterWays`, `stamp*`, `lightPackTables`, `lightPackResults`, `visibility`, `gather*`) | Lighting worker | none (its own scratch and state) |
| Entity texture data                           | Pre_render worker                                                                            | Pixi worker                                  |
| Layer config SAB                              | Main thread (once at init); any thread (`layer.alpha`)                                       | All workers; pixi (alpha dirty poll)         |
| Layer uniform SABs                            | Any thread (`setUniform`)                                                                    | Pixi worker                                  |
| TileMap SABs (per-tilemap tile data)          | Main thread (once at scene load)                                                             | All workers                                  |
| Walls' rows (`rowsA`, `rowsB`) and their seen lists | Lighting worker                                                                        | Pixi worker                                  |
| Lighting controls' request word (`LIGHT_REQUEST`) | Pixi worker (sets it); the lighting worker (takes and clears it, Atomics)                | Lighting worker                              |
| Navigation (flowfields, A\*, walkability)     | Misc worker                                                                                  | Logic workers                                |
| Decal stamp ring                              | Any thread that calls `Decal.stamp`                                                          | Pixi worker                                  |
| Particle layers (a ring each per thread that emits: header, recipes, calls) | Any thread that emits, its own ring only (page, logic workers) | Pixi worker (draws, stamps the landings) |
| Stats buffers                                 | Each worker (own slot)                                                                       | Main thread                                  |
| Query results                                 | Logic worker 0                                                                               | Logic, pre_render                            |
| Audio mixer SAB (slot array)                  | Any thread (`SoundManager.play`) + worklet (`cursor`, `state` free)                          | `AudioMixerProcessor` worklet (audio thread) |
| Input/mouse/gamepad/camera/debug              | Main thread                                                                                  | All workers                                  |
| SharedResource SABs (`buffers.sharedResources`) | Scene-defined (one writer per unmarked field; mailbox via `.add` / `.store`)              | All threads that bound the class             |

---

## Notes for Contributors

- All SABs are created in `src/util/sceneSharedBuffers.js` via `Scene.createSharedBuffers()`. If you add a new buffer, that's where it goes.
- Prefer extending existing SAB layouts over adding new message payloads for per-frame data.
- Keep hot-path data in typed arrays. Object allocation in worker loops is the enemy.
- The audio mixer SAB is created in `SoundManager.initializeAudioWorklet()`, not `Scene.createSharedBuffers()`. Workers receive it via `SoundManager.initializeSlotSAB()`.
- If you change any layout, update: `src/util/sceneSharedBuffers.js`, the relevant worker init, and this document.

