/**
 * WS-4: the animation-end pass's scan (wasm/animScan.c) under ASan. Each case is one call of each form (sprite_end_scan,
 * clip_end_scan) on random columns malloc'd at exactly the entities' count (an entity past the last one's bytes is a
 * report), over a window first..last of a chunk: ids in order (the kernel's runs of sixteen, up to the last entity), in
 * order with gaps (its sixteen within 32 and four within 16, up to the last entity), shuffled, and mixed; every value a
 * test reads at its borders (loop 0, 1 and 2, a NaN or negative rate, a start of 2^32 - 1, an end told and one past it). The ASan kernel and the shipped one must keep the same places, in the
 * same order.
 */
import fs from 'node:fs';
import path from 'node:path';

import { firstDifference, rng, snapshot } from '../asanCases.mjs';

const COUNTS = [[1, 1], [3, 3], [4, 4], [7, 5], [64, 64], [100, 37], [4096, 4096], [5000, 4096]];
const FORMS = ['sprite_end_scan', 'clip_end_scan'];

async function scanCase(ctx, seed, entities, count, order) {
  const { session } = ctx;
  const { ANIM_SCAN_SLOTS } = await ctx.importRepo('src/wasm/kernelTables.js');
  const r = rng(seed);
  const loop = session.alloc(Uint8Array, entities, 'loop');
  const rate = session.alloc(Float32Array, entities, 'animationRate');
  const start = session.alloc(Uint32Array, entities, 'animationStart');
  const seen = session.alloc(Uint32Array, entities, 'animationEndSeen');
  const ids = session.alloc(Uint32Array, count, 'ids');
  const out = session.alloc(Uint32Array, count, 'out');
  const RATES = [0, 0.012, 0.5, NaN, -1, Infinity];
  const STARTS = [0, 1, 1000, 0x3fffffff, 0xfffffffe, 0xffffffff];
  for (let e = 0; e < entities; e++) {
    loop[e] = r() < 0.5 ? 0 : r() < 0.8 ? 1 : 2;
    rate[e] = r() < 0.7 ? 0.012 : RATES[Math.floor(r() * RATES.length)];
    start[e] = STARTS[Math.floor(r() * STARTS.length)];
    const s = r();
    seen[e] = s < 0.3 ? (start[e] + 1) >>> 0 : s < 0.5 ? start[e] : s < 0.6 ? 0 : (start[e] + 2) >>> 0;
  }
  // ids: in order up to the last entity, in order with gaps of one up to it, shuffled, or runs and jumps.
  if (order === 'gaps') {
    let e = entities - 1;
    for (let i = count - 1; i >= 0; i--) {
      ids[i] = e;
      e -= e > i && r() < 0.3 ? 2 : 1;
    }
  }
  for (let i = 0; i < count && order !== 'gaps'; i++) {
    ids[i] = order === 'ordered' ? entities - count + i
      : order === 'shuffled' ? Math.floor(r() * entities)
        : (i & 4 ? entities - 1 - (i % entities) : i % entities);
  }
  // A window of the chunk: all of it, or from a place past an end told to the end or a little further.
  const first = r() < 0.5 ? 0 : Math.floor(r() * count);
  const last = r() < 0.5 ? count : Math.min(count, first + Math.floor(r() * 70));
  const table = session.alloc(Uint32Array, ANIM_SCAN_SLOTS.length, 'table');
  const columns = { ids, out, loop, rate, start, seen };
  ANIM_SCAN_SLOTS.forEach((name, s) => { table[s] = columns[name].byteOffset; });
  const run = (scan) => {
    out.fill(0x77777777);
    const kept = scan(table.byteOffset, first, last);
    return { kept, places: snapshot(out).slice(0, kept * 4) };
  };
  const module = await WebAssembly.compile(fs.readFileSync(path.join(ctx.root, 'src', 'wasm', 'engine.wasm')));
  const { exports } = await WebAssembly.instantiate(module, { env: { memory: session.memory } });
  const mismatches = [];
  for (const form of FORMS) {
    const got = run(session.fn(form));
    const want = run(exports[form]);
    const at = got.kept === want.kept ? firstDifference(got.places, want.places) : 0;
    if (at >= 0) mismatches.push(`${form}: kept ${got.kept} against ${want.kept}, byte ${at}`);
  }
  return { calls: FORMS.length, rows: (last - first) * FORMS.length, mismatch: mismatches.length ? mismatches.join('; ') : null };
}

export default {
  name: 'animScan',
  sources: ['wasm/animScan.c'],
  exports: FORMS,

  async groups({ quick }) {
    return COUNTS.map(([entities, count], c) => ({
      label: `${count} ids of ${entities} entities`,
      cases: ['ordered', 'gaps', 'shuffled', 'mixed'].flatMap((order, o) => Array.from({ length: quick ? 2 : 8 }, (_, i) => ({
        label: `${order}, world ${i}`,
        run: (ctx) => scanCase(ctx, 1 + c * 1000 + o * 100 + i, entities, Math.min(count, entities), order),
      }))),
    }));
  },
};
