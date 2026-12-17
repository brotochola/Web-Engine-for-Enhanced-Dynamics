// Pixi's real MESH layer pass in Node (customLayers.initialize, then update per frame) over the shared buffers
// createSceneSharedBuffers builds for `count` entities with a RigidBody, a Collider and a MeshRenderer, on the MESH
// layers named. Pixi runs on the WebGPU program path, which builds in Node; with no renderer its uploads stop before the
// GPU, so each layer's rows are read from its batch.
import { loadWorker } from '../bench/workerHarness.mjs';
import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { Layer } from '../../src/core/layer.js';
import { Query } from '../../src/core/query.js';
import { GameObject } from '../../src/core/gameObject.js';
import { COLLIDER_FILL_FLOATS, FILL_ROW } from '../../src/render/colliderFillBatch.js';
import { LAYER_KIND, WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { createWeedPosePayload, initWeedPoseDefaults } from '../../src/box2d/box2dHotFields.js';
import { readEngineShader } from '../node/engineShaderSources.mjs';
import { entity } from './setterWorld.mjs';

class MeshEntity extends GameObject {}
MeshEntity.components = [RigidBody, Collider, MeshRenderer];

/**
 * @param {{ count: number, layers: string[], layerConfig?: object, beforeInit?: (px: object) => void }} options
 *   `layerConfig`: more of each layer's config (a look: `{ shader: { fragment } }`); `beforeInit`: called with the Pixi
 *   worker before customLayers.initialize (to stand in for what Node cannot compile).
 * @returns {Promise<{ px: object, entities: GameObject[], frame(): void, rows(layer: string): object[],
 *   drawnBox(layer: string, entity: number): object }>}
 *   `frame` runs Pixi's mesh pass; `rows` the triangles that layer drew last: entity, tint word, corners, tile.
 */
export async function buildMeshLayerScene({ count, layers, layerConfig = {}, beforeInit = null }) {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  Query.reset();
  const scene = {
    totalEntityCount: count,
    nextComponentId: 4,
    registeredClasses: [{ class: MeshEntity, count, startIndex: 0, entityType: 0, components: MeshEntity.components }],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
      MeshRenderer: { ComponentClass: MeshRenderer },
    },
    config: {
      worldWidth: 2000,
      worldHeight: 1000,
      canvasWidth: 800,
      canvasHeight: 600,
      particle: { maxParticlesPerThread: 0 },
      decoration: { maxDecorations: 0 },
      bullet: { maxBullets: 0 },
      physics: { enabled: false, maxJoints: 0 },
      spatial: { cellSize: 100, maxNeighbors: 8, maxEntitiesPerCell: 64, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0 },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: 100, maxMeshVerts: 1024, maxMeshIndices: 3072 },
      layers: Object.fromEntries(layers.map((name, k) => [name, { kind: LAYER_KIND.MESH, zIndex: 2 + k, ...layerConfig }])),
      wasm: { ...WASM_DEFAULTS },
    },
    buffers: { componentData: {} },
    views: {},
    camera: { zoom: 1, x: 0, y: 0 },
    inputBufferSize: 1,
    keyMap: {},
    updateKeyboardBuffer() {},
    preInitializeEntityTypeArrays() {},
    constructor: { queries: [] },
  };
  createSceneSharedBuffers(scene);
  scene.weedPose = createWeedPosePayload(count);
  initWeedPoseDefaults(scene.weedPose);

  px.globalEntityCount = count;
  px.config = scene.config;
  px._useWebGpu = true;
  px._engineShaders = { colliderFill: readEngineShader('colliderFill.wgsl'), meshUvFill: readEngineShader('meshUvFill.wgsl') };
  px.pixiApp = { stage: { addChild() {}, sortChildren() {} }, renderer: null };
  if (beforeInit) beforeInit(px);
  await px.customLayers.initialize({
    config: scene.config,
    layerData: Layer.getSerializableData(),
    customLayerRenderQueues: scene.customLayerRenderQueues,
    meshGeom: {
      enabled: true,
      maxMeshVerts: 1024,
      maxMeshIndices: 3072,
      entityCount: count,
      data: scene.buffers.meshGeomData,
      memory: scene.meshMemory?.memory || null,
      layout: scene.meshMemory?.layout || null,
    },
  });

  const entities = [];
  for (let i = 0; i < count; i++) {
    entities.push(entity(i, { RigidBody: true, Collider: true, MeshRenderer: true }));
    MeshRenderer.active[i] = 1;
    MeshRenderer.layerMask[i] = 1 << Layer.get(layers[0]).id;
    Collider.active[i] = 1;
    RigidBody.static[i] = 1;
    Transform.x[i] = 100 + i * 80;
    Transform.y[i] = 100;
  }
  return {
    px,
    entities,
    frame: () => px.customLayers.update(),
    rows(name) {
      const id = Layer.get(name).id;
      const cl = px.customLayers.byId[id];
      const out = [];
      for (let k = 0; k < (cl.prevCount | 0); k++) {
        const at = k * COLLIDER_FILL_FLOATS;
        out.push({
          entity: px.customLayers.fillSkip[id].instanceEntity[k],
          tint: cl.fillBatch.dataU32[at + FILL_ROW.TINT_BITS],
          corners: [...cl.fillBatch.data.subarray(at + FILL_ROW.V0, at + FILL_ROW.V0 + 6)],
          tile: [...cl.fillBatch.data.subarray(at + FILL_ROW.TILE_INV, at + FILL_ROW.TILE_INV + 2)],
        });
      }
      return out;
    },
    /** Entity e's fill on that layer, in world px, as colliderFill's vertex stage places it: the pose table's texel. */
    drawnBox(name, e) {
      const table = px.customLayers.byId[Layer.get(name).id].fillBatch.poseTable;
      const [x, y, c, s] = table.subarray(e * 4, e * 4 + 4);
      const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      for (const { corners } of this.rows(name).filter((row) => row.entity === e)) {
        for (let k = 0; k < 6; k += 2) {
          const wx = corners[k] * c - corners[k + 1] * s + x;
          const wy = corners[k] * s + corners[k + 1] * c + y;
          box.minX = Math.min(box.minX, wx);
          box.maxX = Math.max(box.maxX, wx);
          box.minY = Math.min(box.minY, wy);
          box.maxY = Math.max(box.maxY, wy);
        }
      }
      return box;
    },
  };
}
