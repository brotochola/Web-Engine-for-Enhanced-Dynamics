#!/usr/bin/env node
// Kernel: listGidPages + packGidStacksRgba8 (the GID texture one draw reads, its layers stacked tile by tile: E-432).
//
//   node tests/bench/tilemapGidMicrobench.mjs

import assert from 'node:assert/strict';

import {
  listGidPages,
  gidPageSize,
  packGidStacksRgba8,
} from '../../src/render/tilemapGid.js';
import { unpackGidRgba8 } from '../reference/tilemapGidJs.mjs';
import { parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const args = parseArgs();
const OUTPUT = args.output ? String(args.output) : null;
const MAP = Number(args.map ?? 2082);
const HEIGHT = Number(args.height ?? 416);
const PAGE = Number(args.page ?? 2048);

const pages = listGidPages(MAP, HEIGHT, PAGE);
assert.ok(pages.length > 0, 'no pages');
const first = pages[0];
const { pageW, pageH } = gidPageSize(first);
assert.ok(pageW > 0 && pageH > 0);

// A ground that covers the map and two layers with a tile in one of 3 and one of 11 places, as a map's details are.
const ground = new Int32Array(MAP * HEIGHT);
const detail = new Int32Array(MAP * HEIGHT);
const props = new Int32Array(MAP * HEIGHT);
for (let i = 0; i < ground.length; i++) {
  ground[i] = (i % 97) + 1;
  if (i % 3 === 0) detail[i] = (i % 89) + 1;
  if (i % 11 === 0) props[i] = (i % 83) + 1;
}
const layers = [ground, detail, props];
const { depth, bytes } = packGidStacksRgba8(layers, MAP, first);
assert.equal(depth, 3);
assert.equal(bytes.length, pageW * pageH * depth * 4);
assert.equal(unpackGidRgba8(bytes[4], bytes[5], bytes[6], bytes[7]), ground[1] >>> 0, 'tile 1 has the ground alone');

let pageChecksum = pages.length;
for (let i = 0; i < pages.length; i++) {
  pageChecksum = (pageChecksum + pages[i].minX + pages[i].maxX * 3 + pages[i].minY * 7) | 0;
}

const cases = {
  listGidPages: timeIt(
    `listGidPages ${MAP}x${HEIGHT} page=${PAGE}`,
    (iters) => {
      let acc = 0;
      for (let i = 0; i < iters; i++) {
        const list = listGidPages(MAP + (i % 3), HEIGHT, PAGE);
        acc += list.length + list[0].maxX;
      }
      if (acc === -1) throw new Error('unreachable');
    },
    { iterations: Number(args.iters ?? 20000) }
  ),
  packGidStacksRgba8: timeIt(
    `packGidStacksRgba8 ${pageW}x${pageH}, ${layers.length} layers`,
    (iters) => {
      let acc = 0;
      for (let i = 0; i < iters; i++) {
        acc += packGidStacksRgba8(layers, MAP, first).depth;
      }
      if (acc === -1) throw new Error('unreachable');
    },
    { iterations: Number(args.iters ?? 20) }
  ),
};

const report = {
  feature: 'tilemap-gid',
  map: MAP,
  height: HEIGHT,
  page: PAGE,
  pageCount: pages.length,
  checksum: pageChecksum,
  cases,
};
if (OUTPUT) writeReport(OUTPUT, report);
console.log(`listGidPages ${Math.round(cases.listGidPages.opsPerSec).toLocaleString()} ops/s pages=${pages.length}`);
console.log(`packGidStacksRgba8 ${cases.packGidStacksRgba8.opsPerSec.toFixed(1)} ops/s (${pageW}x${pageH}, ${layers.length} layers)`);
