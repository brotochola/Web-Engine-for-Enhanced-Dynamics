/**
 * The atlas bake's pixel loops (wasm/bakeLoops.c, WS-9) under ASan. Each case is a frame's two calls on random heights and
 * opaque bytes, each array malloc'd alone at its exact size (heights, their copy, opaque bytes, normals): a read past the
 * frame lands in a redzone. Frames from 1 px up, 1 to 3 px wide or high, and every width a row's four-pixel steps leave 0
 * to 3 pixels after. The ASan kernel and the shipped one must write the same heights and normals.
 */
import fs from 'node:fs';
import path from 'node:path';

import { bytesOf, firstDifference, rng, snapshot } from '../asanCases.mjs';

const FRAMES = [[1, 1], [1, 9], [9, 1], [2, 2], [2, 7], [3, 3], [3, 12], [12, 3], [4, 4], [5, 5], [6, 6], [7, 9], [8, 5], [33, 17], [64, 40]];

async function frameCase(ctx, seed, [w, h]) {
  const { session } = ctx;
  const r = rng(seed);
  const n = w * h;
  const fill = r();
  const heights = session.alloc(Float32Array, n, 'heights');
  const src = session.alloc(Float32Array, n, 'heights\' copy');
  const opaque = session.alloc(Uint8Array, n, 'opaque bytes');
  const normals = session.alloc(Float32Array, n * 3, 'normals');
  const start = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    opaque[p] = r() < fill ? 1 : 0;
    start[p] = [0, 3, 10][Math.floor(r() * 3)] + r();
  }
  const run = (fix, sobel) => {
    heights.set(start);
    bytesOf(normals).fill(0x77);
    const raised = fix(heights.byteOffset, src.byteOffset, opaque.byteOffset, w, h, 3);
    sobel(heights.byteOffset, opaque.byteOffset, normals.byteOffset, w, h, 1.5);
    return { raised, heights: snapshot(heights), normals: snapshot(normals) };
  };
  const got = run(session.fn('bake_fix_outline'), session.fn('bake_normals_from_height'));
  const module = await WebAssembly.compile(fs.readFileSync(path.join(ctx.root, 'src', 'wasm', 'engine.wasm')));
  const { exports } = await WebAssembly.instantiate(module, { env: { memory: session.memory } });
  const want = run(exports.bake_fix_outline, exports.bake_normals_from_height);
  let mismatch = null;
  if (got.raised !== want.raised) mismatch = `raised ${got.raised}, shipped ${want.raised}`;
  else if (firstDifference(got.heights, want.heights) >= 0) mismatch = `heights byte ${firstDifference(got.heights, want.heights)}`;
  else if (firstDifference(got.normals, want.normals) >= 0) mismatch = `normals byte ${firstDifference(got.normals, want.normals)}`;
  return { calls: 2, rows: n, mismatch };
}

export default {
  name: 'bakeLoops',
  sources: ['wasm/bakeLoops.c'],
  exports: ['bake_fix_outline', 'bake_normals_from_height'],

  async groups({ quick }) {
    return FRAMES.map((frame, f) => ({
      label: `a frame of ${frame.join(' x ')} px`,
      cases: Array.from({ length: quick ? 4 : 20 }, (_, i) => ({
        label: `frame ${i}`,
        run: (ctx) => frameCase(ctx, 1 + f * 1000 + i, frame),
      })),
    }));
  },
};
