import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../../tests/helpers/registerWebRoot.mjs';

// DX-FLOORNORMALS's demo (demos/floorReliefScene/): its floors are declared the ways the engine reads (a normalFragment,
// a tilemap's normalMap or heightMap, the terrace's four ways on one tilemap, a tiling and a static layer's maps), their
// files are there and line up with the zones, the engine finds real relief in the maps, the heights the page makes from
// the terrace's tileset follow its relief, and the watchman's beam meets the floor where he aims. The engine's side is
// tested in tests/node/floorNormals.test.js and tests/node/floorPictureNormals.test.js.

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { FloorReliefScene } = await import('../floorReliefScene/floorReliefScene.js');
const { Watchman, roundAimAt, FLASHLIGHT, ART_FLOOR_SCALE_Y } = await import('../floorReliefScene/watchman.js');
const {
  ZONES, ZONE_W, WORLD_W, WORLD_H, GARDEN_TILE, TERRACE_TILE, TERRACE_MAX_HEIGHT, TERRACE_BROWSER_MAX_HEIGHT, SIDEWALK_MAX_HEIGHT, SIDEWALK_TILE,
  TERRACE_WAYS, FLOORS, zoneAt,
} = await import('../floorReliefScene/floorLayout.js');
const { tilemapHasMaps, tilemapMapsProblem, floorHeightSpec, tilesetNormalPage, pictureNormalPage } = await import(
  '../../src/render/floorNormals.js'
);
const { layerFloorMapsProblem, layerBringsFloorMaps } = await import('../../src/core/floorPictureLoad.js');
const { heightsFromTileset } = await import('../floorReliefScene/browserHeights.js');
const { LAYER_KIND } = await import('../../src/util/configDefaults.js');
const { decodePng } = await import('../lightBenchScene/tools/png.mjs');

const onDisk = (url) => join(root, url.replace(/^\//, ''));
const png = (url) => decodePng(readFileSync(onDisk(url)));
const { config, assets } = FloorReliefScene;
const zoneIndex = (key) => ZONES.findIndex((z) => z.key === key);

test('the three zones bring their relief their ways, each tilemap with a flat twin for R', () => {
  assert.deepEqual(ZONES.map((z) => z.key), ['street', 'terrace', 'garden']);
  const street = config.layers.street.shader;
  assert.deepEqual(Object.keys(street.normalFragment).sort(), ['webgl', 'webgpu']);
  assert.deepEqual(street.worldRect, { width: ZONE_W, height: WORLD_H }, 'a worldRect starts at the corner: the left zone exactly');
  assert.equal(zoneIndex('street'), 0);
  const { terrace, garden, terraceFlat, gardenFlat } = assets.tilemaps;
  for (const [name, entry] of Object.entries(assets.tilemaps)) assert.equal(tilemapMapsProblem(name, entry), null, name);
  assert.ok(typeof terrace.normalMap === 'string' && floorHeightSpec(terrace) === null);
  assert.deepEqual(floorHeightSpec(garden), { url: garden.heightMap.png, maxHeight: 4 });
  assert.ok(!tilemapHasMaps(terraceFlat) && !tilemapHasMaps(gardenFlat), 'the twins bring no maps');
  assert.deepEqual([terraceFlat.json, terraceFlat.png], [terrace.json, terrace.png]);
  assert.deepEqual([gardenFlat.json, gardenFlat.png], [garden.json, garden.png]);
  for (const name of ['terrace', 'terraceFlat', 'garden', 'gardenFlat']) assert.equal(config.layers[name].tilemap, name);
});

test("the terrace's four ways are one tilemap: an artist's normalMap, the engine's heightMap, the page's, none", () => {
  assert.deepEqual(TERRACE_WAYS.map((w) => w.key), ['artist', 'engine', 'browser', 'flat']);
  const [artist, engine, browser, flat] = TERRACE_WAYS.map((w) => assets.tilemaps[w.layer]);
  for (const way of TERRACE_WAYS) {
    assert.equal(config.layers[way.layer].tilemap, way.layer, way.key);
    assert.equal(config.layers[way.layer].zIndex, config.layers.terrace.zIndex, way.key);
    const entry = assets.tilemaps[way.layer];
    assert.deepEqual([entry.json, entry.png], [artist.json, artist.png], `${way.key}: the same tilemap`);
    assert.ok(way.title && way.api && way.note && way.label, way.key);
  }
  assert.ok(typeof artist.normalMap === 'string' && floorHeightSpec(artist) === null);
  assert.deepEqual(floorHeightSpec(engine), { url: engine.heightMap.png, maxHeight: TERRACE_MAX_HEIGHT });
  assert.ok(engine.heightMap.png.endsWith('terrace_height.png') && engine.normalMap === undefined);
  // Out of a page (here, and in the engine's workers) the page's heights are the shipped ones' URL.
  assert.deepEqual(floorHeightSpec(browser), { url: engine.heightMap.png, maxHeight: TERRACE_BROWSER_MAX_HEIGHT });
  assert.ok(!tilemapHasMaps(flat));
  assert.ok(artist.normalMap.endsWith(TERRACE_WAYS[0].api.match(/'([^']+)'/)[1]), 'the HUD names the map shipped');
  assert.ok(TERRACE_WAYS[1].api.includes(`maxHeight: ${TERRACE_MAX_HEIGHT}`) && TERRACE_WAYS[2].api.includes(`maxHeight: ${TERRACE_BROWSER_MAX_HEIGHT}`));
});

test("F's floors: a tiling layer with a heightMap, a static picture with a normalMap, each with a flat twin", () => {
  assert.deepEqual(FLOORS.map((f) => f.key), ['zones', 'sidewalk', 'plaza']);
  const { sidewalk, sidewalkFlat, plaza, plazaFlat } = config.layers;
  assert.equal(sidewalk.kind, LAYER_KIND.TILING);
  assert.equal(plaza.kind, LAYER_KIND.STATIC);
  assert.deepEqual(sidewalk.heightMap, { png: '/demos/floorReliefScene/assets/sidewalk_height.png', maxHeight: SIDEWALK_MAX_HEIGHT });
  assert.equal(plaza.normalMap, '/demos/floorReliefScene/assets/plaza_n.png');
  for (const [name, layer] of Object.entries({ sidewalk, sidewalkFlat, plaza, plazaFlat })) {
    assert.equal(layerFloorMapsProblem(name, layer, assets.textures), null, name);
    assert.equal(typeof assets.textures[layer.texture], 'string', name);
  }
  assert.ok(!layerBringsFloorMaps(sidewalkFlat) && !layerBringsFloorMaps(plazaFlat), 'the twins bring no maps');
  assert.deepEqual([sidewalkFlat.kind, sidewalkFlat.texture], [sidewalk.kind, sidewalk.texture]);
  assert.deepEqual([plazaFlat.kind, plazaFlat.texture], [plaza.kind, plaza.texture]);
  for (const floor of FLOORS.slice(1)) {
    assert.ok(config.layers[floor.relief] && config.layers[floor.flat], floor.key);
    assert.ok(floor.title && floor.api && floor.note, floor.key);
  }
  // The engine's layer cap: four built-in layers and the scene's.
  assert.ok(Object.keys(config.layers).length + 4 <= 16, `${Object.keys(config.layers).length} layers`);
});

test('every file the scene names is there', () => {
  const urls = [
    ...Object.values(config.layers.street.shader.fragment),
    ...Object.values(config.layers.street.shader.normalFragment),
    ...Object.values(assets.tilemaps).flatMap((e) => [e.json, e.png, e.normalMap, e.heightMap?.png]).filter(Boolean),
    ...Object.values(assets.spritesheets).flatMap((e) => [e.json, e.png, e.heightMap, e.normalMap]),
    ...Object.values(assets.textures),
    ...Object.values(config.layers).flatMap((l) => [l.normalMap, l.heightMap?.png]).filter(Boolean),
  ];
  for (const url of urls) assert.ok(existsSync(onDisk(url)), url);
});

test('each tilemap covers its own zone whole and nothing else, its maps twins of its tileset', () => {
  for (const [key, tile] of [['terrace', TERRACE_TILE], ['garden', GARDEN_TILE]]) {
    const entry = assets.tilemaps[key];
    const map = JSON.parse(readFileSync(onDisk(entry.json), 'utf8'));
    assert.deepEqual([map.width * map.tilewidth, map.height * map.tileheight], [WORLD_W, WORLD_H], key);
    assert.equal(map.tilewidth, tile);
    const zone = zoneIndex(key);
    for (let r = 0; r < map.height; r++) {
      for (let c = 0; c < map.width; c++) {
        const any = map.layers.some((l) => l.data[r * map.width + c] !== 0);
        assert.equal(any, zoneAt((c + 0.5) * tile) === zone, `${key} cell ${c},${r}`);
      }
    }
    const tileset = png(entry.png);
    const twin = png(entry.normalMap || entry.heightMap.png);
    assert.deepEqual([twin.width, twin.height], [tileset.width, tileset.height], `${key}'s map is its tileset's size`);
  }
  const heights = png(assets.tilemaps.terraceHeights.heightMap.png);
  assert.deepEqual([heights.width, heights.height], [png(assets.tilemaps.terrace.png).width, png(assets.tilemaps.terrace.png).height]);
});

test("the tiling and the static floor's maps are their pictures' size; the plaza's is the world's", () => {
  const sidewalk = png(assets.textures.sidewalk);
  assert.deepEqual([sidewalk.width, sidewalk.height], [SIDEWALK_TILE * 2, SIDEWALK_TILE * 2]);
  const sidewalkHeights = png(config.layers.sidewalk.heightMap.png);
  assert.deepEqual([sidewalkHeights.width, sidewalkHeights.height], [sidewalk.width, sidewalk.height]);
  const plaza = png(assets.textures.plaza);
  assert.deepEqual([plaza.width, plaza.height], [WORLD_W, WORLD_H], 'a static layer shows its picture at its own size');
  const plazaNormals = png(config.layers.plaza.normalMap);
  assert.deepEqual([plazaNormals.width, plazaNormals.height], [WORLD_W, WORLD_H]);
});

/** The engine's normal page of a tilemap entry, as it loads one. */
function tilemapPage(entry, tile) {
  const color = png(entry.png);
  const spec = floorHeightSpec(entry);
  const page = tilesetNormalPage({
    color: color.data,
    normalMap: entry.normalMap ? png(entry.normalMap).data : null,
    heightMap: spec ? png(spec.url).data : null,
    maxHeight: spec ? spec.maxHeight : 0,
    width: color.width,
    height: color.height,
    tileWidth: tile,
    tileHeight: tile,
  });
  return { page, width: color.width, height: color.height };
}

/** The engine's normal page of a tiling or static layer, as it loads one. */
function layerPage(layer) {
  const color = png(assets.textures[layer.texture]);
  const spec = floorHeightSpec(layer);
  const page = pictureNormalPage({
    color: color.data,
    normalMap: layer.normalMap ? png(layer.normalMap).data : null,
    heightMap: spec ? png(spec.url).data : null,
    maxHeight: spec ? spec.maxHeight : 0,
    width: color.width,
    height: color.height,
    wrap: layer.kind === LAYER_KIND.TILING,
  });
  return { page, width: color.width, height: color.height };
}

test('the engine finds relief in every map: normals that lean, around the floor\'s up', () => {
  const pages = {
    terrace: tilemapPage(assets.tilemaps.terrace, TERRACE_TILE),
    terraceHeights: tilemapPage(assets.tilemaps.terraceHeights, TERRACE_TILE),
    garden: tilemapPage(assets.tilemaps.garden, GARDEN_TILE),
    sidewalk: layerPage(config.layers.sidewalk),
    plaza: layerPage(config.layers.plaza),
  };
  for (const [key, { page, width, height }] of Object.entries(pages)) {
    const color = { width, height };
    let opaque = 0;
    let leaning = 0;
    let sumZ = 0;
    for (let p = 0; p < color.width * color.height; p++) {
      if (page[p * 4 + 3] === 0) continue;
      opaque++;
      const nx = page[p * 4] / 127.5 - 1;
      const ny = page[p * 4 + 1] / 127.5 - 1;
      sumZ += page[p * 4 + 2] / 127.5 - 1;
      if (Math.sqrt(nx * nx + ny * ny) > 0.25) leaning++;
    }
    assert.ok(opaque > 0.5 * color.width * color.height, `${key}: ${opaque} opaque texels`);
    assert.ok(leaning > 0.1 * opaque, `${key}: ${leaning} of ${opaque} texels lean more than 0.25`);
    assert.ok(sumZ / opaque > 0.85, `${key}: mean up ${sumZ / opaque}`);
  }
});

test("the engine's normals from the terrace's heights are the artist's normals, near enough", () => {
  const artist = tilemapPage(assets.tilemaps.terrace, TERRACE_TILE).page;
  const engine = tilemapPage(assets.tilemaps.terraceHeights, TERRACE_TILE).page;
  let dot = 0;
  const n = artist.length / 4;
  for (let p = 0; p < n; p++) {
    let d = 0;
    for (let k = 0; k < 3; k++) d += (artist[p * 4 + k] / 127.5 - 1) * (engine[p * 4 + k] / 127.5 - 1);
    dot += d;
  }
  assert.ok(dot / n > 0.97, `mean cosine ${dot / n}`);
});

test("the page's heights from the terrace's tileset follow its relief, each tile on its own", () => {
  const color = png(assets.tilemaps.terrace.png);
  const made = heightsFromTileset(color.data, color.width, color.height, TERRACE_TILE);
  const truth = png(assets.tilemaps.terraceHeights.heightMap.png).data;
  // Pearson's r between the heights made from the colour and the tool's own.
  const n = color.width * color.height;
  let sa = 0;
  let sb = 0;
  for (let p = 0; p < n; p++) {
    sa += made[p * 4];
    sb += truth[p * 4];
  }
  const ma = sa / n;
  const mb = sb / n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let p = 0; p < n; p++) {
    const a = made[p * 4] - ma;
    const b = truth[p * 4] - mb;
    cov += a * b;
    va += a * a;
    vb += b * b;
  }
  const r = cov / Math.sqrt(va * vb);
  assert.ok(r > 0.5, `r = ${r}`);
  for (let p = 0; p < n; p++) assert.ok(made[p * 4] === made[p * 4 + 1] && made[p * 4 + 3] === 255);
  // A pixel changed in one tile changes no height in the tile beside it.
  const changed = Uint8ClampedArray.from(color.data);
  const x = TERRACE_TILE; // the second tile's first column
  for (let y = 0; y < TERRACE_TILE; y++) changed.fill(0, (y * color.width + x) * 4, (y * color.width + x) * 4 + 3);
  const again = heightsFromTileset(changed, color.width, color.height, TERRACE_TILE);
  for (let y = 0; y < TERRACE_TILE; y++) {
    for (let i = 0; i < TERRACE_TILE; i++) assert.equal(again[(y * color.width + i) * 4], made[(y * color.width + i) * 4], `${i}, ${y}`);
  }
});

test("the watchman's beam meets the floor where he aims, from his hand", () => {
  const stand = {
    x: 500,
    y: 400,
    aim: Float64Array.of(650, 300),
    lightEmitter: {},
    directionalSprite: {},
  };
  Watchman.prototype.aimLight.call(stand);
  const light = stand.lightEmitter;
  // On the floor (the picture's y over floorScaleY), from the bulb, along the cone's axis to the floor.
  const reach = FLASHLIGHT.elevation / Math.tan(light.tilt);
  const hitX = stand.x + light.offsetX + Math.cos(light.direction) * reach;
  const hitY = stand.y + light.offsetY + Math.sin(light.direction) * reach * ART_FLOOR_SCALE_Y;
  assert.ok(Math.abs(hitX - 650) < 0.01 && Math.abs(hitY - 300) < 0.01, `${hitX}, ${hitY}`);
  assert.ok(light.tilt > 0 && light.tilt < Math.PI / 4, 'a low beam');
  assert.ok(Math.abs(Math.hypot(light.offsetX, light.offsetY / ART_FLOOR_SCALE_Y) - 12) < 1e-9, 'the bulb a hand ahead');
});

test('his round without a mouse keeps to the world and crosses all three floors', () => {
  const at = new Float64Array(2);
  const zones = new Set();
  for (let t = 0; t < 120; t += 0.25) {
    roundAimAt(t, at);
    assert.ok(at[0] > 0 && at[0] < WORLD_W && at[1] > 0 && at[1] < WORLD_H, `${t}: ${at[0]}, ${at[1]}`);
    zones.add(zoneAt(at[0]));
  }
  assert.equal(zones.size, 3);
});
