/**
 * WS-5: the screen pass's scan (wasm/screenScan.c) under ASan. Each case scans one chunk to its end the way the logic
 * worker does (from 0, then from each found position plus one) on random columns malloc'd at exactly the entities'
 * count (an entity past the last one's bytes is a report): ids in order (the kernel's runs of four, up to the last
 * entity), shuffled, and mixed; positions exactly on each edge of the view and a float either side, NaN and infinities,
 * active 0, 1 and 2, seen 0 and 1. The ASan kernel and the shipped one must find the same positions with the same
 * `visited` and `on` words.
 */
import fs from 'node:fs';
import path from 'node:path';

import { firstDifference, rng } from '../asanCases.mjs';

const COUNTS = [[1, 1], [3, 3], [4, 4], [7, 5], [64, 64], [100, 37], [4096, 4096], [5000, 4096]];
const VIEW = { zoom: 1.25, camX: 100.5, camY: -40.25, w: 800, h: 600 };

/** A float32 next to `a` (b 0: a itself). */
function near(a, b) {
  if (b === 0) return a;
  const f = new Float32Array([a]);
  new Int32Array(f.buffer)[0] += b === 1 ? 1 : -1;
  return f[0];
}

async function scanCase(ctx, seed, entities, count, order) {
  const { session } = ctx;
  const { SCREEN_SCAN_SLOTS } = await ctx.importRepo('src/wasm/kernelTables.js');
  const r = rng(seed);
  const active = session.alloc(Uint8Array, entities, 'Transform.active');
  const xs = session.alloc(Float32Array, entities, 'Transform.x');
  const ys = session.alloc(Float32Array, entities, 'Transform.y');
  const seen = session.alloc(Uint8Array, entities, 'seen');
  const ids = session.alloc(Uint32Array, count, 'ids');
  const right = VIEW.camX + VIEW.w / VIEW.zoom;
  const bottom = VIEW.camY + VIEW.h / VIEW.zoom;
  const EDGES_X = [VIEW.camX, right];
  const EDGES_Y = [VIEW.camY, bottom];
  for (let e = 0; e < entities; e++) {
    const a = r();
    active[e] = a < 0.85 ? 1 : a < 0.95 ? 0 : 2;
    seen[e] = r() < 0.5 ? 1 : 0;
    const k = r();
    if (k < 0.6) {
      xs[e] = VIEW.camX - 200 + r() * (VIEW.w / VIEW.zoom + 400);
      ys[e] = VIEW.camY - 200 + r() * (VIEW.h / VIEW.zoom + 400);
    } else if (k < 0.95) {
      xs[e] = r() < 0.5 ? near(Math.fround(EDGES_X[Math.floor(r() * 2)]), Math.floor(r() * 3)) : VIEW.camX + r() * 600;
      ys[e] = r() < 0.5 ? near(Math.fround(EDGES_Y[Math.floor(r() * 2)]), Math.floor(r() * 3)) : VIEW.camY + r() * 400;
    } else {
      xs[e] = [NaN, Infinity, -Infinity][Math.floor(r() * 3)];
      ys[e] = 10;
    }
  }
  // ids: in order up to the last entity, shuffled, or runs and jumps.
  for (let i = 0; i < count; i++) {
    ids[i] = order === 'ordered' ? entities - count + i
      : order === 'shuffled' ? Math.floor(r() * entities)
        : (i & 4 ? entities - 1 - (i % entities) : i % entities);
  }
  const table = session.alloc(Uint32Array, SCREEN_SCAN_SLOTS.length, 'table');
  const columns = { ids, active, x: xs, y: ys, seen };
  SCREEN_SCAN_SLOTS.forEach((name, s) => { table[s] = columns[name] ? columns[name].byteOffset : 0; });
  const visitedSlot = SCREEN_SCAN_SLOTS.indexOf('visited');
  const onSlot = SCREEN_SCAN_SLOTS.indexOf('on');
  const run = (scan) => {
    const found = [];
    let calls = 0;
    for (let from = 0; ; ) {
      table[visitedSlot] = 0x77777777;
      table[onSlot] = 0x77777777;
      const hit = scan(table.byteOffset, from, count, VIEW.zoom, VIEW.camX, VIEW.camY, VIEW.w, VIEW.h);
      calls++;
      found.push(hit, table[visitedSlot], hit < count ? table[onSlot] : 0);
      if (hit >= count) break;
      from = hit + 1;
    }
    return { calls, words: Buffer.from(new Uint32Array(found).buffer) };
  };
  const got = run(session.fn('screen_change_scan'));
  const module = await WebAssembly.compile(fs.readFileSync(path.join(ctx.root, 'src', 'wasm', 'engine.wasm')));
  const { exports } = await WebAssembly.instantiate(module, { env: { memory: session.memory } });
  const want = run(exports.screen_change_scan);
  const at = firstDifference(got.words, want.words);
  return { calls: got.calls, rows: count, mismatch: at < 0 ? null : `word ${at >> 2} of ${got.words.length >> 2}` };
}

export default {
  name: 'screenScan',
  sources: ['wasm/screenScan.c'],
  exports: ['screen_change_scan'],

  async groups({ quick }) {
    return COUNTS.map(([entities, count], c) => ({
      label: `${count} ids of ${entities} entities`,
      cases: ['ordered', 'shuffled', 'mixed'].flatMap((order, o) => Array.from({ length: quick ? 2 : 8 }, (_, i) => ({
        label: `${order}, world ${i}`,
        run: (ctx) => scanCase(ctx, 1 + c * 1000 + o * 100 + i, entities, Math.min(count, entities), order),
      }))),
    }));
  },
};
