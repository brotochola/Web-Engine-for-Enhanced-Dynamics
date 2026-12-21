/**
 * Kernel: WS-5, the screen pass (onScreenEnter / onScreenExit) of the logic worker. The cases are screenScanCases.mjs's;
 * chrome/screenScan.mjs runs them in Chrome. One op = one frame's pass. Each side's checksum (the seen bytes and the
 * hooks heard after the run) must be the same.
 *
 *   node tests/bench/screenScanMicrobench.mjs [--n 200000] [--view 0.1] [--pan 32] [--jump halves|away] [--gaps 0.3] [--warm]
 *     [--sides js,simd] [--frames 60] [--reps 7] [--all] [--output path]
 *
 * --all: the plan's cases (SCREEN_CASES); --warm: no 32 MB sweep before each pass (the columns in cache).
 */
import { existsSync, readFileSync } from 'node:fs';
import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { benchScreen, SCREEN_CASES } from './screenScanCases.mjs';

const KERNEL_URL = new URL('../fixtures/wasm/screenScan.wasm', import.meta.url);

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const bytes = existsSync(KERNEL_URL) ? readFileSync(KERNEL_URL) : null;
  const sides = args.sides ? String(args.sides).split(',') : ['js', 'simd'];
  const base = { cold: !args.warm, frames: args.frames ?? 60, reps: args.reps ?? 7, sides };
  const cases = args.all
    ? SCREEN_CASES
    : [{ n: args.n ?? 200000, view: args.view ?? 0.1, pan: args.pan ?? 32, jump: args.jump ? String(args.jump) : '', gaps: args.gaps ?? 0 }];
  const results = [];
  for (const c of cases) {
    const r = await benchScreen(bytes, { ...base, ...c });
    results.push(r);
    const line = sides.map((s) => `${s} ${r[s].msPerFrame.toFixed(3)} ms (${r[s].nsPerEntity.toFixed(2)} ns)`).join('  ');
    const what = `n ${r.n} view ${r.view}${r.jump ? ` jump ${r.jump}` : ` pan ${r.pan}`}${r.gaps ? ` gaps ${r.gaps}` : ''}`;
    console.log(`${what}${r.cold ? ' cold' : ' warm'}: ${line}  hooks/frame ${r[sides[0]].hooksPerFrame.toFixed(0)}  same ${r.same}`);
    if (!r.same) process.exitCode = 1;
  }
  if (args.output) writeReport(args.output, { kernel: 'screenScan', results });
}
