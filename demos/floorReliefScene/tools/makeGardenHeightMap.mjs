// The garden zone's height map (DX-FLOORNORMALS): a greyscale twin of Predator's tileset, demos/img/tilemap/2.png,
// written as demos/floorReliefScene/assets/garden_height.png (white = HEIGHT_OF_WHITE px: the scene's
// assets.tilemaps.garden.heightMap). Run from anywhere:
//   node demos/floorReliefScene/tools/makeGardenHeightMap.mjs
// The engine turns it into normals (a Sobel inside each tile), so only the shape matters, read off the art terrain by
// terrain (the tileset is 6 x 2 blocks of 96 x 144 px, one terrain each):
//   stones   each stone a dome (its distance in from its dark outline, a round profile), the joints low;
//   the pond's rim the same for its rocks, the water flat and lowest;
//   grass    the blades by their light (a lit blade stands higher), rising from the patch's ragged edge;
//   leaves   each leaf a low dome over the ground;
//   sand     a faint grain from its light;
//   cracks and dust are see-through overlays (no opaque pixel): they leave the ground under them as it is.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng, encodePng } from '../../lightBenchScene/tools/png.mjs';

const repo = `${path.resolve(fileURLToPath(new URL('../../../', import.meta.url)))}/`;
const SOURCE = repo + 'demos/img/tilemap/2.png';
const OUTPUT = repo + 'demos/floorReliefScene/assets/garden_height.png';
/** The px white stands for in the output (assets.tilemaps.garden.heightMap.maxHeight). */
export const HEIGHT_OF_WHITE = 4;

const BLOCK_W = 96;
const BLOCK_H = 144;
/** What each block of the tileset is, row by row. */
const TERRAIN = [
  ['sand', 'grass', 'stones', 'grass', 'overlay', 'grass'],
  ['pond', 'grass', 'leaves', 'grass', 'overlay', 'grass'],
];

const { width: W, height: H, data } = decodePng(fs.readFileSync(SOURCE));
const at = (x, y) => (y * W + x) * 4;
const alpha = (x, y) => data[at(x, y) + 3];
const light = (x, y) => {
  const i = at(x, y);
  return 0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2];
};
const terrainAt = (x, y) => TERRAIN[Math.floor(y / BLOCK_H)][Math.floor(x / BLOCK_W)];

/**
 * Which piece of its block a pixel is in: a block holds three pictures (the small round patch, its top-left 2 x 2 tiles;
 * the fill square, top-right 2 x 2; the big round patch, the 4 x 4 below), and a number for each.
 */
const TILE = 24;
const pieceAt = (x, y) => {
  const tx = Math.floor((x % BLOCK_W) / TILE);
  const ty = Math.floor((y % BLOCK_H) / TILE);
  const piece = ty >= 2 ? 2 : tx < 2 ? 0 : 1;
  return (Math.floor(y / BLOCK_H) * 6 + Math.floor(x / BLOCK_W)) * 3 + piece;
};

/**
 * How far each pixel of a mask is from the nearest pixel outside it, in px (a two-pass chamfer, 1 and √2), inside the
 * mask's own piece only (pieceAt). With `edgeIsOutside` a piece's edge counts as outside, as the next terrain is;
 * without it the edge is no edge at all, only the see-through pixels are (a fill square repeats over the floor, so a
 * ramp down to its edge would draw a groove along every second row and column of tiles).
 */
function distanceInside(mask, edgeIsOutside) {
  const d = new Float32Array(W * H);
  const BIG = 1e6;
  for (let p = 0; p < W * H; p++) d[p] = mask[p] ? BIG : 0;
  const relax = (x, y, dx, dy, cost) => {
    const nx = x + dx;
    const ny = y + dy;
    const p = y * W + x;
    if (nx < 0 || ny < 0 || nx >= W || ny >= H || pieceAt(x, y) !== pieceAt(nx, ny)) {
      if (edgeIsOutside) d[p] = Math.min(d[p], cost);
      return;
    }
    d[p] = Math.min(d[p], d[ny * W + nx] + cost);
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!mask[y * W + x]) continue;
      relax(x, y, -1, 0, 1); relax(x, y, 0, -1, 1); relax(x, y, -1, -1, Math.SQRT2); relax(x, y, 1, -1, Math.SQRT2);
    }
  }
  for (let y = H - 1; y >= 0; y--) {
    for (let x = W - 1; x >= 0; x--) {
      if (!mask[y * W + x]) continue;
      relax(x, y, 1, 0, 1); relax(x, y, 0, 1, 1); relax(x, y, 1, 1, Math.SQRT2); relax(x, y, -1, 1, Math.SQRT2);
    }
  }
  return d;
}

/**
 * A dome `height` px high whose shoulder is `radius` px wide: 0 at the mask's edge, flat on top past the radius, a
 * parabola between (its steepest slope, at the edge, 2 · height / radius: a round profile's upright edge would turn
 * every stone's far side black).
 */
const dome = (distance, radius, height) => {
  const t = Math.min(distance / radius, 1);
  return height * (1 - (1 - t) * (1 - t));
};

const opaque = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) opaque[y * W + x] = alpha(x, y) > 127 ? 1 : 0;

// Stones and the pond's rocks: the light pixels (a stone's face) apart from its dark outline; the pond's water by its
// colour (more blue than red and green).
const stone = new Uint8Array(W * H);
const water = new Uint8Array(W * H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = y * W + x;
    if (!opaque[p]) continue;
    const kind = terrainAt(x, y);
    const i = at(x, y);
    const isWater = kind === 'pond' && data[i + 2] > data[i] + 12 && data[i + 2] > data[i + 1] + 12;
    water[p] = isWater ? 1 : 0;
    if (kind === 'stones') stone[p] = light(x, y) > 140 ? 1 : 0;
    if (kind === 'pond') stone[p] = !isWater && light(x, y) > 110 ? 1 : 0;
  }
}
// A stone cut by its piece's edge still rounds down to it; grass and leaves fall only to a patch's ragged outline.
const inStone = distanceInside(stone, true);
const inPatch = distanceInside(opaque, false);

// Each grass block's darkest and lightest blade, for its light's share.
const range = new Map();
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    if (!opaque[y * W + x]) continue;
    const key = `${Math.floor(x / BLOCK_W)},${Math.floor(y / BLOCK_H)}`;
    const r = range.get(key) || { lo: 255, hi: 0 };
    const l = light(x, y);
    r.lo = Math.min(r.lo, l);
    r.hi = Math.max(r.hi, l);
    range.set(key, r);
  }
}

const heights = new Float32Array(W * H);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = y * W + x;
    if (!opaque[p]) continue;
    const kind = terrainAt(x, y);
    const r = range.get(`${Math.floor(x / BLOCK_W)},${Math.floor(y / BLOCK_H)}`);
    const share = r.hi > r.lo ? (light(x, y) - r.lo) / (r.hi - r.lo) : 0.5;
    let h = 0;
    if (kind === 'stones') h = stone[p] ? 0.4 + dome(inStone[p], 3.5, 1.8) : 0.3;
    else if (kind === 'pond') h = water[p] ? 0 : stone[p] ? 0.6 + dome(inStone[p], 2.5, 1.4) : 0.5;
    else if (kind === 'grass') h = Math.min(1, inPatch[p] / 3) * (0.6 + 1.4 * share);
    else if (kind === 'leaves') h = dome(inPatch[p], 2, 1.1) + 0.3 * share;
    else if (kind === 'sand') h = 0.3 + 0.25 * share;
    heights[p] = h;
  }
}

// A 3 x 3 blur over the opaque pixels of the same terrain, for the blades and the grain only: one pixel's light is noise,
// not a slope (the sand's twice: a grain, not a crust). Stones, rocks and water keep their shapes.
function blurred(heights, kinds) {
const soft = new Float32Array(heights);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const p = y * W + x;
    const kind = terrainAt(x, y);
    if (!opaque[p] || !kinds.includes(kind)) continue;
    let sum = 0;
    let weight = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H || !opaque[ny * W + nx] || terrainAt(nx, ny) !== kind) continue;
        const w = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
        sum += heights[ny * W + nx] * w;
        weight += w;
      }
    }
    soft[p] = sum / weight;
  }
}
return soft;
}
const soft = blurred(blurred(heights, ['grass', 'sand', 'leaves']), ['sand']);

const out = new Uint8Array(W * H * 4);
for (let p = 0; p < W * H; p++) {
  const v = Math.max(0, Math.min(255, Math.round((soft[p] / HEIGHT_OF_WHITE) * 255)));
  out[p * 4] = v;
  out[p * 4 + 1] = v;
  out[p * 4 + 2] = v;
  out[p * 4 + 3] = 255;
}
fs.writeFileSync(OUTPUT, encodePng(W, H, out));
console.log(`wrote ${path.relative(repo, OUTPUT)} (${W} x ${H}, white = ${HEIGHT_OF_WHITE} px)`);
