// The plaza floor's picture (DX-FLOORNORMALS on a LAYER_KIND.STATIC layer): one picture the size of the world, a
// square paved with granite slabs round a mosaic compass rose, and its normal map. Run from anywhere:
//   node demos/floorReliefScene/tools/makePlaza.mjs
// It writes, in demos/floorReliefScene/assets/:
//   plaza.png     the picture, WORLD_W x WORLD_H (a static layer shows its picture at its own size from the world's corner);
//   plaza_n.png   its normal map, the twin the layer names as normalMap (RGB, x right, y up the picture, z out of the
//                 floor, each as n * 0.5 + 0.5: a sheet's normal map's convention).
//
// The slabs lie in courses of their own heights and lengths, each with a bevel, a lean of its own, worn speckled
// granite and now and then a chipped corner. In the middle a ring of charcoal blocks holds the rose: square tesserae
// with grout between, each a little tilted, coloured by the eight-pointed star they fall in. Everything is computed at
// 2 x 2 samples a pixel and averaged: the colour, and the normals from the heights' slopes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from '../../lightBenchScene/tools/png.mjs';
import { WORLD_H, WORLD_W } from '../floorLayout.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(here, '../assets');

const W = WORLD_W;
const H = WORLD_H;
const SS = 2;
const NW = W * SS;
const NH = H * SS;

const JOINT = 1.5; // px each slab keeps clear of its outline: joints 3 px wide
const BEVEL = 2.5; // px over which a slab's edge rounds down
const SLAB_HEIGHT = 2.5; // px above the joints

const CX = W / 2;
const CY = H / 2;
const ROSE_R = 196; // px: the mosaic's disc
const RING_R = 224; // px: the ring of blocks round it, out to here
const RING_BLOCKS = 40;
const TESSERA = 6; // px from one tessera to the next: 5 of stone, 1 of grout
const TESSERA_HEIGHT = 1.3;

function hash(a, b, seed = 0) {
  let h = (Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(seed, 2246822519)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Value noise with lattice cells of `cell` px, 0..1. */
function noise(x, y, cell, seed) {
  const gx = x / cell;
  const gy = y / cell;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const v = (i, j) => hash(i, j, seed);
  const a = v(ix, iy) + (v(ix + 1, iy) - v(ix, iy)) * sx;
  const b = v(ix, iy + 1) + (v(ix + 1, iy + 1) - v(ix, iy + 1)) * sx;
  return a + (b - a) * sy;
}
const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);

// --- The courses: rows of their own heights, each cut into slabs of their own lengths ---

const courses = [];
for (let y = 0, row = 0; y < H; row++) {
  const tall = 44 + Math.floor(hash(row, 0, 21) * 5) * 4; // 44..60 px
  const cuts = [];
  for (let x = -Math.floor(hash(row, 1, 22) * 90), i = 0; x < W; i++) {
    cuts.push(x);
    x += 60 + Math.floor(hash(row, i, 23) * 6) * 10; // 60..110 px
  }
  cuts.push(Infinity);
  courses.push({ y0: y, y1: y + tall, row, cuts });
  y += tall;
}

const GRANITE = [[152, 149, 144], [140, 138, 136], [162, 157, 150], [130, 130, 133], [148, 142, 134], [158, 154, 152]];
const CHARCOAL = [[84, 84, 88], [92, 90, 92], [78, 79, 84]];
const GROUT = [96, 92, 84];

// --- The rose: an eight-pointed star, each point halved light and dark along its axis ---

const CREAM = [214, 204, 180];
const SLATE_DARK = [52, 56, 66];
const SLATE_LIGHT = [150, 156, 166];
const RED_DARK = [140, 58, 40];
const OCHRE_LIGHT = [208, 156, 76];
const BORDER = [70, 62, 56];
const BRASS = [196, 158, 70];

/** The colour of the rose at (dx, dy) from its middle (y down; north is up the picture). */
function roseColour(dx, dy) {
  const r = Math.sqrt(dx * dx + dy * dy);
  if (r < 14) return BRASS;
  if (r > ROSE_R - 22 && r < ROSE_R - 14) return BORDER;
  if (r >= ROSE_R - 14) return CREAM;
  // The eight points: the four main ones 172 px long, the diagonals 116; each covers |across| < half * (1 - along/len).
  let best = null;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    const ux = Math.sin(a);
    const uy = -Math.cos(a);
    const along = dx * ux + dy * uy;
    const across = -dx * uy + dy * ux;
    const main = k % 2 === 0;
    const len = main ? 172 : 116;
    const half = main ? 30 : 22;
    if (along <= 0 || along >= len || Math.abs(across) >= half * (1 - along / len)) continue;
    // A main point over a diagonal where they overlap, near the middle.
    if (best !== null && !main) continue;
    best = main ? (across < 0 ? SLATE_DARK : SLATE_LIGHT) : across < 0 ? RED_DARK : OCHRE_LIGHT;
  }
  return best || CREAM;
}

// --- Height and colour at a sample ---

const heights = new Float32Array(NW * NH);
const colours = new Float32Array(NW * NH * 3);
const out = { h: 0, c: CREAM };

/** A block of stone with a bevel: its height at distance d in from its outline (d > 0), and the share of the bevel. */
function bevelled(d, top, bevel) {
  const r = Math.min(d / bevel, 1);
  return { r, h: top * (1 - (1 - r) * (1 - r)) };
}

function slabAt(x, y, rDisc) {
  let course = courses[courses.length - 1];
  for (const c of courses) {
    if (y < c.y1) {
      course = c;
      break;
    }
  }
  let i = 0;
  while (course.cuts[i + 1] <= x) i++;
  const x0 = course.cuts[i];
  const x1 = course.cuts[i + 1];
  let d = Math.min(x - x0, x1 - x, y - course.y0, course.y1 - y) - JOINT;
  // Slabs cut round the ring: a joint along it.
  d = Math.min(d, rDisc - RING_R - JOINT);
  const grain = noise(x, y, 1.5, 5);
  if (d <= 0) {
    out.h = 0.25 * grain;
    out.c = GROUT.map((v) => v * (0.75 + 0.3 * grain));
    return;
  }
  const id0 = course.row;
  const id1 = i;
  const { r, h } = bevelled(d, SLAB_HEIGHT, BEVEL);
  // Its lean, a plane through its middle, up to 0.03 px a px; pitting; a chipped corner on one slab in four.
  const mx = (Math.max(x0, 0) + Math.min(x1, W)) / 2;
  const my = (course.y0 + course.y1) / 2;
  const lean = 0.03 * hash(id0, id1, 3);
  const angle = hash(id0, id1, 4) * Math.PI * 2;
  let height = h + lean * (Math.cos(angle) * (x - mx) + Math.sin(angle) * (y - my)) * r;
  height -= 0.5 * Math.max(0, noise(x, y, 3, 8) - 0.62) * r;
  if (hash(id0, id1, 9) < 0.25) {
    const cx = hash(id0, id1, 10) < 0.5 ? x - x0 : x1 - x;
    const cy = hash(id0, id1, 11) < 0.5 ? y - course.y0 : course.y1 - y;
    const chip = 7 - Math.sqrt(cx * cx + cy * cy);
    if (chip > 0) height -= Math.min(chip * 0.5, 1.6) * r;
  }
  out.h = height;
  // Granite: the slab's tone, mottled, black and white specks, the worn edges darker.
  const base = GRANITE[Math.floor(hash(id0, id1, 1) * GRANITE.length)];
  const mottle = (0.9 + 0.16 * noise(x, y, 14, 6)) * (0.86 + 0.14 * r);
  const speck = hash(Math.floor(x * 1.5), Math.floor(y * 1.5), 12);
  const s = speck > 0.93 ? 0.55 : speck < 0.05 ? 1.25 : 0.96 + 0.08 * grain;
  out.c = base.map((v) => v * mottle * s);
}

function ringAt(x, y, rDisc) {
  // Blocks between the rose and the slabs: radial joints and the two round ones.
  const a = Math.atan2(y - CY, x - CX);
  const t = ((a / (Math.PI * 2)) * RING_BLOCKS + RING_BLOCKS) % RING_BLOCKS;
  const block = Math.floor(t);
  const acrossJoint = Math.min(t - block, 1 - (t - block)) * ((Math.PI * 2 * rDisc) / RING_BLOCKS);
  const d = Math.min(rDisc - ROSE_R, RING_R - rDisc, acrossJoint) - JOINT;
  const grain = noise(x, y, 1.5, 5);
  if (d <= 0) {
    out.h = 0.25 * grain;
    out.c = GROUT.map((v) => v * (0.7 + 0.3 * grain));
    return;
  }
  const { r, h } = bevelled(d, SLAB_HEIGHT, BEVEL);
  out.h = h - 0.4 * Math.max(0, noise(x, y, 3, 13) - 0.6) * r;
  const base = CHARCOAL[block % CHARCOAL.length];
  const speck = hash(Math.floor(x * 1.5), Math.floor(y * 1.5), 14);
  out.c = base.map((v) => v * (0.9 + 0.14 * noise(x, y, 10, 15)) * (0.88 + 0.12 * r) * (speck > 0.94 ? 1.5 : 1));
}

function tesseraAt(x, y) {
  // Square tesserae on a grid round the rose's middle, each one colour (the rose's at its middle) and its own tilt.
  const gx = Math.floor((x - CX) / TESSERA + 0.5);
  const gy = Math.floor((y - CY) / TESSERA + 0.5);
  const u = x - CX - (gx - 0.5) * TESSERA;
  const v = y - CY - (gy - 0.5) * TESSERA;
  const d = Math.min(u, TESSERA - u, v, TESSERA - v) - 0.5;
  const grain = noise(x, y, 1, 16);
  if (d <= 0) {
    out.h = 0.1 * grain;
    out.c = GROUT.map((k) => k * (0.8 + 0.2 * grain));
    return;
  }
  const { r, h } = bevelled(d, TESSERA_HEIGHT, 1.0);
  const tilt = 0.07 * hash(gx, gy, 17);
  const angle = hash(gx, gy, 18) * Math.PI * 2;
  out.h = h + tilt * (Math.cos(angle) * (u - TESSERA / 2) + Math.sin(angle) * (v - TESSERA / 2)) * r;
  const colour = roseColour(gx * TESSERA, gy * TESSERA);
  const shade = (0.9 + 0.16 * hash(gx, gy, 19)) * (0.9 + 0.1 * r) * (0.95 + 0.1 * grain);
  out.c = mix(colour, [255, 255, 255], 0.04 * hash(gx, gy, 20)).map((k) => k * shade);
}

for (let sy = 0; sy < NH; sy++) {
  for (let sx = 0; sx < NW; sx++) {
    const x = (sx + 0.5) / SS;
    const y = (sy + 0.5) / SS;
    const rDisc = Math.sqrt((x - CX) * (x - CX) + (y - CY) * (y - CY));
    if (rDisc < ROSE_R) tesseraAt(x, y);
    else if (rDisc < RING_R) ringAt(x, y, rDisc);
    else slabAt(x, y, rDisc);
    const q = sy * NW + sx;
    heights[q] = out.h;
    colours[q * 3] = out.c[0];
    colours[q * 3 + 1] = out.c[1];
    colours[q * 3 + 2] = out.c[2];
  }
}

// Average each pixel's samples: its colour, and its normal from the slopes (central differences, clamped at the
// picture's edges). A surface z = h(x, y) with y down: (-dh/dx, +dh/dy, 1), as the engine's own height maps.
const colour = new Uint8Array(W * H * 4);
const normal = new Uint8Array(W * H * 4);
const hAt = (sx, sy) => heights[Math.min(NH - 1, Math.max(0, sy)) * NW + Math.min(NW - 1, Math.max(0, sx))];
for (let py = 0; py < H; py++) {
  for (let px = 0; px < W; px++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let j = 0; j < SS; j++) {
      for (let i = 0; i < SS; i++) {
        const sx = px * SS + i;
        const sy = py * SS + j;
        const q = sy * NW + sx;
        r += colours[q * 3];
        g += colours[q * 3 + 1];
        b += colours[q * 3 + 2];
        const dx = (hAt(sx + 1, sy) - hAt(sx - 1, sy)) * (SS / 2);
        const dy = (hAt(sx, sy + 1) - hAt(sx, sy - 1)) * (SS / 2);
        const l = Math.sqrt(dx * dx + dy * dy + 1);
        nx += -dx / l;
        ny += dy / l;
        nz += 1 / l;
      }
    }
    const o = (py * W + px) * 4;
    const k = SS * SS;
    colour[o] = Math.max(0, Math.min(255, Math.round(r / k)));
    colour[o + 1] = Math.max(0, Math.min(255, Math.round(g / k)));
    colour[o + 2] = Math.max(0, Math.min(255, Math.round(b / k)));
    colour[o + 3] = 255;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
    normal[o] = Math.round((nx / l) * 127.5 + 127.5);
    normal[o + 1] = Math.round((ny / l) * 127.5 + 127.5);
    normal[o + 2] = Math.round((nz / l) * 127.5 + 127.5);
    normal[o + 3] = 255;
  }
}

fs.writeFileSync(path.join(OUT_DIR, 'plaza.png'), encodePng(W, H, colour));
fs.writeFileSync(path.join(OUT_DIR, 'plaza_n.png'), encodePng(W, H, normal));
console.log(`wrote plaza.png and plaza_n.png (${W} x ${H}) in ${path.relative(process.cwd(), OUT_DIR)}`);
