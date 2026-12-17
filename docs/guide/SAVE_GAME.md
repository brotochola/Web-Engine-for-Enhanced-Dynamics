# Save Game (sparse serializable entities)

WeedJS saves **active, opt-in entities** plus world buffers that are not per-entity SoA: camera, sun, joints, LiquidFun, sparse DECALS tiles, shared resources, chains, extra collider fixtures, custom meshes, nav walkability, `Time.scale` and the sim clock (`Time.simNowMs`), and in-flight tweens. It does **not** dump whole entity SharedArrayBuffer pools, decorations, particles, bullets, playing sounds, or the Box2D WASM heap.

## Opt-in

Mark entity classes that should persist:

```javascript
export class MySoldier extends Person {
  static serializable = true;
  // ...
}
```

Trees, rocks, and other static props omit the flag. Decorations are never saved as entities.

An entity is included in a save only if:

1. Its class (or an ancestor) has `static serializable === true`
2. It is active (`Transform.active[i] === 1` / type active list)
3. Its class has no `static shouldSaveEntity(entityIndex)`, or that returns true for it

A child that its parent's `onSpawned` creates (a tank's turret, [Transform.parent](./bible_of_weed_js.md)) does not get the flag. A load spawns the parent, whose `onSpawned` creates the child again: with the child in the save too, each save and load adds one more. Mark the parent alone and let it set its children up, or mark both and create the child outside `onSpawned` (in `createNewGame()`).

`shouldSaveEntity` is for a class whose entities are only partly worth saving. The terrain
demos save their loose, dynamic chunks and rebuild the static rock from the saved grid:

```javascript
export class TerrainIsland extends GameObject {
  static serializable = true;
  static shouldSaveEntity(entityIndex) {
    return RigidBody.static[entityIndex] !== 1;
  }
}
```

The save holds the entities by columns: for each entity type, the saved entities' indices and, for each of its components' `ARRAY_SCHEMA` fields (plus Transform's pose and RigidBody's velocity and sleeping, which live on Box2D's heap), one typed array with every saved entity's values. A load writes each value back as the same bits, a NaN's included. JS-only FSM locals that are not in an `ARRAY_SCHEMA` are not saved.

A component field that stores another entity's index must say so, or restore writes the pre-restore slot:

```javascript
static ARRAY_SCHEMA = {
  target: { type: Uint16Array, entityId: true },
};
```

`entityIdNone` (`0xffff` / `0xffffffff`) stays empty. `0` is a real entity. An id whose entity was not in the save becomes `entityIdNone`. Camera follow uses the same map (`0` means no follow, otherwise `entityIndex + 1`). Joints already remapped this way, and so is `Transform.parent`: a restored child is linked again to its restored parent at its saved offsets, so a tree of any depth comes back as a tree (a kinematic child too: `RigidBody.kinematic` is saved); one whose parent was not in the save stays where it is, with a warning.

An entity whose spawn pinned it to a logic worker (`forceProcessOnLogicWorker` in the spawn config) is pinned to it again after a load, and `onSpawned` runs there; one whose spawn undid its class's pin (`-1`) stays unpinned. A class's own pin (`static forceProcessOnLogicWorker`) is not saved: the class gives it again. On a page with fewer logic workers the pin is taken as a spawn's is, `pin % workers`, and with one worker nothing is pinned. For the same reason a save made with one logic worker has no spawn pins: loaded on a page with more, those entities go where their class puts them.

After restore, the physics host marks the Box2D body dirty when **either** `RigidBody` or `Collider` is active on the entity (RigidBody-only / Collider-only / both). See [PHYSICS.md, composition](./PHYSICS.md#rigidbody--collider-composition).

## Scene lifecycle (new game vs load)

```text
preload()
create()                 // always — static world
  createNewGame()        // new game only
  restore (await restoreSaveComplete) + onLoadGame  // save load only
startMainLoop / workers  // only after restore ack — workers stay paused until then
```

| Hook | When | Put here |
|------|------|----------|
| `preload()` | Always | Tilemap, camera prep, nav |
| `create()` | Always | Static world (lights, trash, trees, grass) |
| `createNewGame()` | No save restore | Serializable / dynamic spawns (soldiers, civilians, player) |
| `onLoadGame(payload)` | After save applied | Load-only logic (UI, quests). Payload already restored entities + camera/sun; `payload.custom` is what `onSaveGame` returned |
| `onSaveGame()` | While a save is built | Return scene state outside entities (score, quest flags, level) as JSON data |

Base `Scene` defaults: empty `createNewGame()` / `onLoadGame()`.

Load awaits logic0 `restoreSaveComplete` (entities spawned + active lists flushed) before `onLoadGame` and before play starts.

**PredatorScene example:** static setup stays in `create()`; `spawnCivilians` / `spawnMySoldiers` live in `createNewGame()`.

Do not gate spawns with `if (!this._restorePayload)` inside `create()`.

## Module layout

Save code lives under `src/core/save/`:

- `saveGame.js` — orchestrate save/load
- `saveStore.js` — IndexedDB + catalog
- `entitySaveSnapshot.js` — entity SoA pack/unpack + outer encode/decode
- `binarySaveCodec.js` — sectioned little-endian body (sole wire codec)
- `liquidFunSave.js` — LiquidFun typed-array snapshot helpers
- `Decal.packSnapshot` / `Decal.applySnapshot` — sparse DECALS tile pack/unpack

## Storage

| Layer | Role |
|-------|------|
| IndexedDB (`weed-saves`) | Compressed save blobs |
| `localStorage` (`weed.save.catalog`) | Slot metadata only (`id`, `scene`, `savedAt`, `bytes`, `engineVersion`, `entityCount`) |

## Wire format (`SAVE_FORMAT_VERSION = 12`)

`SAVE_FORMAT_VERSION` lives in `src/core/save/entitySaveSnapshot.js`. The current value is **12** (12: decal tiles premultiplied RGBA8, read back from the GPU; 11: LiquidFun particles' lifespans and viscous scales, the pins spawn configs gave, `Transform.z` and `localZ`, `.lpc` ids in declaration order, no LPC direction column, the names of everything a save holds by its place in a list; 10: a sprite's sheet and animation ids 16 bits, 65 535 of each, and the sprite names' ids with them; 9: META without the layout hint; 8: the sim clock; 7: decal tiles deflated; 6: entities by columns). Decode throws on any other version, naming it: a save made by another build does not load.

Outer file (little-endian):

```text
magic (WEEDSAVE1) + u32 formatVersion + deflate(body)
```

Uncompressed body is a section list:

```text
u16 sectionCount
repeat:
  u16 tag
  u32 byteLength
  bytes[byteLength]
```

| Tag | Name | Contents |
|-----|------|----------|
| 1 | META | sceneName, engineVersion |
| 2 | CAMERA | raw camera floats |
| 3 | SUN | enabled + f32[] + color |
| 4 | ENTITIES | u8 layout, then one table per entity type: its indices, then per component its fingerprint and per field its kind, elements per entity, entity-id flag and values (see below) |
| 5 | JOINTS | packed joint records |
| 6 | LIQUIDFUN | typed particle (lifespans included), group, pair and render buffers |
| 7 | DECALS | sparse tiles, each its premultiplied RGBA8 bytes deflated (deflate-raw) or raw; empty tiles are left out |
| 12 | NAV | walkability bytes plus grid width, height, and cell size |
| 13 | TIME | `Time.scale` (f32), then `Time.simNowMs` (f64); NaN for one the save did not have |
| 15 | TWEENS2 | u8 layout version, then active tween slots with a u32 entity (entityIdWidth 32) |
| 16 | SHARED_RESOURCES2 | u8 layout, then one record per bound class: name, u32 schema fingerprint (0 = unknown), raw SAB bytes |
| 17 | CHAINS2 | u8 layout, then local chain points for saved entities |
| 18 | FIXTURES2 | u8 layout, then extra convex pieces for saved entities |
| 19 | MESHES2 | u8 layout, then custom mesh verts, optional UVs, optional indices |
| 22 | NAMES | u8 layout, u8 number of kinds, then per kind (`clip`, `action`, `character`, `directions`, `sprite`, `texture`, `shadowFrame`, `layers`, `glowLayer`, `state`) its name, a u32 count and, per number of that kind the save holds, an f64 id, a u8 count and its names |
| 23 | SPAWN_PINS | u8 layout, then the entities a spawn config pinned: their indices (u32[]) and each one's logic worker (i32[], -1 for none) |

ENTITIES, per type: the type's name, the count n, n u32 indices, then each component's name, u32 schema fingerprint and fields; each field's name, u8 kind (Int8, Uint8, Uint8Clamped, Int16, Uint16, Int32, Uint32, Float32 or Float64), u16 elements per entity, u8 flags (1: entity ids) and its n × length values. Every array's bytes are as in memory, starting 8-byte aligned from the section's start, so a decode makes views of them, not copies.

Tags 8 to 11 and 14 were the forms format 5 replaced; no later save has them, and they are not reused. Every section added since TWEENS2 starts with a layout byte: a record change bumps it instead of needing a new tag, and a layout other than the build's reads as an absent section (with a warning). A shared resource whose schema fingerprint (name, then each field name, type, length and atomic flag in layout order) differs from the bound class is skipped: raw bytes cannot be applied best-effort, and two schemas can share a byte size.

CHAINS, FIXTURES and MESHES are written whenever that pool is bound, even with no records: on load, a present section clears geometry the saved entities did not have, while an absent one (a pool that was unbound) leaves whatever `onSpawned` built. LIQUIDFUN is written whenever the scene has LiquidFun, even with no particles: on load the saved liquid replaces what `create()` emitted, down to none. Other empty optional sections are omitted. A load keeps tweens on entities the save does not own (`create()` runs again on a load); it replaces zoom tweens and tweens on restored or despawned entities. There is no JSON payload and no base64 on the wire.

Helpers: `SaveStore.put/get/list/listForScene/remove`, `downloadSave`, `parseUploadedFile`.

## Scene state outside entities (`onSaveGame`)

Entities save their component fields and `SharedResource`s save whole. State a scene keeps in plain JS (a score on the main thread, quest flags, which level this is) needs `onSaveGame`:

```javascript
class Level extends WEED.Scene {
  onSaveGame() {
    return { score: this.score, flags: [...this.flags], level: this.data.level };
  }

  onLoadGame(payload) {
    const saved = payload.custom; // null for a save made before the scene had onSaveGame
    this.score = saved?.score ?? 0;
    this.flags = new Set(saved?.flags ?? []);
  }
}
```

The value must be JSON data (objects, arrays, strings, numbers, booleans, null); a save of anything else throws `onSaveGame() must return JSON data`. It is stored in its own optional section (`CUSTOM`): a save whose scene had no `onSaveGame` loads with `payload.custom === null`.

## API

```javascript
// From a running scene
await scene.saveGame();           // auto slot id
await scene.saveGame('slot1');
await scene.loadGame('slot1');    // remounts scene with restore

// Engine
await game.loadScene('/path/to/myScene.js');             // new game
await game.loadScene(MyScene, { restoreSlot: 'slot1' });
await game.loadScene(MyScene, { restorePayload: payload });

// Module / WEED.SaveGame
import { saveGame, loadGame, SaveStore, encodeSave, decodeSave } from '/src/index.js';
```

Load remounts the scene: `create()` builds statics, then logic worker `restoreSave` despawns serializable types and re-spawns the saved entities, type by type, writing each one's saved columns as it spawns (Box2D bodies via normal spawn dirty path), flushes active lists, acks `restoreSaveComplete`, then `onLoadGame(payload)`, then play starts.

## Hot reload (debug)

`new GameEngine({ debug: true, hotReload: true })` on a page served by `npm run dev`. What happens when you save a file depends on the file and the change.

### A script of the running scene: swapped in place

Saving the scene file, or a file it imports, puts the new code into the running game with no reload. The page and every worker load the new version and copy its methods onto the classes already running, so every entity runs the new code from its next call. The shared memory, the entities, their JS fields, the workers and the camera stay as they are. The console names what was swapped: `[WeedJS] hot swapped demos/x/slime.js (Slime)`.

What applies at once: method bodies (`tick`, callbacks, helpers, the scene's `update`), getters and setters, static methods and values, and the constants and functions of the changed file. Code that already ran does not run again: `onSpawned` and `create()` keep their old effect on what exists, and new spawns use the new code. Two limits: module-level state of the changed file (a `let` at its top) starts over, and a static field your code changes at runtime gets its source value back when its class is swapped.

### Anything else: a reload that keeps the state

The page reloads with the scene's state when the change cannot go into the running game:

- an asset, a shader, the page itself, an engine file, or a script the scene does not import;
- a change to what the engine built from a class: `static components`, `ARRAY_SCHEMA`, the scene's `entities` (pools), `config` or `assets`, `tickInterval`, `forceProcessOnLogicWorker`, adding or removing a hook (`tick`, `onCollisionEnter`, `onMessage`, `onAnimationEnd`, …, as a method or as a static: moving one from a form to the other swaps in place), or a changed export that is not a class (other modules keep its old value).

The console says why: `[WeedJS] hot reload: Wall: onMessage() was added; reloading the page with the scene's state`. The engine saves the running scene to a reserved slot, reloads the page, and the next `loadScene` of the same scene restores it once (with the same `data`), then deletes the slot. That reload keeps the whole scene, not only what a player's save keeps:

- **Every entity**, serializable or not, and `shouldSaveEntity` is not asked. Each goes back to its own index, with its components, its joints, chains, fixtures and meshes, and the logic worker its spawn pinned it to (an edited `static forceProcessOnLogicWorker` applies to every entity of the class).
- **`onSpawned` does not run again**: the entity is not spawning, it continues.
- **Plain JS fields on instances** come back too, each logic worker getting its own copies: numbers, strings, booleans, null, arrays, plain objects and typed arrays. Functions and class instances do not; create those in the constructor.
- The scene's own state comes back through `onSaveGame` / `onLoadGame` as in any save. `onLoadGame(payload)` sees `payload.allEntitiesRestored === true` (and `payload.restartReason === 'hotReload'`): every entity is already back, so do not spawn entities there again.

A save that fails reloads without state, with a warning. If the saved state is gone, does not decode, or belongs to another scene class, the scene starts fresh instead, with a warning. An entity type the edit removed is skipped, and a component schema change loads best-effort, one warning per type and component.

## When the GPU is lost

A driver reset (Windows restarts a GPU that hangs), a laptop switching GPUs, too many WebGL contexts in one browser or a phone sending the tab to the background can take the GPU from the page. The simulation does not live on the GPU, so the engine keeps the game: it saves the running world in memory, the way a hot reload does (every entity at its own index, plain instance fields, joints, LiquidFun, `onSaveGame`; not the decals: the floor lived on the GPU, so the restart comes back with a clean floor), and loads the same scene again from that save with the same `data`. On WebGPU that happens at once and the new renderer asks for a new device; on WebGL it waits for the browser to give the context back (up to 10 s). `onLoadGame(payload)` runs as after a hot reload, with `payload.allEntitiesRestored === true` and `payload.restartReason === 'gpuLost'`. If the browser does not give the GPU back, or it is lost again within 10 s of the restart, the engine shows its error instead.

## Debug UI

Debug overlay, **Saves** tab:

- **Save** writes a new slot for the current scene
- **Load** restores the selected row (remount + restore)
- The delete control on each row calls `SaveStore.remove`
- **List** shows slots filtered to `scene.constructor.name`

## Joints + LiquidFun + Decals

Logical payload (after decode) includes:

- `entities[]` — one table per entity type: `typeName`, `indices` (a Uint32Array of the entities' indices when saved, which joints, entity-id fields and camera follow are remapped from) and `components[]`, each with its `name`, `fingerprint` and `fields[]` (`name`, `length` elements per entity, `entityId`, and `values`, a typed array of the field's own kind). Plain data: a table crosses `postMessage` as it is, and its arrays are transferable
- `joints[]` — full SoA dump via `Joint.serializeActive()`, recreated after entity spawn
- `liquidFun` — typed-array snapshot from the physics worker; `null` when the scene has no LiquidFun
- `decals` — optional sparse DECALS tilemap (`tiles[]` with `fmt: 'deflate'|'raw'` + `bytes: Uint8Array`), premultiplied RGBA8 read back from the GPU through the Pixi worker, empty tiles left out. A save made by a GPU-loss restart, or while the GPU is lost, carries no decals (warned once)

A load copies what it sends to the workers, so the payload stays whole: a checkpoint kept in memory can be loaded as many times as the game likes.

LiquidFun WASM source: the sibling `Box2d_3.2_C_-_liquidfun` tree (`wasm_wrapper.c` + `lf_particle_system.c`). Rebuild with `weedjs\build_for_weed.bat`.

## Limits

- **Joints:** the active Weed joint pool is saved and restored (distance, revolute, prismatic, weld) with entity-index remapping. A Box2D contact manifold dump is not saved.
- **LiquidFun:** particle pos/vel/flags, lifespans (after a load a particle dies when it would have died anyway, and a fading one goes on from the alpha it had), each particle's viscous scale, render tint/texture/scale/alpha, plus group slots, per-particle `groupIndex` / elastic `restOffset`, and spring/barrier pair graphs.
- **Decals:** sparse non-empty DECALS tiles, each tile's premultiplied RGBA8 bytes read back from the GPU through the Pixi worker (empty tiles left out) and deflated (the browser's CompressionStream, exact, several tiles at a time); a save kept in memory (`decalsCompressed: false`) keeps them raw; layout mismatch skips restore. A GPU-loss save, or one made while the GPU is lost, carries no decals, and the restart comes back with a clean floor (warned once).
- **Shared resources:** the whole SAB for each bound class. A missing name or a different byte length skips that resource. Applied before logic0 restores the entities (so restore-time `onDespawned` / `onSpawned` hooks read the saved values) and again after it, so the load ends on exactly the saved bytes whatever those hooks wrote (a kill counter in `onDespawned` does not drift on every load).
- **Chains, extra fixtures, custom meshes:** only for entities that are in the save. Restore writes them onto the new entity index. A saved entity with no chain, no extra fixtures, or no custom mesh has that data cleared, so an `onSpawned` default does not survive a save that removed it.
- **Nav:** walkability only. Flow fields and paths are caches and are invalidated. A width, height, or cell-size mismatch skips the grid. Applied before and again after the entity restore, like shared resources. A `REBUILD_FROM_INDICES` posted from `create()` has already run; one posted from `onLoadGame` replaces the restored grid.
- **Time:** `Time.scale`, including `0`, and the sim clock: a load sets `Time.simNowMs` to the saved time and the clock goes on from there, so a time a game stamped from it (a weapon's last shot, when a cooldown ends) keeps its meaning after a load. Stamp game times from `Time.simNowMs`, not `performance.now()`: a new page's `performance.now()` starts again near 0, and a saved stamp from the old page then lies in the future (a cooldown that lasts until the new clock catches up). A save with no TIME section (the clock was unbound) leaves the new scene clock at scale `1` and time 0.
- **Tweens:** active slots. Paint and xy slots remap their entity. Zoom slots do not. A paint or xy target that was not restored is dropped.
- **What your game lists in another order after an update:** a column holds a character, a clip, an action, a layer, a sprite, a texture or an FSM state by its place in the list you declare it in (`assets`, `config.layers`, `static states`). A save holds their names too (NAMES), and a load finds each one by its name, so you can add, drop and reorder all of them between two versions of a game and an older save shows the same things. This covers the liquid's texture and layers, a mesh's texture, a shadow's own frame and a light's glow layer.
  - The name is what counts: a thing you rename is one the save no longer finds.
  - What is gone is not swapped for another: a character, a sprite or a texture is not drawn (the entity is there, hidden until you give it a sprite), a clip gives way to its character's first, a layer to `entities` and a state to its FSM's `initial`. One warning names them all.
  - A number of these that you keep yourself (in a column of your own component, in a shared resource, in what `onSaveGame` returns) is saved as it is: keep the name, or set it again in `onLoadGame`. `Collider.collisionLayer` and `collisionMask` are your own numbers.
- No decoration / particle / bullet / playing-sound dumps.
- Schema fingerprint mismatch warns once per type and component and applies best-effort: each saved field goes to the live field of the same name, as bits when its kind and length did not change, value by value (as far as both go) when they did. Adding `entityId: true` changes the fingerprint.
- Cross-scene load is rejected (`payload.sceneName` must match).
- Only format version `12` is accepted; any other version throws, naming it.
