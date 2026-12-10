/**
 * The atlas's frame scan (wasm/atlasFrameScan.c) under ASan. Each case is one call on random pixels, malloc'd with the room
 * the client leaves on both sides of them (src/core/atlas/frameScan.js PIXELS_ROOM) and its scratch at the bytes the client
 * gives it: sheets from 1 texel up, frames inside them, at their edges, past them and outside. The ASan kernel and the
 * shipped one must write the same scans.
 */
import fs from 'node:fs';
import path from 'node:path';

import { bytesOf, firstDifference, rng, snapshot } from '../asanCases.mjs';

const SHEETS = [[1, 1], [3, 5], [8, 8], [9, 31], [64, 64], [65, 40], [130, 97], [333, 12]];
const SCAN_BYTES = 48;

async function scanCase(ctx, seed, [width, height], threshold) {
  const { session } = ctx;
  const { PIXELS_ROOM, scratchBytes } = await ctx.importRepo('src/core/atlas/frameScan.js');
  const r = rng(seed);
  const block = session.malloc(width * height * 4 + 2 * PIXELS_ROOM, 'pixels and their room');
  const pixels = new Uint8Array(session.buffer, block + PIXELS_ROOM, width * height * 4);
  const solid = r();
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i & 3) < 3 ? r() * 256 : r() < solid ? 255 : r() < 0.5 ? 0 : r() * 256;
  const boxes = [[0, 0, width, height], [-3, -2, width + 7, height + 5], [width, height, 4, 4], [width - 1, height - 1, 1, 1]];
  for (let k = 0; k < 40; k++) {
    boxes.push([Math.floor(r() * (width + 8)) - 4, Math.floor(r() * (height + 8)) - 4, 1 + Math.floor(r() * width), 1 + Math.floor(r() * height)]);
  }
  const frames = session.alloc(Int32Array, boxes.length * 4, 'frames');
  frames.set(boxes.flat());
  const scans = session.alloc(Uint8Array, boxes.length * SCAN_BYTES, 'scans');
  const scratch = session.alloc(Uint8Array, scratchBytes(width), 'scratch');
  const run = (scan, fill) => {
    bytesOf(scans).fill(0x77);
    scratch.fill(fill);
    scan(block + PIXELS_ROOM, width, height, frames.byteOffset, scans.byteOffset, boxes.length, threshold, scratch.byteOffset);
    return snapshot(scans);
  };
  const got = run(session.fn('atlas_scan_frames'), 0xa5);
  const module = await WebAssembly.compile(fs.readFileSync(path.join(ctx.root, 'src', 'wasm', 'engine.wasm')));
  const { exports } = await WebAssembly.instantiate(module, { env: { memory: session.memory } });
  const at = firstDifference(got, run(exports.atlas_scan_frames, 0x5a));
  return { calls: 1, rows: boxes.length, mismatch: at < 0 ? null : `byte ${at % SCAN_BYTES} of the scan of frame ${boxes[Math.floor(at / SCAN_BYTES)]}` };
}

export default {
  name: 'atlasFrameScan',
  sources: ['wasm/atlasFrameScan.c'],
  exports: ['atlas_scan_frames'],

  async groups({ quick }) {
    return SHEETS.map((sheet, s) => ({
      label: `a sheet of ${sheet.join(' x ')} px`,
      cases: [-1, 0, 127, 254].flatMap((threshold) => Array.from({ length: quick ? 3 : 15 }, (_, i) => ({
        label: `threshold ${threshold}, sheet ${i}`,
        run: (ctx) => scanCase(ctx, 1 + s * 1000 + i * 10 + (threshold & 7), sheet, threshold),
      }))),
    }));
  },
};
