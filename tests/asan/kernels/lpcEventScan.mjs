/**
 * WS-6: the .lpc step-event pass's scan (wasm/animScan.c lpc_event_scan, lpc_event_scan_shared) under ASan. Each case
 * runs each form over a window first..last of a chunk as logicWorker.js _scanEvents does (from the first place, then
 * from each survivor's next), on random columns malloc'd at exactly the entities' count (an entity past the last one's
 * bytes is a report): ids in order (the kernel's fours, up to the last entity), in order with gaps, shuffled, and mixed;
 * every value a test reads at its borders (a NaN, negative, infinite or huge rate, a start of 2^32 - 1, a told range at
 * the clock or past it, a next event of 0, 1 or none). The ASan kernel and the shipped one must return the same places
 * and leave the same eventUnits.
 */
import fs from 'node:fs';
import path from 'node:path';

import { firstDifference, rng, snapshot } from '../asanCases.mjs';

const COUNTS = [[1, 1], [3, 3], [4, 4], [7, 5], [64, 64], [100, 37], [4096, 4096], [5000, 4096]];
const FORMS = ['lpc_event_scan', 'lpc_event_scan_shared'];

async function scanCase(ctx, seed, entities, count, order) {
  const { session } = ctx;
  const { LPC_EVENT_SLOTS } = await ctx.importRepo('src/wasm/kernelTables.js');
  const r = rng(seed);
  const active = session.alloc(Uint8Array, entities, 'active');
  const lpc = session.alloc(Uint8Array, entities, 'lpc');
  const rate = session.alloc(Float32Array, entities, 'animationRate');
  const start = session.alloc(Uint32Array, entities, 'animationStart');
  const eventStart = session.alloc(Uint32Array, entities, 'eventStart');
  const eventUnits = session.alloc(Uint32Array, entities, 'eventUnits');
  const eventNext = session.alloc(Uint32Array, entities, 'eventNext');
  const ids = session.alloc(Uint32Array, count, 'ids');
  const RATES = [0, 0.012, 0.5, NaN, -1, Infinity, 1e30];
  const STARTS = [0, 1, 1000, 0x3fffffff, 0xfffffffe, 0xffffffff];
  const NEXTS = [0, 1, 50, 0x40000000, 0xffffffff];
  const NOWS = [0, 1000, 0x3fffffff, 123456, 0xffffffff];
  const now = NOWS[Math.floor(r() * NOWS.length)];
  for (let e = 0; e < entities; e++) {
    active[e] = r() < 0.9 ? 1 : 0;
    lpc[e] = r() < 0.9 ? 1 : r() < 0.5 ? 0 : 2;
    rate[e] = r() < 0.7 ? 0.012 : RATES[Math.floor(r() * RATES.length)];
    start[e] = r() < 0.6 ? (now - Math.floor(r() * 5000)) >>> 0 : STARTS[Math.floor(r() * STARTS.length)];
    const s = r();
    eventStart[e] = s < 0.7 ? (start[e] + 1) >>> 0 : s < 0.85 ? start[e] : 0;
    const u = r();
    eventUnits[e] = u < 0.6 ? Math.floor(r() * 60) : u < 0.8 ? 0 : u < 0.9 ? 0x40000001 : 0xffffffff;
    eventNext[e] = r() < 0.7 ? eventUnits[e] + Math.floor(r() * 80) : NEXTS[Math.floor(r() * NEXTS.length)];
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
  const first = r() < 0.5 ? 0 : Math.floor(r() * count);
  const last = r() < 0.5 ? count : Math.min(count, first + Math.floor(r() * 70));
  const table = session.alloc(Uint32Array, LPC_EVENT_SLOTS.length, 'table');
  const columns = { ids, active, lpc, rate, start, eventStart, eventUnits, eventNext };
  LPC_EVENT_SLOTS.forEach((name, s) => { table[s] = columns[name].byteOffset; });
  const units0 = eventUnits.slice();
  const run = (scan) => {
    eventUnits.set(units0);
    const places = [];
    let at = scan(table.byteOffset, first, last, now);
    while (at < last) {
      places.push(at);
      at = scan(table.byteOffset, at + 1, last, now);
    }
    places.push(at);
    return { places, units: snapshot(eventUnits) };
  };
  const module = await WebAssembly.compile(fs.readFileSync(path.join(ctx.root, 'src', 'wasm', 'engine.wasm')));
  const { exports } = await WebAssembly.instantiate(module, { env: { memory: session.memory } });
  const mismatches = [];
  let calls = 0;
  for (const form of FORMS) {
    const got = run(session.fn(form));
    const want = run(exports[form]);
    calls += got.places.length;
    if (got.places.join() !== want.places.join()) mismatches.push(`${form}: places ${got.places.slice(0, 8)} against ${want.places.slice(0, 8)}`);
    else {
      const at = firstDifference(got.units, want.units);
      if (at >= 0) mismatches.push(`${form}: eventUnits byte ${at}`);
    }
  }
  return { calls, rows: (last - first) * FORMS.length, mismatch: mismatches.length ? mismatches.join('; ') : null };
}

export default {
  name: 'lpcEventScan',
  sources: ['wasm/animScan.c'],
  exports: FORMS,

  async groups({ quick }) {
    return COUNTS.map(([entities, count], c) => ({
      label: `${count} ids of ${entities} entities`,
      cases: ['ordered', 'gaps', 'shuffled', 'mixed'].flatMap((order, o) => Array.from({ length: quick ? 2 : 8 }, (_, i) => ({
        label: `${order}, world ${i}`,
        run: (ctx) => scanCase(ctx, 7 + c * 1000 + o * 100 + i, entities, Math.min(count, entities), order),
      }))),
    }));
  },
};
