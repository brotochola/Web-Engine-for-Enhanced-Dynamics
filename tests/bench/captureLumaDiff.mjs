#!/usr/bin/env node
/**
 * Which way two captures differ, for a change that may only darken (N-480: the light's edges take the darker light in
 * doubt): the pixels of b brighter than a's by more than --threshold levels of luminance, those darker, the most each
 * way, and how far the darker ones lie from an edge of a's picture (a pixel whose luminance differs from a 4-neighbour's
 * by more than --edge levels): a change at the edges leaves the rest of the picture as it was.
 *
 *   node tests/bench/captureLumaDiff.mjs a.png b.png [--threshold 2] [--edge 24] [--marks out.png] [--json]
 *
 * Two PNGs of one size (compareCaptures.mjs --save writes a.png and b.png). --marks writes a's picture with the pixels
 * that got brighter in red and those that got darker in blue. Exit 1 when any pixel got brighter by more than the
 * threshold.
 */
import fs from 'node:fs';

import { decodePng, encodePng } from './checks/checkLib.mjs';
import { refuseOption } from './microbenchHelpers.mjs';

const argv = process.argv.slice(2);
const files = [];
const opts = { threshold: 2, edge: 24, marks: null, json: false };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--threshold') opts.threshold = Number(argv[++i]);
  else if (a === '--edge') opts.edge = Number(argv[++i]);
  else if (a === '--marks') opts.marks = argv[++i];
  else if (a === '--json') opts.json = true;
  else if (a.startsWith('--')) refuseOption(a);
  else files.push(a);
}
if (files.length !== 2) throw new Error('usage: captureLumaDiff.mjs a.png b.png [--threshold 2] [--edge 24] [--marks out.png]');

const A = decodePng(fs.readFileSync(files[0]));
const B = decodePng(fs.readFileSync(files[1]));
if (A.width !== B.width || A.height !== B.height) throw new Error('captureLumaDiff: the captures differ in size');
const { width, height } = A;
const n = width * height;
const lum = (d, i) => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
const la = new Float32Array(n);
const lb = new Float32Array(n);
for (let i = 0; i < n; i++) {
  la[i] = lum(A.data, i);
  lb[i] = lum(B.data, i);
}

// a's edges, then each pixel's distance (in px, a square ring) to the nearest, up to 4.
const FAR = 5;
const dist = new Uint8Array(n).fill(FAR);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = y * width + x;
    const l = la[i];
    if ((x > 0 && Math.abs(l - la[i - 1]) > opts.edge) || (x < width - 1 && Math.abs(l - la[i + 1]) > opts.edge)
      || (y > 0 && Math.abs(l - la[i - width]) > opts.edge) || (y < height - 1 && Math.abs(l - la[i + width]) > opts.edge)) {
      dist[i] = 0;
    }
  }
}
for (let d = 1; d < FAR; d++) {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (dist[i] !== FAR) continue;
      let near = false;
      for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1) && !near; v++) {
        for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
          if (dist[v * width + u] === d - 1) {
            near = true;
            break;
          }
        }
      }
      if (near) dist[i] = d;
    }
  }
}

const out = {
  pixels: n, brighter: 0, brighterMax: 0, darker: 0, darkerMax: 0, darkerSum: 0,
  darkerByEdgeDistance: { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, '5+': 0 },
};
const marks = opts.marks ? new Uint8Array(A.data) : null;
for (let i = 0; i < n; i++) {
  const d = lb[i] - la[i];
  if (d > opts.threshold) {
    out.brighter++;
    out.brighterMax = Math.max(out.brighterMax, d);
    if (marks) marks.set([255, 0, 0], i * 4);
  } else if (d < -opts.threshold) {
    out.darker++;
    out.darkerMax = Math.max(out.darkerMax, -d);
    out.darkerSum -= d;
    out.darkerByEdgeDistance[dist[i] >= FAR ? '5+' : dist[i]]++;
    if (marks) marks.set([0, 96, 255], i * 4);
  }
}
if (marks) fs.writeFileSync(opts.marks, encodePng({ width, height, data: marks }));
if (opts.json) console.log(JSON.stringify(out));
else {
  const e = out.darkerByEdgeDistance;
  console.log(`brighter by > ${opts.threshold}: ${out.brighter} px (most ${out.brighterMax.toFixed(1)}); darker: ${out.darker} px (most ${out.darkerMax.toFixed(1)}, mean ${(out.darker ? out.darkerSum / out.darker : 0).toFixed(1)}); darker by distance to an edge 0/1/2/3/4/5+ px: ${e[0]}/${e[1]}/${e[2]}/${e[3]}/${e[4]}/${e['5+']}`);
}
process.exit(out.brighter > 0 ? 1 : 0);
