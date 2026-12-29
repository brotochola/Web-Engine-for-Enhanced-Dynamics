#!/usr/bin/env node
/**
 * What it costs to ask something of a body, at both ends of the command ring: the physics worker as shipped (its host, its
 * bridge and Box2D's WASM, in Node; one thread), and a tick that asks one thing of each of `--bodies` bodies by index
 * before each physics step. A row's `ask` is the setter (its columns and its command), `take` physics' part, from its own
 * times: the median over `--frames` frames, in nanoseconds a body.
 *   - velocity, vx, addVelocity, position, rotation, rotationCS, impulse: a new value every frame; `take` is the drain of
 *     the ring (COMMAND_MS);
 *   - over: a velocity asked of entities whose life ended before the step, others born in their slots: physics leaves the
 *     commands out;
 *   - born: every entity's life ends and another begins in its slot; `take` is physics' sync (BODY_SYNC_MS), a body
 *     destroyed and one made for each;
 *   - step: nothing asked, every body moving; `take` is Box2D's step with the poses and velocities it writes (BOX2D_MS).
 * The bodies are circles that never touch. A run fails when physics did not take every command, or does not have every body.
 *
 *   node tests/bench/bodyCommandsMicrobench.mjs [--bodies 1024] [--frames 600] [--cases velocity,born] [--output path]
 */
import { BODY_DIRTY, advanceBodyGeneration, bindBodySyncBuffers, markBodyDirty } from '../../src/box2d/box2dBodySync.js';
import { bindCommandRing } from '../../src/box2d/box2dCommandRing.js';
import { PHYSICS_STATS } from '../../src/box2d/box2dConstants.js';
import { bindBox2dHotFields } from '../../src/box2d/box2dHotFields.js';
import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { noteEntityType } from '../../src/core/entityTypes.js';
import { ShapeType } from '../../src/util/configDefaults.js';
import { physicsInitInBox2d } from '../helpers/physicsHostPayload.mjs';
import { loadPhysicsWorker } from '../helpers/physicsWorkerVm.mjs';
import { upperMedian } from './benchMath.js';
import { isCli, parseArgs, pickNamed, writeReport } from './microbenchHelpers.mjs';

/** The bodies' type: what the setters by index look at. */
class Ball {
  static components = [RigidBody, Collider];
}

const RADIUS = 8;
const SPACING = 40;
const COLUMNS = 64;
const WARM_FRAMES = 400; // V8 has both ends' optimized code by then

/** The physics worker with `n` moving bodies, its own times written to `stats`. */
function bootWorld(n) {
  const w = loadPhysicsWorker();
  // The exports themselves, as the glue gives them: the harness's keep a record of every call.
  w.context.Module.cwrap = (name) => w.fn(name);
  const stats = new Float32Array(new SharedArrayBuffer(PHYSICS_STATS.BUFFER_SIZE));
  const init = physicsInitInBox2d(w, n, {
    config: {
      worldWidth: COLUMNS * SPACING,
      worldHeight: Math.ceil(n / COLUMNS) * SPACING,
      physics: { numberOfPhysicsWorkers: 1, gravity: { x: 0, y: 0 }, sleeping: false },
      debug: { collectDetailedStats: true },
    },
    buffers: { physicsStats: stats.buffer },
  });
  w.send(init);
  const ready = w.posted.find((m) => m.msg === 'box2dReady');
  if (!ready) throw new Error(`the physics worker did not boot: ${w.posted.find((m) => m.msg === 'error')?.message}`);
  bindBox2dHotFields({ ...ready, sab: w.memory.buffer });
  bindBodySyncBuffers(init.buffers);
  bindCommandRing(ready.commandSab, Transform.life);
  noteEntityType(0, Ball);
  for (let i = 0; i < n; i++) {
    Transform.x[i] = (i % COLUMNS) * SPACING + SPACING / 2;
    Transform.y[i] = Math.floor(i / COLUMNS) * SPACING + SPACING / 2;
    Transform.rotC[i] = 1;
    RigidBody.active[i] = 1;
    Collider.active[i] = 1;
    Collider.shapeType[i] = ShapeType.Circle;
    Collider.radius[i] = RADIUS;
    bornIn(i);
  }
  let id = 0;
  const step = () => {
    w.send({ msg: 'step', deltaTime: 1000 / 60, id: ++id });
    w.posted.length = 0;
  };
  step();
  return { stats, step };
}

/** What a spawn does last, for the entity in slot i: it is alive, and its body to be made. */
function bornIn(i) {
  advanceBodyGeneration(i);
  Transform.active[i] = 1;
  markBodyDirty(i, BODY_DIRTY.LIFECYCLE);
}

/** The value of frame f for body i: another one than the frame before's, and the bodies stay about their places. */
const swing = (f, i) => (f & 1 ? 1 : -1) * (20 + ((i + f) & 7));

const { COMMAND_MS, BODY_SYNC_MS, BOX2D_MS, COMMAND_COUNT, BODY_COUNT } = PHYSICS_STATS;
const CASES = [
  { name: 'velocity', take: COMMAND_MS, commands: 1, ask: (i, f) => RigidBody.setVelocity(i, swing(f, i), swing(f, i + 3)) },
  { name: 'vx', take: COMMAND_MS, commands: 1, ask: (i, f) => RigidBody.setVx(i, swing(f, i)) },
  { name: 'addVelocity', take: COMMAND_MS, commands: 1, ask: (i, f) => RigidBody.addVelocity(i, f & 1 ? 5 : -5, f & 1 ? 3 : -3) },
  { name: 'position', take: COMMAND_MS, commands: 1, ask: (i, f) => Transform.setPosition(i, Transform.x[i] + (f & 1 ? 1 : -1), Transform.y[i]) },
  { name: 'rotation', take: COMMAND_MS, commands: 1, ask: (i, f) => Transform.setRotation(i, 0.01 * swing(f, i)) },
  { name: 'rotationCS', take: COMMAND_MS, commands: 1, ask: (i, f) => Transform.setRotationCS(i, 0.8, f & 1 ? 0.6 : -0.6) },
  { name: 'impulse', take: COMMAND_MS, commands: 1, ask: (i, f) => RigidBody.applyImpulse(i, f & 1 ? 5 : -5, f & 1 ? 3 : -3) },
  {
    name: 'over',
    take: COMMAND_MS,
    commands: 1,
    ask: (i, f) => RigidBody.setVelocity(i, swing(f, i), swing(f, i + 3)),
    then: (i) => {
      Transform.endLife(i);
      bornIn(i);
    },
  },
  {
    name: 'born',
    take: BODY_SYNC_MS,
    commands: 0,
    ask: (i) => {
      Transform.endLife(i);
      bornIn(i);
    },
  },
  { name: 'step', take: BOX2D_MS, commands: 0, before: (i) => RigidBody.setVelocity(i, 1 + (i & 3), 2), ask: () => {} },
];

function runCase({ name, take, commands, before = null, ask, then = null }, n, frames) {
  const { stats, step } = bootWorld(n);
  if (before) for (let i = 0; i < n; i++) before(i);
  step();
  const asks = [];
  const takes = [];
  for (let f = 0; f < WARM_FRAMES + frames; f++) {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) ask(i, f);
    const askMs = performance.now() - t0;
    if (then) for (let i = 0; i < n; i++) then(i);
    step();
    if (stats[COMMAND_COUNT] !== commands * n) throw new Error(`${name}: physics took ${stats[COMMAND_COUNT]} commands of ${commands * n}`);
    if (stats[BODY_COUNT] !== n) throw new Error(`${name}: physics has ${stats[BODY_COUNT]} bodies of ${n}`);
    if (f < WARM_FRAMES) continue;
    asks.push(askMs);
    takes.push(stats[take]);
  }
  const ns = (samples) => Number(((upperMedian(samples) * 1e6) / n).toFixed(1));
  return { ask: ns(asks), take: ns(takes) };
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const n = Number(args.bodies ?? 1024);
  const frames = Number(args.frames ?? 600);
  const cases = {};
  for (const c of pickNamed(CASES, args.cases, (each) => each.name)) {
    cases[c.name] = runCase(c, n, frames);
    console.log(`${c.name.padEnd(12)} ask ${cases[c.name].ask.toFixed(1).padStart(7)} ns   take ${cases[c.name].take.toFixed(1).padStart(7)} ns   a body`);
  }
  if (args.output) writeReport(String(args.output), { bench: 'body-commands', bodies: n, frames, cases });
}

if (isCli(import.meta.url)) main();
