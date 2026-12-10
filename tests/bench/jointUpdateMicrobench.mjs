/**
 * N-558: what Joint.update costs the physics worker, on the shipped Box2D module: wheels on a car body, each wheel's
 * motor given a new speed every step. `live` sets it on the joint (update_motor_joint), `remade` destroys the joint and
 * makes it again (what physics did before), `still` changes nothing. Prints the ms of the joints' part and of the step.
 *   node tests/bench/jointUpdateMicrobench.mjs [--cars 500] [--steps 600]
 */
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const CARS = arg('cars', 500);
const STEPS = arg('steps', 600);
const DYNAMIC = 1;

function run(kind) {
  const { fn } = instantiateBox2dWasm(['update_motor_joint'], { pages: 4096 });
  const world = fn('create_world')(0, 10, 1, 30, 0.7, 3, 4000, 1);
  fn('bind_game_buffers')(CARS * 3 + 1);
  fn('world_enable_sleeping')(world, 0);
  const create = fn('create_revolute_joint_local');
  const destroy = fn('destroy_joint');
  const update = fn('update_motor_joint');
  const step = fn('step_world');
  fn('create_body_box')(world, 0, 0, 10, 0, CARS * 8, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, 0);
  const wheels = new Int32Array(CARS * 2);
  const join = (w, speed) => {
    const car = 1 + (w >> 1) * 3;
    const side = (w & 1) === 0 ? -1 : 1;
    return create(world, car, car + 1 + (w & 1), side, 0.6, 0, 0, 0, 0, 0, 1, speed, 50);
  };
  for (let c = 0; c < CARS; c++) {
    const car = 1 + c * 3;
    const x = (c - CARS / 2) * 8;
    fn('create_body_box')(world, DYNAMIC, x, 7, 0, 1.5, 0.5, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, car);
    for (let k = 0; k < 2; k++) {
      fn('create_body_circle')(world, DYNAMIC, x + (k === 0 ? -1 : 1), 7.6, 0, 0.5, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0xffffffff, 0, 0, car + 1 + k);
      wheels[c * 2 + k] = join(c * 2 + k, 0);
    }
  }
  let joints = 0;
  let stepped = 0;
  for (let s = 0; s < STEPS; s++) {
    const speed = 4 * Math.sin(s * 0.05);
    const t0 = performance.now();
    if (kind === 'live') {
      for (let w = 0; w < wheels.length; w++) update(wheels[w], 0, 0, 0, 1, speed, 50);
    } else if (kind === 'remade') {
      for (let w = 0; w < wheels.length; w++) {
        destroy(wheels[w]);
        wheels[w] = join(w, speed);
      }
    }
    const t1 = performance.now();
    step(world, 1 / 60, 4);
    if (s >= 60) {
      joints += t1 - t0;
      stepped += performance.now() - t1;
    }
  }
  const n = STEPS - 60;
  return { joints: joints / n, step: stepped / n };
}

const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const kinds = ['remade', 'live', 'still'];
const runs = Object.fromEntries(kinds.map((k) => [k, []]));
for (let r = 0; r < 5; r++) for (const k of r % 2 === 0 ? kinds : [...kinds].reverse()) runs[k].push(run(k));
console.log(`${CARS * 2} wheels, ${STEPS} steps, medians of 5 runs (ms a step)`);
for (const k of kinds) {
  console.log(`  ${k.padEnd(7)} joints ${median(runs[k].map((x) => x.joints)).toFixed(3)}   step ${median(runs[k].map((x) => x.step)).toFixed(3)}`);
}
