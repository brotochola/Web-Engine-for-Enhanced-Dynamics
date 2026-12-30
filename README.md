# Web Engine for Enhanced Dynamics

**A multithreaded 2D game engine that makes the browser behave like a modern game console.**

`~1.7 MB` · `ECS` · `Box2D 3.2 on WebAssembly` · `LiquidFun fluids` · `WebGL + WebGPU` · `50,000+ entities at 60 FPS`

![npm](https://img.shields.io/npm/v/@weed.js/engine?label=npm&color=cb3837) ![license](https://img.shields.io/badge/license-ISC-blue) ![SharedArrayBuffer](https://img.shields.io/badge/zero--copy-SharedArrayBuffer-0f766e) ![WebGPU](https://img.shields.io/badge/WebGL%20%2B%20WebGPU-ready-5c3ee8)

**[▶ Live demos](https://weed.js.org/demos/)** · **[▶ Engine showcase (video)](https://youtu.be/V_4fTu9eKwo)** · **[Documentation](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/README.md)**

![The Buenos Aires demo: 60,000 people walking a barrio from one in the afternoon to eleven at night, with the shadows of the sun, the street lamps and the headlights](https://raw.githubusercontent.com/brotochola/Web-Engine-for-Enhanced-Dynamics/main/screen-capture.avif)

*The Buenos Aires demo with 60,000 people, from day to night in 20 seconds, its light at the highest settings*

Many browser games run simulation and rendering on a single thread. This engine does not. Physics, game logic, spatial queries, navigation and decals, render preparation, lighting, rendering and audio each run in their own worker and share memory through `SharedArrayBuffer`, with zero-copy data paths. The result is tens of thousands of simulated entities, real rigid-body physics, fluids, lighting and GPU compute at 60 FPS, in a browser tab, from a bundle of about 1.7 MB.

---

## By the Numbers

| Scenario                                                                     | Result                        |
| ---------------------------------------------------------------------------- | ----------------------------- |
| **50,000+ entities** chasing, shooting and fleeing, driven by state machines | **60 FPS**                    |
| **Bunnymark** sprite stress test                                             | **770,000 sprites at 60 FPS** |
| **26 WebAssembly kernels** (hand-written C, SIMD) for the hottest engine loops | pre-render **−42 %** (Predator), **−70 %** (10,000 animated characters) against the all-JS engine |
| Production bundle (Box2D + LiquidFun WASM included)                          | **≈ 1.7 MB**                  |
| Unit tests                                                                   | **5,000+** node tests         |

Measured on a mid-range laptop: AMD Ryzen 7 4800H, 16 GB RAM, NVIDIA GTX 1650.

---

## What You Get

**Simulation at scale**

- Pooled ECS-style entities backed by typed arrays, with data-oriented design (Structure of Arrays).
- Row-owned spatial hashing with precomputed neighbor lists.
- Flow-field and A\* pathfinding, finite state machines, DDA ray casting.

**Physics**

- **Box2D 3.2** compiled to multithreaded WebAssembly (pthreads, SIMD, shared memory). Not a JS reimplementation.
- **LiquidFun fluids** rewritten in C and parallelized to run next to Box2D, with two-way coupling between particles and rigid bodies.

**Rendering**

- WebGL and WebGPU backends, with custom instancing shaders. PixiJS is used sparingly.
- Custom shader layers, WebGPU compute layers (WGSL), mesh renderers.
- Point lights with projected and ray-cast shadows, day/night sun control.
- A 3D light mode for 2D sprites: height and normal maps, shadow maps from the sun and from each lamp that fall on sprites, depth per pixel, glowing sheets.
- Particles worked out on the GPU, by the hundred thousand, that stand among the sprites one by one.
- Decals, Tiled tilemaps, spritesheets and Adobe Animate exports.

**Developer experience**

- Plain JavaScript and browser-native ES modules; the demos run straight from `src/`.
- Debug UI with worker FPS stats, entity inspection, physics and navigation overlays.
- Production and debug builds, save games, and a documentation set under [`docs/`](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/tree/main/docs).

---

## Built Measurement-First

The engine is developed against numbers, not intuition.

- **5,000+ node tests** guard every change.
- **Microbenchmarks and scenario benchmarks** record per-frame step time, FPS and the duration of every process in every worker, plus full-engine tracing.
- **An AI-assisted optimization loop.** A coding agent reads the traces (V8 deoptimizations, hot functions, share of the 16 ms per-worker frame budget) and proposes optimizations. Each hypothesis lives in its own branch and is measured against the benchmarks and tests before it is kept. Winners are then combined and re-measured.
- **Results so far:** several V8 deoptimizations fixed, step time halved in several engine processes, and up to 70x more operations per second in some microbenchmarks.

---

## Why the Web

The engine is designed for developers who want the strengths of the browser as a game platform: open standards, instant URL-based distribution, inspectable source, and a runtime players already have installed.

The engine works with plain JavaScript and browser-native ES modules. Clone the repo and run `npm run dev` to load demos from `src/`. `npm i @weed.js/engine` installs only the bundled `dist/` builds.

---

## Architecture at a Glance

The engine brings console-style, data-oriented optimization patterns to the browser: pooled objects, dense memory, explicit worker ownership, and predictable frame pipelines. It treats the browser runtime with the seriousness of a console: keep hot data contiguous, avoid unnecessary allocation, move work off the main thread, and measure the result.

The engine splits work across specialized workers. Hot frame data lives in typed arrays on `SharedArrayBuffer`; control flow and setup still use `postMessage` and `MessagePort` where that is the right browser primitive.

| Worker                | Count | Primary job                                                             |
| --------------------- | ----- | ----------------------------------------------------------------------- |
| `spatialWorker`       | 0..N  | Spatial hash rebuilds and neighbor lists                                |
| `physics`             | 0..1  | Box2D 3.2 and LiquidFun (WebAssembly): the world's step, contacts, joints |
| `logicWorker`         | 1..N  | Entity `tick()`, lifecycle, collision callbacks                         |
| `miscWorker`          | 1     | Bullets, attached and swaying decorations, navigation                   |
| `preRenderWorker`     | 1     | Culling, animation, Y-sorting, render queue assembly                    |
| `lightingWorker`      | 0..1  | Shadow casters and walls, in a scene whose light has shadows or walls   |
| `pixiWorker`          | 1     | WebGL / WebGPU rendering on `OffscreenCanvas` (custom instancing)       |
| `audioMixerProcessor` | 1     | Real-time audio mixing on an AudioWorklet thread                        |
| `customWorkerHost`    | 0..8  | A game's own workers (`static customWorkers`), off the frame's path     |

The core design rule is single-writer ownership for each shared data region. That keeps most hot paths lock-free and allocation-light while still allowing all workers to read the state they need.

---

## Quick Start

```bash
git clone https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics.git
cd Web-Engine-for-Enhanced-Dynamics
npm install
npm run dev
```

Open `http://localhost:8000/demos/`, or use the port printed by the server if `8000` is already in use.

New here? [Start a game by copy and paste](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/START.md): three files and one command, without cloning this repository. Then build [Coin Rush](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/FIRST_GAME.md), a small complete game (`http://localhost:8000/docs/guide/first-game/` runs the finished one), and keep [Coming from Unity, Godot or Phaser](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/COMING_FROM.md) open beside it.

`SharedArrayBuffer` needs cross-origin isolation (COOP/COEP). Same headers unlock Box2D’s pthread pool. The included `npm run dev` server already sends them.

**Hot reload.** With `npm run dev` and `new GameEngine({ debug: true, hotReload: true })` (the demo page has it on), saving a script of the running scene puts the new code into the running game with no reload: every entity runs it from its next call, and the shared memory, entities and workers stay as they are. A change the running game cannot take (components, pools, adding a hook, an asset, the page) reloads the page instead and restores the scene where it was: every entity at its own index, its plain JS fields, shared resources, camera, tweens and `onSaveGame` data ([SAVE_GAME.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/SAVE_GAME.md#hot-reload-debug)). `WEED_HOT_RELOAD=0 npm run dev` turns the server side off.

---

## Demos

`npm run dev` (or the [live demo](https://weed.js.org/demos/)) opens a scene picker; every scene runs on the same engine build, nothing is a separate app.

- 🔥 **Burning Boxes** — WebGPU compute layer: a fire/smoke fluid sim (advection, buoyancy, pressure, swirls) driven straight from packed Box2D collider geometry and LiquidFun oil particles, stepped in WGSL on the GPU. `[demos/burningBoxesScene](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/tree/main/demos/burningBoxesScene)` · `[docs/guide/COMPUTE_LAYERS.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/COMPUTE_LAYERS.md)`
- 🌊 **LiquidFun Fluid** — six liquid tools (water, oil, cream, dulce de leche, rigid "ice" groups, elastic jelly) with distinct viscosity/tension/group flags, dynamic Box2D boxes falling into the tanks. `[demos/liquidFunDemoScene](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/tree/main/demos/liquidFunDemoScene)` · `[docs/guide/LIQUIDFUN.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/LIQUIDFUN.md)`
- 🧪 **LiquidFun Stress (bench)** — particle-count stress scene used by the benchmark harness.
- 💧 **Water & Boxes** — custom-layer metaball water (additive blend + threshold shader) next to regular Box2D boxes; CPU sprite density, no LiquidFun involved.
- 🐺 **Predators**, 🐦 **Boids**, 🐜 **Ants** — large-population entity/AI demos exercising spatial hashing and neighbor queries.
- 🚗 **Car**, 🔗 **Constraints**, 🐷 **Bad Piggies**, 🧱 **Mamushka Dig** — Box2D joints, constraint rigs, and destructible/dig terrain.
- ⛰️ **Destructible Terrain** — material+amount grid, marching squares, simplify + earcut, one Box2D body per island (`replacePolygons`). Ship, brush, laser. No harpoon. `[demos/destructibleTerrainScene](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/tree/main/demos/destructibleTerrainScene)`

The same picker also has Adobe Animate playback, tilemap navigation, ray casting, and `QueryAABB` demos.

---

## Install from npm

### Start a new game

[START.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/START.md): copy three files into an empty folder and run `node server.mjs`. You get a player to move and 300 balls to push, with no bundler and no `npm install`. Its server sends the two headers `SharedArrayBuffer` needs, and saving the game's file puts the new code into the running game.

### Add it to a project

```bash
npm i @weed.js/engine
```

```javascript
import WEED from '@weed.js/engine';

const { GameEngine, Scene, GameObject, RigidBody, Collider, SpriteRenderer } = WEED;
```

That default import is the **production** build: no debug overlay, smaller file. Develop with the debug build (panel, flags, `DebugDraw`), then switch before you ship:

```javascript
import WEED from '@weed.js/engine/debug';
```

Or, if you load a `<script>` / CDN URL, change `weed.bundle*.min.js` to `weed.prod.bundle*.min.js`. Same `WEED` gameplay API either way; `new GameEngine({ debug: true })` is a no-op overlay on prod.

Both styles work: `import WEED from '@weed.js/engine'` and then `WEED.Scene`, or named imports, `import { Scene, GameObject } from '@weed.js/engine'` (the ESM build exports every name, and they are the same objects as `WEED.X`). The UMD / `require` build returns the `WEED` object, so `const { Scene } = require('@weed.js/engine')` works too.

**Scene files use the global `WEED`.** The workers load your scene file too, so write it without an import: `const { Scene, GameObject } = WEED;`. The page's import defines `WEED`, and each worker defines its own. The file then runs on whichever build the page loaded. An import of the other build from a scene file would load a second engine.

`SharedArrayBuffer` needs cross-origin isolation (COOP/COEP) on the page that hosts the game. Hosts that cannot send those headers (GitHub Pages, any static server) need only `weed-sw.js`, which ships with the engine, next to your `index.html`: the engine registers it and reloads once on the first visit. Per-host setup (Vercel, Netlify, GitHub Pages, itch.io): [`docs/guide/DEPLOY.md`](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/DEPLOY.md).

### Browsers

| Browser | |
| --- | --- |
| Chrome and Edge on Windows, Linux and ChromeOS (x64 and ARM) | Supported: what the engine is built and measured on |
| Firefox (desktop) | Runs: every demo booted in release Firefox 158 (October 2026); not checked at each release |
| Safari, and any browser on iOS or macOS | Not supported |
| Phones and tablets (Android) | Not tested yet |

WebGL is the default renderer; WebGPU draws a scene that sets `renderer.backend: 'webgpu'` or has a compute layer or a
WGSL-only look. A page that is not cross-origin isolated does not start and says why ([DEPLOY.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/DEPLOY.md)).

### CDN (jsDelivr)

No install — import the prod ESM build from a module script. Your page still needs COOP/COEP for `SharedArrayBuffer`.

```html
<script type="module">
  import WEED from 'https://cdn.jsdelivr.net/npm/@weed.js/engine/dist/weed.prod.bundle.esm.min.js';

  const { GameEngine, Scene, GameObject } = WEED;
</script>
```

Or a classic script tag (UMD, sets `window.WEED`):

```html
<script src="https://cdn.jsdelivr.net/npm/@weed.js/engine/dist/weed.prod.bundle.min.js"></script>
```

Pin a version for real apps: `@<version>/...`, with the version you installed (it is in your `package.json`, and the engine exports it as `VERSION`). Bare `/npm/@weed.js/engine/...` tracks latest. There are four files, the **prod** and the **debug** build each as a module (`.esm.min.js`) and as a classic script (`.min.js`): `weed.prod.bundle.esm.min.js`, `weed.prod.bundle.min.js`, `weed.bundle.esm.min.js`, `weed.bundle.min.js`. `package.json` `main` / `module` / `exports["."]` are the prod ones; `exports["./debug"]` the debug ones.

---

## Minimal Entity Example

You define pooled entities, attach fixed components, and implement lifecycle hooks.

```javascript
// zombieScene.js: the scene and its entities. Workers load this file too.
const { GameObject, Scene, RigidBody, Collider, SpriteRenderer } = WEED;

class Zombie extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];

  onSpawned({ x = 0, y = 0 } = {}) {
    this.collider.radius = 12;
    this.collider.visualRange = 160;
    this.rigidBody.linearDamping = 0.02;
    this.x = x;
    this.y = y;
    this.setSpritesheet('zombie');
    this.setAnimation('walk_down');
  }

  tick(dtRatio, deltaTime, accumulatedTime, frameNumber) {
    for (let n = 0; n < this.neighborCount; n++) {
      const neighborIndex = this.getNeighbor(n);
      // Neighbors are precomputed by the spatial worker.
    }
  }
}

export class ZombieScene extends Scene {
  static config = {
    worldWidth: 5000,
    worldHeight: 3000,
    spatial: { cellSize: 128, maxNeighbors: 128 },
    logic: { numberOfLogicWorkers: 2 },
  };

  static entities = [[Zombie, 20000]];
  static queries = [[RigidBody, Collider]];

  // Always runs (new game and save load) — static world
  create() {}

  // New game only — serializable / dynamic entities
  createNewGame() {
    for (let i = 0; i < 20000; i++) {
      Zombie.spawn({
        x: this.rng() * 5000,
        y: this.rng() * 3000,
      });
    }
  }

  // After a save restore (optional)
  onLoadGame(payload) {}
}
```

The page starts the engine and loads that file:

```html
<script type="module">
  import WEED from '@weed.js/engine/debug';

  const game = new WEED.GameEngine({ debug: true });
  await game.loadScene(new URL('./zombieScene.js', import.meta.url).href);
</script>
```

Keep the scene and its entities in one file, or import entities from sibling files. Export the scene class, and keep the code that starts the game out of the scene file: the workers run that file too.

---

## Loading scenes

`loadScene` takes a **module URL**. Every worker imports that file, and with it every entity file the scene imports, so an entity needs nothing to tell the workers where it lives.

```javascript
await game.loadScene('/demos/predatorScene/predatorScene.js');
```

From a scene's own methods (a restart, the next level): `this.game.loadScene(import.meta.url, { data })`.

With a bundler, the scene file has to reach the browser as it is: `loadScene` hands its URL to every worker, which imports it with whatever it imports. Vite does not bundle a file named by `new URL('./scene.js', import.meta.url)`: it copies it as an asset (a small one becomes a `data:` URL), so a scene that imports a sibling fails once built (`Failed to resolve module specifier "./goblin.js"`, Vite 5.4). Put the scenes in Vite's `public/` folder, which is copied as it is, and load them by path. There they take the engine from the global `WEED`, which the page and every worker define, since nothing resolves a bare `import ... from '@weed.js/engine'` in a file the bundler does not process:

```javascript
// public/scenes/dungeonScene.js, its entities next to it, `const { Scene, GameObject } = WEED;`
await game.loadScene('/scenes/dungeonScene.js');
```

`loadScene` also takes the scene class (`loadScene(DungeonScene)`): the engine finds the class's file among the scripts the page loaded, or you name it with `{ scriptUrl }`.

Pass parameters with `data`: the scene gets them as `this.data` and as the argument of `preload`, `create` and `createNewGame`.

```javascript
await game.loadScene(url, { data: { level: 3, difficulty: 'hard' } });

// in the scene
createNewGame({ level }) {
  this.spawnLevel(level);
}
```

Import **the scene you are about to run**. Do not barrel every level in `main`. A menu should only `import()` / `loadScene` the URL for the level you click.

A game of several scenes may give their list to the engine: the debug bar's Scene tab has a button for each, and in a [multiplayer](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/MULTIPLAYER.md) game the others find in it the scene that the host loads. Nothing loads until `loadScene`.

```javascript
const game = new GameEngine({
  scenes: [
    { name: 'Dungeon', url: new URL('./scenes/dungeonScene.js', import.meta.url).href },
    { name: 'Town', url: new URL('./scenes/townScene.js', import.meta.url).href },
  ],
});
```

ESM modules already visited stay in the heap until reload. `destroy()` on a scene switch frees workers, shared buffers, and GPU resources — not the JS class. Cross-folder imports inside **your** scene (one level pulling entities from another) still load that subgraph; that is game code, not the catalog.

---

## What's Included

The engine is a full 2D game runtime, not just a renderer. The major subsystems are all built around pooled objects, typed arrays, shared memory, worker ownership, and low-allocation hot paths.

- **Pooled ECS-style entities**: `GameObject` instances are facades over typed arrays, with fixed component sets per entity type and reusable spawn/despawn pools.
- **SharedResource**: one `SharedArrayBuffer` per class for world blobs (grids, scores) that are not SoA × entity count. Scene declares `static sharedResources`; workers bind the class after `import()` of the scene module. Unmarked fields have one writer — pin it with `forceProcessOnLogicWorker`. `atomic: true` / `mailbox: true` on an integer field binds a mailbox (`GameState.score.add(1)`; raw view on `.view`). Details: `[docs/guide/MEMORY_STRUCTURE.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/MEMORY_STRUCTURE.md)`.
- **Particle emitter**: `ParticleEmitter.emit()` supports sparks, smoke, blood, muzzle effects, floor decals, alpha/scale/tint controls, gravity, and blending. The GPU works every particle out from its emit, so the CPU pays by the emit, not by the particle; a preset (`define`, `emitPreset`) emits with no garbage.
- **Bullets and projectile trails**: `BulletPool` and `BulletComponent` provide lightweight projectile slots, impact reporting, damage payloads, trail rendering, and visibility culling without turning every shot into a full entity.
- **Decorations and attachments**: `Decoration` handles trees, rocks, props, child decorations attached to entities, sway animation, custom anchors, tint, alpha, and Y-sort ordering.
- **Physics (Box2D 3.2)**: real Box2D 3 — the C rewrite — compiled to multithreaded WASM (SIMD + pthreads), not a JS reimplementation. Phaser games usually run Arcade or Matter on the main thread; the engine keeps the solver off-thread. Pose and velocity live on the WASM heap, with sequenced contact/command rings feeding logic workers. Circles, boxes, polygons, sensors, sleeping, layers/masks/`groupIndex`, damping, friction, world `maximumLinearSpeed`, and engine `Joint`s (`addDistance` / `addRevolute` / `addPrismatic` / `addWeld`). The WASM is embedded in each of the four bundles: no loose files to host. Details: `[docs/guide/PHYSICS.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/PHYSICS.md)`.
- **Fluids (LiquidFun)**: `liquidfun-c` — a from-scratch C17 particle sidecar on Box2D 3's public C API (not Google's C++ pasted in), compiled into the same WASM as rigid bodies. Particle pose (`count`/`x`/`y`/`alpha`/`weight`) lives HEAP-bound like `Transform`, no per-frame memcpy. Water, viscous/tensile liquids, and `SOLID`/`RIGID` particle groups two-way-couple with Box2D bodies; `QueryAABB`/`RayCast` walk the particle spatial hash. Two render paths — sprite density (atlas splat) or `LAYER_DENSITY_SOURCE.LIQUID_FUN` buffer density for large counts, straight from HEAP into a metaball-style layer. Details: `[docs/guide/LIQUIDFUN.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/LIQUIDFUN.md)`.
- **Spatial hashing**: row-owned spatial workers rebuild the grid, cache entity positions, reuse neighbor results when cells have not changed, and expose nearby entities through `this.neighborCount` / `this.getNeighbor(i)`.
- **Ray casting**: `Ray.cast`, `Ray.castWithInfo`, `Ray.castAll`, `Ray.linecast`, and line-of-sight helpers traverse the spatial grid with DDA and support collision layer masks.
- **Point lights and shadows**: `LightEmitter`, `ShadowCaster`, `Flash`, and `Sun` support point lights, glow sprites, temporary flashes, ambient lighting, day/night-style sun control, and shadows: a ShadowCaster casts its sprite, a volume (`setBox`, `addLevel`, `setHull`, with `lighting.maxVolumes`) or, in a flat view (`camera.pitch` 90 or 0), a wall that stops lamps (`setWall`).
- **3D light for sprites**: with an oblique `config.camera`, sheets with a `heightMap` and a `normalMap` are lit as the surfaces they show; the shadows (`lighting.shadows`) are shadow maps that fall on whatever has height and take out only their own light, so a lamp still lights the sun's shadow; `DirectionalSprite` gives each light the frame it sees; `ShadowCaster` says per entity whether the sun and the lamps see a card, a solid or nothing; depth per pixel corrects the painter where sprites have height maps or decorations are faces; unshaded sheets keep their colour at night. Details: the 3D light mode in `[docs/guide/bible_of_weed_js.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/bible_of_weed_js.md)`; showcase: `demos/lightBenchScene`.
- **Layers**: built-in layers are decals, cast shadows, entities, lighting, and light glows. A sky, cover, or tilemap is a scene-declared scenery layer. There is no default background slot. Custom layers can route entities, decorations, bullets, trails, and glow sprites into separate render queues, and a `LAYER_KIND.PARTICLES` layer holds particles of its own.
- **Custom shader layers**: custom layers can define fragment shaders, uniforms, blend modes, render-target resolution, and a two-render-texture pipeline for effects like metaballs, fog, heat distortion, glow accumulation, water, and other screen-space passes.
- **Compute layers (WebGPU)**: generic compute on a custom layer — engine packs Box2D collider geometry and live LiquidFun particle poses into GPU storage buffers, dispatches scene-declared WGSL passes (ping-pong textures, iteration, camera/zoom-gated skips), and pins the last write as the layer's look texture. No built-in fire/fluid shader ships; the engine only does the plumbing (bind-layout inference, `FrameData` UBO, panel-driven uniforms). A scene with a compute layer or a WGSL-only look draws with WebGPU; others draw with WebGL unless they set `renderer.backend`. Details: `[docs/guide/COMPUTE_LAYERS.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/COMPUTE_LAYERS.md)`.
- **Tilemaps**: `TileMap` loads Tiled JSON maps, stores layer GIDs in `SharedArrayBuffer`, and answers allocation-free `getTileId` / `hasTile` from any worker. The pixi worker uploads native GID page meshes (RGBA8, 2048-tile pages, GLSL + WGSL) once; the frame only moves the camera. There is no `@pixi/tilemap` chunk stream. Details: `[docs/guide/TILEMAP.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/TILEMAP.md)`.
- **Rendering**: the pre-render worker builds double-buffered render queues, Y-sorts sprites, advances animations, prepares shadows/lights, and feeds a WebGL / WebGPU renderer running on `OffscreenCanvas`. Sprites are drawn with custom instancing shaders; PixiJS is used sparingly.
- **Animation**: `SpriteSheetRegistry`, `AdobeAnimRegistry`, `SpriteRenderer`, and `AdobeAnimComponent` cover spritesheets and Adobe Animate-style exports.
- **Navigation**: `NavGrid` provides SAB-backed walkability data, flowfield requests, and A\* path requests computed off the logic hot path.
- **Audio**: `SoundManager` uses an AudioWorklet mixer with a shared slot buffer for low-overhead play requests from the main thread or workers, including pitch, volume, loop, pan, and distance attenuation.
- **Input and camera**: keyboard, mouse, edge-triggered mouse events, camera follow, zoom, and shared input/camera buffers are available inside workers.
- **FSM helpers**: `FSM` and `FSMState` support behavior and animation state machines without imposing a specific gameplay architecture.
- **Debugging tools**: the debug UI includes worker FPS stats, performance panels, scene/entity/decorations/layers/navigation panels, selected entity inspection, visual aids, physics debug rendering, navigation debug rendering, raycast debug drawing, and configurable debug flags.
- **Multiplayer**: several pages in one scene over WebRTC, with no game server: one player hosts, and `static networkSync` on a class puts its entities on the others' pages. The `PlayerInput` component says which player drives an entity and has that player's keyboard and mouse (`this.playerInput.keyboard`), one's own character answers at once, and an army of thousands fits a home link. See `[docs/guide/MULTIPLAYER.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/MULTIPLAYER.md)`.
- **Save games**: sparse snapshots of `static serializable` active entities (IndexedDB + DebugUI **Saves** tab). Scene hooks: `create()` (always), `createNewGame()` (fresh start), `onLoadGame(payload)` (after restore). See `[docs/guide/SAVE_GAME.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/SAVE_GAME.md)`.

Everything performance-critical is aggressively optimized: pooled allocation, dense typed-array component storage, `SharedArrayBuffer` data paths, single-writer regions, preallocated scratch buffers, compact active/visible lists, double-buffered render queues, worker-side broadphase/physics/render preparation, and benchmark scripts for measuring worker throughput.

---

## Common APIs

```javascript
// Input
Keyboard.isDown('w');
Mouse.isButton0Down;
Mouse.x;
Mouse.y;

// Camera
Camera.follow(this.x, this.y);
Camera.setZoom(1.5);

// Particles (the scene's config says how many it holds: particle: { maxParticlesPerThread: 20000 })
ParticleEmitter.emit({
  texture: 'spark',
  x: this.x,
  y: this.y,
  z: 20, // px above the floor
  count: 12,
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 60, max: 180 },
  lifespan: 800,
});

// Flashes (see docs/guide/FLASHES.md on GitHub) — castShadows defaults true; false = light only
Flash.spawn({
  x: this.x,
  y: this.y,
  z: 30,
  lifespan: 50,
  color: 0xffaa00,
  radius: 1000,
  castShadows: false, // muzzle: skip point-shadow work
});

// Queries inside worker/entity code
const allEnemies = Query.query([RigidBody, EnemyComponent]);
const activeBodies = Query.queryActiveEntities([RigidBody]);
const activeEnemies = Query.queryActiveEntities([RigidBody, EnemyComponent]); // a combination: in the scene's static queries
```

---

## Tests

In a clone of the repository:

```bash
npm test
```

runs the node suite (no browser needed).

---

## Documentation

Docs live in the GitHub repo, not in the npm tarball. Start with the [docs index](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/README.md).

| File                                                                                                                                  | Contents                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| [docs/guide/START.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/START.md)                                 | A new game by copy and paste: three files, one command          |
| [docs/guide/FIRST_GAME.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/FIRST_GAME.md)                       | Your first game, step by step (Coin Rush)                       |
| [docs/guide/COMING_FROM.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/COMING_FROM.md)                     | Unity / Godot / Phaser concept map                              |
| [docs/guide/bible_of_weed_js.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/bible_of_weed_js.md)         | Practical quick reference and engine contracts                  |
| [docs/guide/MULTIPLAYER.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/MULTIPLAYER.md)                     | Games for several over WebRTC: rooms, `networkSync`, `networkPredict`   |
| [docs/guide/SAVE_GAME.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/SAVE_GAME.md)                         | Save and load, `create` / `createNewGame` / `onLoadGame`, the Saves tab |
| [docs/guide/COMMON_MISTAKES.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/COMMON_MISTAKES.md)             | What the engine warns about, and how to fix each mistake        |
| [docs/guide/CUSTOM_WORKERS.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/CUSTOM_WORKERS.md)               | The game's own workers (`static customWorkers`)                 |
| [docs/guide/WORKERS_ARCHITECTURE.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/WORKERS_ARCHITECTURE.md) | Worker roles, data flow, message protocols                      |
| [docs/guide/CHOOSING_WORKERS.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/CHOOSING_WORKERS.md)           | Which worker does a job, and when to switch renderer paths      |
| [docs/guide/MEMORY_STRUCTURE.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/MEMORY_STRUCTURE.md)         | Shared memory layout and ownership map                          |
| [docs/guide/COMPONENT_STORAGE.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/COMPONENT_STORAGE.md)       | Dense component storage policy                                  |
| [docs/guide/SPATIAL_HASHING.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/SPATIAL_HASHING.md)           | Spatial grid and neighbor query pipeline                        |
| [docs/guide/PHYSICS.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/PHYSICS.md)                           | Box2D 3.2 worker pipeline and invariants                        |
| [docs/guide/LIQUIDFUN.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/LIQUIDFUN.md)                       | liquidfun-c fluids, HEAP-bound particle pose, body coupling     |
| [docs/guide/LAYER_ROUTING.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/LAYER_ROUTING.md)               | Render layers, scenery, custom layer routing                    |
| [docs/guide/COMPUTE_LAYERS.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/COMPUTE_LAYERS.md)             | WebGPU compute layers, Box2D/LiquidFun GPU packing, WGSL passes |
| [docs/guide/PARTICLES.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/PARTICLES.md)                       | ParticleEmitter: keys, height and floor, layers, presets        |
| [docs/guide/PARTICLE_LIGHTS.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/PARTICLE_LIGHTS.md)           | `lightRadius`: particles that light the floor                   |
| [docs/guide/FLASHES.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/FLASHES.md)                           | Flash.spawn, castShadows, light budget                          |
| [docs/guide/TILEMAP.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/TILEMAP.md)                           | SAB-backed Tiled map API                                        |
| [docs/guide/RAYCASTING.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/RAYCASTING.md)                     | Grid-based raycast API                                          |
| [docs/guide/ENTITY_TEMPLATE.js](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/ENTITY_TEMPLATE.js)           | Copy-paste entity starter                                       |
| [docs/guide/DEPLOY.md](https://github.com/brotochola/Web-Engine-for-Enhanced-Dynamics/blob/main/docs/guide/DEPLOY.md)                             | Headers for SharedArrayBuffer per host (Vercel, Netlify, GitHub Pages, itch.io), and `weed-sw.js` for hosts without them |

---

## Package Entry Points

| Import                  | Resolves to                                                                 |
| ----------------------- | --------------------------------------------------------------------------- |
| `@weed.js/engine`       | The production build (`weed.prod.bundle.esm.min.js`; `require`: `weed.prod.bundle.min.js`) |
| `@weed.js/engine/debug` | The debug build, with the debug UI (`weed.bundle.esm.min.js`; `require`: `weed.bundle.min.js`) |
| `@weed.js/engine/weed-sw.js` | The service worker that adds the COOP/COEP headers on hosts that cannot send them |

Both builds carry the same types (`types/weed.d.ts`).

---

## License

ISC
