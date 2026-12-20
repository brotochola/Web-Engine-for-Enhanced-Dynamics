// The child walk (N-711) in Chrome: childComposeCases.mjs's walks, the JavaScript's and the kernel's reps in turn on one
// page, per side the median µs a frame and ns a child.
//   MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/childCompose.mjs \
//     [--args '{"shape":"pairs","children":4000,"order":"blocks","layout":"packed","turning":false,"frames":4000,"reps":7}']
// `cases`: a list of such option objects, run one after another on the page (one result each).
import { benchWalks } from '../childComposeCases.mjs';

export async function run(args = {}) {
  const bytes = await (await fetch('/tests/fixtures/wasm/childCompose.wasm')).arrayBuffer();
  const cases = Array.isArray(args.cases) ? args.cases : [args];
  const out = [];
  for (const c of cases) {
    const r = await benchWalks(bytes, { ...c, sides: c.sides ?? ['js', 'wasm'] });
    for (const side of ['js', 'wasm']) if (r[side]) delete r[side].perRep;
    out.push(r);
  }
  return out;
}
