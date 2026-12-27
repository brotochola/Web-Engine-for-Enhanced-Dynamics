// A child with a body of its own (a tank's turret) while logic is a frame ahead of physics, as it is in a scene: both
// start at the screen's refresh, and physics takes the commands of the logic frames before it (N-701). Physics put the
// child where the shared columns said its parent was, where logic had written its next frame already: the turret was
// drawn a frame ahead of the hull whenever logic got there first, and shook. N-749: physics takes the parent's pose and
// velocity, and the child's, from Box2D. The same for moveKinematicTo's target. Here: the real entities beside the
// physics worker as shipped (physicsBesideLogic.mjs), with logic's child list (its afterUpdate).
import test from 'node:test';
import assert from 'node:assert/strict';
import { useChildKernelOnPhysics } from '../helpers/childKernel.mjs';
import { physicsBesideLogic } from '../helpers/physicsBesideLogic.mjs';
import { GameObject } from '../../src/core/gameObject.js';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { bindCommandRing, enqueueFrameMark } from '../../src/box2d/box2dCommandRing.js';
import { poseTimeOf } from '../../src/util/poseSlots.js';

class Part extends GameObject {
  static components = [RigidBody, Collider];
  onSpawned({ size }) {
    this.collider.radius = size;
    this.collider.isTrigger = 1;
  }
}
const FRAME_MS = 16;
const FRAMES = 24;
const atMs = (ms) => poseTimeOf(1000 + ms);

/** How a game moves the hull in logic frame `frame`. */
const MOVES = {
  'its x each tick': (hull) => (hull.x += 4),
  'its rotation each tick': (hull) => (hull.rotation += 0.05),
  'a velocity that changes': (hull, frame) => hull.setVelocity(frame % 3 === 0 ? 240 : 0, frame % 2 === 0 ? 60 : 0),
  'a spin that changes': (hull, frame) => (hull.angularVelocity = frame % 3),
};
/** Logic frames begun when physics step `step` (0, 1...) takes the commands of frames 1 to step + 1. */
const AHEAD = {
  never: (step) => step + 1,
  always: (step) => step + 2,
  'one time in three': (step) => step + 1 + (step % 3 === 1 ? 1 : 0),
};

for (const kind of ['dynamic', 'kinematic']) {
  test(`a turret with its own body stays on its ${kind} hull, however far logic got when physics steps`, async () => {
    for (const [how, move] of Object.entries(MOVES)) {
      for (const [ahead, framesBegun] of Object.entries(AHEAD)) {
        const physics = await physicsBesideLogic(Part);
        useChildKernelOnPhysics(physics.logic, physics.worker, 4);
        const hull = Part.spawn({ x: 100, y: 100, size: 10, isKinematic: kind === 'kinematic' });
        const turret = Part.spawn({ parent: hull, localX: 20, localY: 5, size: 3, isKinematic: true });
        physics.logic.afterUpdate();
        let begun = 0;
        for (let step = 0; step < FRAMES; step++) {
          while (begun < framesBegun(step)) {
            begun++;
            enqueueFrameMark(atMs(begun * FRAME_MS));
            move(hull, begun);
            physics.logic.afterUpdate();
          }
          physics.step({ limit: atMs((step + 1.5) * FRAME_MS) });
          const { x, y, rotC, rotS } = physics.drawn();
          const [h, t] = [hull.index, turret.index];
          const off = Math.max(
            Math.abs(x[t] - (x[h] + rotC[h] * 20 - rotS[h] * 5)),
            Math.abs(y[t] - (y[h] + rotS[h] * 20 + rotC[h] * 5)),
            Math.abs(rotC[t] - rotC[h]) * 20,
            Math.abs(rotS[t] - rotS[h]) * 20,
          );
          // Box2D turns a body by a first-order step, which it normalises: up to 0.01 px at 20 px.
          assert.ok(off < 0.02, `moved by ${how}, logic ahead ${ahead}, step ${step}: ${off} px off`);
        }
        assert.ok(physics.queued() >= 0 && Transform.active[turret.index] === 1);
        bindCommandRing(null);
      }
    }
  });
}

test('a platform goes to the target given, though logic has written its next pose already', async () => {
  const physics = await physicsBesideLogic(Part);
  const platform = Part.spawn({ x: 100, y: 100, size: 10, isKinematic: true });
  physics.step();
  enqueueFrameMark(atMs(FRAME_MS));
  platform.moveKinematicTo(130, 100, 0.2);
  // The next frame, whose teleport waits for the next step.
  enqueueFrameMark(atMs(2 * FRAME_MS));
  platform.setPosition(500, 500);
  platform.rotation = 1;
  physics.step({ limit: atMs(1.5 * FRAME_MS) });
  let { x, y, rotS } = physics.drawn();
  assert.ok(Math.abs(x[platform.index] - 130) < 1e-3 && Math.abs(y[platform.index] - 100) < 1e-3, `${x}, ${y}`);
  assert.ok(Math.abs(Math.asin(rotS[platform.index]) - 0.2) < 1e-3);
  physics.step({ limit: atMs(2.5 * FRAME_MS) });
  ({ x, y, rotS } = physics.drawn());
  assert.deepEqual([x[platform.index], y[platform.index]], [500, 500]);
  assert.ok(Math.abs(Math.asin(rotS[platform.index]) - 1) < 1e-3);
  bindCommandRing(null);
});
