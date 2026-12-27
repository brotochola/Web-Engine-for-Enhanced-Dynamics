# Physics pipeline

WeedJS runs **Box2D 3.2.0** (the real C library, compiled to WebAssembly with SIMD and threads) in the scene's physics worker when `config.physics.enabled` is not `false` (the default). `Transform.x/y/rotation/rotC/rotS` and `RigidBody.vx/vy/angularVelocity/sleeping` are columns in Box2D's own memory, which it writes as each step ends: every worker reads them there, and nothing is copied between the engine and the solver each frame. They are for reading: what moves a body is a setter (`this.x = …`, `this.setVelocity(…)`, or by index `RigidBody.setVelocity(i, …)`; [Forces and impulses](#forces-and-impulses)). **The facing is `Transform.rotC` / `Transform.rotS`** (the cosine and sine Box2D keeps); `Transform.rotation` is an angle derived from them (atan2), for convenience: hot code should not call `Math.cos/sin(rotation)`. The `rotation` setter takes radians; `setRotationCS(c, s)` writes the same from a unit direction, with no trig (an entity facing its velocity: `this.setRotationCS(vx / speed, vy / speed)`). For a body the angle follows after the next step. What gets drawn is the pose physics published after its last step, never a body halfway through one.

Scenes that never need a solver set `physics.enabled: false` and load no WebAssembly — see [Scenes without Box2D](#scenes-without-box2d).

The bundles carry the physics worker and its WebAssembly inside them: there is no separate file to host.

This page is about the **pipeline** (step, contacts, joints, the rules they keep).

Related: [Spatial hashing & neighbors](./SPATIAL_HASHING.md), [Workers architecture](./WORKERS_ARCHITECTURE.md), [Memory structure](./MEMORY_STRUCTURE.md), [LiquidFun fluids](./LIQUIDFUN.md).

---

## Scenes without Box2D

`config.physics.enabled` defaults **true**. `false` starts no physics worker and loads no WebAssembly.

```js
static config = {
  physics: { enabled: false },
};
```

`this.x` and `Transform.x|y|rotation|rotC|rotS` then live in a shared buffer of the engine's own (`Transform.x` is a `Float32Array` either way), and every entity is drawn the way a sprite with no `RigidBody` is drawn in a physics scene.

These need physics on: `RigidBody`'s velocities (`vx`, `vy`, `angularVelocity`, `sleeping`), `Collider`, `Joint`, `LiquidFun`, `Box2d.query*` and `Box2d.explode`. The `Box2d` calls throw `physics worker absent` in a scene without it.

Having no bodies does not turn physics off: a scene with the default and no body still starts the physics worker.

The `bunnyMarkScene` demo sets the flag.

---

## RigidBody / Collider composition

Box2D always attaches **shapes to a body**. WeedJS maps ECS components like Unity:

| Components               | Box2D body                                     | Contacts / rays (Box2D) | Notes                                                                                                               |
| ------------------------ | ---------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **RigidBody + Collider** | Dynamic or static (`RigidBody.static`) + shape | Yes                     | The usual case                                                                                                      |
| **RigidBody only**       | Body **without shapes**                        | No                      | Solver still integrates `vx/vy`, damping, gravity, joints. Ghost projectiles / flight FX. Unit mass when shapeless. |
| **Collider only**        | **Implicit static** body + shape               | Yes                     | Walls, triggers, occluders. No force response.                                                                      |
| **Neither**              | No Box2D body                                  | —                       | Transform (+ optional sprite bounds in spatial)                                                                     |

What the components do to the body, at the next physics step:

- An active entity has a body when its `RigidBody` or its `Collider` is active.
- RigidBody only: a body with no shape. Collider only: a static body with the collider's shape. Both: a dynamic body (or a static or kinematic one) with the shape.
- A collider shape set on a shapeless body adds the shape to it.
- The Collider turned off while the RigidBody stays: the shapes go, and the body keeps moving.
- Spawn, despawn and a save restore rebuild the body when **either** component is present.

**From game code:**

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

A visible MESH body needs no fixture pool:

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

`replacePolygons` / `replacePolygonsFlat` take their fixtures from the scene's `ColliderFixture` pool (`physics.maxFixturePoolSize`, below), and the body's shapes are rebuilt at the next physics step. Going back to one shape (`makePolygon`, box, circle; or leaving a chain) removes the other fixtures from the body. A body that already has one shape is resized in place (its contacts carry over). Mass is the sum of fixture areas. Contacts still key by entity. `Ray` / spatial / debug walk every fixture. Walls (`shadowCaster.setWall()`, with `lighting.walls`) walk the fixtures too: a compound body stops light at its outline (see "Walls of compound bodies" in bible_of_weed_js.md).

A SharedResource (one writer per field) pins its owner with `forceProcessOnLogicWorker: 1` so only logic worker 1 runs that entity’s `tick` / callbacks / `onSpawned`.

Solid fill is a **render** component: `MeshRenderer` + a config layer with `kind: LAYER_KIND.MESH`. The fill goes by `MeshRenderer.layerMask` (not `Collider.layerMask`). An explicit mesh (`setMesh` / `setPolygon` / `setPlane` / `setRope`) is the draw. Otherwise it fans the fixtures, else the primary polygon / box (two triangles) / a regular 8-gon drawn for a physics circle. Circle physics stays a true circle. Tint multiplies an optional atlas tile (`setTexture` + `setTileWorld` / `setTileLocal`). `visualOutset` grows only the collider fill. A MESH layer with a look shader draws in world space into one render texture, so a following camera does not make it pack its meshes again. The fill stands where the collider does, its offset included. Cost: a frame where only poses change uploads only the poses; a change of tint, alpha, texture or tile rewrites only the paint; `visualOutset`, `setLayer` and a new size, shape or offset of the collider rebuild that entity's fill; `setVertices` and a same-size `setMesh` / `setRope` rewrite only that mesh's corners. Look assets may be `{ webgl: '….frag', webgpu: '….wgsl' }`; the scene fetches the one for the active renderer backend.

Scene knob: `physics.maxFixturePoolSize` (default `0`, same opt-in as `maxJoints`). This is the **global** extra-convex-shape pool for the whole scene, not “per body”.

Collider and RigidBody setters reach the body at the next physics step. Those made inside `onSpawned` are gathered and sent once the hook returns, so a box still 0×0 halfway through the hook never makes a body, and a step never pairs a respawned entity with the body of its previous life.

Body type: `RigidBody.static` makes a static body, `RigidBody.kinematic` (`entity.isKinematic`, spawn key `isKinematic`) a kinematic one, else dynamic; the two flags exclude each other. `moveKinematicTo(x, y, rotation)` gives the body the velocity that brings it to that pose by the end of the frame's physics steps, and zeroes it after them; physics keeps the last target of the frame, and a paused frame places the body there. A kinematic child of a `transform.parent` tree is driven the same way to the pose its parent will have at the end of the steps; an ancestor's teleport places it.

A Collider always makes a Box2D body: there is no collider that only the spatial grid knows (dynamic bodies would tunnel through such walls).

`setVelocity` works on any entity with a body (RigidBody-only included). On a Collider-only static body velocity commands do nothing.

Which commands a step takes: each logic frame marks where its commands start, stamped with when the frame began. A step on the display's refresh takes a frame's commands only once that frame began half a frame or more before the step's own frame; a newer frame's commands wait for the next step. So a step takes the whole logic frame of the refresh before and nothing of the one running beside it: a body moved by `this.x = …` every tick moves a tick a step. A fixed-rate or `noLimitFPS` frame and a save restore take every command.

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

Do not fake a one-shot kick with `addAcceleration`: how long it stays applied depends on how many physics steps run before the next tick, so the same jump can be four times higher on a hitch. `angularAccel` is an angular acceleration in rad/s² (it is multiplied by the body's inertia).

Units are WeedJS units: pixels, seconds, and the mass Box2D solves with (`RigidBody.mass`, from the collider area unless you set it). An impulse is mass × px/s, a force mass × px/s². `applyImpulse(0, -650 * this.rigidBody.mass)` is the same jump as `addVelocity(0, -650)`.

Static bodies ignore all of these. `fixedRotation` bodies ignore the turning part.

**Teleports.** `this.x`, `this.y`, `this.rotation` and `setPosition` write the columns and send the body there; the
next physics step starts from it. Physics steps while logic runs, and at the end of each step it writes every moving
body's pose over those columns: until it has applied your write, reading the value back in the same frame may give
the body's newer pose from physics instead of yours. Each setter sends only what it changed (`this.x = a` keeps the
body's y), so two setters in a row never undo each other. The velocity setters work the same way: `this.vx = a` keeps
the body's vy (its gravity included). A write computed from a read, `this.vx = this.vx * 0.9`, reads a value physics
may be replacing as you read it; `scaleVelocity(0.9)` and `addVelocity` apply the change to the body's own velocity.

**By index, the setters too.** Physics reads none of the columns it writes: `RigidBody.vx[i] = 0` or
`RigidBody.sleeping[i] = 0` never reaches the body, and the next step writes over it. `RigidBody.setVelocity(i, vx, vy)`,
`setVx`, `setVy`, `setAngularVelocity`, `addVelocity`, `scaleVelocity` and `setAwake` do by index what the entity's own
methods do, and so do the component's setters (`this.rigidBody.vx = v`). The accelerations are the other way round:
`RigidBody.ax[i] += ax` is how a tick pushes a body, and physics reads them each step.

**In a spawn** (its config's keys, then `onSpawned`) the setters only write the columns: the body is made after it, where
the spawn left the entity and with the velocity it left.

---

## Time scale

`clockData` is one `Float32`, default `1`. `Time.scale` writes it. `0` is a hitstop. A non-finite write is read back as `1`. A negative write is read back as `0`. A value above `4` is read back as `4` (`MAX_TIME_SCALE`).

Every worker multiplies the sim step (`deltaTime` and `dtRatio`, and the accumulated sim clock) by that value. Physics does the same to the seconds it steps, after the 1/20 s hitch cap. A frame longer than 1/30 s (a scale above 2 at 60 Hz, or `fixedFps` under 30) is split into up to 4 equal steps of at most 1/30 s, each an ordinary Box2D and LiquidFun step, so physics keeps pace with the scaled clock; contact events come out of every step, poses once per frame. Past 4 steps (a long hitch at scale 4) the frame is cut short. `Scene.update` and the sun day-cycle receive the scaled step. Free-cam uses the wall step.

Wall `STEP_MS` and FPS stay on `performance.now()` around the work. They do not become the scaled step. Keyboard, mouse, gamepad, and the audio mixer are not multiplied. `GameEngine.pause()` still freezes workers; it is not a time scale.

```javascript
WEED.Time.scale = 0.25; // slow motion
WEED.Time.scale = 0;    // hitstop
WEED.Time.scale = 1;
```

## Responsibilities (per frame)

1. **Box2D step** — advances the bodies, and writes `Transform.x/y/rotation/rotC/rotS` and `RigidBody.vx/vy/angularVelocity/sleeping`, columns in its own memory. World `maximumLinearSpeed` clamps in the solver. Body damping: `linearDamping` / `angularDamping`. Before the step, physics keeps the previous pose in `RigidBody.px/py/pRotation`. After the step, it **publishes** every body's pose for drawing (below).
2. **Contacts** — Box2D owns the narrow phase; a fixture's friction is `Collider.friction`.
3. **Joints** — the engine's `Joint` pool (`addDistance` / `addRevolute` / `addPrismatic` / `addWeld` with body-local anchors) is synced to Box2D's joints each step. A prismatic joint does not spin: `axisAngle` is stored in the weld `linearHertz` column, translation limits reuse `lowerAngle` / `upperAngle`, and `maxMotorForce` reuses `maxMotorTorque`. Cap: `physics.maxJoints`, 65535 at most (the Joint lists hold 16-bit indices); Box2D's joint table is sized from it. Wheels stay `addRevolute` plus `motorSpeed`.
4. **Stats** — counters and timings for the debug panel.

The worker does **not** build the spatial grid and it does **not** read the neighbor lists. Spatial lists are visual range for logic, lights, and `Ray`. Box2D owns contacts.

### Display pose publish

Box2D's memory changes during the solver's substeps, so nothing draws from it directly. After each step physics copies every body's pose (`x`, `y`, `rotC`, `rotS`) into one of six shared slots and stamps it. Pre-render draws the newest slot whose step began half a frame or more before its own frame: the step of the refresh before (with `preRender.interpolation: true`, a blend of the last two). Physics never writes a slot pre-render or the renderer still holds: when none is free it skips that publish (the simulation keeps running, and the next publish carries the latest pose), so a sprite never jumps back to an older pose. Attached decorations, the walls' light sweep, the debug colliders and the compute layers use the same published poses. Before the first publish, a body is drawn from `Transform`.

The published pose is the one Box2D applied, not what logic wrote into the columns: a teleport (`this.x = …`) shows once physics has moved the body there, never a step early. A body moved by `this.x = this.x + …` every tick reads back what logic wrote. A body physics moves (by velocity or a contact) that logic also writes is written by both: the last to write wins.

#### Physics at 30 steps a second, drawn at 60

A scene whose time goes into physics can step it half as often and still move smoothly on the screen: pre-render draws
each body between physics' last two steps.

```javascript
static config = {
  physics: { fixedFps: 30 }, // a step every 33 ms, whatever the display's rate
  preRender: { interpolation: true }, // each drawn frame blends the last two steps
};
```

The Predator demo at `?crowd=4` took 11 to 15 % less CPU time a drawn frame, every thread added up, and 24 to 29 % less
with `logic.fixedFps: 30` and `spatial.fixedFps: 30` as well. What changes in a scene:

- **Stacks and joints are softer**: the solver's sub-steps are twice as long. `physics.subStepCount: 8` (the default is 4)
  makes them as short as at 60; the solver then costs what it cost at 60 and the saving left is the collision detection's.
- **A body is drawn up to one step behind the simulation**, 33 ms instead of 17.
- **With logic at 30 too**, `tick` runs half as often, with a `dtRatio` of 2, and an entity without a body moves on the
  screen 30 times a second: the blend is between physics' poses, and nothing blends a `Transform` that logic writes. Leave
  logic at the display's rate when such entities are in view. Bullets and particles keep their own rate (the misc
  worker's).
- **Pushes on bodies need no change**: an acceleration or a force holds until the body's next tick, and an impulse happens
  once. A force on water does: `LiquidFun.applyForce` is for the next step, so at 60 ticks and 30 steps a second two of
  them land in one step that lasts twice as long, and the push doubles. World gravity and `LiquidFun.setRadialGravity`
  act on every step and stay right.

#### The camera follows the drawn pose

A follow (`Camera.follow`, `Camera.followEntity`) is eased once a drawn frame, toward the followed entity's drawn pose
(a body's published pose, else its `Transform`): the view's centre moves toward it, past the deadzone, plus the
look-ahead, by `k = 1 − (1 − smoothing)^(dt / 16.67 ms)` (`dt`: sim ms since the last drawn frame, at most 100), so a
smoothing closes the same share of the way a second at 60 Hz and at 144 Hz, and 1 locks the view on the entity. The
sprite and the view always read the same pose, so a skipped publish holds both. The same step eases zoom toward
`targetZoom` about the view's centre, and holds an unturned view to the world bounds.

The look-ahead's velocity follows the drawn frames too: a body's `RigidBody` velocity through a 50 ms filter; for an
entity without a body (or a scene without physics), its drawn motion. `lookAheadSec` is seconds of that velocity: `1` at
fall speed (`vy` ~ gravity) is thousands of pixels of lead, not a "bit of padding".

The getters (`Camera.x/y/zoom/centerX…`) and the screen helpers (`isOnScreen`, `worldToScreen`, `screenToWorld`,
`getViewportBounds`) read the view that was drawn, on every thread, so `CameraInOutListener` enter and exit match the
screen. A position set (`centerOn`, `setPosition`, the `x`/`y` setters, `clearFollowTarget`) or a zoom snap (`setZoom`,
the `zoom` setter) is read back at once, and the next drawn frame snaps to it. A set starts from the drawn view, so a
`setZoom` during a follow keeps the drawn centre.

Speed zoom: write `Camera.targetZoom` (every tick if it changes) with the follow on. `setZoom` every tick snaps zoom and
fights the ease.

### Soft contact knobs

`physics.contactHertz` (default 30) and `physics.contactDampingRatio` (default 0.7) are passed to the Box2D world as its soft contact spring, and `physics.contactSpeed` (default 1000) caps the push-out speed. For stability also tune `subStepCount`, `linearDamping`, and `angularDamping`.

### Collider shape types

| Value | Name    | Notes                                                                                                                                        |
| ----: | ------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
|   `0` | Box     | Box2D box (`width`/`height` local AABB); rotates with `Transform.rotation` unless `fixedRotation` / static                                   |
|   `1` | Circle  | Uses `radius`                                                                                                                                |
|   `2` | Polygon | Convex polygon: local verts/normals via `Collider.makePolygon`, max 8 verts; oriented by `Transform.rotation`.                               |
|   `3` | Chain   | One-sided polyline via `Collider.setChain`. Open chains treat the first and last points as ghosts. Opt-in `physics.maxChainPoints`. No mass. |

The values are `ShapeType.Box`, `ShapeType.Circle`, `ShapeType.Polygon` and `ShapeType.Chain`.

**Polygon skin.** On a Polygon (primary or compound fixtures), `Collider.radius` is the Box2D polygon radius: a rounded border around each hull, `0` = sharp. Set it **after** the shape is a polygon (`makePolygon` / `replacePolygons*`, then `collider.radius = 1`); a radius left from a circle is cleared when the shape becomes a polygon, and a polygon keeps its skin across re-shapes. Box2D weighs a skinned polygon by its vertices pushed out by `1.412·r`, so the engine divides `RigidBody.mass` by that area and the body still weighs `RigidBody.mass`. The skin is physics-only: Weed's own rays, spatial queries and `pointInCollider` test the sharp hull. Small skins (about 1 px) seal seams between neighbouring triangles against fast particles.

The default is `0` (sharp hull). There is no scene or engine config key for it: the only control is `collider.radius`, per entity, in the same units as the other collider sizes. Fixtures of a compound polygon all use the entity's one radius. Negative values count as `0`. The Box2D body is built with this radius whenever its polygon shape is created or replaced.

```javascript
// in onSpawned(): make it a polygon first, then add the skin
Collider.makePolygon(this.index, [0, 0, 20, 0, 20, 20, 0, 20]);
this.collider.radius = 1;
```

Inertia (synced from the collider's geometry):

- Circle: `I = 0.5 * m * r²`
- Box: `I = m * (w² + h²) / 12`
- Polygon: shoelace area mass; inertia about centroid (Box2D-style)
- Static: `invInertia = 0`

`angularDamping` is Box2D body angular damping. Sprite facing follows the **published** display pose. Spin settle uses `Collider.friction` + `angularDamping`.

### Sleeping

Box2D owns sleep. The scene has one knob:

| Knob       | Default | Role                                                                  |
| ---------- | ------- | --------------------------------------------------------------------- |
| `sleeping` | `true`  | Box2D's world sleeping. When `false`, dynamic bodies never sleep.     |

```javascript
physics: {
  sleeping: false,
}
```

`RigidBody.sleeping` follows Box2D (the debug Sleeping overlay and cell sleep read it); `this.setAwake(false)` puts a body to sleep, with those it touches, and `this.setAwake()` wakes it. Statics can still mark spatial cells “asleep.” Per body: `RigidBody.sleepThreshold` (below).

An acceleration, a force, an impulse, a teleport or a nonzero velocity set (`setVelocity`, `angularVelocity`) wakes the body by itself; a zero velocity on a sleeping body does nothing.

World `maximumLinearSpeed` (scene `physics.maximumLinearSpeed`) clamps in the solver.

### Collision filtering

Box2D sees the same rules WeedJS stores on `Collider`:

1. **`collisionGroupIndex`** (Int32): same nonzero group — negative skips, positive always collides (overrides mask).
2. Else **`collisionLayer` / `collisionMask`**: mutual bit checks.

See [Collision Filtering](./bible_of_weed_js.md#collision-filtering) in the bible.

### Triggers

`Collider.isTrigger = 1` makes a collider a sensor: it reports its contacts (`onCollisionEnter`, `onCollisionExit`) and blocks nothing. Bodies and `BulletPool` bullets go through it, from outside and from inside; `Ray` queries still meet it. Changing `isTrigger` or `enableHitEvents` on a live entity makes its body again with the new setting, keeping its velocity.

### Restitution & contact hits

- **`Collider.restitution`** — Box2D bounce coefficient (`0..1`, typically). Applied when the body is made and at the next step after `Collider.friction` or `restitution` changes.
- **`Collider.enableHitEvents`** — opt-in per-shape hard-impact events (creation-time property: changing it on a live entity makes the body again, with its velocity; so does `Collider.isTrigger`). When enabled and the impact speed exceeds the world **hit-event threshold** (`physics.hitEventThreshold`), Box2D emits a contact-hit event.
- Hits are drained from a dedicated **contact-hit ring** (separate from the begin/end contact ring) by each logic worker and dispatched to `GameObject.onCollisionHit(otherIndex, px, py, nx, ny, approachSpeed)` on entities with a `CollisionListener`. Same worker-partition + generation-validation rules as begin/end contacts.

### Per-body sleep threshold

**`RigidBody.sleepThreshold`** overrides Box2D's default linear-velocity sleep threshold for that body; `0` (default) leaves Box2D's global default in place. It can be set on a live body too, independently of the scene-wide `sleeping` on/off knob above.

### Scene `physics` config: substeps

- **`subStepCount`** — Box2D solver sub-step count per physics tick. Raise for stiffer stacking / joints at higher CPU cost. Minimum `1`.
- **`awakeReorderInterval`** (default `30`; `0` turns it off) — every N steps Box2D puts its awake bodies back in body-id order: the same results, and the step reads memory in order (physics' step time about 12 % lower in a large crowd at 30). The reorder runs on the physics workers and is spread over a few steps: at 38 000 awake bodies the step that starts it pays about 1.3 ms for the bodies, and the next four about 0.5 ms each for the contacts.

Contacts for gameplay callbacks come from a **contact ring**: after each step physics publishes Box2D's begin/end (+ sensor) records as one batch, with each body's generation; each logic worker keeps its own read cursor, so physics never waits for logic. Records of a body's previous life and of inactive entities are dropped; a ring overrun clears the worker's pair state. `physics.contactRingCapacity` defaults to `'auto'`: when any registered entity has `CollisionListener`, the scene sizes both the contact and hit rings from its body pools (`4×` entities with `RigidBody` or `Collider`, rounded up in steps of `4096` up to `65536` and `65536` above, with an `8192` floor); without a `CollisionListener`, both stay at `256`. Pass an explicit number (`>= 256`) to override.

Commands from every logic worker (setters, impulses, teleports) go to physics through one shared ring, in order.

---

## Gameplay QueryAABB

On-demand Box2D broadphase query for entity ids (beside the spatial neighbor lists; it does **not** replace the spatial workers).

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
- Physics collects at most 512 bodies per query and stops looking once it has them. A query that reaches it warns once, and the bodies past it are not listed: query a smaller area. `castRayAll` reports one hit per shape the ray crosses, so a compound body can appear more than once.
- `castRayAll` reports four values per hit (`entity`, `fraction`, `hitX`, `hitY`).
- One query of each kind is in flight at a time across the whole game; concurrent callers take turns.
- Physics answers pending queries in its step, after it applied the frame's commands (a paused world still answers), and between steps: every query kind arms a wake, so a request posted after the step's service point is answered as soon as physics is idle instead of at the next frame. That time is the physics stat `QUERY_WAKE_MS`, outside `STEP_MS`; the time a burst of queries spends waiting for the caller's next one is a wait, not part of it.
- A burst of sync queries is drained in one go. In the step, after each answer physics spins, then sleeps up to 2 ms for the caller's next request, so one caller's stream of casts stays one burst (up to 1024 requests). In the wake it only spins about 0.1 ms; a later request is the next wake's. Many rays per tick: use `castRayClosestBatch`, one round trip for up to 4096.
- Optional `filter`: `{ categoryBits, maskBits }`, Box2D's query filter: a shape is found when its category is in `maskBits` and its own mask holds `categoryBits`. Defaults `1` (layer 0) and `0xFFFFFFFF`; a `0` in either finds nothing, as in Box2D and `Ray`.
- **A sync query makes logic wait for physics.** Physics steps while logic runs and does not wait for logic's frame.
  It answers between its steps and at one point inside each, never in the middle of the solver: a logic worker that
  asks while physics steps waits for the step to end, up to about one physics step a frame (48 LiquidFun queries a
  tick on a large fluid made logic wait about 5 ms a frame). With many queries a frame, or a heavy physics step, ask with the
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
const { GameObject, Box2d } = WEED;

// Sync: the answer now. If physics is mid-step, this logic worker waits for the step to end.
export class Mine extends GameObject {
  near = new Int32Array(32); // scratch for the answer: each worker's own is fine

  tick() {
    if (Box2d.overlapCircle(this.x, this.y, 40, this.near) > 0) this.despawn();
  }
}

// Async: logic goes on; `near` and `nearCount` change when physics answers, read in a later tick.
export class Radar extends GameObject {
  // Its fields carry state from one tick to the next: one logic worker runs every radar, so they stay on one object.
  static forceProcessOnLogicWorker = 0;

  near = new Int32Array(64);
  nearCount = 0;
  asking = false;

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
const { GameObject, Box2d, LiquidFun, RigidBody, Collider } = WEED;

const AHEAD = 0; // the game's own request ids
const AROUND = 1;
const WALLS = { categoryBits: 1, maskBits: 1 << 3 }; // made once, not per query

export class Dog extends GameObject {
  static components = [RigidBody, Collider];
  // `wet` is read in later ticks: one logic worker runs every dog, so the field stays on one object.
  static forceProcessOnLogicWorker = 0;

  wet = false;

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

The same pattern, for particle indices.

| Caller | API                                         | Blocking                    |
| ------ | ------------------------------------------- | --------------------------- |
| Logic  | `LiquidFun.queryAABB` / `rayCast`           | Sync (`Atomics.wait`)       |
| Main, logic | `LiquidFun.queryAABBAsync` / `rayCastAsync` | Async (`Atomics.waitAsync`) |
| Logic (an entity) | `LiquidFun.queryAABBNextFrame` / `rayCastNextFrame` | No wait: the entity's `onPhysicsQuery`, next frame (above) |

See [LiquidFun](./LIQUIDFUN.md). Demo: [`demos/liquidFunQueryScene`](../../demos/liquidFunQueryScene/liquidFunQueryScene.js).

With `debug.collectDetailedStats`, physics stats include `LIQUIDFUN_MS` (the fluid's share of the step). `BOX2D_MS` is the whole step's wall time.

---

## Mass, `invMass` and `invInertia`

Box2D owns contacts and the mass it solves with: the engine turns `RigidBody.mass` into a shape density (mass over collider area), so `mass` is what changes how a body moves. `invMass` and `invInertia` are derived columns kept for game code, such as impulse maths or the car demo's `inertia / mass` steering compensation; the engine writes them and does not read them.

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

Joints live in a **SharedArrayBuffer** pool (`Joint`), shared with main + workers. Types: distance / revolute / prismatic / weld. Attachment: `localAnchorA/B` (body local; default COM). Authored via `Joint.addDistance` / `addRevolute` / `addPrismatic` / `addWeld`. Despawning an entity removes its joints, after its `onDespawned`.

At `entityIdWidth` 16 the pair is one packed `Uint32`: `(entityA << 16) | entityB`. At width 32 the same slot stores `entityA` and `entityB` as two `Uint32` columns, so an id past 65535 does not alias. The joint slot free-list stays `Uint16` either way.

A prismatic joint does not spin. `axisAngle` is stored in the weld `linearHertz` column, translation limits reuse `lowerAngle` / `upperAngle`, and `maxMotorForce` reuses `maxMotorTorque`. The axis is A's own (it turns with A) and passes through A's anchor; B's anchor slides on it, and the limits are the distance between the two anchors along it. `worldAnchorX/Y` puts both anchors at one point, so the slider starts at 0. Wheels stay `addRevolute` plus `motorSpeed`.

Weld create captures current relative rotation (`localFrameB.q = qB⁻¹ qA`) so angled parts stay put; identity frames would snap both bodies to the same world angle.

Despawning an entity removes its joints, after `onDespawned` (which can still read them), so the entity spawned next into that index starts with none. `Joint.removeAllForEntity(i)` is for cutting them while the entity lives.

### Dense active list

Physics sync iterates the dense active list (`activeIndices` / `activeCount`), not `0 .. maxJoints`.

**Thread safety:** atomic free list + a short lock on add/remove (a worker that finds it taken spins briefly, then sleeps until it is free).

**Capacity:** `maxJoints` up to 65535; Box2D's joint table is sized from it.

### Sync

Each step, after the bodies and the frame's commands (so a teleport lands before a weld is made), physics makes, removes and remakes Box2D joints to match the pool. It finds what changed by `Joint.revision`: its low half counts the joints made in and removed from the slot, its high half the changes to a live one. `Joint.update` of a limit, a motor, a length or a spring changes the live Box2D joint, which keeps its impulses, and does nothing when the values are the ones it has, so a wheel's motor can be set every frame. New anchors or a new `axisAngle` make the joint again. A joint Box2D fails to make is tried again only after the slot is made again.

### Break thresholds

`Joint.addDistance` / `addRevolute` / `addPrismatic` / `addWeld` accept `forceThreshold` / `torqueThreshold` (default `Infinity` — never breaks). When Box2D reports that a joint exceeded a threshold, physics destroys the Box2D joint and publishes a record on the **joint-break ring**. The logic worker that reads it takes the joint out of the pool, as `Joint.remove` does, before any callback. Logic workers other than worker 0 drain the ring only when at least one entity type has **`JointBreakListener`**; they dispatch `GameObject.onJointBreak(jointIndex, entityA, entityB)` only to listening types on A and/or B (same worker-partition + generation rules as contacts). Hits stay on `CollisionListener`; breaks use `JointBreakListener`. Demo: **Weld Break** scene (`demos/weldBreakScene/weldBreakScene.js`) — welded stacks + particle burst on snap.

### Explosions

`Box2d.explode({ x, y, radius, impulsePerLength, maskBits })` or positional `(x, y, radius, impulsePerLength, maskBits?)` queues a radial impulse; the physics worker applies it at its next step with `falloff = 0.5 * radius`. Non-finite values and `radius <= 0` do nothing. `Box2d.getMovedBodies()` returns live shared views of the entities that moved in the last physics step.

---

## Physics memory (`physics.wasmMemoryMB`)

Box2D and LiquidFun run in one WebAssembly memory, shared by the physics worker and its helper threads,
and every engine worker reads body poses straight out of it. `physics.wasmMemoryMB` sets its size:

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

**Measured** in the engine's demo and stress scenes (peak after an 8 s run, 15 s for the churn scenes; the size is
the peak × 1.25 on the 16/32/48/64/96/128/192/256/… ladder):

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

The physics worker allocates nothing a step: the pose, the velocities, the published poses, the commands, the joints
and the contacts all live in typed arrays, and logic reads the contact ring with no per-frame closures.

---

## Worker stats

Each worker writes its stats to shared memory. The debug UI's Performance tab shows **Step** (`STEP_MS`) first after the worker name, then **FPS**.

| Key       | Meaning                                                                                                                                                                                                                                                                                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FPS`     | How often the loop woke up: `1000 / ms` between the start of this tick and the start of the previous one. The Performance tab averages the last 60 samples. Backpressure skips are cheap wake-ups and pull the average up. Not `1000 / STEP_MS`.                                                                                                                        |
| `STEP_MS` | Wall ms for that frame’s work only (not idle to next rAF/`fixedFps`). Physics: around its step. Other workers: around their frame's update. Main thread: around the scene's update (`scene.mainStepMs`). Audio: the worklet's `process()` wall ms. Load% is this number against 16.7 ms (a 60 Hz frame), not against the measured FPS. |
| `MSG_MS`  | Time spent handling incoming messages this frame (ms)                                                                                                                                                                                                                                                                                                                   |

Physics-only stats:

| Key                                          | Meaning                                                              |
| -------------------------------------------- | -------------------------------------------------------------------- |
| `BODY_COUNT`                                 | Box2D bodies after this step's body sync                             |
| `JOINT_COUNT`                                | Box2D's joint count (its joint table's high-water mark)              |
| `CONTACT_BEGIN` / `CONTACT_END`              | Box2D contact begin/end event counts this step                       |
| `SENSOR_BEGIN` / `SENSOR_END`                | Box2D sensor begin/end event counts this step                        |
| `WEED_JOINTS`                                | Active joints in the `Joint` pool (when joints are enabled)          |
| `COMMAND_OVERFLOW_TOTAL`                     | Commands dropped by a full command ring (cumulative). The first drop also warns once: raise `physics.commandRingCapacity` |
| `CONTACT_DROPPED` / `SENSOR_DROPPED`         | Events Box2D dropped, plus contact-ring overruns                     |
| `HEAP_USED_KB` / `HEAP_HIGH_WATER_KB`        | Box2D's live heap bytes, and their highest value this session        |
| `MEMORY_PEAK_KB`                             | The highest point Box2D's memory reached: static data, stacks and heap, fragmentation included. Size `physics.wasmMemoryMB` from this |
| `BODY_SYNC_*` / `JOINT_SYNC_*` / `COMMAND_*` | Timings and change counts of the step's phases                       |

With capped FPS (~60), prefer **Step** over FPS to compare worker load. Every worker also writes `WAIT_MS` (wall ms blocked on a sibling inside the step) and `IDLE_MS` (wall ms between frames, not part of `STEP_MS`). Layout and strides: MEMORY_STRUCTURE.md, section 11.

---

## Config assumptions

- **`physics.gravity.x` / `y`** (px/s²) are expected to be real numbers. Avoid leaving them `undefined` if your scene merges partial config; missing values can propagate **NaN** into integration.
