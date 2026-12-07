// The terrace zone's tileset and map (DX-FLOORNORMALS): clay pavers laid in a herringbone, drawn with their normal map.
// Run from anywhere:
//   node demos/floorReliefScene/tools/makeTerrace.mjs
// It writes, in demos/floorReliefScene/assets/:
//   terrace.png     the tileset: 6 x 6 tiles of 32 px that repeat as one 192 px square, so the pattern has no seam;
//   terrace_n.png   its normal map, the twin a tilemap's assets entry names as normalMap (RGB, x right, y up the
//                   picture, z out of the floor, each as n * 0.5 + 0.5: a sheet's normal map's convention);
//   terrace_height.png  the same relief as a height map, the twin an entry names as heightMap: greyscale, white
//                   TERRACE_MAX_HEIGHT px above the joints (the scene's "engine" way: the engine derives the normals from it);
//   terrace.json    the map: the terrace's zone (floorLayout.js) paved with those tiles, the rest empty.
//
// Each paver is 24 x 12 px (the garden's tile is 24), its top a plateau 2 px above the joints with a rounded bevel, a
// slight lean of its own (pavers never lie quite level), pitting and a chipped corner here and there. Everything is
// computed at 4 x 4 samples a pixel and averaged: the colour, and the normals from the heights' slopes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from '../../lightBenchScene/tools/png.mjs';
import { TERRACE_MAX_HEIGHT, TERRACE_TILE, WORLD_H, WORLD_W, ZONE_W, ZONES } from '../floorLayout.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(here, '../assets');

const UNIT = 12; // a paver's width; its length is two
const PERIOD = 192; // px: the tileset as one square that repeats (a multiple of the herringbone's 48 and of the tile)
const TILES = PERIOD / TERRACE_TILE;
const SS = 4; // samples a pixel, each way
const N = PERIOD * SS;

const JOINT = 1.0; // px each paver keeps clear of its outline: joints 2 px wide
const BEVEL = 2.2; // px over which a paver's edge rounds down
const PAVER_HEIGHT = 2.0; // px above the joints

// --- Noise and hashing, periodic over PERIOD so the square repeats seamlessly ---

function hash(a, b, seed = 0) {
  let h = (Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(seed, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const wrap = (i, n) => ((i % n) + n) % n;
/** Value noise with lattice cells of `cell` px, 0..1, repeating every PERIOD px. */
function noise(x, y, cell, seed) {
  const n = PERIOD / cell;
  const gx = x / cell;
  const gy = y / cell;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const v = (i, j) => hash(wrap(i, n), wrap(j, n), seed);
  const a = v(ix, iy) + (v(ix + 1, iy) - v(ix, iy)) * sx;
  const b = v(ix, iy + 1) + (v(ix + 1, iy + 1) - v(ix, iy + 1)) * sx;
  return a + (b - a) * sy;
}

// --- The herringbone: which paver covers a point ---
//
// In units of UNIT, a lying paver covers [m, m + 2] x [n, n + 1] and a standing one [m, m + 1] x [n, n + 2], for integers
// m, n with m ≡ n (mod 4) for lying ones and m ≡ n + 3 (mod 4) for standing ones: one staircase of lying pavers, each
// meeting a standing one at its end, and the staircases side by side. Returns the paver's corner (m, n), its kind and the
// point's place inside it, or null (never, the pattern covers the plane: the tool checks it).
const mod4 = (i) => ((i % 4) + 4) % 4;
function paverAt(u, v) {
  const fu = Math.floor(u);
  const fv = Math.floor(v);
  for (const m of [fu - 1, fu]) {
    const n = fv;
    if (mod4(m - n) === 0 && u >= m && u < m + 2) return { lying: true, m, n, s: u - m, t: v - n };
  }
  for (const n of [fv - 1, fv]) {
    const m = fu;
    if (mod4(m - n) === 3 && v >= n && v < n + 2) return { lying: false, m, n, s: v - n, t: u - m };
  }
  return null;
}

// Clay colours, picked per paver (sRGB), from burnt to pale.
const CLAY = [
  [122, 58, 42], [138, 66, 46], [150, 74, 50], [162, 82, 56], [170, 92, 62], [158, 88, 66], [178, 104, 72], [146, 80, 60],
];
const SAND = [126, 114, 96];
const MOSS = [64, 82, 46];

const heights = new Float32Array(N * N);
const colours = new Float32Array(N * N * 3);
let uncovered = 0;
for (let sy = 0; sy < N; sy++) {
  for (let sx = 0; sx < N; sx++) {
    const x = (sx + 0.5) / SS;
    const y = (sy + 0.5) / SS;
    const p = paverAt(x / UNIT, y / UNIT);
    const q = sy * N + sx;
    if (p === null) {
      uncovered++;
      continue;
    }
    // The paver's own numbers, the same for each of its copies around the period (16 units each way).
    const id = [wrap(p.m, PERIOD / UNIT), wrap(p.n, PERIOD / UNIT)];
    const pick = hash(id[0], id[1], p.lying ? 1 : 2);
    const lean = hash(id[0], id[1], 3);
    const leanAngle = hash(id[0], id[1], 4) * Math.PI * 2;
    // Place inside the paver in px: s along it (0..24), t across (0..12); distance in from its outline.
    const s = p.s * UNIT;
    const t = p.t * UNIT;
    const L = 2 * UNIT;
    const d = Math.min(s, L - s, t, UNIT - t) - JOINT;
    const grain = noise(x, y, 2, 5);
    const coarse = noise(x, y, 12, 6);
    let h;
    let c;
    if (d <= 0) {
      // A joint: sand, lower in the middle, moss where the coarse noise says the terrace stays damp.
      h = 0.15 * grain;
      const damp = Math.max(0, Math.min(1, (noise(x, y, 24, 7) - 0.58) * 6));
      const dark = 0.62 + 0.25 * grain;
      c = SAND.map((v, k) => (v + (MOSS[k] - v) * damp) * dark);
    } else {
      // A paver: a plateau with a rounded bevel (the dome profile: steepest at the edge, flat past BEVEL).
      const r = Math.min(d / BEVEL, 1);
      h = PAVER_HEIGHT * (1 - (1 - r) * (1 - r));
      // Its lean: a plane through its middle, up to 0.06 px a px.
      const cs = s - L / 2;
      const ct = t - UNIT / 2;
      const along = p.lying ? [cs, ct] : [ct, cs];
      h += 0.06 * lean * (Math.cos(leanAngle) * along[0] + Math.sin(leanAngle) * along[1]) * r;
      // Pitting, and a chipped corner on one paver in five.
      h -= 0.35 * Math.max(0, noise(x, y, 3, 8) - 0.6) * r;
      if (hash(id[0], id[1], 9) < 0.2) {
        const cornerS = hash(id[0], id[1], 10) < 0.5 ? s : L - s;
        const cornerT = hash(id[0], id[1], 11) < 0.5 ? t : UNIT - t;
        const chip = 4.5 - Math.sqrt(cornerS * cornerS + cornerT * cornerT);
        if (chip > 0) h -= Math.min(chip, 1.2) * 0.9;
      }
      const base = CLAY[Math.floor(pick * CLAY.length)];
      // Worn edges are darker (dirt), the face a little uneven, specks of lighter grit.
      const shade = (0.84 + 0.16 * r) * (0.9 + 0.2 * coarse) * (0.92 + 0.16 * grain);
      const grit = noise(x, y, 1, 12) > 0.86 ? 1.12 : 1;
      c = base.map((v) => v * shade * grit);
    }
    heights[q] = h;
    colours[q * 3] = c[0];
    colours[q * 3 + 1] = c[1];
    colours[q * 3 + 2] = c[2];
  }
}
if (uncovered > 0) throw new Error(`the herringbone left ${uncovered} samples uncovered`);

// Average each pixel's samples: its colour, and its normal from the slopes (central differences, the square wrapping
// round as the tiles do). A surface z = h(x, y) with y down: (-dh/dx, +dh/dy, 1), as the engine's own height maps.
const colour = new Uint8Array(PERIOD * PERIOD * 4);
const normal = new Uint8Array(PERIOD * PERIOD * 4);
const height = new Uint8Array(PERIOD * PERIOD * 4);
const hAt = (sx, sy) => heights[wrap(sy, N) * N + wrap(sx, N)];
for (let py = 0; py < PERIOD; py++) {
  for (let px = 0; px < PERIOD; px++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let hs = 0;
    for (let j = 0; j < SS; j++) {
      for (let i = 0; i < SS; i++) {
        const sx = px * SS + i;
        const sy = py * SS + j;
        const q = sy * N + sx;
        r += colours[q * 3];
        g += colours[q * 3 + 1];
        b += colours[q * 3 + 2];
        hs += heights[q];
        const dx = (hAt(sx + 1, sy) - hAt(sx - 1, sy)) * (SS / 2);
        const dy = (hAt(sx, sy + 1) - hAt(sx, sy - 1)) * (SS / 2);
        const l = Math.sqrt(dx * dx + dy * dy + 1);
        nx += -dx / l;
        ny += dy / l;
        nz += 1 / l;
      }
    }
    const o = (py * PERIOD + px) * 4;
    const k = SS * SS;
    colour[o] = Math.round(r / k);
    colour[o + 1] = Math.round(g / k);
    colour[o + 2] = Math.round(b / k);
    colour[o + 3] = 255;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    normal[o] = Math.round((nx / l) * 127.5 + 127.5);
    normal[o + 1] = Math.round((ny / l) * 127.5 + 127.5);
    normal[o + 2] = Math.round((nz / l) * 127.5 + 127.5);
    normal[o + 3] = 255;
    const grey = Math.max(0, Math.min(255, Math.round((hs / k / TERRACE_MAX_HEIGHT) * 255)));
    height[o] = grey;
    height[o + 1] = grey;
    height[o + 2] = grey;
    height[o + 3] = 255;
  }
}

// The map: the terrace's zone, tile (c, r) the square's (c mod 6, r mod 6).
const MAP_W = WORLD_W / TERRACE_TILE;
const MAP_H = WORLD_H / TERRACE_TILE;
const zoneCols = ZONE_W / TERRACE_TILE;
const first = ZONES.findIndex((z) => z.key === 'terrace') * zoneCols;
const data = new Array(MAP_W * MAP_H).fill(0);
for (let r = 0; r < MAP_H; r++) {
  for (let c = first; c < first + zoneCols; c++) data[r * MAP_W + c] = (r % TILES) * TILES + (c % TILES) + 1;
}
const tiled = {
  width: MAP_W,
  height: MAP_H,
  tilewidth: TERRACE_TILE,
  tileheight: TERRACE_TILE,
  orientation: 'orthogonal',
  renderorder: 'right-down',
  infinite: false,
  type: 'map',
  version: '1.10',
  tiledversion: '1.10.2',
  nextlayerid: 2,
  nextobjectid: 1,
  layers: [{ id: 1, name: 'pavers', type: 'tilelayer', x: 0, y: 0, width: MAP_W, height: MAP_H, opacity: 1, visible: true, data }],
  tilesets: [{
    firstgid: 1, name: 'terrace', image: 'terrace.png', imagewidth: PERIOD, imageheight: PERIOD, columns: TILES,
    tilecount: TILES * TILES, tilewidth: TERRACE_TILE, tileheight: TERRACE_TILE, margin: 0, spacing: 0,
  }],
};

fs.writeFileSync(path.join(OUT_DIR, 'terrace.png'), encodePng(PERIOD, PERIOD, colour));
fs.writeFileSync(path.join(OUT_DIR, 'terrace_n.png'), encodePng(PERIOD, PERIOD, normal));
fs.writeFileSync(path.join(OUT_DIR, 'terrace_height.png'), encodePng(PERIOD, PERIOD, height));
fs.writeFileSync(path.join(OUT_DIR, 'terrace.json'), JSON.stringify(tiled));
console.log(`wrote terrace.png, terrace_n.png, terrace_height.png (${PERIOD} x ${PERIOD}) and terrace.json (${MAP_W} x ${MAP_H} tiles) in ${path.relative(process.cwd(), OUT_DIR)}`);
