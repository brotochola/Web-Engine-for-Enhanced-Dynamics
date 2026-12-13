#!/usr/bin/env node
/**
 * Kernel: Mouse's held-button reads (E-490). adobeAnimateScene's characters each read Mouse.isButton0Down in their
 * tick: 10 000 reads a frame, 8.2 % of its logic worker (R-1229). Each case reads the shipped getter over the shared
 * pointer table, as a tick does; the checksum counts the reads that saw the button down (a quarter of them: the
 * table's slot 0 is pressed every fourth block).
 *
 *   node tests/bench/mouseReadMicrobench.mjs [--reads 10000] [--output path]
 */
import { Mouse } from '../../src/core/mouse.js';
import { isCli, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

export function run({ reads = 10000 } = {}) {
  const saved = Mouse._data;
  Mouse._data = new Float32Array(new SharedArrayBuffer((Mouse.HEADER + Mouse.MAX * Mouse.STRIDE) * 4));
  Mouse._data[Mouse._PRESENT] = 1;
  const down = Mouse.HEADER + Mouse._DOWN;
  // One "frame": `reads` entities each read the button (and presence, as the demo's tick does when it is down).
  const frame = (k) => {
    Mouse._data[down] = (k & 3) === 0 ? 1 : 0;
    let n = 0;
    for (let i = 0; i < reads; i++) if (Mouse.isButton0Down && Mouse.isPresent) n++;
    return n;
  };
  let checksum = 0;
  for (let k = 0; k < 8; k++) checksum += frame(k);
  const cases = {
    isButton0Down: timeIt('isButton0Down reads', (iters) => {
      for (let k = 0; k < iters; k++) frame(k);
    }, { iterations: 400 }),
  };
  Mouse._data = saved;
  return { feature: 'mouse-read', reads, checksum, cases };
}

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const report = run({ reads: Number(args.reads ?? 10000) });
  console.log(`checksum ${report.checksum}`);
  if (args.output) writeReport(String(args.output), report);
}
