# Moving a game to a new release

What a game written for the last release must change to run on the next one. Each section is one release; read the
ones between yours and the one you move to. Everything else a release changes (fixes, speed, new keys that change
nothing unless set) is in its notes.

## From v0.18.0

Most games need sections 1 to 4: particles, bullets, the baked atlas and sound. Sections 5 to 8 matter only where the
game uses what they name.

### 1. Particles: one `emit`

Every particle is drawn by the GPU now; the CPU particles and their component are gone. Every way to emit is one call,
`ParticleEmitter.emit`, and every way to define a preset is `define`. The keys are in [PARTICLES.md](./PARTICLES.md).

| v0.18.0 | Now |
| --- | --- |
| `emitGpu({ layer, heighted: true, … })` | `emit({ layer, … })`: height and a floor are the default |
| `emitGpu({ layer, … })`, `emitFlat({ … })` | `emit({ flat: true, … })`: in the screen plane, no floor, gravity 0 unless given |
| `emitZenithal({ … })` | `emit({ … })`, with a camera that looks straight down (`heightScaleY: 0`) |
| `emitAlongLine({ x0, y0, x1, y1, … })` | `emit({ flat: true, x, y, toX, toY, count, … })`: `count` is 1 unless given (it was 8) |
| `defineFlat({ … })`, `defineZenithal({ … })` | `define({ flat: true, … })`, `define({ … })` |
| `layers: ['a', 'b']`, `renderOnly` | one emit for each layer |
| `LAYER_KIND.GPU_PARTICLES` (`'gpuParticles'`) | `LAYER_KIND.PARTICLES` (`'particles'`) |
| a `SPRITES` layer that an emit named | a `LAYER_KIND.PARTICLES` layer with its own `maxParticles` |
| `sortY`, `gpuRings`, `renderer.maxPainterSplits` | gone: nothing to set |
| `lighting.maxParticleLights: 256` | `lighting.particleLights: true`, with no cap |
| `CAMERA_TYPES`, `PARTICLE_SORT_BIAS` | gone: the view is the camera's |
| `ParticleComponent.x[i]` and the pool's counts | nothing: no particle is read back |

What behaves differently with the same keys:

- An emit with no `layer` goes among the entities. `particle.maxParticles` is how many of those each emitting thread
  has room for, and a layer's `maxParticles` is per emitting thread too (it was shared out between the threads).
- `lifespan: 0` ends at once; it meant no end. Use `Infinity`.
- `rotation` adds to the facing (`faceDirection`, or `rotC` and `rotS`); it replaced it.
- A preset's own `x`, `y` and `z` are kept, and what `emitPreset` is given is added to them; it replaced them.
- A particle with no `vz` and no `z` is born on the floor and stays there; one with `vz` above 0 takes off.
- A seeded game sees other particles: an emit takes one number from `rng()` for every 4 096 particles.
- An emit no longer feeds a `DENSITY` or a `COMPUTE` layer, and `shader.maxParticles` of a density layer does nothing
  (it warns). `physics.liquidFun.maxCount` is that layer's limit.

### 2. Bullets: drawn as GPU tracers

A bullet is a particle drawn by the GPU; the hit test is the CPU's, as before. Bullet presets lose their sprite keys.

| v0.18.0 | Now |
| --- | --- |
| `spawnPreset(preset, x, y, offsetY, vx, vy, ownerId)`, `offsetY` negative up | `spawnPreset(preset, x, y, z, vx, vy, ownerId)`, `z` the muzzle's height, positive up |
| `trailWidth`, `anchorX`/`anchorY`, `rotation`, `spriteRotation`, `spriteRotC`/`spriteRotS`, `offsetY`, `layers` | gone: each throws, naming what took its place |
| a bullet with no `texture` drew nothing | it draws `'_tracer'`, the engine's own |
| a bullet flew until it hit something or left the world | it also ends after its preset's `lifespan` (1 000 ms by default) |
| `layer`: a sprite layer | `layer`: a particle layer (`LAYER_KIND.PARTICLES`); the entities' by default |

New keys: `lifespan`, `speedFactor`, `streakMs`, `unshaded`, `lightRadius`
([PARTICLES.md, Bullets](./PARTICLES.md#bullets)).

### 3. A baked atlas: bake it again

`assets.bigAtlas` is `{ data: '….bin', image: '….webp' }`, no longer `{ json, png, maps }`. An atlas baked with v0.18.0
does not load, and the error says how to bake it again: open the debug UI, Scene tab, **Bake**, and pick the folder
the files go to. `npm run bake:atlas` is not in the npm package. A scene with a baked atlas downloads nothing else of
it, so the `textures`, `spritesheets`, `LpcCharacters` and `AdobeAnimateAnimations` beside `bigAtlas` must be the list
it was baked from (it warns when they are not).

Gone from `SpriteSheetRegistry`: `register`, `registerProxy`, `setDecalFrameMapping`, `frameDimensions`,
`decalFrameNameToId`, `buildFrameDimensionArrays`, `MaxRectsPacker`, `createBigAtlas`, `getFrameDimensions` and
`getFrameDimensionsById` (use `frameSizeOf`). Gone from `Scene`: `prepareAdobeAnimateAssets` and
`finalizeAdobeAnimateAssets`.

### 4. Sound: each sound declared once

`static audios` is an object, not an array: `name: url` or `name: { src, channel, volume, pitch, loop, radius,
minMsBetweenPlays }`. `src` may list several recordings; `pitch` is a rate or `[lowest, highest]`. A wrong key or value
throws when the scene loads, naming the sound.

| v0.18.0 | Now |
| --- | --- |
| `play(nameOrId, volume, rateMin, rateMax, loop, mute, worldX, worldY, channel)` | `play(name, x, y, z)`: the rest is the sound's declaration; returns a voice |
| `stopSlot(slot)` | `stopVoice(voice)` |
| `importSoundIdMap`, `exportSoundIdMap`; `id`, `url`, `path` in a manifest entry | gone; `getSoundId(name)` gives the index `play` also takes |

What sounds different: a sound with a place is heard from the middle of the view and fades to 0 at its `radius`
(3 000 px by default); one at the screen's edge is about half as loud as one in the middle. The same sound with a place
plays at most once in 45 ms (`minMsBetweenPlays`), so a volley of one sound from many places is heard as a few, spread.
A loop out of earshot keeps its voice and sounds when the camera arrives (`play` returned -1 for it).

### 5. Saves: format 11

A save made with v0.17.0 or v0.18.0 does not load; the load is refused with the version the save has. Saves made from now
on survive an update that reorders the game's characters, layers, textures or states, since they are found by name.

### 6. Workers live across scene changes

The spatial, logic, particle, pre-render and renderer workers of a scene that ends are reset and reused by the next one
(`new GameEngine({ keepWorkers })`, `true` by default). The engine's own state is reset, but module-level state in the
game's own files (a top-level `let`, a static that a game class writes) stays in those workers across scene changes, as
it always did on the main thread. Reset it in `create()`, or pass `keepWorkers: false`.

### 7. Despawn, spawn and loads mean what they say

These fixes change what a game sees where it relied on the old behaviour:

- `despawn` and `despawnAll` act on the entities that are there when they are called: a despawn right after a spawn
  calls the spawn off (no `onSpawned`, no `onDespawned`), and entities spawned after a `despawnAll()` stay.
- What was sent to an entity that died (a velocity, a knockback, a kinematic target) no longer reaches the one that takes its slot.
- `Ray.cast` and `Ray.castAll` with a target past `maxDist` look as far as `maxDist` (they answered no hit).
- A* paths longer than `navigation.maxPathLength` start at the agent (they held the cells nearest the target).
- A query for a component that no entity of the scene has finds nothing (it found everyone).
- A Tiled map saved as base64, or infinite, is refused, naming the setting to change.

### 8. Smaller changes

- `isometricPrism` sheets: a footprint written in the sheet's json wins over the inferred one.
- `setWall` takes no options (TypeScript stops compiling a call that passes `shape`).
- An Adobe character with no `anchorX` / `anchorY` stands on its own 0,0 in every clip: positions made up by clip
  to make up for the old anchor must go.
- In the types: `QuerySystem` and `TileMapLayer` are interfaces (no such classes are exported), and an Adobe
  `setAsset` takes `layerMask`, not `layerId`. Gone from the types as from the engine: `Layer.setStaticBackground` and
  its sisters, `Layer.ENTITIES` and the like (use `Layer.entities`), `Query.bindWorker`.
- `npm create weed-game` is gone: a new game starts from [START.md](./START.md).
- `particle.swayFrequencyBuckets`, `decoration.swayDecimation` and `DecorationPool.swayFrequencyBuckets` are gone: world
  decorations sway on the GPU, every one every frame. Take them out of the config.
- Sheets exported with trimming draw each frame where it was in the untrimmed picture: a sprite moved by hand to hide
  the jump from one frame to the next must lose that offset, and a prebaked atlas must be baked again.
