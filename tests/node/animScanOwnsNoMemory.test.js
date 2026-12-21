// The scan kernels (wasm/animScan.c: the animation-end scans, WS-4; the .lpc step-event scan, WS-6) own no memory
// (wasmMemoryMap.js): no statics, no stack. A stack frame in a leaf function of a module whose stack pointer is never
// written becomes a fixed address under 64 KiB, which the engine block lends to the render queue (standalone) or which
// is Box2D's own memory. Every form runs on columns past 128 KiB of a memory whose first 128 KiB hold a pattern, over
// the orders that take each path (consecutive fours and sixteens, sorted gaps, scattered ids); the pattern must stay.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ANIM_SCAN_SLOTS, LPC_EVENT_SLOTS } from '../../src/wasm/kernelTables.js';

const LOW = 128 * 1024;
const N = 4096;

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('the scan kernels write nothing outside the columns they are given (no stack frame, no statics)', async () => {
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
  const module = new WebAssembly.Module(readFileSync(new URL('../fixtures/wasm/animScan.wasm', import.meta.url)));
  const { exports } = new WebAssembly.Instance(module, { env: { memory } });
  const low = new Uint8Array(memory.buffer, 0, LOW);
  low.fill(0xa5);
  let at = LOW;
  const column = (Kind, n) => {
    const view = new Kind(memory.buffer, at, n);
    at = (at + view.byteLength + 63) & ~63;
    return view;
  };
  const r = rng(0x5ca1ab1e);
  const ids = column(Uint32Array, N);
  const out = column(Uint32Array, N);
  const loop = column(Uint8Array, N);
  const active = column(Uint8Array, N);
  const lpc = column(Uint8Array, N);
  const rate = column(Float32Array, N);
  const start = column(Uint32Array, N);
  const seen = column(Uint32Array, N);
  const eventStart = column(Uint32Array, N);
  const eventUnits = column(Uint32Array, N);
  const eventNext = column(Uint32Array, N);
  const endTable = column(Uint32Array, ANIM_SCAN_SLOTS.length);
  const eventTable = column(Uint32Array, LPC_EVENT_SLOTS.length);
  const byName = { ids, out, loop, active, lpc, rate, start, seen, eventStart, eventUnits, eventNext };
  ANIM_SCAN_SLOTS.forEach((name, s) => { endTable[s] = byName[name].byteOffset; });
  LPC_EVENT_SLOTS.forEach((name, s) => { eventTable[s] = byName[name].byteOffset; });
  const now = 5000;
  let calls = 0;
  for (const order of ['ordered', 'gaps', 'shuffled']) {
    for (let e = 0; e < N; e++) {
      loop[e] = r() < 0.5 ? 0 : 1;
      active[e] = r() < 0.95 ? 1 : 0;
      lpc[e] = r() < 0.95 ? 1 : 0;
      rate[e] = r() < 0.9 ? 0.5 + r() : 0;
      start[e] = Math.floor(r() * now);
      seen[e] = r() < 0.5 ? start[e] + 1 : 0;
      eventStart[e] = r() < 0.8 ? start[e] + 1 : 0;
      eventUnits[e] = Math.floor(r() * 2000);
      eventNext[e] = eventUnits[e] + Math.floor(r() * 3000);
    }
    let e = 0;
    for (let i = 0; i < N; i++) {
      ids[i] = order === 'ordered' ? i : order === 'gaps' ? Math.min(N - 1, e) : Math.floor(r() * N);
      e += r() < 0.2 ? 2 : 1;
    }
    for (const form of ['sprite_end_scan', 'clip_end_scan']) {
      exports[form](endTable.byteOffset, 0, N);
      calls++;
    }
    for (const form of ['lpc_event_scan', 'lpc_event_scan_shared']) {
      let place = exports[form](eventTable.byteOffset, 0, N, now);
      calls++;
      while (place < N) {
        place = exports[form](eventTable.byteOffset, place + 1, N, now);
        calls++;
      }
    }
  }
  assert.ok(calls > 100, `the kernels ran (${calls} calls)`);
  const changed = low.findIndex((b) => b !== 0xa5);
  assert.equal(changed, -1, `byte ${changed} under ${LOW} written`);
});
