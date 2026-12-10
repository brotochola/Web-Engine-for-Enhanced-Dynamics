/**
 * The atlas packer (wasm/atlasPack.c) under ASan. Each case is one bin: the regions of its record malloc'd one by one at
 * the bytes the client gives them (src/core/atlas/maxRectsPacker.js packerRegions), some rectangles taken out of it, and a
 * list of frames packed. The ASan kernel and the shipped one must place every frame at the same corner, and run out of room
 * at the same frame: rooms from 8 rectangles up, which the list soon fills, and larger ones it does not.
 */
import fs from 'node:fs';
import path from 'node:path';

import { rng } from '../asanCases.mjs';

const BINS = [[8192, 8192], [1024, 768], [100, 37], [64, 64], [63, 4096], [32768, 32768], [1, 1]];
const ROOMS = [8, 16, 64, 256, 2048];
const SIDES = [[1, 70], [4, 40], [30, 300], [60, 68], [500, 3000]];

async function shipped(ctx) {
  const module = await WebAssembly.compile(fs.readFileSync(path.join(ctx.root, 'src', 'wasm', 'engine.wasm')));
  return (await WebAssembly.instantiate(module, { env: { memory: ctx.session.memory } })).exports;
}

async function packCase(ctx, seed, [width, height], room, [least, most], count) {
  const { session } = ctx;
  const { packerRegions } = await ctx.importRepo('src/core/atlas/maxRectsPacker.js');
  const r = rng(seed);
  const padding = seed % 3;
  const side = () => least + Math.floor(r() * (most - least)) + 2 * padding;
  const { columns, rows, bytes } = packerRegions(width, height, room);
  const record = session.alloc(Uint32Array, 27, 'record');
  record.set([room, padding, columns, rows, ...bytes.map((n, i) => session.malloc(n, `region ${i}`))]);
  const sizes = session.alloc(Uint32Array, 2 * count, 'sizes');
  for (let i = 0; i < sizes.length; i++) sizes[i] = side();
  const taken = Array.from({ length: 5 }, () => {
    const x = Math.floor(r() * (width + 100)) - 50;
    const y = Math.floor(r() * (height + 100)) - 50;
    return [x, y, x + side(), y + side()];
  });
  const corners = session.alloc(Int32Array, 2 * count, 'corners');
  const run = (kernel) => {
    corners.fill(-7);
    kernel.atlas_open(record.byteOffset, width, height);
    const took = taken.map((rect) => kernel.atlas_place(record.byteOffset, ...rect));
    const done = kernel.atlas_pack(record.byteOffset, sizes.byteOffset, corners.byteOffset, count, seed % 4 === 0 ? 1 : 0);
    return [...took, done, ...corners].join(' ');
  };
  const asan = Object.fromEntries(['atlas_open', 'atlas_place', 'atlas_pack'].map((name) => [name, session.fn(name)]));
  const got = run(asan);
  return { calls: 2 + taken.length, rows: count, mismatch: got === run(await shipped(ctx)) ? null : 'another corner' };
}

export default {
  name: 'atlasPack',
  sources: ['wasm/atlasPack.c'],
  exports: ['atlas_open', 'atlas_place', 'atlas_pack'],

  async groups({ quick }) {
    return BINS.map((bin, b) => ({
      label: `a bin of ${bin.join(' x ')} px`,
      cases: ROOMS.flatMap((room, i) => SIDES.map((sides, j) => ({
        label: `room ${room}, sides ${sides.join(' to ')}`,
        run: (ctx) => packCase(ctx, 1 + b * 100 + i * 10 + j, bin, room, sides, quick ? 300 : 2000),
      }))),
    }));
  },
};
