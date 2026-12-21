// WS-4: the animation-end pass's scan kernel in Chrome: animScanCases.mjs's cases, the JavaScript loop's and the
// kernel's forms on one page, per side the median ms a frame and ns an entity.
//   MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/animScan.mjs \
//     [--args '{"cases":[{"n":100000,"kind":"lpc","mix":"main","order":"ordered"}],"sides":["simd","js"]}']
// Without `cases`, the plan's (END_CASES); without `sides`, js and simd.
import { benchEnds, END_CASES } from '../animScanCases.mjs';

export async function run(args = {}) {
  const bytes = await (await fetch('/tests/fixtures/wasm/animScan.wasm')).arrayBuffer();
  const cases = Array.isArray(args.cases) ? args.cases : END_CASES;
  const sides = Array.isArray(args.sides) ? args.sides : ['js', 'simd'];
  const out = [];
  for (const c of cases) out.push(await benchEnds(bytes, { ...c, sides: c.sides ?? sides }));
  return out;
}
