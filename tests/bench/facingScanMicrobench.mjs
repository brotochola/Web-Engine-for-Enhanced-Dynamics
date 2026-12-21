/**
 * Kernel: WS-1, the facing pass through the scan kernel (wasm/facingScan.c, tests/fixtures/wasm/facingScan.wasm, the
 * engine module's twin) against the logic worker's JavaScript loop. The cases are
 * facingScanCases.mjs's; chrome/facingScan.mjs runs them in Chrome. One op = one frame's pass. Each side's checksum
 * (the directions and animations drawn after the run) must be the same.
 *
 *   node tests/bench/facingScanMicrobench.mjs [--n 40000] [--standing 0.97] [--order ordered|shuffled] [--warm]
 *     [--sides js,simd] [--frames 60] [--reps 7] [--all] [--output path]
 *
 * --all: the plan's cases (FACING_CASES); --warm: no 32 MB sweep before each pass (the columns in cache).
 */
import { readFileSync } from 'node:fs';
import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { benchFacing, FACING_CASES } from './facingScanCases.mjs';

const KERNEL_URL = new URL('../fixtures/wasm/facingScan.wasm', import.meta.url);

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const bytes = readFileSync(KERNEL_URL);
  const sides = args.sides ? String(args.sides).split(',') : ['js', 'simd'];
  const base = { cold: !args.warm, frames: args.frames ?? 60, reps: args.reps ?? 7, sides };
  const cases = args.all
    ? FACING_CASES
    : [{ n: args.n ?? 40000, standing: args.standing ?? 0.97, order: args.order ?? 'ordered' }];
  const results = [];
  for (const c of cases) {
    const r = await benchFacing(bytes, { ...base, ...c });
    results.push(r);
    const line = sides.map((s) => `${s} ${r[s].msPerFrame.toFixed(3)} ms (${r[s].nsPerEntity.toFixed(2)} ns)`).join('  ');
    console.log(`n ${r.n} standing ${r.standing} ${r.order}${r.cold ? ' cold' : ' warm'}: ${line}  same ${r.same}`);
    if (!r.same) process.exitCode = 1;
  }
  if (args.output) writeReport(args.output, { kernel: 'facingScan', results });
}
