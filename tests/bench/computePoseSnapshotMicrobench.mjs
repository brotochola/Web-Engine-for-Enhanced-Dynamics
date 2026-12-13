#!/usr/bin/env node
/**
 * E-491: the Pixi worker's copy of the latched pose for its compute layers (PixiCustomLayers.snapshotComputePose), the
 * shipped method on a stand-in worker: two pose buffers of `--capacity` slots (default 12 441, landingScene's entity
 * total), the frame's and the one before, alternating as _latchPose pins them. `--bodies` (default the capacity): the
 * slots up to the highest one that ever held a body, published by physics in the pose sync's word 4 (a build before
 * E-491 copies the capacity whatever it says). The checksum covers the eight copies.
 *
 *   node tests/bench/computePoseSnapshotMicrobench.mjs [--capacity N] [--bodies N] [--output path]
 */
import { PixiCustomLayers } from '../../src/render/pixi/customLayers.js';
import { checksumFloats, mulberry32, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const args = parseArgs();
const OUTPUT = args.output ? String(args.output) : null;
const N = Number(args.capacity ?? 12441);
const BODIES = Math.min(N, Number(args.bodies ?? N));

const rnd = mulberry32(0x491);
const sab = new SharedArrayBuffer(2 * N * 16);
const poseBuffers = [0, 1].map((b) => {
  const at = b * N * 16;
  const buf = {
    x: new Float32Array(sab, at, N),
    y: new Float32Array(sab, at + N * 4, N),
    rotC: new Float32Array(sab, at + N * 8, N),
    rotS: new Float32Array(sab, at + N * 12, N),
  };
  for (let i = 0; i < BODIES; i++) {
    buf.x[i] = rnd() * 4000;
    buf.y[i] = rnd() * 2000;
    const a = rnd() * 6.28;
    buf.rotC[i] = Math.cos(a);
    buf.rotS[i] = Math.sin(a);
  }
  return buf;
});
const poseSync = new Int32Array(new SharedArrayBuffer(20));
poseSync[4] = BODIES;

const worker = {
  poseCapacity: N,
  poseBuffers,
  poseSync,
  _poseX: null, _poseY: null, _poseRotC: null, _poseRotS: null,
  _prevPoseX: null, _prevPoseY: null, _prevPoseRotC: null, _prevPoseRotS: null,
};
let frame = 1;
function latch() {
  frame++;
  const cur = poseBuffers[(frame - 1) & 1];
  const prev = poseBuffers[frame & 1];
  worker._poseX = cur.x; worker._poseY = cur.y; worker._poseRotC = cur.rotC; worker._poseRotS = cur.rotS;
  worker._prevPoseX = prev.x; worker._prevPoseY = prev.y; worker._prevPoseRotC = prev.rotC; worker._prevPoseRotS = prev.rotS;
}

const layers = new PixiCustomLayers(worker);
layers.list = [{ compute: {} }];

const snapshot = timeIt('compute_pose_snapshot', (iters) => {
  for (let k = 0; k < iters; k++) {
    latch();
    layers.snapshotComputePose();
  }
}, { iterations: 200 });

const p = layers.computePose;
const checksum = [p.poseX, p.poseY, p.poseRotC, p.poseRotS, p.prevPoseX, p.prevPoseY, p.prevPoseRotC, p.prevPoseRotS]
  .map((a) => checksumFloats(a)).reduce((h, c) => Math.imul(h ^ c, 16777619) >>> 0, 2166136261);
const usPerFrame = (snapshot.ms * 1000) / snapshot.iterations;
console.log(`capacity ${N}, bodies ${BODIES}: ${usPerFrame.toFixed(2)} us a frame, checksum ${checksum}`);
if (OUTPUT) writeReport(OUTPUT, { feature: 'compute-pose-snapshot', capacity: N, bodies: BODIES, usPerFrame, checksum, cases: { snapshot } });
