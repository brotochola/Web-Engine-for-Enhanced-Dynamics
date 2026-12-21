// WS-5: the screen pass in Chrome: screenScanCases.mjs's cases, the JavaScript loop's and the kernel's forms on one page,
// per side the median ms a frame and ns a listener.
//   MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/screenScan.mjs \
//     [--args '{"cases":[{"n":200000,"view":0.1,"pan":32}]}']
// Without `cases`, the plan's (SCREEN_CASES).
import { benchScreen, SCREEN_CASES } from '../screenScanCases.mjs';

export async function run(args = {}) {
  const res = await fetch('/tests/fixtures/wasm/screenScan.wasm');
  const bytes = res.ok ? await res.arrayBuffer() : null;
  const cases = Array.isArray(args.cases) ? args.cases : SCREEN_CASES;
  const sides = Array.isArray(args.sides) ? args.sides : ['js', 'simd'];
  const out = [];
  for (const c of cases) out.push(await benchScreen(bytes, { ...c, sides: c.sides ?? sides }));
  return out;
}
