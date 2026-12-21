# LiquidFun fluids on Box2D 3

WeedJS fluids are **not** Google LiquidFun C++ pasted into Box2D. They are **`liquidfun-c`**: a from-scratch C17 particle system on Box2D 3's public C API, compiled into the same WebAssembly as the rigid bodies and stepped by the physics worker. Game code drives it with the `LiquidFun` API (commands on a shared ring) and reads it through shared views. Nothing is allocated on the step path.

Related: [Physics pipeline](./PHYSICS.md), [Particles](./PARTICLES.md), [Workers](./WORKERS_ARCHITECTURE.md), [Memory](./MEMORY_STRUCTURE.md).

---

## What this is

As in Google's LiquidFun, particles are a **module after the rigid step**: they find the fixtures near them and push impulses back onto the bodies; they are not bodies in Box2D's contact graph. Particles whose centers leave the scene's `worldWidth`×`worldHeight` are destroyed at the next physics step.

### Particle pose: shared views (like Transform)

The physics memory is a SharedArrayBuffer, and rigid bodies already read `Transform.x/y` straight out of it. The particles' `count` / `x` / `y` / `alpha` / `weight` / `flags` / `viscousScale` / `groupIndex` / **`userData`** / **`color`** (0xAARRGGBB) are read the same way: `LiquidFun.getViews()` returns them, **read-only**. Writes go through the command ring (the physics worker applies them before its next step). Mixing mixes **color**, never `userData`. A second, thin buffer keeps the emit fields the solver does not own (`tint`, `scale*`, `textureId`, `layerMask`, …).

### Rendering: sprite density vs buffer density

| Mode | Config | Path |
|------|--------|------|
| **Sprite density** | omit `densitySource` or `LAYER_DENSITY_SOURCE.SPRITES` | Each particle drawn as a sprite with the emit's texture (`_metaball` / `_lightGradient`) into the layer's density texture → the layer's look shader |
| **Buffer density** | `LAYER_DENSITY_SOURCE.LIQUID_FUN` | The renderer reads the particles' pose and tint straight from physics memory and adds a procedural soft disk per particle into the density texture → the same look shader. No texture/scale on emit. |

Prefer buffer density for large particle counts. The sprite path is still useful for soft disks that are not LiquidFun particles, or for layers that mix sprites.

**Pitfall (main thread FPS collapse):** `_lightGradient` is ~200×200. With a large emit `scale`, each particle becomes a huge soft quad. The GPU's fill time tanks while the main thread's `STEP_MS` stays tiny (the CPU step is cheap; the frame waits on the GPU). Prefer `_metaball` (small procedural atlas kernel) for sprite density, or `LAYER_DENSITY_SOURCE.LIQUID_FUN` (no atlas). Kernel `splat.radius` / layer `resolution` remain the main GPU knobs in buffer mode. Low `resolution` upscales with Pixi `scaleMode` (`LAYER_SCALE_MODE.LINEAR` default softens edges; `NEAREST` is blocky — not MSAA).

Enums: `LAYER_DENSITY_SOURCE` (`SPRITES`=0 \| `LIQUID_FUN`=1), `LAYER_SPLAT_FALLOFF` (`QUADRATIC`=0 active; `SMOOTHSTEP` / `GAUSSIAN` reserved). Look uniforms (`uCutoff`, `uRim`/`uFoam`, `uDepth`, `uBodyAlpha`, `uEdgeAlpha`) are documented in the [bible Layers](./bible_of_weed_js.md#look-shader-uniforms-dulcedelechewgsl--similar-fluid-looks) section.

See [bible Layers](./bible_of_weed_js.md) for the full config example. Demo: [`demos/liquidFunDemoScene`](../../demos/liquidFunDemoScene/liquidFunDemoScene.js).

### Group slabs (Google LiquidFun 1.1)

Groups are contiguous `[firstIndex, lastIndex)`. Removing particles keeps the order of the rest (no swap-with-last), and joining groups moves their slabs together. Membership for gameplay: loop the slab on the views — O(members).

| Group flag | Meaning (Google) |
|--|--|
| `SOLID` | A depth field, and particles pushed out on contacts **between groups** (contacts inside a group still exist) |
| `RIGID` | The slab moves as one: velocity from its centre of mass + ω. It rests on fixtures by a group impulse, not by per-particle collision |

Emit: `groupFlags` on `LiquidFun.emit`. Demo: **Y** ice = solid\|rigid box group + dynamic `Box` bodies.

`QueryAABB` / `RayCast` walk the cells their box touches (cell = diameter), not a full O(N) scan. The particles are sorted again at query time (same cells as last contact step if called right after physics).

---

## Units

WeedJS default: pixels as units (`lengthUnitsPerMeter: 100`), and no gravity (`{x:0,y:0}`): a scene that wants it sets `gravity` (or `physics.gravity`), e.g. `{x:0,y:980}` (9.8 m/s² at 100 px a metre). Radius, positions and gravity must use one unit system.

---

## Runtime flow

```
config.physics.liquidFun.enabled: true
  the physics worker creates the particle system once, at start

Scene.create
  LiquidFun.emit (few long-lived materials)   // queued on the command ring
  Floor / RigidBody spawn

physics worker, each step
  the frame's commands (create, emit, groups: rare)
  the rigid step, then the particle step
  the particles' pose, published for drawing

pre-render, then the renderer   // particles drawn as sprites, a density splat or a compute pack
```

The particle step runs whenever the system exists: nothing else turns on contact with fixtures.

`physics.liquidFun` (merged with the defaults and clamped when the scene starts):

```javascript
liquidFun: { enabled: false, radius: 10, maxCount: 10000, subSteps: 1, density: 1, strictContactCheck: false,
  viscousStrength: 0.25, tensileStrength: 0.2, dampingStrength: 1, /* …see the defaults */ }
```

`strictContactCheck` (default `false`, as in Google's LiquidFun): see "Body collision" below for what it does.

A scene sets `enabled: true` to create the system when physics starts. Do not also call `LiquidFun.createSystem` from `create()` (it destroys the previous system).

`LiquidFun.emit` boxes take a **centre and half extents**, as the engine's other boxes do. Group id **0 is valid**; `-1` means no group was made (no system, an inverted box, or the capacity is full) or the particles were made ungrouped.

---

## Flags

Google's contact-listener bits are not ported.

| `LIQUIDFUN_FLAGS` | Value | What it does |
|-------------------|------:|---|
| `WATER` | 0 | default fluid |
| `ZOMBIE` | 1<<0 | deferred delete |
| `WALL` | 1<<1 | infinite mass |
| `VISCOUS` | 1<<2 | extra tangential damping |
| `TENSILE` | 1<<3 | surface pull |
| `ELASTIC` | 1<<4 | group shape-match |
| `POWDER` | 1<<5 | granular extra repulsion |
| `SPRING` | 1<<6 | rest-length pairs at create |
| `BARRIER` | 1<<7 | with `WALL`: zero vel; neighbor pairs form a segment dam |
| `STATIC_PRESSURE` | 1<<8 | extra Poisson pressure so fluid does not vanish in a crack |
| `COLOR_MIXING` | 1<<9 | mix packed `color` with neighbor that also has the bit |
| `REPULSIVE` | 1<<10 | extra force vs particles in another group |
| `REACTIVE` | 1<<11 | one-shot spring/barrier pair recapture, then bit clears |

The bit values are **not** Google’s `b2ParticleFlag` layout (Google’s barrier is `1<<10`): use the `LIQUIDFUN_FLAGS` names.

Body collision is **not** a flag. Water particles hit fixtures by default.

Engine cap: `physics.liquidFun.maxCount` is clamped to **65535** (16-bit particle indices, `0..65534`; `0xFFFF` means none).

Not ported: fixture/particle contact filters. The particle step uses WebAssembly SIMD.

Emit is **explicit knobs**, not a named cookbook. `LIQUIDFUN_FLAGS` + per-call `viscousScale` / `tint` / `strength` / `trackGroup`. Game recipes (oil, dulce, jelly) live in the scene, not the engine.

**Viscosity:** `effective = viscousStrength * 0.5 * (scale[a] + scale[b])`. System baseline via `physics.liquidFun.viscousStrength` (default `0.25`) or `LiquidFun.setTuning`. Per-emit `viscousScale` stamps particles (default 1). Melt: `LiquidFun.setGroupViscousScale(id, scale)` bulk-stamps members.

**Groups:** Kept when `ELASTIC|SPRING`, or `trackGroup: true`, or `viscousScale != 1`. `lightRadius > 0` also forces `trackGroup` so the burst has a group id. Elastic and spring groups count as shape groups (in the stats); bookkeeping viscous groups do **not**. Ungrouped create returns **`-1`** (not `0`). List via `LiquidFun.getGroups()` (at most 256).

`LiquidFun.getGroupViews()` gives the groups' shared columns: `id, particleCount, first, last, groupFlags, viscousScale, x, y, vx, vy, angVel, angle`, plus `lightIntensity` (the I below) and `sqrtLightIntensity` (its root), which are **by group id**; the others are dense live slots.

**Lighting field:** per-emit `lightRadius` (px, as `LightEmitter.radius`): the group's intensity I is (lightRadius / 10)², and its reach is `lightRadius`. The renderer adds each lit group's particles into the lighting with \(I/(I+d^2)\) (world px); they do not take light slots. No shadows. Independent of compute `maxParticles`. `tint` is the light color. Fire density splat is a different kernel (`1 - d²`). Do not put fire compute particles on the oil layer to “fix” lights.

What is slow: a new **shape** group every mouse splash. Spray viscous blobs with `viscousScale != 1` keeps bookkeeping groups only.

System tuning knobs on `physics.liquidFun` (also `LiquidFun.setTuning`): `dampingStrength`, `pressureStrength`, `viscousStrength`, `tensileStrength`, `powderStrength`, `springStrength`, `staticPressureStrength`, `staticPressureRelaxation`, `staticPressureIterations`, `ejectionStrength` (default 0.5), `colorMixingStrength` (0.5), `repulsiveStrength` (1).

---

## Body collision

The solver follows Google LiquidFun 1.1's order (an algorithm port under its zlib notice, not pasted C++). Particles are **points** against fixtures: sprites may sit with their centers on the fixture.

Each particle **sub-step** (default `subSteps=1`):

1. The particles are sorted by grid cell (cell = one diameter), and contacts between particles are found over the sorted cells. Everything else that looks for particles near a place (barriers, pair capture, the queries) walks the same cells.
2. Contacts with fixtures come from one box query over the particles' swept cloud, shared with step 7. The contact weight is `1 - d/diameter` (it **can be > 1** inside a shape).
3. With `strictContactCheck: true`, contacts with fixtures that are not real (a probe along the normal that misses the fixture) are dropped. The default is `false`, as in Google's LiquidFun.
4. The flagged forces, in Google's order: reactive (pair recapture, then the bit clears), force, viscous, **repulsive**, powder, tensile, solid, **color mixing**.
5. Gravity; with `STATIC_PRESSURE`, a Poisson static pressure (Google's defaults: strength **0.2**, relaxation 0.2, 8 iterations); pressure, from the **critical pressure** `density * (diameter/dt)²`; damping on body contacts, then particle contacts.
6. Elastic and spring (after damping: they read the current velocities). Speeds are capped at `diameter/dt`. `RIGID` groups are damped as a whole against bodies and other groups (two `SOLID` groups exchange one impulse per pair, so ice does not nest). `BARRIER` pairs stop particles crossing them.
7. Collision with fixtures: a ray from each particle along its step; one that would cross a fixture is given the velocity that stops it just in front (a point, no radius offset). Then `RIGID` groups move as one.
8. Positions integrate: `position += dt * velocity`.

A lone particle on a static floor can rest (body-contact damping). Neighbor pairs with `SPRING` and/or `BARRIER` are captured when a box or circle is made (distance < 1.5×diameter). Springs ignore barrier-only pairs.

Create spacing `0` → **0.75 × diameter** (Google's particle stride). Collision is discrete: a particle that crosses a thin shape in one sub-step goes through it.

Not ported: destroy-oldest, contact listeners and filters, particle handles, polygon group fill.

`COLOR_MIXING` / `REPULSIVE` / `REACTIVE` follow Google 1.1.0's behaviour with WeedJS's bit numbers. `REACTIVE` is a **one-shot spring/barrier pair recapture**, then the bit clears — not acid / zombie-on-touch.

The particle step runs after the rigid step of the same frame, never beside it. The particle contact search runs on the Box2D threads when there are 4096 live particles or more, and gives the same contacts in the same order as one thread, so the fluid moves the same way on any thread count.

---

## Two particle types — mix only at render

| | `ParticleEmitter` | LiquidFun |
|--|----------|-----------|
| Create | `ParticleEmitter.emit`: the call's recipe, in shared memory | `LiquidFun.emit` → a command to physics → physics memory |
| Simulate | the vertex shader, from each particle's age | the physics worker's particle step only |
| Store | a row per call; no position on the CPU | physics memory (pos/vel/flags) + a **thin render buffer** |
| Render | its layer's own mesh, among the entities or at the layer's zIndex | the sprites' queue, a density splat or a compute pack |

The thin render buffer holds `physics.liquidFun.maxCount` particles, not `particle.maxParticlesPerThread`. Fields: `x, y, scaleX, scaleY, rotC, rotS, alpha, tint, textureId, layerMask`. No vx/vy/gravity/lifespan/z/flat/floor.

`ParticleEmitter` particles never enter physics, and they feed no density splat and no compute pack. For a fluid look out of emitted particles, with no physics, give a `LAYER_KIND.PARTICLES` layer a look shader ([PARTICLES.md](./PARTICLES.md)).

`particle.maxParticlesPerThread` = `ParticleEmitter`'s particles among the entities (0 in a scene of fluids alone). `physics.liquidFun.maxCount` = fluids.

## How it runs (hot path rules)

**Create (cold):** `LiquidFun.emit` / `createParticleBox` queue commands on the ring; the physics worker applies them once a step, before it steps. The main thread never calls into the physics memory.

**Step (hot, physics worker):** nothing allocated, no `postMessage` of positions. The particles live in physics memory, which never grows, so the views on it stay valid; nothing copies their pose a step. The thin render buffer gets tint, texture and scale only on new particles.

**Render (hot, other workers):** pre-render collects the particles, culled by the camera, into the sprites' queue (sprite density); the renderer reads them directly for buffer density and compute packs.

Do **not**:

- `JSON` or structured-clone particle buffers across workers.
- Recreate the particle system every emit (`LiquidFun.createSystem` destroys the previous one).
- Treat group id `0` as failure.
- Mix meter-scale radii (`0.05`) with pixel bodies (`y=2200`).
- Run JS body-collision for fluids.

There is one particle system a scene; `createSystem`'s `systemId` is reserved.

---

## Scene API

`ParticleEmitter` = visual particles only (sparks, smoke): they push no body, and only the floor stops them. LiquidFun fluids use **`LiquidFun`**.

```javascript
// Scene.config.physics
liquidFun: { enabled: true, radius: 10, maxCount: 10000, subSteps: 1, strictContactCheck: false }

LiquidFun.emit({
  flags: LIQUIDFUN_FLAGS.VISCOUS | LIQUIDFUN_FLAGS.TENSILE,
  viscousScale: 10,
  tint: 0xc6862a,
  userData: 0, // opaque uint32 — engine never interprets (game may pack temperature)
  vx: 0, vy: 0, omega: 0,
  lightRadius: 122, // optional; px, as LightEmitter.radius
  layer: 'oil',
  layers: ['oil', 'fire'], // density + compute; omit = entities-layer sprites only
  shape: 'circle',
  posX, posY, radius: 30,
  texture: '_whiteCircle',
  spacing: 0,     // 0 → 0.75 × diameter
  trackGroup: true,
  groupFlags: LIQUIDFUN_GROUP_FLAGS.SOLID | LIQUIDFUN_GROUP_FLAGS.RIGID, // optional ice
});

const v = LiquidFun.getViews(); // shared views: userData, color, flags, viscousScale, groupIndex (read-only)
LiquidFun.setUserData(i, bits);
LiquidFun.setUserDataRange(first, last, bits); // last exclusive
LiquidFun.addUserData(indices, count, add); // fire-and-forget list; +add on the low 8 bits, clamped at 255; one command
LiquidFun.setUserDataList(indices, count, bits); // same bits on each index
LiquidFun.setColor(i, 0xff3399ff); // 0xAARRGGBB
LiquidFun.setFlags(i, LIQUIDFUN_FLAGS.COLOR_MIXING);
LiquidFun.setViscousScale(i, 4);
LiquidFun.setGroupFlags(id, 0); // RIGID is whole-group; corner melt needs extract, not only this
LiquidFun.destroyParticle(i);
LiquidFun.createParticle({ x, y, vx, vy, flags, userData, color });
LiquidFun.extract(groupId, indices, count, { groupFlags: 0 }); // → newGroupId; the new group is always tracked
LiquidFun.applyForceRange(first, last, fx, fy); // last exclusive; force split across members; first sub-step only

LiquidFun.getGroups(); // includes groupFlags
LiquidFun.setGroupViscousScale(id, scale);
LiquidFun.joinParticleGroups(a, b);
LiquidFun.splitParticleGroup(id);
LiquidFun.applyForce(i, fx, fy); // next step, first sub-step only (dt / subSteps, as Google 1.1)
LiquidFun.groupApplyLinearImpulse(id, ix, iy);
LiquidFun.setRadialGravity(x, y, accel); // every particle pulled toward (x, y), px/s², each step; 0 = off

// Sync (Atomics.wait): logic workers. Async (Atomics.waitAsync): the main thread and logic workers.
LiquidFun.queryAABB(x0, y0, x1, y1, out); // out: Int32Array particle indices
LiquidFun.rayCast(x1, y1, x2, y2, out);
await LiquidFun.queryAABBAsync(x0, y0, x1, y1, out);
await LiquidFun.rayCastAsync(x1, y1, x2, y2, out);
```

One query (and one extract) is in flight at a time, as with `Box2d.queryAABB`. Physics answers pending queries and extracts in a burst during its step (a paused world too), so many sync callers in one logic tick do not stall a frame each. An extract takes at most **4096** indices. `queryAABB` / `rayCast` stop at **4096** hits too; the count they return is never larger. Particle indices **change** when particles are removed, and on join, split or extract — query every tick. There are no particle handles. Gameplay heat/melt: walk the `getGroupViews()` slabs, do not `queryAABB` per entity. Range setters take `[first, last)`.

A sync query waits for physics: physics steps while logic runs, and a query that lands mid-step waits for the step to end, up to about one physics step a frame (48 queries a tick on a large fluid made logic wait about 5 ms a frame). With many queries a frame, or a heavy fluid, use `queryAABBAsync` / `rayCastAsync`: no wait, and the answer lands in `out` for a later tick. An entity that asks every frame is best served by `LiquidFun.queryAABBNextFrame(this.index, id, x0, y0, x1, y1)` / `rayCastNextFrame(this.index, id, x1, y1, x2, y2)`: no wait, nothing allocated, and the particles come to its `onPhysicsQuery(id, count, hits)` in `hits.index` the next frame ([Physics](./PHYSICS.md#queries-answered-next-frame-onphysicsquery)). On one worker do not mix them with the sync pair: the four share one slot, and a sync call made while that worker's own async query is unanswered throws (it could never return). The rest of the rules: [Physics](./PHYSICS.md#gameplay-queryaabb).

```javascript
// A GameObject on a logic worker: one question in flight, the count read in later ticks.
const { GameObject, LiquidFun } = WEED;

export class Sponge extends GameObject {
  // Its fields carry state from one tick to the next: one logic worker runs every sponge, so they stay on one object.
  static forceProcessOnLogicWorker = 0;

  wet = new Int32Array(256);
  wetCount = 0;
  asking = false;

  tick() {
    if (this.asking) return;
    this.asking = true;
    LiquidFun.queryAABBAsync(this.x - 50, this.y - 50, this.x + 50, this.y + 50, this.wet).then((count) => {
      this.wetCount = count;
      this.asking = false;
    });
  }
}
```

Compute pack (`LfParticle`) is 8 floats / 32 bytes: `x,y,vx,vy` + `userData: u32` + pad. Scene shaders read `particles[i].userData`, not an engine `heat` field.

`COLOR_MIXING` requires the bit on **both** particles; it mixes packed `color`, never `userData`. `REPULSIVE` is extra force vs **other group**.

**Debug stats:** with `config.debug.collectDetailedStats`, the physics panel shows **LiquidFun** (`LIQUIDFUN_MS`), the wall time of the particle step. `BOX2D_MS` is the whole step's wall time (rigid + LiquidFun).

Demo: [`demos/liquidFunDemoScene/liquidFunDemoScene.js`](../../demos/liquidFunDemoScene/liquidFunDemoScene.js) — recipes on scene tools; LMB sprays. Query self-check: [`demos/liquidFunQueryScene/liquidFunQueryScene.js`](../../demos/liquidFunQueryScene/liquidFunQueryScene.js).

`radius` is the **particle** radius (world units), not the group radius. Group `radius` / `halfWidth` is the fill shape. Spacing `0` → pack at **0.75 × diameter** (Google particle stride).

Pressure uses **critical pressure** `density * (diameter / dt)²`, not `|gravity|/10`. That is large in pixels on purpose. Sprites may look half-in the floor: particles rest as points.

10k particles at 60 FPS is the goal, not a guarantee on a weak CPU. If a scene is still over budget, use a slightly larger particle radius (fewer particles for the same puddle) — not extra substeps to hide tunneling.

Measured: a stress scene of ~10.2k water particles and ~2k spring/static-pressure ones runs its physics step (`BOX2D_MS`)
in about 5.5 ms — inside a 60 FPS frame on its own, before rendering and the other workers.

---

## Save / restore (groups + pairs)

Save games ([SAVE_GAME.md](./SAVE_GAME.md)) keep the fluid. A load:

1. clears the particles and makes the saved ones again (pos / vel / flags / **userData** / **color** / the **lifespan**: the seconds left and the whole life, negative when it does not fade, 0 for none), then writes each particle's `viscousScale` (a save with every one at 1 holds no such column);
2. puts back each particle's `groupIndex` and elastic `restOffset`, the group slots, and the spring/barrier pairs.

Also saved: the thin render buffer's fields (tint / textureId / scale / alpha / layerMask).
