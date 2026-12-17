import test from 'node:test';
import assert from 'node:assert/strict';

import { weedjsPostFunctions } from '../helpers/weedjsPostFunctions.mjs';
import { PHYSICS_STATS as PS } from '../../src/util/workersUtils.js';

// Pose backpressure: while a reader still holds the frame the next publish would overwrite, physics keeps stepping with
// the frame's whole dt and skips only the publish, counted; the next publish carries the newest pose. When the guard
// blocks is posePublish.wasm.test.js's (posePublishBlocked as shipped, on the real module).

test('physics keeps stepping; a blocked pose publish is skipped and counted, and dt is not zeroed', () => {
  for (const collectDetailedStats of [false, true]) {
    const calls = [];
    let blocked = true;
    const env = {
      PS,
      statsF32: new Float32Array(PS.STRIDE_FLOATS),
      collectDetailedStats,
      latencyI32: null,
      world: {},
      hostEntityCount: 4,
      hostSubSteps: 4,
      hostDt: 0,
      hostSteps: 1,
      posePublishTotal: 0,
      poseSkipTotal: 0,
      posePublishBlocked: () => blocked,
      stepWorld: (dt) => calls.push(`step ${dt}`),
      publishPose: () => calls.push('publish'),
    };
    // The step, its publish and its counts as shipped; the step's other parts stand-ins.
    const { weedjsDoStep } = weedjsPostFunctions(['weedjsDoStep', 'doStep', 'maybePublishPose', 'notePosePublishStats'], env, calls);
    const frame = () => {
      calls.length = 0;
      weedjsDoStep(1 / 60, 4, 1);
      return calls.filter((c) => c.startsWith('step') || c === 'publish');
    };
    const label = `detailed stats ${collectDetailedStats}`;
    assert.deepEqual(frame(), [`step ${1 / 60}`], `${label}: blocked, the world steps and nothing is published`);
    assert.deepEqual(frame(), [`step ${1 / 60}`], label);
    assert.equal(env.hostDt, 1 / 60, `${label}: the dt is the frame's`);
    assert.deepEqual([env.statsF32[PS.POSE_SKIP_TOTAL], env.statsF32[PS.POSE_PUBLISH_TOTAL]], [2, 2], label);
    blocked = false;
    assert.deepEqual(frame(), [`step ${1 / 60}`, 'publish'], `${label}: the next free frame publishes`);
    assert.deepEqual([env.statsF32[PS.POSE_SKIP_TOTAL], env.statsF32[PS.POSE_PUBLISH_TOTAL]], [2, 3], label);
  }
});
