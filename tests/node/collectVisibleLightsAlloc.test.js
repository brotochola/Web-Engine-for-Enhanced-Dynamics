// E-482 on a real pre-render worker: _collectVisibleLights allocates nothing a frame once optimized, under the light cap
// and over it. Over the cap it built its warning's message (a template string, about 65 bytes) every frame before
// _warnOnce found the warning already said; the message is now built only the once it is said.
//
// The count is V8's sampling heap profiler (a sample every 32 bytes on average, objects a GC already collected
// included) over the engine's frames, after a warm-up that tiers the function up as a game's frames do (the lower tiers
// box doubles: the garbage of a warm-up, not of the steady state).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import inspector from 'node:inspector/promises';

import { Transform } from '../../src/components/transform.js';
import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { FlashComponent } from '../../src/components/flashComponent.js';
import { Query } from '../../src/core/query.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const N = 64;
const WARM = 3000;
const OPS = 2000;

async function bytesPerCallAt(pre, site) {
  const step = () => pre._collectVisibleLights();
  for (let k = 0; k < WARM; k++) step();
  const session = new inspector.Session();
  session.connect();
  await session.post('HeapProfiler.enable');
  await session.post('HeapProfiler.startSampling', {
    samplingInterval: 32,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let k = 0; k < OPS; k++) step();
  const { profile } = await session.post('HeapProfiler.stopSampling');
  session.disconnect();
  let bytes = 0;
  const walk = (node) => {
    if (node.selfSize > 0 && node.callFrame.functionName === site && node.callFrame.url.includes('/src/')) bytes += node.selfSize;
    for (const child of node.children || []) walk(child);
  };
  walk(profile.head);
  return bytes / OPS;
}

async function setUp(cap) {
  Transform.active = new Uint8Array(N).fill(1);
  Transform.x = new Float32Array(N).map((_, i) => ((i * 37.3) % 900) - 50);
  Transform.y = new Float32Array(N).map((_, i) => ((i * 17.7) % 700) - 50);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  Collider.visualRange = new Float32Array(N);
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(N)), N);
  LightEmitter.active.fill(1);
  LightEmitter.radius.fill(100.5);
  LightEmitter.brightness.fill(1);
  FlashComponent.active = new Uint8Array(N);
  const ids = Uint32Array.from({ length: N }, (_, i) => i);
  Query.queryActiveEntities = () => ids;
  Query.queryPublishedFrame = () => 1;
  const pre = await loadWorker('preRenderWorker.js', 'preRenderWorker');
  pre._queryLightEmitter = 1;
  pre.visibleLightsData = new Uint32Array(cap + 1);
  pre._sortedLightEntities = new Uint32Array(N);
  pre._lightPersistScratch = new Uint32Array(N);
  pre._lightFlashScratch = new Uint32Array(N);
  pre.cameraData = null;
  pre.canvasWidth = 800;
  pre.canvasHeight = 600;
  pre.cullingRatio = 1;
  return pre;
}

test('E-482: _collectVisibleLights over the light cap allocates nothing a frame once optimized', async () => {
  const warn = console.warn;
  let warned = 0;
  console.warn = () => warned++;
  try {
    const pre = await setUp(8);
    const perCall = await bytesPerCallAt(pre, '_collectVisibleLights');
    assert.equal(pre.visibleLightsData[0], 8, 'the cap holds');
    assert.equal(warned, 1, 'the cap is still said, once');
    assert.ok(perCall < 8, `${perCall.toFixed(1)} bytes a frame in _collectVisibleLights (65 before E-482)`);
  } finally {
    console.warn = warn;
  }
});

test('E-482: _collectVisibleLights under the light cap allocates nothing a frame once optimized', async () => {
  const pre = await setUp(256);
  const perCall = await bytesPerCallAt(pre, '_collectVisibleLights');
  assert.equal(pre.visibleLightsData[0], N);
  assert.ok(perCall < 8, `${perCall.toFixed(1)} bytes a frame in _collectVisibleLights`);
});
