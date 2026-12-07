// The garden zone's tilemap (demos/floorReliefScene/assets/garden.json): Predator's tileset (demos/img/tilemap/2.png)
// laid out as a garden on the world's right third (floorLayout.js), the rest of the map empty. Run from anywhere:
//   node demos/floorReliefScene/tools/makeGardenMap.mjs
//
// The tileset is 6 x 2 blocks of 4 x 6 tiles, one terrain each. A block (sand aside, which is all fill) holds a small
// round patch (its top-left 2 x 2 tiles), a square of fill (top-right 2 x 2) that repeats seamlessly, and a big round patch
// (the 4 x 4 below). Round patches are see-through outside their outline, so they sit on whatever is drawn under them;
// Tiled holds one tile per cell and layer, so patches that overlap go on layers of their own.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GARDEN_TILE, WORLD_H, WORLD_W, ZONE_W, ZONES } from '../floorLayout.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT = path.resolve(here, '../assets/garden.json');

const MAP_W = WORLD_W / GARDEN_TILE; // the whole world, so the map lines up with the other zones
const MAP_H = WORLD_H / GARDEN_TILE;
const ZONE_COLS = ZONE_W / GARDEN_TILE;
/** The garden's first map column: its zone's left edge. */
const FIRST_COL = ZONES.findIndex((z) => z.key === 'garden') * ZONE_COLS;
const TILESET_COLS = 24;

// The blocks, by [column, row] in the tileset.
const SAND = [0, 0];
const OLIVE = [1, 0];
const STONES = [2, 0];
const YELLOW = [3, 0];
const POND = [0, 1];
const MOSS = [1, 1];
const LEAVES = [2, 1];
const GREEN = [3, 1];
const LIME = [5, 1];

/** The gid (1-based tile number) of tile (tx, ty) inside a block. */
const gid = ([bx, by], tx, ty) => (by * 6 + ty) * TILESET_COLS + bx * 4 + tx + 1;

const layers = [];
function layer(name) {
  const data = new Array(MAP_W * MAP_H).fill(0);
  layers.push({ name, data });
  const set = (c, r, g) => {
    // c is a column inside the zone: the garden keeps to it.
    if (c < 0 || r < 0 || c >= ZONE_COLS || r >= MAP_H) return;
    data[r * MAP_W + FIRST_COL + c] = g;
  };
  return {
    set,
    /**
     * A block's fill square repeated over a cell, so neighbours join. `shift` 1 moves the squares by a tile: the fill
     * squares' corners have a see-through pixel or two, and a second fill shifted under the first covers them.
     */
    fill(c, r, block, shift = 0) {
      if (block === SAND) set(c, r, gid(SAND, c % 4, r % 6));
      else set(c, r, gid(block, 2 + ((c + shift) % 2), (r + shift) % 2));
    },
    small(c, r, block) {
      for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) set(c + x, r + y, gid(block, x, y));
    },
    big(c, r, block) {
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) set(c + x, r + y, gid(block, x, 2 + y));
    },
  };
}

// Grass all over, then things lying in it: ponds, paved patches, fallen leaves, other grasses, and stepping stones down
// the middle. Every patch is a whole picture with its own outline, so none overlaps another.
const ground = layer('ground');
const grass = layer('grass');
const patches = layer('patches');
const steps = layer('stepping stones');

for (let r = 0; r < MAP_H; r++) {
  for (let c = 0; c < ZONE_COLS; c++) {
    ground.fill(c, r, GREEN, 1);
    grass.fill(c, r, GREEN);
  }
}
patches.big(1, 1, POND);
patches.small(5, 5, POND);
patches.big(11, 2, STONES);
patches.small(12, 7, LIME);
patches.big(1, 9, LEAVES);
patches.big(11, 10, YELLOW);
patches.small(2, 14, OLIVE);
patches.big(1, 18, STONES);
patches.big(11, 16, MOSS);
patches.small(12, 22, STONES);
patches.big(2, 23, YELLOW);
// The stepping stones zigzag down the zone's middle, a stone every three rows.
for (let r = 0, k = 0; r < MAP_H - 1; r += 3, k++) {
  const sway = Math.round(2 * Math.sin(k * 0.9));
  steps.small(7 + sway, r + 1, STONES);
}

const tiled = {
  // Written by tools/makeGardenMap.mjs: run it again rather than editing this file.
  width: MAP_W,
  height: MAP_H,
  tilewidth: GARDEN_TILE,
  tileheight: GARDEN_TILE,
  orientation: 'orthogonal',
  renderorder: 'right-down',
  infinite: false,
  type: 'map',
  version: '1.10',
  tiledversion: '1.10.2',
  nextlayerid: layers.length + 1,
  nextobjectid: 1,
  layers: layers.map((l, i) => ({
    id: i + 1, name: l.name, type: 'tilelayer', x: 0, y: 0, width: MAP_W, height: MAP_H, opacity: 1, visible: true, data: l.data,
  })),
  tilesets: [{
    firstgid: 1, name: 'predator', image: '../../img/tilemap/2.png', imagewidth: 576, imageheight: 288,
    columns: TILESET_COLS, tilecount: 288, tilewidth: GARDEN_TILE, tileheight: GARDEN_TILE, margin: 0, spacing: 0,
  }],
};
fs.writeFileSync(OUTPUT, JSON.stringify(tiled));
console.log(`wrote ${path.relative(process.cwd(), OUTPUT)} (${MAP_W} x ${MAP_H} tiles, the garden in columns ${FIRST_COL} to ${FIRST_COL + ZONE_COLS - 1})`);
