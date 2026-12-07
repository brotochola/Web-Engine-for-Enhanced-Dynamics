import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../../tests/helpers/registerWebRoot.mjs';

// DX-FLOORNORMALS's demo (demos/floorReliefScene/): its three floors are declared the ways the engine reads (a
// normalFragment, a normalMap, a heightMap), their files are there and line up with the zones, the engine finds real
// relief in the maps, and the watchman's beam meets the floor where he aims. The engine's side is tested in
// tests/node/floorNormals.test.js.

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { FloorReliefScene } = await import('../floorReliefScene/floorReliefScene.js');
const { Watchman, roundAimAt, FLASHLIGHT, ART_FLOOR_SCALE_Y } = await import('../floorReliefScene/watchman.js');
const { ZONES, ZONE_W, WORLD_W, WORLD_H, GARDEN_TILE, TERRACE_TILE, zoneAt } = await import('../floorReliefScene/floorLayout.js');
const { tilemapHasMaps, tilemapMapsProblem, floorHeightSpec, tilesetNormalPage } = await import('../../src/render/floorNormals.js');
const { decodePng } = await import('../lightBenchScene/tools/png.mjs');

const onDisk = (url) => join(root, url.replace(/^\//, ''));
const png = (url) => decodePng(readFileSync(onDisk(url)));
const { config, assets } = FloorReliefScene;
const zoneIndex = (key) => ZONES.findIndex((z) => z.key === key);

test('the three floors bring their relief the three ways, each tilemap with a flat twin for R', () => {
  assert.deepEqual(ZONES.map((z) => z.key), ['street', 'terrace', 'garden']);
  const street = config.layers.street.shader;
  assert.deepEqual(Object.keys(street.normalFragment).sort(), ['webgl', 'webgpu']);
  assert.deepEqual(street.worldRect, { width: ZONE_W, height: WORLD_H }, 'a worldRect starts at the corner: the left zone exactly');
  assert.equal(zoneIndex('street'), 0);
  const { terrace, garden, terraceFlat, gardenFlat } = assets.tilemaps;
  for (const [name, entry] of Object.entries(assets.tilemaps)) assert.equal(tilemapMapsProblem(name, entry), null, name);
  assert.ok(typeof terrace.normalMap === 'string' && floorHeightSpec(terrace) === null);
  assert.deepEqual(floorHeightSpec(garden), { url: garden.heightMap.png, gray: 4 });
  assert.ok(!tilemapHasMaps(terraceFlat) && !tilemapHasMaps(gardenFlat), 'the twins bring no maps');
  assert.deepEqual([terraceFlat.json, terraceFlat.png], [terrace.json, terrace.png]);
  assert.deepEqual([gardenFlat.json, gardenFlat.png], [garden.json, garden.png]);
  for (const name of ['terrace', 'terraceFlat', 'garden', 'gardenFlat']) assert.equal(config.layers[name].tilemap, name);
});

test('every file the scene names is there', () => {
  const urls = [
    ...Object.values(config.layers.street.shader.fragment),
    ...Object.values(config.layers.street.shader.normalFragment),
    ...Object.values(assets.tilemaps).flatMap((e) => [e.json, e.png, e.normalMap, e.heightMap?.png]).filter(Boolean),
    ...Object.values(assets.spritesheets).flatMap((e) => [e.json, e.png, e.heightMap, e.normalMap]),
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
});

test('the engine finds relief in both maps: normals that lean, around the floor\'s up', () => {
  for (const key of ['terrace', 'garden']) {
    const entry = assets.tilemaps[key];
    const color = png(entry.png);
    const spec = floorHeightSpec(entry);
    const page = tilesetNormalPage({
      color: color.data,
      normalMap: entry.normalMap ? png(entry.normalMap).data : null,
      heightMap: spec ? png(spec.url).data : null,
      gray: spec ? spec.gray : 0,
      width: color.width,
      height: color.height,
      tileWidth: key === 'terrace' ? TERRACE_TILE : GARDEN_TILE,
      tileHeight: key === 'terrace' ? TERRACE_TILE : GARDEN_TILE,
    });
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
