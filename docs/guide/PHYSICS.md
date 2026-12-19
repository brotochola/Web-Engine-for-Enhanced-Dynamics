# Physics pipeline

Weed runs **Box2D 3.2.0** (the real C library, WASM + SIMD + pthreads) as Scene’s physics worker when `config.physics.enabled` is not `false` (the default): its entry [`physicsWorker.js`](../../src/box2d/physicsWorker.js) imports the Emscripten glue `src/box2d/box2dWasm.js` (an ES module) and [`physicsHost.js`](../../src/box2d/physicsHost.js), which makes the bridge [`weedjsPost.js`](../../src/box2d/weedjsPost.js). After `box2dReady`, `bindBox2dHotFields` points `Transform.x/y/rotation/rotC/rotS` and `RigidBody.vx/vy/angularVelocity/sleeping` at WASM HEAP — those fields are not in Weed SoA. **Facing truth is `Transform.rotC` / `Transform.rotS`** (native `b2Rot`); `Transform.rotation` is a derived angle (atan2) for API convenience — hot paths must not `Math.cos/sin(rotation)`. The `GameObject.rotation` setter is the radians **write boundary** (`syncRotCSFromAngle` + cmd-ring `SET_ROT_CS`); the ring never takes radians. `setRotationCS(c, s)` is the same write from a unit direction, with no trig (an entity facing its velocity: `this.setRotationCS(vx / speed, vy / speed)`); for a body the angle follows after the next step. Visual consumers (pre_render, particle parent-follow) do **not** sample live HEAP mid-step; they latch a post-step **pose publish** SAB (`poseDataA/B` + `poseSync`).

Scenes that never need a solver set `physics.enabled: false` and skip WASM entirely — see [Scenes without Box2D](#scenes-without-box2d). Pose still binds once onto `Transform.x`; hot loops do not branch on the flag.

Bundle builds (`npm run make_bundle`) put the physics worker, the glue and the gzipped `.wasm` into `WEED.Box2dWorkerSource`, so npm consumers don’t fetch a separate `dist/box2d/`. Rebuild notes: [src/box2d/README.md](../../src/box2d/README.md).

This doc is about the **pipeline** (step, contacts, joints, invariants). Implementation: `src/box2d/physicsHost.js`, `src/box2d/weedjsPost.js`, `src/components/rigidBody.js`, `src/core/gameObject.js`, `src/core/joint.js`.

Related: [Spatial hashing & neighbors](./SPATIAL_HASHING.md), [Workers architecture](./WORKERS_ARCHITECTURE.md), [Memory structure](./MEMORY_STRUCTURE.md), [LiquidFun fluids](./LIQUIDFUN.md).

---

## Scenes without Box2D

`config.physics.enabled` defaults **true**. `false` skips `box2dWasm.js`: no physics worker, no WASM HEAP, no physics→renderer port.

```js
static config = {
  physics: { enabled: false },
};
```

`this.x` / `Transform.x|y|rotation|rotC|rotS` bind **once** to a Weed SAB (`createWeedPosePayload` / `bindWeedPoseFields` in `box2dHotFields.js`, five float channels). After that bind, `Transform.x` is a `Float32Array`. Tick, `tickAll`, pre-render pack, and pixi pack read `Transform.x[i]` — they do not `if (physics.enabled)`. Pre-render already falls back to live `Transform` when `poseSync` never advances (`_latchPose` leaves `_poseX` null). That is the same path as a sprite with no `RigidBody` while physics is on.

Still need the default (or `enabled: true`): `RigidBody` velocity HEAP (`vx/vy/ω/sleeping` stay `null`), `Collider`, `Joint`, `LiquidFun`, `Box2d.query*` / `explode`. Those APIs throw `physics worker absent`. Do not null-check `this.vx` in engine getters — that would tax every physics scene.

This is not “skip `world.step` if nobody has a body”. An empty world with the default still boots WASM.

Playable `bunnyMarkScene` sets the flag. Stress A (WASM beside `tickAll`) and D (solver tax) stay in `tests/bench/stressScenes/bunnyMarkStressScene.js`.

---

## RigidBody / Collider composition

Box2D always attaches **shapes to a body**. Weed maps ECS components like Unity:

| Components               | Box2D body                                     | Contacts / rays (Box2D) | Notes                                                                                                               |
| ------------------------ | ---------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **RigidBody + Collider** | Dynamic or static (`RigidBody.static`) + shape | Yes                     | Same as classic Weed path                                                                                           |
| **RigidBody only**       | Body **without shapes** (WASM `create_body`)   | No                      | Solver still integrates `vx/vy`, damping, gravity, joints. Ghost projectiles / flight FX. Unit mass when shapeless. |
| **Collider only**        | **Implicit static** body + shape               | Yes                     | Walls, triggers, occluders. No force response.                                                                      |
| **Neither**              | No Box2D body                                  | —                       | Transform (+ optional sprite bounds in spatial)                                                                     |

Host sync (`weedjsPost.syncBodySlot`):

- `wantBody = entityActive && (rbActive || colActive)`
- Create: RB-only → `create_body` (shapeless); Col-only → static, `create_body_box` / `create_body_circle` / `create_body_polygon` with its shape; both → the same creators, dynamic
- Geometry dirty with Collider on a shapeless body → `body_set_shape_*` **creates** the shape (`body_add_shape_*`)
- Collider removed while RigidBody stays → `body_clear_shapes`; body keeps integrating
- Spawn / despawn / save restore: `bumpBodyGeneration` / body dirty if **either** component is present (not only both)

**Weed game API** (do not call WASM `addShape` / `clearShapes` from gameplay):

```js
this.collider.active = 0; // RB stays: body kept, shapes cleared (no contacts)
this.collider.active = 1; // restore shape on existing body (compound fixtures included)
this.rigidBody.active = 0; // Collider stays: implicit static body + shape
this.rigidBody.active = 1; // restore dynamic/static from rigidBody.static
this.collider.replacePolygons(tris); // compound: N convex fixtures (3..8 local CCW verts)
this.collider.replacePolygonsFlat(xy, counts, n); // same writer, packed SoA, no {x,y}
this.collider.clearFixtures(); // extras gone; shapeless if polyCount is already 0
this.meshRenderer.tint = 0x88aa66; // MeshRenderer + LAYER_KIND.MESH (not Collider)
this.meshRenderer.setTexture('rocky');
this.setTileWorld(128);
this.meshRenderer.visualOutset = 2; // draw inflate only
this.setLayer('terrain');
this.bakeWorldTileToLocal(); // when the island goes dynamic
```

A junior can get a visible MESH body without fixtures:

```js
static config = {
  physics: { maxFixturePoolSize: 0 },
  layers: { terrain: { kind: LAYER_KIND.MESH, zIndex: 2.9 } },
};

// onSpawned
this.collider.shapeType = WEED.ShapeType.Box;
this.collider.width = 48;
this.collider.height = 32;
this.meshRenderer.tint = 0x88aa66;
this.setLayer('terrain');
```

A mesh does not need a body. `renderer.maxMeshVerts` (default `0`) is the vertex arena; `renderer.maxMeshIndices` (default `0`) is the index arena. Up to 65535 vertices the arena's vertex counts and indices are `Uint16`; past that they are `Uint32`, and `maxMeshVerts` caps at 1048576. One mesh may use the whole arena. `maxMeshIndices` caps at 4194304. `setPlane` takes at most 254 cells per axis in a 16-bit arena and 1023 in a 32-bit one.

```js
static config = {
  renderer: { maxMeshVerts: 4096, maxMeshIndices: 8192 },
  layers: { scenery: { kind: LAYER_KIND.MESH, zIndex: 2 } },
};

// onSpawned — local x,y. No Collider. Each call replaces the mesh.
this.meshRenderer.setMesh(new Float32Array([0, 0, 40, 0, 0, 24]));
// this.meshRenderer.setPolygon([0, 0, 30, 0, 10, 8, 0, 20]); // simple outline, no holes
// this.meshRenderer.setPlane(64, 32, 1, 1);                  // UVs 0..1
// this.meshRenderer.setRope([{ x: 0, y: 0 }, { x: 40, y: 12 }], 4);
this.setLayer('scenery');
```

`setMesh(positions, indices, uvs)` — `indices` omitted fans from vertex 0 (convex). `uvs` omitted keeps `setTileWorld` / `setTileLocal`. `setVertices` rewrites positions when the count matches. `clearMesh` falls back to the collider fill. `visualOutset` does not move an explicit mesh.

`replacePolygons` / `replacePolygonsFlat` write the [`ColliderFixture`](../../src/core/colliderFixture.js) pool (intrusive list per entity). Host `clear_shapes` + `body_add_shape_polygon` on `GEOMETRY` dirty. Going back to one shape (`makePolygon`, box, circle; or leaving a chain) clears the body first: `body_set_shape_*` replaces only one Box2D shape, so the other fixtures would stay as invisible colliders. A body that already has one shape is resized in place (its contacts carry over). Mass is the sum of fixture areas. Contacts still key by entity. `Ray` / spatial / debug walk every fixture. Walls (`shadowCaster.setWall()`, with `lighting.walls`) walk the fixtures too: a compound body stops light at its outline (see "Walls of compound bodies" in bible_of_weed_js.md).

A SharedResource (one writer per field) pins its owner with `forceProcessOnLogicWorker: 1` so only `logic1` runs that entity’s `tick` / callbacks / `onSpawned`.

Collider's columns are one list, `COLLIDER_COLUMNS` in [`colliderLayout.js`](../../src/components/colliderLayout.js): `Collider.ARRAY_SCHEMA` is a copy of it and `physicsHost.js` binds the same bytes from it. A new column is appended there, never moved (the trailing `layerMask` / `feedBits` / `fixtureCount` included).

Solid fill is a **render** component: `MeshRenderer` + a config layer with `kind: LAYER_KIND.MESH`. The packer reads `MeshRenderer.layerMask` (not `Collider.layerMask`). An explicit mesh (`setMesh` / `setPolygon` / `setPlane` / `setRope`) is the draw. Otherwise it fans fixtures, else the primary polygon / box (two tris) / display regular 8-gon for a physics circle. Circle physics stays a true circle. Tint multiplies an optional atlas tile (`setTexture` + `setTileWorld` / `setTileLocal`). `visualOutset` grows only the collider-fill fan. Per-vertex UVs ride a second instanced mesh; the collider-fill stride stays 18 floats. Look-shader MESH: one RT, world verts, camera on the RT transform — skip-pack still holds when the camera follows. Tint, alpha, texture, and tile bump `MeshRenderer.paintEpoch` (one Uint32). `visualOutset`, `setLayer` and a new size, shape or offset of the collider bump `outsetEpoch` and rebuild the fans. The fill stands where the collider does, its offset included. Same fixture revision, mesh topology revision, outset epoch, and presence: a pose-only frame uploads the pose table and does not walk geometry. A paint-only frame rewrites tint and tile on the resident tris (`packColliderFillPoseOnly`) and does not rebuild corners. `setVertices` and a same-size `setMesh` / `setRope` bump that entity's `vertGen` and a global `vertEpoch`; Pixi rewrites those triangles' corners and leaves every other mesh's corners in place. Look assets may be `{ webgl: '….frag', webgpu: '….wgsl' }`; `Scene` fetches the path for the active renderer backend.

Scene knob: `physics.maxFixturePoolSize` (default `0`, same opt-in as `maxJoints`). This is the **global** extra-convex-shape pool for the whole scene, not “per body”.

Setters write SoA and `markBodyDirty` with `LIFECYCLE|GEOMETRY|MASS` (Collider) or `LIFECYCLE|BODY_TYPE|MASS` (RigidBody) so `syncBodySlot` runs property sync (not LIFECYCLE-only, which only create/destroys).

`GameObject.spawn` wraps `onSpawned` in `withBodyDirtyDeferred` so mid-hook Box 0×0 never creates a body. Spawn starts the body life (`advanceBodyGeneration`: generation, epoch, stale pose dropped) **before** it activates the entity and publishes `LIFECYCLE` **after**, so a physics step that sees the slot active already sees the new generation (activating first let one create the body under the old generation, then destroy and recreate it). That `LIFECYCLE` **always** publishes, even if a parent `onSpawned` is still deferred (child spawn). Despawn deactivates, then `bumpBodyGeneration` (advance + publish). `markBodyDirty(..., force)` is the same escape hatch for post-spawn `GEOMETRY|BODY_TYPE|FILTER` (demo: `TerrainIsland.syncPhysics`). Host `syncBodySlot`: if flags are more than `LIFECYCLE` alone, run `syncBodyProperties` on the create frame too — otherwise multi-fixture islands stay shapeless until a later remesh.

WASM sibling (`Box2d_3.2_C_-_liquidfun`): `create_body`, `body_add_shape_{box,circle,polygon}`, `body_set_chain`, `body_clear_shapes`. `box2d/` is a subtree of Box2D 3.2.0 (`BOX2D_UPSTREAM.txt`); the pose export is `patches/weed-state-export.patch`. Rebuild: `weedjs\build_for_weed.bat` → copies into `src/box2d/`. Correctness: `tests/node/rbColliderComposition.wasm.test.js` (WASM attach/detach); dirty-flag publish: `tests/node/box2dBodyJointSync.test.js`.

Body type: `RigidBody.static` makes a static body, `RigidBody.kinematic` (DX-KINEMATIC; `entity.isKinematic`, spawn key `isKinematic`) a kinematic one, else dynamic; the two flags exclude each other (`bodyTypeOf` in weedjsPost.js, for create and `BODY_TYPE` sync). `moveKinematicTo(x, y, rotation)` is ring op `MOVE_KINEMATIC`: physics keeps the last target of the frame, sets `v = (target − pos) / T` and `w = Δangle / T` before the frame's steps (T = their total time; a kinematic body's local centre is 0, so this is `b2Body_SetTargetTransform`) and zeroes them after; a paused frame places it. A kinematic child of a `transform.parent` tree is driven the same way to the pose its parent will have at the end of the steps (the child-links block's `driveKinematicChildren`); an ancestor's teleport places it.

**Not in v1:** Collider as Weed-grid-only without a Box2D body (would let dynamics tunnel “walls”).

Command ring `setVelocity` works once `hasBody` (RB-only included). Col-only static: velocity commands are no-ops in the solver.

Which commands a step takes (N-701): each logic frame starts with a `FRAME_MARK` in the ring, stamped with when the frame began (`poseSlots.js` `poseTimeOf`), before any of its commands. A step on the display's refresh passes a mark, and takes what follows it, only once that frame began half a frame or more before the step's own frame (`physicsHost.js` `frameMarkLimit`); a newer frame's mark and everything after it wait for the next step. So a step takes the whole logic frame of the refresh before and nothing of the one running beside it: a body moved by `this.x = …` every tick moves a tick a step. A fixed-rate or `noLimitFPS` frame, a lockstep step, the prime and a restore take every command.

---

## Moving bodies

Four ways to push a body, by two questions: does it act every tick or once, and should heavier bodies react less?

|                  | Ignores mass        | Heavier bodies react less             |
| ---------------- | ------------------- | ------------------------------------- |
| **Every tick**   | `addAcceleration`, `RigidBody.angularAccel` | `applyForce`, `applyTorque` |
| **Once**         | `addVelocity`       | `applyImpulse`, `applyAngularImpulse` |

```javascript
// Every tick, while it should keep acting (from the body's own tick)
this.addAcceleration(0, 900);          // px/s²: steering, custom gravity
this.applyForce(400, 0);               // mass·px/s²: wind, thrusters, magnets
this.applyForce(0, -800, tipX, tipY);  // at a world point: also turns the body
this.applyTorque(5000);                // rad/s² × inertia

// Once
this.addVelocity(0, -650);             // px/s: jump, dash
this.applyImpulse(300, 0);             // mass·px/s: hit, kick, recoil
this.applyImpulse(0, -200, hitX, hitY); // at a world point: also spins the body
this.applyAngularImpulse(800);

this.rigidBody.mass;     // what Box2D solves with (settable)
this.rigidBody.inertia;  // read-only
```

They map to Unity's `ForceMode.Acceleration`, `Force`, `VelocityChange` and `Impulse`, and to Godot's `apply_central_force` / `apply_force` / `apply_central_impulse` / `apply_impulse` / `apply_torque` / `apply_torque_impulse`. Each method returns `this`; the same four are on the component too (`this.rigidBody.applyImpulse(…)`). For SoA code (`tickAll`) the same calls take an index: `RigidBody.applyForce(i, fx, fy, atX?, atY?)`, `RigidBody.applyTorque(i, t)`, `RigidBody.applyImpulse(i, ix, iy, atX?, atY?)`, `RigidBody.applyAngularImpulse(i, impulse)`, and `RigidBody.setVelocity(i, vx, vy)` for `setVelocity`; an acceleration is the columns themselves (`RigidBody.ax[i] += ax`, what `addAcceleration` writes).

**Every tick** means the value holds until that body's next `tick`: logic clears `ax`, `ay` and `angularAccel` just before it, and the physics worker applies them on every step in between, however many there are. So the push does not depend on how the logic and physics frame rates line up. `applyForce` and `applyTorque` write those same columns (force × `invMass`, torque × `invInertia`), and the physics worker turns them back into the force and torque you asked for. Call them from the body's own `tick`: to push **another** body, use an impulse, because the other body's next tick clears what you wrote.

**Once** happens on the next physics step. `applyImpulse` and `applyAngularImpulse` go through the command ring to Box2D's own impulse functions, so several impulses on one body in the same frame add up, even from different workers, and a point impulse turns the body about Box2D's own centre of mass. `this.vx` / `this.vy` show the result after that step. `addVelocity` changes `this.vx` / `this.vy` at once and sends the change itself, applied to the body's velocity when physics takes it (`scaleVelocity` likewise); use it for a body only one place writes to (a jump, a dash).

Do not fake a one-shot kick with `addAcceleration`: how long it stays applied depends on how many physics steps run before the next tick, so the same jump can be four times higher on a hitch. `angularAccel` is an angular acceleration in rad/s² (it is multiplied by the body's inertia, N-4).

Units are WeedJS units: pixels, seconds, and the mass Box2D solves with (`RigidBody.mass`, from the collider area unless you set it). An impulse is mass × px/s, a force mass × px/s². `applyImpulse(0, -650 * this.rigidBody.mass)` is the same jump as `addVelocity(0, -650)`.

Static bodies ignore all of these. `fixedRotation` bodies ignore the turning part.

**Teleports.** `this.x`, `this.y`, `this.rotation` and `setPosition` write the columns and send the body there; the
next physics step starts from it. Physics steps while logic runs, and at the end of each step it writes every moving
body's pose over those columns: until it has applied your write, reading the value back in the same frame may give
the body's newer pose from physics instead of yours. Each setter sends only what it changed (`this.x = a` keeps the
body's y), so two setters in a row never undo each other. The velocity setters work the same way: `this.vx = a` keeps
the body's vy (its gravity included). A write computed from a read, `this.vx = this.vx * 0.9`, reads a value physics
may be replacing as you read it; `scaleVelocity(0.9)` and `addVelocity` apply the change to the body's own velocity.

---

## Time scale

`clockData` is one `Float32`, default `1`. `Time.scale` writes it. `0` is a hitstop. A non-finite write is read back as `1`. A negative write is read back as `0`. A value above `4` is read back as `4` (`MAX_TIME_SCALE`).

[`AbstractWorker.updateFrameTiming`](../../src/workers/abstractWorker.js) multiplies the sim step (`deltaTime` and `dtRatio`, and the accumulated sim clock) by that value. The physics host does the same to the seconds it steps, after the 1/20 s hitch cap, in both its own loop and a lockstep `step`. A frame longer than 1/30 s (a scale above 2 at 60 Hz, or `fixedFps` under 30) is split into up to 4 equal steps of at most 1/30 s, each an ordinary Box2D and LiquidFun step, so physics keeps pace with the scaled clock; contact events come out of every step, poses once per frame. Past 4 steps (a long hitch at scale 4) the frame is cut short. `Scene.update` and the sun day-cycle receive the scaled step. Free-cam uses the wall step.

Wall `STEP_MS` and FPS stay on `performance.now()` around the work. They do not become the scaled step. Keyboard, mouse, gamepad, and the audio mixer are not multiplied. `GameEngine.pause()` still freezes workers; it is not a time scale.

```javascript
WEED.Time.scale = 0.25; // slow motion
WEED.Time.scale = 0;    // hitstop
WEED.Time.scale = 1;
```

## Responsibilities (per frame)

1. **Box2D step** — classic WASM host advances bodies in-process (`weedjsDoStep`); hot pose/vel (`Transform.x/y/rotation/rotC/rotS`, `RigidBody.vx/vy/angularVelocity/sleeping`) live on HEAP. World `maximumLinearSpeed` clamps in the solver. Body damping: `linearDamping` / `angularDamping`. Before `world.step`, physics snapshots prev pose into `RigidBody.px/py/pRotation`. After the step, it **publishes** live `Transform.x/y/rotC/rotS` for dense bodies into double-buffered `poseDataA/B` and bumps `poseSync[readyFrame]` (same Atomics idiom as the render queue).
2. **Contacts** — Box2D owns narrowphase; fixture μ from `Collider.friction`.
3. **Joints** — Weed `Joint` SAB (`addDistance` / `addRevolute` / `addPrismatic` / `addWeld` with body-local anchors) syncs to Box2D joints each step (`weedjsPost.syncJoints`). A prismatic joint does not spin: `axisAngle` is stored in the weld `linearHertz` column, translation limits reuse `lowerAngle` / `upperAngle`, and `maxMotorForce` reuses `maxMotorTorque`. Cap: `physics.maxJoints`, 65535 at most (the Joint lists hold 16-bit indices); Box2D's joint table is sized from it. Wheels stay `addRevolute` plus `motorSpeed`.
4. **Stats** — write counters and timing into `physicsStats`.

The worker does **not** build the spatial grid and it does **not** read `neighborData`. Spatial lists are visual range for logic, lights, and `Ray`. Box2D owns contacts.

### Display pose publish

Live HEAP `Transform` mutates during solver substeps. Async readers must not sample it for sprites.

| Buffer                    | Layout                                                                      | Role                                                                      |
| ------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `poseData` (6 slots)      | SoA `Float32` `x[N]`, `y[N]`, `rotC[N]`, `rotS[N]` (`N = totalEntityCount`) | Post-step display snapshot, frame f in slot `(f-1)%6` (`src/util/poseSlots.js`) |
| `poseSync`                | `Int32[16]` (`POSE_SYNC`): ready, consumed, each slot's input stamp and step time, the renderer's frame | Writer stamps a slot and stores ready; pre_render picks a frame by its step time and stores it as consumed |

- **Writer:** `weedjsPost.publishPose` after `world.step` (the Box2D module copies every slot that holds a body, x, y and the rotations that may have changed; no alloc). It copies the pose Box2D last exported for each body (`b2WeedExportedPose`, 16 bytes a slot that only the exports write), not the `Transform` columns: logic's setters write those before their command reaches physics, so a copy of them could show a teleport a step before Box2D applied it (N-712). The step's export compares a body with that pose too, so it writes a body's columns only when Box2D moved it, and a value logic wrote into a resting body's columns stays there until its command applies it. A command's axis that logic did not write (NaN: `set x` leaves y) is the body's own. The pose commands logic sends (its setters: `body_teleport`) move the body and that pose and write no column, as logic may have written its next value since; a body the step neither moved nor turned keeps its pose's bits (Box2D does not normalize its rotation again), and one that falls asleep has its pose written only if it changed. So a body moved by `this.x = this.x + …` every tick reads back what logic wrote. A body physics moves (by velocity or a contact) that logic also writes is written by both: the last to write wins.
- **Readers:** `preRenderWorker` (entities / adobe / shadows / parented deco compose) consumes the newest frame whose step began half a frame or more before its own frame, the step of the refresh before (N-701; the newest under `preRender.interpolation`); physics skips a publish only into a slot pre-render or the renderer still holds; `miscWorker` parent-follow latches without consume; so does `lightingWorker` for the walls' sweep (`wallPoseLatch.js`: the newest publish at the sweep's start, its rows dropped if physics published twice past it during the sweep). Logic binds the same latch for `Camera.followEntity`. Pixi compute pack and debug colliders pin the generation stamped as `Int32 poseReady` on the render-queue camera SAB (same slot as sprites; no `Atomics.load` of live `poseSync`).
- **Boot:** `readyFrame === 0` → fall back to live `Transform`.
- **Not** soft interpolation / `averaged*` — one coherent post-step snapshot per publish.

#### Do not overwrite the in-use pose slot (CarScene rewind)

Two independent `requestAnimationFrame` loops (physics vs pre_render/pixi) drift. At ~60 vs ~59.3 FPS they **lap about once a second**. Double-buffer without a gate: the third publish writes `poseFrame & 1` onto the buffer pre_render is still reading → sprites jump to the other generation (looks like last frame / rewind).

**Correct gate** (`maybePublishPose` in `weedjsPost.js`): after `world.step`, skip **publish only** when `poseFrame > consumedFrame`. The sim keeps running; the next free slot gets the latest HEAP pose (at most a 1-frame _forward_ skip).

**Wrong gate:** zero `dt` / skip `world.step` until consume. That couples physics to visual jitter → random freeze-then-catch-up. Worse than the rhythmic lap.

`pre_render` queue backpressure (`renderQueueFrame > consumedFrame + 1`) is a _separate_ pixi lock. Do not tighten it to `> consumed` as a substitute for pose gating — that stalls packing, delays consume, and reintroduces hitch storms.

#### Camera look-ahead must share the sprite clock

Sprites use latched pose xy. `Camera.followEntity` used to add **live HEAP** `RigidBody.vx/vy * lookAheadSec`. Velocity keeps changing between pose publishes → look-ahead target hunts while the car sprite sits still (world vibrates around the car). High speed × `0.33s` look-ahead makes ~10px jumps.

**Correct:** resample HEAP vx/vy only when that entity's **pose xy** changes (first sample copy, later EMA). Hold until the next pose publish. Same clock as sprites.

#### Camera pan must hold when the pose generation is unchanged

A skipped publish freezes the sprite. If `followEntity` still eases the SAB camera toward that frozen xy, the tilemap (or MESH fill) slides under the car. Logic passes `poseReady` into `Camera.bindDisplayPose`. When that generation matches the last follow, `followEntity` stamps `followUsed` and **does not** call `_applyFollow`. Next publish, both move together. Tests: `followEntity holds pan when pose generation is unchanged` in `tests/node/cameraFreeZoom.test.js`.

Logic and pre_render still latch `poseSync` independently. `followEntity` stamps the pose xy it used (`followUsed`) and writes look-ahead into `followTarget` (`pose + vel * lookAheadSec`). Pre_render **snaps** `renderQueueCamera` to `packedPose + (followTarget - followUsed) - halfViewport`. It does **not** add `(packed - followUsed)` onto the eased SAB cam - that double-hit (ease + slide) made MESH terrain hitch in Y when falling. `Camera.x/y` on the SAB may still ease; the drawn camera is the queue. `Camera.resolveDrawnCamera(poseX, poseY, out)` computes it (follow snap + world clamp, no shake): pre-render packs it and the misc worker culls decorations and bullets with it, so a fast follow does not cull its leading edge. The screen helpers (`isOnScreen`, `worldToScreen`, `screenToWorld`, `getViewportBounds`) answer for the same camera through a per-realm cache keyed on the camera lock counter, so `CameraInOutListener` enter/exit match what is drawn. `Camera.follow(x,y)` clears the stamp (HEAP follow stays a demo clock split). MESH fill in pixi uses the queue-stamped pose latch, not live HEAP.

The follow snapshot (`followEntity`, `followUsed`, `followTarget`, plus the zoom and x/y of the same write) is guarded by a seqlock in `cameraData[16]`. Pre_render retries a torn read and otherwise reuses the last coherent snapshot; the lead is pose-relative, so pairing an older lead with a newer packed pose is safe. Without the lock, a read between the `followUsed` and `followTarget` writes stole exactly one pose frame from the lead - the periodic high-speed "ship a few pixels ahead" camera shift. Zoom is in the snapshot because the drawn camera both centers and packs with it: a zoom from one write centered with another moves the view by `cw/2·(1/z1 − 1/z2)` for a frame during a zoom ease. Every write of zoom, x/y or the follow fields takes the lock (`follow*`, the `zoom`/`x`/`y` setters, `centerOn`, `setPosition`, `clearFollowTarget`, size re-clamps, free-cam zoom, save load); nested writes only count depth. Nothing stores to the lock slot directly: a store landing during another thread's write would leave it odd for good.

`lookAheadSec` is seconds of held velocity. `1` at fall speed (`vy` ~ gravity) is thousands of pixels of lead — not a “bit of padding”.

Speed zoom: write `Camera.targetZoom` **then** `followEntity`. `follow()` lerps zoom and keeps screen-center. `setZoom` every tick snaps zoom without that pan and fights the lerp.

Debug colliders and the pixi compute pack follow **stamped `poseReady`** on the render-queue camera SAB (same generation sprites packed), not live HEAP / latest pose. Overlay clock, not the gameplay hitch above.

Tests: `tests/node/pipelineBackpressure.test.js`, `tests/node/cameraFreeZoom.test.js` (`followEntity look-ahead ignores live vx…`, `alignFollowCameraToLatchedPose snaps queue cam…`, `alignFollowCameraToLatchedPose ignores ease lag on SAB cam`, `alignFollowCameraToLatchedPose reuses coherent lead during a follow write`, `followEntity holds pan when pose generation is unchanged`).

### Soft contact knobs

`physics.contactHertz` (default 30) and `physics.contactDampingRatio` (default 0.7) are passed to the Box2D world (`b2WorldDef`) as its soft contact spring, and `physics.contactSpeed` (default 1000) caps the push-out speed. For stability also tune `subStepCount`, `linearDamping`, and `angularDamping`.

### Collider shape types

| Value | Name    | Notes                                                                                                                                        |
| ----: | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
|   `0` | Box     | Box2D box (`width`/`height` local AABB); rotates with `Transform.rotation` unless `fixedRotation` / static                                   |
|   `1` | Circle  | Uses `radius`                                                                                                                                |
|   `2` | Polygon | Convex polygon: local verts/normals via `Collider.makePolygon`, max 8 verts; oriented by `Transform.rotation`.                               |
|   `3` | Chain   | One-sided polyline via `Collider.setChain`. Open chains treat the first and last points as ghosts. Opt-in `physics.maxChainPoints`. No mass. |

Numbers match WASM C `b2_game_shape_*` (Box2D language).

**Polygon skin.** On a Polygon (primary or compound fixtures), `Collider.radius` is the Box2D polygon radius: a rounded border around each hull, `0` = sharp. Set it **after** the shape is a polygon (`makePolygon` / `replacePolygons*`, then `collider.radius = 1`); a radius left from a circle is cleared when the shape becomes a polygon, and a polygon keeps its skin across re-shapes. Box2D weighs a skinned polygon by its vertices pushed out by `1.412·r`, so the host divides `RigidBody.mass` by that area (`polygonMassArea` in `weedjsPost.js`) and the body still weighs `RigidBody.mass`. The skin is physics-only: Weed's own rays, spatial queries and `pointInCollider` test the sharp hull. Small skins (about 1 px) seal seams between neighbouring triangles against fast particles.

The default is `0` (sharp hull). There is no scene or engine config key for it: the only control is `collider.radius`, per entity, in the same units as the other collider sizes. Fixtures of a compound polygon all use the entity's one radius. Negative values count as `0`. The Box2D body is built with this radius whenever its polygon shape is created or replaced.

```javascript
// in onSpawned(): make it a polygon first, then add the skin
Collider.makePolygon(this.index, [0, 0, 20, 0, 20, 20, 0, 20]);
this.collider.radius = 1;
```

Inertia (synced from collider geometry in `RigidBody.syncMassFromCollider`):

- Circle: `I = 0.5 * m * r²`
- Box: `I = m * (w² + h²) / 12`
- Polygon: shoelace area mass; inertia about centroid (Box2D-style)
- Static: `invInertia = 0`

`angularDamping` is Box2D body angular damping. Sprite facing follows the **published** display pose via the render queue (not a mid-step HEAP sample). Spin settle uses `Collider.friction` + `angularDamping`.

### Sleeping

Box2D owns sleep. Weed exposes one scene knob:

| Knob       | Default | Role                                                                  |
| ---------- | ------- | --------------------------------------------------------------------- |
| `sleeping` | `true`  | Maps to `b2World_EnableSleeping`. When `false`, dynamics never sleep. |

```javascript
physics: {
  sleeping: false,
}
```

Passed on nested Box2D worker `WEEDJS_INIT` / `WEEDJS_CONFIG` via `PhysicsWorld.enableSleeping`. HEAP `RigidBody.sleeping` follows Box2D (debug Sleeping overlay / cell sleep). Statics can still mark spatial cells “asleep.”

Legacy Weed knobs (`sleepDuration`, `wakeUpThreshold`, `stillnessTime`, and the old unused scene `sleepThreshold`) are removed — they did nothing after Box2D took sleep ownership. Use world `physics.sleeping` and per-body `RigidBody.sleepThreshold` instead.

Velocity commands trust Box2D: nonzero `SetLinearVelocity` / `SetAngularVelocity` wake; zero on a sleeper is a no-op.

World `maximumLinearSpeed` (scene `physics.maximumLinearSpeed`) clamps in the solver.

### Collision filtering

Box2D sees the same rules Weed stores on `Collider`:

1. **`collisionGroupIndex`** (Int32): same nonzero group — negative skips, positive always collides (overrides mask).
2. Else **`collisionLayer` / `collisionMask`**: mutual bit checks.

See [Collision Filtering](./bible_of_weed_js.md#collision-filtering) in the bible.

### Triggers

`Collider.isTrigger = 1` makes a collider a sensor: it reports its contacts (`onCollisionEnter`, `onCollisionExit`) and blocks nothing. Bodies and `BulletPool` bullets go through it, from outside and from inside; `Ray` queries still meet it.

### Restitution & contact hits

- **`Collider.restitution`** — Box2D bounce coefficient (`0..1`, typically). Synced via `body_set_restitution` on create and whenever `Collider.friction`/`restitution` marks the body dirty (`BODY_DIRTY.FRICTION`).
- **`Collider.enableHitEvents`** — opt-in per-shape hard-impact events (creation-time property: changing it on a live entity makes the body again, with its velocity; so does `Collider.isTrigger`). When enabled and the impact speed exceeds the world **hit-event threshold** (`physics.hitEventThreshold`, `PhysicsWorld.setHitEventThreshold`), Box2D emits a contact-hit event.
- Hits are drained from a dedicated **contact-hit ring** (`box2dContactHitRing`, separate from the begin/end contact ring) by each logic worker and dispatched to `GameObject.onCollisionHit(otherIndex, px, py, nx, ny, approachSpeed)` on entities with a `CollisionListener`. Same worker-partition + generation-validation rules as begin/end contacts.

### Per-body sleep threshold

**`RigidBody.sleepThreshold`** overrides Box2D's default linear-velocity sleep threshold for that body (`body_set_sleep_threshold`); `0` (default) leaves Box2D's global default in place. Also settable live via `Scene`/`GameObject` commands (`Box2dCommandRing.enqueueSetSleepThreshold`), independent of the scene-wide `sleeping` on/off knob above.

### Scene `physics` config: substeps

- **`subStepCount`** — Box2D solver sub-step count per physics tick (`world.step(dt, subStepCount)`). Raise for stiffer stacking / joints at higher CPU cost. Minimum `1`.
- **`awakeReorderInterval`** (default `30`; `0` turns it off) — every N steps Box2D puts its awake bodies back in body-id order: the same results, and the step reads memory in order (Predator crowd 2.5: physics −11.9 % at 30, its p95 and p99 lower too). The reorder runs on the physics workers and is spread over a few steps: at 38 000 awake bodies the step that starts it pays about 1.3 ms for the bodies, and the next four about 0.5 ms each for the contacts (one step of 6.5 ms before, which grew the frame tail) (E-322).

Contacts for gameplay callbacks come from a **sequenced contact ring** (`box2dContactRing`): nested `weedjsPost` publishes Box2D begin/end (+ sensor) records with body generations after each step; each logic worker keeps its own read cursor (no physics/logic lockstep). Stale generations and inactive entities are rejected; ring overrun clears local pair state. `physics.contactRingCapacity` defaults to `'auto'` (N-478): when any registered entity has `CollisionListener`, the scene sizes both the contact and hit rings from its body pools (`4×` entities with `RigidBody` or `Collider`, rounded up in steps of `4096` up to `65536` and `65536` above, with an `8192` floor); without a `CollisionListener`, both stay at `256`. Pass an explicit number (`>= 256`) to override.

Body create/destroy sync uses a **dirty bitset + generation** (`box2dBodySync`), not `queryActiveEntities`. Command writes use an **MPSC sequence-slot ring** (`box2dCommandRing`).

---

## Gameplay QueryAABB

On-demand Box2D broadphase query for entity ids (parallel to spatial `neighborData`, does **not** replace spatial workers).

| Caller               | API                                                 | Blocking                                                 |
| -------------------- | --------------------------------------------------- | -------------------------------------------------------- |
| Logic / `GameObject` | `Box2d.queryAABB(x0, y0, x1, y1, out, filter?)`     | Sync (`Atomics.wait`)                                    |
| Scene (main), logic  | `Box2d.queryAABBAsync(...)` → Promise               | Async (`Atomics.waitAsync`)                              |
| Logic                | `Box2d.overlapCircle(cx, cy, radius, out, filter?)` | Sync (`Atomics.wait`)                                    |
| Scene (main), logic  | `Box2d.overlapCircleAsync(...)`                     | Async                                                    |
| Logic                | `Box2d.castRayAll(ox, oy, dx, dy, out?, filter?)`   | Sync; borrowed `{ entityIndex, fraction, hitX, hitY }[]` |
| Scene (main), logic  | `Box2d.castRayAllAsync(...)`                        | Async                                                    |
| Logic (an entity)    | `Box2d.queryAABBNextFrame(entity, id, x0, y0, x1, y1, filter?)` | No wait: the entity's `onPhysicsQuery`, next frame |
| Logic (an entity)    | `Box2d.overlapCircleNextFrame(entity, id, cx, cy, radius, filter?)` | No wait, as above                          |
| Logic (an entity)    | `Box2d.castRayClosestNextFrame` / `castRayAllNextFrame(entity, id, ox, oy, dx, dy, filter?)` | No wait, as above |

- `out` must be `Int32Array` (`queryAABB` / `overlapCircle`). Each entity appears once, however many of its shapes overlap. Return value = entities found; written slots = `min(count, out.length)`.
- The WASM collects at most 512 bodies per query (`get_query_capacity`) and stops looking once it has them. A query that reaches it warns once, and the bodies past it are not listed: query a smaller area. `castRayAll` reports one hit per shape the ray crosses, so a compound body can appear more than once.
- `overlapCircle` / `castRayAll` fill the WASM query slots / hits (same buffers as closest ray). `castRayAll` copies the first four floats per hit (`entity`, `fraction`, `hitX`, `hitY`).
- Single-flight SAB (`box2dQueryAabb` / overlap / castAll): one outstanding query of each kind process-wide; concurrent callers serialize.
- Physics services pending queries in `doStep` after command drain (and when `dt==0` so paused worlds still answer), and between steps: every query kind arms a wake, so a request posted after the step's service point is answered as soon as physics is idle instead of at the next frame. That time is the physics stat `QUERY_WAKE_MS`, outside `STEP_MS`; the time a burst of queries spends waiting for the caller's next one is a wait, not part of it.
- A burst of sync queries is drained in one go. In the step, after each answer physics spins, then sleeps up to 2 ms for the caller's next request, so one caller's stream of casts stays one burst (up to 1024 requests). In the wake it only spins about 0.1 ms; a later request is the next wake's. Many rays per tick: use `castRayClosestBatch`, one round trip for up to 4096.
- Optional `filter`: `{ categoryBits, maskBits }`, Box2D's query filter: a shape is found when its category is in `maskBits` and its own mask holds `categoryBits`. Defaults `1` (layer 0) and `0xFFFFFFFF`; a `0` in either finds nothing, as in Box2D and `Ray`.
- **A sync query makes logic wait for physics.** Since v0.21.0 physics steps while logic runs and does not wait for
  logic's frame. It answers between its steps and at one point inside each, never in the middle of the solver: a logic
  worker that asks while physics steps waits for the step to end, up to about one physics step a frame. In
  `liquidFunQueryStressScene` (48 LiquidFun queries a tick on a fluid) logic waited 5.34 ms a frame, against 1.28 ms in
  v0.20.0, when physics still waited for logic. With many queries a frame, or a heavy physics step, ask with the
  `...Async` form instead (`queryAABBAsync`, `overlapCircleAsync`, `castRayClosestAsync`, `castRayAllAsync`, LiquidFun's
  `queryAABBAsync` and `rayCastAsync`): it returns a Promise at once, on the main thread and on logic workers alike,
  and the answer comes when physics gives it, for a later tick (example below). On one worker, use one form per query:
  a sync call made while the same worker's `...Async` call of that query is unanswered throws (it could never be
  answered: only that worker can free the slot). `castRayClosest`, `castRayClosestBatch` and `castRayClosestAsync` are one query here;
  so are all four of LiquidFun's. An entity that asks every frame is best served by the `...NextFrame` forms below:
  no wait and nothing allocated. For queries every frame, WeedJS's own also run on the calling thread
  and wait for no worker: `Ray` ([RAYCASTING.md](./RAYCASTING.md)) casts against the colliders' shapes on the spatial
  grid, with a layer mask, and the neighbour lists (`this.getNeighbor(k)`, `Grid.getNeighbor(i, k)`:
  [SPATIAL_HASHING.md](./SPATIAL_HASHING.md)) say who is near an entity, and `Grid.queryAABB` / `Grid.overlapCircle`
  (the same form as Box2d's, by the colliders' shapes: [RAYCASTING.md](./RAYCASTING.md#area-queries-on-the-grid-gridqueryaabb-gridoverlapcircle))
  list who is in a box or a circle. Keep Box2D's for what those do not cover (LiquidFun's particles).
- `Box2d.queryAABB` is Box2D fixtures. `Query.query` is ECS component bitmasks. Different systems.
- Demo self-check: [`demos/box2dQueryAabbScene/box2dQueryAabbScene.js`](../../demos/box2dQueryAabbScene/box2dQueryAabbScene.js).

```javascript
import { GameObject, Box2d } from '@weed.js/engine';

// Sync: the answer now. If physics is mid-step, this logic worker waits for the step to end.
export class Mine extends GameObject {
  onSpawned() {
    this.near = new Int32Array(32);
  }

  tick() {
    if (Box2d.overlapCircle(this.x, this.y, 40, this.near) > 0) this.despawn();
  }
}

// Async: logic goes on; `near` and `nearCount` change when physics answers, read in a later tick.
export class Radar extends GameObject {
  onSpawned() {
    this.near = new Int32Array(64);
    this.nearCount = 0;
    this.asking = false;
  }

  tick() {
    if (this.asking) return; // one question in flight at a time
    this.asking = true;
    Box2d.queryAABBAsync(this.x - 300, this.y - 300, this.x + 300, this.y + 300, this.near).then((count) => {
      this.nearCount = count;
      this.asking = false;
    });
  }
}
```

### Queries answered next frame: `onPhysicsQuery`

An entity asks with a `...NextFrame` form and goes on; physics answers between its steps, from the world it last
published, and on the same logic worker, before the next frame's ticks (beside the collision hooks), the engine calls the
entity's `onPhysicsQuery(requestId, count, hits)`. Nothing waits and nothing is allocated a query: the requests go in a
ring of the worker's own, the answers come back in it, and `hits` is the worker's one reused buffer.

| Call (logic workers)                                               | `hits` holds                                  |
| ------------------------------------------------------------------ | --------------------------------------------- |
| `Box2d.queryAABBNextFrame(entity, id, x0, y0, x1, y1, filter?)`    | `index`: the entities, each once                |
| `Box2d.overlapCircleNextFrame(entity, id, cx, cy, radius, filter?)` | `index`: the entities, each once                |
| `Box2d.castRayClosestNextFrame(entity, id, ox, oy, dx, dy, filter?)` | 0 or 1 hit: `index`, `fraction`, `x`, `y`       |
| `Box2d.castRayAllNextFrame(entity, id, ox, oy, dx, dy, filter?)`   | one hit per shape crossed: `index`, `fraction`, `x`, `y` |
| `LiquidFun.queryAABBNextFrame(entity, id, x0, y0, x1, y1)`         | `index`: the particles (at most 4096)          |
| `LiquidFun.rayCastNextFrame(entity, id, x1, y1, x2, y2)`           | `index`: the particles the segment crosses      |

- `entity` is the asking entity's index (`this.index`); its class must define `onPhysicsQuery` (a call for one that does
  not throws, so a typo shows). `id` is the game's own int32, handed back as given: a constant per question, or a ray's
  place in a fan. The static form `static onPhysicsQuery(entityIndex, requestId, count, hits)` needs no instance.
- `count` is how many hits `hits` holds; read them during the call (the next answer reuses the arrays). `fraction` is
  along the ray (0 at its origin, 1 at its end); `x`, `y` the hit point, px. The rays fill those three; the others only
  `index`. A frame's requests share the worker's hits (8 a request at the capacity): each keeps at most an even share
  of what the ones before it left, so a request asked alone may keep them all, and a box over a crowd keeps its share.
- One frame late, two when physics' step outlasts a logic frame. An entity despawned (or its slot reused) before its
  answer gets none. Requests are answered in the order they were asked.
- `physics.queryRingCapacity`: the requests a logic worker may ask a frame, `'auto'` by default (1024 when a type
  defines `onPhysicsQuery`, no rings otherwise: about 540 KB a logic worker, 8 hits a request on average). A call past
  it, or while physics is two frames behind, returns false and warns once; ask again next frame.
- The page (the Scene's own code on the main thread) has no entity to call back: there a `...NextFrame` call throws and
  names the `...Async` form to use.

```javascript
import { GameObject, Box2d, LiquidFun, RigidBody, Collider } from '@weed.js/engine';

const AHEAD = 0; // the game's own request ids
const AROUND = 1;
const WALLS = { categoryBits: 1, maskBits: 1 << 3 }; // made once, not per query

export class Dog extends GameObject {
  static components = [RigidBody, Collider];

  onSpawned() {
    this.wet = false;
  }

  tick() {
    Box2d.castRayClosestNextFrame(this.index, AHEAD, this.x, this.y, this.vx * 0.5, this.vy * 0.5, WALLS);
    LiquidFun.queryAABBNextFrame(this.index, AROUND, this.x - 20, this.y - 20, this.x + 20, this.y + 20);
  }

  // Before the ticks, the frame after. `hits` is the worker's, reused: read it during the call.
  onPhysicsQuery(requestId, count, hits) {
    if (requestId === AHEAD) {
      if (count > 0 && hits.fraction[0] < 0.5) this.vx = -this.vx;
    } else {
      this.wet = count > 0;
    }
  }
}
```

### LiquidFun QueryAABB / RayCast

Same single-flight SAB pattern for particle indices (`liquidFunQuerySab`).

| Caller | API                                         | Blocking                    |
| ------ | ------------------------------------------- | --------------------------- |
| Logic  | `LiquidFun.queryAABB` / `rayCast`           | Sync (`Atomics.wait`)       |
| Main   | `LiquidFun.queryAABBAsync` / `rayCastAsync` | Async (`Atomics.waitAsync`) |
| Logic (an entity) | `LiquidFun.queryAABBNextFrame` / `rayCastNextFrame` | No wait: the entity's `onPhysicsQuery`, next frame (above) |

See [LiquidFun](./LIQUIDFUN.md). Demo: [`demos/liquidFunQueryScene`](../../demos/liquidFunQueryScene/liquidFunQueryScene.js).

With `debug.collectDetailedStats`, physics stats include `LIQUIDFUN_MS` (fluid solve inside `step_world`). `BOX2D_MS` is still the full `world.step` wall time.

---

## Mass, `invMass` and `invInertia`

Box2D owns contacts and the mass it solves with: the physics host turns `RigidBody.mass` into a shape density (mass over collider area, `densityForEntity` in `weedjsPost.js`), so `mass` is what changes how a body moves. `invMass` and `invInertia` are derived columns kept for game code, such as impulse maths or the car demo's `inertia / mass` steering compensation; the engine writes them and does not read them.

**Invariant:** For every **dynamic** body that participates in physics, `mass` and `invMass` must be valid after spawn / `onSpawned`:

- A mass set with `this.rigidBody.mass` during the spawn (in `onSpawned`) is kept: the spawn's sync does not replace it. A collider shape set after it (`collider.radius = …`) does: set the mass after the shape.
- Otherwise mass derived from collider geometry when a collider can supply it.
- Otherwise an explicit custom `mass` is respected, or **unit mass** (`mass = 1`, `invMass = 1`) is set once by `RigidBody.syncMassFromCollider()`.

**Static bodies:** `invMass` is `0` (infinite mass). Collider size changes also go through `RigidBody.syncMassFromCollider()`, so a static body keeps `invMass = 0` even if its collider geometry changes later.

If `onSpawned` changes collider geometry through direct typed-array writes instead of the `Collider` / `GameObject` setters, call:

```javascript
this.rigidBody.syncMassFromCollider();
// or
RigidBody.syncMassFromCollider(entityIndex);
```

---

## Joints (Box2D-mapped)

Joints live in a **SharedArrayBuffer** pool (`Joint`), shared with main + workers. Types: distance / revolute / prismatic / weld. Attachment: `localAnchorA/B` (body local; default COM). Authored via `Joint.addDistance` / `addRevolute` / `addPrismatic` / `addWeld`.

At `entityIdWidth` 16 the pair is one packed `Uint32`: `(entityA << 16) | entityB`. At width 32 the same slot stores `entityA` and `entityB` as two `Uint32` columns, so an id past 65535 does not alias. The joint slot free-list stays `Uint16` either way.

A prismatic joint does not spin. `axisAngle` is stored in the weld `linearHertz` column, translation limits reuse `lowerAngle` / `upperAngle`, and `maxMotorForce` reuses `maxMotorTorque`. The axis is A's own (it turns with A) and passes through A's anchor; B's anchor slides on it, and the limits are the distance between the two anchors along it. `worldAnchorX/Y` puts both anchors at one point, so the slider starts at 0. Wheels stay `addRevolute` plus `motorSpeed`.

Weld create captures current relative rotation (`localFrameB.q = qB⁻¹ qA`) so angled parts stay put; identity frames would snap both bodies to the same world angle.

Despawning an entity removes its joints, after `onDespawned` (which can still read them), so the entity spawned next into that index starts with none. `Joint.removeAllForEntity(i)` is for cutting them while the entity lives.

### Dense active list

Physics sync iterates the dense active list (`activeIndices` / `activeCount`), not `0 .. maxJoints`.

**Thread safety:** atomic free list + a short lock on add/remove (a worker that finds it taken spins briefly, then sleeps until it is free).

**Capacity:** `maxJoints` up to 65535; Box2D's joint table is sized from it (N-310).

### Sync

`weedjsPost.syncJoints` after `syncBodies` and `drainCommands` (pose commands land on Box2D bodies before weld create): create/destroy/recreate Box2D joints via `create*_joint_local`. Change detection uses `Joint.revision`, not float fingerprints: its low half counts the joints made in and removed from the slot, its high half the changes to a live one. `Joint.update` of a limit, a motor, a length or a spring changes the live Box2D joint, which keeps its impulses, and does nothing when the values are the ones it has, so a wheel's motor can be set every frame. New anchors or a new `axisAngle` make the joint again. Live WASM handles tracked via a dense list (no full `maxJoints` sweep). Failed creates (`handle === -2`) retry only after the slot is made again.

### Break thresholds

`Joint.addDistance` / `addRevolute` / `addPrismatic` / `addWeld` accept `forceThreshold` / `torqueThreshold` (default `Infinity` — never breaks). On successful create, `weedjsPost` wires them via `joint_configure(handle, weedJointIndex, forceThreshold, torqueThreshold)`. When Box2D reports the joint exceeded a threshold, `weedjsPost` destroys the WASM joint and publishes a **joint-break ring** (`box2dJointBreakRing`) record. The logic worker that reads it takes the joint out of the pool, as `Joint.remove` does, before any callback. Logic workers other than worker 0 drain the ring only when at least one entity type has **`JointBreakListener`**; they dispatch `GameObject.onJointBreak(jointIndex, entityA, entityB)` only to listening types on A and/or B (same worker-partition + generation rules as contacts). Hits stay on `CollisionListener`; breaks use `JointBreakListener`. Demo: **Weld Break** scene (`demos/weldBreakScene/weldBreakScene.js`) — welded stacks + particle burst on snap.

### Explosions

`Box2d.explode({ x, y, radius, impulsePerLength, maskBits })` or positional `(x, y, radius, impulsePerLength, maskBits?)` enqueues a radial impulse (`Box2dCommandRing.enqueueExplode`); the physics worker applies it via `PhysicsWorld.explode` with `falloff = 0.5 * radius`. Non-finite values / `radius <= 0` are a no-op — a number passed as the first argument used to destructure into `undefined` and write **NaN** into the command ring, which Box2D turns into a melted solver (`contact buffer exceeded`, bodies at NaN, objects vanish). WASM correctness: `tests/node/worldExplode.wasm.test.js`. `Box2d.getMovedBodies()` returns live SAB views of entities that moved last physics step.

---

## Physics memory (`physics.wasmMemoryMB`)

Box2D and LiquidFun run in one WebAssembly memory, shared by the physics worker and its helper threads,
and every Weed worker reads body poses straight out of it. `physics.wasmMemoryMB` sets its size:

```js
static config = {
  physics: { wasmMemoryMB: 256 },
};
```

- Whole megabytes, from 16 to 2048. The default is **128 MB**, enough for every demo and bench scene the
  engine ships. A value outside the range, or not whole, is clamped and rounded, with one console warning.
- It is read once, when the physics worker starts, and the memory never grows while the scene runs: every
  worker binds its views onto it at boot, and a memory that grew would put new allocations where those
  views cannot see them. A scene swap that keeps the physics worker keeps its size.
- The whole size is committed when the scene starts, whether the scene uses it or not, so don't set it far
  above what the scene needs.

**What lives there.** Box2D's world (bodies, shapes, contacts, joints, the broad-phase tree, the solver's
scratch), LiquidFun's particle buffers, Weed's per-body tables (pose, velocity, sleep, the moved list, the
event and query buffers), one stack per physics helper thread, and the allocator's slack.

**Sizing it.** Run the scene at its busiest, open the debug UI's Memory tab and read **Box2D WASM peak**:
the highest point Box2D's memory reached. Set `wasmMemoryMB` to the peak × 1.25, rounded up. The physics
stats publish the same number as `MEMORY_PEAK_KB`. When the peak passes 90 % of the size, the physics
worker warns once in the console.

**Running out.** Box2D stops, and the scene shows "Box2D ran out of memory: physics.wasmMemoryMB is N MB.
Raise physics.wasmMemoryMB in the scene config". Physics does not resume: raise the size and reload.

**Measured** (2026-10-24, `tests/bench/box2dMemorySurvey.mjs`; peak after an 8 s run, 15 s for the churn
scenes; the size is the peak × 1.25 on the 16/32/48/64/96/128/192/256/… ladder):

| Scene | Bodies | Contacts | Peak | Size |
| --- | ---: | ---: | ---: | ---: |
| SteadyCombatScene | 204 | 0 | 2.9 MB | 16 MB |
| SpawnStormScene (churn) | 542 | 0 | 4.9 MB | 16 MB |
| ConstraintBoxScene (4,096 joints) | 2,504 | 5,925 | 11.4 MB | 16 MB |
| LiquidFunQueryStressScene | 4 | 0 | 16.2 MB | 32 MB |
| WaterAndBoxesScene | 4,006 | 12,407 | 19.0 MB | 32 MB |
| BadPiggiesScene (65,534 LiquidFun particles of capacity) | 753 | 0 | 29.3 MB | 48 MB |
| BoidsScene | 40,000 | 0 | 31.2 MB | 48 MB |
| GearChainScene | 5,001 | 33,468 | 42.4 MB | 64 MB |
| CompoundFixtureSpatialScene | 6,000 | 0 | 48.5 MB | 64 MB |
| BallsScene, 4 physics threads (1 thread: −0.1 MB; 32: +2.0 MB) | 9,004 | 31,156 | 54.3 MB | 96 MB |
| MovedBodiesStillScene | 60,000 | 0 | 57.0 MB | 96 MB |
| PredatorScene | 17,572 | 24,112 | 60.2 MB | 96 MB |
| MovedBodiesAwakeScene | 60,000 | 0 | 70.9 MB | 96 MB |
| BallsHeavyStressScene | 12,004 | 42,916 | 89.7 MB | 128 MB |

Roughly: 2.7 MB fixed, about 1 KB per body (0.7 asleep to 1.2 awake), 1 to 1.8 KB per contact (Box2D's
arrays double, so the peak steps up), about 0.4 KB per LiquidFun particle of capacity, and about 70 KB per
physics thread. Joints cost less than contacts. The peaks are the same at any FPS: they follow what the
scene allocates. A dense pile of 60,000 bodies needs several hundred MB; measure it.

## GC and allocations (physics worker)

- Hot pose/vel/sleeping bound to WASM HEAP (`bindBox2dHotFields`) — not allocated in Weed SoA.
- Display pose publish copies dense-body `x/y/rotC/rotS` into pre-bound `poseData` typed views (no per-step heap objects).
- Command ring handlers hoisted once in `weedjsPost` (no per-step `{}`).
- Joint sync uses typed arrays + revision ints only; no per-joint heap objects in the hot path.
- Contact callbacks: logic drains the contact ring; begin/end apply helpers are instance methods (no per-frame closures).

---

## Worker stats

Written to per-worker stats SABs via indices in `src/util/workersUtils.js`. DebugUI Performance tab shows **Step** (`STEP_MS`) first after the worker name, then **FPS**.

| Key       | Meaning                                                                                                                                                                                                                                                                                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FPS`     | How often the loop woke up: `1000 / ms` between the start of this tick and the start of the previous one. The Performance tab averages the last 60 samples. Backpressure skips are cheap wake-ups and pull the average up. Not `1000 / STEP_MS`.                                                                                                                        |
| `STEP_MS` | Wall ms for that frame’s work only (not idle to next rAF/`fixedFps`). Physics: around `weedjsDoStep`. Other workers: around `AbstractWorker.update()`. Main: around `Scene.updateInternal()` (`Scene.mainStepMs`). Audio: worklet `process()` wall ms (`SoundManager` process SAB). Load% is this number against 16.7 ms (a 60 Hz frame), not against the measured FPS. |
| `MSG_MS`  | Time spent handling incoming messages this frame (ms); see `AbstractWorker`                                                                                                                                                                                                                                                                                             |

Physics-only fields on `physicsStats` (`PHYSICS_STATS`):

| Key                                          | Meaning                                                              |
| -------------------------------------------- | -------------------------------------------------------------------- |
| `BODY_COUNT`                                 | Nested weedjs: dense Box2D bodies after `syncBodies`                 |
| `JOINT_COUNT`                                | Nested weedjs: `world.getJointCount()` (WASM joint table high-water) |
| `CONTACT_BEGIN` / `CONTACT_END`              | Box2D contact begin/end event counts this step (`EVENT_HEADER`)      |
| `SENSOR_BEGIN` / `SENSOR_END`                | Box2D sensor begin/end event counts this step                        |
| `WEED_JOINTS`                                | Dense active count from Weed `Joint` SAB (when joints enabled)       |
| `COMMAND_OVERFLOW_TOTAL`                     | Commands dropped by a full MPSC command ring (cumulative). The first drop also warns once: raise `physics.commandRingCapacity` |
| `CONTACT_DROPPED` / `SENSOR_DROPPED`         | WASM export drops + contact-ring overrun counter                     |
| `HEAP_USED_KB` / `HEAP_HIGH_WATER_KB`        | Box2D's live bytes (dlmalloc `uordblks`), and their highest value this session |
| `MEMORY_PEAK_KB`                             | The highest point Box2D's memory reached: static data, stacks and heap, fragmentation included. Size `physics.wasmMemoryMB` from this |
| `BODY_SYNC_*` / `JOINT_SYNC_*` / `COMMAND_*` | Nested subphase timings and change counts                            |

With capped FPS (~60), prefer **Step** over FPS to compare worker load. Every worker also writes `WAIT_MS` (wall ms blocked on a sibling inside the step) and `IDLE_MS` (wall ms between frames, not part of `STEP_MS`). Layout and strides: MEMORY_STRUCTURE.md, section 11.

---

## Config assumptions

- **`settings.gravity.x` / `y`** are expected to be real numbers. Avoid leaving them `undefined` if your scene merges partial config; missing values can propagate **NaN** into integration.

---

## AbstractWorker message queue (shared concern)

All workers extend `AbstractWorker`. Incoming `onmessage` uses an **array queue** drained synchronously (with `await` inside handlers preserved), instead of chaining a new `Promise` per message. That reduces **microtask / Promise churn** under bursty messaging.

Inter-worker `handleWorkerMessage` attaches `_fromWorker` **in place** on object payloads when possible, avoiding `{ ...data }` copies.

See `src/workers/abstractWorker.js`.
