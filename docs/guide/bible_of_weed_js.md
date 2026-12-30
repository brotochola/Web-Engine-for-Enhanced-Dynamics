# WEED.js Quick Reference

The engine's API and how it works, section by section.

## Practical Limits

| Resource | Current Limit |
|---|---|
| Entity indices | `config.entityIdWidth` **'auto'** (default): `Uint16` (`0..65534`) while the scene's pools hold at most 65535 entities, `Uint32` past that, ceiling **1048575**. `16` or `32` forces one |
| Total pooled entities | `65535` at 16-bit ids, `1048575` at 32, with physics too (Box2D's tables are sized from the scene: about 1.1 KB of Box2D memory a body, so raise `physics.wasmMemoryMB` with the count) |
| Decoration / bullet pools | `decoration.maxDecorations`, `bullet.maxBullets`, each up to **1048575**. A pool of at most 65535 keeps `Uint16` slot ids (`0..65534`); past that it takes `Uint32` ones, decided per pool from its own maximum, whatever `entityIdWidth` is |
| Particles | `particle.maxParticlesPerThread` (the entities' layer, up to **1048575**) and a particle layer's `maxParticlesPerThread`. A particle has no slot id: each thread that emits has a ring of the next power of two of it ([PARTICLES.md](./PARTICLES.md#capacity-and-limits)) |
| QuerySystem component mask width | `64` components |
| QuerySystem entity-type mask width | `64` entity types |
| Spatial grid cells | No 65535 cap. The neighbor-cell cache is `Uint16` until `totalCells > 65535`, then `Uint32` |
| Default max neighbors/entity | `128` (raise via `spatial.maxNeighbors` for dense flocks) |
| Max entities/cell | `255` hard cap (`Uint8` count), `64` default |
| Contact ring | `'auto'` default (`physics.contactRingCapacity`): `4×` body pools rounded up (`8192` floor) when any entity has `CollisionListener`, `256` without one. Overrun drops contacts; it is not a pair cap of 10000 |
| Joint entity ids | Width 16 packs `(entityA << 16) \| entityB`. Width 32 stores `entityA` and `entityB` as two `Uint32` columns. The joint **slot** stack stays `Uint16` |
| Collision layers | `32` (Uint32 bitmask) |
| Audio mixer slots | `128` default (`audio.maxSlots`) |
| Audio channels | `8` (`SoundManager.MAX_CHANNELS`) |
| Max rendering layers | `16` (`Layer.MAX_LAYERS`) |
| ColliderFixture pool | `physics.maxFixturePoolSize` (global slots, default `0`) |
| Explicit mesh vertices | `renderer.maxMeshVerts`, default `0`. `Uint16` vertex counts and indices up to `65535`, `Uint32` past that, cap `1048576`. `renderer.maxMeshIndices` caps at `4194304` |
| Box2D memory | `physics.wasmMemoryMB`, `16..2048` MB, default `128`. Fixed while the scene runs; running out stops physics with an error that names the key. Sizes: [PHYSICS.md](./PHYSICS.md#physics-memory-physicswasmmemorymb) |
| Default custom layer maxItems | `5000` |
| Audio playback rate range | `0.25..4` |
| Sound ID type | `Int32` (index into per-name ID map) |

`entityIdWidth` is decided when the scene is built, from every pool it declares (its `static entities` and the Flash pool lighting adds), and bound once when the scene allocates shared buffers. Width 32 widens the threads' lists of entities, grid slots, and neighbor lists to 4 bytes; a scene of up to 65535 entities keeps 16-bit ids and pays nothing for it. Bunny mark (250 001 entities, physics off) gets 32.

---

## Scene Contract

Every scene defines:

- `static config` (engine settings)
- `static assets` (textures/spritesheets; optional prebaked `bigAtlas`; flowfields, shaders, tilemaps; the scene's own `files`; `.lpc` characters, `LpcCharacters`)
- `static audios` (optional: each sound once, with its channel, volume, pitch and recordings; see "Sound")
- `static entities = [[EntityClass, poolSize], ...]`
- `static queries = [[ComponentClass, ...], ...]` (the combinations `Query.queryActiveEntities()` is asked for)
- `static sharedResources = [[SharedResourceClass, schema], ...]` (optional world blobs — not SoA × entityCount)
- `static customWorkers = [[WorkerClass, { count, fixedFps, noLimitFPS }], ...]` (optional: the game's own workers, off the frame's path; [CUSTOM_WORKERS.md](./CUSTOM_WORKERS.md))

```javascript
class MyScene extends WEED.Scene {
  static config = {
    worldWidth: 2000,
    worldHeight: 2000,
    spatial: { cellSize: 128, numberOfSpatialWorkers: 1 },
    logic: { numberOfLogicWorkers: 1, staggeredUpdates: false },
    physics: { subStepCount: 4 }, // enabled defaults true; false skips Box2D WASM
    particle: { maxParticlesPerThread: 2000 },
    decoration: { maxDecorations: 1000 },
  };

  static entities = [[MyEntity, 5000]];
  static queries = [[WEED.RigidBody, MyCustomComponent]];
}
```

### The scene's config while it runs (`Scene.config`)

`Scene.config` is the running scene's config, resolved: its `static config` over the engine's defaults. It is the same on every thread, like `Scene.send`: the page, an entity on a logic worker, a custom worker. Inside the scene, `this.config` is the same object once the workers have started, from `preload()` on. A scene class's own `static config` stays its declaration.

A few keys are live. Reading one gives its value now, and writing one reaches every worker from its next frame:

- `lighting.updateInterval`: an integer from 1 to 60; anything else throws a RangeError.
- `lighting.sun`: every key except `startHour` and `colors`. Each one writes the word the `Sun` accessor of the same name writes (the night's keys are `Sun.nightIntensity`, `nightColor`, `nightFrom` and `nightTo`), with Sun's ranges, so the two ways read the same value.
- `lighting.sun.dayCycle.enabled` and `dayDurationMinutes` (minutes above 0; anything else throws a RangeError).
- `renderer.atlasMipmapFilter`: `'linear'` or `'nearest'` (anything else throws a RangeError); the renderer reads the atlas that way from its next frame ("Sprites seen small" below).
- `renderer.renderScale`, `renderer.autoQuality` and `renderer.autoQualityMinFps` ("Fewer pixels on a weak GPU" below).

```javascript
// A quality menu, on the page or in an entity: the light every second frame from the next one.
Scene.config.lighting.updateInterval = quality === 'high' ? 1 : 2;

// The sun, both ways: the config's key and Sun's accessor write the same word.
Scene.config.lighting.sun.skyLight = 0.5;
Sun.skyLight = 0.3;
Scene.config.lighting.sun.skyLight; // 0.3 (as a float32: 0.30000001192092896)
```

`Sun` stays where the sun's computed state is read while it runs: `Sun.hour`, `Sun.nightFactor`, the shadows' direction and length. While the day cycle runs it sets the sun's angle, elevation (both radians, as every angle), intensity and colour every frame, through the config as through Sun. In a scene without lighting (or without a sun) a live key keeps what you write and changes nothing.

Every other key applies when the scene loads. Writing it while the scene runs throws a TypeError that names the key, for example `config.renderer.resolution applies when the scene loads: set it in the scene's static config`. So do a key the scene never had and a `delete`. To change such a key, set it in `static config` and load the scene again. An entity's `this.config` (`GameObject.config`) is the config as it loaded: it is fast to read in a hot loop, and live values come from `Scene.config`.

### Scene boot lifecycle

After workers are ready, `Scene.init()` calls hooks in this order (workers still paused until the end):

1. **`preload()`** — infrastructure (tilemap background, camera prep, nav). Messages reach paused workers before frame 1.
2. **`create()`** — always runs (new game **and** save load). Put static world here: props, lights, non-serializable entities, decorations.
3. Then **exactly one** of:
   - **`createNewGame()`** — new game only. Spawn `static serializable = true` entities (player, NPCs, …).
   - **`onLoadGame(payload)`** — after the engine restores a save (serializable entities + camera/sun). Load-only hooks go here.
4. Main loop + worker `start`.

```javascript
class MyScene extends WEED.Scene {
  static config = {
    layers: { ground: { kind: WEED.LAYER_KIND.TILEMAP, zIndex: 0.5 } }, // the layer the tilemap goes on
  };

  async preload() {
    // A layer's config can name its scenery (tilemap: 'myTilemap'), or preload sets it:
    await WEED.Layer.ground.setTilemap('myTilemap', { scale: 1 });
  }

  create() {
    Tree.spawn({ x: 100, y: 100 }); // static — always
  }

  createNewGame() {
    MySoldier.spawn({ x: 200, y: 200 }); // skipped when loading a save
  }

  onLoadGame(payload) {
    // Optional: UI, quests, follow-up after restore
  }
}
```

Do **not** check inside `create()` whether a save is being loaded. Use `createNewGame` / `onLoadGame` instead.

`game.loadScene(url, { data })` hands parameters to the scene (level number, a menu choice): `this.data`, also the argument of `preload`, `create` and `createNewGame`. It lives on the main thread; entities get what they need through `spawnConfig` or a `SharedResource`. `scene.loadGame(slot)` remounts with the same `data`.

**When a load fails.** The promise of `loadScene` rejects when the scene or one of its workers fails before the scene runs (a sheet that is not there, a `create` that throws), and the engine can load another: `try { await game.loadScene(level); } catch (error) { await game.loadScene(menu); }`. The red notice on the page goes with the next load.

**Loading screen.** `onLoadProgress(done, total, stage)` runs on the main thread once per finished boot step: `audio`, `scripts`, `buffers`, `adobe`, `atlas`, `tilemaps`, `flowfields`, `files`, `shaders`, `sounds` (the asset steps finish in any order), `workers`, `world` (last, right before the first frame). Drive an HTML bar from it; when the menu owns the bar, pass the same callback as `loadScene(url, { onProgress })`. A throw in it is logged and loading goes on.

```javascript
onLoadProgress(done, total, stage) {
  bar.style.width = `${(100 * done) / total}%`;
  label.textContent = stage;
}
```

Full save API: [`docs/guide/SAVE_GAME.md`](./SAVE_GAME.md).

### Prebaked bigAtlas

At boot the engine packs a scene's `textures`, `spritesheets`, `.lpc` characters and Adobe Animate assets into one atlas (its sheets keep their names: `civil1` + `"hurt"`), in a worker. The browser keeps the packed atlas, so the next visit loads it instead of packing it again (`assets.atlasCache: false` turns that off). To skip the packing on the first visit too, and to download less, bake the atlas once and point the scene at it.

Open the scene with the debug build (`@weed.js/engine/debug`, and `debug: true` in `GameEngine`), press **Bake** in the debug bar's **Scene** tab, and pick a folder of your project: the engine packs what the scene declares, writes the files there, and shows the line the scene loads them with. There is nothing to install. A browser without a folder picker (Firefox, Safari) downloads the files instead.

```javascript
static assets = {
  bigAtlas: {
    data: '/demos/img/baked/MyScene/bigAtlas.bin',
    image: '/demos/img/baked/MyScene/bigAtlas.webp',
  },
  // What the atlas is baked from: not downloaded while bigAtlas is set.
  textures: { ... },
  spritesheets: { ... },
  LpcCharacters: { ... },
};
```

A scene loads its bake or the files declared beside it, never both: with `bigAtlas`, none of those `textures`, `spritesheets`, `LpcCharacters` and `AdobeAnimateAnimations` is downloaded, since the bake has their pictures and the characters' animations. They stay declared as the list the bake is made from. When that list changes (a texture added, a sheet renamed), the console asks for a new bake; a file changed under the same name does not show there. For that, the bake writes `bigAtlas.sources.json`, every file it read with its SHA-256: a test that hashes those files again can tell when the bake is older than its sources. The same assets always pack the same way, so two bakes give the same files.

`bigAtlas.bin` says where everything is and holds the characters' animation tables; what several characters have alike is in it once. `bigAtlas.webp` is the picture, without loss (a `.png` past 16 383 px a side, WebP's limit). A bake belongs to the engine version that made it: when the format changes, an older one does not load. Take `bigAtlas` out of the scene's `assets`, so it loads from its own files, and bake it again.

The LPC Crowd demo shows the difference: its 47 characters are 54 MB of `.lpc` files, and its bake is 8 MB.

**A smaller picture.** `bigAtlas.webp` is an ordinary lossless WebP, and the browser writes it fast, not small. A slower encoder often holds the same pixels in less: the LPC Crowd's went from 8.1 to 4.5 MB, and another demo's grew, so keep the smaller of the two. [squoosh.app](https://squoosh.app) does it in a web page (WebP, with *Lossless* on and the most effort), and so does ffmpeg, if you have it:

```bash
ffmpeg -i bigAtlas.webp -c:v libwebp -lossless 1 -compression_level 6 -quality 100 -pix_fmt bgra smaller.webp
```

Put it in the place of the other, under the same name. It has to stay lossless: a lossy one blurs each frame into its neighbours.

In the engine's own repository, `npm run bake:atlas -- --scene /demos/predatorScene/predatorScene.js --export PredatorScene --out demos/img/baked/PredatorScene --ffmpeg` bakes a demo from the command line, with that last step.

An atlas larger than `assets.maxAtlasWidth` × `maxAtlasHeight` (within the GPU's largest texture) goes on several pages, the layers of one texture array: still one bind and one draw. Each frame stays on one page. A bake writes the other pages beside the first (`bigAtlas-1.webp`, `bigAtlas-2.webp`, ...) and `bigAtlas.bin` names them: `assets.bigAtlas.image` is the first.

A sheet exported with trimming (TexturePacker's `spriteSourceSize` and `sourceSize`: the transparent border cut off each frame) draws every frame where it was cut from, so `setAnchor` and the sprite's size are those of the frame before trimming. Export sheets without rotation: a frame with `rotated: true` is drawn turned, and the engine says so once per sheet.

### Sprites seen small: the atlas's mip filter (`renderer.atlasMipmapFilter`)

With mip levels (`renderer.mipmaps`, on by default with a linear atlas) a sprite drawn smaller than its picture reads a smaller copy of the atlas. `renderer.atlasMipmapFilter` says how, for the whole atlas: every sprite, particle and fill, and the static, cover and tiling layers made from its frames.

```javascript
static config = {
  renderer: { atlasMipmapFilter: 'nearest' }, // one copy a sprite: cheaper on the GPU, a step in sharpness while zooming
};

// Or while the game runs, from any thread (a graphics menu): the renderer's next frame reads it.
Scene.config.renderer.atlasMipmapFilter = lowQuality ? 'nearest' : 'linear';
```

- `'linear'` blends the two copies nearest the sprite's size on the screen (trilinear): it changes smoothly while the camera zooms.
- `'nearest'` reads only the copy nearest its size: fewer texels a pixel. The price is a step in sharpness: while the zoom moves, a sprite turns a little sharper or softer at once where its size crosses from one copy to the next, instead of gradually. At a fixed zoom it looks much like trilinear, a little crisper at some zooms and softer at others. It is the whole atlas, so the lamps' halos and the lit trees and houses change too, not only the small sprites: in Predator by night a third of the pixels change at zoom 0.3.
- Unset (`null`, the default): as `renderer.atlasScaleMode`, so trilinear on the default linear atlas. `Scene.config.renderer.atlasMipmapFilter` reads the value it resolved to.
- What it saves, Predator by night (crowd 2.5, the light in 3D, zoom 0.216 at 1920 × 1080), GPU time a frame trilinear → nearest: on a Radeon iGPU 14.2 → 13.6 ms with WebGL (-5 %) and 13.4 → 12.2 ms with WebGPU (-7 %), the entities' draws -8 % and -12 %; on a GTX 1650 the entities' draws 1 to 2 % less and the frame within its noise.
- Anything else throws when the scene loads; a write while it runs takes `'linear'` or `'nearest'` (a RangeError otherwise).
- Without mip levels (`renderer.mipmaps: false`, or a nearest atlas without them) there is one level and it changes nothing.
- WebGL and WebGPU.

### Fewer pixels on a weak GPU (`renderer.renderScale`, `renderer.autoQuality`)

On an integrated GPU the pixels are often what a frame waits for. `renderer.renderScale` draws the frame at a share of the canvas's width and height, from 0.25 to 1 (the default), and the browser stretches the picture back to the canvas. The game's coordinates, the camera and the mouse stay the canvas's. At 0.5 the frame draws a quarter of the pixels, softer.

`renderer.autoQuality` (off by default) lets the renderer choose: while the frames are drawn slower than `renderer.autoQualityMinFps` (55 by default) for about a second, it lowers the quality one step, the cheapest loss first:

1. the light at half its `lighting.resolution` (where the light draws into a target of its own, as it does under 1);
2. the light and the shadows computed every other frame (`lighting.updateInterval` 2 at least; a larger one of the game's stays);
3. the frame at 3/4 of `renderer.renderScale`;
4. the frame at 1/2 of it.

A scene without lighting has the last two. With the frame rate back for 5 seconds it raises the quality a step; a step up that has to come down again within 3 seconds failed, and the next try of it waits twice as long (up to 2 minutes), so a load between two levels settles instead of swinging. Level 0 is the scene as configured. `AutoQuality.level` reads the level on any thread (to show it in a menu, or spawn less), and `AutoQuality.maxLevel` the scene's lowest.

```javascript
static config = {
  renderer: { autoQuality: true, autoQualityMinFps: 50 },
};

// A graphics menu, on the page or in an entity: the three keys are live.
Scene.config.renderer.autoQuality = menu.auto;
Scene.config.renderer.renderScale = menu.auto ? 1 : menu.resolution; // 0.25 to 1

// What it chose: 0 as configured, up to AutoQuality.maxLevel.
const reduced = AutoQuality.level > 0;
```

- What it buys where the GPU sets the frame: on a Radeon iGPU at 1920 × 1080, a stress scene of self-shadowed renders and 16 lamps drew 38 frames a second as configured and 58 with `autoQuality`, settled at level 1 (the light at half resolution); with 64 lamps, 18 and 58, at level 4.
- It reads only the time between the frames the renderer draws. A frame set by another worker (physics or the game's logic) gets no faster from fewer pixels: the levels go down and stay there, and the frames keep their rate. Turn it on where the GPU is what the frame waits for.
- Each change of level makes the light's target again or resizes the canvas's pixels, a frame's hitch at most; with `autoQuality` off and `renderScale` 1 the renderer reads one word a frame and draws everything at full size.
- The debug UI's GPU row shows the level (Quality).

### Static flowfields

A static flowfield is one direction per cell, baked once (by an editor or a script) and sampled by game code: `NavGrid.requestVectorFromStaticFlowfield(name, x, y, out)` fills `out` with x and y in -1..1, and with 0, 0 where the field has no direction or outside it. What samples every frame asks for the field's handle once, and samples by it (no lookup by name, and the numbers go into a typed array):

```javascript
const _dir = new Float64Array(2);

class Walker extends GameObject {
  // A handle is the thread's: each logic worker's copy of the walker asks for it when it is made. Set in onSpawned, it
  // would be on the spawning worker's copy alone, and another worker may tick the walker.
  field = NavGrid.getStaticFlowfieldHandle('sidewalks'); // -1 if no such field

  tick() {
    NavGrid.sampleStaticFlowfield(this.field, this.x, this.y, _dir); // _dir[0], _dir[1]: the same numbers
    this.addAcceleration(_dir[0] * 200, _dir[1] * 200);
  }
}
```

A handle is good until the scene unloads. List the files in `static assets`:

```javascript
static assets = {
  flowfields: {
    sidewalks: '/game/data/ff_sidewalks.bin', // WeedJS's binary format
    roads: '/game/data/ff_roads.json', // or JSON
  },
};
```

The main thread fetches them all at once at boot (the `flowfields` step of `onLoadProgress`) and keeps the cells the world touches, in shared memory: every worker reads the same copy. A file's format is read from its first bytes, not from its name.

**Binary**, the one to ship. Little-endian: a 24-byte header, never compressed, then the cells.

| Offset | Type  | Field                                                                                    |
| ------ | ----- | ---------------------------------------------------------------------------------------- |
| 0      | 4 B   | `"WEFF"`                                                                                 |
| 4      | u8    | version: 1                                                                               |
| 5      | u8    | compression: 0 none, 1 gzip                                                              |
| 6      | u16   | reserved: 0                                                                              |
| 8      | u32   | width in cells                                                                           |
| 12     | u32   | height in cells                                                                          |
| 16     | f64   | cell size in world px                                                                    |
| 24     | cells | width × height × 2 bytes, row by row from the top: x then y as Int8, -127..127 for -1..1 |

With compression 1 the cells are one gzip stream (write it with `CompressionStream('gzip')`, or convert JSON fields with `node scripts/flowfieldToBinary.mjs ff_*.json` in the engine's repo; `--raw` leaves the cells uncompressed). The browser opens it with `DecompressionStream`, so the download is small whatever the server does, and the cells are then used as they are: nothing is parsed. The ten fields of the Buenos Aires demo's barrio take 3.7 MB as JSON and 116 KB in this format, and 5 to 6 ms of the main thread at boot instead of 18 to 21 (Chromium).

**JSON**: `{ "metadata": { "widthCells", "heightCells", "cellSizePx" }, "data": [...] }`, where `data` holds rows of `[x, y]` or `null`. Each component becomes `Math.round(clamp(v, -1, 1) * 127)`, so a JSON field and its binary copy sample the same.

### A scene's own files

A scene that reads its own data (a level, a map, a table) lists the files in `static assets.files`. The engine fetches them with the atlas, the sounds and the rest, all at once (the `files` step of `onLoadProgress`), and hands them over as `this.files` before `preload()` runs, so the scene does not wait for them after the engine is ready:

```javascript
static assets = {
  files: {
    floor: '/game/data/floor.bin', // its bytes: an ArrayBuffer
    level: { url: '/game/data/level1.json', as: 'json' }, // parsed
    notes: { url: '/game/data/notes.txt', as: 'text' },
    traffic: { url: '/game/data/traffic.bin.gz', decompress: 'gzip' }, // gunzipped: an ArrayBuffer
  },
};

async preload() {
  const floor = new Uint8Array(this.files.floor);
  this.buildLevel(this.files.level, floor);
}
```

`as` is `'arrayBuffer'` (the default), `'text'` or `'json'`. `decompress: 'gzip'` gunzips a body that is gzip and leaves alone one a server already decoded (sent with `Content-Encoding`). A file that does not load, or a JSON one that is not JSON, stops the load with its URL. The files stay on the main thread: a worker that needs their data gets it through a `SharedResource` or its entities' spawn config.

### Characters from the generator (`LpcCharacters`)

A character made with the character generator ([characters.lpc](https://github.com/brotochola/characters.lpc), Download → Character file) is one `.lpc` file: its pieces, every action in four directions, the parts a blast throws and the credits of its art. List them in `static assets.LpcCharacters` and play them with `LpcAnimComponent`:

```javascript
static assets = {
  LpcCharacters: {
    m01: { url: '/demos/img/lpc/m01.lpc' }, // every action
    // only what this scene plays: the rest takes no room in the atlas
    w01: { url: '/demos/img/lpc/w01.lpc', excludedActions: ['slash', 'thrust', 'spellcast', 'shoot'] },
  },
};
```

Every action of the file loads, as every animation of a spritesheet does. `excludedActions` names the ones not to load: they get no clip, and a piece that only they draw gets no atlas frame, so a scene that plays a few actions of many characters packs a smaller atlas. The parts (`parts.blown`) always load. A name the file does not have warns once at load; `play()` or `setAsset()` of a left-out action warns once and the character keeps playing what it played. `demos/img/lpc/` holds the characters the demos and the tests use (`index.json` lists them); `scripts/lpcRandomCharacters.mjs` makes them again with the generator.

The engine reads document version 4 of the file; an older one fails its load with "export it again". In version 4
every frame of every action rests on the action's anchor (the entity's `x`, `y`), so a game can switch action at any
frame and nothing jumps. The art carries no motion: a jump's height, a run's bounce or a blast's flight is the game's
code, through the entity's position and its height above the floor (`z`, "Height above the floor"). A pose turned in
the screen's plane (a fall to the side) says so in the file, and the engine lays it on the floor from there.

With the scene's lights on (`lighting.enabled`), the file's normal map loads with its pieces: each layer takes the
lamps' and the sun's light by its own normals, turned and mirrored with the layer, so a person with a lamp behind them
goes dark in front. The file's height map is not used: it is relief out of each piece's card, not height above the
floor.

Characters of one body have nearly the same normals under the same piece, so a scene with many keeps them once: two
characters' maps of one piece become one when the mean angle between their normals is at most
`assets.shareNormalsWithinAngle` of the scene's config (radians, `Math.PI / 12`, 15°, by default), and what the shared map lacks under a piece
(longer hair, a wider skirt) is filled with that piece's own normals. A baked atlas keeps the maps as they were shared when it was baked. The normal maps of the 47 characters in
`demos/img/lpc/` take 50 MB of video memory at 0, 17 at 0.17 (10°) and 7 at π/12 (15°).

```javascript
static config = {
  assets: { shareNormalsWithinAngle: 0.17 }, // radians (10°): closer to each character's own maps, more video memory; 0: only identical maps
};
```

A character faces as a `DirectionalSprite` does ("Sprites drawn from several directions"): `setAsset` starts it facing the camera; `facing`, `lookAt` and `facingFrom` (`'manual'`, `'velocity'`, `'rotation'`) say where it looks, `turnMargin` keeps it from flickering on a border, and it draws the nearest of its four directions. `play(action)` plays in the direction it faces. A turn keeps the action's phase, and a direction the action lacks keeps the clip it draws. `direction` reads the one drawn (`'up'`, `'left'`, `'down'`, `'right'`) and `onDirectionChanged` hears it change. A class lists `LpcAnimComponent` or `DirectionalSprite`, not both. With a `ShadowCaster`, each light casts the direction that faces it: the sun the side it sees, each lamp its own, with the same frame of the action, so a lamp at a person's side casts their profile. A frame the `.lpc` marks `"shadow": { "view": "fromCamera" }` (a body lying on the floor, whose other directions are drawings of a body lying another way) casts the direction drawn, for every light; `shadowCaster.setSprite({ view })` chooses for the entity ("How each asset casts").

```javascript
class Walker extends GameObject {
  static components = [LpcAnimComponent];
  onSpawned() {
    this.lpcAnimComponent.setAsset('m01', 'walk');           // facing the camera
    this.lpcAnimComponent.facingFrom = 'velocity';           // then where it moves
  }
  shoot() { this.lpcAnimComponent.play('shoot', false); }    // in the direction it faces
}
```

### Characters from Adobe Animate (`AdobeAnimateAnimations`)

Animate's "Generate Texture Atlas" writes three files; list them in `static assets.AdobeAnimateAnimations` and play the clips with `AdobeAnimComponent`:

```javascript
static assets = {
  AdobeAnimateAnimations: {
    hero: {
      atlas: '/img/hero/spritemap1.json',
      animation: '/img/hero/Animation.json',
      png: '/img/hero/spritemap1.png',
    },
  },
};

class Hero extends GameObject {
  static components = [AdobeAnimComponent, ShadowCaster];
  onSpawned() {
    this.adobeAnimComponent.setAsset('hero', 'idle'); // its clips are the symbols of the Animate file, by name
  }
}
```

The entity's `x`, `y` falls on the 0,0 of the clip, the registration point of its symbol in Animate, in every clip it plays. That point is where the character stands: what is in front is decided there, and its shadow starts there. So in Animate put the 0,0 between the feet, in every symbol the game plays. For art drawn about another point (the middle of the body), set where the feet are instead:

```javascript
this.adobeAnimComponent.setAsset('hero', 'idle', { anchorX: 0.454, anchorY: 0.941 });
```

`anchorX` and `anchorY` are fractions of the clip's box (all it draws over all its frames): 0, 0 its top left corner, 1, 1 its bottom right. One you set is kept for every clip, and each clip has a box of its own, so clips of different shapes want an `anchorX` and `anchorY` each, or the 0,0 in the feet.

---

## Entity Model

- Entities are pooled; no runtime allocation per spawn.
- `GameObject` is a facade over typed arrays.
- Component sets are fixed per class (`static components`).
- Spawn and despawn through the class, the same call in the scene and in entities: `const e = Enemy.spawn({ x, y })` returns the Enemy (`null` when the pool is full), `Enemy.despawn(e)` (or its index), `Enemy.despawnAll()`. An entity ends itself with `this.despawn()`.
- A spawn is live at once when your thread sets it up. From the scene, or for a class pinned to another logic worker, a logic worker sets it up next frame: pass its setup in the spawn config, because the spawn overwrites anything written to it before.
- The page holds an instance per pool slot too, so `GameObject.get(i)`, `Enemy.getFirstActiveInstance()` and the components (`e.health.hp`, `e.x`) work in scene code. `tick` and the callbacks run on the logic workers only. Page instances are frozen: a plain field written there (`e.hp = 2`) throws, since no `tick` would read it.
- **Components are the entity's state; plain fields are per-thread scratch.** Every logic worker has its own copy of each instance, and so has the page. One logic worker runs an entity's `tick`, callbacks and messages from its spawn to its despawn: the one its class or its spawn is pinned to (`forceProcessOnLogicWorker`), or the one its index says. `onSpawned` runs on the thread that spawned it and `onDespawned` on the one that despawned it, which may be others, and an instance is its pool slot's: the next entity there finds the fields as the last one left them. Use plain fields for caches and temp buffers you can rebuild; what `onSpawned` sets, what another entity's code, the page or a save must see goes in a component.
- **Two logic workers can write another entity's numbers at the same moment.** `Health.hp[other] -= 10` reads and then writes: of two such hits in one instant, one is lost. Either the entity does it itself, in its own `onCollisionEnter` or on a message (`Enemy.sendFast(10, other)`), since one worker runs all its code; or the number is in an `Int32Array` column (hundredths, if it takes fractions) and the hit is `Atomics.sub(Health.hp, other, 10)`. Where only one may do a thing, the call that does it says who did, in ONE of the two hooks of a contact: `if (Coin.despawn(coin)) score++`. Do not end or change `other` only because you touched it.
- **A per-entity number that takes fractions every tick goes in a component, not a plain field.** Chrome keeps such a field as a pointer to a boxed number, so each write (`this.phase += dt * 0.01`) allocates one: a stress scene with that in every entity's tick made 21 MB/s of garbage. A component column is a typed array and allocates nothing. Integers and objects in plain fields are fine; start a field that will hold fractions as a fraction (`0.5`, or `NaN` for "not set"), never `0`.
- Neighbor access in hot paths:
  - `this.neighborCount`
  - `this.getNeighbor(i)`
  - `this.getAllNeighborIds()`
  - Code that holds an index, not an instance (a `static tickAll`, a static hook), reads `Grid.getNeighborCount(i)` and `Grid.getNeighbor(i, k)` (`const { Grid } = WEED;`). A base class whose method more than four entity types inherit reads them too: past four types V8 stops inlining that method's `this.neighborCount` and `this.getNeighbor(k)`, about 20 ns a neighbour against Grid's 5 (2 to 4 ns while four types or fewer share it).
  - A neighbour can be dead: an entity that despawned stays in the others' lists until each is refreshed, up to 15 frames later (`spatial.neighborReuseMaxFrames`; up to 29 with `neighborTickInterval: 15`). Code that acts on a neighbour asks first: `if (Transform.active[n] === 0) continue;`.
  - An entity gets its list when it has a visualRange (`this.collider.visualRange > 0`): that is what a visualRange says, that its code reads its neighbours. Without one its `neighborCount` is 0. The lists exist from the game's first frame: the spatial workers build them before the start. Each list costs spatial time, so give a visualRange only to entities that read their neighbours, and keep it tight. (In a scene with walls, a light that casts gets a list too: its walls.)
  - Code that only sums its neighbours (a separation push, a flock's centre and heading, the nearest enemy) can ask the spatial workers for the sums instead: `static neighborAggregates` on the class, then one row of `NeighborAggregates` a tick instead of a read per neighbour ([Spatial hashing, "Neighbour aggregates"](./SPATIAL_HASHING.md#neighbour-aggregates)).

Lifecycle hooks: `tick(dtRatio, deltaTime, accumulatedTime, frameNumber)` each frame, or `static tickAll(list, count, dtRatio)` for the whole type (see Workers), or neither for a type whose FSMs are all it runs (see State machines), and the hooks below. After every `tick()`, each frame, `tickOnAllScreens()` (or `static tickAllOnAllScreens(list, count, dtRatio)`): what is only seen or heard, on every player's page of a scene played over the network. `isCollidingWith(other)` needs at least one entity type in the scene with `CollisionListener` (see Collision Filtering).

Each hook has two forms. The method runs on the entity's instance (`this`). The static form takes the entity's index first, runs with the class as `this`, and needs no instance. A type whose hooks are static, with no `tick()` (or with `tickAll`), makes no instance for them in the logic workers: a callback is a lookup by entity type, and each worker skips the instance it would make for every entity a hook reaches. The static form wins over a method of the same name, and a subclass inherits it as it inherits a method. Spawn still makes the instance it returns, on the thread that sets the entity up.

<!-- BEGIN entity hooks: scripts/syncEntityHooks.mjs writes this table from src/core/entityHooks.js -->
| Method | Static form (no instance) | Needs | When |
|---|---|---|---|
| `onSpawned(spawnConfig)` | `static onSpawned(entityIndex, spawnConfig)` |  | Each spawn from the pool, after its spawn config keys (it may override them). The config is the object Type.spawn was given ({} when none), typed any so a subclass declares the keys it reads. Runs on the thread that sets the spawn up. |
| `onDespawned()` | `static onDespawned(entityIndex)` |  | Before the entity returns to the pool. Runs on the thread that despawns the entity. |
| `onCollisionEnter(otherIndex)` | `static onCollisionEnter(entityIndex, otherIndex)` | `CollisionListener` | The first frame this entity touches another. Runs on a logic worker, before the ticks. |
| `onCollisionStay(otherIndex)` | `static onCollisionStay(entityIndex, otherIndex)` | `CollisionListener` | Each later frame it still touches the other. Runs on a logic worker, before the ticks. |
| `onCollisionExit(otherIndex)` | `static onCollisionExit(entityIndex, otherIndex)` | `CollisionListener` | The first frame it no longer touches the other. Runs on a logic worker, before the ticks. |
| `onCollisionHit(otherIndex, px, py, nx, ny, approachSpeed)` | `static onCollisionHit(entityIndex, otherIndex, px, py, nx, ny, approachSpeed)` | `CollisionListener` | A hard impact above the world's hit threshold (Collider.enableHitEvents on): the contact point, the normal from this entity to the other, the approach speed. Runs on a logic worker, before the ticks. |
| `onJointBreak(jointIndex, entityA, entityB)` | `static onJointBreak(entityIndex, jointIndex, entityA, entityB)` | `JointBreakListener` | A joint on this entity went past its force or torque threshold and was destroyed. Runs on a logic worker, before the ticks. |
| `onPhysicsQuery(requestId, count, hits)` | `static onPhysicsQuery(entityIndex, requestId, count, hits)` |  | The answer to a query this entity asked with Box2d.queryAABBNextFrame, overlapCircleNextFrame, castRayClosestNextFrame, castRayAllNextFrame, LiquidFun.queryAABBNextFrame or rayCastNextFrame: the request id it gave, the hits found and kept, and the worker's reused hits (read them during the call). None after a despawn. Runs on the logic worker that asked, before the ticks, the frame after (two when physics' step outlasts a frame). |
| `onScreenEnter()` | `static onScreenEnter(entityIndex)` | `CameraInOutListener` | The camera's view now holds the entity. Runs on a logic worker, after its tick (after the ticks for a type without tick()). |
| `onScreenExit()` | `static onScreenExit(entityIndex)` | `CameraInOutListener` | The camera's view no longer holds it. Runs on a logic worker, after its tick (after the ticks for a type without tick()). |
| `onGotShot(damage, hitX, hitY, ownerId, shooterEntityType)` | `static onGotShot(entityIndex, damage, hitX, hitY, ownerId, shooterEntityType)` |  | A BulletPool bullet hit this entity: the damage, where, the shooter (-1 when the bullet had none, or it died since the shot) and its entity type. Runs on a logic worker, at the start of its frame. |
| `onMessage(data)` | `static onMessage(entityIndex, data)` |  | A message from Type.send(data, i), its own copy, or from Type.sendFast(numbers, i): the number sent, or a Float64Array of the numbers that the engine reuses (valid during the call). Runs on the logic worker that runs it, the frame after it was sent, before the ticks. |
| `onTweenEnd(slot)` | `static onTweenEnd(entityIndex, slot)` |  | One of its tweens ended its last cycle (after its delay, repeats and yoyo, on scaled time); slot is the one Tween.to returned, already free. Not after Tween.cancel or a despawn; once for an xy + paint pair; never for Tween.toZoom. Runs on its logic worker, before the ticks, the frame the tween ended or the next. |
| `onAnimationEnd(name)` | `static onAnimationEnd(entityIndex, name)` |  | A play-once animation (setAnimation(name, false)) or an Adobe clip played without loop finished, on screen or off. Runs on the logic worker that ticks it, after the ticks. |
| `onAnimationEvent(name)` | `static onAnimationEvent(entityIndex, name)` | `LpcAnimComponent` | A step of its .lpc action that names an event (the file's step events: fire, hit, land...) started: every one its clock passed since the frame before, loops included, on screen or off. Runs on the logic worker that ticks it, after the ticks. |
| `onDirectionChanged(direction)` | `static onDirectionChanged(entityIndex, direction)` | `DirectionalSprite` or `LpcAnimComponent` | The direction its DirectionalSprite or LpcAnimComponent draws changed (and once when it draws its first): its name (the sheet's; an .lpc character's up, left, down or right). Runs on a logic worker, after the ticks. |
<!-- END entity hooks -->

```javascript
const { GameObject, SpriteRenderer, CameraInOutListener, Transform } = WEED;

// Leaves fall across the view. tickAll moves the whole pool and the screen hook is static, so the logic workers make no
// instance for them; an onScreenExit method would make one for each leaf it reaches.
class Leaf extends GameObject {
  static components = [SpriteRenderer, CameraInOutListener];
  onSpawned() {
    this.setSprite('leaf'); // spawn makes the instance it returns: a method here costs nothing more
  }
  static tickAll(list, count, dtRatio) {
    for (let k = 0; k < count; k++) Transform.moveBy(list[k], 0, 1.5 * dtRatio);
  }
  static onScreenExit(i) {
    this.despawn(i); // `this` is the class: Leaf.despawn(i)
  }
}
```

### Objects or ECS: one entity, two ways to write it

Every entity can be written as objects (methods on the instance, `this` the entity) or ECS-style (statics that take the entity's index, `this` the class, the state read and written in the components' columns). The engine runs both the same, and one class may mix them. The ECS way makes no instance for what it runs, and it walks the columns instead of one object per entity: Predator's people written that way (`tickAll`, FSM states by index, static damage hooks) cut its logic from 11.4 to 8.2 ms a frame (40 000 people on one logic worker, −28 %). Written that way end to end (every entity, its spawns with `spawnIndex`), Predator makes no entity instance at all, and its threads hold 35 % less JS heap (49.6 → 32.1 MB).

| What | Objects | ECS |
|---|---|---|
| Spawn | `const e = Enemy.spawn({ x, y })` (the entity, or null) | `const i = Enemy.spawnIndex({ x, y })` (its index, or -1; no instance) |
| Each frame | `tick(dtRatio)` | `static tickAll(list, count, dtRatio)` |
| After them, what is only seen | `tickOnAllScreens(dtRatio)` | `static tickAllOnAllScreens(list, count, dtRatio)` |
| A hook | `onGotShot(damage, x, y)` | `static onGotShot(i, damage, x, y)` |
| A component's value | `this.x`, `this.rigidBody.vx` | `Transform.x[i]`, `RigidBody.vx[i]` |
| Push this tick | `this.addAcceleration(ax, ay)` | `RigidBody.ax[i] += ax` |
| Set the velocity | `this.setVelocity(vx, vy)` | `RigidBody.setVelocity(i, vx, vy)` (a write to `RigidBody.vx[i]` does not reach Box2D) |
| A force or an impulse | `this.applyForce(fx, fy)` | `RigidBody.applyForce(i, fx, fy)` |
| The animation's rate | `this.setAnimationSpeed(s)` | `SpriteRenderer.setAnimationSpeed(i, s)` |
| The sprite, its animation, its look | `this.setAnimation('walk')`, `this.setTint(c)`, `this.setAlpha(a)` | `SpriteRenderer.setAnimation(i, 'walk')`, `SpriteRenderer.setTint(i, c)`, `SpriteRenderer.setAlpha(i, a)` |
| Which sprite it shows | `this.hasSprite()`, `this.getSpritesheetName()`, `this.getAnimationName()`, `this.getAnimationFrame()`, `this.isAnimation('walk_left')` | `SpriteRenderer.hasSprite(i)`, `SpriteRenderer.getSpritesheetName(i)`, `SpriteRenderer.getAnimationName(i)`, `SpriteRenderer.getAnimationFrame(i)`, `SpriteRenderer.isAnimation(i, 'walk_left')` |
| The collider's size | `this.collider.radius = r` | `Collider.setRadius(i, r)` (a write to `Collider.radius[i]` does not reach Box2D) |
| Where it faces | `this.directionalSprite.facing = a` | `DirectionalSprite.setFacing(i, a)` |
| A muzzle flash | `Flash.spawn({ x, y })` | `Flash.spawnIndex({ x, y })`, or a preset: `Flash.spawnPreset(MUZZLE_FLASH, x, y)` |
| A message to another entity | `Hero.sendFast(numbers, other)`, `Hero.send(data, other)` | the same: the receiver's class is the address |
| Tell the page | `MyScene.send(data)` | the same |
| Touching another one now? | `this.isCollidingWith(other)` | `GameObject.isCollidingWith(i, other)` |
| Its layers | `this.setLayer('fx')`, `this.setLayers(names)`, `this.layerName` | `GameObject.setLayer(i, 'fx')`, `GameObject.setLayers(i, names)`, `GameObject.layerName(i)` |
| Attach a decoration | `this.addDecoration('hat', 0, -20, 1, 1, 1)` | `GameObject.addDecoration(i, 'hat', 0, -20, 1, 1, 1)` (its pool id; no facade made) |
| Its attached decorations | `this.getAttachedDecorationCount()`, `this.getAttachedDecorationIndex(k)` | `GameObject.getAttachedDecorationCount(i)`, `GameObject.getAttachedDecorationIndex(i, k)` |
| A decoration's look | `Decoration.get(id).alpha = a`, `.setSkew(x, y)`, `.impulseSway(a, f)` | `Decoration.setAlpha(id, a)`, `Decoration.setSkew(id, x, y)`, `Decoration.impulseSway(id, a, f)` |
| An Adobe clip | `this.adobeAnimComponent.play('run')`, `.gotoAndStop(5)`, `.currentFrame` | `AdobeAnimComponent.play(i, 'run')`, `AdobeAnimComponent.gotoAndStop(i, 5)`, `AdobeAnimComponent.currentFrame(i)` |
| A mesh | `this.meshRenderer.tint = c`, `.setPlane(w, h, 4, 4)` | `MeshRenderer.setTint(i, c)`, `MeshRenderer.setPlane(i, w, h, 4, 4)` |
| Do something later | `setTimeout(() => this.open(), 500)` | a column with the time it is due, on the scene's clock (`Time.simNowMs`), checked in `tickAll` |
| Neighbours | `this.neighborCount`, `this.getNeighbor(k)` | `Grid.getNeighborCount(i)`, `Grid.getNeighbor(i, k)`; in a hot loop the row itself (below) |
| Its FSMs | `this.walkFSM.tick(dtRatio)` | `FSM.tickAll(list, count, dtRatio, this)` |
| Ask an FSM for a state | `this.walkFSM.changeState(WalkFSM.states.RUN)` | `WalkFSM.changeState(i, WalkFSM.states.RUN)` |
| The class's tuning | `this.constructor.speed` | `this.speed` (in a static), or `GameObject.classByType[Transform.entityType[i]].speed` |
| The scene's config | `this.config` (as it loaded); `Scene.config` for the live keys | `this.config` (in a static), `GameObject.config`; `Scene.config` for the live keys |
| End it | `this.despawn()` | `this.despawn(i)` (in a static) |

```javascript
const { GameObject, RigidBody, Collider, Transform, Grid } = WEED;

// A walker that steps away from its neighbours, written ECS-style: the whole type in one loop, by index.
class Walker extends GameObject {
  static components = [RigidBody, Collider];
  static repel = 200; // px/s², the class's tuning: `this.repel` in its statics
  static onSpawned(i) {
    Collider.visualRange[i] = 60; // a static: spawnIndex makes no instance (a method onSpawned would make one)
  }
  static tickAll(list, count, dtRatio) {
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const x = Transform.x[i];
      const y = Transform.y[i];
      // The neighbour row, read straight: its count, then the ids (2.4 ns a neighbour; Grid.getNeighbor(i, k) 5).
      const rows = Grid.neighborData;
      const row = Grid.getNeighborOffset(i);
      for (let n = 1, end = rows[row]; n <= end; n++) {
        const j = rows[row + n];
        const dx = x - Transform.x[j];
        const dy = y - Transform.y[j];
        const d2 = dx * dx + dy * dy + 1;
        RigidBody.ax[i] += (dx / d2) * this.repel;
        RigidBody.ay[i] += (dy / d2) * this.repel;
      }
    }
  }
}
```

What makes an instance on the ECS way: nothing it calls. `spawnIndex` sets the entity up by index (the config's engine keys through the component statics, a static `onSpawned(i, config)` for the rest; a class whose `onSpawned` is a method gets the instance that method runs on), FSM states get the index, every entity method has its component's static by index (`SpriteRenderer.setAlpha(i, a)`, `Collider.setRadius(i, r)`, `RigidBody.setVelocity(i, vx, vy)`, `Transform.setPosition(i, x, y)`, `AdobeAnimComponent.play(i, clip)`, `MeshRenderer.setTint(i, c)`) or GameObject's (`GameObject.setLayer(i, name)`, `GameObject.addDecoration(i, ...)`), a decoration's setters take its pool id (`Decoration.setAlpha(id, a)`), and `GameObject.get(i)` makes the instance where code asks for it. The statics and the methods do the same work and write the same columns, and the class of entity `i` comes from its type, so a static needs no instance to know which renderers or body the entity has. A decoration's pool id is a raw slot: `Decoration.setAlpha(id, a)` writes whatever decoration the slot holds now, where a facade kept from `Decoration.get(id)` stops writing once its decoration despawns.

The pose is the exception: an entity's x, y, z, rotation, rotC and rotS are read straight from Transform's columns (`Transform.x[i]`) and written only with Transform's methods (`Transform.setPosition(i, x, y)`, `setX`, `setY`, `setZ`, `setRotation`, `setRotationCS`, `Transform.moveBy(i, dx, dy)`) or the entity's setters (`entity.x = v`, `entity.setPosition(x, y)`). They tell the engine the entity moved, and the frame that is drawn copies only the entities that moved, so a still world costs nothing to draw from. A pose written into a column by index (`Transform.x[i] += 1`) is seen by the game's logic but not drawn: the types declare the columns read-only, and the debug build warns once per class that does it. Every other column (alpha, scale, velocity, frame) is written by index directly.

```javascript
const { Scene, GameObject, SpriteRenderer, Collider, CollisionListener, Transform, Decoration, Time } = WEED;

// A lantern written ECS-style: it hangs a glow decoration, flickers it, and tells the player who touches it. Its own
// state is a column of the class (one slot per entity of its pool), its work statics by index: no instance is made.
class Lantern extends GameObject {
  static components = [SpriteRenderer, Collider, CollisionListener];
  static glow = new Int32Array(0); // each lantern's glow decoration, by i - startIndex
  static onSpawned(i) {
    if (this.glow.length !== this.poolSize) this.glow = new Int32Array(this.poolSize);
    this.glow[i - this.startIndex] = GameObject.addDecoration(i, '_whiteCircle', 0, -24, 0.5, 0.5, 1, {
      tint: 0xffcc66,
      alpha: 0.6,
    });
  }
  static tickAll(list, count) {
    const t = Time.simNowMs;
    for (let k = 0; k < count; k++) {
      const i = list[k];
      const id = this.glow[i - this.startIndex];
      if (id >= 0) Decoration.setAlpha(id, 0.5 + 0.1 * Math.sin(t * 0.01 + i));
    }
  }
  static onCollisionEnter(i, other) {
    if (!GameObject.is(other, Player)) return;
    Player.sendFast(1, other); // any number: being lit is the only message a player gets
    Scene.send({ event: 'lanternLit', x: Transform.x[i], y: Transform.y[i] }); // the page: the scene's onMessage(data)
  }
}

class Player extends GameObject {
  static components = [SpriteRenderer, Collider];
  static onMessage(i, data) {
    SpriteRenderer.setTint(i, 0xffe0a0);
  }
}
```

### State machines (`FSM`)

An `FSM` is a component: its columns hold each entity's state, its time in that state and the state it asked to go to. Its states are classes of statics (`FSMState`): `onEnter(i, fromState)`, `onExit(i, toState)` and `onUpdate(i, dt, timeInState)`, with `i` the entity's index, `timeInState` in whole milliseconds and `this` the state class (`this.fsm` its FSM, so two FSMs do not share a state class: the second one takes a `class extends` of it). A state gets no instance: it reads and writes the entity's components by `i` (`Transform.x[i]` to read, `RigidBody.ax[i]`; the pose is written with Transform's methods, `Transform.moveBy(i, dx, dy)`), and one that wants the instance asks `GameObject.get(i)`. So FSMs make no instance, whether their type is written as objects or ECS-style. A state asks for another with `this.fsm.changeState(i, this.fsm.states.NAME)`; the change happens at the start of that entity's next tick, which calls the old state's `onExit`, then the new one's `onEnter`, then its `onUpdate`. A spawn puts each FSM in its `initial` state and calls that state's `onEnter`.

A type that lists FSMs and has no `tick()` (and no `static tickAll`) needs nothing more: the logic workers tick its FSMs each frame through `FSM.tickAll`, entity by entity, and an entity's FSMs in its components order. A type with more to do runs them itself, from `tick()` with `this.guardFSM.tick(dtRatio)`, or from its `static tickAll` with `FSM.tickAll(list, count, dtRatio, this)` (`GuardFSM.tickAll(…)` ticks that FSM alone). The calls are the same either way. Without a `tick()`, the type ticks as a `tickAll` type does (see Performance Notes): after the types with `tick()`, at its `tickInterval` with `logic.staggeredUpdates` (time in state counts the interval's frames), and its screen hooks run after the ticks.

```javascript
const { GameObject, FSM, FSMState, SpriteRenderer, Transform } = WEED;

// A guard rests 2 s, walks right for 3 s, and again.
class Resting extends FSMState {
  static onUpdate(i, dt, timeInState) {
    if (timeInState > 2000) this.fsm.changeState(i, this.fsm.states.WALKING);
  }
}

class Walking extends FSMState {
  static onUpdate(i, dt, timeInState) {
    Transform.moveBy(i, 2 * dt, 0);
    if (timeInState > 3000) this.fsm.changeState(i, this.fsm.states.RESTING);
  }
}

class GuardFSM extends FSM {
  static states = { RESTING: Resting, WALKING: Walking };
  static initial = this.states.RESTING;
}

// No tick(): the logic workers run GuardFSM for every live Guard.
class Guard extends GameObject {
  static components = [SpriteRenderer, GuardFSM];
  onSpawned() {
    this.setSprite('guard');
  }
}

// More to do each frame: its tickAll runs the FSMs, then a loop of its own.
class CountedGuard extends Guard {
  static walking = 0; // this logic worker's share of them (a static is per thread, as a plain field is)
  static tickAll(list, count, dtRatio) {
    FSM.tickAll(list, count, dtRatio, this);
    let walking = 0;
    for (let k = 0; k < count; k++) if (GuardFSM.isInState(list[k], GuardFSM.states.WALKING)) walking++;
    this.walking = walking;
  }
}
```

### Height above the floor (`z`)

An entity's `x`, `y` are its point on the floor; `z` is how high above that point it is, in px, positive up (default
0, the floor). A thrown person, a bird, a drone, a ball in the air: set its `z` and the engine does the rest.

- **Drawn** `z × heightScaleY` higher on the screen (the camera's `heightScaleY`, `config.camera`: 1 without a camera
  config, `cos(pitch)` with one), and still sorted by its floor point, so it passes in front of what stands behind that
  point and behind what stands in front of it.
- **Its shadows** are cast from its height: the sun's and every lamp's land on the floor away from the light, apart
  from the body, and a lamp below it casts nothing of it on the floor.
- **Its light**: its pixels take light at their own height plus `z` (a lamp lights a flyer from below and from the
  side), and a `LightEmitter` on it shines from its `elevation` plus `z`, its halo drawn as high as it is. `Flash`'s
  `z` is the same height.
- **Its meshes and volumes** go up with it: a `MeshRenderer` mesh is drawn `z × heightScaleY` higher, and a volume
  (`setBox`, `addLevel`, `setHull`) casts from its floor raised by `z`, so a flying platform's box casts a detached
  shadow as a sprite does.
- **Picking** finds it where it is drawn; `Camera.worldToScreen(x, y, z)` gives that point. The mouse still reads the
  floor point under the cursor.
- **Physics stays on the floor.** Box2D is 2D and never writes `z`: a body in the air still collides in the plane with
  what is under it (filter it while it flies if it should not), and its rise and fall are your code:

```javascript
const { GameObject, Component, RigidBody, Collider, SpriteRenderer } = WEED;

// The vertical speed in a component (shared memory), so whichever logic worker ticks the ball reads it.
class Flight extends Component {
  static ARRAY_SCHEMA = { vz: Float32Array }; // px of height a second, positive up
}

class Ball extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer, Flight];
  onSpawned() {
    this.setSprite('ball');
    Flight.vz[this.index] = 0;
  }
  kickUp(speed) {
    Flight.vz[this.index] = speed;
  }
  tick(dtRatio, deltaTime) {
    const i = this.index;
    if (this.z <= 0 && Flight.vz[i] <= 0) return; // on the floor
    const s = deltaTime * 0.001;
    Flight.vz[i] -= 900 * s; // gravity, px/s²
    const z = this.z + Flight.vz[i] * s;
    this.z = z > 0 ? z : 0;
  }
}
```

- By index: `Transform.z[i]` to read, `Transform.setZ(i, z)` to write. Spawn takes `z` like `x` and `y`. Saves keep it.
- A child's height over its parent is `transform.localZ`; its `z` is the parent's `z` plus `localZ`, written by the
  engine like its `x` and `y` (writing a child's `z` is ignored with a warning). An attached decoration stands at its
  owner's `z`.
- `SpriteRenderer.zIndex` is something else: the drawing order in bands, not a height.
- Not yet: a `ShadowCaster` volume (`setBox`, `addLevel`, `setHull`) is drawn and cast from the floor whatever its
  entity's `z`.

### Entities that follow others: trees (`transform.parent`)

An entity can ride on another: a car's second headlight, a police car's beacon, a turret on a cart and the cannon on the turret. Set its `transform.parent` to that entity (or its index), and its place in the parent's frame with `transform.localX`, `localY` (px) and `localRotation` (radians). Each frame, parents before children, the engine puts every child at its parent's position plus that offset, turned by the parent's rotation, with the parent's rotation plus `localRotation`; pre-render draws it where its parent is drawn, in the same frame.

Links make trees of any depth: a parent has any number of children, and a child may be a parent itself. Turning or moving a parent carries its whole subtree.

```javascript
const { GameObject, RigidBody, Collider, SpriteRenderer, Keyboard } = WEED;

// A dynamic cart: two wheels and a turret ride on it, and a cannon rides on the turret. Three levels.
class Cart extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];
  onSpawned() {
    this.setSprite('cart');
    const turret = Turret.spawn({ parent: this, localY: -30 });
    Cannon.spawn({ parent: turret, localX: 34 });
    Wheel.spawn({ parent: this, localX: -48, localY: 30 });
    Wheel.spawn({ parent: this, localX: 48, localY: 30 });
  }
}

class Turret extends GameObject {
  static components = [SpriteRenderer];
  onSpawned() {
    this.setSprite('turret');
  }
  // Its own turn only: the cannon on it turns with it, and the cart carries both.
  tick(dtRatio, deltaTime) {
    const dir = (Keyboard.isDown('e') ? 1 : 0) - (Keyboard.isDown('q') ? 1 : 0);
    this.transform.localRotation += dir * 2 * deltaTime * 0.001;
  }
}

class Cannon extends GameObject {
  static components = [SpriteRenderer];
  onSpawned() {
    this.setSprite('cannon');
  }
}

class Wheel extends GameObject {
  static components = [SpriteRenderer];
  onSpawned() {
    this.setSprite('wheel');
  }
}
```

- **A parent may have a body or none.** A body-less parent (no `RigidBody` or `Collider`: a pivot, a group, a crane's hub) moves where logic puts it, and its children follow in the same frame. An entity with no components at all makes a pure pivot: spin it and everything under it orbits.
- **A child has no body, or a kinematic one.** A body-less child is placed. A child with a collider of its own is a kinematic body (spawn key `isKinematic: true`, or `entity.isKinematic = true`, see Kinematic bodies below): before each step the engine gives it the velocity that takes it to where its parent puts it, so it pushes the dynamic bodies it meets and nothing pushes it off. A dynamic or static child is refused (join two dynamic bodies with a joint: `Joint.addWeld`, `Joint.addRevolute`). A kinematic child collides with its own tree's dynamic bodies like with any other (a crane's magnet with the crate it lifts, a cart's bumper with the cart): filter them with a shared negative `collisionGroupIndex` (Collision Filtering, below) when they must not touch.
- The spawn keys `parent`, `localX`, `localY`, `localZ` and `localRotation` are applied after the other keys and before `onSpawned`, and place the child by its offset. A parent's `onSpawned` may spawn its children with `parent: this`, and two spawns in one frame (from the page, or a custom worker) may link the second to the first: the link waits until the parent is live.
- **Re-parenting.** `this.transform.parent = other` at run time keeps the child where it is: its offset in the new parent's frame is worked out from the two poses. Set `localX`, `localY` or `localRotation` after it to seat it somewhere else. Its own children come along. `this.transform.parent = null` unlinks it, and it stays where it is (a kinematic child also stops).
- `this.transform.parent` reads the parent's index (`GameObject.get(index)` gives the entity), or `null`.
- **No loops.** A link that would make an entity follow itself, directly or through its descendants, throws an `Error` naming the chain, and links nothing.
- A child's pose is its parent's: a write to its `x`, `y`, `z` or `rotation`, `setPosition`, or `moveKinematicTo`, is ignored with a warning. Move it with `localX`, `localY`, `localZ` and `localRotation` (`localZ`: its height over its parent, Height above the floor above).
- **A despawn takes the subtree.** When a parent despawns, its children and theirs go within a frame: logic finds them orphaned and despawns them. A child never follows the next entity in its parent's slot.
- Trees work with physics or without it (`physics.enabled: false`): logic places every child at the end of its frame, and each frame draws a child where it draws its parent. Each refusal other than a loop warns once per class and links nothing.
- A saved game keeps its trees: `parent` is remapped as any entity id, and the offsets and kinematic flags come back with them ([SAVE_GAME.md](./SAVE_GAME.md)).
- An entity without a parent pays nothing for this, and while no link exists nothing does.
- One light off an entity's centre needs no child: `LightEmitter.offsetX` / `offsetY` place it (Lights and shadows, below). A child is for a second light, or one that turns on its own.

The demo `demos/parentTreeScene` (menu: Parent Trees) shows each of these: a cart with a turret and its cannon, a crane whose body-less hub turns a boom holding a kinematic magnet, a kinematic lift, a spinning chandelier of orbs and moons, and re-parenting by key.

### Kinematic bodies (`isKinematic`, `moveKinematicTo`)

A kinematic body moves by its velocity alone: gravity, forces and contacts do not move it, and it pushes every dynamic body in its way, which rides on it by friction. It is the body for moving platforms, doors, lifts, elevators and conveyor parts. Make one with the spawn key `isKinematic: true` or `entity.isKinematic = true` (it clears `isStatic`; `false` makes it dynamic again). By index: `RigidBody.setKinematic(i, on)`, or the column `RigidBody.kinematic[i]`.

Move it two ways:

- **By velocity.** `setVelocity(vx, vy)` and `this.angularVelocity = w` (radians a second; by index `RigidBody.setVelocity`, `RigidBody.setAngularVelocity`): it keeps that velocity until it is changed.
- **To a pose.** `moveKinematicTo(x, y, rotation?)` gives it the velocity that reaches `(x, y)` (and `rotation`, radians; its own when omitted) at the end of the frame's physics steps, and stops it there. Called every tick with a point on a path, it follows the path, and what rides on it is carried. A paused game places it at once.

```javascript
const { GameObject, RigidBody, Collider, SpriteRenderer } = WEED;

// A lift that swings across a chasm and bobs, carrying whatever stands on it.
class Lift extends GameObject {
  static components = [RigidBody, Collider, SpriteRenderer];
  onSpawned() {
    this.collider.shapeType = WEED.enums.ShapeType.Box;
    this.collider.width = 240;
    this.collider.height = 26;
    this.collider.friction = 1;
    this.setSprite('platform');
  }
  // accumulatedTime (ms) is the logic clock: one point of the path each tick.
  tick(dtRatio, deltaTime, accumulatedTime) {
    const t = accumulatedTime * 0.001;
    this.moveKinematicTo(1800 + 170 * Math.sin(t * 0.45), 1290 + 30 * Math.sin(t * 0.9));
  }
}

// In the scene's create():  Lift.spawn({ x: 1800, y: 1290, isKinematic: true });
```

- `moveKinematicTo` belongs in a tick (logic runs in step with physics); the page's `update()` runs at its own pace, so a target set there arrives in jumps.
- It moves a kinematic body that follows no parent: a kinematic child's pose comes from its parent, and a dynamic or static body is not moved (each warns once per class). Teleport any body with `setPosition`.
- A kinematic body does not collide with static bodies or other kinematic ones: it goes through walls, so its path is the game's to keep clear.

### Attached decorations (`addDecoration`)

Decorations parented to an entity are tracked in a **shared attachment table** (not on the pooled `GameObject` instance). You do **not** need `this._myDeco = this.addDecoration(...)`: read the index back with `getAttachedDecorationIndex(slot)` (below). A plain field set in `onSpawned` lives on the object of the worker that spawned the entity, and with two or more logic workers another worker may tick it (the debug build warns: [COMMON_MISTAKES.md](./COMMON_MISTAKES.md)); keep such a value in a component column, or pin the class. Never create a field lazily in `tick()` (`if (this._myDeco === undefined) ...`): a field added after construction changes the pooled object's hidden class and deoptimizes every tick that reads it.

- `addDecoration(texture, localX, localY, scaleX, scaleY, innerZ, extra?)` → decoration **pool index** (or `-1` if spawn/attach failed). Order of attachment is the order of successful `addDecoration` calls while spawned.
- **innerZ** is signed, clamped to **`DECORATION_INNER_Z_MIN`..`DECORATION_INNER_Z_MAX`** (default scale **128** → **−127..126**). The entity sprite sorts at implicit **0**; **negative** `innerZ` draws **behind** the parent body. Under `renderer.ySort` an attached decoration takes its parent's own key: the parent sprite's foot line on the pose it is drawn at, rounded to a pixel, in its `zIndex` band (its drawn y when it has no sprite), so `innerZ` holds whatever the parent's anchor, sub-pixel position or physics interpolation. Without any layer that y-sorts, decorations get no key and draw in collect order. The constants are `WEED` exports (`DECORATION_Y_SORT_SCALE`, `DECORATION_INNER_Z_*`). Light glow sprites use a **separate** render path and sort at `DECORATION_Y_SORT_SCALE − 1` (127 at the default scale), one above `DECORATION_INNER_Z_MAX`: the very top slot in the band is reserved for glow, not child decorations.
- **sortOffsetY** (`extra.sortOffsetY`; any `Decoration.spawn` config too): world px added to the y the decoration sorts at, which is its parent's sort line when attached (the parent's y, rounded to a pixel, for a parent with no sprite or a feet-anchored one) and its own y when world-owned. It does not move where it is drawn (`localX`/`localY`, `offsetX`/`offsetY`) or the point it is culled at (its own position, parent + local, with the `preRender.cullingRatio` margin widened by as far as its sprite reaches from there, so a tall one shows while any part of it is on screen), and it does not turn with the parent. A tall sprite cut into pieces can sort each piece at its foot: hang each piece of a wall column at its centre (`anchorY: 0.5`) and give it `sortOffsetY` = the column's base y − the entity's y. Default 0 (sorts with its parent). `Decoration.get(i).sortOffsetY` reads or changes it; the next frame sorts by it.
- **skewX / skewY** (`extra.skewX`, `extra.skewY`; any `Decoration.spawn` config too): a shear of the scaled sprite about its anchor, `x += skewX·y` and `y += skewY·x` in world px. `skewY` alone draws a flat picture as a wall seen at an angle: its vertical lines stay vertical and its horizontal ones slant, so one texture can stand for a wall at any heading (`scaleX` sets how wide it looks). Together with `scaleX`/`scaleY` (and a negative scale to mirror) they draw any parallelogram, such as a floor tile or a roof at a heading. A sheared decoration does not turn or sway: its `rotation` and its `sway` are left out, and attached it hangs at its parent's position plus `localX`/`localY`, unturned (spawn and `setSkew` turn `inheritParentRotation` off), since its shear is drawn where a facing would be (the sprite shader reads a facing whose cosine is past 1.005 as a shear, as it does for `swaySkew`). Where it sorts does not change (its position, as without a shear), and it shows while any part of it as drawn is on screen. Default 0. `Decoration.get(i).skewX`, `.skewY` and `.setSkew(x, y)` read or change it; (0, 0) draws it unturned, and its rotation can be set again.
- **Drawn with its parent:** the GPU places an attached decoration where its parent is drawn, from the parent's pose of the frame (no worker places it). Its `localX`/`localY` are scaled and mirrored by the parent's drawn scale (its sprite's `scaleX`/`scaleY`, else an `.lpc` or Adobe Animate character's, the flip being the sign), then turned with the parent when `inheritParentRotation` is on, and its picture is scaled and mirrored with it: a flipped house keeps its graffiti where it was on the wall. Offsets (`offsetX`/`offsetY`) stay in world px. A parent whose sprite is a stretched square (a branch drawn as `_white` at its width and length) stretches its decorations too, so give their place and size divided by the stretch (`localY = -8 * along` on a branch stretched to `length / 8`) and they follow the parent as it grows.
- Read back, an attached decoration's `x`/`y` are worked out when read (the parent's position plus the scaled, turned local, without the offset), and its `rotation` is the parent's turn times its own facing, never with the sway.
- `getAttachedDecorationCount()` → how many are attached to this entity.
- `getAttachedDecorationIndex(slot)` → pool index at `slot` (`0` .. count−1), or `-1`.
- `getAttachedDecoration(slot)` → `Decoration` facade for that slot, or `null` (same underlying data as `Decoration.get(poolIndex)`).

Scene config: `decoration.maxAttachedDecorationsPerEntity` caps attachments per entity: default 32, 1 to 255 (a larger value is cut to 255, with a warning). Its table costs shared memory only, every entity slot × the cap × 2 bytes (4 past 65 535 decorations), and no work per frame: a cap of 128 over 10 000 entity slots is 2.6 MB. Past the cap, `addDecoration` returns `-1` and the first refusal is logged. To remove one decoration early, call `Decoration.despawn(poolIndex)` (it detaches from the parent automatically).

`Decoration.get(poolIndex)` returns a lightweight facade for the current pool slot generation. If you keep a facade after its decoration despawns and that pool index is reused, the old facade becomes inactive and will not mutate the new decoration. Store pool indices for long-lived references, and call `Decoration.get(index)` again when you need the current facade.

### Changing a decoration

A decoration, world-owned or attached, changes through `Decoration`'s setters and nothing else: the facade's (`Decoration.get(id).alpha = a`) or the same setter by pool index (`Decoration.setAlpha(id, a)`, `setLocalPosition(id, x, y)`, `setTint`, `setScale`, `setRotation`, `setSkew`, `impulseSway`…, one for each of the facade's). There are no columns to write: the decoration pool's storage is the engine's. Each setter marks what the renderer must draw again, allocates nothing and is small enough to inline, so the cheap way to change many decorations every frame (a car's lights, a crowd's name tags) is the setters by pool index in a loop: no object is made, and a change to an attached decoration costs the renderer nothing.

```javascript
// Every frame: a car's glows (attached decorations, their pool indices kept in an Int32Array) fade and follow its lamps.
for (let k = 0; k < glowCount; k++) {
  Decoration.setAlpha(glows[k], shine);
  Decoration.setLocalPosition(glows[k], lampX[k], lampY[k]);
}
```

### World decoration spatial query

When `decoration.maxDecorations > 0`, world-owned decorations (no parent) are indexed in a shared spatial hash (same `spatial.cellSize` as the entity grid). Parented / `addDecoration` props are **not** indexed.

```javascript
// Allocate out once (module scope or onSpawned), not inside tick().
// A Uint32Array when decoration.maxDecorations is past 65535: its pool indices do not fit 16 bits.
const out = new Uint16Array(64);
const n = Decoration.queryCircle(worldX, worldY, 100, out);
for (let i = 0; i < n; i++) {
  const deco = Decoration.get(out[i]);
  // ...
}

// Move it with the facade or the same setter by pool index: the hash follows
const d = Decoration.get(poolIndex);
d.setPosition(400, 300);
// or: d.x = 400; d.y = 300; or: Decoration.setPosition(poolIndex, 400, 300);

// The rest too
Decoration.setTint(poolIndex, 0xffaa66);
```

Positions outside world bounds are not inserted (same OOB rule as entity `Grid`).

### Many decorations at once (`spawnMany`, `despawnMany`)

A game that leaves blood on its walls, breaks windows or cuts a field spawns and removes decorations in bursts. Do it in
one call each: `Decoration.spawnMany(config)` spawns `config.count` decorations (or one for each element of the arrays
it is given), and `Decoration.despawnMany(ids, count)` despawns the first `count` pool indices of `ids` (all of them by
default). Either does what that many `spawn` or `despawn` calls would, in the same order, and takes the decoration
list's lock and the grid's once for up to 1 024 of them, where a loop takes both for each one. `despawnMany` skips an
index that is not live: one already gone, one twice in `ids`. It returns how many it despawned. A parent's attached
decorations leave the same way when it despawns.

```javascript
// Module scope: the indices of the stains, kept to clean them up later.
const stains = new Uint32Array(256);
let stainCount = 0;

// Blood where a bullet hit: three stains of one texture (spawnMany fills `out` when given arrays).
stainCount += Decoration.spawnMany({
  x: [hitX - 6, hitX, hitX + 5], y: [hitY, hitY + 4, hitY - 3], texture: 'blood', alpha: 0.8,
  out: stains.subarray(stainCount),
});

// The level is cleaned: every stain at once.
Decoration.despawnMany(stains, stainCount);
stainCount = 0;
```

Sway (`sway: true`) turns a decoration about its own anchor (`anchorX`/`anchorY`), on top of its `rotation` and, when attached with `inheritParentRotation`, its parent's: a branch anchored at its base sways about its base. `swaySkew: true` shears the sprite instead and ignores both rotations, so use `sway` for sprites drawn turned. `Decoration.get(i).sway = false` stops either, and `= true` starts the same one again. A world-owned decoration on the entities' layer sways on the GPU as the renderer draws it, from the scene's clock: nothing is computed for one off screen, and an impulse starts when it is called. Every other decoration does the same: one in a custom layer, and an attached one, which the GPU places on its parent as it draws it. No worker computes a sway, and none places an attached decoration.

One-shot nudge (half sine 0→π, then settle): `Decoration.get(i).impulseSway(amplitude, frequency)` — same frequency scale as continuous sway (`dPhase/dt_ms = 0.002 * freq`). No-op if already looping or mid-impulse. Modes: `SWAY_OFF` / `SWAY_LOOP` / `SWAY_IMPULSE`.

```javascript
onSpawned() {
  this.addDecoration('_whiteCircle', 0, -16, 0.25, 0.25, -32, { alpha: 0.35 }); // negative innerZ: behind parent sprite
  // A wall piece drawn (and culled) 90 px above the entity, sorted at its column's base, 12 px below the entity's y
  this.addDecoration('_white', -40, -90, 0.25, 1, 0, { anchorY: 0.5, sortOffsetY: 12 });
  // A wall piece seen at an angle: the same texture, its right side 0.3 px higher for each px to the right.
  this.addDecoration('_white', 40, -90, 0.25, 1, 0, { anchorY: 0.5, sortOffsetY: 12, skewY: -0.3 });
}

tick() {
  const rim = this.getAttachedDecoration(0);
  if (rim) rim.alpha = 0.5;
}
```

---

## Tag Components (Listener Opt-in)

Some lifecycle callbacks are expensive to check every frame for every entity. The engine uses **tag components** -- empty components with no data -- to let entity types opt in. Entity types without the tag skip the callback entirely at zero cost.

| Tag Component | What you get when at least one entity **type** in the scene has this tag | What the engine skips when **no** entity type in the scene has this tag |
|---|---|---|
| `CollisionListener` | Collision enter/stay/exit callbacks **and** `isCollidingWith()` queries (see below for who receives callbacks); also gates `onCollisionHit` | Contact-ring Set build + enter/stay/exit (and hit dispatch) for non-listening types |
| `JointBreakListener` | `onJointBreak` when a joint on that type exceeds force/torque threshold | Joint-break ring drain entirely |
| `CameraInOutListener` | `onScreenEnter` / `onScreenExit` on listening types | Per-frame visibility tracking and screen enter/exit callbacks |
| `Grab` | Main-thread mouse drag (`GrabSystem`) for types that list it | `GrabSystem.update` skips pick (no grab types) |

### How it works

Tag components have no `ARRAY_SCHEMA` and allocate no `SharedArrayBuffer`. They exist purely as a declaration in `static components`. The logic worker reads this once at startup and stores per-type flags. The hot loop checks these flags -- not per-entity, but per-type -- so the branch predictor handles it with near-zero overhead.

**Collision:** if no type in the scene has `CollisionListener`, the logic workers skip contacts entirely (zero Set operations, zero iteration — `isCollidingWith()` included). When at least one type has the tag, logic drains the Box2D **contact ring** (begin/end + sensors), keys every live pair (Cantor `min,max`) into a per-worker Set so `isCollidingWith()` works during `tick()`, and dispatches enter/stay/exit only when at least one side's type lists `CollisionListener`. Each side is told on the worker that runs its entity; every worker's Set holds every pair. Entities need an active `Collider` (Box2D body with a shape) to show up in the ring — Collider-only entities get an **implicit static** body; RigidBody-only (shapeless) bodies never generate contacts. Toggle at runtime with `this.collider.active` / `this.rigidBody.active` (see [PHYSICS.md](./PHYSICS.md#rigidbody--collider-composition)). Compound extras use `Collider.replacePolygons` / `replacePolygonsFlat` and `physics.maxFixturePoolSize`. Contacts stay entity-keyed. Walls (`shadowCaster.setWall()`) walk the fixtures too (see Walls of compound bodies).

**Forced logic worker:** `static forceProcessOnLogicWorker = 1` (or the spawn field) makes `tick` / callbacks / `onSpawned` run only on that worker so a `SharedResource` has one writer. SoA is `GameObject.forceProcessOnLogicWorker` (`Int16`, −1 = not pinned). Not `this.logicWorker` (the API object).

### SharedResource (world blobs)

Not a Component. One SAB per **class**, sized by the schema in `Scene.static.sharedResources`, not by `totalEntityCount`. Unmarked fields are raw TypedArrays (`WorldGrid.amount[i] = v`). One writer — pin it with `forceProcessOnLogicWorker`. `atomic: true` or `mailbox: true` binds an integer **mailbox** (`GameState.score.add(1)`), not a TypedArray. Raw view: `GameState.score.view`. Bracket assign is not intercepted. Rejected on `Float32Array` / `Float64Array` / `Uint8ClampedArray`.

```javascript
class WorldGrid extends WEED.SharedResource {}
class GameState extends WEED.SharedResource {}

class DigScene extends WEED.Scene {
  static sharedResources = [
    [WorldGrid, { cells: { type: Float32Array, length: COLS * ROWS } }],
    [GameState, {
      score: { type: Int32Array, mailbox: true }, // Int32 mailbox; bare ctor = length 1, not a mailbox
      lives: { type: Int32Array, length: 4, mailbox: true }, // one slot per player
      dirty: { type: Int32Array, mailbox: true },
      head: { type: Int32Array, mailbox: true },
    }],
  ];
}
```

```javascript
GameState.score.add(1);                 // Atomics.add(score.view, 0, 1)
GameState.lives.add(1, 3);              // slot 3
GameState.score.load();
GameState.score.store(0);
GameState.dirty.exchange(0);            // consume flag; returns previous
GameState.head.compareExchange(cur, next);
GameState.score.view                    // raw Int32Array
```

Import `WorldGrid` from the scene module (`game.loadScene('/path/to/digScene.js')`). Workers `import()` that file and attach the views to the class. Layout, bind, and teardown: [MEMORY_STRUCTURE.md](./MEMORY_STRUCTURE.md) §1b. Worker init: [WORKERS_ARCHITECTURE.md](./WORKERS_ARCHITECTURE.md).

### Custom workers (the game's own threads)

A class that extends `WEED.CustomWorker`, listed in `static customWorkers`, runs each copy in a worker of its own,
off the frame's path: no frame waits for it. `create()` (awaited before the scene starts), `update(dtRatio, deltaTime)`
at its own pace (none: it runs on messages alone), `onMessage(data)`; `this.workerIndex` / `this.workerCount`.
`HeatWorker.send(data, workerIndex?)` works on the page, in entities and in other copies; with no index, the copy with
the fewest unfinished messages. It answers with `Dot.send` / `Dot.sendFast` and `Scene.send`, and shares
data that changes every frame through a `SharedResource`. Two writers on one field are the game's bug. Guide and rules:
[CUSTOM_WORKERS.md](./CUSTOM_WORKERS.md); demo: `demos/customWorkerScene/`.

**Screen visibility:** resolved per-type on the `typeInfo` object. Only for entity types that have `CameraInOutListener`, the logic worker tests each entity's position against the drawn camera after its tick (a type without `tick()` in a pass after the ticks): `Camera.isOnScreen(x, y)`, what `this.isOnScreen` answers, the entity's point and not its sprite's bounds. It compares the answer with the last one, kept in a byte per entity that the logic workers share, so one worker fires each change. No render pass takes part, so the callback path does not need to know which render component draws the entity.

**Grab:** unlike the listener tags, pick/drag runs on the **main thread** (`GrabSystem.update` after `Scene.update`, before free-cam). Types that list `Grab` are scanned on mouse-down; explicit `RigidBody.static` bodies are skipped. Dynamic rigid bodies toss on release; Collider-only implicit-static bodies teleport via `SET_TRANSFORM`.

### Usage

```javascript
// No import: the page imported the engine, which defines WEED here and in every worker.
const { GameObject, RigidBody, Collider, SpriteRenderer,
        CollisionListener, CameraInOutListener, Grab } = WEED;

class Enemy extends GameObject {
  static components = [
    RigidBody, Collider, SpriteRenderer,
    CollisionListener,      // opt in to collision callbacks
    CameraInOutListener,    // opt in to screen enter/exit callbacks
    Grab,                   // opt in to main-thread mouse drag
  ];

  onCollisionEnter(otherIndex) {
    // only called because CollisionListener is in components
  }

  onScreenEnter() {
    // only called because CameraInOutListener is in components
  }

  onScreenExit() {
    this.pauseExpensiveAI();
  }
}
```

Entity types without the tag component can still define `onCollisionEnter` etc. on their prototype, but they will **never be called**. The tag is the gate. The scene warns once at load for each class that defines a gated hook without its tag, and when a class calls `isCollidingWith` while no type in the scene lists `CollisionListener`.

### Querying by tag

Tag components participate in the query system like any other component:

```javascript
const listeners = Query.query([CollisionListener]); // all matching slots, including inactive pooled ones
const listenerSlots = Query.queryActiveEntities([CameraInOutListener]); // the living ones
const visibleListeners = Query.queryActiveEntities([CameraInOutListener, SpriteRenderer]); // a combination: declared in the scene's static queries
```

### TypeScript and your own components

`types/weed.d.ts` types the engine (`npm run check:types` also fails when a public runtime member of `GameObject`, `Scene`, `GameEngine` or `WEED` is not declared). A component you add is reached through an accessor the engine defines on your class's prototype (`this.health` for `Health`), which TypeScript cannot see. Declare it, **without an initializer**:

```ts
class Health extends Component {
  static ARRAY_SCHEMA = { hp: Float32Array };
  declare hp: number;
}

class Hero extends GameObject {
  static components = [Health, RigidBody, Collider];
  declare health: Health;            // TypeScript: `declare` emits nothing
}
```

In plain JavaScript, do **not** write a class field with that name (`health;` or `/** @type {Health} */ health;`): a class field is an own property set to `undefined`, and it hides the engine's accessor. Use a JSDoc `@property` on the class instead.

### Creating your own tag components

```javascript
const { Component } = WEED;
class MyTag extends Component {}
export { MyTag };
```

Add it to `static components` and use `Query.query([MyTag])` to find entities. No registration in Scene.js is needed for user-defined tags -- the engine auto-registers any component found in a registered entity's `static components`.

---

## Worker Roles

| Worker | Count | Main Responsibility |
|---|---:|---|
| `spatialWorker` | 0..N | The spatial hash grid and each entity's neighbor list. **0** (`spatial.numberOfSpatialWorkers: 0`) makes no grid |
| `physics` (classic) | 0..1 | Box2D **3.2.0** and LiquidFun in WASM: steps the world, answers the synchronous queries, publishes the pose, the contacts, hits and joint breaks. **0** when `physics.enabled` is `false` |
| `logicWorker` | 1..N | The game's code: `tick()`, hooks, collision callbacks, entity messages, spawn and despawn. Logic 0 also sets up what the page and the custom workers spawn |
| `miscWorker` | 1 | Bullets' flight and hits, attached and swaying decorations, navigation, cell sleeping (the particles are the GPU's: it moves and draws them) |
| `preRenderWorker` | 1 | Culling and the render queues: sprite rows, shadow casters, lights in view, wall polygons. A sprite's row carries its animation, not a frame: the GPU works the frame out from the scene's clock. One writer; there is no `numberOfPreRenderWorkers` |
| `lightingWorker` | 0..1 | The light's CPU work, a frame or two behind the sprites: the shadow casters' rows for the sun and the lamps, and the walls' sweep, from the newest render queue pre-render published (it steps on each publish). Nobody waits for it: the renderer draws the light it finished the frame before. A scene has one when its light is on with shadows or walls (`lighting.shadows`, `lighting.walls`); there is no setting for it |
| `pixiWorker` | 1 | Draws the frame with PixiJS on an OffscreenCanvas, WebGL or WebGPU: sprites, GPU particles and bullets, decals, lighting. Runs no game code, but reads several feeds beside pre-render's queues |
| `customWorkerHost` | 0..8 | A game's own worker class (`static customWorkers`), off the frame's path: no frame waits for it |
| `AudioMixerProcessor` (worklet) | 1 | Real-time PCM mixing on the audio thread via SAB |

Box2D spreads each step over `physics.numberOfPhysicsWorkers` threads (the physics worker among them; by default half the
machine's logical CPUs, 1 to 4: 2 on a 2-core / 4-thread laptop, 4 from 8 logical CPUs up). How a
frame flows between the workers, and what each one reads and writes: [WORKERS_ARCHITECTURE.md](./WORKERS_ARCHITECTURE.md).

---

## Collision Filtering

- **`collisionLayer`** (Uint8, 0-31): which layer this entity is on.
- **`collisionMask`** (Uint32, bitmask): which layers this entity collides with.
- **`collisionGroupIndex`** (Int32, Box2D-style `b2Filter.groupIndex`): overrides layer/mask for same-group pairs.
- **`friction`** (Float32, on `Collider`): Box2D fixture μ. Not air drag — that is `RigidBody.linearDamping`. Pair μ = `min(μi, μj)` (not Box2D √). Either side `0` → no grip.
- Two entities collide only if both see each other: A's layer in B's mask **and** B's layer in A's mask — **unless** group index overrides.
- Defaults: layer `0`, mask `0xFFFFFFFF` (collide with all), group index `0` (no group override), `friction` `0` (no contact grip). Mask `0` = collide with nothing; Box2D's ray casts and overlap queries, `Ray` and the `Grid` queries skip such a body too (they test its mask against the query's category, 1 by default).
- Hard limit: **32 collision layers**.
- Helper: `layerMask([0, 2, 4])` converts an array of layer indices to a bitmask.

### Group index rules (Box2D)

| `collisionGroupIndex` | Result |
|---|---|
| `0` (either side) or groups differ | Use layer/mask |
| Same **negative** value | Never collide |
| Same **positive** value | Always collide (overrides mask) |

Use a shared negative group for composite bodies (ragdoll parts, jointed box corners) so siblings skip each other while still hitting other entities.

```javascript
this.collider.collisionLayer = 1;
this.collider.collisionMask = layerMask([2, 4]);        // or (1 << 2) | (1 << 4)
this.collider.addLayerToMask(3);
this.collider.removeLayerFromMask(2);
this.collider.collidesWithLayer(4);                      // true

// Sibling parts of one composite body — never collide with each other
this.collider.collisionGroupIndex = -parentEntityIndex;
```

All `Ray` methods also accept an optional `mask` (default all layers) and, last, the query's own `category` (default 1, layer 0). Rays do **not** use `collisionGroupIndex` (entity–entity pairs only). See `docs/guide/RAYCASTING.md`. A bullet hits every layer, or the ones its preset lists in `hits` (`BulletPool.define({ hits: [2, 4] })`), and reads nothing else of a target's filter. See [PARTICLES.md](./PARTICLES.md#bullets).

### Contact queries (`isCollidingWith`)

Poll whether this entity is touching another **this frame** (pair present after the contact-ring drain into the logic worker’s Set). Needs at least one registered entity type with `CollisionListener` — otherwise the Set is never built.

```javascript
// other: entity index or GameObject facade
if (this.isCollidingWith(playerIndex)) {
  this.applyDamage(1);
}
```

Use collision **callbacks** for edge-triggered logic (enter/exit). Use `isCollidingWith()` inside `tick()` when you need "am I currently overlapping?" without maintaining your own state.

### Messages: `send`, `sendFast` and `onMessage`

The receiver's class is the address. An entity, the scene's code or the page sends with one call, and the receiver's
`onMessage(data)` runs:

```javascript
const { GameObject, Component, RigidBody, Collider, CollisionListener } = WEED;

const HIT = 1;
const hit = new Float64Array(3); // made once and reused: then sendFast makes nothing at all

class Health extends Component {
  static ARRAY_SCHEMA = { hp: Float32Array };
}

class Slime extends GameObject {
  static components = [RigidBody, Collider, CollisionListener]; // contacts need a Collider with a shape
  onSpawned() {
    this.collider.radius = 10;
  }
  onCollisionEnter(other) {
    if (!GameObject.is(other, Hero)) return;
    hit[0] = HIT;
    hit[1] = 10;
    hit[2] = this.index; // no sender is added: put it in the message
    Hero.sendFast(hit, other); // numbers, through shared memory
  }
}

class Hero extends GameObject {
  static components = [Health, RigidBody, Collider, CollisionListener];
  onSpawned() {
    this.collider.radius = 12;
    this.health.hp = 100;
  }
  onMessage(data) {
    if (data[0] === HIT) this.health.hp -= data[1]; // from sendFast: a Float64Array, valid during this call
    else if (data.quest) this.startQuest(data); // from send: its own copy, kept if it likes
    if (this.health.hp <= 0) Arena.send({ event: 'died', hero: this.index }); // to the page
  }
}

class Arena extends WEED.Scene {
  static entities = [[Hero, 1], [Slime, 200]];
  onMessage(data) {
    if (data.event === 'died') showGameOver(data.hero); // the main thread, as the message arrives
  }
}

// from the scene's code, or any entity: anything structured-cloneable
Hero.send({ quest: 'rescue', reward: 50 }, heroIndex);
```

- **`Type.sendFast(numbers, i)`**: a number, a numeric typed array (`Float64Array`, `Float32Array`, `Int32Array`,
  `Uint8Array`…) or an array of numbers, up to 256 a message; anything else throws and points to `send`. It goes
  through the inbox of the target's logic worker, in shared memory: nothing is made to send or to deliver. It arrives as
  a number when one number was sent, else as a `Float64Array` of the length sent, which the engine reuses (one per
  length): copy it to keep it. Entities only.
- **`Type.send(data, i)`**: anything structured-cloneable, through a `MessagePort` to the target's logic worker (a
  target on the sender's own worker gets a `structuredClone`): the receiver gets its own copy. A clone, and garbage on
  both sides: for messages sent once or now and then. It works from the page and from the logic workers; from another
  thread it warns once and returns `false`.
- Both return `false` when nothing was sent: no entity type of the scene defines `onMessage` (a warning, once), the
  inbox is full (`sendFast`), or `i` is neither a live entity nor one being spawned (`send`).
- `onMessage(data)`, or `static onMessage(i, data)` without an instance, runs **next frame, before `tick`**, on the
  logic worker that runs the target, like its `tick` and its callbacks. A message sent while that worker delivers waits for its next frame. A message to an entity that despawns
  before delivery is dropped, even if a new entity took its index. Messages of one kind from one sender keep their
  order; a `send` and a `sendFast` travel by different roads and keep none between them.
- A message to an entity that is spawned but not set up yet waits for it, from any sender: a spawn from the page or a
  custom worker is set up by a logic worker on its next frame, and one pinned to another logic worker by that worker.
  The message is delivered on the first frame the entity is active, before the messages sent to it after, and dropped
  if the entity despawns first:

  ```javascript
  const crate = Crate.spawn({ x, y }); // from the page: a logic worker sets it up next frame
  Crate.send({ loot: 'key' }, crate.index); // true: delivered once the crate is active
  ```

  It waits at most 60 frames of the receiving worker (a spawn is set up within two); one whose entity never became
  active is then dropped, with a warning once. The `sendFast` messages a logic worker holds this way share a room as
  large as its inbox: past it, a warning once and the rest are dropped.
- The index is required. In debug mode `Hero.send` or `Hero.sendFast` with an `i` that is not a `Hero` (nor a
  subclass) throws and names its class; `GameObject.send(data, i)` and `GameObject.sendFast(numbers, i)` take any
  entity.
- Each logic worker's inbox holds `logic.messageInboxNumbers` numbers between two frames (16 384 by default). A message
  of n numbers takes the room of n + 2 (a 16-byte header), so the default holds about 10 900 messages of one number,
  5 460 of four or 1 820 of sixteen. A full inbox warns once and drops until it drains. While the game is paused, `send`
  messages wait in the receiving worker's queue, with no cap (debug mode warns past 10 000).
- What they cost, in a storm of 32 000 messages of four numbers a frame among 4 000 entities on two logic workers
  (Chrome on a desktop CPU): with `sendFast` each logic worker spent
  4 ms a frame sending, delivering and ticking, at 60 frames a second, and made no garbage; with `send` it spent 31
  and 47 ms, the workers fell to 29 and 10 frames a second, and each made about 2 MB of garbage a frame. `send` is for
  a few messages a frame; many go by `sendFast`.
- **`MyScene.send(data)`**, or `Scene.send(data)` from code that does not know the scene's class: the scene's
  `onMessage(data)` runs on the main thread as the message arrives, with its own copy (sent from the page too: in a
  microtask). A throw in it is caught and reported with the scene's class. In debug mode `MyScene.send` while another
  scene runs throws.
- Imports: an entity's file may import its scene class and use it inside its functions only. The scene's file imports
  the entities, so while an entity's file loads the scene class is not defined yet.

#### Data that changes every frame goes in a `SharedResource`

Messages are events. What changes every frame (a position others follow, the score, the wind) goes in a
[`SharedResource`](#sharedresource-world-blobs), which every thread reads with no message at all. Three recipes:

```javascript
// 1. Events that add up: one atomic add from any thread, read and cleared by the target
static sharedResources = [[Hits, { damage: { type: Int32Array, length: ENTITY_COUNT, mailbox: true } }]];

Hits.damage.add(10, hero); // many senders, many threads, at once
const damage = Hits.damage.exchange(0, this.index); // the hero, in its tick
// a push: fixed point in integers (Math.round(dx * 1000)), divided back by the reader

// 2. The last one wins: data, then a flag
Panic.x[i] = fromX; // Float32Array fields: plain writes
Panic.y[i] = fromY;
Panic.flag.store(1, i); // an integer mailbox: publishes the writes above
if (Panic.flag.exchange(0, this.index)) this.flee(Panic.x[this.index], Panic.y[this.index]);
// with several writers in one frame the fields may mix two of them: use it when any of them will do

// 3. Any data from one writer, read whenever: a version around it
Weather.version.add(1); // odd: being written
Weather.windX[0] = 3.7;
Weather.windY[0] = -1.2;
Weather.version.add(1); // even: done
// the reader reads the version, the data, the version again, and keeps the data when both are the same even number
```

Atomics work on integer arrays only (a JavaScript rule, so `SharedResource` refuses `mailbox` on float fields); plain
fields take any value, float included, and an integer flag or version published after them makes them visible to the
reader that sees it.

### When a play-once animation ends (`onAnimationEnd`)

```javascript
attack() {
  this.setAnimation('slash', false); // play once
  this.setAnimationSpeed(0.3);       // 18 fps (frames per 1/60 s; a spawn starts at 0.2)
}

onAnimationEnd(name) {
  if (name === 'slash') this.setAnimation('idle');
}
```

Spritesheet animations and Adobe clips played without loop (`adobeAnimComponent.play(name, false)`) call it once their last frame has had its time, on screen or off (a frame comes from the time since the animation started, at its speed): on the logic worker that ticks the entity, after that frame's ticks, once per play. A speed change (`setAnimationSpeed`, `adobeAnimComponent.playbackRate`) moves the end, and a paused clip waits; a looping sprite animation set to play once (`setAnimation` with the animation it plays and `false`, or `setAnimationLoop(false)`) finishes the cycle it is in first.

### Sprites drawn from several directions (`DirectionalSprite`)

A character drawn walking up, left, down and right, a car rendered from 32 headings: say where the entity looks and what it does, and `DirectionalSprite` draws the right animation. The sprite does not turn; it changes frames.

```javascript
static assets = {
  spritesheets: {
    civil7: { json: 'lpc/civil7.json', png: 'lpc/civil7.png' }, // walk_up, walk_left, … : nothing to declare
    gaucho: {
      json: 'gaucho.json', png: 'gaucho.png',
      directions: {                                             // one side drawn, the other mirrored
        walk: { down: 'walk_front', up: 'walk_back', right: 'walk_side', left: { anim: 'walk_side', flipX: true } },
      },
    },
    hatch: { json: 'hatch.json', png: 'hatch.png', directions: { drive: { count: 32, anims: 'drive_{i}' } } },
  },
};

class Person extends GameObject {
  static components = [RigidBody, Collider, DirectionalSprite];
  onSpawned() {
    this.setSpritesheet('civil7');
    this.setAnimation('walk');                      // no direction in the name
    this.directionalSprite.facingFrom = 'velocity'; // faces where it moves; standing still, where it last moved
  }
  attack() { this.setAnimation('slash', false); }   // in the direction it faces; onAnimationEnd hears 'slash'
}

guard.directionalSprite.facing = Math.PI / 2;       // world radians, like rotation: south, at the camera
guard.directionalSprite.lookAt(player.x, player.y);
if (guard.directionalSprite.direction === 'left') { /* … */ }
```

- **The sheet's directions.** Without `directions`, animations named `<name>_<direction>` make the directionless names (`walk_up` … `walk_right` give `walk`). Direction names are `right`, `downRight`, `down`, `downLeft`, `left`, `upLeft`, `up`, `upRight`; keys may also be radians of the world (0 east, π/2 south; `[Math.PI / 4]: 'walk_se'`), or, in a sheet with an `artCamera`, radians on the floor it was drawn on: the engine draws the frame that points where the facing does on the screen (a car drawn at π/4 on a floor of 0.736 points 0.63, about 36°, on the screen). `mirrorX: true` in a group mirrors each drawn heading `a` into `π - a` where the sheet has none (a car drawn looking right). The count form `{ count, startAngle, clockwise, anims: 'name_{i}' }` is for renders (`startAngle` in radians, default 0). A sheet's json may carry `directions` too; the assets entry wins. Mistakes are named once in the console.
- **`facingFrom`**: `'manual'` (default: you write `facing` or call `lookAt`), `'velocity'` (from the body's velocity, or from how far it moved without a body; under 4 px/s it keeps its facing) or `'rotation'` (the entity's rotation picks the frame: cars).
- **`turnMargin`** (radians, default a tenth of the step between two directions) keeps a facing on a border from flickering between two. 0 changes at the border.
- `setAnimation` with a directionless name plays it in the facing's direction, and a new direction keeps the frame of the cycle. A plain animation of the sheet (`'walk_left'`, `'die'`) is shown as it is until the next directionless one.
- **`onDirectionChanged(direction)`** runs after the frame's ticks when the drawn direction changes (and for the first one): put there what follows a direction, such as a collider, an anchor or a light on the front.
- Directions are resolved on the logic worker: once in the setters (so a tick reads the direction it just asked for), and once after the ticks for `'velocity'` and `'rotation'`.
- **Shadows.** With a `ShadowCaster`, each light casts the frame it sees of the entity: the sun its view, each lamp its own, with the same frame of the cycle ("How each asset casts", under the lights).
- An `.lpc` character faces the same way through its `LpcAnimComponent` ("Characters from the generator"), without a DirectionalSprite.

### What did I hit? (`is`, `hasComponent`)

Callbacks get the other entity's **index**. Ask about it without reading SoA by hand:

```javascript
onCollisionEnter(other) {
  if (GameObject.is(other, Coin)) this.collect(other);    // Coin or a subclass of it
  if (GameObject.is(other, Enemy) && GameObject.hasComponent(other, Shield)) this.bounce();
}

this.is(Enemy);                // this entity
this.hasComponent(Shield);     // tags count: CollisionListener, your own tags
```

`GameObject.is(index, Class)` and `GameObject.hasComponent(index, Component)` ask about any entity (from an entity, the scene or SoA code); `this.is` and `this.hasComponent` ask about this one. Both are O(1) for the exact class (a short prototype walk for a base class) and allocate nothing. An index stays the same while its entity lives, but a pool reuses it after a despawn (the next spawn of that class takes the most recently freed index), so do not keep one across frames and assume it is the same entity.

> **Note:** These are *physics* collision layers, completely separate from *rendering* layers (see Layer System below).

---

## Layer System

The engine renders everything through **layers**. Built-in pipeline layers handle the default services. Custom layers add sprites, density, compute, or scenery (cover / tiling / tilemap). There is no default background slot — the scene declares scenery if it needs it.

### Built-in Layers

| Name | zIndex | Purpose |
|---|---|---|
| `decals` | 1 | Blood tiles, floor stains |
| `castedShadows` | 2 | The ShadowCasters' shadows (drawn in the light pass from the shadow maps; hiding it hides them) |
| `entities` | 3 | Default entity rendering (main render queue) |
| `lighting` | 4 | Point lights, ambient overlay |
| `lightGlows` | 5 | The lights' halos, added over everything. Only with `lighting.lightGlow: 'add'`; with `'sorted'` (the default) the halos are drawn in the entity list and the scene has no such layer |

`Layer.decals`, `Layer.castedShadows`, `Layer.entities` and `Layer.lighting` name the first four; the halos' layer is `Layer.get('lightGlows')`.

All renderables (entities, particles, decorations, bullets) render on `entities` by default. You don't need to touch layers for most games.

### Defining Custom Layers

Shaders are loaded as named assets in `static assets.shaders`, then referenced by name in the layer config. This lets multiple layers share the same shader with different uniforms.

```javascript
static assets = {
  textures: { box: '/img/box.png' },
  shaders: {
    metaball: '/demos/shaders/metaball.frag', // WebGL look; use .wgsl if renderer.backend is webgpu
    heatDistortion: '/shaders/heat.wgsl',
  },
};

static config = {
  // ... other config ...
  layers: {
    water: {
      zIndex: 4,              // display order (higher = on top)
      blendMode: BLEND_MODES.NORMAL,    // final composite blend (numeric enum)
      resolution: 0.33,                 // RT resolution multiplier (lower = cheaper)
      // scaleMode: LAYER_SCALE_MODE.LINEAR, // default; NEAREST = blocky upsample (not MSAA)
      maxItems: 5000,                   // render queue capacity for this layer
      ySort: false,                  // disable Y-sort if order doesn't matter
      shader: {
        fragment: 'metaball',                    // shader asset name (not a path!)
        containerBlend: BLEND_MODES.ADD,         // blend for the density pass
        uniforms: {
          uThreshold:  { value: 0.8,               type: 'f32' },
          uWaterColor: { value: [0.05, 0.1, 0.95], type: 'vec3<f32>' },
          uTime:       { value: 0.0,               type: 'f32' },
        },
      },
    },
    lava: {
      zIndex: 5,
      shader: {
        fragment: 'metaball',                   // same shader, different uniforms
        containerBlend: BLEND_MODES.ADD,
        uniforms: {
          uThreshold:  { value: 0.6,               type: 'f32' },
          uWaterColor: { value: [0.9, 0.2, 0.0],   type: 'vec3<f32>' },
          uTime:       { value: 0.0,               type: 'f32' },
        },
      },
    },
  },
};
```

A string `fragment` names an entry of `assets.shaders`; a file path as a string is not accepted (the `{ webgl, webgpu }` map holds the paths itself).

Layers **without** a `shader` block are one instanced sprite batch at their own zIndex. With `ySort`, they are ordered by Y as the `entities` layer is. Layers **with** a `shader` use the two-RT pipeline (density pass + fragment shader post-process).

Which blend a layer draws with depends on how many passes it takes. `blendMode` is always the blend of what lands on the screen:

| Layer | How it draws | `blendMode` | `shader.containerBlend` |
| --- | --- | --- | --- |
| Sprite layer without a look, MESH layer without a look, world-rect layer | one pass, straight to the screen | that pass | that pass instead, when the config sets it |
| Sprite or LiquidFun layer with a look, MESH layer with a look | the contents into the layer's render texture, then the look over the screen | the look's pass | the contents' pass (default normal) |
| MESH layer with `alphaBySun` or `sunProjected` and no look | the fill into a render texture, composed once | the composite | the fill (default normal) |
| Particle layer | one pass | that pass | — |

So `fx: { blendMode: BLEND_MODES.ADD }` is an additive sprite layer, and `shader: { containerBlend }` is only for the pass into a render texture.

The entities list sorts by `SpriteRenderer.zIndex` (larger is in front). `renderer.ySort` (default false) orders by Y inside the same zIndex. With both off and every zIndex at 0, the queue stays in emit order. Use small zIndex numbers with `ySort`: the two are packed in one 32-bit float, so past a zIndex of about 5 500 in a world 3 000 px high (1 600 in one of 10 000) entities a pixel or two apart in Y come out as level, and which is in front is no longer by Y. `lighting.lightGlow` (`'sorted'`, the default) puts each glow in the entity list right after its entity's sprite, so what stands in front covers it, and unshaded, so the night does not darken it (it turns the G-buffer and the unshaded pass on); `'add'` keeps them on the ADD mesh, over everything. With `'add'`, `lighting.lightGlowResolution` (default 0.5) is the size of the target the glows are drawn into against the canvas, added to the frame once: a halo is smooth, and half the size costs a quarter of its fill. 1 draws them onto the frame; `Layer.get('lightGlows').resolution` changes it at run time.

### Full-screen passes (`LAYER_KIND.SCREEN`)

A look on a layer sees that layer's contents only. A `LAYER_KIND.SCREEN` layer is a pass over the finished frame:
its look is the same kind of shader (GLSL ES 1.00 on WebGL, WGSL with the engine prelude on WebGPU, the same reserved
uniforms, the same compile errors), and its `uTexture` is everything drawn under it. Vignettes, color grading, CRT
masks, chromatic aberration, a blur when the game pauses, a bloom.

```javascript
static config = {
  layers: {
    grade: {
      kind: LAYER_KIND.SCREEN,
      zIndex: 100,
      shader: { fragment: 'grade', uniforms: { uWarm: { value: 0, type: 'f32' } } },
    },
    crt: {
      kind: LAYER_KIND.SCREEN,
      zIndex: 101,
      shader: { fragment: 'crt', uniforms: { uAmount: { value: 0.4, type: 'f32' } } },
    },
  },
};
static assets = {
  shaders: { grade: { webgl: url('grade.frag'), webgpu: url('grade.wgsl') }, crt: { webgl: url('crt.frag'), webgpu: url('crt.wgsl') } },
};

Layer.crt.setUniform('uAmount', 0.8); // from any thread, as on any look
Layer.crt.visible = false;            // turns that pass off
```

- **A chain:** several SCREEN layers run in `zIndex` order, each reading what the one before drew. `grade` above reads
  the frame, `crt` reads the graded frame.
- **`uScene`:** a pass that composes needs the frame as it was before the first pass (a bloom adds a blurred copy of
  the bright parts to it). A look that names `uScene` gets it: in GLSL it declares `uniform sampler2D uScene;`; in WGSL
  the prelude declares `uScene` (sample it with `uSampler`).
- **`resolution`** makes a pass write a smaller target (0.5 for a cheap blur); the next pass reads it scaled up.
  **`scaleMode`** (`LAYER_SCALE_MODE.NEAREST` for pixel art) is how a pass samples what it reads. The last visible pass
  always writes the canvas. `blendMode` and `alpha` do not apply: a pass's output is the frame; mix in the shader.
- **On top of everything:** SCREEN layers draw over every other layer. A layer with a `zIndex` at or over the lowest
  SCREEN layer is an error at load, and so is a SCREEN layer without `shader.fragment`. A HUD belongs in the page's DOM.
- **Cost:** without a visible SCREEN layer the frame is drawn straight to the screen (one test a frame). With them, the frame is
  drawn into a texture the size of the canvas and each pass is one full-screen draw.
- A pass that copies (`gl_FragColor = texture2D(uTexture, vTextureCoord)`) leaves the frame exact on both backends,
  pixel for pixel.

The Sun Street demo grades its frame by the hour and adds a vignette (`P` turns them off).

#### A pass that only maps a colour (`shader.pointwise`)

A grading, a vignette or a tint reads its own pixel and writes one colour, yet each such pass costs a full-screen read
and write. Mark it `pointwise`, write the map alone (no `main`), and the engine draws consecutive pointwise layers in
one full-screen pass that reads the frame once:

```javascript
grade: {
  kind: LAYER_KIND.SCREEN, zIndex: 100,
  shader: { fragment: 'grade', pointwise: true, uniforms: { uWarm: { value: 0, type: 'f32' } } },
},
vignette: {
  kind: LAYER_KIND.SCREEN, zIndex: 101,
  shader: { fragment: 'vignette', pointwise: true, uniforms: { uAmount: { value: 0.4, type: 'f32' } } },
},
```

```glsl
precision mediump float;
uniform float uAmount;
uniform vec2 uCanvasSize;
vec4 weedPass(vec4 color, vec2 uv) { // color is what the pass before drew; return the new one
  return vec4(color.rgb * (1.0 - uAmount * length(uv - 0.5)), color.a);
}
```

- The function is `vec4 weedPass(vec4 color, vec2 uv)` in GLSL, `fn weedPass(color: vec4f, uv: vec2f) -> vec4f` in WGSL.
  It samples nothing (no `uTexture`, `uScene` or `uSource`): a blur, a distortion or a bloom is a whole fragment instead.
  A source without it, with a `main` of its own, or that samples, is an error at load that names the layer.
- Two layers may use the same names (uniforms, helper functions, constants): the engine tells them apart. Each layer's
  uniforms stay its own, from any thread (`Layer.grade.setUniform`), and `visible` switches one off inside the same draw.
- A whole-fragment layer between them, or another `resolution`, starts another draw.
- The colour stays in 0 to 1 between passes, as an 8-bit target would hold it, without its rounding: a fused chain may
  differ from the same passes unfused by one or two levels of 255.

Sun Street's two passes are pointwise.

#### A look in several passes (`shader.passes`)

A look is one full-screen draw. A wide blur in one draw reads every texel around the pixel (17 x 17 is 289 fetches);
along x first and then along y it reads 17 + 17. `shader.passes`, in place of `shader.fragment`, gives a look several
passes, each drawn into a target the next one samples:

```javascript
layers: {
  bloom: {
    zIndex: 3.5,
    shader: {
      passes: [
        { fragment: 'bloomRows', resolution: 0.5 }, // the bright parts, blurred along x, at half size
        { fragment: 'bloomColumns' },               // blurred along y, added to the layer's picture
      ],
      uniforms: { uBlurSize: { value: 8, type: 'f32' } },
    },
  },
}
```

- **`uTexture`** is what the pass before drew; the first pass's is the layer's own picture (a SCREEN layer's: the frame
  under it). **`uSource`** is, in any pass, what the first one read: `uniform sampler2D uSource;` in GLSL, declared by the
  prelude in WGSL. **`uTexelSize`** (every look has it) is one over the size in texels of what `uTexture` holds, a blur's
  step.
- **`resolution`** on a pass, over 0 and up to 1 (default 1), is its target's size over the layer's. The last pass draws
  the layer, at the layer's own `resolution`.
- The layer's uniforms are every pass's. `scaleMode` is how each one samples what it reads.
- SPRITES, MESH, DENSITY, COMPUTE, PARTICLES and SCREEN layers take passes; a `worldRect` layer and the scenery kinds
  do not (an error at load).

The platformer's bloom is these two passes.

#### Reading the G-buffer in a pass

A lit scene that draws shadows (or has sheets with maps, faces, walls or unshaded sprites) draws a G-buffer each frame:
what every pixel is, at the light pass's size (`lighting.resolution` of the canvas, 0.25 by default). A SCREEN pass
whose look names `uGbufFace` or `uGbufIds` reads this frame's:

- **`uGbufIds`**, the entity under each pixel, RGBA8: `R * 256 + G + floor(B * 255 / 2) * 65536` is the entity's id,
  `entity + 1`, 0 where none (the floor, a decoration, a face); `B`'s bit 0 says it shades itself, its bits 1-4 are the
  id's bits 16-19 (0 in a scene of up to 65 535 entities, where `R * 256 + G` is the whole id); `A` 1 where written.
- **`uGbufFace`**, the surface, RGBA8: `R` and `G` the normal, octahedral (`(rg * 255 - 127) / 126`; 0 0 no face,
  254 254 a flat card); `B * 256 + A` the height code: its bit 15 says the normal is the sprite's own, and the rest
  divided by 8 is the height in px above the floor. With no face (0 0) the height is a decoration's pixel above the line
  it is sorted at (a tuft of grass over its root), which the light pass lights as the floor at that line; 0 is the floor
  itself.
- **`uGbufSize`**, an engine look uniform: the G-buffer's size in texels, 0 0 in a scene that draws none (both textures
  are then 1 x 1 and empty).

Read them through the engine's helpers, which put a screen uv on the G-buffer on either backend: in GLSL, declare the
samplers and read `texture2D(uGbufIds, gbufUv(uv))` (WebGL's render targets hold it upside down); in WGSL the prelude
declares them, and `textureLoad(uGbufIds, gbufTexel(in.vTextureCoord), 0)` reads a texel. A texel covers several canvas
pixels (`uCanvasSize / uGbufSize`). An outline where the entity changes:

```glsl
precision mediump float;
varying vec2 vTextureCoord;
uniform sampler2D uTexture;
uniform sampler2D uGbufIds;
uniform vec2 uGbufSize;

float entityAt(vec2 uv) {
    vec4 t = texture2D(uGbufIds, gbufUv(uv));
    return t.a > 0.5 ? floor(t.r * 255.0 + 0.5) * 256.0 + floor(t.g * 255.0 + 0.5) : 0.0;
}

void main() {
    vec4 c = texture2D(uTexture, vTextureCoord);
    if (uGbufSize.x < 1.0) { gl_FragColor = c; return; }
    vec2 texel = 1.0 / uGbufSize;
    float here = entityAt(vTextureCoord);
    float edge = step(0.5, abs(entityAt(vTextureCoord + vec2(texel.x, 0.0)) - here));
    edge = max(edge, step(0.5, abs(entityAt(vTextureCoord + vec2(0.0, texel.y)) - here)));
    gl_FragColor = vec4(c.rgb * (1.0 - 0.8 * edge), c.a);
}
```

A pass does not turn the G-buffer on: in a scene that draws none it reads the empty one.

### LiquidFun buffer density (`LAYER_DENSITY_SOURCE`)

Two ways to fill a shader layer’s density RT:

| Path | Enum | How density is built |
|------|------|----------------------|
| **Sprite density** (default) | `LAYER_DENSITY_SOURCE.SPRITES` | Route sprites / `LiquidFun.emit({ texture, scale, layer: 'name' })` into the layer queue; atlas kernel (`_metaball` / `_lightGradient`). |
| **Buffer density** | `LAYER_DENSITY_SOURCE.LIQUID_FUN` | Engine reads the LiquidFun particles whose `layerMask` includes this layer; procedural soft kernels (no atlas, no type-7 queue). |

Look fragment is unchanged: samples `uTexture` (density) and applies threshold / foam / color. Author only the look frag + uniforms; engine owns the splat when configured.

### Compute layers (`LAYER_COMPUTE_SOURCE`)

WebGPU-only. A compute layer has `maxItems: 0` (no sprite queue). The look draws a fullscreen field; colliders whose `layerMask` includes that name are packed into storage buffers. `shader.maxParticles > 0` also packs the layer's LiquidFun particles (`x,y,vx,vy`) into the engine `particles` SSBO. Scene declares textures, extra buffers, and the pass graph. Bind layouts are inferred from WGSL `@group`/`@binding` (optional `compute.layouts` override). Engine packs bodies (and particles when capped), sizes storage textures from the canvas (optional `compute.size.scale`), writes a 16-float Frame prefix (time, camera, zoom, canvas, world, previous camera, particleCount), dispatches, and pins the `look: true` texture as `uTexture`. Look shaders that declare `uTime` / `uCameraPos` / `uZoom` / `uCanvasSize` / `uWorldSize` / `uViewSize` / `uDt` are filled every frame. See [`COMPUTE_LAYERS.md`](./COMPUTE_LAYERS.md).

```javascript
this.setLayer('fire');
this.setFeedBits(1); // scene bit 0 (burning boxes ignite); engine ORs static onto bit 1
// shader.maxParticles > 0: LiquidFun particles with that bit also feed the same compute layer
```



A scene that does not set `config.renderer.backend` draws with WebGL, unless it needs WebGPU: a layer with a compute shader, or a layer's look shader with only a WGSL version (a `.wgsl` path, or a `{ webgl, webgpu }` map without `webgl`). Then it draws with WebGPU, and one console line says why. `'webgl'` and `'webgpu'` choose one; any other value (`'auto'` too) throws at scene load. `scene.gpu.backend` says which. Look shaders must match the backend (`.frag` / GLSL on WebGL, `.wgsl` on WebGPU). Compute layers require WebGPU: `'webgl'` with one throws. Mismatches throw `WeedJS:` errors at scene load. Missing GPU device throws at Pixi init when the scene draws with WebGPU.

### Buffer density example

```javascript
const { BLEND_MODES, LAYER_DENSITY_SOURCE, LAYER_SPLAT_FALLOFF, LAYER_SCALE_MODE } = WEED; // also on WEED.enums

layers: {
  dulceDeLeche: {
    zIndex: 5,
    blendMode: BLEND_MODES.NORMAL,
    resolution: 0.25,
    scaleMode: LAYER_SCALE_MODE.LINEAR, // soft RT upsample; NEAREST = pixelated
    maxItems: 0, // unused for LIQUID_FUN density (no sprite queue)
    ySort: false,
    shader: {
      fragment: 'dulceDeLeche',
      containerBlend: BLEND_MODES.ADD,
      densitySource: LAYER_DENSITY_SOURCE.LIQUID_FUN,
      splat: {
        radius: 48,                              // world-space soft disk
        falloff: LAYER_SPLAT_FALLOFF.QUADRATIC,   // alpha = max(0, 1 - d*d)
        useParticleTint: true,
        intensity: 1,
      },
      uniforms: {
        uCutoff: { value: 0.28, type: 'f32' },
        uRim: { value: 0.4, type: 'f32' },
        uDepth: { value: 0.5, type: 'f32' },
        uBodyAlpha: { value: 0.85, type: 'f32' },
        uEdgeAlpha: { value: 0.7, type: 'f32' },
      },
    },
  },
},
```

```javascript
// Physics + tint; no texture/scale required for buffer density
LiquidFun.emit({
  flags: F.WATER | F.TENSILE,
  tint: 0x3399ff,
  shape: 'circle',
  posX: Mouse.x,
  posY: Mouse.y,
  radius: 100,
  layer: 'dulceDeLeche',
});

Layer.get('dulceDeLeche').setUniform('uCutoff', 0.35);
Layer.get('dulceDeLeche').setSplatRadius(56); // live kernel size
// Layer.get('dulceDeLeche').densitySource === LAYER_DENSITY_SOURCE.LIQUID_FUN
```

**Enums**

| Enum | Values | Role |
|------|--------|------|
| `LAYER_DENSITY_SOURCE` | `SPRITES` (`0`), `LIQUID_FUN` (`1`) — ints | Who fills the density RT |
| `LAYER_SPLAT_FALLOFF` | `QUADRATIC` (`0`); `SMOOTHSTEP` / `GAUSSIAN` are accepted and drawn as quadratic | Soft-disk alpha curve |
| `LAYER_SCALE_MODE` | `LINEAR` (`0`), `NEAREST` (`1`) — Pixi string only at RT create | Pixi upsample filter when `resolution < 1` (not MSAA/FXAA) |
| `LAYER_FEEDER_KIND` | `NONE` `BUILTIN` `SPRITES` `DENSITY` `COMPUTE` `MESH` — `Uint8` in layer config SAB | How a layer consumes subscriptions |
| `LAYER_KIND` | `sprites` `cover` `static` `tiling` `tilemap` `density` `compute` `mesh` `particles` `screen` `decals` `shadows` `lighting` | Layer content / pipeline kind |

A LiquidFun density layer draws LiquidFun particles only (sprites routed to it are ignored). Debug Layers panel shows **Density: liquidFun**; shader `(none)` bypasses the look pass and shows the raw density RT.

#### Look-shader uniforms (`dulceDeLeche.wgsl` / similar fluid looks)

Density RT `uTexture.a` is the accumulated soft-disk coverage (ADD splat). The look fragment turns that scalar field into visible fluid. Demo uniforms (live-editable in Layers debug panel via `Layer.setUniform`):

| Uniform | Typical range | What it does |
|---------|---------------|--------------|
| **`uCutoff`** | ~0.2–0.4 | Density below this is discarded. Raise → thinner / broken surface (more holes). Lower → fills more of the soft fringe (blobbier silhouette). |
| **`uRim`** | must be `≥ uCutoff` | Upper bound of the **rim band** (`uCutoff` … `uRim`). In `dulceDeLeche.wgsl` this is a soft cream/amber edge (not white foam). Density in this band uses rim colors + `uEdgeAlpha`. In `liquid.wgsl` the same role is named **`uFoam`** (hard white foam when `dens < uFoam`). |
| **`uDepth`** | ~0.2–0.8 | Width of the body gradient **above** the rim: `smoothstep(uRim, uRim + uDepth, dens)`. Larger → softer transition from edge color to burnt/core color. Smaller → sharper core. |
| **`uBodyAlpha`** | 0–1 | Opacity of the **dense core** (high density). Mixed toward as `depth` increases. |
| **`uEdgeAlpha`** | 0–1 | Opacity of **rim / near-threshold** fluid. Mixed from at the rim; also scales the rim-band alpha in dulce. |

Pipeline reminder:

1. Splat pass: each particle adds a soft disk to the layer's density render texture.
2. Look pass: a fullscreen fragment samples the density → colors + alpha → a second render texture → the screen.

A MESH layer with a look shader skips step 2's second render texture: its meshes render into the density render texture in **world** space, and the fullscreen look samples it straight onto the screen. Sprites / density / compute keep the two-texture path.

Tuning order that usually works: set `uCutoff` so the silhouette matches the physics blob, then `uRim` for edge width, then `uDepth` for core softness, then `uBodyAlpha` / `uEdgeAlpha` for transparency.

### DebugUI Layer Inspector

Open the **Layers** tab in the debug overlay. Each layer shows visibility, alpha, blend mode, and z-index controls. Click a layer name to expand its detail panel:

- **Type** -- layer `kind` (`sprites`, `cover`, `tilemap`, `compute`, …), with a badge
- **Shader** -- asset name (e.g. `metaball`) + container blend mode
- **Resolution**, **Y-Sorting**, **maxItems**
- **Live uniform editors** -- number inputs for every uniform, updated in real-time from SAB. Edit a value and it calls `setUniform()` immediately

### DebugUI: the 3D world as wireframes

The engine rebuilds a 3D world from the 2D art to light it: cards turned to each light, volumes, solids, lathes, heights. The
**Visual aids** tab's **3D world** row draws it over the game, with the game's camera, as lines, one toggle a layer:

- **Volumes**: every `shadowCaster.setBox` / `addLevel` / `setHull` volume, the edges of its triangles at its pose.
- **Cards**: each sprite caster's card for the sun (a standing quad across the sun on the card's foot, as tall as the
  picture), and the ellipse of its base where it has one. With a lamp's entity selected, the cards turn to that lamp.
- **Solids**: each render with a footprint, the outline on the floor and at its top.
- **Lathes**: each `shadowCaster.setLathe` caster, the round volume it casts (its rings and some meridians) from its
  frame, at its pose and `z`.
- **Lights**: each `LightEmitter`'s reach on the floor, a stem up to its source (`elevation` plus its entity's `z`),
  a diamond on those that cast shadows, and the sun's direction as a ray from the middle of the screen.
- **Heights**: each entity with a `z`, a cross on the floor under it and a stem up to where it is drawn.

"Selected only" draws the selected entity's lines alone. From code: `scene.debugFlags.enable({ world3d: true })`, a
layer's name or a list (`{ world3d: ['volumes', 'cards'] }`), or `scene.debugFlags.showWorld3d('lights')`;
`getWorld3dLayers()` says which are on. The lines are drawn on the main thread while a layer is on, and the production
bundle has none of it.

### Scenery (cover / tiling / tilemap)

Declare scenery in `config.layers`. The engine posts it to the renderer after workers are ready, before `preload()`; the renderer builds it while `preload()` and `create()` run, and the scene starts once it is built. There is no default background layer.

```javascript
static config = {
  layers: {
    sky: {
      kind: LAYER_KIND.COVER,
      texture: 'landscape',
      parallax: 0.15,          // or { x: 0.15, y: 0.1 }; 0 = glued to camera
      zoomParallax: 0.35,
      margin: 0.2,
      zIndex: 0,
    },
    clouds: {
      kind: LAYER_KIND.TILING,
      texture: 'clouds',
      tileScale: 0.5,
      parallax: 0.35,
      zIndex: 0.25,
    },
    ground: {
      kind: LAYER_KIND.TILEMAP,
      tilemap: 'myTilemap',
      scale: 1,
      zIndex: 0.5,
    },
    terrain: {
      kind: LAYER_KIND.MESH, // fixtures or primary box / polygon / display 8-gon
      zIndex: 2.9,
    },
  },
};

// Runtime:
Layer.sky.setCover({ texture: 'dusk', parallax: 0.1 });
Layer.clouds.setTiling('clouds', { tileScale: 0.5, parallax: 0.35 });
Layer.ground.setStatic('sky');
await Layer.ground.setTilemap('myTilemap', { scale: 1 });
Layer.sky.clear();
```

`setTilemap` returns a request-scoped Promise (warm-up render).

A `LAYER_KIND.TILING` or `LAYER_KIND.STATIC` layer in `config.layers` can bring the floor's relief beside its `texture`: `normalMap` or `heightMap`, the keys and forms of a tilemap's assets entry (see "A floor in relief" under lighting). A static layer shows its picture at the picture's own size, from the world's corner.

### Assigning Entities to Layers

```javascript
// Inside entity tick() or onSpawned()
this.setLayer('water');        // route to the 'water' custom layer
this.setLayer('entities');     // entities only
this.setLayer('fire');        // sprite stays entities; collider packed into fire

// Read-only
const name = this.layerName;   // 'water', 'entities', etc.
```

### Routing Particles, Decorations, and Bullets to Layers

Decorations subscribe via `layer` / `layers`. A particle names the layer that holds it in its emit's `layer`: a `LAYER_KIND.PARTICLES` layer, which has no sprite queue and no subscribers. A bullet is a particle too (drawn by the GPU), so its preset's `layer` is a particle layer:

```javascript
WEED.ParticleEmitter.emit({
  x: this.x, y: this.y,
  texture: 'spark',
  layer: 'foregroundFx', // a layer of kind LAYER_KIND.PARTICLES
});

WEED.Decoration.spawn({
  x: 100, y: 200,
  texture: 'tree_canopy',
  layer: 'canopy',
});

const LASER = WEED.BulletPool.define({ damage: 25, texture: 'laser', layer: 'laserFx' }); // module level
WEED.BulletPool.spawnPreset(LASER, this.x, this.y, 20, 600, 0, this.index);

this.lightEmitter.glowLayer = 'glow';
```

Omit `layer`/`layers` → entities bit; a particle or a bullet with no `layer` is one of the entities' layer (`particle.maxParticlesPerThread`, at least four times `bullet.maxBullets`). See `docs/guide/PARTICLES.md` and `docs/guide/LAYER_ROUTING.md`.

### Sprite size (`setDisplaySize` / `fitToSprite`)

`setScale` is relative to the texture, so sizing a sprite meant knowing its pixel size. `setDisplaySize` takes world px; `this.collider.fitToSprite()` then copies the drawn box onto the collider:

```javascript
onSpawned() {
  this.setSprite('crate');
  this.setDisplaySize(64, 48);      // world px; setDisplaySize(64) keeps the aspect
  this.collider.fitToSprite();      // box 64 × 48; a circle collider gets radius 24
  this.collider.fitToSprite(0.8);   // or 80 % of the sprite (a forgiving hitbox)
}
```

Flip with `this.flipX = true` / `this.flipY` / `this.setFlip(x, y)` (Adobe clips too; also a spawn-config key: `{ flipX: true }`). A flip is independent of scale: `setScale(2)` keeps it and `this.scaleX` reads `2`. It is stored as the sign of the scale the renderer reads, so it costs nothing to draw. A negative `setScale` mirrors too.

Sizes come from the sprite's first frame, the size the renderer scales. Call `setDisplaySize` after `setSprite` / `setSpritesheet` (it warns once per class otherwise). `fitToSprite` also sets the collider offset from the sprite anchor, so a sprite anchored at its feet gets a box that sits on the same feet. Polygon and chain colliders keep their shape.

A building's box is its whole picture, walls and roof included. Where the picture has a footprint (a sheet with `isometricPrism: true`, or a render whose json brings `meta.footprints`), `this.collider.fitToFootprint()` gives the collider the polygon the building stands on instead:

```javascript
onSpawned() {
  this.setSpritesheet('cornerHouse');
  this.setAnimation('cornerHouse');
  this.collider.fitToFootprint();   // one convex polygon: the footprint's hull, at most 8 vertices
  // or: this.collider.fitToFootprint({ concave: true });  // the exact outline (an L, a bay), in convex pieces
}
```

It is one call, never automatic, and like `fitToSprite` it reads the sprite as it is: call it after the anchor and the scale (a flip mirrors it). The polygon sits under the drawing on the floor of the camera the picture was drawn for (its `artCamera`), even when the scene's camera is another, and the collider's offset becomes 0. A concave plan (an L, a bay) gets its convex hull by default; `{ concave: true }` keeps the exact outline as convex pieces of the one body (its triangles merged while a piece stays convex and within 8 vertices: the corner house's 14 triangles are 4 pieces). The pieces are slots of `physics.maxFixturePoolSize` (0 by default): with no room it keeps the convex polygon and warns with the number of slots it needed. An inferred plan's back is a guess (the picture does not show it), so exact pieces pay most on a render's footprint or one corrected by hand. A frame without a footprint returns `false`, warns once and leaves the collider as it was. Its first frame is read, as `fitToSprite`'s: an entity whose frame turns (a `DirectionalSprite`, each direction an animation of its own) calls it again in `onDirectionChanged`, because the floor is foreshortened and a footprint cannot be turned by the body's angle. The static form is `Collider.fitToFootprint(i)`.

### Which sprite it shows (`hasSprite`, `getSpritesheetName`, `getAnimationName`, `getAnimationFrame`, `isAnimation`)

Ask the entity which sprite it shows by name; the ids the renderer reads are not for games:

- `hasSprite()`: `setSprite` or `setSpritesheet` gave it a sprite. `false` without a SpriteRenderer.
- `getSpritesheetName()`: the sheet the sprite comes from, as `setSprite` and `setSpritesheet` take it. That is the spritesheet, `.lpc` or Adobe asset that declares it, however it was set: `setSprite('props', 'barrel')` and `setSprite('props_barrel')` both read `'props'`. A texture of `assets.textures` or a built-in (`_white`) reads `'bigAtlas'`.
- `getAnimationName()`: the animation it shows, in that sheet. After `setSprite(sheet, animation)` it is that animation (an `.lpc` part's included: `'part_blown_down_head'`); after `setAnimation`, the one it plays (with a DirectionalSprite, the direction it draws: `'walk_left'`); a texture reads its own name.
- `getAnimationFrame()`: the frame of that animation on screen now, from 0. It comes from the animation's clock (where it started, its speed, whether it loops), as the renderer picks it: a play-once animation past its end reads its last frame, one at speed 0 the frame it stopped on. A texture reads 0.
- `isAnimation(name)`: whether `getAnimationName()` is `name`, without comparing strings (with a DirectionalSprite, the direction's name: `isAnimation('walk_left')`).

Without a sprite both names are `null` and the frame is `-1`; a spritesheet with no animation yet has its sheet's name, a `null` animation and frame `-1`. They allocate nothing, so a tick may call them. ECS-style they take the index: `SpriteRenderer.hasSprite(i)` and the rest.

A still of one frame of an animation reads back the same way. `setSprite('civil1', 'hurt', -1)` (the last frame; `0` is the first) and `setSprite('civil1_hurt_5')` (the frame by its name in the atlas) both read `'civil1'`, `'hurt'` and frame `5` when the animation has six frames. The frame stays put whatever the animation speed, until `setSpritesheet` or `setAnimation` play an animation again. So `this.setSprite(this.getSpritesheetName(), this.getAnimationName(), this.getAnimationFrame())` shows the same still again.

```javascript
const { GameObject, SpriteRenderer, Decal, rng } = WEED;

class Walker extends GameObject {
  static components = [SpriteRenderer];

  onSpawned() {
    this.setSpritesheet(rng() < 0.5 ? 'civil1' : 'civil2');
    this.setAnimation('walk_down');
  }

  tick() {
    // Red on the hurt animation's frame 1 (the blow), at whatever speed it plays.
    this.setTint(this.isAnimation('hurt') && this.getAnimationFrame() === 1 ? 0xff6666 : 0xffffff);
  }

  turnAround() {
    if (!this.hasSprite()) return; // no sheet yet: nothing to turn
    this.setAnimation(this.isAnimation('walk_down') ? 'walk_up' : 'walk_down');
  }

  die() {
    // The body left on the floor: the last frame of the hurt animation of the sheet this walker wears.
    Decal.stamp({ spritesheet: this.getSpritesheetName(), animation: 'hurt', frame: -1, x: this.x, y: this.y });
    this.despawn();
  }
}
```

### Sprite tiling (`setTileWorld` / `setTileLocal`)

`SpriteRenderer.repeatX/Y` is the **world-px period** of one full texture repeat (`0` = stretch the atlas rect across the quad). Three modes:

```javascript
const { SPRITE_TILE_MODE } = WEED; // also WEED.enums.SPRITE_TILE_MODE

this.setTileWorld(128);                    // wallpaper locked to the world (caves, walls)
this.setTileLocal(128, 128, 0.25, 0.0);    // crop locked to the quad (rotating crates / debris)
this.clearTile();                          // stretch (default)

// After a world-tiled block becomes dynamic:
this.bakeWorldTileToLocal();               // freeze current crop so UVs rotate with the sprite
```

- **STRETCH (0)** — UV = sprite local 0..1. Default.
- **WORLD (1)** — `fract(worldXY / period + offset)`. Neighbors share the same wallpaper. Packed terrain.
- **LOCAL (2)** — `fract(localUV * (spriteWorldSize / period) + offset)`. Pattern travels and **rotates with the quad**.

Shader layers (`setLayer('terrain')` + `shader.fragment`) still world-tile correctly. The renderer may upload screen-space verts into a viewport-sized density RT; that is internal (`space` is **not** a scene config). World XY is reconstructed for tiling.

**What it costs.** A frame with no such sprite on screen costs nothing more. While one is on screen, every sprite drawn with it (the entities', or its own layer's) is drawn by a dearer program, which reads a repeated texture without a line at each repeat. Measured on 2 000 sprites at 1920 x 1080, the GPU's time a frame for their colour:

| | GTX 1650, WebGL | GTX 1650, WebGPU | Radeon integrated, WebGL | Radeon integrated, WebGPU |
|---|---|---|---|---|
| plain sprites | 0.87 → 0.89 ms | 0.86 → 1.48 ms | 1.67 → 1.67 ms | 1.69 → 1.75 ms |
| with pixel depth (`renderer.pixelDepth`, walls) | 1.74 → 2.14 ms | 2.02 → 2.50 ms | 3.17 → 3.87 ms | 4.04 → 4.50 ms |

A pattern drawn as a collider's fill on a MESH layer (`meshRenderer.setTexture`) leaves the sprites' program as it is. The dearer program compiles in the background the first time a pattern comes on screen, and the line shows until it is ready (under half a second). With `renderer.mipmaps: false` there is no line and no second program.

Known limit: in a lit oblique scene with walls, the light can still draw a dark line at the repeats of a sprite whose picture lies beside an empty part of the atlas (a small tile loaded with mostly transparent sheets).

Do not keep WORLD mode on a sprite that spins — the texture will swim. Bake to LOCAL (or `setTileLocal` with an inherited offset) when you release it to physics.

### Shader Uniforms

Uniforms are stored in SharedArrayBuffers and can be updated from **any thread**. Reserved names `uTime` (seconds), `uDt`, `uZoom`, `uCameraPos`, `uCanvasSize`, `uWorldSize`, and `uViewSize` are overwritten by the engine every frame if declared.

```javascript
const water = WEED.Layer.water;
water.setUniform('uWaterColor', [0.0, 0.2, 0.8]);

const val   = water.getUniform('uThreshold');   // number
const color = water.getUniform('uWaterColor');   // Float32Array subview (a new view object per call)
```

The pixi worker picks up dirty uniforms each frame via an atomic flag.

### Shared pictures

A picture declared on `shader.textures` is a GPU texture the scene fragment samples by name. `updateTexture` copies a rectangle from a shared array into that picture. `updateBuffer` does the same for a compute buffer. The array has to be a field of a `SharedResource`. A normal typed array throws.

```javascript
Layer.get('planet').updateTexture('cells', PlanetGrid.cells, x, y, width, height);
Layer.get('planet').updateTexture('cells', PlanetGrid.cells); // whole picture
Layer.get('fire').updateBuffer('drops', FireGrid.drops, offset, count);
```

`worldRect` draws one world-sized rectangle with the engine vertex shader. The camera, including roll, moves that rectangle. The fragment shader reads `cells` and does not rebuild the camera. WebGL loads the `.frag` file and WebGPU loads the `.wgsl` file when `fragment` is `{ webgl, webgpu }`.

```javascript
planet: {
  zIndex: 1,
  shader: {
    fragment: { webgl: '/shaders/planetLook.frag', webgpu: '/shaders/planetLook.wgsl' },
    worldRect: { width: WORLD, height: WORLD },
    textures: [
      { name: 'cells', format: 'r8unorm', size: { width: GRID / 8, height: GRID } },
    ],
  },
}
```

Two calls in one tick union into one copy. A whole-picture call replaces that rectangle. Nothing is copied when the picture did not change. A compute pass that ping-pongs or swaps the same name throws, because that picture is filled by the compute program.

A `worldRect` layer is painted into a texture the size of the canvas, and painted again only when what it shows changes: the camera (position, zoom, roll), the canvas size, its uniforms or one of its pictures. While the camera holds, the layer costs one copy instead of running its fragment shader on every pixel: a procedural floor that took a third of the GPU's frame costs almost nothing, and an integrated GPU drew a city at night 28 % faster. When the camera only moves (no zoom, no roll), the texture is shifted by whole screen pixels and only the strip that came into view is painted, so a camera that follows a player costs one copy and a thin strip a frame: the barrio's floor under a drifting camera went from 15.1 to 10.9 ms of GPU time a frame on an integrated GPU. The layer is placed at whole screen pixels for this, as sprites are. When the view changes in other ways (a zoom, a roll, a picture updated every frame, a shader that reads `uTime` or `uDt`), the layer draws straight to the screen after two frames, as if there were no texture, and goes back to it once the view holds for two frames. `shader.cache: false` paints it every frame.

```javascript
floor: {
  zIndex: 0.5,
  shader: {
    fragment: { webgl: '/shaders/floor.frag', webgpu: '/shaders/floor.wgsl' },
    worldRect: { width: WORLD_W, height: WORLD_H },
    textures: [{ name: 'cells', format: 'rgba8unorm', size: { width: CELLS_W, height: CELLS_H } }],
    // cache: false, // paint it every frame
  },
}
```

### Supported Uniform Types

| Type | Size (floats) | Example |
|---|---|---|
| `f32` | 1 | `{ value: 0.5, type: 'f32' }` |
| `i32` | 1 | `{ value: 3, type: 'i32' }` |
| `vec2<f32>` | 2 | `{ value: [0.5, 1.0], type: 'vec2<f32>' }` |
| `vec3<f32>` | 3 | `{ value: [1, 0, 0], type: 'vec3<f32>' }` |
| `vec4<f32>` | 4 | `{ value: [1, 1, 1, 1], type: 'vec4<f32>' }` |

### Layer API Reference

```javascript
// Direct property access (built-in + custom layers). Layer.<name> exists only for a layer the scene declares in
// config.layers: water, lava, sky, clouds, ground, fx and trees below are such layers.
Layer.entities                // built-in pipeline layer
Layer.decals
Layer.water                   // custom layer
Layer.lava                    // custom layer
Layer.sky                     // scenery layer

// Fallback lookup (for dynamic/variable names)
Layer.get('water')            // Layer instance or null
Layer.getById(5)              // by numeric id
Layer.getAll()                // all registered layers (cached)
Layer.getCustomLayers()       // scene-defined layers (not pipeline builtins)
Layer.getId('water')          // numeric id or -1
Layer.getName(5)              // name string or null

// Scenery (instance methods — scenery kinds only)
Layer.sky.setCover({ texture, parallax, zoomParallax, margin })
Layer.ground.setStatic(textureId)
Layer.clouds.setTiling(textureId, { tileScale, parallax })
await Layer.ground.setTilemap(tilemapId, options)
Layer.sky.clear()

// Uniforms (cross-worker safe)
Layer.water.setUniform('uWaterColor', [0.05, 0.1, 0.95])
Layer.water.getUniform('uThreshold')

// Blend modes (numeric enum in the config, names on the Layer facade)
const { BLEND_MODES } = WEED; // also WEED.enums.BLEND_MODES
// NORMAL, ADD, MULTIPLY, SCREEN, ERASE, NORMAL_NPM, ADD_NPM, SCREEN_NPM, NONE, MIN, MAX: the modes this build draws
// (Pixi's advanced modes, overlay, darken and the rest, are not registered and are not offered).
Layer.fx.blendMode = 'add'            // any worker, by name; containerBlendMode and zIndex the same way

// Y-sort at run time: only a layer that started sorted (config ySort: true; renderer.ySort for entities), since
// the scene reserves its painter at load. Layer.trees.ySortable says so; turning another on throws.
Layer.trees.ySort = false
```

### Two-RT Shader Pipeline (How It Works)

```
  Entities assigned to layer (e.g. water balls)
          │
          │ write SoA render queue (pre_render_worker); CPU painter if ySort
          ▼
  Instanced sprite batch (one blend)
          │
          │ render with containerBlend (e.g. BLEND_MODES.ADD)
          ▼
    ┌───────────┐
    │  rawRT     │   Density / accumulation texture (resolution × screen)
    └─────┬─────┘
          │ sampled as uTexture (uSampler is the sampler)
          ▼
    ┌───────────┐
    │  Shader   │   Custom fragment: threshold, color, effects
    │  Mesh     │   Reads rawRT + your uniforms from SAB
    └─────┬─────┘
          │
          ▼
    ┌───────────┐
    │ outputRT   │   Final composited result
    └─────┬─────┘
          │ displayed as Sprite on stage at layer.zIndex
          ▼
      Screen
```

### Performance Tips

- Set `maxItems` to a realistic cap. If exceeded, a console warning fires once.
- Lower `resolution` for expensive shader layers (0.25-0.5 is usually fine for soft effects). Pair with `scaleMode: LAYER_SCALE_MODE.LINEAR` (default) for soft upsample; `NEAREST` looks blocky. Neither is MSAA — the RT is just smaller then stretched.
- Disable `ySort` if visual order within the layer doesn't matter.
- `getUniform()` returns a number for a scalar uniform (no allocation). For a vec/mat uniform it returns a new `Float32Array.subarray()` view on every call, so read it once and keep the view, or write with `setUniform`; do not call it per entity per frame.

---

## TileMap (SAB-backed Tiled data)

Tiled JSON tilemap data backed by `SharedArrayBuffer`. All workers share the same memory. Tile data is immutable after scene load.

### Scene Config

```javascript
assets: {
  tilemaps: {
    myTilemap: {
      json: '/assets/maps/overworld.json',
      png: '/assets/maps/overworld_tileset.png', // the tileset picture
    },
  },
}
```

### API

```javascript
const { TileMap } = WEED;

// Direct property access (hot path -- zero lookups, zero allocations)
TileMap.myTilemap.grass.getTileId(entity.x, entity.y)
TileMap.myTilemap.walls.hasTile(bullet.x, bullet.y)

// Dictionary lookup (dynamic names)
TileMap.get('myTilemap').getLayer('grass').getTileId(x, y)

// Convenience: first non-zero GID across all layers
TileMap.myTilemap.getTileId(worldX, worldY)

// Specific layer by name
TileMap.myTilemap.getTileId(worldX, worldY, 'walls')

// All layers at once (pre-allocated return object, zero GC)
const ids = TileMap.myTilemap.getAllTileIds(worldX, worldY)
// ids = { grass: 7, sidewalk: 0, walls: 42 }

// Coordinate helpers (caller-owned output objects). Create tile and world once
// (module scope or onSpawned), not inside tick().
const tile = { tileX: 0, tileY: 0 }
const world = { x: 0, y: 0 }
TileMap.myTilemap.worldToTile(worldX, worldY, tile)
TileMap.myTilemap.tileToWorld(tile.tileX, tile.tileY, world)

// Layer inspection
TileMap.myTilemap.getLayerNames()  // ['grass', 'sidewalk', 'walls']
TileMap.myTilemap.getLayers()      // TileMapLayer[]

// Properties
TileMap.myTilemap.mapWidth   // tiles
TileMap.myTilemap.mapHeight  // tiles
TileMap.myTilemap.tileWidth  // pixels
TileMap.myTilemap.tileHeight // pixels
TileMap.myTilemap.widthPx    // mapWidth * tileWidth
TileMap.myTilemap.heightPx   // mapHeight * tileHeight
```

### GIDs and Flip Flags

Tile GIDs include Tiled flip flags in the top 3 bits. Strip with `gid & 0x1FFFFFFF`. GID `0` = empty.

Pixi draws the background with native **GID page** meshes (shader, WebGL and WebGPU). The camera only transforms the parent container; tiles are not streamed as `CompositeTilemap` chunks. See `docs/guide/TILEMAP.md` (Rendering).

See `docs/guide/TILEMAP.md` for memory layout, lifecycle, and queries.

---

## Useful APIs

```javascript
// Input — Keyboard
if (WEED.Keyboard.isDown('w')) { ... }     // true every frame while held
if (WEED.Keyboard.isPressed('w')) { ... }  // true only on the press frame; a press made while paused is not seen

// Input — Mouse. Slot 0 is the cursor or pen, or the first finger when no cursor
// owns the canvas. Mouse.x / isButton0Down / clicked follow that contact.
// Mouse.x/y are world points under the drawn camera (the one pre-render eased and
// packed), so a click lands where the sprite is drawn.
// Held state is true every frame while the button or finger is down.
if (WEED.Mouse.isButton0Down) { ... }   // slot 0 (left button or first finger)
if (WEED.Mouse.isButton1Down) { ... }   // middle button (cursor only)
if (WEED.Mouse.isButton2Down) { ... }   // right button (cursor only)

// Edge detection: true only on the frame the event occurred.
// Works across logic workers — SAB press/release counters.
if (Mouse.isButton0Pressed) { ... }     // slot 0 just pressed
if (Mouse.isButton0Released) { ... }    // slot 0 just released

// Up to Mouse.MAX (4) contacts. Slots stay put until that contact ends.
// count is how many primary buttons are down (hover and right-click do not count).
for (let i = 0; i < Mouse.MAX; i++) {
  if (!Mouse.isDownAt(i)) continue;
  mark(Mouse.xAt(i), Mouse.yAt(i));
}
if (Mouse.isPressedAt(1)) { ... }       // slot 1 began this frame
if (Mouse.count >= 2) {
  // Screen distance now / last frame (1 when a finger landed, lifted or the pair
  // changed). Measured in canvas pixels, so it does not feed back through the zoom.
  // Run this from ONE place (a single controller), not every entity's tick, or the
  // ratio is applied once per entity. targetZoom only moves the view while a
  // Camera.follow / followEntity is on (or free cam); Camera.setZoom snaps.
  Camera.targetZoom *= Mouse.pinchRatio();
  const midX = Mouse.pinchX;            // world midpoint of the first two down slots
  const midY = Mouse.pinchY;            // e.g. Camera.follow(midX, midY) to pan with it
}
// Canvas pixels of a contact: Mouse.canvasXAt(i), Mouse.canvasYAt(i).

// The wheel: what it turned for this frame (deltaY, 0 when still), in Scene.update and in a tick.
// Scene.update sees it first: Mouse.wheel = 0 there keeps it from the ticks.
// Over the canvas only: the page's own HTML (an inventory, a chat) keeps its scroll.
if (Mouse.wheel !== 0) { ... }

// Movement deltas: x - Mouse.prevX, or xAt(i) - prevXAt(i).
// Prev values are snapshotted at end of frame on the main thread and every
// logic worker via Mouse.snapshotPreviousFrame().

// Input — Gamepad (multipad, W3C standard mapping; main thread polls navigator.getGamepads)
// Pad index first on indexed APIs. Edge flags need updateEdgeFlags() (engine calls it).
if (WEED.Gamepad.isConnected()) { ... }              // pad 0
if (WEED.Gamepad.isConnected(1)) { ... }             // pad 1..3 (MAX_PADS = 4)
const lx = WEED.Gamepad.leftX;                       // pad-0 stick (deadzoned)
const ly = WEED.Gamepad.getAxis(1, 1);               // pad 1 leftY
if (WEED.Gamepad.isADown) { ... }                    // held
if (WEED.Gamepad.isAPressed) { ... }                 // press edge (SAB counters)
if (WEED.Gamepad.isButtonDown(1, WEED.Gamepad.B)) { ... }
const lt = WEED.Gamepad.getButton(0, WEED.Gamepad.LT); // analog trigger 0..1

// Camera. A follow is a mode: call it once (in onSpawned) or every tick, the same. The engine eases the drawn view
// every drawn frame toward where the entity is drawn, with a body or without one, with physics or without.
// smoothing: the share of the way closed in a 60 Hz frame (default Camera.smoothing, 0.1; 1 locks the view on it),
// the same share a second at any frame rate.
WEED.Camera.followEntity(this.index, 0.1);      // (index, smoothing?, lookAheadSec = 0)
WEED.Camera.followEntity(this.index, 0.1, 0.3); // 0.3 s of its velocity ahead (a body's own, else its drawn motion)
WEED.Camera.follow(x, y, 0.1);   // a point (x, y, smoothing?): call again to move it
WEED.Camera.clearFollowTarget(); // ends a follow; so does a position set (centerOn, setPosition, Camera.x / y)
WEED.Camera.setDeadzone(80, 60); // world-pixel half box; the view holds while the entity stays inside
WEED.Camera.shake(12, 180);      // punch added to the drawn camera; decays on sim time
// The free camera, from the scene (Scene.create / update: it runs on the main thread): WASD and the arrows pan, the wheel
// zooms toward the pointer. It is a follow of its own point, made again every frame: while it is on, a follow,
// followEntity or clearFollowTarget of the game's lasts one frame.
WEED.Camera.setFree(true, { panSpeed: 12, maxZoom: 4 }); // starts where the view is; panSpeed: screen px a 60 Hz frame
WEED.Camera.centerOn(x, y);      // jumps there and pans on from there (so do setPosition and Camera.x / y)
WEED.Camera.setFreeTarget(x, y); // eases there (keep a vehicle in view, drag the view); the keys still pan
WEED.Camera.setFree(false);      // its last point stays followed until the game's next follow, set or clear
WEED.Tween.to(this.index, { alpha: 0 }, 200, WEED.PARTICLE_EASE.QUAD_OUT); // sprite or mesh; not a dynamic body's x/y
// The ease is a WEED.PARTICLE_EASE value (default LERP); a name such as 'quad.out' throws.
// Options: delay (ms), repeat (extra cycles; -1 = forever), yoyo; any other key throws. The end: onTweenEnd below.
WEED.Tween.to(this.index, { scaleX: 1.2, scaleY: 1.2 }, 150, WEED.PARTICLE_EASE.QUAD_OUT, { repeat: -1, yoyo: true }); // pulse
this.fade = WEED.Tween.to(this.index, { alpha: 0 }, 300, WEED.PARTICLE_EASE.LERP, { delay: 500 });
// In the entity: onTweenEnd(slot) { if (slot === this.fade) this.despawn(); } // static onTweenEnd(i, slot) without an instance
//   → after the last cycle, on the entity's logic worker before the ticks; slot is what Tween.to returned, already free.
//   Not after Tween.cancel or a despawn (a despawn cancels the entity's tweens); once for an xy + paint pair; never for toZoom.
WEED.Tween.toZoom(0.5, 400, WEED.PARTICLE_EASE.QUAD_OUT);
WEED.Camera.targetZoom = 0.5; // a follow eases zoom toward it, about the view's centre
WEED.Camera.setZoom(1.5);     // snap zoom about the view's centre; a follow goes on
WEED.Camera.setAngle(rad);    // turn the view about the screen center (Camera.rotation)
// getViewportBounds(out?) — pass a stable object if you need to store bounds;
// the no-arg form reuses an internal scratch object (consume immediately).
// With a turned camera it is the world box around the turned view; isOnScreen
// and the engine culls follow the turn too.
// The getters (Camera.x / y / zoom / centerX…), the screen helpers (isOnScreen,
// worldToScreen, screenToWorld, getViewportBounds) and the engine's culls all read
// the drawn camera: what is on screen. A set (centerOn, setZoom…) is seen at once.
// lookAheadSec is seconds × velocity: 1 at fall speed is a huge Y slam.

// Particles (see docs/guide/PARTICLES.md)
// emit: a particle has height: z px above the floor (positive up, as Transform.z), drawn z × heightScaleY up,
//   a floor at z 0, and stands among the sprites by the y of its floor. Where the camera looks straight down
//   (camera.pitch π/2) a higher particle is drawn larger and fainter instead (the scene's particle.zenithal* keys).
// flat: true: no height and no floor, gravity on vy, drawn where its y is
// Units: px/s (speed, vx, vy, vz), px/s² (gravity, 540 by default), radians (angleXY, rotation, spread), rad/s
//   (angularVelocity), 1/s (drag), ms (lifespan, delay); converted for the GPU once per emit, or once at define.
WEED.ParticleEmitter.emit({
  x: this.x,
  y: this.y,
  z: 20,
  texture: 'blood',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 60, max: 180 },
  lifespan: 800,
  stayOnTheFloor: true,
  layer: 'sparks',
});
WEED.ParticleEmitter.emit({
  flat: true,
  x: this.x, y: this.y,
  texture: '_whiteCircle',
  angleXY: { min: 0, max: Math.PI * 2 },
  speed: { min: 60, max: 240 },
  lifespan: 300,
});
// A burst fired again and again (a shot's sparks) is a preset: defined once, at module level, then emitted with what
// varies (x, y, z, count, dirX, dirY; undefined keeps the preset's). The same particles as the literal emit, nothing
// allocated per shot. withVz / withFlip / withScaleFactor / withAlphaFactor / withSpeedFactor start a chain whose own
// emitPreset (or emit) they act on, and no other emit. See docs/guide/PARTICLES.md, "Presets".
const SPARKS = WEED.ParticleEmitter.define({ texture: 'spark', spread: 0.2, speed: { min: 120, max: 480 }, lifespan: 150 });
WEED.ParticleEmitter.emitPreset(SPARKS, this.x, this.y, 20, 12, aimX, aimY);

// Flashes — pooled LightEmitter + FlashComponent (see docs/guide/FLASHES.md)
// Needs lighting.maxFlashes > 0. Shares lighting.maxLights with persistent lights.
WEED.Flash.spawn({
  x: this.x,
  y: this.y,
  z: 30,
  lifespan: 50,
  color: 0xffaa00,
  radius: 1000,
  castShadows: false, // default true; false = lighting only (cheap muzzle)
});
// Fired on every shot: a preset (module level), spawned with x, y, z, direction (withRadius / withGlow for one spawn).
const MUZZLE_FLASH = WEED.Flash.define({ lifespan: 50, color: 0xffaa00, radius: 1000, castShadows: false });
WEED.Flash.spawnPreset(MUZZLE_FLASH, this.x, this.y, 30);

// Bullets fired again and again: a preset a weapon (its rules and its look), spawned with x, y, z (the muzzle's height,
// positive up), vx, vy and the shooter's index (its entity type is read from it): nothing allocated per shot. The GPU
// draws each as a particle: a tracer streak out of the muzzle, gone where it hit. BulletPool.DEFAULT is the engine's
// (the '_tracer' texture, 1000 ms lifespan, 100 ms streak, unshaded). spawn({...}) stays the one-off form.
// hits: the collision layers of what it hits, a list; it flies through every other collider (all of them without the key).
// pierce: how many of those it hits and goes through, each told once, before the one that stops it (0; a wall always does).
const RIFLE_BULLET = WEED.BulletPool.define({ damage: 1, speedFactor: { min: 0.9, max: 1.1 }, hits: [ENEMY, WALL], pierce: 2 });
WEED.BulletPool.spawnPreset(RIFLE_BULLET, this.x, this.y, 30, aimX * 800, aimY * 800, this.index);

// Query (same call from Scene and GameObject). Box2d.queryAABB is fixtures; Query.query is ECS.
const all = Query.query([WEED.Transform, WEED.Collider]); // all matching slots, active or inactive
const activeSprites = Query.queryActiveEntities([WEED.SpriteRenderer]); // the living ones
const customActive = Query.queryActiveEntities([WEED.RigidBody, MyCustomComponent]); // a combination: declared in the scene's static queries
```

These single-component queries are declared by the engine: `Transform`, `RigidBody`, `Collider`, `SpriteRenderer`, `AdobeAnimComponent`, `LpcAnimComponent`, `LightEmitter`, `ShadowCaster`, `FlashComponent`, `CameraInOutListener`, `CollisionListener` and `Grab`. One of a component no entity of the scene has finds nothing. Any other combination is declared by the scene, with `static queries = [[ComponentA, ComponentB], ...]`: `Query.queryActiveEntities()` throws for one that is not. The living ones of a query are the thread's own list, made at its first look of a frame after one of its types had a birth or a death, and the same for the whole frame: a loop over it may spawn and despawn.

```javascript
// Public utility helpers intentionally exposed on WEED
WEED.rng()
WEED.randomColor({ min: 0x333333, max: 0xffffff })
WEED.distanceSq2D(x1, y1, x2, y2)
WEED.getDirectionFromAngle(angle)
WEED.containerRadius(count, radius)
WEED.mixTint(colorA, colorB, t)
WEED.normalizeAngle(angle)              // into [0, 2π]
WEED.dot2(ax, ay, bx, by)               // ax*bx + ay*by
WEED.randomUnitCS(out)                  // out.c, out.s = cos/sin of a random angle

// Sound (works from both main thread and workers): each sound is declared once in the scene's static audios
WEED.SoundManager.play('click');                            // not spatial
WEED.SoundManager.play('explosion', x, y);                  // its place in the world: pan and fade
WEED.SoundManager.stop('engine');                           // every voice of it
WEED.SoundManager.setMasterVolume(0.7);
WEED.SoundManager.setMuted(true);                           // until setMuted(false): the next scene stays muted
// Scene switches call SoundManager.reset() and keep the AudioContext alive.
// GameEngine.destroy() calls SoundManager.dispose() and closes audio fully.
```

### Camera reads and turning

The getters read the camera that is drawn: pre-render eases a follow once a drawn frame and publishes the view it drew, and the getters, the screen helpers and the engine's culls read that one, on every thread. A set (`setPosition`, `centerOn`, `setZoom`, the setters) is read back at once, before a frame draws it.

```javascript
const { Camera } = WEED;
Camera.zoom;                 // drawn zoom (the setter clamps to minZoom..maxZoom and keeps the view's centre)
Camera.targetZoom;           // zoom that follow / followEntity eases toward
Camera.x; Camera.y;          // top-left of the UNTURNED drawn view, world px
Camera.minX; Camera.maxX;    // edges of that unturned view
Camera.minY; Camera.maxY;
Camera.centerX; Camera.centerY; // view center; a turned view turns about this point
Camera.rotation;             // radians, 0 when never set
```

For what is on screen, the helpers: `Camera.worldToScreen(wx, wy, z?, out?)` (z: px of height above the floor point, drawn z × heightScaleY higher), `Camera.screenToWorld(sx, sy, out?)`, `Camera.isOnScreen(wx, wy, margin?)` and `Camera.getViewportBounds(out?)`. Without `out`, the position and bounds helpers return a shared scratch object, so read it before the next call.

`Camera.setAngle(radians)` sets `Camera.rotation` (`setRotation` and the `rotation` setter do the same). The view turns about the center of the canvas, not about `Camera.x`/`y`. A world point at offset `(dx, dy)` from the view center is drawn at `(c*dx - s*dy, s*dx + c*dy) * zoom` from the screen center, with `c = cos(angle)` and `s = sin(angle)`.

```javascript
Camera.setAngle(Math.PI / 6);
const w = Camera.screenToWorld(Mouse.canvasXAt(0), Mouse.canvasYAt(0)); // undoes the turn
const box = Camera.getViewportBounds(); // axis-aligned world box around the turned view
```

What a turned camera changes:
- `screenToWorld`, `worldToScreen` and `isOnScreen` account for the turn.
- `getViewportBounds()` returns the box around the turned view, so it is larger than the screen. Sprite culling tests the turned view itself; particle, decoration and glow culling still use this box.
- `Camera.minX`, `maxX`, `minY`, `maxY` stay the unturned view's edges. Use `getViewportBounds()` for the area on screen.
- The world-bounds clamp on the drawn camera is skipped while the angle is not 0, so a turned view can show past the world edge.
- A `setDeadzone` box is measured in the turned view.
- Spatial `SoundManager.play` pans and fades by screen position, so it follows the turn.

### Lights and shadows: what you want, what you write

Scene lighting is `config.lighting` (`enabled`, `baseAmbient`, `sun`, …), and what the camera is, `config.camera` (`pitch`, `floorScaleY`, `heightScaleY`); walls that stop lamps are `lighting.walls`, with any camera (below). Each light is an entity with `LightEmitter` in its `static components`; a light turns and moves with its entity. Each thing that casts a shadow lists `ShadowCaster`, and its setters say how it casts: its sprite (the default), its height map, a volume or a wall.

| You want | You write |
| --- | --- |
| A lamp | `this.lightEmitter.radius = 300` (px it reaches) and `color = 0xffcc88` |
| A dimmer or an overbright light | `brightness = 0.5` (default 1; it scales the colour and the halo, and under 1 lightens its layer shadows too) |
| A halo on the bulb | `glow = 0.6` (default 0: none), `glowOffsetY = -40` (40 px up the screen), `glowLayer = 'glows'` |
| A small halo on a lamp that lights a whole street | `glowRadius = 30` (px, the glow you see; default 0: about 0.14 of the light's radius) |
| Halos hidden by what stands in front of their lamp, and not darkened at night | the default, `lighting.lightGlow: 'sorted'` (each halo drawn right after its entity's sprite, unshaded); `'add'` draws them over everything |
| Two lights on one entity (a car's headlights, a police beacon) | a child entity with a `LightEmitter`: `CarLight.spawn({ parent: this, localX: 50, localY: 12 })` (`transform.parent`, above) |
| A lamp post's even pool | `elevation = 110` (the bulb's height above the floor: a wider, flatter pool, same reach) |
| The light ahead of the entity (headlights) | `offsetX = 60` (local px, turned with the entity) |
| A cone (headlights, a flashlight) | `coneAngle = Math.PI / 3` (the whole aperture; default 2π: round), `coneSoftness = 0.3`, `direction = 0` (radians from where the entity faces) |
| A flashlight that turns with the hero's flip | `followFlip = 1` (mirrors `offsetX` and `direction` with `flipX`) |
| A light that casts no shadow (cheaper) | `castShadows = false` |
| Shadows that stop short (cheaper) | `shadowRange = 400` (px; default 0: the radius) |
| A short burst (a shot, a spark) | `Flash.spawn({ x, y, radius, color, glow, lifespan, castShadows, elevation })` (needs `lighting.maxFlashes`; its shadows need an `elevation`, its source's height); one fired on every shot: `Flash.define(config)` once, `Flash.spawnPreset(preset, x, y)` per shot |
| A sprite that casts a shadow | `ShadowCaster` in its components: its silhouette, from the sun and the lamps (`setSprite()` says it again) |
| A longer or a shorter shadow | `this.shadowCaster.setSprite({ heightScale: 1.5 })` |
| Another silhouette than the sprite (a tree whose branches are decorations) | `this.shadowCaster.setSprite({ frame: 'treeSilhouette' })` |
| A box, a house or a car that casts its shadow | `this.shadowCaster.setBox(w, d, h)`, `addLevel(outline, bottom, top)` or `setHull(points)`, with `lighting.maxVolumes` |
| A wall that stops lamps and headlights (any camera) | `this.shadowCaster.setWall()` and a `Collider`, with `lighting: { enabled: true, walls: true }` |
| Walls lit along their rim instead of their own sprite lit whole | `lighting.wallDepth: 16` (px the light enters a wall; default 0) |
| A render with a height map cast pixel by pixel | `this.shadowCaster.setHeightMap()` |
| A round thing (a tree's crown, a lamp's head, an umbrella) that casts its round volume from any light, the disc under a tree at noon | `this.shadowCaster.setLathe()`; `setLathe({ alphaCut: true })` lets light through the crown's holes |
| An `.lpc` character lying on the floor (a death, a fall) casting a short shadow under it, not a standing one | the generator writes `tilt` on such frames (in `character-extended.json`'s `frames`): how far the pose has gone over away from the camera, in degrees, 90 lying flat, with no sign (a fall towards the camera is drawn behind its feet, as LPC's hurt is, so it goes over away too; a tilt outside 0 to 90 fails the load). A pixel drawn `up` px above the action's ground row stands `up × cos(tilt)` px above the floor, so the shadow shortens as the body goes over and, lying, hugs the body (a body has some thickness), sun and lamps, WebGL and WebGPU. A frame without it stands as drawn: upright on its feet, or, turned in the screen plane (a fall to the side: the frame's `turn`), on the action's ground row, where every frame rests. A file older than document version 4 is refused: export it again |
| An `.lpc` frame that must cast as drawn, not as the light's side (a body lying on the floor: its other directions lie another way) | the generator writes `"shadow": { "view": "fromCamera" }` on it (in `character-extended.json`'s `frames`), on frames gone over 45° or more (`tilt`) or turned 45° or more (`turn`); `{ "view": "fromLight" }` says the default, anything else fails the load. `shadowCaster.setSprite({ view })` overrides it for an entity |
| A character's (`.lpc`, Adobe Animate) shadow: what it takes | `clear()` (`sun.`, `lamps.`), `opacity`, `setSprite({ heightScale, view })`, `baseRadius` and `footLength`; `setHeightMap()`, `setLathe()`, `setSprite({ frame })`, `orient: 'fixed'` and `anchorX` / `anchorY` without a frame throw ("A character of layers", in "How each asset casts") |
| No shadow | `this.shadowCaster.clear()` |
| Particles or liquid that light the floor | `lightRadius` on an emit (`lighting.particleLights: true`, [PARTICLE_LIGHTS.md](./PARTICLE_LIGHTS.md)), or on `LiquidFun.emit` |
| Shadows that fall on sprites and leave the other lights lit | `lighting.shadows: true` (the sun's and the lamps' shadow maps, below), a lamp's `elevation` above 0 |
| A sprite lit as the surface it shows | `heightMap` / `normalMap` on its sheet, or `reliefMap` (a bump map from a 2D tool) |
| A floor in relief under the lamps (cobbles, kerbs, tiles) | `normalMap` or `heightMap` on its `assets.tilemaps` entry, or on a `LAYER_KIND.TILING` or `LAYER_KIND.STATIC` layer beside its `texture`, or `shader.normalFragment` on a shader floor (no switch) |
| A sheet drawn for another camera than the scene's | `artCamera: { floorScaleY, heightScaleY }` on its sheet (or in its json's `meta`) |
| An isometric building or crate that casts and takes light as the solid it shows, no numbers typed | `isometricPrism: true` on its sheet (Sprites lit as surfaces, below) |
| Walls and roofs that light as the faces of a volume | decorations with `faceNormalX`, `faceNormalY`, `faceNormalZ` and `faceHeight` (no switch) |
| More or less of the sun on every surface alike (sky light) | `lighting.sun.skyLight` (0 to 1, default 0.4), or `Sun.skyLight` |
| A fence's or a wall's shadow along it | `this.shadowCaster.setSprite({ orient: 'fixed' })` |
| The sun's shadow only, none from the lamps | `this.shadowCaster.lamps.clear()` |
| A paler shadow (a thin tree, a net), a wall that lets light through | `this.shadowCaster.opacity = 0.5` |
| A base of another size than the one measured | `this.shadowCaster.baseRadius = 6` (px) |
| A character's shadow that starts under both boots (its feet's bottom rows lie on the floor) | `this.shadowCaster.footLength = 3` (px of its frames, 0 to 15) |
| What a thing casts | `this.shadowCaster.type`: `'sprite'`, `'heightMap'`, `'box'`, `'hull'`, `'wall'` or `'none'` |
| A fire or a lit window that keeps its colour at night | `unshaded: true` on its sheet |
| One sprite unshaded, the rest of its sheet not (a lit torch, a hot coal) | `this.spriteRenderer.unshaded = true`; in a scene without a sheet with maps, an unshaded sheet or a shadow map, also `lighting.unshaded: true` |
| A sprite lit as drawn, its normal map ignored, or its normals from its height alone | `this.spriteRenderer.normals = 'flat'` or `'height'` (`'auto'` by default: the map, else the height, else flat) |
| Sprites' normals to shade more or less under the sun, or under the lamps | `lighting: { normalShading: { sun: { strength: 0.8, subtract: 0.2 }, lamps: { strength: 1, subtract: 0 } } }` (each `subtract` 0 to 1, each `strength` 0 to 100; by default the sun's is strength 1 with 0.5 subtracted and the lamps' strength 1 with nothing subtracted: by day only what turns well away from the sun darkens a little, under a lamp the relief shows whole) |
| A sprite without a height map lit as a card standing on its foot, or as part of the floor | `this.spriteRenderer.surface = 'standing'` (entities) or `'floor'` (a rug, a decal) |
| A person in front of or behind each part of a table, or of a wall | pixel depth: on by itself with an oblique camera and height maps, faces or walls (`renderer.pixelDepth`) |

The Headlights demo (`demos/headlightsScene/`) puts most of this table on one street at night, with walls (`lighting.walls`): cone headlights on carScene's cars, round lamps, houses with a volume for the sun and a wall for the beams, and a key for each field. The light bench (`demos/lightBenchScene/`) does the same for the 3D light mode: a farm of props rendered from 32 directions, cars, trees, a person you walk with WASD and lamps, each piece on a key to compare.

A light's falloff is `I / (I + d²)` with `I = (radius / 10)²`, on the floor, times `(1 - (d / radius)⁴)²`: full at its centre, nothing at its radius and past it, where it is culled; its shadows fade out with it. Every camera has the same light pass, and two things stop a lamp in it: the shadows of `ShadowCaster`s, drawn into a shadow map each for the `lighting.maxShadowCastingLights` lights nearest the camera (a light at elevation 0 casts none), and, in a scene with `lighting.walls: true`, the walls (`shadowCaster.setWall()`), which cut each light that casts shadows at their outline ("A wall", below).

```javascript
class StreetLamp extends GameObject {
  static components = [SpriteRenderer, LightEmitter];

  onSpawned() {
    this.setSprite('lamp');
    const light = this.lightEmitter;
    light.radius = 900;
    light.color = 0xffd9a0;
    light.elevation = 110;     // the bulb's height: an even pool under it
    light.glow = 0.5;
    light.glowOffsetY = -110;  // the halo on the bulb
    light.glowRadius = 24;     // a glow 24 px round the bulb (left at 0, about 0.14 of the 900 px radius: 122 px)
    light.shadowRange = 500;   // its layer shadows stop at 500 px
  }
}
```

With shadows or walls on, the light's CPU work runs in a worker of its own (`lightingWorker`, [WORKERS_ARCHITECTURE.md](./WORKERS_ARCHITECTURE.md)). It runs a frame or two behind the sprites, and nothing waits for it. What that shows:
- A moving caster's shadow trails it by two frames: about 20 px under a runner or a car at 600 px/s.
- A lamp that moves lights from where it is now. The casters it picked to cast are one or two frames old, so a caster that just came into its reach casts a frame or two late.
- A wall's shadow is cast from where its lamp was one or two frames before.
- With `lighting.walls`, a new lamp (a flash) shows a frame or two late, until the worker has swept its walls; without walls it shows at once.
- A camera cut shows the old view's shadows for two frames.
- At `lighting.updateInterval` N, the oldest a shadow gets is N + 1 frames.

### The camera, and light pools on the floor: `config.camera` and `elevation`

A light reaches `LightEmitter.radius` px. Its falloff is `I / (I + d²)` with `I = (radius / 10)²` and `d` measured in world px, times `(1 - (d / radius)⁴)²`: full at the centre, nearly unchanged halfway, nothing at the radius and past it. Two knobs make that `d` a distance on the floor of a top-down or isometric game.

`config.camera` says what the camera is, once for the scene:

| Key | What it is | Default |
| --- | --- | --- |
| `pitch` | radians from the horizon: `Math.PI / 2` straight down, `0` from the side | unset |
| `floorScaleY` | how much the floor is foreshortened vertically on screen | `sin(pitch)` (`1` at pitch 0), or `1` without a pitch |
| `heightScaleY` | screen px that a px of height rises (faces, height maps, the shadow maps, pixel depth) | `cos(pitch)` (`0` at pitch 0), or `1` without a pitch |

`floorScaleY` and `heightScaleY` are keys of their own because pictures do not always follow the trigonometry: LPC characters and carScene's cars are drawn with a floor of `0.736` and heights of `0.752`. Write `pitch` alone when your pictures follow it, the two scales when they do not. A sheet drawn for another camera than the scene's says so with its `artCamera` (Sprites lit as surfaces, below), and its heights are scaled to the scene's camera when it loads.

Pitch `Math.PI / 2` (straight down) and pitch 0 (from the side) are the two flat views. In both, the plane that faces the camera is the floor the lights pool on (the ground seen from above, the backdrop seen from the side), drawn as it is (`floorScaleY` 1), and height points at the camera (`heightScaleY` 0). A sprite without a height map lies in that plane: there are no standing cards in a flat view, since a card stands only where the camera shows height. A top-down game writes `camera: { pitch: Math.PI / 2 }`, a side view `camera: { pitch: 0 }`. The pitch decides nothing else about the light: walls are `lighting.walls` with any camera, and the maps, `unshaded`, the shadow maps and particle lights work in a flat view as in any other.

A circle on the floor is drawn `floorScaleY` times as tall as it is wide, so a light reaches `R` across and `R * floorScaleY` up and down: an ellipse.

| View | `floorScaleY` |
| --- | --- |
| Straight down (zenithal) | `1` (round pools) |
| From the side (`pitch: 0`), pools on the backdrop | `1` |
| 3/4 top-down (people and walls drawn from the front) | about `0.7` |
| 2:1 isometric / dimetric | `0.5` |

It is read when the scene loads. Values are clamped to `[0.05, 1]`; anything that is not a positive number gives `1`. It applies to every light that draws a pool: point and cone lights, LiquidFun and particle lights, and the fade and reach of point-light shadows. The reach `R` (the radius) and every cull built on it do not change (the ellipse fits inside the circle). Glow sprites stay round: they are the bulb, not the floor.

`LightEmitter.elevation` (default `0`, world px) is how high the source sits above the floor. The falloff becomes `I / (I + h² + d²)`: the pool keeps its centre and its reach, but it is flatter, like a lamp post rather than a torch on the ground. A floor light is at full strength at its foot; a raised one peaks at `I / (I + h²)` (a radius of 20h gives 0.8), so raise the radius when the foot gets too dim. Where things go:

- `offsetX` / `offsetY` move the whole light, pool included (local px, turned by the entity).
- `glowOffsetY` moves only the halo on the screen (negative is up: put it on the bulb), and `glowRadius` sizes it: the radius of the glow you see, in px (a compact glow that falls to under 1 % there, so its quad is no bigger than it). 0, the default, sizes it from the light, about 0.14 of its radius (the same compact glow), a big soft flash for a spark; give a lamp that lights a whole street a small one.
- `elevation` lifts the source without moving anything.

```javascript
// Scene config: a 3/4 top-down view.
static config = { camera: { floorScaleY: 0.7 }, lighting: { enabled: true } };

// A street lamp whose bulb is 110 px above its foot.
this.lightEmitter.radius = 1732;         // I = 30000: peaks at 30000 / (30000 + 110²) ≈ 0.71 at the foot
this.lightEmitter.elevation = 110;       // the pool lit from up there
this.lightEmitter.glow = 0.6;            // a halo on the bulb...
this.lightEmitter.glowOffsetY = -110;    // ...110 px up the screen
```

Costs: `floorScaleY` is one multiply per pixel in the lighting pass (none per light) and smaller quads for splats. `elevation` is folded into the intensity and colour each light is uploaded with, so the shaders do no extra work. Both are worth knowing about for upright sprites: the lighting pass treats every pixel as floor, so the top of a tall sprite north of a light is lit as the floor further north. A smaller `floorScaleY` makes that gradient steeper; an `elevation` flattens it.

### Sprites lit and shadowed in 3D: the 3D light mode

With an oblique camera, sheets that bring a height map, and the two shadow maps, sprites are lit and shadowed as the 3D objects they show: the sun's shadow of a tree climbs a car's roof, a lamp lights the side of a barrel that faces it and still lights the ground inside the sun's shadow, a person walking around a table turned 45° is in front of or behind each part of it, and a fire keeps its colour at night. The entities are the same; the scene's config and the assets' data turn each piece on.

| Piece | What turns it on |
| --- | --- |
| The camera | `config.camera.pitch` (or `floorScaleY` and `heightScaleY`), above |
| Sprites lit as the surfaces they show | `heightMap` / `normalMap` / `reliefMap` on a sheet |
| Walls and roofs lit as the faces of a volume | decorations with a face's normal (`faceNormalX`…): no switch |
| The sun's shadows on everything that has height | `lighting.shadows: true` |
| Each lamp's own shadows | the same, and the lamp's `elevation` |
| A surface's self-shadow | `lighting.selfShadow: true` |
| Depth that corrects the painter | on by itself with an oblique camera and maps, faces or walls (`renderer.pixelDepth`) |
| Sprites no light touches | `unshaded: true` on a sheet, or `spriteRenderer.unshaded` on one sprite (without a sheet with maps, an unshaded sheet or a shadow map, with `lighting.unshaded: true`) |
| Normals and height per sprite | `spriteRenderer.normals` and `spriteRenderer.surface` |
| How each thing casts | its sheet's data; `ShadowCaster`'s setters change it |

A thing never takes its own shadow from a map: each map keeps which entity cast each of its texels, so a house is not darkened by its own box, while a tree's shadow still climbs it. A sprite without a height map is a card standing on its foot (`surface`), so another thing's shadow covers it only as high as it reaches; in a flat view it lies on the floor (above). Every layer of a character of layers (`.lpc`, Adobe Animate) stands on the character's feet, as its shadow does: a head is as high as it is drawn above them, so the shadow of a person in front of a lamp covers the legs of the one behind before it reaches the head, and a body lying on the floor (a frame's `tilt`) lies there for the light too.

A whole scene (the light bench, `demos/lightBenchScene/`, is the same farm with its assets):

```javascript
// No import: the page imported the engine, which defines WEED here and in every worker.
const { Scene, GameObject, SpriteRenderer, DirectionalSprite, ShadowCaster, LightEmitter } = WEED;

// A barn rendered from 32 directions, with its height and normal maps: it casts its solid.
class Barn extends GameObject {
  static components = [DirectionalSprite, ShadowCaster];
  onSpawned({ facing = 0 } = {}) {
    this.setSpritesheet('barn');
    this.directionalSprite.facing = facing; // the view it shows
    this.setAnimation('stand');
  }
}

// A fence: one picture. Its shadow is a card laid along it, whatever the light.
class Fence extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];
  onSpawned() {
    this.setSpritesheet('fence');
    this.setAnimation('stand');
    this.shadowCaster.setSprite({ orient: 'fixed' });
  }
}

// An LPC person drawn from four sides (walk_up, walk_left, …): each light casts the side it sees.
class Person extends GameObject {
  static components = [DirectionalSprite, ShadowCaster];
  onSpawned() {
    this.setSpritesheet('civil7');
    this.directionalSprite.facing = Math.PI / 2; // towards the camera
    this.setAnimation('idle');
  }
}

// A lamp post with its bulb 90 px up. The post casts shadows for the sun and the other lamps, not for its own.
class LampPost extends GameObject {
  static components = [SpriteRenderer, LightEmitter, ShadowCaster];
  onSpawned() {
    this.setSprite('lamppost');
    Object.assign(this.lightEmitter, { radius: 330, color: 0xffcf8a, elevation: 90, glow: 0.5, glowOffsetY: -90 });
  }
}

// A fire: its sheet is unshaded, so it keeps its colour at night. Its light on the ground is a LightEmitter.
class Fire extends GameObject {
  static components = [SpriteRenderer, LightEmitter];
  onSpawned() {
    this.setSpritesheet('fire');
    this.setAnimation('burn');
    Object.assign(this.lightEmitter, { radius: 220, color: 0xff9944, elevation: 12, castShadows: false });
  }
}

export class FarmScene extends Scene {
  static config = {
    worldWidth: 1500,
    worldHeight: 960,
    renderer: { ySort: true },
    camera: { pitch: 0.82 }, // radians: about 47° above the floor
    lighting: {
      enabled: true,
      baseAmbient: 0.12,
      resolution: 1, // the light pass and the shadows at the canvas's size: sharp edges
      shadowResolution: 1,
      shadows: true,
      selfShadow: true,
      sun: { enabled: true, angle: 3.75, elevation: Math.PI / 4, intensity: 1, startHour: 16, shadowAlpha: 0.7 }, // radians
    },
  };

  static assets = {
    spritesheets: {
      barn: {
        json: 'barn.json', png: 'barn.png', heightMap: 'barn_h.png', normalMap: 'barn_n.png',
        directions: { stand: { count: 32, anims: 'barn_{i}' } },
      },
      fence: { json: 'fence.json', png: 'fence.png' },
      civil7: { json: 'civil7.json', png: 'civil7.png', heightMap: 'civil7_h.png' },
      fire: { json: 'fire.json', png: 'fire.png', unshaded: true },
    },
    textures: { lamppost: 'lamppost.png' },
  };

  static entities = [[Barn, 2], [Fence, 8], [Person, 4], [LampPost, 4], [Fire, 2]];

  createNewGame() {
    Barn.spawn({ x: 330, y: 360, facing: 0.6 });
    Fence.spawn({ x: 560, y: 520 });
    Person.spawn({ x: 700, y: 620 });
    LampPost.spawn({ x: 640, y: 470 });
    Fire.spawn({ x: 900, y: 600 });
  }
}
```

The sections below take each piece in turn. They work in a scene with walls (`lighting.walls`) as in any other, and in a flat view too, where pixel depth stays off unless `renderer.pixelDepth: true` asks for it.

### Surfaces: faces, maps and cards

In an oblique view the light pass meets three kinds of surface. Each says where its pixels are in 3D and which way they look, and the light, the shadow maps and pixel depth all read that:

| Surface | What it is | Where its pixels are | Which way they look |
| --- | --- | --- | --- |
| A face | a decoration with `faceNormalX`, `faceNormalY`, `faceNormalZ` and `faceHeight`: a flat piece of a volume (a wall, a roof) | on its plane | its normal |
| A sprite with maps | a sprite whose sheet brings a `heightMap`, a `normalMap` or a `reliefMap` | at each pixel's height (`heightMap`); without one, as a card | its maps' normals, else the heights' |
| A card | any other sprite | standing on its foot (`spriteRenderer.surface = 'standing'`, the default) or lying on the floor (`'floor'`) | flat: lit as drawn |

Faces and maps need no switch: the scene's first face, or a sheet with maps, turns the G-buffer (the pass that keeps every pixel's surface) on by itself, as a shadow map and `lighting.walls` do, and a scene with none of them pays nothing for it.

The words this guide uses for light on surfaces:

| Word | Meaning |
| --- | --- |
| shadow | what a thing blocks of a light, landing on something else: a card, a height map's solid, a volume (a cast shadow) |
| self-shadow | a shadow a thing casts on itself, such as a lid's edge over its front (`lighting.selfShadow`); still a shadow |
| shading | a surface turned away from a light is darker, by its normal; nothing stands in the way |
| unshaded | no light touches it: no shading, no shadows, no night (`unshaded`, below) |
| `heightMap` | how high above the floor what each pixel shows is: a person's head at 60 px |
| `reliefMap` | how far the shape bulges, not how high it is: it only gives normals (a bump map) |

### Sprites lit as surfaces: `heightMap`, `normalMap` and `reliefMap`

A spritesheet can bring twins of itself, same frames in the same places: how high each pixel is above the floor, and which way it looks. With lighting on, its sprites are then lit as those surfaces: the side of a barrel away from a lamp stays dark, and a crate's lid and its front take different light. Whether the sun shades them by the hour too is `lighting.normalShading` (below).

```javascript
static config = {
  camera: { pitch: Math.PI / 4 },     // the scene's camera, radians (or floorScaleY / heightScaleY)
  lighting: { enabled: true },
};
static assets = {
  spritesheets: {
    props: {
      json: 'props.json', png: 'props.png',
      heightMap: 'props_h.png',         // R·256 + G in 1/64 px above the floor; or { png: 'props_h.png', maxHeight: 120 }
      normalMap: 'props_n.png',         // optional: RGB in the camera's space, x right, y up (green up), z out of the screen
    },
    crates: {
      json: 'crates.json', png: 'crates.png',
      reliefMap: { png: 'crates_bump.png', strength: 6 }, // a bump map: white bulges 6 px; it gives the normals only
    },
    cars: {
      json: 'cars.json', png: 'cars.png', heightMap: 'cars_h.png',
      artCamera: { floorScaleY: 0.736, heightScaleY: 0.752 }, // the camera its pictures and maps were drawn for
    },
  },
};
```

- `heightMap` is WeedJS's 16 bits, R·256 + G in 1/64 px (what `npm run maps` writes), or an 8-bit greyscale picture with `{ png, maxHeight }`, `maxHeight` the px that white stands for (black is the floor) (a 16-bit greyscale PNG loses its low byte in the browser).
- `normalMap` is standard RGB in OpenGL's convention, green up; a DirectX map (green down) is not supported, so flip its green channel first. The normals mirror and turn with the sprite (`flipX`, `flipY`, its rotation).
- `reliefMap` is a greyscale picture of how far the shape bulges, not how high it is above the floor: what many 2D tools give as a bump or depth map. White bulges `strength` px (default 8). It gives the normals only; a `normalMap`'s win over it.
- Without `normalMap` or `reliefMap` the normals come from the heights (a Sobel gradient): good for relief, rougher on outlines.
- Without `heightMap` (a `normalMap` or a `reliefMap` alone) the pixels stand where `spriteRenderer.surface` puts them: a card standing on its foot, or the floor for a rug or a decal.
- How much the normals shade is yours to say, for the sun and for the lamps apart: `config.lighting.normalShading: { sun: { strength, subtract }, lamps: { strength, subtract } }`, each `subtract` from 0 to 1 and each `strength` from 0 to 100. A light's shading on a pixel is what its normal takes from that light: 0 where the pixel is lit as it is drawn, 1 where it gets nothing. `subtract` comes off the shading first, and what falls under 0 stays 0: a face shaded less than that is lit as drawn, so only the faces that turn away from the light darken. `strength` then multiplies what is left: 0 lights the sprite as it is drawn (at its place in 3D), 1 with nothing subtracted lights it by its normals. Over 1 it darkens what is left faster, up to the whole shading and never past it: `sun: { strength: 6, subtract: 0.5 }` leaves nearly every face as drawn and shades the few turned well away from the sun as much as their normals say. The sun's shading runs from 0 to `1 - sun.skyLight` (0.6 by default), so a `subtract` over that leaves nothing; a lamp's runs from 0 to 1. The default, `{ sun: { strength: 1, subtract: 0.5 }, lamps: { strength: 1, subtract: 0 } }`, shades by day only the faces turned well away from the sun, by a tenth of the sun's light at most (a picture already carries its painted light), and shows the relief whole under a lamp; `sun: { strength: 0.8, subtract: 0.2 }` shades more of each sprite, and `sun: { strength: 0 }` leaves it as drawn. Faces do not read it: a face is always lit by its normal.
- `artCamera` is the camera the pictures and maps were drawn for, `{ floorScaleY, heightScaleY }` (or `"artCamera"` in the json's `meta`; the assets entry wins). Its heights are scaled when the sheet loads, by its `heightScaleY` over the scene's, so a pixel rises on the scene's screen as much as in the picture: a sheet drawn for 0.752 in a scene of 0.866 gets its heights times 0.868. The card a render casts (a car, a cow) is worked out on the floor its picture was drawn on, its `floorScaleY`, and not on the scene's: a car drawn for 0.736 in a scene of 0.5 stands on its own wheels. Without it, the sheet is taken as drawn for the scene's camera. `SpriteSheetRegistry.artCameraOf(sheet)` reads it on any worker.
- The normals are turned from the camera's space into the floor's with `config.camera`, whatever the `artCamera`.
- `isometricPrism: true` on a sheet whose frames are drawn in the camera's projection (or its `artCamera`'s) and each show a prism, a building or a crate: when the atlas loads, each frame's footprint and height are read from its picture (its bottom contour is the front of the footprint, out to the corners where the floor ends; the corner columns give the walls' height; the back edge is the front turned about the plan's centre), and its height and normal maps are made from them, so it casts its solid and takes light as one, as a render with maps does, with no numbers typed by hand. An eave, a cornice or an awning that juts out past the walls is drawn and lit but not read as a wall, and a ridge or a chimney does not stretch the plan. A pitched roof is cut flat at the eaves, and an L-shaped plan keeps the wing its front edge draws: `setBox`, `addLevel` or `setHull` stay the exact tools. A frame seen front-on (a wall within 3° of facing the camera) gets no prism, and the sheet warns once naming it: its outline cannot tell the wall's height from the roof's depth, so draw it turned 4° or more, or give its entity a volume by hand. It needs a camera that shows height (`config.camera`, or the sheet's `artCamera`), and it reads the pictures with that camera: when their front corners, taken to be square, say they were drawn for another one (their two floor edges' slopes give its `floorScaleY`, more than 15 % off), the sheet warns once with the number read, so a 2:1 picture in a scene of another camera with no `artCamera` is caught at load. A round plan, or one whose front corner is not square, can read wrong: it is a check, never a camera the engine takes; a sheet that brings maps of its own keeps them, and the option warns. The debug UI's 3D world shows each inferred footprint in its Solids layer. A picture does not show its back, so the inference guesses it (the front turned half a turn): a footprint written in the sheet's json wins over the inferred one, in the frame's entry (`"frames": { "house": { "frame": {…}, "pivot": {…}, "footprint": [[x, y], …] } }`) or in `meta.footprints` by the frame's place. It is read as the inferred one is: floor px around the frame's `pivot` (else its bottom middle), y towards the camera, on the floor of the sheet's `artCamera` (else the scene's), up to 16 vertices. The light's columns and `collider.fitToFootprint()` take it; the height and the maps stay the inferred ones. `collider.fitToFootprint()` makes a collider of it (Sprite size, above).
- The maps are packed into a second page, the twin page, that holds only the frames with maps (one more texture on the GPU): each frame has its own window in it, and sheets that name the same map files share one. The outline pixels a height map mixes with the background are raised to the surface they border. Its format follows the maps the sheets bring, by itself: 2 bytes a texel where every sheet with maps brings a `normalMap` alone, with the same picture, and 4 (a height and a normal a texel) otherwise.
- They go through the G-buffer pass, which a sheet with maps turns on. A prebaked `assets.bigAtlas` carries them (a bake writes `bigAtlas_maps.png` beside it, and `bigAtlas.bin` names it).

### A floor in relief: `normalMap` and `heightMap` on a tilemap, a tiling or a static layer, a shader floor's `normalFragment`

Without maps the floor is lit flat: a lamp's pool is a smooth circle over cobbles, tiles and kerbs alike. A floor layer that brings maps is lit as the surface they say, by the lamps and by the sun: each cobble catches the lamp on its near side, a kerb's edge facing away from the lamp darkens, grass and sand get a grain. There is no switch: the relief is on when a floor brings maps.

A tilemap brings them on its `assets.tilemaps` entry, as twins of its tileset (same size, the tiles in the same places):

```javascript
static config = {
  lighting: { enabled: true },
  layers: {
    ground: { kind: LAYER_KIND.TILEMAP, tilemap: 'town', zIndex: 0.5 },
  },
};
static assets = {
  tilemaps: {
    town: {
      json: '/maps/town.json',
      png: '/maps/town_tiles.png',
      heightMap: { png: '/maps/town_tiles_height.png', maxHeight: 4 }, // greyscale: white is 4 px above the floor
      // or normalMap: '/maps/town_tiles_n.png',                  // RGB normals, x right, y up (green up), z out
    },
  },
};
```

- `heightMap` is WeedJS's 16 bits (R·256 + G in 1/64 px, as a sheet's) or `{ png, maxHeight }`, a greyscale picture whose white is `maxHeight` px. Its normals are a Sobel of the heights inside each tile: a tile's relief never leans on the tile drawn next to it in the tileset. `normalMap` is standard RGB, green up, as a sheet's. With both, the `normalMap` gives the normals.
- A tile turns its normals with it (Tiled's H, V and D flips). Where layers stack, the topmost opaque tile's relief shows; a see-through overlay (dust, cracks drawn half transparent) leaves the relief under it.
- A map of another size than its tileset is an error at load; a map that does not load drops the tilemap with a console error, as a broken tileset does.
- Any URL loads, a `blob:` one too: a page can make a height map (from the tileset's own pixels, say) and name it as `heightMap: { png: URL.createObjectURL(blob), maxHeight: 4 }`. The scene copies its `static assets` when it is made, so the URL has to be there first (a top-level `await` in the scene's module; the engine's workers import that module too, where there is no `document`).

A tiling or a static layer brings them beside its `texture` (an `assets.textures` entry), with the same keys and forms, as twins of its picture:

```javascript
static config = {
  lighting: { enabled: true },
  layers: {
    // A picture that repeats over the world: its relief repeats with it, at its tileScale and parallax.
    pavement: {
      kind: LAYER_KIND.TILING,
      texture: 'slabs',
      heightMap: { png: '/img/slabs_height.png', maxHeight: 3 }, // or normalMap: '/img/slabs_n.png'
      zIndex: 0.3,
    },
    // One big picture as the floor, drawn at its own size from the world's corner.
    plaza: { kind: LAYER_KIND.STATIC, texture: 'plaza', normalMap: '/img/plaza_n.png', zIndex: 0.35 },
  },
};
static assets = {
  textures: { slabs: '/img/slabs.png', plaza: '/img/plaza.png' },
};
```

- A tiling picture's heights are read round its edges as it repeats, so a joint that crosses an edge shows no seam; a static picture's stop at its edges. Its transparent pixels give no relief.
- The maps are loaded once, for the picture the config names, and the relief shows while the layer shows that picture: after `setTiling` or `setStatic` with another texture the layer is lit flat. The normals are the picture's own: a `tileScale` does not steepen or flatten them.
- A map of another size than its picture, or maps on another kind of layer, is an error at load; a map that does not load leaves the layer out with a console error.

A shader floor (a `worldRect` layer, its `fragment` painting the floor) brings its relief as a second fragment, `normalFragment`, in the same forms as `fragment` (an asset name, or `{ webgl, webgpu }` paths). It runs over the same quad with the same uniforms and pictures, and writes the floor's normal at each pixel as `n · 0.5 + 0.5` in the picture's space (x right, y up the screen, z out of the floor), alpha under 0.5 where it has none:

```javascript
layers: {
  floor: {
    zIndex: 0.5,
    shader: {
      fragment: { webgl: '/shaders/floor.frag', webgpu: '/shaders/floor.wgsl' },
      normalFragment: { webgl: '/shaders/floorNormal.frag', webgpu: '/shaders/floorNormal.wgsl' },
      worldRect: { width: WORLD_W, height: WORLD_H },
      textures: [{ name: 'cells', format: 'rgba8unorm', size: { width: CELLS_W, height: CELLS_H } }], // both read them
    },
  },
},
```

The GLSL one has one `main()` and one `out vec4`; the WGSL one one `@fragment fn mainFrag(in: VertexOut) -> @location(0) vec4<f32>`, as the `fragment`. A `normalFragment` without `worldRect` is an error at load.

The Floor Relief demo (`demos/floorReliefScene/`, `/demos/?scene=floorRelief`) shows every way under a flashlight you move with the mouse (a cone light with `tilt`), with the tools that drew its pictures and maps. Three floors side by side: a street whose `cobblesNormal.frag` and `.wgsl` find the same cobbles as its colour shader and write each stone's dome; a terrace of clay pavers, one tilemap whose relief M switches between a `normalMap` drawn with the tileset, a `heightMap` the engine derives the normals from, heights the page makes from the tileset's pixels as the scene loads (a `blob:` URL, `browserHeights.js`), and none; and a garden whose tileset comes with a `heightMap`. F puts one floor over the world instead: a sidewalk, a tiling picture of nine-pane slabs with a `heightMap`, or a plaza, one picture the world's size with a `normalMap`. There is no switch to turn the relief off, so its R key compares by showing, in each floor's place, a twin without maps (the same tilemap or picture) and by setting a uniform its `normalFragment` reads to write no normal.

How it is drawn and what it costs:

- The floor layers with maps draw their normals into a target of their own, the size of the light's G-buffer (the face map: `lighting.resolution` of the canvas), right after it, and only when what they show changes (the camera, the size, the layers shown, a layer's uniforms, pictures or tiles; every frame for a `normalFragment` that reads the time). Bringing maps turns the G-buffer pass on, as a sheet with maps does.
- It costs GPU time only. The light pass reads one more picture and tilts each light by it: about 0.1 ms more at 960 by 540 in the Floor Relief demo (from about 0.25 ms), on a GTX 1650 and on a Radeon iGPU, WebGL and WebGPU alike. The normals' pass costs what its shaders cost at the face map's size each time it redraws, so only while the view changes: a tilemap's is a texture read per pixel, a `normalFragment` decides every pixel as its colour shader does; the demo's view of its three floors takes 0.2 to 0.4 ms (0.19 and 0.33 ms on a GTX 1650, WebGPU and WebGL; 0.40 and 0.33 ms on a Radeon iGPU). A tiling or static layer's is one texture read per pixel of its rectangle: 0.05 to 0.12 ms for the demo's sidewalk and plaza, on both GPUs and backends.
- The relief shows where a light texel covers 2 world px or less, and fades out by 4 (a texel is 1 / (zoom · `lighting.resolution`) world px): at `lighting.resolution: 0.5` from zoom 1 up, at 0.25 from zoom 2. Faded out, the target is not drawn.
- Only floor layers under the entities give relief; one above them warns once and is left out. What is lit as the floor but stands on it (a sprite lying on the floor, a decoration at its foot) keeps the flat floor's light: the relief does not show through it. The floor stays at height 0: the relief tilts the light, it casts no shadow of its own.

### The sun's shadows

With `lighting.shadows` the sun draws its casters into a shadow map, and the light pass looks each pixel up in it:

- the sun's shadow takes out the sun alone: a lamp still lights the ground inside it;
- it falls on what has height where that is: the shadow of a pillar climbs a crate's front and stops at its lid, if the crate is a face or has a height map;
- it takes out `Sun.shadowAlpha` (0 to 1) of the sun's light, the same share at every hour and for a long shadow as for a short one; the light bench uses `shadowAlpha: 0.7`;
- its length follows the sun's elevation, 1 / tan of it in heights of what casts it (`Sun.shadowLengthRatio` reads it); `lighting.sun.shadowMaxLengthRatio` (default 2) is the longest a shadow gets, in heights of what casts it (2: twice as long as it is tall). A sun overhead at noon casts no shadow past its caster's foot: `lighting.sun.maxElevation` below π/2 keeps one (1.22, about 70°: about a third of the height);
- it costs one map a frame whatever the number of casters, at `lighting.shadowResolution` of the canvas.

```javascript
static config = {
  camera: { pitch: Math.PI / 4 },
  lighting: {
    enabled: true,
    shadows: true,
    sun: { enabled: true, shadowAlpha: 0.7 },
  },
};
```

A picture of one view casts a card: the picture standing on its base, facing the sun, cut out by its alpha. The base is measured from the frame when the atlas is packed, a sheet's frame or a loose texture alike: the lowest opaque row (the feet, the foot of a trunk), or, for a render that casts its card, its contact nearest the light (the wheels, the legs). The card stands on that base's edge towards each light, so the whole base lies in its own shadow. That holds at the default anchor (`anchorY` 1, the picture's bottom). A sprite set on another anchor (`setAnchor(0.5, 0.9)`, a lamp post standing on the middle of its octagonal foot) stands its card there instead: the base's centre is the anchor, the entity's x, y, as for its collider and its light. The whole picture still casts, its heights counted from its lowest opaque row: what is drawn below the anchor is the base's near side (the post's pedestal), which stands and casts its full width. The card falls along the sun's ray with the sun's real elevation, no longer than `shadowMaxLengthRatio` times its height. A render with a height map casts its solid: each pixel where it is in 3D, so a barn's shadow is the barn's, not its picture's. A `DirectionalSprite` casts the frame the sun sees: a person walking towards the camera with the sun to its side casts the shadow of its profile (`shadowCaster.setSprite({ view: 'fromCamera' })` casts the frame drawn instead). A solid keeps the view the camera sees, since it is already the object in 3D. What casts which, and how to change it, is the next section.

A ShadowCaster's volume (`setBox`, `addLevel`, `setHull`) casts into the map.

### How each asset casts, and how an entity changes it: `ShadowCaster`

Without a line of code, each light casts a ShadowCaster's sheet its own way:

| The asset | The sun | The lamps |
| --- | --- | --- |
| A picture of one view, or a sheet without a height map (people, trees, posts) | its card | its card |
| A render with a height map, drawn from 8 directions or more (cars, furniture, a barn) | its solid | its solid |
| The same with `"shadowCast": { "sun": "sprite" }` in its json's `meta` (a car, a cow) | its card | its solid |

Under a lamp a card stands almost edge-on, which is why a render keeps its solid for the lamps. The light bench's converter writes the same choice as `"light3d": { "cast": { "sun": "sprite" } }`, which is read too.

An entity says otherwise with its `ShadowCaster`. A setter on the component is for every light, one on `sun` or `lamps` for that kind alone, and the last setter wins:

```javascript
class Car extends GameObject {
  static components = [DirectionalSprite, ShadowCaster];
  onSpawned() {
    this.setSpritesheet('hatch');
    this.directionalSprite.facingFrom = 'rotation';
    this.setAnimation('drive');
    this.shadowCaster.sun.setSprite();      // the sun: its card, the view the sun sees
    this.shadowCaster.lamps.setHeightMap(); // the lamps: its solid
  }
}

class Hedge extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];
  onSpawned() {
    this.setSprite('hedge');
    this.shadowCaster.setSprite({ orient: 'fixed' }); // a card laid along the hedge, for every light
    this.shadowCaster.lamps.clear();                  // and none from the lamps
    this.shadowCaster.opacity = 0.6;                  // it takes out 60 % of the light
  }
}
```

- `setSprite(options)` casts its card, `setHeightMap()` its solid (it needs the sheet's `heightMap`), `setLathe(options)` its lathe (below), `clear()` nothing. The same four are on `shadowCaster.sun` and `shadowCaster.lamps`, with `sun.setBox` (a volume for the sun alone) and `lamps.setWall` (a wall for the lamps alone), below.
- `setSprite`'s options shape the card, for every light that casts it: `heightScale` its height, times (1 by default, 0 casts none); `frame` another frame of the atlas as the silhouette, with `scaleX` / `scaleY` its scale and `anchorX` / `anchorY` its own anchor (left out, the sprite's); without a frame, `anchorX` / `anchorY` move the card's foot from where it would stand, in fractions of the sprite, the card staying under its picture: a rare case, since the base is measured and the anchor says where the sprite stands.
- `setSprite({ view })` says which side of the entity a light casts, for a `DirectionalSprite` and an `.lpc` character (others cast as drawn): `'fromLight'` the side that light sees (each lamp its own), `'fromCamera'` the side the camera sees, and `'auto'` (the default) the side the light sees unless the frame drawn says `"shadow": { "view": "fromCamera" }` in its `.lpc` (a body lying on the floor, whose other directions lie another way). On `sun` or `lamps` it is for that kind alone: `this.shadowCaster.lamps.setSprite({ view: 'fromCamera' })`. A value outside the three warns and changes nothing.
- `setSprite({ orient: 'fixed' })` stands the card along the object through its anchor and shows the object face on, for every light: a fence or a wall, whose card turned to face the light is right only when the light is across it. The card runs across where the entity faces (a DirectionalSprite's `facing` turned a quarter; along the screen without one). `orient: 'light'` turns it back. It is one value for the entity, kept until set again.
- `opacity` (0 to 1, 1 at spawn) is how much light it takes out, in the sun's and the lamps' shadow maps and for a wall.
- `baseRadius` (px, 0 at spawn: the base measured from the frame) corrects the base its card stands on, how far from its centre towards each light, and `selfShadow` (`true`, `false` or `'auto'`, the asset's way) whether it shades itself. Both are kept for the 3D shadows.
- `type` reads what the sun casts: `'sprite'`, `'heightMap'`, `'lathe'`, `'box'`, `'hull'`, `'wall'` or `'none'`. With nothing set it is the sheet's way: `'heightMap'` for a render that casts its solid, else `'sprite'`.
- `CAST_KIND` (`AUTO`, `SPRITE`, `HEIGHT_MAP`, `BOX`, `HULL`, `WALL`, `NONE`, `LATHE`) holds the values of the columns `ShadowCaster.sunKind` and `ShadowCaster.lampKind`, for code that reads them in bulk. A spawn sets both to `AUTO`, the sheet's way.
- `CAST_VIEW` (`AUTO`, `FROM_LIGHT`, `FROM_CAMERA`) does the same for the column `ShadowCaster.view`, which keeps `setSprite`'s `view` for both kinds of light: `ShadowCaster.view[i] & 3` is the sun's and `(ShadowCaster.view[i] >> 2) & 3` the lamps'. A spawn sets both to `AUTO`.
- Once one caster in the scene sets any of this (a kind, a fixed card, an opacity under 1), the sun's shadow rows carry each caster's choice: they are written whole each frame instead of by key, as the shadow maps' rows always are. Any setter writes a kind, `setSprite({ heightScale })` included: a crowd left at its sheet's way keeps the keyed rows.

**A character of layers.** An `.lpc` or Adobe Animate character (a class with `LpcAnimComponent` or `AdobeAnimComponent`) casts one card from its layers as drawn that frame, for the sun and for the lamps, WebGL and WebGPU. Its `ShadowCaster` takes what shapes that card and refuses what would need another picture:

| On a character of layers | What it does |
| --- | --- |
| `clear()`, `sun.clear()`, `lamps.clear()` | no shadow from any light, from the sun, from the lamps |
| `opacity` | a paler shadow, in the sun's and the lamps' shadow maps |
| `setSprite({ heightScale })` | a longer or a shorter card (0 casts none) |
| `baseRadius` | a round base about the feet: the card stands that many px towards each light; a layer lying on the floor (a death, a fall) takes it by as much as it stands |
| `setSprite()` | its card, again (the default) |
| `setSprite({ view })` | an `.lpc`'s direction each light casts (an Adobe character casts as drawn): `'fromLight'` the one facing it, `'fromCamera'` the one drawn, `'auto'` (the default) the one facing it except on the frames the `.lpc` marks `"shadow": { "view": "fromCamera" }` |
| `setHeightMap()`, `setLathe()`, `setSprite({ frame })`, `setSprite({ orient: 'fixed' })` | an error at the call: no layer carries heights, its parts move apart (no one picture is its volume), the layers are the silhouette, and their card faces each light |
| `setSprite({ anchorX })` or `setSprite({ anchorY })` without a frame | an error at the call: the card stands on the feet (a frame's `tilt` lays it down), and no anchor moves it (`baseRadius` sets how far towards each light) |

**A lathe.** A card is a flat picture turned to each light: for a wide thing high up (a tree's crown, a lamp's head, an umbrella, a round table) its shadow shrinks as the light climbs, and at noon it casts little more than its base. `setLathe()` casts the round volume the picture implies instead: each row of the frame's silhouette turned about the vertical axis through its foot, so it casts right from any light's height and direction, the disc under a tree at noon, a crown that shades the street round a lamp.

```javascript
class Tree extends GameObject {
  static components = [SpriteRenderer, ShadowCaster];
  onSpawned() {
    this.setSprite('trunk');
    this.shadowCaster.setSprite({ frame: 'treeSilhouette' }); // the frame it casts: its whole silhouette
    this.shadowCaster.setLathe({ alphaCut: true });           // turned into its lathe, cut by the leaves' holes
  }
}
```

- The lathe is the frame's that the card would cast: the sprite's, or the one `setSprite({ frame })` gave before it, with that frame's scale and anchor. It follows the sprite's animation, mirror and scale, and its `Transform.z`. The atlas measures each frame's profile when it loads (16 rings from its foot to its top); a frame without one casts nothing.
- `alphaCut: true` cuts the lathe by the picture's alpha as the camera sees it: light comes through where the crown has holes (more so when the light is low; from straight above, a crown's top and bottom cover each other's holes). `false`, the default, is the full lathe.
- The lathe only casts: the sprite draws and takes light as it would without it. It casts into the sun's and the lamps' shadow maps (`lighting.shadows`), WebGL and WebGPU, and a lamp is not shaded by its own entity's lathe.

**A volume.** A house or a car seen from an angle is a volume more than a picture: say what it is, and the engine works out its shadow, for the sun and, in the shadow maps, for the lamps. It moves and turns with the entity, with no second entity, no layer and no mesh code; the volume replaces the silhouette, and a later setter that casts something else clears it.

```javascript
static config = { lighting: { enabled: true, shadows: true, maxVolumes: 40 } }; // the entities holding a volume at once

// In a house's onSpawned:
this.shadowCaster.setBox(176, 72, 104, { offsetY: -36 }); // width, depth, height, and its centre on the entity
this.shadowCaster.addLevel(tankOutline, 104, 140);        // a water tank on the roof

// A car, x forward: a body, and a cabin whose roof is smaller than its base.
this.shadowCaster.addLevel(BODY, 0, 13, BODY, { floorScaleY: 0.7 });
this.shadowCaster.addLevel(CABIN, 13, 27, ROOF);
```

- `setBox(width, depth, height, { offsetX, offsetY, topScale, floorScaleY })` is a box (`topScale` shrinks its roof about its centre; 0 is a pyramid), `addLevel(outline, bottom, top, topOutline, { floorScaleY })` one more level on what the volume has (the outline need not be convex; a top that closes on a point is a pyramid, on a line a gabled roof), `setHull(points, { floorScaleY })` the convex volume around points (flat `x, y, z` or `{ x, y, z }[]`, at most 4 096), for a house from an editor. x looks the way the entity looks and y goes across it, both on the floor; heights are in screen px, as a sprite's.
- `floorScaleY` (default `config.camera.floorScaleY`) is how tall the floor is drawn against its width: a car whose pictures flatten the floor to 0.7 says so on a floor of 0.5. The shader applies it, so a car that turns rewrites no vertex.
- **The room**: `lighting.maxVolumes` (default 0) is how many entities hold a volume at once. Above 0 the scene gets a `volumeShadows` layer (zIndex 1.5, composed once, so two shadows that cross do not darken twice; `layers: { volumeShadows: { zIndex: 2.5 } }` moves it) and `maxVolumes × lighting.maxVolumeVerts` (16 by default) vertices of the mesh arena. A box takes 8, a body with a cabin 16, a hull as many as its corners; it is a share, so one may take more if another takes less. With 0, the scene pays nothing for volumes and a volume setter warns; when the room is full, a volume warns, a box or hull that does not fit draws nothing, and a level that does not fit leaves the volume as it was.
- The volume takes the entity's `alpha` and `visible`, so a car that fades takes its shadow along; its `tint` does not reach it. An entity holding a volume has no mesh of its own: its `MeshRenderer`, if it has one, refuses `setMesh` and the like with a warning.
- **What the shadow falls on.** With `lighting.shadows` the volumes cast into the sun's shadow map (the `volumeShadows` layer then shows nothing): the shadow falls on sprites as on the floor, as high up each as it reaches (a person at its far end keeps the sun on the head), and never on the volume's own entity. Without it the shadow is that layer's alone, under the entities: the floor darkens, and a person who walks into a house's shadow stays in full sun.
- A call that cannot make a volume warns once for each kind of mistake and leaves the volume as it was.

**A wall.** A wall stops lamps and headlights (point and cone lights) at its outline, with any camera: top-down, from the side, oblique, or no `config.camera` at all. A scene asks for walls, and each wall is an entity with a `Collider`:

```javascript
static config = { lighting: { enabled: true, walls: true } };

// In a wall's onSpawned (its class lists Collider and ShadowCaster):
this.shadowCaster.setWall();          // its Collider's outline stops the lamps; the sun casts nothing from it
// or
this.shadowCaster.lamps.setWall();    // a wall for the lamps alone: the sun keeps its shadow
this.shadowCaster.opacity = 0.5;      // a paler shadow: half of what the wall stops gets through
```

- The wall is the `Collider`'s outline (a circle, a box, a convex polygon, or the outline of a compound body made with `Collider.replacePolygons`), as tall as the world. A light finds it through the spatial grid.
- Behind a wall a light's shadow keeps a third of that light: `lighting.lightBehindWalls` (0 to 1, default 0.33; 0 for shadows that keep nothing of the lamp, only the ambient and the other lights). `opacity` under 1 lets `1 - opacity` of the rest through; 0 stops nothing.
- The wall itself, where a light reaches its edge: its own sprite is lit whole, as drawn. A wall with no sprite of its own (drawn by a `MeshRenderer`, a tilemap) stays in its own shadow.
- `lighting.wallDepth: N` (px, default 0) lights walls the other way: the light enters every wall N px from the edge it reaches and fades out there, whatever is drawn in it (a rock lit along its rim). No sprite is then lit whole.
- A light that stands still among walls that stand still costs little: its walls are gathered each frame, and when they are what they were the light is not swept again (always on). A light that moves, or one with a wall moving in its reach, is swept that frame.
- A scene without `lighting.walls: true` has no walls: `setWall` warns once and changes nothing.

More in "Walls: which ones stop a light", below.

A render whose json carries a floor polygon a frame around its anchor (`meta.footprints`, or `meta.light3d.footprints`) casts its solid swept north to it, each cell at its own height, as a 3D object does (light passes under a table). A sheet without footprints keeps its columns down to the floor; the sheet's data decides, there is no switch.

### The lamps' shadows

With `lighting.shadows` each lamp that casts gets a shadow map of its own, a square tile in an atlas, and the light pass takes out that lamp's light alone where something stands between it and the pixel: two lamps light each other's shadows, the sun's shadow does not dim a lamp, and a lamp's shadow falls on what has height.

```javascript
static config = {
  camera: { pitch: 0.82 }, // about 47°
  lighting: { enabled: true, shadows: true },
};

// In a lamp's onSpawned: the bulb 75 px above the floor.
Object.assign(this.lightEmitter, { radius: 330, color: 0xffcf8a, elevation: 75, castShadows: true });
```

- The lamps that cast are the ones they always were: `castShadows` on (the default), the `lighting.maxShadowCastingLights` nearest the camera (20 by default), each with the casters it picks (`lighting.maxShadowsPerLight`, within its `shadowRange`).
- `lighting.lampShadowAlpha` (0 to 1, default 1) is how much of a lamp's light its shadows take out, as `sun.shadowAlpha` is for the sun: under 1 a crowd around a lamp lets some of its light through.
- `LightEmitter.elevation` is the bulb's height, and with the caster's height it makes the shadow's length: a car under a lamp at 150 px casts a short shadow, under one at 40 px a long one. What stands higher than the bulb casts nothing for it, and a lamp at elevation 0 casts no shadows (nor takes one of the `maxShadowCastingLights`).
- A tile spans how far the lamp's shadows reach on the floor: its `shadowRange` when that is under its radius, else its radius. Past it the lamp still lights, without shadows, which fade out over the reach's last fifth; a short `shadowRange` makes the tiles smaller and the lamp cheaper. Where the reach is wider than what the camera sees (a moon, a floodlight, a zoomed-in camera), the tile spans only as much floor round the lamp as holds the whole view, so its texels go to the shadows on screen; what stands out of view still casts into it. `lampShadowTile` sets how sharp its shadows are: `'auto'` (the default) gives each lamp a tile of its own size, by its reach and `lighting.shadowResolution` (at most 2 floor px a texel at resolution 1, up to the size the widest casting lamp would take, 1024 texels a side at most, within a 4096 × 2048 map), so a short lamp costs little beside a wide one; a number (32 to 1024) fixes the texels a side of every lamp's, or less (a warning says how many) when `maxShadowCastingLights` tiles of it do not fit a 4096 × 4096 map: 20 lamps get 576 at most.
- A lamp that stays still draws the shadows of the volumes (`setBox`, `addLevel`, `setHull`) into its tile once and copies them each frame, until it or a volume moves; a moving lamp (a car's headlights) draws them every frame. It pays where the volumes are heavy for the tiles (a city's houses); there is no switch.
- `lighting.dither: true` adds half a step of noise to the light before it is stored (8 bits a channel), so a lamp's dim falloff on a plain dark wall does not show rings; no pixel moves more than one level, and with `pixelArt` each art pixel keeps one colour. Off by default (on an Intel HD 620 it cost about 4 % of the frames).
- `renderer.atlasScaleMode: 'nearest'` puts each sprite on the screen's pixel grid in its vertex shader. `renderer.pixelSnapCorners` (default `true`) snaps an axis-aligned sprite's corners, so sprites laid edge to edge (a floor of tiles) never open a seam at a fractional zoom; such a sprite is then a pixel wider or narrower from place to place. `false` snaps its origin only, keeping its size on screen, which at some fractional zooms leaves a column of background between neighbours. A turned or sheared sprite snaps its origin either way.
- `lighting.pixelArt: true` lights each world pixel whole, at its centre, and reads the sun's and the lamps' maps with one tap: in a pixel-art game the light and the shadows fall crisply on the art's pixel grid instead of smoothly at the screen's. Use it with `lighting.resolution: 1` and `renderer.atlasScaleMode: 'nearest'`.
- `lighting.shadowSamples` (1 to 9, default 5) is how many texels of the sun's and the lamps' maps each pixel averages, out of the 3 × 3 around its point: 1 reads its texel alone (a hard edge, on the texels' steps), 5 a cross (soft), 9 all of them (the softest). Each count is laid out as evenly as it can be, symmetric about the point; 2 and 3 take a row, 6 and 7 the cross and one diagonal, so their edges soften more one way than the other. Every sample is one more texture read a map a pixel; `pixelArt` takes 1. It is read when the scene starts. On a GTX 1650 (Predator at 1080p, the light at half the canvas) the light pass took 0.95, 1.03 and 1.10 ms in the afternoon with 1, 5 and 9 samples, and 1.01, 1.12 and 1.14 ms at night, in a GPU frame of 6.6 to 7.8 ms.
- A lamp casts the frame of a `DirectionalSprite` that it sees, a card turned towards it or a render's solid as the caster says (above), and a lamp is not shaded by its own entity: a car's headlights are not stopped by the car, and a post does not shade its own lamp.
- WebGL and WebGPU.

### A surface's self-shadow: `lighting.selfShadow`

`lighting.selfShadow: true` adds the shadow a surface casts on itself and its neighbours: a face or a sprite with a height map looks towards the sun over the heights around it, and what rises above that line takes the sun out (an arm over a body, a crate's lid over its front). With shadows on it does the same towards each lamp that has a tile, where that lamp's light still counts. It reads every height around a pixel, not only its own entity's. It costs a few lookups a lit pixel that has a height, on WebGL and WebGPU.

`lighting.selfShadowMarch` says how it walks towards the light, out to 28 floor px. `'steps'` (the default) reads the heights at 6 steps of 4 px from 8 px on: an edge thinner than a step can fall between two reads, the first 8 px are never read, and a lone high texel hit by a step leaves a freckle. `'everyCell'` reads every cell the ray crosses, in order (a world px, or a light texel where that is coarser), and two cells in a row that rise above the ray shade the pixel: the shade right next to a rise shows, thin edges are not stepped over, and a lone spike (a sprite drawn smaller than its height map has many) casts nothing. Its reads grow with `lighting.resolution`: about 9 at 0.25, 17 at 0.5 and 34 at 1, against the steps' 6, and so does its time: on a GTX 1650 the self-shadow pass (32 lamps, 1080p) took 1.96 ms with steps and 5.71 ms with the DDA at resolution 1, 0.64 and 1.15 ms at 0.5 (WebGL; WebGPU alike). It is read when the scene starts.

### Depth that corrects the painter: `renderer.pixelDepth`

The painter draws the entities back to front by their feet, so a long object is all in front of a person or all behind. With pixel depth each pixel of a sprite with a height map stands at its own place on the floor, `(screen y + heightScaleY × height) / floorScaleY`, each pixel of a face at its plane's, every other pixel at its sprite's foot, and a pixel that stands behind one already drawn is not drawn: a person walking around a table turned 45°, past a barn's corner or along a long wall, is in front of or behind each part of it. The painter's order breaks ties, so sprites without maps draw in the painter's order.

```javascript
static config = {
  renderer: { ySort: true }, // the painter
  camera: { pitch: 0.82 },   // oblique (about 47°): pixel depth turns on when a sheet has maps or a decoration is a face
};
```

- It turns on by itself with an oblique camera (`floorScaleY` under 1) when at least one sheet has a `heightMap`, a `normalMap` or a `reliefMap`, or once a decoration carries a face's normal. `renderer.pixelDepth: false` turns it off; `true` turns it on with any camera, still only with maps or faces.
- Walls turn it on too (`lighting.walls` with an oblique camera) while the light is drawn under the canvas's size (`lighting.resolution` under 1, the default) and `lighting.lightEdges` is not `false`: a lit house stands in front of its own shadow, and the light's edges need each entity's depth to keep the house's light off the dark floor round its outline. A flat view has no such depth: there the entities mark the canvas's stencil in a draw of their own instead, which changes neither their order nor their pixels, and the light's edges read that mark, so the rim goes there too. `renderer.pixelDepth: true` turns the depth on in a flat view as well, but it also orders overlapping sprites by their foot, which a flat scene may not want.
- A face writes its plane's depth, so a wall goes whole: no need to cut it into columns for the painter. Pieces stuck on a wall, on its plane (a window, its lit pane, a poster), say their order on it with `innerZ`: 0 the wall, 1 to 7 what lies on it, in stacking order. Each step brings a piece a quarter of a floor px nearer than its wall, more than the plane's rounding and less than anything standing in front of the wall, so a window stays on its wall however the camera moves; give it the wall's normal and the height of the wall's plane at its own position.
- A house whose walls and roofs are decorations and whose shadow is a volume on the house entity (`shadowCaster.setHull`, `addLevel`): spawn the decorations with `owner: house` (an entity or its index; `spawnMany` takes one or an array). The light then takes their pixels as the house's, so its own volume does not darken its roof; without it, a roof inside a parapet, or under a tank's convex hull, stays in the volume's shadow.
- A decoration that is no face stands, for the depth, where the painter sorts it, not where it is drawn: at its y plus its `sortOffsetY`, or attached, at its parent's sort line plus its `sortOffsetY`. A water tank set on a roof, with a `sortOffsetY` that brings it to its house's front, shows in front of the roof; a flag high on a pole stands at the pole's foot.
- A character of layers (`.lpc`, Adobe Animate) stands, for the depth, at its feet, every layer of it, as the painter sorts it: its layers overlap in their own order, and a gun held low is not drawn over someone standing just in front of the character.
- An attached decoration (a tree's branches, a car's lights) is part of its parent the same way, unless its spawn names another `owner`: one without a face or a height map stands, for the light, on the parent's foot, a card rising from it, so a tree's crown is lit where the tree stands, not as the floor behind it (where its own shadow and the house behind it would fall on it).
- WebGL and WebGPU.
- An unshaded pixel writes no depth, and an unshaded sheet does not turn pixel depth on.

### Sprites no light touches: `unshaded`

A sheet with `unshaded: true` in its assets entry (or `"unshaded": true` in its json's `meta`) is unshaded: no light touches its pixels, so no shading, no shadows and no night. Each opaque pixel keeps its own colour whatever the light, and it is still drawn in the painter's order with the other entities, so a person passing in front of a fire hides it. It lights nothing around it: give the entity a `LightEmitter` for the light it throws.

```javascript
static assets = {
  spritesheets: { fire: { json: 'fire.json', png: 'fire.png', unshaded: true } },
};

class Fire extends GameObject {
  static components = [SpriteRenderer, LightEmitter];
  onSpawned() {
    this.setSpritesheet('fire');
    this.setAnimation('burn');
    Object.assign(this.lightEmitter, { radius: 220, color: 0xff9944, elevation: 12 });
  }
}

// One sprite of a sheet that is not unshaded: a torch while it burns.
class Torch extends GameObject {
  static components = [SpriteRenderer];
  onSpawned() {
    this.setSprite('torch');
  }
  light() {
    this.spriteRenderer.unshaded = true;
  }
  putOut() {
    this.spriteRenderer.unshaded = false;
  }
}
```

- `spriteRenderer.unshaded` is `true` or `false` (the default) for one sprite. The sprites carry the G-buffer words it needs in a lit scene with `lighting.lightGlow: 'sorted'` (the default), a sheet with maps, an unshaded sheet, a shadow map or walls (`lighting.walls`); in any other scene set `lighting.unshaded: true` too (a warning says so when a sprite asks and nothing carries it). A spawn sets it back to `false`.
- By day it looks as drawn and at night it keeps its colour: its lit colour is the light's like any sprite's, and its own colour comes on top where the light is short of it. It writes neither the G-buffer nor depth, so what is behind it is lit.
- A whole sheet is unshaded or not, so give a lit window or a bulb a sheet of its own, or set the sprite's own `unshaded`.
- With `lighting.lightGlow: 'sorted'` (the default) the lights' halos are unshaded too.
- It needs lighting and the entities layer.
- Not yet: a sprite brighter than its picture.

### Faces that light as surfaces

In an oblique or isometric view a wall is a sprite, and the light pass reads each pixel as the floor under it: a lamp's pool climbs every wall alike, and a roof lights up when a lamp stands behind the house. A decoration can say it is a flat face of a volume instead: where it looks and how high it is. Each of its pixels is then lit as that point in 3D. A lamp lights the wall that looks at it and not the one past the corner, a wall no light reaches stays dark, a roof above the lamp stays dark, and the sun lights each face by its own angle as the day goes by. There is no switch: the scene's first face turns faces on, for good.

```javascript
static config = {
  camera: { floorScaleY: 0.5, heightScaleY: 0.866 }, // or camera: { pitch: Math.PI / 6 }
  lighting: {
    enabled: true,
    sun: {
      enabled: true,
      dayCycle: { enabled: true, dayDurationMinutes: 8 },
      skyLight: 0.4,        // the sun's share that comes from the sky, the same on every face. Default 0.4.
      shadowAngleOffset: 0, // radians; the sun on the camera's side: with the default (π) a camera only ever sees walls against the light
      maxElevation: Math.PI / 3, // radians at noon on a day cycle. Default π/2: overhead, and no wall gets any sun then.
    },
  },
};

create() {
  // A wall facing the camera, 80 px tall, its foot at y 400 on the screen. x, y is the sprite's centre.
  Decoration.spawn({
    x: 300, y: 400 - 40 * 0.866, texture: 'wall', anchorX: 0.5, anchorY: 0.5,
    faceNormalX: 0, faceNormalY: 1, faceNormalZ: 0, // it looks across the floor, towards the camera
    faceHeight: 40,                                 // the height of the wall at x, y
  });
  // A poster on that wall: the same plane, drawn over it.
  Decoration.spawn({
    x: 300, y: 400 - 40 * 0.866, texture: 'poster', anchorX: 0.5, anchorY: 0.5,
    faceNormalX: 0, faceNormalY: 1, faceNormalZ: 0, faceHeight: 40,
    innerZ: 1,                                      // 0 is the wall, 1 to 7 what is stuck on it
  });
}
```

The normal is in the floor's space: x along the screen, y across the floor towards the camera, z up. It need not be unit length. `faceHeight` is the height, in px (0 to 32 767, kept in 64ths), of the point of the face at the decoration's position; the rest of the sprite follows from the plane, so a pitched roof takes one number, and so does a wall sheared with `skewX` and `skewY`. Leave `faceNormalX` out and the decoration is no face. `spawnMany` takes all four, and `innerZ`, as arrays.

After the spawn, `Decoration.get(i)` reaches the same things: `setFaceNormal(x, y, z)` (0, 0, 0 makes it a sprite again), `getFaceNormal(out)`, `faceHeight`, `isFace`, and `innerZ`, which on a face is also its order among the pieces of its plane.

- `lighting.sun.skyLight` (0 to 1, default 0.4) is the share of the sun's light that comes from the sky and lights every face alike; the rest depends on where a face looks. `Sun.skyLight` changes it at run time. It lights sprites with maps the same way.
- The light comes from `LightEmitter.elevation`: a face above it gets none. That height also shapes the pool on the floor. A light's `brightness` is its strength on a face as on the floor.
- A face takes the place of its sprite's light, not of its colour: its texture should hold no light of its own.
- Faces need the entities layer. Decorations on other layers are lit as the floor, and a sprite that is no face in front of a wall, like a person, takes the wall's place where it covers it, and is lit as it would be without the wall.
- A face casts no shadow: a lamp behind a house lights nothing on the side you see (those walls look away from it), but one wall does not shadow another. What casts is a `ShadowCaster` (a house's volume, `shadowCaster.setBox` or `setHull`), and with the shadow maps its shadow falls on faces.
- With an oblique camera faces turn pixel depth on: each face writes its plane's depth (above).
- The picture of the faces has the light pass's size, so `lighting.resolution` also sets how sharp the edge between two faces is.
- A scene without faces pays nothing for them: the light pass is the same shader as ever. Once a face is spawned, the entities batch draws once more at the light pass's size and each decoration row carries two more numbers.

### A light off its entity's centre: `offsetX` and `offsetY`

`LightEmitter.offsetX` / `offsetY` (default 0, local px) move a light off its entity's centre, and the entity's rotation turns them: a car's headlights stay ahead of it through a bend, with no second entity. The pool, the glow, the shadows, the walls' sweep and every cull follow it. Its shadows reach `shadowRange` (0: its radius) from the light, the offset included.

```javascript
onSpawned() {
  this.lightEmitter.radius = 2000;
  this.lightEmitter.offsetX = 60;   // 60 px ahead of the car, wherever it points
}
```

### Cone lights: `direction`, `coneAngle`, `coneSoftness`, `tilt`, `followFlip`

A light with `coneAngle` under 2π lights a cone instead of a circle: car headlights seen from above, a flashlight. The cone is part of the same light, so its radius, brightness, colour, elevation, offset and shadows work as on any other.

- `coneAngle` (radians) is the whole aperture: `Math.PI / 3` is 60 degrees, 30 each side of its axis. 2π, the default, is a round light.
- `coneSoftness` (0..1, default 0) is how much of each half fades out: 0 is a hard edge, 1 fades all the way from the axis.
- `direction` (radians, default 0) is where the cone points relative to the way the entity faces. The entity's `rotation` turns it, as it turns `offsetX`, so a car's headlights follow its heading with no code per frame. Like the pool, it is measured on the floor (`camera.floorScaleY`).
- `tilt` (radians, default 0) is how far the cone leans down from level: 0 level (headlights, a flashlight), `Math.PI / 2` straight down (a ceiling lamp's round pool), negative up. The cone opens in 3D from the light, its `elevation` above the floor: a level cone meets the floor ahead of the light, at `elevation / tan(coneAngle / 2)` px, reaches a wall at the light's own height, and lights what is above or below its axis only inside its aperture. With `elevation` 0 the light is on the floor and its cone lights it from there. In a view straight from above or from the side (no oblique `config.camera`) sprites have no height, and a cone takes them as the floor they stand on.
- `followFlip` (default 0): with 1, a change of the entity's `flipX` mirrors the light's `offsetX` and `direction`, so a flashlight in a hero's hand points the way the hero looks. With 0 a flip leaves the light alone (a car whose mirrored frame is only art). The getters read back what you wrote.

```javascript
class Car extends GameObject {
  static components = [SpriteRenderer, LightEmitter];

  onSpawned() {
    this.setSprite('car');            // drawn facing +x
    const light = this.lightEmitter;
    light.radius = 420;
    light.color = 0xfff1c4;
    light.offsetX = 50;               // at the front bumper
    light.coneAngle = Math.PI / 3;    // 60 degrees
    light.coneSoftness = 0.3;
  }
}

class Hero extends GameObject {
  static components = [SpriteRenderer, LightEmitter];

  onSpawned() {
    this.setSprite('hero');
    const light = this.lightEmitter;
    light.radius = 500;
    light.offsetX = 12;               // the hand
    light.coneAngle = Math.PI / 4;
    light.coneSoftness = 0.5;
    light.followFlip = 1;             // flipX = true points it the other way
  }
}
```

A cone light stamps layer shadows only from the `ShadowCaster`s inside its cone (fainter on its soft edge), so a car's headlights cast nothing behind it. Walls (`lighting.walls`) cut the cone as they cut a round light, and the light on the walls themselves follows the cone too. The halo (`glow`) stays round: it is the bulb, not the beam.

### The sun and the night

`lighting.sun` lights the scene with the time of day. Two options shape the night, and neither touches `Sun.intensity`, so sun shadows, point-light shadows and your game logic keep reading the real sun:

```javascript
static config = {
  lighting: {
    enabled: true,
    sun: {
      enabled: true,
      dayCycle: { enabled: true, dayDurationMinutes: 8 },
      // The night's own light, added to the scene as the sun goes: 0 above `from`, full at `to` (sun intensities).
      night: { intensity: 0.3, color: 0x5473f2, from: 0.4, to: 0.1 },
      // This scene's colours by hour, in any order, wrapping midnight. Left out: Sun.DEFAULT_COLORS.
      colors: [{ hour: 6, color: 0xff7744 }, { hour: 12, color: 0xffffff }, { hour: 19, color: 0xff6633 }],
    },
  },
};
```

`Sun.nightFactor` reads 0 by day and 1 by night, for glows, layers or music. `Sun.nightIntensity` and `Sun.nightColor` change the light at run time, and so do the same keys of the scene's config (`Scene.config.lighting.sun.night.intensity`), which write the same words ("The scene's config while it runs"). The main thread writes the sun on its own copy and publishes it once a frame, after `update`, so a scene that overrides the day cycle in `update` never shows the cycle's value: workers read what you left there, one frame later than the write.

### Walls: which ones stop a light

In a scene with `lighting: { enabled: true, walls: true }`, each light in view that casts shadows sweeps the walls in its reach, and the light pass lights only what that light sees: its visibility polygon. A wall stops a light only if both are true:

1. Its `ShadowCaster` is a wall (`this.shadowCaster.setWall()`, or `lamps.setWall()`) and it has an active `Collider`. An `opacity` of 0 stops nothing.
2. The wall is within the light's `LightEmitter.shadowRange` (0, the default, is its radius), counted from the light entity, plus the light's offset.

The light finds those walls by itself: there is no `Collider.visualRange` to set for it. It needs to be in the spatial grid, which an entity with a sprite or a `Collider` is; a light with neither finds no walls. A light with `castShadows = 0` gathers none: no wall stops it.

One exception: a light on an entity with a `visualRange`. That entity reads its neighbours (`this.neighborCount`, `this.getNeighbor(i)`), and the list is its own: the light's reach would change what its code sees (a hero with a 1500 px flashlight would find enemies 1500 px away). So it stays what the entity's `visualRange` gives, and the light finds its walls within it: give such an entity a `visualRange` as long as its light should cast, or carry the light on an entity of its own.

```javascript
// In a lamp's onSpawned, in a scene with walls:
this.lightEmitter.radius = 1183;
this.lightEmitter.shadowRange = 600; // optional: walls farther than 600 px do not stop it
```

Limits:
- A shorter `shadowRange` means a shorter neighbour list and fewer walls per light. Each light takes at most 1024 walls (a one-time warning says when that is hit).
- `lighting.maxPolygonVertices` (default 128) is the most vertices of a light's visibility polygon. Above 512 the light pass keeps one vertex in every few.
- At most `lighting.maxLights` lights are swept a frame: by default (null) every light the scene holds, up to the GPU's largest texture side; with a number set, a one-time warning says when more are in view.

### Walls of compound bodies

A body whose shape was set with `Collider.replacePolygons` (or `replacePolygonsFlat`; both need `physics.maxFixturePoolSize > 0`) is a compound body. As a wall it needs `shadowCaster.setWall()` and the same neighbour list as above. Then:

- It stops light at its outline. Edges shared by two fixtures are dropped, so a hole or canyon in the body stays open and light passes through it.
- Only outline edges that face the light cast. Edges facing away from it are not used.
- Where a light reaches its outline, its own sprite is lit whole, as any wall's. A body drawn by a `MeshRenderer` (a rock, a terrain) has no sprite of its own and stays in its shadow: give such a scene `lighting.wallDepth: 40`, say, and the light enters the body 40 px from the outline it reaches and fades out there, so the side facing the light is lit along its rim and the far side stays dark.
- The outline is cached, not rebuilt every frame. It is rebuilt when any fixture in the scene changes (the cache key is pool-wide).

Limits:
- A compound body is skipped for a light when its center is farther than the light's influence radius plus half the diagonal of its `Collider.width` x `height`. `replacePolygons` sets that width and height to the bounding box of the pieces.
- Only edges within the influence radius of the light count.
- A body shaped with `setChain` is never a wall.

### Audio channels

Every sound plays on a channel (a mixer bus: its own volume, pan, voice cap, filter and compressor). With no `audio.channels` there is one channel named `main`. Declare channels in the scene config, in order. The first one is the default for sounds that name no channel. At most 8 channels are allowed; more throws.

```javascript
audio: {
  maxSlots: 128,
  channels: {
    sfx:   { volume: 1,   pan: 0, maxVoices: 24, zoomedOutCutoffHz: 800, compressor: { threshold: 0.6, ratio: 4, attack: 0.01, release: 0.15 } },
    music: { volume: 0.7, pan: 0, maxVoices: 4,  compressor: false },
  },
  // Master compressor: after the channels are summed, before the master volume.
  compressor: { threshold: 0.85, ratio: 12, attack: 0.005, release: 0.12 },
},
```

- `volume` is clamped to 0..1 and `pan` to -1..1.
- `maxVoices` is the most sounds that can play at once on that channel. A value below 1 or a missing one uses 128. The default `main` channel uses 32.
- `zoomedOutCutoffHz` (20 to 20000) muffles the channel as the camera rises: nothing at zoom 1 or closer, that low-pass at zoom 0.25 and below, in equal steps to the ear between them. Give it to the world's sounds, not to the music or the buttons. `channel(name).cutoffHz = 2000` sets one at run time (0: none); the lower of the two is heard. The filter is one per channel, after its voices are added; an open one costs nothing.
- `quieterUnder: { channel: 'sfx', volume: 0.6 }` makes room: while `sfx` is loud, this channel goes down to 60 % (in about 0.1 s), and comes back over about a second once the fight ends. Off unless a channel says so; a music channel is where it goes.
- `compressor` is per channel. `false` turns it off. Missing fields take the defaults (threshold 0.6, ratio 4, attack 0.01, release 0.15). Values are clamped: threshold 0..1, ratio 1..100, attack 0..2, release 0..4. The master `audio.compressor` takes the same fields (its defaults are in the example above).

Each sound is declared once in the scene's `static audios`, with its channel and the rest; `play` takes only where it is:

```javascript
static audios = {
  click: '/audio/click.mp3',                                        // the first channel, volume 1, pitch 1
  shot: { src: '/audio/shot.mp3', channel: 'sfx', volume: 0.8, pitch: [0.95, 1.05] },
  cry: { src: ['/audio/cry1.mp3', '/audio/cry2.mp3', '/audio/cry3.mp3'], channel: 'sfx' },
  theme: { src: '/audio/theme.mp3', channel: 'music', loop: true },
};

// play(name, x, y, z): x and y its place in the world (left out: not spatial), z its height above the floor
WEED.SoundManager.play('shot', this.x, this.y);
WEED.SoundManager.play('theme');
```

- `src` with several recordings plays one of them each time, never the same twice in a row.
- `pitch` is a rate, or a range `[lowest, highest]` each play draws from (the sound's own random numbers: `rng()` is not touched).
- A key, a channel or a value that is not one throws when the scene loads, naming the sound.
- `minMsBetweenPlays`: a sound plays at most once in that time, counted on the mixer's own clock for every thread together; a play 1.5 times as loud as the last one still sounds (a far shot does not silence a near one). A play with a place has 45 ms unless the sound says otherwise (0: no limit); one without a place has none. A battle of a thousand guns then sounds like a battle, not like an engine.
- A play with a place is heard from the camera: the ear hangs over the middle of the view, on the floor at zoom 1 or closer and rising as the view opens (`(1 / zoom - 1) × canvasHeight / 2`). The distance is the lights' (`dx² + (dy / floorScaleY)² + (z - ear)²`) and so is the curve: the volume halves a fifth of the way to the sound's `radius` (default 3000 world px) and is 0 at it. The pan follows the screen, turned camera too: 0.7 at its edges.
- A play with a place starts at a random moment of the next 16.7 ms, so the plays of one frame do not all start together (a 60 Hz buzz). One without a place, a button's click, starts at once.

`play` returns the voice, or -1 when nothing played (sound not declared, a one-shot past its radius, or the sound was dropped). A voice lives while its sound plays:

```javascript
const motor = WEED.SoundManager.play('motor', this.x, this.y); // a loop
WEED.SoundManager.follow(motor, this.index);                   // it goes where the car goes, read by the mixer each block
WEED.SoundManager.setVoicePitch(motor, 0.8 + speed / 400);     // volume and pitch change while it plays, ramped
WEED.SoundManager.setVoiceVolume(motor, 0.6);
WEED.SoundManager.stopVoice(motor);                            // fades out in a few ms (so do stop(name) and stopAll())
```

- A voice with a place is heard from where the camera is now, not where it was when the sound started: the mixer works its volume and pan out every 2.7 ms.
- A followed entity that despawns: a loop fades out, a one-shot ends where the entity was.
- A loop past its radius keeps its voice, silent and costing no mixing, and sounds when the camera comes.
- A voice whose sound has ended (its slot plays another since) does nothing: every call on it is ignored.
- `moveVoice(voice, x, y, z)` puts it somewhere else. `SoundManager.getSoundId(name)` gives the sound's index, which `play` takes in place of the name.

When a channel is at its `maxVoices`, a new sound with a volume above the quietest one playing on that channel replaces it. A new sound that is not louder is dropped. Each drop is counted in `SoundManager.getMetrics().dropped` (`SoundManager.clearDropped()` resets it). The compared volume is the one after the spatial fade. Total playing sounds are also capped by `audio.maxSlots`.

Runtime control per channel:

```javascript
const sfx = WEED.SoundManager.channel('sfx');
sfx.volume = 0.5;
sfx.pan = -0.3;
sfx.muted = true;
sfx.cutoffHz = 1200;                 // a low-pass at run time (0: open)
sfx.pause();                         // its voices fade out in ~10 ms and keep their place; sfx.resume() brings them back
sfx.reduction;                       // compressor gain on this channel, 1 = not cutting
WEED.SoundManager.listChannels();    // ['sfx', 'music']
WEED.SoundManager.getMasterReduction();
```

A pause menu pauses the sound itself: `scene.pause()` and `Time.scale` touch no sound.

```javascript
WEED.SoundManager.pauseAll({ except: ['music', 'ui'] }); // the menu's music and clicks keep playing
WEED.SoundManager.resumeAll();
```

A play on a paused channel returns -1 (one kept for later would burst at the resume).

---

## Scene and Engine Teardown

**Scene switch** (`game.loadScene('/path/to/nextScene.js')` or a Scene class): the previous scene's `destroy()` runs teardown — workers terminated, shared buffers released, `Layer.reset()`, `NavGrid.reset()` (MessageChannel port closed), sprite registries cleared, boot atlases/`ImageBitmap`s closed. `SoundManager.reset()` clears slots but **does not** close the `AudioContext` (avoids needing a new user gesture for audio on the next scene).

**Workers kept across scene changes** (`keepWorkers`, default `true`): the spatial, logic, misc, pre-render and
renderer workers are not terminated by a scene change. Each resets (the engine's state of the old scene let go: its classes'
pools, registries, bindings, the names it put on the worker's global, a new worker object) and the next scene
configures it again, so a menu → level or level → level change does not load and compile their code and kernels again.
The renderer keeps its code and makes a new Pixi application (a new GPU context) on the next scene's canvas; the
physics worker is made new. What stays is the game's own module-level state: a `let` at
the top of a game file, a static field a game class sets itself, in the workers as on the main thread. A game that counts on a fresh module there resets it in `create()`, or passes `keepWorkers: false`.

**Engine destroy** (`await game.destroy()`): destroys the active scene, terminates the workers kept for a next scene, then `SoundManager.dispose()` (closes `AudioContext` and disconnects the worklet), removes the canvas.

Within a single page session, worker scripts are fetched once; scene cycles reuse the browser's compiled-module cache.

---

## GameEngine Browser Hardening

The engine automatically handles fullscreen web game boilerplate. Keyboard listeners are owned by `GameEngine` and forwarded to the active scene (`onKeyDown`, `onKeyUp`). When the window loses the focus, every held key is let go. Pointer and wheel listeners write `Mouse` directly: the cursor, a pen, and up to four contacts. Gamepad state is **poll-based**: `Scene.updateInternal` calls `Gamepad.poll()` each frame (no DOM stream). Listeners survive scene transitions — no gap between scenes: a key held while the scene changes is down in the next one, without a new press.

```javascript
const game = new GameEngine({
  autoResize: true,          // resize canvas on window resize (on the container's resize when there is one)
  container: null,           // an element or selector the canvas fills, inside a page that is not the game's (default: the window)
  preventContextMenu: true,  // block right-click context menu (default: true)
  preventDefaultKeys: true,  // preventDefault on arrows, space, tab (default: true)
  injectStyles: true,        // inject body CSS reset: margin:0, overflow:hidden, etc. (default: true; false with a container)
  presentWhenHidden: false,  // skip GPU present while the tab/window is not in front (default)
  keepWorkers: true,         // a scene change keeps the engine workers for the next scene (default; false: new ones)
  scenes: [MenuScene, '/game/level1.js'], // the game's scenes: the debug bar's Scene tab, and a room's pages, choose from them
  debug: true,
});

// Fullscreen API
await game.requestFullscreen();
game.exitFullscreen();
game.isFullscreen; // boolean getter

// pause() freezes every worker (debug Play/Pause).
// setPresenting() only stops the canvas/GPU; physics and logic keep running.
game.pause();
game.resume();
game.setPresenting(false);
game.presenting; // getter
game.rebindSurface(); // WebGPU swapchain configure; usually called for you on pageshow
```

Hidden tab stores the presenting SAB to 0 and then calls `setPresenting(false)` on the next turn unless `presentWhenHidden` is true. F5 / close (`pagehide` with `persisted === false`) terminates every worker immediately and does not wait for WebGPU `unconfigure`. Visible / `pageshow` rebind then present again. Not `window.blur`: DevTools would stop the canvas. WebGL and WebGPU both idle the renderer; only WebGPU reconfigures a swapchain. Do not use `pause()` for alt-tab.

Canvas CSS (`position: fixed`, `touch-action: none`, `user-select: none`) is applied automatically by the engine on every canvas it creates. No CSS needed in your HTML for body reset or canvas styling.

Recommended `<head>` meta tags (add these to your HTML — the engine can't inject them reliably from JS):

```html
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="theme-color" content="#000000">
```

---

## Important Defaults

- Physics: `subStepCount = 4`
- Spatial: `cellSize = 128`
- Logic: `staggeredUpdates = false`
- Renderer: `maxVisibleRenderables` (the main queue's rows) defaults to auto (pool sum + decorations/bullets/glows); a piece character (Adobe, .lpc) is one row, and the engine adds its layers to the GPU's sprite instances itself; set it explicitly only to cap below that floor
- Renderer: sprite frames are keyed and always on (no option). Each sprite's statics stay on the GPU by key (a texture on WebGL, a storage buffer on WebGPU) and a frame sends only the poses and the statics that changed; a scene whose rows pass what the GPU holds does not load, and the error says which limit to lower (`renderer.maxVisibleRenderables`, the entity pools, `decoration.maxDecorations`)
- Layers: `maxItems = 5000`, `resolution = 1.0`, `ySort = false` (built-in), `blendMode = BLEND_MODES.NORMAL` (0)
- Audio: `maxSlots = 128`, `mixGain = 0.5`, `masterVolume = 1.0`, one channel named `main` unless `audio.channels` says otherwise
- Navigation: `enabled = false` by default
- Logging: a game's `console.log` prints from every worker (`tick`, callbacks, module top level). The engine's own worker chatter stays off unless `debug.verboseWorkers: true`
- Errors: when game code throws (`tick`, `tickAll`, `onSpawned`, a collision / hit / joint / shot callback), the worker keeps running. That entity misses that one call, the others still run, and the error is printed once with its class, index and phase; repeats are counted, not printed. The debug build lists them in a small panel; `scene.getEntityErrors()` returns them in any build. A throw in the scene's `update()`, on the page, is told the same way (with the scene's class and the phase `update`), and the next frame runs.

---

## Memory Reports

Scenes expose two DevTools-friendly memory helpers:

```javascript
scene.getMemoryUsageSummary(); // raw SharedArrayBuffer tree and total bytes
scene.getMemoryUsageReport();  // summary + per-component allocation metadata
```

`getMemoryUsageReport().componentAllocations` shows each component buffer's byte size, capacity, number of entity types using it, total pool slots for those types, and estimated unused dense slots/bytes. Use it before changing component storage: dense component arrays are fast, but rare components can waste memory when allocated for every entity slot. See `docs/guide/COMPONENT_STORAGE.md` for the dense-vs-sparse decision policy.

---

## Performance Notes

- Prefer component-array reads in hot loops.
- A per-entity number with a fractional part that changes every tick (a phase, a timer, an angle, a speed) belongs
  in a component column, not in a field of the entity. Chrome keeps such a field as a pointer to a boxed number,
  so every write allocates a new one: one `this._phase += …` per entity per tick made 21 MB/s of garbage in a
  stress scene. A component column is a typed array, and writing to it allocates nothing. Integer fields
  (counters, indices, flags) do not box. Declare the column and write it through the component's accessor:

  ```js
  class Spin extends Component {
    static ARRAY_SCHEMA = { phase: Float32Array };
  }

  class Fan extends GameObject {
    static components = [Spin];
    tick(dtRatio) {
      this.spin.phase += 0.05 * dtRatio; // a float32 store, no allocation
    }
  }
  ```
- Keep `collider.visualRange` tight to reduce neighbor pressure.
- Use `tickInterval > 1` for heavy AI and enable `logic.staggeredUpdates`.
- A type that never moves after `onSpawned` (props, buildings, decor on a large map) can declare `static isStatic = true`.
  Pre-render then bins its sprites in a grid and tests only the ones near the view, so 500 000 props with 2.5 % of them
  on screen cost what the view holds instead of every sprite every frame. The drawn set and order are the same as
  without the flag. Moving one through `x`, `y`, scale or `setSprite` bins it again, a cost for that one and not for the
  rest of the scenery; writing `Transform.x[i]` directly is not seen, and a body on a static type should be static too.
  The spatial grid keeps them too, if only the sprite puts the type there (no `Collider`, `RigidBody` or `LightEmitter`):
  the entities that move find them as neighbors as before, and the spatial workers no longer look at each one on every
  frame, only at the ones that spawn, despawn, are moved through their setters, or whose sprite is shown or hidden
  (`spriteRenderer.active`, `setSprite`). Births and deaths are cheap in both, so a field of 200 000 plants of which some
  are eaten and others sprout on every frame is a good use of the flag.

  ```js
  class Tree extends GameObject {
    static components = [SpriteRenderer];
    static isStatic = true;
    onSpawned({ x, y }) {
      this.x = x;
      this.y = y;
      this.setSprite('tree');
    }
  }
  ```
- Do not write an empty `tick(){}`. If the type has no tick override, or `static tickInterval = 0`, logic workers run nothing of that type each frame. `CameraInOutListener` still visits. Collision / hit / impact callbacks still run. Do not assign `this.tick` on an instance.
- Optional batch: define `static tickAll(list, count, dtRatio)` and do **not** override `tick()`. The logic worker calls `tickAll` once, with the indices of its living entities (`list` is the worker's own: read it, do not write in it). Write SoA (`SpriteRenderer.alpha[list[i]]`), not `this.spriteRenderer`. A sprite whose statics you write that way (alpha, tint, scale, anchor, sprite, animation, tiles) needs `SpriteRenderer.renderDirty[i] = 1` and `SpriteRenderer.keyedDirty[i] = 1`, what `markDirty()` sets: without them, frames that reuse the last queue draw the old values. The animation's rate has its call, `SpriteRenderer.setAnimationSpeed(i, speed)`, and a body's velocity `RigidBody.setVelocity(i, vx, vy)`. Positions need nothing. If both `tick` and `tickAll` exist, instance `tick` wins. A `tickAll` type that lists `CameraInOutListener` keeps `tickAll`: its `onScreenEnter` / `onScreenExit` run after the ticks, with no instance in their static form. `tickInterval` works as for `tick()`: with `static tickInterval = 4` and `logic.staggeredUpdates` on, each frame's `list` holds the quarter of the entities `tick()` would tick on that frame, so each one comes once in 4 frames. `dtRatio` is the frame's, as `tick()` gets it: scale by the interval what accumulates between calls. A type with FSM components and neither `tick()` nor `tickAll` ticks this way, its `tickAll` being `FSM.tickAll` (see State machines).
- Use particles/decorations for short-lived or static visuals instead of full entities. A particle cannot be read back: for something the game must follow, use an entity or a decoration.
- Bullet pools are finite. Exhaustion warnings are one-shot per scene/init; increase `bullet.maxBullets` when they appear. A particle layer's capacity is finite too: past it the oldest particles in view are left out, with one warning ([PARTICLES.md](./PARTICLES.md#capacity-and-limits)). A bullet gives its slot back when it hits, when it has left the world going away, or when it has flown its preset's `lifespan` (1000 ms by default; one standing still ends at once). A frame tells at most `bullet.maxImpactsPerFrame` hits (by default a quarter of `maxBullets`, from 64 to 4 096); a bullet that hits past them waits and hits a frame later, with one warning.
- Entity pools (`static entities`) and the joint pool are finite too. A spawn into a full pool returns `null` (a joint returns `-1`); the first one warns once per scene, from whichever thread hit it, and the rest are counted in `getPoolStats(Type).dropped`.
- Flash pool is finite (`lighting.maxFlashes`). Flashes also compete for `lighting.maxLights`; persistent lights win when the list is capped. Short muzzle flashes should use `Flash.spawn({ castShadows: false })` so they light without point-shadow grid work.
- Rendering caps are finite too. One-shot warnings for visible lights, shadow casters, shadow sprites, and the walls one light sweeps (from pre-render, the lighting worker or the renderer) mean the scene is truncating work. Tune `lighting.maxLights` (or leave it null: automatic), `lighting.maxFlashes`, `lighting.maxShadowCastingLights`, `lighting.maxShadowsPerLight`, or reduce light/wall density.
- Tiled light culling: the light pass sorts its lights into screen tiles of 16 px, and each pixel loops over its tile's lights only. It is not a resolution: each tile lists every light that reaches it, so the picture is the same at any size and only the work changes (how sharp shadows are is `shadowResolution`, `lampShadowTile` and `shadowSamples`). The engine doubles the size by itself when the grid would not fit its texture. In Predator at night (big lamps, 1080p, the light at half the canvas, a GTX 1650) 8, 16 and 32 px drew the light pass in the same time within the noise (1.08 to 1.13 ms), so the size is fixed at 16.
- The light at a lower rate: `lighting.updateInterval: 2` computes the light (the shadow maps, the light pass, the particle and LiquidFun lights) every second frame while sprites, physics and the rest draw every frame. The maps are drawn on one frame and the light pass on the next, so each frame carries about half of the light's GPU work; the frames between show the last light, moved with the camera. What moves on its own shows its light and shadows at that rate (headlights trail their car by up to N - 1 frames, a lamp switched on shows a frame later); the shadows are cast from where the casters were two frames before (the lighting worker's delay), so at N the oldest a shadow gets is N + 1 frames; a zoom, a turn or a jump of the camera, and a resize, compute it at once. 1 (the default) is every frame. `Scene.config.lighting.updateInterval` changes it while the game runs, from any thread (a quality menu): every worker follows from its next frame, which computes the light at once. It takes an integer from 1 to 60 and throws a RangeError for anything else (the key in `static config` is clamped instead). The debug UI's Light tab ("Light every N frames") writes it the same way.
  ```js
  lighting: { enabled: true, shadows: true, updateInterval: 2 },
  ```
  ```js
  // A quality menu: the light every frame on "high", every second frame on "medium".
  Scene.config.lighting.updateInterval = quality === 'high' ? 1 : 2;
  ```
- Sound slots are finite (default 128). One-shot SFX are cheap; don't forget `stop()` on loops. A full channel drops or steals a voice on that channel; `SoundManager.getMetrics().dropped` counts the plays that were dropped.
- Spatial sound culls anything a full viewport-width outside the camera. Keep that in mind for ambient loops.
- Only add `CollisionListener` / `CameraInOutListener` to entity types that actually use the callbacks or `isCollidingWith()`. Without `CollisionListener` anywhere in the scene, the engine skips the entire collision callback/query pass.