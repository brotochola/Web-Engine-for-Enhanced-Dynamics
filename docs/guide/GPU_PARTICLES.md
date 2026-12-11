# GPU particles

`ParticleEmitter.emitGpu(config)` writes one row for the whole call into a `LAYER_KIND.GPU_PARTICLES` layer: the ranges its particles are drawn from, a seed and the time. From then on the renderer's vertex shader works out each particle from that row, its index in the call and how old it is. A call costs a call, not its particles: a burst of 4 000 writes as much as one particle, and nothing after it is done on the CPU (no integrate, no queue row, no pack, no upload per particle). They have no 65,535 ceiling either.

In exchange, nothing reads them back. They do not collide with anything, cannot be queried and are not saved. A heighted particle (`heighted: true`) does land: it bounces, rests, fades, despawns or leaves a decal where it fell, by the same keys as a CPU particle ([The floor](#the-floor)). Anything gameplay touches stays a CPU particle ([PARTICLES.md](./PARTICLES.md)).

Related: [CPU particles](./PARTICLES.md), [Layer routing](./LAYER_ROUTING.md), [Workers](./WORKERS_ARCHITECTURE.md). In action: the Blastforge demo (`demos/blastforgeScene`, listed in `demos/index.html`) draws its fire, smoke, dust, embers, sparks and debris with GPU particles, sorted among y-sorted props. The Big Blast demo (`demos/bigBlastScene`) throws one explosion of as many particles as you pick, up to two million, among trees, and the Misty Field demo (`demos/mistyFieldScene`) lays a carpet of mist that hides the feet of a crowd. The LPC Blast demo (`demos/lpcBlastScene`) throws its blood and body parts as GPU particles that bounce and stamp their decals where they land. The GPU Galaxy demo (`demos/gpuGalaxyScene`) keeps four million alive at once, one ring per logic worker, each refilled at the rate that keeps it full.

## Quick start

```javascript
const { Scene, ParticleEmitter, LAYER_KIND, BLEND_MODES, PARTICLE_EASE } = WEED;

export class MyScene extends Scene {
  static config = {
    layers: {
      smoke: { kind: LAYER_KIND.GPU_PARTICLES, zIndex: 3.5, maxParticles: 200000 },
      fire: { kind: LAYER_KIND.GPU_PARTICLES, zIndex: 3.6, maxParticles: 50000, blendMode: BLEND_MODES.ADD },
    },
  };
}

// any thread that runs game code: an entity's tick, Scene.update
ParticleEmitter.emitGpu({
  layer: 'smoke',
  heighted: true,                       // emit's height model: z px of height, drawn z × heightScaleY up
  count: 400,
  x: { min: this.x - 10, max: this.x + 10 },
  y: this.y,
  z: 4,
  vz: { min: 0.6, max: 1.8 },
  gravity: -0.004,                      // negative: it rises
  angleXY: { min: 0, max: 360 },
  speed: { min: 0.05, max: 0.5 },
  drag: 0.6,                            // 1/s
  delay: { min: 0, max: 900 },          // ms: a column that keeps coming for almost a second
  lifespan: { min: 1800, max: 3200 },
  scale: { from: 0.3, to: 1.4, ease: PARTICLE_EASE.QUAD_OUT },
  alpha: { from: 0.55, to: 0, ease: PARTICLE_EASE.QUAD_IN },
  tint: { from: 0x9a9a9a, to: 0x3c3c3c },
  texture: '_whiteCircle_64x64',
});
```

## Config

The keys of `emit` / `emitFlat` wherever the motion has a closed form, plus three of its own.

| Key | GPU | Note |
| --- | --- | --- |
| `layer` | required | a `GPU_PARTICLES` layer |
| `count`, `x`, `y`, `vx`, `vy`, `angleXY`, `speed`, `dirX`, `dirY`, `spread`, `lifespan`, `gravity` | yes | sampled as CPU particles sample them, once per particle. `gravity` defaults to 0.15 heighted, 0 flat |
| `z`, `vz` | heighted only | without `heighted: true` they are ignored, with a warning once |
| `bounces`, `bounciness`, `bounceFriction`, `stayOnTheFloor`, `despawnOnGroundContact`, `fadeOnTheFloor` | heighted only | what it does at the floor ([The floor](#the-floor)); without `heighted: true` they are ignored, with a warning once |
| `scale`, `scaleX`, `scaleY`, `alpha`, `tint`, `rotation`, `angularVelocity` | yes | over-life `{ from, to, ease }` ops, each with its own ease |
| `texture`, `spritesheet` / `animation` / `frame`, `anim` | yes | up to 8 frames cycled over life, or one picked per particle (`anim: 'random'`) |
| `flipX`, `flipY` | yes | |
| `heighted` | new | `true`: emit's model (ground point plus height `z`, positive up, drawn `z × heightScaleY` up; the height does not change where the particle stands among the entities). Default `false`: emitFlat's (gravity on `vy`, no floor) |
| `drag` | new | air drag in 1/s: velocities decay as e^(−drag·t) |
| `delay` | new | each particle is born this many ms after the call |
| `lightRadius`, `layers`, `renderOnly`, `blendMode`, `rotC`, `rotS`, `wind`, `turbulence` | no | reported once, then ignored |

`emitGpu` returns the number of particles written. A call larger than the writer's ring is cut to the ring, with a warning once ([Capacity and overflow](#capacity-and-overflow)).

A call keeps a range (`{ min, max }`) as a low end and a width, and every number but `x`, `y` and `gravity` as half floats: about three significant digits, so a lifespan of 3 000 ms is kept to within 2 ms. `x`, `y` and `gravity` themselves are float32.

### Motion

`t` is the age in frames (ms / 16.67), the unit CPU particles move in, so velocities and gravity mean the same thing for both. Without drag a GPU particle is where the CPU integrate puts the same particle at every whole frame (semi-implicit Euler's closed form, `p0 + v0·t + a·(t² + t)/2`); with drag it is the exact solution of dv/dt = a − drag·v.

`tests/reference/gpuParticleEval.mjs`, in the engine's repository, is the vertex shader's math in JavaScript: copy it into your game to ask it. `GpuParticles.evaluate(layer, ring, slot, evaluateGpuParticle)` answers "where is that particle now?" while debugging.

### Randomness

A call draws **one number from `rng()` for its seed** (one per 4 096 particles, so one for most calls, and one first for a `count` range). Every number of a particle, its place in the `x` range, its speed, its angle, its lifespan, its tint, is its own draw from that seed and the particle's index in the call, made on the GPU, by the same hash on both backends. So a particle is the same on every frame and every thread, a game that replays from a seeded `rng` gets the same particles, and a call moves `rng()` far less than the same call on the CPU does. They are not draws you can read back: to know where a particle is, ask `GpuParticles.evaluate`.

### The floor

A heighted particle falls to the floor (`z` 0, flat everywhere), and there it does what emit's does, frame for frame as the CPU steps it at 60 frames a second:

| Key | At the floor |
| --- | --- |
| `bounces` | rebounds this many times first (0 to 15; default none). A range is drawn per particle |
| `bounciness`, `bounceFriction` | the share of its height speed (default 0.5) and of its ground speed (default 0.7) a rebound keeps; kept to hundredths |
| `stayOnTheFloor` | it is stamped into the decals where it landed, as it looked then (turned as it was drawn), and is gone |
| `despawnOnGroundContact` | it is gone |
| `fadeOnTheFloor` | it fades out over this many ms (kept in steps of 16), then is gone |
| none of them | it rests where it landed until its `lifespan` ends |

```javascript
// Blood: thrown up, falls, bounces once and stays as a stain.
// The stains need `particle: { decals: true }` in the scene's static config.
ParticleEmitter.emitGpu({
  layer: 'blood',
  heighted: true,
  count: 300,
  x: this.x,
  y: this.y,
  z: 20,
  angleXY: { min: 0, max: 360 },
  speed: { min: 0.5, max: 3 },
  vz: { min: 1, max: 4 },
  gravity: 0.2,
  bounces: 1,
  bounciness: 0.3,
  stayOnTheFloor: true,
  lifespan: 10000,                      // only a limit: see below
  tint: { min: 0xd01818, max: 0x3c0006 },
  texture: '_whiteCircle',
});
```

- **Decals.** The particle worker stamps them, a little after each landing (a burst of tens of thousands is spread over a few of its ticks). The particle is drawn still for 16 more frames, over its stamp once that shows, so nothing blinks out between the two; one with `alpha` under 1 looks denser for that quarter of a second. A decal stamped later covers one stamped before.
- **A call frees its slots when its last particle has landed.** For a call whose particles stay or despawn at the floor, the ring is done with it after the longest flight its numbers allow (its throw, its bounces), not at `lifespan`: give it a generous `lifespan`, it costs nothing. A call with `drag` keeps its slots until `lifespan` ends.
- **A particle born at `z: 0` with a `vz` takes off** and lands; emit's counts such a particle as landed at once.
- **Limits.** `bounces` goes to 15 (emit's goes to 255). A flat particle has no floor. Nothing else is solid: a GPU particle does not bounce off colliders, walls or other particles.

### Units

The same as CPU particles':

| Keys | Unit |
| --- | --- |
| `x`, `y`, `z` | world px |
| `vx`, `vy`, `vz`, `speed` | px per frame (16.67 ms) |
| `gravity` | px per frame² |
| `drag` | 1/s |
| `lifespan`, `delay`, `fadeOnTheFloor` | ms |
| `angleXY`, `rotation` | degrees |
| `angularVelocity` | degrees per ms |

A speed in px/s is `speed / 60` here.

## Presets

`emitGpu` reads its whole config on every call. What a game emits again and again (the blood of every person a blast catches, the sparks of every shot) is a preset: `defineGpu` reads the config once, and an emit gives only what varies. It takes half the time, and makes no garbage.

```javascript
const { GameObject, ParticleEmitter, Transform } = WEED;

// Once, when the module loads.
const SPRAY = ParticleEmitter.defineGpu({
  layer: 'blood',
  heighted: true,
  x: { min: -4, max: 4 },               // 4 px either side of where the emit is
  z: { min: 10, max: 30 },              // this high above the emit's z
  speed: { min: 0.5, max: 3 },
  spread: 0.4,                          // radians either side of the emit's direction
  vz: { min: 1, max: 4 },
  gravity: 0.2,
  stayOnTheFloor: true,
  lifespan: 10000,
  tint: { min: 0xd01818, max: 0x3c0006 },
  texture: '_whiteCircle',
});

class Victim extends GameObject {
  /** A blow from (dirX, dirY), a unit direction: twice as strong, twice the drops and as much faster. */
  static bleed(i, dirX, dirY, strength) {
    ParticleEmitter.withSpeedFactor(strength)
      .emitPreset(SPRAY, Transform.x[i], Transform.y[i], Transform.z[i], Math.round(40 * strength), dirX, dirY);
  }
}
```

- **`emitPreset`** and the overrides chained before it (`withVz`, `withFlip`, `withScaleFactor`, `withAlphaFactor`, `withSpeedFactor`) are the CPU presets' ([PARTICLES.md](./PARTICLES.md#presets-the-bursts-a-game-fires-again-and-again)). The overrides act on a literal `emitGpu` too. A count left out is the preset's own (a range is drawn each emit).
- **`x`, `y` and `z` in the config are counted from the emit's place**, so a burst born all over a body is one preset. (In a CPU preset the place given to the emit replaces the config's.)
- **A direction given to the emit** takes the place of the preset's own `dirX` / `dirY` or `angleXY`. It needs a `speed`: a preset of `vx` and `vy` has no direction to turn.
- **A key `emitGpu` does not read throws a `TypeError`** when the preset is defined.
- **Per thread, for good:** define it at the top of the module that uses it. The layer and the texture are names, looked up again in each scene.

## Layer config

```javascript
layers: {
  smoke: {
    kind: LAYER_KIND.GPU_PARTICLES,
    zIndex: 3.5,
    maxParticles: 200000,                      // across all writer rings (default 100000)
    gpuRings: { main: 0.1, logic: 1, particle: 0.1 },  // optional: the rings' shares
    blendMode: BLEND_MODES.ADD,                // optional; additive layers draw color only, like glows
    sortWithEntities: true,                    // optional: each particle is y-sorted among the entities, at its own y
    pixelSnap: true,                           // optional: snap each particle's center to the pixel grid
    shader: { fragment: 'smokeLook', containerBlend: BLEND_MODES.ADD },  // optional look pass
  },
},
```

- **Look shaders:** with a `shader`, the particles are the layer's density pass and the look shader runs over it, as for a sprite layer ([LAYER_ROUTING.md](./LAYER_ROUTING.md)).
- **No CPU subscriptions:** CPU sprites and particles cannot route to a GPU layer.
- **Alpha:** the layer's `alpha` (`Layer.get('smoke').alpha = 0.5` at runtime) applies to its particles.

## Among the entities (`sortWithEntities`)

In an isometric or top-down world the painter's y-sort decides what hides what. A GPU layer with `sortWithEntities: true` joins it, and **each particle stands at its own ground y**: a tree that stands lower hides the smoke behind it, and the smoke hides the trees behind it, particle by particle. One column of smoke, or one wide burst, can pass in front of some things and behind others in a single call.

```javascript
renderer: { ySort: true },
layers: {
  smoke: { kind: LAYER_KIND.GPU_PARTICLES, maxParticles: 120000, sortWithEntities: true },
},

// in a chimney's tick: the puffs stand on its foot and rise in z
ParticleEmitter.emitGpu({
  layer: 'smoke',
  heighted: true,
  count: 6,
  x: this.x,
  y: this.y,                    // the chimney's foot: the row every puff stands on
  z: 90,                        // the chimney's top
  vz: { min: 0.2, max: 0.6 },
  gravity: -0.002,
  lifespan: 2500,
  scale: { from: 0.3, to: 1.2 },
  alpha: { from: 0.5, to: 0 },
  texture: '_whiteCircle_64x64',
});
```

- **Where a particle stands.** At its ground `y`: where it is born, moved on by its own motion over the floor. With `heighted: true` its height is in `z` (px, positive up, drawn `z × camera.heightScaleY` higher) and does not change where it stands, so the chimney's smoke stays on the chimney's row however high it rises, and a roof in front of the chimney hides it. A flat particle (the default) stands where it is drawn: one that climbs the screen also moves back among the entities. Use `heighted: true` with `z` and `vz` for anything that flies.
- **Solid and soft pixels.** A pixel with alpha 0.5 or more is solid: it hides what stands behind it, and what stands in front hides it, exactly, whatever order the particles were emitted in. A softer pixel is hidden by what stands in front of it, and blends with whatever is drawn behind it in the order the particles were emitted: two soft puffs over each other blend in emission order, not by depth. An additive layer has only soft pixels: they add up, and what stands in front of them hides them. A particle drawn at an alpha under 0.5 is soft all over and is drawn once; over that it is drawn twice, so keep mist and thin smoke under it.
- **Look layers.** A layer with a look shader (`shader`, whose `containerBlend` must be `'normal'` or `'add'`) is sorted pixel by pixel too: the look runs over the particles as always, and each pixel of its finished picture stands where the particles under it do. Where two clouds overlap on screen and stand far apart on the floor, that pixel takes a place between them, so something standing between the clouds can be drawn wrongly there. When each cloud's own depth matters, keep the clouds in a layer without a look shader, or apart on screen. With another `containerBlend` the layer draws at its `zIndex` and says so once.
- **It needs `renderer.ySort`.** Without it the layer draws at its `zIndex` and warns once.
- **Cost.** The particles test a depth that the entities leave: while such particles are alive the entities are drawn a second time, into the depth alone. A view whose entities already write their pixel depth (`renderer.pixelDepth`) needs no second draw.
- **Layer settings.** The particles are drawn inside the entities layer, after the entities: hiding that layer or lowering its alpha applies to them too. The layer's own `alpha` and visibility apply as for any layer; the solid pixels of all such layers are drawn first, then their soft ones by `zIndex`.

## How it works

- **Rings, one per writer thread.** Each GPU layer has one `SharedArrayBuffer` with a ring per thread that can emit: the main thread, each logic worker, the particle worker. A thread only ever writes its own ring, so there are no locks. Each ring's capacity is a power of two.
- **A row per call (144 + 32 bytes)**, written once: the recipe, which the GPU reads (the ranges of every key, the tween ends, the eases, the frames, the floor's rules, a seed and the birth), and beside it what the CPU keeps of the call (which particles, when the last of them is gone, a box they all stay inside). A call of more than 4 096 particles is several rows, each with a seed of its own. Layout: `src/util/gpuParticleLayout.js`. The row is written before the counts are published (`Atomics.store`), so a reader never sees half a call.
- **A particle is its call and its index in it.** Its numbers are drawn from the call's seed and that index, by the vertex shader every frame and by `gpuParticleRecords` (`src/util/gpuParticleRecord.js`) in JavaScript, which is what the debugging helper and the decal stamps use. Nothing is stored per particle.
- **One shared clock.** Births and the renderer's "now" both come from `Time.simNowMs`, the scene's sim clock: a pause or a hitstop stops GPU particles too, and `Time.scale` slows them. It moves once a main-thread frame, by the frame's time times the scale; a main thread that gives no frame for 100 ms (`SIM_CLOCK_HOLD_MS`) does not freeze GPU particles while CPU particles keep moving: past that the workers carry the clock on themselves. Births are float32 ms after the ring's epoch, which a quiet ring moves to now.
- **The renderer** sends each ring's new rows to the GPU, then lists the particles of the calls that have not ended and can be in view (one 32-bit word each: its call row over its index; at most the ring's `capacity`, the newest) and draws them as instanced quads, one draw a pass for a ring. A call that ended, or lies outside the view, costs a look at its row and no vertex work.

## Capacity and overflow

- **Particles drawn:** `maxParticles` is split between the layer's rings, one per writer thread (the main thread, each logic worker, the particle worker), in equal shares unless `gpuRings` says otherwise, and each ring rounds **down** to a power of two (at least 64): its `capacity`. A ring holds no particles, only call rows (below); its `capacity` is how many particles it draws at once, those of its calls that have not ended and can be in view. A thread can only use its own ring, so what counts is the ring of the thread that emits. With one logic worker:

  | Layer config | Rings (main, logic, particle) | Usable when only entities emit |
  | --- | --- | --- |
  | `maxParticles: 120000` | 32 768, 32 768, 32 768 | 32 768 |
  | `maxParticles: 120000, gpuRings: { main: 0, logic: 1, particle: 0 }` | 64, 65 536, 64 | 65 536 (120 000 rounds down) |
  | `maxParticles: 131072, gpuRings: { main: 0, logic: 1, particle: 0 }` | 64, 131 072, 64 | 131 072 |

  Put the share where you emit, ask for a power of two, and check what you got with `GpuParticles.stats('smoke')`: for each ring, its `capacity`, how many particles (`published`) and calls (`calls`) it has taken, and how many times live particles were lost (`overflows`). What has ended, or is outside the view, takes no room. When more particles than `capacity` are alive in view, the **oldest are left out** (the newest are drawn), `overflows` goes up once each time that starts, and the renderer warns once: `"smoke" has more particles alive in view than this ring draws (N): the oldest are left out.` A single call of more particles than `capacity` is cut to it, with a warning once. Each warning says how much of `maxParticles` that thread's ring got and how to give it more.
- **Call rows:** a ring has a row for every particle of its capacity up to 8 192 and one for every two particles above that, never more than 524 288. A row is 144 + 32 = 176 bytes. A call takes one row (one per 4 096 particles), whatever its count, so large calls are cheaper than many small ones: a ring of 65 536 particles has 32 768 rows, and 40 000 live particles fit in calls of ten but not in calls of one.
- **Overflow of rows:** a writer that makes more calls than its ring has rows for, while the oldest are alive, writes over them: their particles disappear early, `overflows` goes up, and `emitGpu` warns once: `"smoke" wrote over calls whose particles were still alive: this thread's ring holds N emitGpu calls. Make fewer, larger calls.` The writer counts calls only, not particles, so a burst of short sparks never cuts a long smoke short. A few rows are kept free for the call being written (as many as the largest call takes: 16 of a ring of 65 536 particles, which then holds 32 752 live calls). Make fewer, larger calls: one call with a `delay` range spreads its particles over time. Or give that writer a larger share in `gpuRings`.

## Backends

WebGL2 and WebGPU, no compute: one vertex shader per backend (`src/shaders/gpuParticle.vert.glsl`, `gpuParticle.wgsl`) that reads the particle's word and its call's recipe, from textures on WebGL2 and from storage buffers on WebGPU, and draws the particle's numbers from them.
