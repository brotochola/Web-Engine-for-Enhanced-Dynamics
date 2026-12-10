// The atlas's kernels in Chrome (E-604 the packer, E-605 the frame scan) against the JavaScript they replaced, each with
// all it costs the atlas worker: what its instance takes to make, its first run (Liftoff's code, V8's optimized one still
// on its way) and the median of the next ones, the copies into the kernel's memory in all of them. The JavaScript's first
// run is a cold one too: a load packs once.
//   MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/atlasKernels.mjs \
//     [--args '{"atlas":"/demos/lpcCrowdDemo/baked/bigAtlas.json","rows":54,"reps":7}']
// Each reading is of a fresh page: the first run is cold once. `js: true` runs the JavaScript first, `false` the kernels.
import { characterSheet, packAtlasRects, rectsOfBakedAtlas } from '../atlasKernelCases.mjs';
import { atlasKernelsFrom, takeAtlasKernels } from '/src/core/atlas/atlasKernels.js';
import { scanFrames } from '/src/core/atlas/frameScan.js';
import { MaxRectsPacker } from '/src/core/atlas/maxRectsPacker.js';
import { MaxRectsPackerIndexed } from '/tests/reference/maxRectsPackerIndexed.mjs';
import { scanFramesReference } from '/tests/reference/frameScan.mjs';

const readJson = async (url) => (await fetch(url)).json();

async function time(work) {
  const t0 = performance.now();
  const value = await work();
  return { ms: +(performance.now() - t0).toFixed(2), value };
}

/** The first run and the median of `reps` more, with what the last one gave. */
async function runs(work, reps) {
  const first = await time(work);
  const next = [];
  for (let i = 0; i < reps; i++) next.push(await time(work));
  const ms = next.map((r) => r.ms).sort((a, b) => a - b);
  return { firstMs: first.ms, medianMs: ms[ms.length >> 1], value: next.at(-1).value };
}

export async function run({ atlas = null, rows = 54, reps = 7, js = false } = {}) {
  const rects = atlas === null ? await readJson('/tests/fixtures/atlasRects.buenosAires.json') : rectsOfBakedAtlas(await readJson(atlas));
  rects.count ??= rects.sizes.length >> 1;
  const { pixels, frames } = characterSheet(rows);
  const compile = await time(() => WebAssembly.compileStreaming(fetch('/src/wasm/engine.wasm')));
  atlasKernelsFrom(compile.value);
  const bind = await time(takeAtlasKernels);

  const pack = {};
  const scan = {};
  for (const side of js ? ['js', 'c'] : ['c', 'js']) {
    pack[side] = await runs(() => packAtlasRects(side === 'c' ? MaxRectsPacker : MaxRectsPackerIndexed, rects), reps);
    scan[side] = await runs(() => (side === 'c' ? scanFrames : scanFramesReference)(pixels, frames, 0), reps);
  }
  const same = String(pack.c.value.placed) === String(pack.js.value.placed) && JSON.stringify(scan.c.value) === JSON.stringify(scan.js.value);
  const times = ({ firstMs, medianMs }) => ({ firstMs, medianMs });
  return {
    compileMs: compile.ms, instantiateBothMs: bind.ms, same,
    pack: { rects: rects.count, js: times(pack.js), c: times(pack.c) },
    scan: { frames: frames.length, js: times(scan.js), c: times(scan.c) },
  };
}
