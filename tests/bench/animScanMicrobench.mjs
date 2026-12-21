/**
 * Kernel: WS-4, the animation-end pass through the scan kernel (wasm/animScan.c, tests/fixtures/wasm/animScan.wasm, the
 * engine module's twin) against the logic worker's JavaScript loops. The cases are animScanCases.mjs's;
 * chrome/animScan.mjs runs them in Chrome. One op = one frame's pass. Each side's checksum (the ends told and the told
 * column after the run) must be the same.
 *
 *   node tests/bench/animScanMicrobench.mjs [--n 100000] [--kind sprite|adobe|lpc] [--mix main|loop|once]
 *     [--order ordered|shuffled] [--warm] [--sides js,simd] [--frames 60] [--reps 7] [--all] [--output path]
 *
 * --all: the plan's cases (END_CASES); --warm: no 32 MB sweep before each pass (the columns in cache).
 */
import { readFileSync } from 'node:fs';
import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { benchEnds, END_CASES } from './animScanCases.mjs';

const KERNEL_URL = new URL('../fixtures/wasm/animScan.wasm', import.meta.url);

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const bytes = readFileSync(KERNEL_URL);
  const sides = args.sides ? String(args.sides).split(',') : ['js', 'simd'];
  const base = { cold: !args.warm, frames: args.frames ?? 60, reps: args.reps ?? 7, sides };
  const cases = args.all
    ? END_CASES
    : [{ n: args.n ?? 100000, kind: args.kind ?? 'sprite', mix: args.mix ?? 'main', order: args.order ?? 'ordered' }];
  const results = [];
  for (const c of cases) {
    const r = await benchEnds(bytes, { ...base, ...c });
    results.push(r);
    const line = sides.map((s) => `${s} ${r[s].msPerFrame.toFixed(3)} ms (${r[s].nsPerEntity.toFixed(2)} ns)`).join('  ');
    console.log(`n ${r.n} ${r.kind} ${r.mix} ${r.order}${r.cold ? ' cold' : ' warm'}: ${line}  ends/frame ${r[sides[0]].endsPerFrame.toFixed(0)}  same ${r.same}`);
    if (!r.same) process.exitCode = 1;
  }
  if (args.output) writeReport(args.output, { kernel: 'animScan', results });
}
