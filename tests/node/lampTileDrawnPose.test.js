// N-731: the lamps' shadow map is drawn from each tile's lamp and looked up from the centre of the light's pool, so the two
// must be one point. The light pass centres a pool where pre-render drew the light (N-687); the tile took the live
// Transform, which logic has moved on by then, and every shadow of a moving lamp fell a step ahead of it (20 px at
// 1 200 px/s). On a real Pixi worker: the tiles' lamps against the light data's centres.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { LightEmitter } from '../../src/components/lightEmitter.js';
import { Transform } from '../../src/components/transform.js';
import { gpuQueueCaps } from '../../src/render/gpuQueueLayout.js';
import {
  LIGHT_HDR_STAMP, LIGHT_HDR_STAMP_LIGHTS, computeLightSlotBytes, createLightSlotViews,
} from '../../src/render/lightSlots.js';
import { MESH_POSE_FLOATS, bindMeshPoseList, createMeshPoseLists } from '../../src/util/meshPoseList.js';
import { lightDataTextureFloatCount } from '../../src/util/utils.js';
import { loadWorker } from '../bench/workerHarness.mjs';

const N = 8;
const MAX_LIGHTS = 4;

/** Two raised lamps: 0 with its lamp 10 px along its own x axis, 1 without an offset. */
function world() {
  Transform.active = new Uint8Array(N);
  Transform.x = new Float32Array(N);
  Transform.y = new Float32Array(N);
  Transform.z = new Float32Array(N);
  Transform.rotC = new Float32Array(N).fill(1);
  Transform.rotS = new Float32Array(N);
  Collider.visualRange = new Float32Array(N);
  LightEmitter.initializeArrays(new SharedArrayBuffer(LightEmitter.getBufferSize(N)), N);
  for (let e = 0; e < 2; e++) {
    Transform.active[e] = 1;
    LightEmitter.active[e] = 1;
    LightEmitter.brightness[e] = 1;
    LightEmitter.color[e] = 0xffffff;
    LightEmitter.radius[e] = 320;
    LightEmitter.elevation[e] = 50;
    LightEmitter.resetCone(e);
  }
  LightEmitter.offsetX[0] = 10;
}

/** A Pixi worker with both lamps in the frame's stamp lights and in view, ready for lampMap.readTiles and the light pack. */
async function renderer() {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  const caps = gpuQueueCaps(64, { enabled: true, shadows: true, maxLights: 16, maxShadowCastingLights: 2 });
  const slot = createLightSlotViews(new SharedArrayBuffer(computeLightSlotBytes(caps)), caps, 0);
  slot.header[LIGHT_HDR_STAMP] = 1;
  slot.header[LIGHT_HDR_STAMP_LIGHTS] = 2;
  slot.stampLightIds.set([0, 1]);
  slot.stampLightFade.fill(1);
  px._lightRead = slot;
  px.lampMap._uploadTiles = () => {};
  const lists = createMeshPoseLists(N);
  px._lightPoseLists = [bindMeshPoseList(lists[0], N), bindMeshPoseList(lists[1], N)];
  px._lightQueueStamp = new Int32Array(N);
  px._lightQueuePose = new Float32Array(N * MESH_POSE_FLOATS);
  px.lightingEnabled = true;
  px._groundScaleY = 0.5;
  px._groundInvScaleY = 2;
  px.maxLights = MAX_LIGHTS;
  const lighting = px.lighting;
  lighting.lightDataFloats = new Float32Array(lightDataTextureFloatCount(MAX_LIGHTS));
  lighting.lightDataSource = null;
  lighting.visibleLightsAll = [0, 1].map((entityId) => ({ entityId, distSq: 0 }));
  lighting.visibleLightsAllCount = 2;
  lighting._stampLightCamera = () => {};
  lighting.applyLightingViewport = () => {};
  lighting.lightingShader = { resources: { uniforms: { uniforms: {}, update() {} } } };
  return px;
}

/** One frame: [x, y] of each lamp's tile, and of each light's pool (both in floor px). */
function frame(px) {
  px.lampMap.readTiles();
  px.lighting.prepareLightData();
  const tiles = px.lampMap.tileData;
  const pools = px.lighting.lightDataFloats;
  return {
    tiles: [[tiles[0], tiles[1]], [tiles[4], tiles[5]]],
    pools: [[pools[0], pools[1]], [pools[4], pools[5]]],
  };
}

test("N-731: a moving lamp's shadow tile stands where its pool does: at the pose pre-render drew it", async () => {
  world();
  const px = await renderer();
  // Queue frame 3 drew lamp 0 at (100, 200), turned a quarter; logic has moved it 20 px on and turned it back. Lamp 1 is not
  // in the frame's list (it was born after the collect): its Transform.
  const list = px._lightPoseLists[0];
  list.entity[0] = 0;
  list.pose.set([100, 200, 0, 1], 0);
  list.count[0] = 1;
  px._takeLightPoses(3);
  Transform.x.set([120, 500]);
  Transform.y.set([200, 300]);

  const drawn = frame(px);
  assert.deepEqual(drawn.tiles[0], [100, 420], 'the drawn pose, its offset turned with it (y in floor px: (200 + 10) * 2)');
  assert.deepEqual(drawn.tiles[1], [500, 600], 'a lamp the frame did not list: its Transform');
  assert.deepEqual(drawn.tiles, drawn.pools, 'each shadow is looked up from the point it was drawn from');

  // The next queue frame lists nobody: both from their Transforms, the two still one point.
  px._lightPoseLists[1].count[0] = 0;
  px._takeLightPoses(4);
  const live = frame(px);
  assert.deepEqual(live.tiles[0], [130, 400]);
  assert.deepEqual(live.tiles, live.pools);
});
