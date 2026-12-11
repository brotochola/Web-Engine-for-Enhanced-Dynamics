/**
 * Kernel A/B/C: world-space fill (A) vs instanced pack v1 (B) vs pose-per-body (C).
 * Load: 256 bodies × 32 local tris = 8192 instances. rotC/rotS prefilled.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mulberry32, parseArgs, timeIt, warmNormalCompile, writeReport } from './microbenchHelpers.mjs';
import {
  packColliderFill,
  packColliderFillPoseOnly,
  COLLIDER_FILL_FLOATS,
  colliderFillEpochsMatch,
  trackMeshFillPose,
  resetColliderFillMeshLayerWarn,
} from '../../src/render/colliderFillBatch.js';

const BODIES = 256;
const TRIS_PER_BODY = 32;
const INSTANCES = BODIES * TRIS_PER_BODY;
const FIXTURES = INSTANCES;
const INV = 0xffff;
const EPS = 1e-4;

const here = path.dirname(fileURLToPath(import.meta.url));
const reportDir = path.resolve(here, '../results/collider-fill-pack');

function makeViews(rng) {
  const n = BODIES;
  const fx = FIXTURES;
  const views = {
    entityCount: n,
    meshActive: new Uint8Array(n),
    meshVisible: new Uint8Array(n),
    meshLayerMask: new Uint16Array(n),
    meshTint: new Uint32Array(n),
    meshAlpha: new Float32Array(n),
    fixtureCount: new Uint16Array(n),
    fixtureHead: new Uint16Array(n),
    fixtureNext: new Uint16Array(fx),
    fixtureActive: new Uint8Array(fx),
    vertCount: new Uint8Array(fx),
    vertexX: new Float32Array(fx * 8),
    vertexY: new Float32Array(fx * 8),
    x: new Float32Array(n),
    y: new Float32Array(n),
    rotC: new Float32Array(n),
    rotS: new Float32Array(n),
    offsetX: new Float32Array(n),
    offsetY: new Float32Array(n),
    meshBits: 1,
    maxFixtures: fx,
    primaryShapeType: new Uint8Array(n),
    primaryPolyCount: new Uint8Array(n),
    primaryPolyVertexX: new Float32Array(n * 8),
    primaryPolyVertexY: new Float32Array(n * 8),
    primaryWidth: new Float32Array(n),
    primaryHeight: new Float32Array(n),
    primaryRadius: new Float32Array(n),
  };
  views.meshActive.fill(1);
  views.meshVisible.fill(1);
  views.meshLayerMask.fill(1);
  views.meshTint.fill(0x88aa66);
  views.meshAlpha.fill(1);
  views.fixtureHead.fill(INV);
  views.fixtureNext.fill(INV);

  let fi = 0;
  for (let i = 0; i < n; i++) {
    const ang = rng() * Math.PI * 2;
    views.x[i] = rng() * 2000;
    views.y[i] = rng() * 1200;
    views.rotC[i] = Math.cos(ang);
    views.rotS[i] = Math.sin(ang);
    let head = INV;
    for (let t = 0; t < TRIS_PER_BODY; t++) {
      const b = fi * 8;
      const ox = (t % 8) * 4;
      const oy = ((t / 8) | 0) * 4;
      views.vertexX[b] = ox;
      views.vertexY[b] = oy;
      views.vertexX[b + 1] = ox + 3;
      views.vertexY[b + 1] = oy;
      views.vertexX[b + 2] = ox;
      views.vertexY[b + 2] = oy + 3;
      views.vertCount[fi] = 3;
      views.fixtureActive[fi] = 1;
      views.fixtureNext[fi] = head;
      head = fi;
      fi++;
    }
    views.fixtureHead[i] = head;
    views.fixtureCount[i] = TRIS_PER_BODY;
  }
  return views;
}

function packWorldA(out, views) {
  const { entityCount, meshActive, meshVisible, meshLayerMask, fixtureCount } = views;
  const { fixtureHead, fixtureNext, fixtureActive, vertCount, vertexX, vertexY } = views;
  const { x, y, rotC, rotS, maxFixtures } = views;
  const bit = 1;
  let w = 0;
  for (let i = 0; i < entityCount; i++) {
    if (!meshActive[i] || !meshVisible[i]) continue;
    if (!(meshLayerMask[i] & bit)) continue;
    if ((fixtureCount[i] | 0) < 1) continue;
    const c = rotC[i];
    const s = rotS[i];
    const wx = x[i];
    const wy = y[i];
    let cur = fixtureHead[i];
    let guard = 0;
    while (cur !== INV && guard++ < maxFixtures) {
      if (fixtureActive[cur]) {
        const n = vertCount[cur] | 0;
        if (n >= 3 && n <= 8) {
          const vb = cur * 8;
          const x0 = vertexX[vb];
          const y0 = vertexY[vb];
          const fans = n - 2;
          for (let t = 0; t < fans; t++) {
            const x1 = vertexX[vb + t + 1];
            const y1 = vertexY[vb + t + 1];
            const x2 = vertexX[vb + t + 2];
            const y2 = vertexY[vb + t + 2];
            const o = w * 6;
            out[o] = wx + c * x0 - s * y0;
            out[o + 1] = wy + s * x0 + c * y0;
            out[o + 2] = wx + c * x1 - s * y1;
            out[o + 3] = wy + s * x1 + c * y1;
            out[o + 4] = wx + c * x2 - s * y2;
            out[o + 5] = wy + s * x2 + c * y2;
            w++;
          }
        }
      }
      cur = fixtureNext[cur];
    }
  }
  return w;
}

function packPoseC(out, views) {
  const n = views.entityCount;
  let o = 0;
  for (let i = 0; i < n; i++) {
    out[o] = views.x[i];
    out[o + 1] = views.y[i];
    out[o + 2] = views.rotC[i];
    out[o + 3] = views.rotS[i];
    o += 4;
  }
  return n;
}

function checksumAB(world, inst, count) {
  for (let i = 0; i < count; i++) {
    const ib = i * COLLIDER_FILL_FLOATS;
    const wb = i * 6;
    const c = inst[ib + 8];
    const s = inst[ib + 9];
    const wx = inst[ib + 6];
    const wy = inst[ib + 7];
    for (let v = 0; v < 3; v++) {
      const lx = inst[ib + v * 2];
      const ly = inst[ib + v * 2 + 1];
      const px = wx + c * lx - s * ly;
      const py = wy + s * lx + c * ly;
      if (Math.abs(px - world[wb + v * 2]) > EPS || Math.abs(py - world[wb + v * 2 + 1]) > EPS) {
        return false;
      }
    }
  }
  return true;
}

function verdict(opsA, opsB, opsC) {
  const h1 = (opsB - opsA) / opsA;
  const h2 = (opsC - opsB) / opsB;
  const h1Status = h1 >= 0.03 ? 'KEEP' : h1 <= -0.03 ? 'WORSE' : 'TIE';
  const h2Status = h2 >= 0.03 ? 'KEEP' : h2 <= -0.03 ? 'WORSE' : 'TIE';
  return { h1, h2, h1Status, h2Status };
}

resetColliderFillMeshLayerWarn();
const views = makeViews(mulberry32(7));
const world = new Float32Array(INSTANCES * 6);
const inst = new Float32Array(INSTANCES * COLLIDER_FILL_FLOATS);
const pose = new Float32Array(BODIES * 4);
views.outU32 = new Uint32Array(inst.buffer);

const nA = packWorldA(world, views);
views.instanceEntity = new Uint32Array(INSTANCES);
const nB = packColliderFill(inst, INSTANCES, 0, views);
const nC = packPoseC(pose, views);
if (nA !== INSTANCES || nB !== INSTANCES || nC !== BODIES) {
  throw new Error(`checksum setup count A=${nA} B=${nB} C=${nC} expected ${INSTANCES}/${BODIES}`);
}
const checksumOk = checksumAB(world, inst, INSTANCES);
if (!checksumOk) {
  throw new Error('collider-fill-pack checksum failed; times do not count');
}

views.x[0] += 1.25;
views.y[1] += 0.75;
const instPose = new Float32Array(inst);
const nPose = packColliderFillPoseOnly(instPose, INSTANCES, nB, views.instanceEntity, views);
const instFull = new Float32Array(INSTANCES * COLLIDER_FILL_FLOATS);
views.outU32 = new Uint32Array(instFull.buffer);
const nFull = packColliderFill(instFull, INSTANCES, 0, views);
if (nPose !== nB || nFull !== nB) {
  throw new Error(`pose-only count ${nPose} full ${nFull} expected ${nB}`);
}
let poseChecksumOk = true;
for (let i = 0; i < nB * COLLIDER_FILL_FLOATS; i++) {
  if (Math.abs(instPose[i] - instFull[i]) > EPS) {
    poseChecksumOk = false;
    break;
  }
}
if (!poseChecksumOk) {
  throw new Error('packColliderFillPoseOnly checksum failed; times do not count');
}
views.x[0] -= 1.25;
views.y[1] -= 0.75;
views.outU32 = new Uint32Array(inst.buffer);

const a = timeIt('A world-space', (iterations) => {
  for (let i = 0; i < iterations; i++) packWorldA(world, views);
}, { iterations: 40, warmup: 4, reps: 5 });

const b = timeIt('B packColliderFill', (iterations) => {
  for (let i = 0; i < iterations; i++) packColliderFill(inst, INSTANCES, 0, views);
}, { iterations: 40, warmup: 4, reps: 5 });

const c = timeIt('C pose-per-body', (iterations) => {
  for (let i = 0; i < iterations; i++) packPoseC(pose, views);
}, { iterations: 400, warmup: 40, reps: 5 });

// N-28: a normal compile of the pose-only refill first; 4 long calls left only OSR code.
warmNormalCompile(() => packColliderFillPoseOnly(inst, INSTANCES, 64, views.instanceEntity, views));
const cLite = timeIt('C-lite pose-only refill', (iterations) => {
  for (let i = 0; i < iterations; i++) {
    packColliderFillPoseOnly(inst, INSTANCES, nB, views.instanceEntity, views);
  }
}, { iterations: 40, warmup: 4, reps: 5 });

const v = verdict(a.opsPerSec, b.opsPerSec, c.opsPerSec);

const payload = {
  name: 'collider-fill-pack',
  bodies: BODIES,
  trisPerBody: TRIS_PER_BODY,
  instances: INSTANCES,
  checksumOk,
  poseChecksumOk,
  A: a,
  B: b,
  C: c,
  CLite: cLite,
  H1: { claim: 'B >= 3% more ops/s than A', delta: v.h1, status: v.h1Status },
  H2: { claim: 'C >= 3% more ops/s than B', delta: v.h2, status: v.h2Status },
};

function makePrimaryViews(kind) {
  const n = BODIES;
  const views = {
    entityCount: n,
    meshActive: new Uint8Array(n),
    meshVisible: new Uint8Array(n),
    meshLayerMask: new Uint16Array(n),
    meshTint: new Uint32Array(n),
    meshAlpha: new Float32Array(n),
    fixtureCount: new Uint16Array(n),
    fixtureHead: new Uint16Array(1),
    fixtureNext: new Uint16Array(1),
    fixtureActive: new Uint8Array(1),
    vertCount: new Uint8Array(1),
    vertexX: new Float32Array(8),
    vertexY: new Float32Array(8),
    x: new Float32Array(n),
    y: new Float32Array(n),
    rotC: new Float32Array(n),
    rotS: new Float32Array(n),
    offsetX: new Float32Array(n),
    offsetY: new Float32Array(n),
    meshBits: 1,
    maxFixtures: 0,
    primaryShapeType: new Uint8Array(n),
    primaryPolyCount: new Uint8Array(n),
    primaryPolyVertexX: new Float32Array(n * 8),
    primaryPolyVertexY: new Float32Array(n * 8),
    primaryWidth: new Float32Array(n),
    primaryHeight: new Float32Array(n),
    primaryRadius: new Float32Array(n),
  };
  views.meshActive.fill(1);
  views.meshVisible.fill(1);
  views.meshLayerMask.fill(1);
  views.meshTint.fill(0x88aa66);
  views.meshAlpha.fill(1);
  views.rotC.fill(1);
  views.fixtureHead.fill(INV);
  for (let i = 0; i < n; i++) {
    views.x[i] = i * 3;
    views.y[i] = i * 2;
    if (kind === 'primary_box') {
      views.primaryShapeType[i] = 0;
      views.primaryWidth[i] = 16;
      views.primaryHeight[i] = 10;
    } else if (kind === 'primary_polygon') {
      views.primaryShapeType[i] = 2;
      views.primaryPolyCount[i] = 3;
      const b = i * 8;
      views.primaryPolyVertexX[b] = 0;
      views.primaryPolyVertexY[b] = 0;
      views.primaryPolyVertexX[b + 1] = 8;
      views.primaryPolyVertexY[b + 1] = 0;
      views.primaryPolyVertexX[b + 2] = 0;
      views.primaryPolyVertexY[b + 2] = 6;
    } else {
      views.primaryShapeType[i] = 1;
      views.primaryRadius[i] = 8;
    }
  }
  return views;
}

const primaryKinds = ['primary_box', 'primary_polygon', 'primary_circle'];
const primaryResults = {};
for (const kind of primaryKinds) {
  const pv = makePrimaryViews(kind);
  const pout = new Float32Array(BODIES * 8 * COLLIDER_FILL_FLOATS);
  pv.outU32 = new Uint32Array(pout.buffer);
  const count = packColliderFill(pout, BODIES * 8, 0, pv);
  const expected =
    kind === 'primary_box' ? BODIES * 2 : kind === 'primary_polygon' ? BODIES : BODIES * 6;
  if (count !== expected) throw new Error(`${kind} count ${count} expected ${expected}`);
  const timed = timeIt(kind, (iterations) => {
    for (let i = 0; i < iterations; i++) packColliderFill(pout, BODIES * 8, 0, pv);
  }, { iterations: 80, warmup: 8, reps: 5 });
  primaryResults[kind] = {
    ...timed,
    instanceCount: count,
    first: pout[0],
    last: pout[(count - 1) * COLLIDER_FILL_FLOATS],
  };
}
payload.primary = primaryResults;

const SKIP_N = 6500;
const skipViews = {
  entityCount: SKIP_N,
  meshActive: new Uint8Array(SKIP_N),
  meshVisible: new Uint8Array(SKIP_N),
  meshDirty: new Uint8Array(SKIP_N),
  x: new Float32Array(SKIP_N),
  y: new Float32Array(SKIP_N),
  rotC: new Float32Array(SKIP_N),
  rotS: new Float32Array(SKIP_N),
  fixtureRevision: new Uint32Array(1),
};
skipViews.meshActive.fill(1);
skipViews.meshVisible.fill(1);
skipViews.rotC.fill(1);
skipViews.fixtureRevision[0] = 7;
// Every pose column, as Pixi's views have them: trackMeshFillPose's own loop, not the one for views short of a column.
skipViews.liveX = new Float32Array(SKIP_N);
skipViews.liveY = new Float32Array(SKIP_N);
skipViews.liveRotC = new Float32Array(SKIP_N).fill(1);
skipViews.liveRotS = new Float32Array(SKIP_N);
skipViews.rbStatic = new Uint8Array(SKIP_N);
const skipPrev = {};
trackMeshFillPose(skipViews, skipPrev);
/** What customLayers.js asks each frame before it packs a MESH layer: nothing moved since skipPrev's frame. */
const canSkipPack = () => trackMeshFillPose(skipViews, skipPrev) === 0 && colliderFillEpochsMatch(skipViews, 7);
if (!canSkipPack()) {
  throw new Error('skip kernel expected a clean skip');
}
const skipTimed = timeIt('meshLayerSkip_6500', (iterations) => {
  for (let i = 0; i < iterations; i++) canSkipPack();
}, { iterations: 400, warmup: 40, reps: 5 });
payload.skip = { pool: SKIP_N, ...skipTimed };

skipViews.paintEpoch = new Uint32Array([7]);
skipViews.lastPaintEpoch = 7;
if (!canSkipPack()) {
  throw new Error('skip kernel expected a clean paintEpoch skip');
}
const skipEpochTimed = timeIt('meshLayerSkip_6500_epoch', (iterations) => {
  for (let i = 0; i < iterations; i++) canSkipPack();
}, { iterations: 400, warmup: 40, reps: 5 });
payload.skipEpoch = { pool: SKIP_N, ...skipEpochTimed };

const POSE_C_FLOATS = 12;
payload.uploadBytes = {
  B_instance: INSTANCES * COLLIDER_FILL_FLOATS * 4,
  C_pose: BODIES * POSE_C_FLOATS * 4,
  C_localRemesh: INSTANCES * 6 * 4,
};

const args = parseArgs();
writeReport(args.output ? String(args.output) : path.join(reportDir, 'kernel.json'), payload);
const h2cDir = path.resolve(here, '../results/mesh-renderer-arch/h2c');
fs.mkdirSync(h2cDir, { recursive: true });
writeReport(path.join(h2cDir, 'kernel.json'), payload);

const pct = (x) => `${(x * 100).toFixed(1)}%`;
const report = `# Instanced pack (B) is cheaper than transforming vertices to world space on the CPU (A)

## What changed
Three kernels in the same Node process, same seed, preallocated destinations. A writes a world-space VBO (\`x,y\` × 3 × triangle), the path Graphics used. B is \`packColliderFill\` (v1, the one that merges): locals + pose + tint. C only writes 256 poses (\`xy, rotCS\`) assuming the verts already reside on the GPU — it does not enter \`src/\` in this plan.

## Setup
Node kernel, no workers. \`timeIt\` with a 3 ms floor. Fixed load: **${BODIES}** bodies, **${TRIS_PER_BODY}** local tris each (**${INSTANCES}** instances). \`rotC/rotS\` prefilled. Checksum: apply B's pose to the locals and compare with A (epsilon ${EPS}).

## Numbers
- A world-space: median ${a.ms.toFixed(3)} ms / ${a.iterations} ops → **${Math.round(a.opsPerSec).toLocaleString()} ops/s**
- B packColliderFill: median ${b.ms.toFixed(3)} ms / ${b.iterations} ops → **${Math.round(b.opsPerSec).toLocaleString()} ops/s**
- C pose-per-body: median ${c.ms.toFixed(3)} ms / ${c.iterations} ops → **${Math.round(c.opsPerSec).toLocaleString()} ops/s**
- Checksum: ${checksumOk ? 'OK' : 'FAIL'}
- H1 B vs A: ${pct(v.h1)} → **${v.h1Status}**
- H2 C vs B: ${pct(v.h2)} → **${v.h2Status}**
- Clean skip-pack (${SKIP_N} bodies): median ${skipTimed.ms.toFixed(3)} ms / ${skipTimed.iterations} ops → **${Math.round(skipTimed.opsPerSec).toLocaleString()} ops/s**
- Skip paintEpoch (${SKIP_N}): median ${skipEpochTimed.ms.toFixed(3)} ms / ${skipEpochTimed.iterations} ops → **${Math.round(skipEpochTimed.opsPerSec).toLocaleString()} ops/s**
- Synthetic upload: B ${payload.uploadBytes.B_instance} bytes/frame; C pose ${payload.uploadBytes.C_pose} bytes/frame; C local remesh ${payload.uploadBytes.C_localRemesh} bytes

## Verdict
H1 ${v.h1Status}: B ${v.h1Status === 'KEEP' ? 'justifies' : v.h1Status === 'TIE' ? 'does not cross 3% against' : 'does not beat'} killing world-space on the CPU. This PR always merges B.
H2 ${v.h2Status}: ${v.h2Status === 'KEEP' ? 'C stays a follow-up (buffer split / vertex pulling). It does not merge now.' : 'C stays out of src/.'}

## What we learned
Separating local shape from pose avoids rewriting 3 world vertices per triangle. Instancing pays because earcut/fan leaves identical primitives. The GPU upload was not measured in Node.
`;

fs.mkdirSync(reportDir, { recursive: true });
fs.writeFileSync(path.join(reportDir, 'report.md'), report);
console.log(`H1 ${v.h1Status} (${pct(v.h1)})  H2 ${v.h2Status} (${pct(v.h2)})`);
console.log(`C-lite ${Math.round(cLite.opsPerSec).toLocaleString()} ops/s vs B ${Math.round(b.opsPerSec).toLocaleString()}`);
console.log(`skip ${Math.round(skipTimed.opsPerSec).toLocaleString()} ops/s`);
console.log(`skipEpoch ${Math.round(skipEpochTimed.opsPerSec).toLocaleString()} ops/s`);
console.log(`wrote ${path.join(reportDir, 'report.md')}`);
fs.copyFileSync(path.join(reportDir, 'report.md'), path.join(h2cDir, 'kernel.md'));
