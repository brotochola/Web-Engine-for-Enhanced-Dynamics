#!/usr/bin/env node
/**
 * Kernel for the physics worker's pose publish and previous pose: the shipped Box2D module's publish_pose and
 * snapshot_previous_pose (pose_publish.c) over the slots of `--slots` (default 65000) that hold a body.
 * `--slots-of pool|all|scattered` (default pool): a fresh pool's first five of every eight slots, as BoidsScene has them;
 * every slot; or runs of about five with gaps, as Predator's fight leaves them.
 * `--turning 0`: no rotation is copied, as with bodies that never turn (default: every body's, every time).
 * The checksum covers both published buffers and the previous pose.
 *
 *   node tests/bench/publishPoseMicrobench.mjs [--slots-of pool|all|scattered] [--turning 0] [--output path]
 */
import { instantiateBox2dWasm } from '../helpers/box2dWasmInstance.mjs';
import { checksumInts, isCli, mulberry32, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const KINEMATIC = 2;

const SLOTS_OF = {
  pool: () => (i) => i % 8 < 5,
  all: () => () => true,
  scattered: () => {
    const rng = mulberry32(0x0b2d);
    let left = 0;
    let body = false;
    return () => {
      if (left-- <= 0) {
        body = !body;
        left = Math.floor(-Math.log(1 - rng()) * (body ? 5 : 2));
      }
      return body;
    };
  },
};

function makeWorld(slots, hasBody) {
  const { memory, fn } = instantiateBox2dWasm(['malloc', 'publish_pose', 'snapshot_previous_pose']);
  const worldId = fn('create_world')(0, 0, 1, 30, 0.7, 3, 4000, 1);
  if (fn('bind_game_buffers')(slots, 0) !== 1) throw new Error(`bind_game_buffers refused ${slots} slots`);
  let bodies = 0;
  for (let i = 0; i < slots; i++) {
    if (!hasBody(i)) continue;
    fn('create_body')(worldId, KINEMATIC, i, -i, i * 0.001, 0, 0, 1, 0, 0, 0, 0, i);
    bodies++;
  }
  const malloc = (floats) => {
    const byte = fn('malloc')(floats * 4);
    new Float32Array(memory.buffer, byte, floats).fill(0);
    return byte;
  };
  return { memory, fn, bodies, pose: [malloc(slots * 4), malloc(slots * 4)], prev: malloc(slots * 2) };
}

function main() {
  const args = parseArgs();
  const slots = Number(args.slots ?? 65000);
  const slotsOf = String(args['slots-of'] ?? 'pool');
  if (!SLOTS_OF[slotsOf]) throw new Error(`--slots-of: one of ${Object.keys(SLOTS_OF).join(', ')}`);
  const turning = args.turning !== 0;
  const w = makeWorld(slots, SLOTS_OF[slotsOf]());
  const publish = w.fn('publish_pose');
  const snapshot = w.fn('snapshot_previous_pose');
  publish(w.pose[0], -1);
  publish(w.pose[1], -1);
  // Every body was made at epoch 1, its block's stamp: `since` 0 copies every rotation, 1 none.
  const since = turning ? 0 : 1;
  const prevY = w.prev + slots * 4;
  let frame = 0;
  const cases = {
    publish: timeIt('publish', () => publish(w.pose[frame++ & 1], since), { iterations: 200, reps: 9 }),
    snapshot: timeIt('snapshot', () => snapshot(w.prev, prevY), { iterations: 200, reps: 9 }),
  };
  const sum = (byte, count) => checksumInts(new Int32Array(w.memory.buffer, byte, count));
  const checksum = [sum(w.pose[0], slots * 4), sum(w.pose[1], slots * 4), sum(w.prev, slots * 2)].join('-');
  console.log(`${w.bodies} bodies in ${slots} slots (${slotsOf}), checksum ${checksum}`);
  if (args.output) writeReport(String(args.output), { kind: 'publishPose', slots, bodies: w.bodies, slotsOf, turning, cases, checksum });
}

if (isCli(import.meta.url)) main();
