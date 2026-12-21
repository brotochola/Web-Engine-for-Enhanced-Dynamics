/**
 * WS-1: the facing pass's scan (wasm/facingScan.c) under ASan. Each case is one call on random columns malloc'd at
 * exactly the entities' count (an entity past the last one's bytes is a report): ids in order (the kernel's runs of
 * four, up to the last entity), shuffled, and mixed; every value a stand test reads at its borders (speeds of 4 px/s and
 * around, NaN, the direction none). The ASan kernel and the shipped one must keep the same ids, in the same order.
 */
import fs from 'node:fs';
import path from 'node:path';

import { firstDifference, rng, snapshot } from '../asanCases.mjs';

const COUNTS = [[1, 1], [3, 3], [4, 4], [7, 5], [64, 64], [100, 37], [4096, 4096], [5000, 4096]];

async function scanCase(ctx, seed, entities, count, order) {
  const { session } = ctx;
  const { FACING_SCAN_SLOTS } = await ctx.importRepo('src/wasm/kernelTables.js');
  const r = rng(seed);
  const active = session.alloc(Uint8Array, entities, 'Transform.active');
  const from = session.alloc(Uint8Array, entities, 'facingFrom');
  const body = session.alloc(Uint8Array, entities, 'RigidBody.active');
  const dir = session.alloc(Uint16Array, entities, 'directionIndex');
  const heard = session.alloc(Uint16Array, entities, 'notified');
  const vx = session.alloc(Float32Array, entities, 'vx');
  const vy = session.alloc(Float32Array, entities, 'vy');
  const ids = session.alloc(Uint32Array, count, 'ids');
  const out = session.alloc(Uint32Array, count, 'out');
  const SPEEDS = [0, 1, 3.99, 4, 4.0001, 2.8284270763397217, NaN, Infinity, -Infinity, 60];
  for (let e = 0; e < entities; e++) {
    active[e] = r() < 0.9 ? 1 : 0;
    from[e] = r() < 0.85 ? 1 : Math.floor(r() * 3);
    body[e] = r() < 0.9 ? 1 : 0;
    dir[e] = r() < 0.05 ? 65535 : Math.floor(r() * 8);
    heard[e] = r() < 0.9 ? dir[e] : Math.floor(r() * 8);
    vx[e] = r() < 0.7 ? 0 : SPEEDS[Math.floor(r() * SPEEDS.length)];
    vy[e] = r() < 0.7 ? 0 : -SPEEDS[Math.floor(r() * SPEEDS.length)];
  }
  // ids: in order up to the last entity, shuffled, or runs and jumps.
  for (let i = 0; i < count; i++) {
    ids[i] = order === 'ordered' ? entities - count + i
      : order === 'shuffled' ? Math.floor(r() * entities)
        : (i & 4 ? entities - 1 - (i % entities) : i % entities);
  }
  const table = session.alloc(Uint32Array, FACING_SCAN_SLOTS.length, 'table');
  const columns = { ids, out, active, facingFrom: from, body, directionIndex: dir, notified: heard, vx, vy };
  FACING_SCAN_SLOTS.forEach((name, s) => { table[s] = columns[name].byteOffset; });
  const run = (scan) => {
    out.fill(0x77777777);
    const kept = scan(table.byteOffset, count);
    return { kept, ids: snapshot(out).slice(0, kept * 4) };
  };
  const got = run(session.fn('facing_stand_scan'));
  const module = await WebAssembly.compile(fs.readFileSync(path.join(ctx.root, 'src', 'wasm', 'engine.wasm')));
  const { exports } = await WebAssembly.instantiate(module, { env: { memory: session.memory } });
  const want = run(exports.facing_stand_scan);
  const at = got.kept === want.kept ? firstDifference(got.ids, want.ids) : 0;
  return { calls: 1, rows: count, mismatch: at < 0 ? null : `kept ${got.kept} against ${want.kept}, byte ${at}` };
}

export default {
  name: 'facingScan',
  sources: ['wasm/facingScan.c'],
  exports: ['facing_stand_scan'],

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
