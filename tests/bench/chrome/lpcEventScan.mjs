// WS-6: the .lpc step-event pass's scan kernel in Chrome: lpcEventScanCases.mjs's cases, the JavaScript loop's and the
// kernel's forms on one page, per side the median ms a frame and ns a character.
//   MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/lpcEventScan.mjs \
//     [--args '{"cases":[{"n":100000,"mix":"walk","order":"ordered"}],"sides":["simd","js"]}']
// Without `cases`, the plan's (EVENT_CASES); without `sides`, js and simd (a case's own sides first).
import { benchEvents, EVENT_CASES } from '../lpcEventScanCases.mjs';

export async function run(args = {}) {
  const bytes = await (await fetch('/tests/fixtures/wasm/animScan.wasm')).arrayBuffer();
  const cases = Array.isArray(args.cases) ? args.cases : EVENT_CASES;
  const sides = Array.isArray(args.sides) ? args.sides : ['js', 'simd'];
  const out = [];
  for (const c of cases) out.push(await benchEvents(bytes, { ...c, sides: c.sides ?? sides }));
  return out;
}
