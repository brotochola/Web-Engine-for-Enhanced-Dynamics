// WS-7: pre-render's children passes' kernel in Chrome: childPlaceCases.mjs's cases, the JavaScript's and the kernel's
// forms on one page, alternating rep by rep, per side the median ms a frame and ns a child.
//   MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/childPlace.mjs \
//     [--args '{"cases":[{"parents":3000,"children":4}]}']
// Without `cases`, the plan's (PLACE_CASES).
import { benchPlace, PLACE_CASES } from '../childPlaceCases.mjs';

export async function run(args = {}) {
  const bytes = await (await fetch('/tests/fixtures/wasm/childPlace.wasm')).arrayBuffer();
  const cases = Array.isArray(args.cases) ? args.cases : PLACE_CASES;
  const out = [];
  for (const c of cases) out.push(await benchPlace(bytes, { ...c, sides: c.sides ?? ['js', 'simd'], reps: c.reps ?? args.reps ?? 7 }));
  return out;
}
