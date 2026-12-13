# Using WeedJS

These notes are for someone writing a game on the engine. Specs live here. The measurement log and the project journal do not.

## Start here

A new game: [`START.md`](./START.md), three files to copy into an empty folder and one command.

| File | Use it for |
| --- | --- |
| [`START.md`](./START.md) | A new game by copy and paste: the page, the game, its server, and how to put it online |
| [`FIRST_GAME.md`](./FIRST_GAME.md) | A complete small game in 13 steps (runnable: [`first-game/`](./first-game/)) |
| [`COMING_FROM.md`](./COMING_FROM.md) | Unity / Godot / Phaser names for WeedJS concepts, and where your code runs |
| [`bible_of_weed_js.md`](./bible_of_weed_js.md) | Scene contract, entity lifecycle, tags, collision, layers, audio, common limits |
| [`SAVE_GAME.md`](./SAVE_GAME.md) | Sparse save/load, `create` / `createNewGame` / `onLoadGame`, IndexedDB, the Saves tab |
| [`CUSTOM_WORKERS.md`](./CUSTOM_WORKERS.md) | The game's own workers (`WEED.CustomWorker`, `static customWorkers`): off the frame chain, `send` to them, the rules |
| [`WORKERS_ARCHITECTURE.md`](./WORKERS_ARCHITECTURE.md) | Worker roles, data flow, scaling, message protocols |
| [`CHOOSING_WORKERS.md`](./CHOOSING_WORKERS.md) | Which worker does a job (`packGpuSprites`, `sortSprites`, `skipCull`, the opaque pass, the backend): when to switch, what to look at |
| [`MEMORY_STRUCTURE.md`](./MEMORY_STRUCTURE.md) | SharedArrayBuffer layouts, who writes, who reads, SharedResource blobs |
| [`ENTITY_TEMPLATE.js`](./ENTITY_TEMPLATE.js) | A minimal entity, with worker-safe imports and lifecycle hooks |
| [`DEPLOY.md`](./DEPLOY.md) | The two headers `SharedArrayBuffer` needs, per host (Vercel, Netlify, GitHub Pages, itch.io, …) |
| [`COMMON_MISTAKES.md`](./COMMON_MISTAKES.md) | What the engine warns about (once, in the console), what each mistake did before, how to fix it |
| [`MIGRATING.md`](./MIGRATING.md) | Moving a game to a new release: what each release makes a game change (from v0.18.0: particles, bullets, the baked atlas, sound, saves) |

## Subsystems

| File | Use it for |
| --- | --- |
| [`COMPONENT_STORAGE.md`](./COMPONENT_STORAGE.md) | Dense component storage, and when sparse storage is worth it |
| [`SPATIAL_HASHING.md`](./SPATIAL_HASHING.md) | Spatial grid, neighbor reuse, collision candidates |
| [`PHYSICS.md`](./PHYSICS.md) | Box2D, RigidBody and Collider, fixtures, contacts, joints, sleep |
| [`LIQUIDFUN.md`](./LIQUIDFUN.md) | Fluids on Box2D, flags, body collision |
| [`LAYER_ROUTING.md`](./LAYER_ROUTING.md) | Render layers, backgrounds, custom layer rules |
| [`COMPUTE_LAYERS.md`](./COMPUTE_LAYERS.md) | WebGPU compute layers, body pack, pass layouts |
| [`PARTICLES.md`](./PARTICLES.md) | `ParticleEmitter.emit`: every key, height and the floor, flat particles, layers, presets (a burst defined once, emitted per shot), capacity, decals |
| [`PARTICLE_LIGHTS.md`](./PARTICLE_LIGHTS.md) | `lightRadius`: particles that light the floor, opt-in, cost |
| [`FLASHES.md`](./FLASHES.md) | `Flash.spawn`, flash presets, `castShadows`, the light budget |
| [`TILEMAP.md`](./TILEMAP.md) | Tiled JSON, shared tile data, queries, GID page meshes |
| [`RAYCASTING.md`](./RAYCASTING.md) | Grid raycasts, line of sight, layer masks |

Related code: [`../../src/box2d/README.md`](../../src/box2d/README.md), [`../../src/index.js`](../../src/index.js), [`../../demos/`](../../demos/).
