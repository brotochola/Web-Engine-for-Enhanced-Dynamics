/**
 * Kernel: WS-7, pre-render's children passes through the kernel (wasm/childPlace.c, tests/fixtures/wasm/childPlace.wasm,
 * the engine module's twin) against the JavaScript they replaced (tests/reference/childPlaceJs.mjs ChildPassesJs). The
 * cases are childPlaceCases.mjs's (parentStress's shape); chrome/childPlace.mjs runs them in Chrome. One op = one frame's
 * compose and placement. `apart`: how far the sides' last rows ended (the kernel composes in floats, the JavaScript in
 * doubles).
 *
 *   node tests/bench/childPlaceMicrobench.mjs [--parents 3000] [--children 4] [--depth 1] [--sortY] [--interpolate]
 *     [--order ordered|shuffled] [--bodies 0] [--still] [--warm] [--sides js,simd] [--frames 60] [--reps 7] [--all]
 *     [--output path]
 *
 * --all: the plan's cases (PLACE_CASES); --warm: no 32 MB sweep before each pass (the columns in cache).
 */
import { readFileSync } from 'node:fs';
import { isCli, parseArgs, writeReport } from './microbenchHelpers.mjs';
import { benchPlace, PLACE_CASES } from './childPlaceCases.mjs';

const KERNEL_URL = new URL('../fixtures/wasm/childPlace.wasm', import.meta.url);

if (isCli(import.meta.url)) {
  const args = parseArgs();
  const bytes = readFileSync(KERNEL_URL);
  const sides = args.sides ? String(args.sides).split(',') : ['js', 'simd'];
  const base = { cold: !args.warm, frames: Number(args.frames ?? 60), reps: Number(args.reps ?? 7), sides };
  const cases = args.all
    ? PLACE_CASES
    : [{
      parents: Number(args.parents ?? 3000), children: Number(args.children ?? 4), depth: Number(args.depth ?? 1), sortY: !!args.sortY,
      interpolate: !!args.interpolate, order: args.order ?? 'ordered', bodies: String(args.bodies ?? 1) !== '0',
      still: !!args.still,
    }];
  const results = [];
  for (const c of cases) {
    const r = await benchPlace(bytes, { ...base, ...c });
    results.push(r);
    const line = sides.map((s) => `${s} ${r[s].msPerFrame.toFixed(3)} ms (${r[s].nsPerChild.toFixed(2)} ns)`).join('  ');
    console.log(`${JSON.stringify(c)}: ${line}  apart ${r.apart.px.toExponential(2)} px  same ${r.same}`);
    if (!r.same) process.exitCode = 1;
  }
  if (args.output) writeReport(args.output, { kernel: 'childPlace', results });
}
