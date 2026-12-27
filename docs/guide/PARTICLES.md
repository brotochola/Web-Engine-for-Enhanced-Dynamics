# Particles

`ParticleEmitter.emit(config)` throws a burst of particles: sparks, smoke, blood, debris, dust, rain, a column of fire. It returns how many it emitted.

An emit writes one row of 176 bytes: the ranges its particles are drawn from, a seed, the time and the place they stay inside. From then on the renderer's vertex shader works out every particle from that row each frame, from its index and its age. So an emit costs about the same for 1 particle as for 4 000, nothing runs on the CPU for a particle once it is emitted, and hundreds of thousands are cheap. The CPU pays by the emit, not by the particle.

In exchange, a particle cannot be read or changed after it is emitted. It does not collide with anything, cannot be queried and is not saved. For something the game must follow (a bullet, a pickup, a thing that hurts) use an entity or a decoration.

Related: [Particle lights](./PARTICLE_LIGHTS.md), [Layer routing](./LAYER_ROUTING.md), [Flashes](./FLASHES.md), [LiquidFun](./LIQUIDFUN.md) (fluids that collide). In action: the Blastforge demo (`demos/blastforgeScene`) draws its fire, smoke, dust, embers, sparks and debris with particles, sorted among y-sorted props. The Big Blast demo (`demos/bigBlastScene`) throws one explosion of as many particles as you pick, up to two million, among trees. The Misty Field demo (`demos/mistyFieldScene`) lays a carpet of mist that hides the feet of a crowd. The LPC Blast demo (`demos/lpcBlastScene`) throws blood and body parts that bounce and stamp their decals where they land. The GPU Galaxy demo (`demos/gpuGalaxyScene`) keeps four million alive at once.

## Quick start

A scene that emits among its sprites says how many particles it holds. Any code that runs on the page or in a logic worker can emit:

```javascript
const { Scene, ParticleEmitter } = WEED;

export class MyScene extends Scene {
  static config = {
    particle: { maxParticlesPerThread: 20000 }, // the particles drawn among the sprites
  };
}

// In an entity's tick, in Scene.update, anywhere game code runs:
const emitted = ParticleEmitter.emit({
  x: 400,
  y: 300,
  z: 20, // px above the floor
  texture: '_whiteCircle',
  count: 30,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 60, max: 240 },
  vz: { min: 120, max: 300 }, // thrown up: they fall back and rest on the floor
  lifespan: { min: 600, max: 1200 },
  scale: { from: 0.4, to: 0.1 },
  alpha: { from: 1, to: 0 },
});
```

`emit` returns the number of particles emitted. It returns 0, with one warning, when the scene holds no particles (`particle.maxParticlesPerThread` is 0, or the `layer` named is not a particle layer), and when it is called from a thread that cannot emit (only the page and the logic workers can).

## The keys of an emit

Every number is a value or a `{ min, max }` range each particle draws its own from. What changes over a particle's life (`scale`, `alpha`, `tint`, `rotation`, `angularVelocity`) is a value, a range or `{ from, to, ease }` ([Over a life](#over-a-life)). An emit draws one number of `rng()` for its seed (one for every 4 096 particles, and one more first for a `count` range), so a scene that replays from a seeded `rng` gets the same particles. A key an emit does not know throws a `TypeError`, in `emit` as in `define`, naming the key it may have meant (`lifeSpan`: did you mean `lifespan`?): a typo shows.

Units: `x`, `y`, `z` world px; `vx`, `vy`, `vz`, `speed` px/s; `gravity` px/s²; `drag` 1/s; `lifespan`, `delay`, `fadeOnTheFloor` ms; `angleXY`, `rotation`, `spread` radians; `angularVelocity` radians per second. They are converted to what the GPU steps by once: when `define` compiles a preset, or once per literal `emit`; never per particle or per frame.

### Where

| Key | Values | Default | What it does |
| --- | --- | --- | --- |
| `layer` | a layer's name or id | the entities' layer | Where the particles are kept and drawn ([Layers](#layers)) |
| `count` | number or range | 1 | How many; rounded |
| `x`, `y` | number or range | 0 | Where, in world px; y points down the screen |
| `z` | number or range | 0 | Height above the floor, px, positive up (as `Transform.z`) |
| `toX`, `toY` | number | | With numbers for `x` and `y`: the `count` particles stand evenly along the line from (x, y) to (toX, toY), at i/(count+1) of it, both ends left out |
| `flat` | boolean | false | No height and no floor ([Flat particles](#flat-particles)) |

### Motion

| Key | Values | Default | What it does |
| --- | --- | --- | --- |
| `speed` | number or range | | px/s along a heading: `dirX` and `dirY` (a unit direction; its length multiplies the speed), or `angleXY`. With no heading it does nothing |
| `dirX`, `dirY` | number | | The heading of `speed` |
| `angleXY` | radians, number or range | | The heading of `speed` as an angle: 0 is +x, positive turns towards +y (down the screen) |
| `spread` | radians | 0 | With a heading from `dirX` and `dirY` (the config's or the emit's): each particle is turned by up to this either side. A range is the angle itself |
| `vx`, `vy` | number or range | 0 | Velocity in px/s, for particles with no `speed` and heading |
| `vz` | number or range | 0 | Velocity up, px/s, positive up |
| `gravity` | number | 540 (flat: 0) | px/s². Positive pulls down (it takes from `vz`; flat: it adds to `vy`), negative floats up |
| `drag` | number or range | 0 | Air drag, 1/s: velocities decay as e^(-drag·t) |
| `lifespan` | number or range, ms | 1000 | How long each lives. `Infinity` has no end, nor has any life past 17 minutes (a range that reaches past them has no end for any of its particles): such a particle keeps its room. At 0 or less it is never drawn |
| `delay` | number or range, ms | 0 | Each is born this long after the emit: a range makes a column that keeps coming |

### The floor

A particle with height lands at z 0. These keys say what it does there (ignored by a `flat` particle).

| Key | Values | Default | What it does |
| --- | --- | --- | --- |
| `bounces` | 0 to 15, number or range | 0 | Rebounds this many times first |
| `bounciness` | 0 to 1, number or range | 0.5 | The share of its speed in height that a rebound keeps (kept to hundredths) |
| `bounceFriction` | 0 to 1, number or range | 0.7 | The share of its ground speed a rebound keeps (kept to hundredths) |
| `stayOnTheFloor` | boolean | false | It is stamped into the decals where it landed, as it looked then (turned as it was drawn), on the frame it lands, and is gone |
| `despawnOnGroundContact` | boolean | false | It is gone at once |
| `fadeOnTheFloor` | ms | 0 | It fades out over this long (kept in steps of 16 ms, up to 65 520), then is gone |
| `blendMode` | `DECAL_STAMPS_BLEND_MODE`: 0 normal, 1 multiply | 0 | How the stain it leaves blends with the floor |

With none of the three it rests where it landed until its `lifespan` ends.

### Look

| Key | Values | Default | What it does |
| --- | --- | --- | --- |
| `scale` | number, range or over-life | 1 | Size of the picture, both axes |
| `scaleX`, `scaleY` | the same | 1 | Both, with no `scale`: one axis each, a stretched picture. One of them alone scales both axes |
| `alpha` | number, range or over-life | 1 | Opacity |
| `tint` | colour `0xRRGGBB`, `{ min, max }` (a colour drawn between the two) or over-life | `0xffffff` | Colour multiplied over the picture |
| `rotation` | radians, clockwise on screen, number, range or over-life | 0 | Turn of the picture. With `faceDirection` or `rotC`, `rotS`: counted from that facing |
| `angularVelocity` | radians per second, number, range or over-life | 0 | Spin, going on from `rotation` |
| `faceDirection` | boolean | false | The picture is turned to the heading each particle is launched along: with a `speed`, `dirX` and `dirY` (with their `spread`) or `angleXY`; with no speed, `dirX` and `dirY`, else its `vx`, `vy` |
| `rotC`, `rotS` | number | | A cosine and a sine you already have (`Transform.rotC[i]`, `Transform.rotS[i]`): the facing, with no trigonometry. They take the place of `faceDirection` |
| `flipX`, `flipY` | boolean | false | Mirror the picture |
| `lightRadius` | px, number or range, up to 1024 | 0 | The particle lights the floor around it, in its own tint and alpha ([Particle lights](./PARTICLE_LIGHTS.md)) |
| `streakMs` | ms | 0 | A streak: the picture is stretched from where the particle was this many ms ago to where it is, its left edge at the tail and its right at the head, as thick as its height times `scale`. It faces its flight (`rotation`, `angularVelocity` and `faceDirection` are left out). The tail follows the same flight, bounces and all; a streak that stops shrinks to nothing. 0: no streak |
| `unshaded` | boolean | false | No light touches it: no shading, no night (as `SpriteRenderer.unshaded`). Where the particle stands among the entities (no `layer`, or a layer of `sortWithEntities`) in a lit scene; the scene needs `lighting.unshaded` (or bullets, which turn the pass on). It is drawn right after the lighting layer, still hidden by the sprites in front of it: over a layer drawn between the entities and the lighting layer, and not through its layer's look shader |

### Picture

| Key | Values | Default | What it does |
| --- | --- | --- | --- |
| `texture` | a name, or a list of up to 8 names | a white circle | The picture. With a list, each particle takes one at random: `texture: ['muzzle1', 'muzzle2']` |
| `spritesheet`, `animation` | names | | A frame of a spritesheet's animation. Both are needed: with only one, the particles draw `texture` |
| `frame` | number, or a list of up to 8 numbers | 0 | That frame of the animation; a negative one counts from the end (-1 is the last). A list is cycled over the particle's life |
| `anim` | `'cycle'` or `'random'` | `'cycle'` | With a list of frames: `'random'` gives each particle one of them |

A frame's own name works as a `texture` too. In a list, what is past the eighth is left out. Names are looked up once per emit; a preset looks them up again when the atlas changes.

A number or range is kept as a low end and a width, and every number but `x`, `y` and `gravity` as a half float: about three significant digits, so a lifespan of 3 000 ms is kept to within 2 ms.

## Height and the floor

A particle has a height: `z` is px above the floor, positive up, as `Transform.z`; `vz` is its speed up. `gravity` (540 px/s² unless the emit gives one) takes from `vz` as it flies. The particle is drawn `z × camera.heightScaleY` px above its place on the floor, and it stands among the sprites by the y of that place, so a spark 60 px up still passes behind what is in front of its feet.

```javascript
const { ParticleEmitter } = WEED;

// Blood: thrown up, falls, bounces once and stays as a stain.
// The stains need `particle: { decals: true }` in the scene's config.
ParticleEmitter.emit({
  x: this.x,
  y: this.y,
  z: 20,
  count: 300,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 30, max: 180 },
  vz: { min: 60, max: 240 },
  gravity: 720,
  bounces: 1,
  bounciness: 0.3,
  stayOnTheFloor: true,
  lifespan: 10000, // only a limit: see below
  tint: { min: 0xd01818, max: 0x3c0006 },
  texture: '_whiteCircle',
});
```

- **Lying on the floor.** A particle that starts at z 0 or below with no `vz` (and no negative `gravity`) lies on the floor and stays there, whatever speed it has. With a `vz` above 0 it takes off. A dev check warns once for an emit that gives a speed and no height.
- **Decals.** The renderer stamps `stayOnTheFloor` particles on the GPU, on the frame each one lands: that frame it is drawn at rest and stamped into the floor, and from the next frame only its stain is there. No worker's rate enters, so nothing blinks out between the particle and its stain, and a burst of tens of thousands is stamped in that one frame. A stain stamped later covers one stamped before.
- **Its room is freed when its last particle has landed.** For an emit whose particles stay or despawn at the floor, the layer is done with it after the longest flight its numbers allow (its throw, its bounces), not at `lifespan`: give it a generous `lifespan`, it costs nothing. An emit with `drag` keeps its room until `lifespan` ends.
- **Limits.** `bounces` goes to 15. Nothing else is solid: a particle does not bounce off colliders, walls or other particles.

## Flat particles

`flat: true` takes away the height and the floor. Gravity (default 0) pulls on `vy`, so a flat particle falls down the screen and is drawn where its y is. `z`, `vz` and the floor's keys are ignored (a dev check warns once). Use it for a side view's dust and for anything on the screen plane.

```javascript
const { ParticleEmitter, PARTICLE_EASE } = WEED;

// Platformer dust
ParticleEmitter.emit({
  flat: true,
  x: this.x,
  y: this.y,
  texture: '_whiteCircle',
  count: 3,
  angleXY: { min: -Math.PI, max: Math.PI },
  speed: { min: 60, max: 240 },
  gravity: 2880,
  lifespan: 300,
  alpha: { from: { min: 0.25, max: 0.5 }, to: 0 },
  scale: { from: 1, to: 0, ease: PARTICLE_EASE.QUAD_OUT },
});
```

## Along a line

With `toX` and `toY` (and numbers for `x` and `y`) the particles of one emit stand along a line, a step apart. With `count: 5` they are at 1/6, 2/6 … 5/6 of the way; the two ends are left out.

```javascript
const { ParticleEmitter } = WEED;

// A row of embers along a wall
ParticleEmitter.emit({
  x: 100,
  y: 300,
  toX: 400,
  toY: 300,
  z: 4,
  count: 12,
  texture: '_whiteCircle',
  vz: { min: 12, max: 36 },
  gravity: -14.4,
  lifespan: { min: 800, max: 1600 },
  tint: 0xff8800,
});
```

## Over a life

| Form | Meaning |
| --- | --- |
| `number` | Fixed |
| `{ min, max }` | Drawn once for each particle |
| `{ from, to }` | Eases over the particle's life, from `from` to `to` |
| `{ from, to, ease }` | The same with an ease (`PARTICLE_EASE.LERP` by default) |

`from` and `to` may themselves be a number or a `{ min, max }`. `start` and `end` are the same as `from` and `to`. An ease is a `PARTICLE_EASE` value: `LERP`, `QUAD_IN`, `QUAD_OUT`, `QUAD_INOUT`, the same three for `CUBIC`, `EXPO` and `BACK`, and `BOUNCE_OUT`. Anything else, a name such as `'quad.out'` included, throws a `TypeError`. Each key eases with its own `ease`: `alpha: { from: 1, to: 0, ease: PARTICLE_EASE.QUAD_IN }` next to `scale: { from: 1, to: 3, ease: PARTICLE_EASE.QUAD_OUT }` fades in and grows out.

`scale: { min, max }` draws once and writes both axes, so the aspect stays locked. Pass `scaleX` and `scaleY` with no `scale` for a stretched picture.

## Layers

Every particle belongs to a layer. With no `layer` in the emit it is the entities' layer, and the particle is drawn among the sprites: sorted by its floor when `renderer.ySort` is on, else drawn after the sprites. Its capacity is the scene's `particle.maxParticlesPerThread` (0, the default, is none: an emit there warns once and emits nothing).

A particle layer of its own is a layer of `LAYER_KIND.PARTICLES`, and an emit names it. It can draw with another blend, at its own `zIndex`, and with a look shader:

```javascript
const { Scene, LAYER_KIND, BLEND_MODES } = WEED;

export class MyScene extends Scene {
  static config = {
    renderer: { ySort: true },
    particle: { maxParticlesPerThread: 50000 }, // the entities' layer: an emit with no `layer`
    layers: {
      smoke: {
        kind: LAYER_KIND.PARTICLES,
        zIndex: 3.5,
        maxParticlesPerThread: 200000, // default 100000
        sortWithEntities: true, // optional: each particle stands among the sprites, at the y of its floor
      },
      fire: {
        kind: LAYER_KIND.PARTICLES,
        zIndex: 3.6,
        maxParticlesPerThread: 50000,
        blendMode: BLEND_MODES.ADD, // optional; an additive layer draws colour only, like glows
        pixelSnap: true, // optional: snap each particle's centre to the pixel grid
      },
    },
  };
}
```

| Layer key | What it does |
| --- | --- |
| `kind` | `LAYER_KIND.PARTICLES` |
| `maxParticlesPerThread` | The capacity of each thread that emits ([Capacity](#capacity-and-limits)). Default 100000 |
| `zIndex`, `blendMode`, `alpha` | As any layer's. `Layer.get('smoke').alpha = 0.5` at run time applies to its particles |
| `sortWithEntities` | The layer's particles stand among the sprites (needs `renderer.ySort`) |
| `pixelSnap` | Snap each particle's centre to the pixel grid |
| `resolution` | The layer's render target against the canvas (default 1). A layer under 1 with blend normal or add, and not `sortWithEntities`, is drawn into a target that size and composed once: soft smoke at 0.5 costs a quarter of the fill, and the layer's alpha applies to its picture as a whole |
| `shader` | A look pass over the particles, as for a sprite layer ([LAYER_ROUTING.md](./LAYER_ROUTING.md)): `shader: { fragment: 'smokeLook', containerBlend: BLEND_MODES.ADD }` |

Sprites and decorations cannot be routed to a particle layer, and a layer of particles holds no sprite queue.

### Among the sprites

In an isometric or top-down world the painter's y-sort decides what hides what. Particles of the entities' layer, and of a layer with `sortWithEntities`, join it, and **each particle stands at the y of its floor**: a tree that stands lower hides the smoke behind it, and the smoke hides the trees behind it, particle by particle. One column of smoke, or one wide burst, can pass in front of some things and behind others.

```javascript
const { ParticleEmitter } = WEED;

// In a chimney's tick: the puffs stand on its foot and rise in z.
ParticleEmitter.emit({
  layer: 'smoke',
  count: 6,
  x: this.x,
  y: this.y, // the chimney's foot: the row every puff stands on
  z: 90, // the chimney's top
  vz: { min: 12, max: 36 },
  gravity: -7.2,
  lifespan: 2500,
  scale: { from: 0.3, to: 1.2 },
  alpha: { from: 0.5, to: 0 },
  texture: '_whiteCircle_64x64',
});
```

- **Where a particle stands.** At its y on the floor: where it is born, moved on by its own motion over the floor. Its height is in `z` and does not change where it stands, so the chimney's smoke stays on the chimney's row however high it rises, and a roof in front of the chimney hides it. A flat particle stands where it is drawn: one that climbs the screen also moves back among the sprites.
- **Solid and soft pixels.** A pixel with alpha 0.5 or more is solid: it hides what stands behind it, and what stands in front hides it, exactly, whatever order the particles were emitted in. A softer pixel is hidden by what stands in front of it, and blends with whatever is drawn behind it in the order the particles were emitted: two soft puffs over each other blend in emission order, not by depth. An additive layer has only soft pixels: they add up, and what stands in front of them hides them. What is soft in an entity hides no particle (a sprite's pixel under 0.5 that stands in front of a spark is drawn under it), except a lamp's halo: while particles show, the halos are drawn after them, so blood behind a lamp keeps the lamp's glow over it, and what stands in front of a halo still hides it. A particle drawn at an alpha under 0.5 is soft all over and is drawn once; over that it is drawn twice, so keep mist and thin smoke under it.
- **Look layers.** A layer with a look shader (`shader`, whose `containerBlend` must be `'normal'` or `'add'`) is sorted pixel by pixel too: the look runs over the particles as always, and each pixel of its finished picture stands where the particles under it do. Where two clouds overlap on screen and stand far apart on the floor, that pixel takes a place between them, so something standing between the clouds can be drawn wrongly there. When each cloud's own depth matters, keep the clouds in a layer without a look shader, or apart on screen. With another `containerBlend` the layer draws at its `zIndex` and says so once.
- **Without `renderer.ySort`.** The entities' layer draws its particles after the sprites. A layer with `sortWithEntities` draws at its `zIndex` and warns once.
- **Cost.** The particles test a depth that the sprites leave: while such particles are alive the sprites near them are drawn a second time, into the depth alone, and the lamps' halos once more after the particles. While a light in view has a halo, that depth holds every sprite in view, not only those near the particles, so that a tree in front of a lamp still hides its halo. A view whose sprites already write their pixel depth (`renderer.pixelDepth`) needs no second draw.
- **Layer settings.** The entities' layer's particles are drawn inside it, after the sprites: hiding that layer or lowering its alpha applies to them too. For a layer with `sortWithEntities`, the solid pixels of all such layers are drawn first, then their soft ones by `zIndex`.

## Seen from straight above

Where the camera looks straight down (`camera: { pitch: Math.PI / 2 }`, or `heightScaleY: 0`) a height moves nothing up the screen. A particle higher up is drawn larger and fainter instead; there is nothing to choose in the emit. A camera that looks from the side (`pitch: 0`) has no height to draw either, and does the same: there, give `flat: true` to what moves up and down the screen. The scene's `particle` keys set the curve:

| Key | Default | What it does |
| --- | --- | --- |
| `zenithalMaxHeight` | 50 | The height in px the next two are measured against |
| `zenithalScaleFactor` | 0.5 | Scale is multiplied by 1 + z / `zenithalMaxHeight` × this |
| `zenithalAlphaFade` | 0 | Alpha is multiplied by 1 − min(z / `zenithalMaxHeight` × this, 1). 0 is no fade |

```javascript
const { Scene, ParticleEmitter } = WEED;

export class TopDownScene extends Scene {
  static config = {
    camera: { pitch: Math.PI / 2 },
    particle: { maxParticlesPerThread: 20000, zenithalMaxHeight: 120, zenithalScaleFactor: 1, zenithalAlphaFade: 0.5 },
  };
}

// Blood from high up: it comes down larger and fainter, then stains the floor.
ParticleEmitter.emit({
  x: 300,
  y: 200,
  z: { min: 40, max: 120 },
  texture: 'blood',
  count: 12,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 60, max: 840 },
  gravity: 3600,
  stayOnTheFloor: true,
});
```

The camera's keys are in [the bible](./bible_of_weed_js.md#the-camera-and-light-pools-on-the-floor-configcamera-and-elevation).

## Presets

What a game emits again and again (the blood of every person a blast catches, the sparks of every shot) is a preset: `define` compiles the config once, and each emit gives only what varies. It takes half the time of a literal emit and makes no garbage.

```javascript
const { GameObject, ParticleEmitter, Transform } = WEED;

// Once, when the module loads.
const SPRAY = ParticleEmitter.define({
  layer: 'blood',
  x: { min: -4, max: 4 },               // 4 px either side of where the emit is
  z: { min: 10, max: 30 },              // this high above the emit's z
  speed: { min: 30, max: 180 },
  spread: 0.4,                          // radians either side of the emit's direction
  vz: { min: 60, max: 240 },
  gravity: 720,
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

- **`define(config)`** takes emit's keys, each a value, a range or an over-life op. It returns the preset's id. A key an emit does not read throws a `TypeError` when the preset is defined, so a typo shows. `x`, `y`, `z`, `toX` and `toY` are counted from the emit's place: `x: { min: -5, max: 5 }` is 5 px either side of `emitPreset`'s x, so a burst born all over a body is one preset.
- **`emitPreset(preset, x, y, z, count, dirX, dirY)`** returns how many particles it emitted. Each argument left `undefined` keeps the preset's value; given, it is this emit's. `count` is rounded; a count range of the preset is drawn each emit. `dirX` and `dirY` are a unit direction: with the preset's `speed` (and `spread`) they launch the particles, in the place of the preset's own `dirX`, `dirY` or `angleXY`; a `faceDirection` preset turns each particle to them. A preset with only `vx` and `vy` has no heading to turn. A direction of `(0, 0)` is a direction: pass `undefined` for none.
- **A few other keys for one emit: a `with*` chain.** Any `with*` on `ParticleEmitter` starts a chain; the chain's own `with*` add to it, and its `emitPreset` (or `emit`) is the one emit they act on, which spends them. Nothing is left over: a chain whose emit a branch skipped changes no other emit, neither one made straight from `ParticleEmitter`, nor a follower's, nor the next chain's. The chain is one object for the thread, so it allocates nothing:

| Override | What it does |
| --- | --- |
| `withVz(vz)` | Every particle launched at this `vz`, px/s (a burst that rises at one speed) |
| `withFlip(flipX, flipY)` | Every particle flipped so |
| `withScaleFactor(f)` | `scale` (or `scaleX` and `scaleY`) times `f`: every value and range end, from and to (a fire that dies down) |
| `withAlphaFactor(f)` | `alpha` times `f`, the same way |
| `withSpeedFactor(f)` | `speed` times `f`, both ends (sparks as fast as the barrel is wide); not `vx`, `vy` or `vz` |

```javascript
const { GameObject, ParticleEmitter, Flash, Transform, rng } = WEED;

// Once, when the module loads.
const SPARKS = ParticleEmitter.define({
  texture: 'spark',
  spread: 0.2, // radians either side of the emit's direction
  speed: { min: 120, max: 480 },
  vz: { min: -60, max: 180 },
  lifespan: { min: 80, max: 200 },
  scale: { min: 0.2, max: 0.5 },
  tint: { min: 0xffcc00, max: 0xffffff },
  despawnOnGroundContact: true,
});
const MUZZLE = ParticleEmitter.define({
  texture: ['muzzle1', 'muzzle2', 'muzzle3'], // one picked per particle
  scale: { min: 0.5, max: 1 },
  faceDirection: true, // turned to the emit's direction
  gravity: 0,
  lifespan: 50,
});
const MUZZLE_FLASH = Flash.define({ lifespan: 18, color: 0xffaa00, radius: 900, glow: 0, castShadows: false });

class Gunner extends GameObject {
  static shoot(i, dirX, dirY) {
    const x = Transform.x[i] + dirX * 20;
    const y = Transform.y[i] + dirY * 20;
    ParticleEmitter.emitPreset(MUZZLE, x, y, 30, 1, dirX, dirY);
    ParticleEmitter.emitPreset(SPARKS, x, y, 30, 10 + Math.floor(rng() * 6), dirX, dirY);
    Flash.spawnPreset(MUZZLE_FLASH, x, y, 30);
  }
}
```

```javascript
const { GameObject, ParticleEmitter, Transform, rng } = WEED;

const EMBERS = ParticleEmitter.define({
  texture: 'square',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 0, max: 60 },
  gravity: -360,
  lifespan: { min: 200, max: 500 },
  scale: 0.25,
  alpha: { min: 0.8, max: 1 },
});

class Campfire extends GameObject {
  /** `fade` goes from 1 to 0 as the fire dies: fewer, smaller and dimmer embers, each burst rising at its own speed. */
  static emitEmbers(i, fade) {
    const count = Math.floor(rng() * 3 * fade) + 1;
    ParticleEmitter.withVz(rng() * 120 + 120)
      .withScaleFactor(fade)
      .withAlphaFactor(fade)
      .emitPreset(EMBERS, Transform.x[i], Transform.y[i], 20, count);
  }
}
```

- **The same particles.** An emit of a preset writes the row the literal emit of its config writes (with the place added), and draws the same numbers from the seeded generator in the same order.
- **No garbage.** `emitPreset` allocates nothing: no config object, no range objects, no texture name built per shot. Its arguments go through a Float64Array (a double passed to a call TurboFan leaves out is boxed), and the front is small enough for V8 to inline whatever the caller's budget. A literal `emit({...})` allocates its literal and its ranges on every call.
- **Per thread, for good.** A preset id belongs to the thread that defined it: define presets at the top of the module that uses them, so each worker that imports it has its own. A scene change keeps them. The layer and the textures are names, looked up again in each scene.
- **When to use `emit`.** It is the one-off form: a level's opening fireworks, a tool, a config built at run time from data. It compiles its config on each call and allocates the caller's literal, which a one-off can afford and a per-shot or per-frame emit cannot. The keys mean the same in both forms.

## Bullets

A `BulletPool` bullet is drawn as a particle of its preset's layer (the entities' by default), one emit per shot: a streak that grows out of the muzzle, keeps its length in flight and drains into the point where it ended. The hit test stays on the CPU (the misc worker casts each bullet's step every frame); the GPU hears only when a bullet ends, so the drawn head stops where it hit.

```javascript
const { BulletPool } = WEED;

// Module level: a weapon. Every key is optional; BulletPool.DEFAULT is the engine's tracer with them all left out.
const RIFLE = BulletPool.define({
  damage: 0.66,
  speedFactor: { min: 0.9, max: 1.1 }, // each shot's speed times a number drawn here
  lifespan: 1000, // ms it flies when it hits nothing
  hits: [ENEMY, WALL], // the collision layers it hits (Collider.collisionLayer); it flies through the rest
  pierce: 2, // it goes through two of them and stops at the third, or at a wall
  streakMs: 100, // the streak's length in ms of flight; 0 draws the picture facing its flight
  texture: '_tracer', // white-hot head, yellow body fading out
  unshaded: true, // a tracer glows by night
});

// Per shot: x, y, z (the muzzle's height, positive up), vx, vy (px/s), the shooter's index (-1: none). Nothing allocated.
BulletPool.spawnPreset(RIFLE, muzzleX, muzzleY, 30, aimX * 2000, aimY * 2000, this.index);
```

- **Keys.** `damage`, `lifespan`, `speedFactor`, `hits`, `pierce`, `texture`, `streakMs`, `scale`, `alpha`, `tint`, `unshaded`, `lightRadius`, `layer`. Any other key throws and lists these.
- **What it hits.** Every active collider but its shooter's and the triggers, unless the preset has `hits`: a list of collision layers (whole numbers from 0 to 31). It flies through a collider of any other layer: a squad's shots through its own soldiers, with no `onGotShot` to ignore in them. An empty list hits nothing. Only the target's `collisionLayer` counts, not its `collisionMask` nor its `collisionGroupIndex`; `layer` is another thing, the render layer the bullet is drawn in.
- **Going through.** With `pierce: n` (a whole number from 0 to 255; 0 by default) a bullet hits `n` targets and flies on, and the next one stops it. Each runs its `onGotShot` once, nearest first, with the same damage, also when one step crosses several of them. What it flies through anyway (a trigger, another layer, its shooter) is not counted.
- **Walls stop it.** Whatever it has left, a piercing bullet ends at a wall: a chain and, in a scene with physics, every static body. A character with a `Collider` and no `RigidBody`, moved by hand, is a static body for the physics too, so it stops the bullet: give it a `RigidBody` (a kinematic one if nothing may push it) to be gone through. Dynamic and kinematic bodies are never walls: a door moved as a kinematic body is gone through. Without physics only a chain is a wall, and a box is gone through. For a bullet that goes through walls, leave their layer out of `hits`.
- **Capacity.** The entities' layer holds at least four times `bullet.maxBullets` emits (a shot's emit lives its lifespan, and a pool kept full fires again as its bullets hit); a bullet on a layer of its own counts against that layer's `maxParticlesPerThread`.
- **Ending one.** `BulletPool.despawn(i)` from any thread: the misc worker ends it at its next frame, and its streak drains where it is.
- **Hits a frame.** Each hit runs the target's `onGotShot`, at most `bullet.maxImpactsPerFrame` a frame: by default a quarter of `bullet.maxBullets`, from 64 to 4 096. No hit is lost past it: the bullets left wait where they were and hit in the frames after, which the console says once with the key to raise. A value of 0 tells nobody: every bullet ends at the first thing it hits, with `pierce` too.

## Following an entity

`ParticleEmitter.follow(entity, preset, options)` emits a preset from an entity on every frame, with no other call from the game: a trail, a smoking wreck, an engine's exhaust. It stops by itself when the entity despawns.

```javascript
const { GameObject, SpriteRenderer, ParticleEmitter } = WEED;

const EXHAUST = ParticleEmitter.define({ layer: 'smoke', texture: 'puff', lifespan: 600, speed: 90, spread: 0.4, alpha: { from: 0.6, to: 0 } });

export class Rocket extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    // 40 puffs a second, from 14 px behind its centre, thrown out of its back; they turn with it.
    this.exhaust = ParticleEmitter.follow(this, EXHAUST, { rate: 40, offsetX: -14, dirX: -1, dirY: 0 });
  }

  boost(on) {
    ParticleEmitter.setFollowRate(this.exhaust, on ? 120 : 40);
  }
}
```

| Option | What it does |
| --- | --- |
| `rate` | Particles a second of sim time (default 60). A pause stops it and `Time.scale` slows it. `setFollowRate(handle, rate)` changes it; 0 holds it without ending it |
| `offsetX`, `offsetY` | Where on the entity, in its own frame: x is the way it faces (default 0, 0) |
| `offsetZ` | Px above the entity's `z` |
| `dirX`, `dirY` | The direction of a preset with `speed`, in the entity's frame (`-1, 0` is out of its back). Left out, the preset's own |
| `turn` | `false` keeps the offset and the direction in the world's frame (default `true`: they turn with the entity) |

- **It returns a handle.** `ParticleEmitter.unfollow(handle)` stops it earlier. Both return `false` once the follower has ended.
- **Where it runs.** The follower belongs to the thread that called `follow` (the page or a logic worker). It emits from that thread's frame into that thread's ring and reads the entity's place from shared memory, so the entity may be any thread's. Call `unfollow` and `setFollowRate` on that same thread. A thread that cannot emit gets `-1` and one warning.
- **A spawn under way.** Called from `onSpawned`, it waits until the entity is live. Once the entity despawns it ends, even if another entity takes the slot at once.
- **Each frame it emits is one emit.** It takes a row of its ring ([Capacity](#capacity-and-limits)) while its particles live. 50 followers whose particles live 2 s use 6 000 rows at 60 Hz, so give their layer a `maxParticlesPerThread` of 8 192 or more.
- **Nothing per frame**: a frame of followers allocates nothing. A scene change ends them all.
- Each frame's particles start at the entity's place on that frame. A fast entity with a low rate leaves its trail in dots; raise the rate, or give the preset an `x` / `y` range.

## Clearing a layer

`ParticleEmitter.clear(layer)` takes every particle of a layer away at once, those in the air and those resting on the floor, whichever thread emitted them: a level that restarts without loading the scene again. Left without a `layer`, it clears the entities' particles.

```javascript
const { ParticleEmitter } = WEED;

function restartLevel() {
  ParticleEmitter.clear('smoke'); // a layer of its own
  ParticleEmitter.clear(); // the particles among the entities
  ParticleEmitter.emit({ layer: 'smoke', texture: 'puff', x: 400, y: 300, count: 30, lifespan: 2000 }); // drawn: it comes after
}
```

- **Any thread** can call it: the page, a logic worker, the physics or the misc worker. It costs a few atomic writes, whatever the layer holds.
- **What comes after stays.** An emit made after the clear, on the same thread, is drawn. One another thread makes at the very same moment may fall on either side.
- **Decals.** The stamps of particles still in the air are dropped with them; those already on the floor are the floor's and stay (`Decal`).
- A name that is not a layer of particles warns once and returns `false`.

## Capacity and limits

- **Capacity.** The entities' layer holds `particle.maxParticlesPerThread` (up to 1 048 575), a layer of its own its `maxParticlesPerThread` (default 100000, up to 16 777 216). **Each thread that emits has a ring that holds the next power of two of it** (at least 64): the page and each logic worker. A thread uses only its own ring, so there are no locks, and one that never emits never touches its ring.

  | `maxParticlesPerThread` | Ring of each thread |
  | --- | --- |
  | 20 000 | 32 768 |
  | 50 000 | 65 536 |
  | 100 000 | 131 072 |

- **Particles drawn.** A ring's capacity is how many particles of its emits it draws at once: those that have not ended and can be in view. What has ended, or is outside the view, takes no room. Past the capacity the oldest are left out (the newest are drawn), and one warning says so: `ParticleEmitter: "smoke" has more particles alive in view than this ring draws (131072): the oldest are left out.`
- **One emit.** An emit of more particles than the ring's capacity is cut to it, with one warning.
- **Emits a ring holds.** A ring keeps one row of 176 bytes for each emit, from the oldest whose particles are still alive to the newest: a row for every particle of its capacity up to 8 192, and one for every two above that, never more than 131 072 (23 MB; a ring of 131 072 particles has 65 536 rows, 11.5 MB). An emit takes one row, plus one for every 4 096 particles, so large emits are cheaper than many small ones. A thread that emits more often than its ring has rows for, while the oldest are alive, writes over them: their particles disappear early and one warning says so (`wrote over emits whose particles were still alive`). The rows are used in order, so while a long smoke lives, every short spark emitted after it keeps its row too. Long-lived particles thrown among thousands of short emits are the ones cut first: give them a layer of their own, or a larger `maxParticlesPerThread`. Best of all, make fewer, larger emits: one emit with a `delay` range spreads its particles over time.
- **Which threads emit.** The page and each logic worker. No other worker can (a custom worker, the engine's own): the emit warns once and does nothing.
- **Time.** Particles age by `Time.simNowMs`, the scene's clock: a pause or a hitstop stops them, and `Time.scale` slows them.
- **Stats.** `ParticleEmitter.stats('smoke')` reads a layer's rings (no name: the entities' layer; `null` when the scene has no such layer of particles). Its `capacity`, `emitted`, `emits` and `overflows` are the calling thread's ring: the particles it draws at once, the particles and the emits it has taken since the scene began (uint32 counts that wrap: a difference of two is `(b - a) >>> 0`), and how many times its live particles were lost (written over, or more in view than `capacity`: it should stay 0). `threads` has the same four for every thread's ring, the page's first, then each logic worker's. It makes a few objects a call: for a HUD or a check, not for every emit.

```javascript
const { ParticleEmitter } = WEED;

// Fill a ring once per life of its particles, as fast as it can draw them.
const ratePerMs = ParticleEmitter.stats('smoke').capacity / 2000; // particles that live 2 s
// On the page: every emitting thread's particles, for a HUD.
const all = ParticleEmitter.stats('smoke')?.threads.reduce((sum, ring) => sum + ring.capacity, 0);
```

Both backends, WebGL2 and WebGPU, run the same math in a vertex shader of their own (`src/shaders/gpuParticle.vert.glsl`, `gpuParticle.wgsl`) with no compute, and draw one instanced pass for each ring.

## Decals

Particles with `stayOnTheFloor` stamp the floor where they land. The scene's `particle` config turns the floor on:

| Key | What it does |
| --- | --- |
| `decals` | `true`: the floor keeps stamps (default false) |
| `decalsTileSize` | World px of one tile of the floor (default 256) |
| `decalsResolution` | Stamp pixels for each world px (default 0.5: a tile of 256 px is 128 pixels wide; a tile wider than 2 048 pixels, `decalsTileSize` times `decalsResolution`, is an error at load) |
| `decalsMaxMegabytes` | GPU memory the floor may take, in MB (default 128; 0: no cap). See below |

`Decal.stamp(config)` stamps the floor from game code, with no particle. It takes the emit's look (`texture`, or `spritesheet` / `animation` / `frame`; `x`, `y`, `scale` / `scaleX` / `scaleY`, `tint`, `alpha`, `blendMode`, `count`) and `rotation`: radians about the stamp's centre, clockwise on screen as a sprite's or a particle's, a number or a `{ min, max }` drawn per stamp. `Decal.stamp({ texture: 'scorch', x, y, rotation: 0.4 })` stamps the scorch turned 0.4 rad (23°); `rotation: { min: 0, max: 2 * Math.PI }` turns each of a `count` its own way. Where the turn is already at hand as a cosine and sine, pass `rotC` and `rotS` (both, as emit's; they win over `rotation`) and no trig runs: `Decal.stamp({ texture: 'scorch', x: e.x, y: e.y, rotC: e.forwardX, rotS: e.forwardY })` stamps along the way an entity faces (or `Transform.rotC[i]` / `Transform.rotS[i]`). The options literal costs nothing: `stamp` is small enough to be inlined into its caller, and the literal is then never built (no bytes allocated a call, turned or not). In a very long function that V8 does not inline into, keep one object and change its fields. A negative `scaleX` or `scaleY` stamps the picture mirrored, and a particle that is drawn flipped (`flipX`, `flipY`) lands flipped. A stamp samples the atlas the way a particle does (its filter and its mips), so any frame of any sheet can be stamped.

`Decal.stamp` queues the stamp and returns how many it queued (0 with decals off or the queue full: a full queue drops the stamp). It can be called from any thread, the misc worker's included, and the renderer draws it into the floor on its next frame. There is no read of a floor pixel: nothing keeps a copy of the floor on the CPU.

The floor lives on the GPU, in pages of tiles made as stamps reach new ground, and `decalsMaxMegabytes` is the memory it may take (128 MB holds 2 048 tiles of 128 by 128 pixels, the default tile, or 512 of 256 by 256). Past it a new tile takes the place of the tile farthest from the camera that is out of view and not under a particle still to land, and that tile's stains are gone; when every tile is in view or under a particle in flight, the stamp is dropped and a warning is given once. Without a cap a long game grows GPU memory until the browser drops the context. The Performance tab's GPU row shows the stamps drawn a frame, the tiles drawn and the pages' memory (`DECAL_STAMPS`, `DECAL_TILES_DRAWN`, `DECAL_MB`).

A lost GPU context loses the floor: a scene restarted after one comes back with a clean floor, and a save made then carries no decals ([Save and load](./SAVE_GAME.md)).

## Related

- [Particle lights](./PARTICLE_LIGHTS.md): `lightRadius` and `lighting.particleLights`
- [Layer routing](./LAYER_ROUTING.md): particle layers among the render layers
- [Flashes](./FLASHES.md): a light that lasts a few frames
- [LiquidFun (Box2D fluids)](./LIQUIDFUN.md)
- [`decal.js`](../../src/core/decal.js): `Decal.stamp` (game) and the save's decal calls
- [`particleEmitter.js`](../../src/core/particleEmitter.js): the public front, with its parameters
- Demos: [`blastforgeScene`](../../demos/blastforgeScene/explosions.js), [`zenithalParticleTestScene.js`](../../demos/zenithalParticleTestScene/zenithalParticleTestScene.js), [`bluePlatformerPlayer.js`](../../demos/platformerGameScene/gameObjects/bluePlatformerPlayer.js)
