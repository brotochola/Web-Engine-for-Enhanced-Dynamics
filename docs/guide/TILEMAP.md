# TileMap API

SAB-backed Tiled tilemap data accessible from any thread, with allocation-free query helpers for hot paths.

---

## Overview

TileMap loads [Tiled](https://www.mapeditor.org/) JSON tilemaps and backs their tile data with `SharedArrayBuffer`. All workers share the same tile memory instead of receiving cloned map payloads. Tile data is written once at scene load and is immutable after that.

Architecture mirrors `layer.js`: static registry + lightweight facade instances.

---

## Scene Config

Tilemaps are declared in the scene's `assets.tilemaps` config:

```javascript
assets: {
  tilemaps: {
    myTilemap: {
      json: '/assets/maps/overworld.json',
      png: '/assets/maps/overworld_tileset.png',
    },
    dungeon: {
      json: '/assets/maps/dungeon.json',
      png: '/assets/maps/dungeon_tiles.png',
      heightMap: { png: '/assets/maps/dungeon_tiles_height.png', maxHeight: 4 }, // optional: the floor's relief in the light
    },
  },
}
```

`json` is the map as Tiled exports it, with its Tile Layer Format set to CSV and Infinite off (the other formats log an error and the tilemap is left out). `png` is the tileset picture (the map's `tilesets[0]`), without margin or spacing between its tiles; the tileset can be embedded in the map or a `.tsx` of its own (the columns then come from the picture's width). Layers inside Tiled's groups load too, by their own names, and a hidden or faded group hides or fades them. A map the layer cannot draw as Tiled does (isometric, a tileset with a margin or spacing, tiles from a second tileset) logs a warning that says which; its queries work. With lighting on, a tilemap layer under the entities is lit in relief when its entry brings a twin of the tileset: `heightMap` (WeedJS's R·256 + G in 1/64 px, or `{ png, maxHeight }`, a greyscale picture whose white is `maxHeight` px) or `normalMap` (RGB, green up). The tilemap worker turns it into the tileset's normals at load (a Sobel of the heights inside each tile), and the tiles' flips turn them. The bible's "A floor in relief" says how it is drawn and when it shows; the Floor Relief demo (`demos/floorReliefScene/`) has a tilemap with each.

The engine loads each tilemap off the page's main thread while the scene starts: the JSON is fetched as bytes and a tilemap worker parses it and lays its tile layers out in a SharedArrayBuffer (`TileMap.buffersFromTiled`), while the tileset PNG is fetched and decoded; the page then builds its TileMaps over those buffers (`TileMap.initializeFromBuffers`), as the workers do. Workers receive the SAB references at init time via `AbstractWorker`.

---

## Querying Tile Data

### Direct Property Access (hot path, zero lookups)

After initialization, tilemaps are assigned as static properties on `TileMap`, and layers as instance properties on each tilemap. Use this form in hot loops:

```javascript
// Direct property chain -- three hidden-class reads + one method call
TileMap.myTilemap.sidewalk.getTileId(entity.x, entity.y);
TileMap.myTilemap.walls.hasTile(bullet.x, bullet.y);
```

If a tilemap or layer name collides with an existing class/instance property, the direct property is silently skipped. Fall back to `get()` / `getLayer()` in that case.

### Dictionary Lookup (dynamic names)

```javascript
// By name -- dictionary hash lookup
const tilemap = TileMap.get('myTilemap');
const layer = tilemap.getLayer('sidewalk');
const gid = layer.getTileId(worldX, worldY);
```

### Convenience Methods

```javascript
const tilemap = TileMap.myTilemap;

// First non-zero GID across all layers at world coords
tilemap.getTileId(worldX, worldY);

// GID from a specific layer
tilemap.getTileId(worldX, worldY, 'walls');

// All layers at once -- returns pre-allocated object, zero GC pressure
// { sidewalk: 0, walls: 42, grass: 7 }
const ids = tilemap.getAllTileIds(worldX, worldY);

// Coordinate conversion with caller-owned output objects. Create tile and world once
// (module scope or onSpawned), not inside tick(), or the call allocates every frame.
const tile = { tileX: 0, tileY: 0 };
const world = { x: 0, y: 0 };
tilemap.worldToTile(worldX, worldY, tile);
tilemap.tileToWorld(tile.tileX, tile.tileY, world);
```

### TileMapLayer Methods

```javascript
const layer = TileMap.myTilemap.grass;

layer.getTileId(worldX, worldY); // GID at world pixel coords (0 = empty)
layer.getTileIdAt(tileX, tileY); // GID at tile grid coords
layer.hasTile(worldX, worldY); // true if GID != 0
layer.hasTileAt(tileX, tileY); // true if GID != 0
```

---

## Listing Layers

```javascript
const tilemap = TileMap.myTilemap;

tilemap.getLayerNames(); // ['grass', 'sidewalk', 'walls']
tilemap.getLayers(); // TileMapLayer[]
```

---

## Tilemap Properties

| Property     | Type   | Description                                                         |
| ------------ | ------ | ------------------------------------------------------------------- |
| `name`       | string | Tilemap ID from scene config                                        |
| `id`         | number | Internal numeric ID                                                 |
| `mapWidth`   | number | Map width in tiles                                                  |
| `mapHeight`  | number | Map height in tiles                                                 |
| `tileWidth`  | number | Tile width in pixels                                                |
| `tileHeight` | number | Tile height in pixels                                               |
| `widthPx`    | number | Map width in pixels (`mapWidth * tileWidth`)                        |
| `heightPx`   | number | Map height in pixels (`mapHeight * tileHeight`)                     |
| `tilesets`   | Array  | Tileset metadata (`firstgid`, `columns`, `tileWidth`, `tileHeight`) |

## TileMapLayer Properties

| Property     | Type       | Description                           |
| ------------ | ---------- | ------------------------------------- |
| `name`       | string     | Layer name from Tiled                 |
| `data`       | Int32Array | Raw tile GIDs (SAB-backed, read-only) |
| `mapWidth`   | number     | Map width in tiles                    |
| `mapHeight`  | number     | Map height in tiles                   |
| `tileWidth`  | number     | Tile width in pixels                  |
| `tileHeight` | number     | Tile height in pixels                 |
| `visible`    | boolean    | Layer visibility from Tiled           |
| `opacity`    | number     | Layer opacity 0..1 from Tiled         |

---

## GID Format

Tile GIDs follow the Tiled convention. The top 3 bits encode flip flags:

| Bit | Hex          | Flag                         |
| --- | ------------ | ---------------------------- |
| 31  | `0x80000000` | Horizontal flip              |
| 30  | `0x40000000` | Vertical flip                |
| 29  | `0x20000000` | Diagonal flip (90° rotation) |

Strip flags to get the base tile ID: `gid & 0x1FFFFFFF`. A GID of `0` means empty (no tile).

The `data` array stores raw GIDs with flags intact. `getTileId()` / `getTileIdAt()` return raw GIDs. Use bitmask operations if you need the base tile index.

---

## Rendering (Pixi Worker)

The pixi worker uploads each Tiled layer once as **GID pages** (RGBA8, 2048 tiles on a side — WebGL2’s portable max texture size). Each page is a world-space quad plus a nearest GID texture. The parent `Container` still gets camera / zoom / parallax; children stay in map-local pixels.

On `Layer.ground.setTilemap` / config `kind: LAYER_KIND.TILEMAP`:

1. Pack each visible layer (`options.layers` filters names) through [`src/render/tilemapGid.js`](../../src/render/tilemapGid.js).
2. Create one `Mesh` per page with the native shader (`tilemapGid` GLSL or WGSL, same contract).
3. Every frame only the camera matrix moves. The fragment does `world → tile → texelFetch(GID) → atlas UV` (Tiled H/V/D flags, 0.5 px inset). Empty GID `0` discards.

There is no chunk stream and no `renderer.tilemapCull`. `config.renderer.tilemapCull` is ignored if a scene still sends it.

Both `renderer.backend: 'webgl'` and `'webgpu'` use the same paging and unpack. Tileset PNGs stay out of the BigAtlas (linear + clamp on their own `ImageSource`). The GID page stays nearest. v1 uses `tilesets[0]` only; Tiled animations and live SAB writes are not implemented.

---

## Memory Layout

One `SharedArrayBuffer` per tilemap. All tile layers are packed contiguously:

```
SAB for "myTilemap":
  Layer 0: Int32[mapWidth * mapHeight]  (e.g. "grass")
  Layer 1: Int32[mapWidth * mapHeight]  (e.g. "sidewalk")
  Layer 2: Int32[mapWidth * mapHeight]  (e.g. "walls")
```

Each `TileMapLayer.data` is an `Int32Array` view into the corresponding region. `Int32` (not `Uint32`) because Tiled GIDs with flip flags set use the sign bit.

**Example sizes** for a 100x100 tile map with 3 layers: `100 * 100 * 3 * 4 = 120,000 bytes` (117 KB).

---

## Lifecycle

| Phase                   | Thread      | What Happens                                                                                |
| ----------------------- | ----------- | ------------------------------------------------------------------------------------------- |
| Scene start             | Tilemap worker | Parses the Tiled JSON, lays the tile layers out in a SAB (`TileMap.buffersFromTiled`)    |
| Scene start             | Main        | Decodes the tileset PNG; `TileMap.initializeFromBuffers` builds the page's TileMaps        |
| Worker init             | All workers | `TileMap.initializeFromBuffers(data.tilemapData)` creates Int32Array views over shared SABs |
| Runtime                 | Any thread  | `TileMap.myTilemap.grass.getTileId(x, y)` reads directly from SAB                           |
| Scene `destroy()`       | Main        | `TileMap.reset()` clears registry and releases SAB references                               |

---

## Static API

| Method                                         | Description                                              |
| ---------------------------------------------- | -------------------------------------------------------- |
| `TileMap.get(name)`                            | Get tilemap by name (dictionary lookup)                  |
| `TileMap.getById(id)`                          | Get tilemap by numeric ID                                |
| `TileMap.getAll()`                             | Get all registered tilemaps                              |
| `TileMap.buffersFromTiled(json, id, index)`    | Any thread: a Tiled map's tile layers in one SAB, and their metadata |
| `TileMap.initializeFromLoaded(loadedTilemaps)` | Main thread: the same from Tiled JSON already parsed (no worker) |
| `TileMap.initializeFromBuffers(data)`          | Workers: create views over shared SABs                   |
| `TileMap.getSerializableData()`                | Main thread: package SABs + metadata for worker transfer |
| `TileMap.reset()`                              | Scene cleanup: clear registry, release SAB references    |

---

## Performance Notes

- **Zero allocation queries**: `getAllTileIds()` returns a borrowed pre-allocated object; copy values if you need to store them. `worldToTile()` and `tileToWorld()` require caller-owned output objects so stored references stay safe.
- **Direct property access**: `TileMap.myTilemap.sidewalk` is a V8 hidden-class property read. No dictionary lookup, no string hashing.
- **No Atomics**: Tile data is immutable after init. Plain typed array reads are sufficient.
- **Tileset images not in BigAtlas**: the GID shader samples the tileset `ImageSource` with its own UVs. Merging tileset PNGs into the BigAtlas would fight those UVs for no gain.
