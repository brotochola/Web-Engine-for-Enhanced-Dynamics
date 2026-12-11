// Box2D's step alone: a top-down crowd of circles that never settles, one thread, no water.
// The linker puts LiquidFun's step and Box2D's into one wasm function, so a change of either can move the other's time:
// this is the guard of scenes without water. `sum` is a checksum of the last poses: two builds of the same physics agree.
//
// Usage:
//   node tests/bench/bodyStepMicrobench.mjs [--bodies 4500] [--steps 400] [--substeps 1] [--output file.json]

import { parseArgs, writeReport } from './microbenchHelpers.mjs';
import { instantiateBox2dWasm } from './wasmLfBenchLib.mjs';
import { upperMedian } from './benchMath.js';

const args = parseArgs();
const BODIES = Number(args.bodies ?? 4500);
const STEPS = Number(args.steps ?? 400);
const SUBSTEPS = Number(args.substeps ?? 1);
const REPS = Number(args.reps ?? 3);
const WARMUP_STEPS = 200; // V8 has the step's optimized code by then
const SPACING = 26;
const RADIUS = 10;

function measure() {
  const { fn, memory } = instantiateBox2dWasm();
  let seed = 12345;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const world = fn('create_world')(0, 0, 100, 30, 0.7, 3, 4000, 1);
  if (!world || !fn('bind_game_buffers')(BODIES + 8, 0)) throw new Error('no world');
  fn('world_enable_sleeping')(world, 0);
  const columns = Math.ceil(Math.sqrt(BODIES));
  const side = columns * SPACING;
  const wall = (x, y, halfW, halfH, slot) =>
    fn('create_body_box')(world, 0, x, y, 0, halfW, halfH, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, slot);
  for (let i = 0; i < BODIES; i++) {
    const slot = fn('create_body_circle')(
      world, 2, (i % columns) * SPACING + 20, Math.floor(i / columns) * SPACING + 20, 0, RADIUS, 0, 0, 1, 0, 1, 0, 0, 1,
      (random() - 0.5) * 400, (random() - 0.5) * 400, 0, 0, 0, 1, 0xffffffff, 0, 1, i,
    );
    if (slot < 0) throw new Error(`body ${i}: ${slot}`);
  }
  wall(side / 2, -40, side, 40, BODIES);
  wall(side / 2, side + 60, side, 40, BODIES + 1);
  wall(-40, side / 2, 40, side, BODIES + 2);
  wall(side + 60, side / 2, 40, side, BODIES + 3);

  const step = fn('step_world');
  for (let s = 0; s < WARMUP_STEPS; s++) step(world, 1 / 60, SUBSTEPS);
  const samples = [];
  for (let s = 0; s < STEPS; s++) {
    const t0 = performance.now();
    step(world, 1 / 60, SUBSTEPS);
    samples.push(performance.now() - t0);
  }
  const state = new Int32Array(memory.buffer, fn('get_state_byte_offset')(), BODIES);
  const sum = state.reduce((h, v) => (Math.imul(h, 31) + v) | 0, 0);
  return { ms: upperMedian(samples), sum };
}

const runs = Array.from({ length: REPS }, measure);
const report = { bench: 'body-step-microbench', bodies: BODIES, substeps: SUBSTEPS, stepMs: upperMedian(runs.map((r) => r.ms)), sum: runs[0].sum };
console.log(`body step, ${BODIES} circles: ${report.stepMs.toFixed(4)} ms (${runs.map((r) => r.ms.toFixed(4)).join(', ')}), sum ${report.sum}`);
if (args.output) writeReport(String(args.output), report);
