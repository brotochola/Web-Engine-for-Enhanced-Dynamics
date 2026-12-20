// E-697: logic's capture in Chrome (logicCaptureCases.mjs's scenes), as this tree makes it: by marks with engine.wasm's
// capture_marked_span when the tree has it, per case the median µs a capture. For an A/B, serve each tree (--root).
//   MSYS_NO_PATHCONV=1 node tests/bench/chromeKernel.mjs --module /tests/bench/chrome/logicCapture.mjs \
//     [--args '{"cases":[{"entities":400000,"moved":0.1,"layout":"scattered"}],"reps":7,"captures":60}']
// A case is { entities } (one class, every entity live) or { case: 'predator' | 'bunny' }, with moved, layout and
// motion (E-699: 'move', 'turn' or 'both', logicCaptureCases.mjs captureOnce); marks false: the movers move unmarked and
// every live pose is copied (the whole copy with the same moves).
// args.wasmUrl: the kernel from another module (one kernel's own build), for an A/B of two kernels on one tree.
import { CASES, bindWasm, captureOnce, setupCapture } from '../logicCaptureCases.mjs';

const ENGINE_WASM = '/src/wasm/engine.wasm';

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  return v[v.length >> 1];
}

/** µs a capture over `captures` captures. */
function timeCaptures(s, captures) {
  const t0 = performance.now();
  for (let k = 0; k < captures; k++) captureOnce(s);
  return ((performance.now() - t0) * 1000) / captures;
}

export async function run(args = {}) {
  const cases = Array.isArray(args.cases) ? args.cases : [args];
  const reps = Number(args.reps ?? 7);
  const captures = Number(args.captures ?? 60);
  const out = [];
  for (const c of cases) {
    const classes = c.entities !== undefined ? [['Entity', Number(c.entities), Number(c.entities)]] : CASES[c.case ?? 'predator'];
    const opts = {
      moved: c.moved, layout: c.layout === 'clustered' ? 'clustered' : 'scattered', motion: c.motion, marks: c.marks !== false,
    };
    const s = setupCapture(classes, 0x0701, opts);
    const wasm = await bindWasm(s, new URL(args.wasmUrl ?? ENGINE_WASM, location.href));
    // Warm to the top tier, then the reps.
    timeCaptures(s, captures * 4);
    const us = [];
    for (let r = 0; r < reps; r++) us.push(timeCaptures(s, captures));
    out.push({
      ...c, entities: s.n, live: s.live, movers: s.movers.length, motion: s.motion, wasm, us: median(us),
      reps: us.map((v) => +v.toFixed(1)),
    });
  }
  return out;
}
