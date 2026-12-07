// The tiling floor's picture (DX-FLOORNORMALS on a LAYER_KIND.TILING layer): a Buenos Aires sidewalk of nine-pane
// tiles ("baldosas de 9 panes"), and its height map. Run from anywhere:
//   node demos/floorReliefScene/tools/makeSidewalk.mjs
// It writes, in demos/floorReliefScene/assets/:
//   sidewalk.png          the picture the layer repeats: 2 x 2 tiles of 48 px, a 96 px square with no seam;
//   sidewalk_height.png   its height map, the twin the layer names as heightMap: greyscale, white SIDEWALK_MAX_HEIGHT px above the
//                       floor. The engine takes the normals from its slopes, wrapping round the square's edges as the
//                       picture repeats, so a joint that crosses the edge is lit as one joint.
//
// Each tile has a frame and three by three raised panes with rounded bevels, cut by grooves; the joints between tiles
// sit lower, half of each one on either side of the square's edge. The tiles are worn: each its own tone, grime in the
// grooves, a chipped pane here and there, a crack across one tile. Everything is computed at 4 x 4 samples a pixel and
// averaged.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from '../../lightBenchScene/tools/png.mjs';
import { SIDEWALK_MAX_HEIGHT, SIDEWALK_TILE } from '../floorLayout.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(here, '../assets');

const TILES = 2; // tiles each way in the picture
const PERIOD = SIDEWALK_TILE * TILES;
const SS = 4;
const N = PERIOD * SS;

const JOINT = 1.0; // px of joint on each side of a tile's edge: joints 2 px wide
const FRAME = 3.0; // px from a tile's edge to its panes
const GROOVE = 2.0; // px between panes
const PANE = (SIDEWALK_TILE - 2 * FRAME - 2 * GROOVE) / 3; // 12 px
const CORNER = 2.5; // px: a pane's rounded corner
const BEVEL = 2.0; // px over which a pane's edge rounds down

const H_JOINT = 0.25; // px: the joints' sand
const H_TILE = 1.0; // px: the tile's face, its frame and grooves
const H_PANE = 2.3; // px: a pane's top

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

/** Signed distance from (x, y) to a rounded square of side `side` at (0, 0), corner radius `r`: negative inside. */
function roundedSquare(x, y, side, r) {
  const h = side / 2 - r;
  const qx = Math.abs(x - side / 2) - h;
  const qy = Math.abs(y - side / 2) - h;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
}

// Tile tones (sRGB): the yellowed cream of old sidewalk cement, from pale to ochre.
const TONES = [[206, 188, 146], [198, 178, 134], [212, 196, 158], [192, 172, 128]];
const GRIME = [104, 92, 70];
const SAND = [118, 110, 96];
const MOSS = [70, 86, 50];
// The cracked tile, and the pane chipped in each tile (or none).
const CRACKED = [1, 0];

const heights = new Float32Array(N * N);
const colours = new Float32Array(N * N * 3);
for (let sy = 0; sy < N; sy++) {
  for (let sx = 0; sx < N; sx++) {
    const x = (sx + 0.5) / SS;
    const y = (sy + 0.5) / SS;
    const tx = Math.floor(x / SIDEWALK_TILE);
    const ty = Math.floor(y / SIDEWALK_TILE);
    // Place in the tile, px, and distance in from its edge.
    const u = x - tx * SIDEWALK_TILE;
    const v = y - ty * SIDEWALK_TILE;
    const edge = Math.min(u, v, SIDEWALK_TILE - u, SIDEWALK_TILE - v);
    const grain = noise(x, y, 2, 5);
    const coarse = noise(x, y, 16, 6);
    const q = sy * N + sx;
    let h;
    let c;
    if (edge < JOINT) {
      // A joint: sand, moss where the coarse noise says it stays damp.
      h = H_JOINT * (0.6 + 0.4 * grain);
      const damp = Math.max(0, Math.min(1, (noise(x, y, 24, 7) - 0.55) * 5));
      const dark = 0.7 + 0.25 * grain;
      c = SAND.map((s, k) => (s + (MOSS[k] - s) * damp) * dark);
    } else {
      const tone = TONES[Math.floor(hash(tx, ty, 1) * TONES.length)];
      // The joint's edge of the tile rounds off over a px; the panes stand on the face.
      const lip = Math.min((edge - JOINT) / 1.0, 1);
      h = H_JOINT + (H_TILE - H_JOINT) * (1 - (1 - lip) * (1 - lip));
      // Which pane, and the distance in from its outline.
      const pu = u - FRAME;
      const pv = v - FRAME;
      const col = Math.floor(pu / (PANE + GROOVE));
      const row = Math.floor(pv / (PANE + GROOVE));
      let inPane = 0;
      if (col >= 0 && col < 3 && row >= 0 && row < 3) {
        const d = -roundedSquare(pu - col * (PANE + GROOVE), pv - row * (PANE + GROOVE), PANE, CORNER);
        if (d > 0) {
          inPane = Math.min(d / BEVEL, 1);
          h += (H_PANE - H_TILE) * (1 - (1 - inPane) * (1 - inPane));
          // A worn top: the middle a little lower, pitting.
          h -= 0.12 * inPane * noise(x, y, 6, 8);
          h -= 0.3 * Math.max(0, noise(x, y, 2, 9) - 0.7) * inPane;
          // One pane in each tile chipped at a corner.
          const chipped = Math.floor(hash(tx, ty, 2) * 9);
          if (col + row * 3 === chipped) {
            const cu = hash(tx, ty, 3) < 0.5 ? pu - col * (PANE + GROOVE) : PANE - (pu - col * (PANE + GROOVE));
            const cv = hash(tx, ty, 4) < 0.5 ? pv - row * (PANE + GROOVE) : PANE - (pv - row * (PANE + GROOVE));
            const chip = 5 - Math.sqrt(cu * cu + cv * cv);
            if (chip > 0) h -= Math.min(chip * 0.5, (H_PANE - H_TILE) * inPane);
          }
        }
      }
      // A crack across one tile: a thin line that wanders, lower and dark.
      let crack = 0;
      if (tx === CRACKED[0] && ty === CRACKED[1]) {
        const line = v - (SIDEWALK_TILE * 0.25 + u * 0.55 + 3 * Math.sin(u * 0.35) + 2 * (noise(x, y, 4, 10) - 0.5));
        crack = Math.max(0, 1 - Math.abs(line) / 0.7);
        h -= 0.8 * crack;
      }
      // Colour: the tile's tone, mottled; grime in the grooves and along the frame, fading up the panes' bevels.
      const mottle = (0.9 + 0.16 * coarse) * (0.94 + 0.12 * grain);
      const dirt = (1 - inPane) * (0.45 + 0.35 * noise(x, y, 8, 11)) * (inPane > 0 ? 0.6 : 1);
      c = tone.map((t, k) => (t + (GRIME[k] - t) * dirt) * mottle * (1 - 0.55 * crack));
    }
    heights[q] = h;
    colours[q * 3] = c[0];
    colours[q * 3 + 1] = c[1];
    colours[q * 3 + 2] = c[2];
  }
}

const colour = new Uint8Array(PERIOD * PERIOD * 4);
const height = new Uint8Array(PERIOD * PERIOD * 4);
for (let py = 0; py < PERIOD; py++) {
  for (let px = 0; px < PERIOD; px++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let hs = 0;
    for (let j = 0; j < SS; j++) {
      for (let i = 0; i < SS; i++) {
        const q = (py * SS + j) * N + px * SS + i;
        r += colours[q * 3];
        g += colours[q * 3 + 1];
        b += colours[q * 3 + 2];
        hs += heights[q];
      }
    }
    const k = SS * SS;
    const o = (py * PERIOD + px) * 4;
    colour[o] = Math.round(r / k);
    colour[o + 1] = Math.round(g / k);
    colour[o + 2] = Math.round(b / k);
    colour[o + 3] = 255;
    const grey = Math.max(0, Math.min(255, Math.round((hs / k / SIDEWALK_MAX_HEIGHT) * 255)));
    height[o] = grey;
    height[o + 1] = grey;
    height[o + 2] = grey;
    height[o + 3] = 255;
  }
}

fs.writeFileSync(path.join(OUT_DIR, 'sidewalk.png'), encodePng(PERIOD, PERIOD, colour));
fs.writeFileSync(path.join(OUT_DIR, 'sidewalk_height.png'), encodePng(PERIOD, PERIOD, height));
console.log(`wrote sidewalk.png and sidewalk_height.png (${PERIOD} x ${PERIOD}, white = ${SIDEWALK_MAX_HEIGHT} px) in ${path.relative(process.cwd(), OUT_DIR)}`);
