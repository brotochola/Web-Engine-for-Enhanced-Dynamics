// WS-1: the facing pass's scan kernel in Chrome: facingScanCases.mjs's cases, the JavaScript loop's and the kernel's
// forms on one page, per side the median ms a frame and ns an entity.
//   MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/facingScan.mjs \
//     [--args '{"cases":[{"n":40000,"standing":0.97,"order":"ordered"}]}']
// Without `cases`, the plan's (FACING_CASES).
import { benchFacing, FACING_CASES } from '../facingScanCases.mjs';

export async function run(args = {}) {
  const bytes = await (await fetch('/tests/fixtures/wasm/facingScan.wasm')).arrayBuffer();
  const cases = Array.isArray(args.cases) ? args.cases : FACING_CASES;
  const out = [];
  for (const c of cases) out.push(await benchFacing(bytes, { ...c, sides: c.sides ?? ['js', 'simd'] }));
  return out;
}
