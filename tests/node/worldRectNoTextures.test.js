// A worldRect shader layer without shader.textures is a shader floor as one with them is: the renderer decides it by
// its worldRect key alone. Before, such a layer fell into the full-screen look path (whose GLSL ES 1.0 vertex does not
// link with the floor's `#version 300 es` fragment) and drew black. Through the Pixi worker's real init of the custom
// layers, on WebGL and WebGPU: its rectangle's mesh with its own fragment on the stage, no full-screen target, and no
// sprite queue (a worldRect layer takes no sprites, with or without pictures).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Transform } from '../../src/components/transform.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Collider } from '../../src/components/collider.js';
import { SpriteRenderer } from '../../src/components/spriteRenderer.js';
import { GameObject } from '../../src/core/gameObject.js';
import { Layer } from '../../src/core/layer.js';
import { Query } from '../../src/core/query.js';
import { WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';

// GlProgram.from probes shader precision on a canvas (the worker's import set Pixi's adapter to OffscreenCanvas); Node has
// none, and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

class Thing extends GameObject {}
Thing.components = [RigidBody, Collider, SpriteRenderer];

const RECT = { width: 640, height: 320 };

// The floor's colour: a fixed orange, so the fragment is plainly its own.
const FRAG_GLSL = `#version 300 es
precision highp float;
in vec2 vWorld;
uniform float uWarm;
out vec4 fragColor;
void main() { fragColor = vec4(uWarm, 0.5, 0.25, 1.0); }
`;
const FRAG_WGSL = `@fragment
fn mainFrag(in: VertexOut) -> @location(0) vec4<f32> {
  return vec4<f32>(customUniforms.uWarm, 0.5, 0.25, 1.0);
}
`;

const LAYERS = {
  // No shader.textures: the case that drew black.
  floor: { zIndex: 1, shader: { fragment: 'floorLook', worldRect: RECT, uniforms: { uWarm: { value: 1, type: 'f32' } } } },
  // With a picture, as before.
  pictured: {
    zIndex: 2,
    shader: {
      fragment: 'floorLook',
      worldRect: RECT,
      uniforms: { uWarm: { value: 1, type: 'f32' } },
      textures: [{ name: 'grain', format: 'r8unorm', size: { width: 4, height: 4 } }],
    },
  },
};

function scene() {
  Query.reset();
  const s = {
    totalEntityCount: 4,
    nextComponentId: 4,
    registeredClasses: [{ class: Thing, count: 4, startIndex: 0, entityType: 0, components: Thing.components }],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
      SpriteRenderer: { ComponentClass: SpriteRenderer },
    },
    config: {
      worldWidth: 1000,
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
      renderer: { maxVisibleRenderables: 64 },
      preRender: { packGpuSprites: 'pixi', sortSprites: 'none' },
      layers: LAYERS,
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
  createSceneSharedBuffers(s);
  return s;
}

/** The Pixi worker's custom layers made as its init makes them, the fragments' sources put in as the loader does. */
async function initPixi(s, useWebGpu) {
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.config = s.config;
  px._useWebGpu = useWebGpu;
  px._engineShaders = {};
  px.customLayers.list = [];
  px.customLayers.byId = [];
  px._layerRuntime = {};
  px.globalEntityCount = s.totalEntityCount;
  const onStage = [];
  px.pixiApp = { stage: { addChild: (o) => onStage.push(o), sortChildren() {} }, renderer: null };
  // The full-screen look path, which a worldRect layer must not take.
  const looks = [];
  px.lookShaders.create = (...args) => {
    looks.push(args);
    throw new Error('the full-screen look path');
  };
  const layerData = Layer.getSerializableData();
  for (const meta of layerData.metadata.layers) {
    if (meta && meta.worldRect) meta.shaderFragment = useWebGpu ? FRAG_WGSL : FRAG_GLSL;
  }
  await quietly(() => px.customLayers.initialize({ config: s.config, layerData, customLayerRenderQueues: s.customLayerRenderQueues }));
  return { px, onStage, looks };
}

for (const useWebGpu of [false, true]) {
  const backend = useWebGpu ? 'WebGPU' : 'WebGL';

  test(`${backend}: a worldRect layer without textures draws its rectangle with its own fragment`, async () => {
    const s = scene();
    const { px, onStage, looks } = await initPixi(s, useWebGpu);
    assert.equal(looks.length, 0, 'no layer took the full-screen look path');
    for (const name of ['floor', 'pictured']) {
      const id = Layer.get(name).id;
      const cl = px.customLayers.byId[id];
      assert.ok(cl, `${name}: a custom layer runtime`);
      assert.ok(cl.worldMesh, `${name}: its rectangle's mesh`);
      assert.equal(cl.rt, null, `${name}: no full-screen target`);
      const positions = Array.from(cl.worldMesh.geometry.getBuffer('aPosition').data);
      assert.deepEqual(positions, [0, 0, RECT.width, 0, RECT.width, RECT.height, 0, RECT.height], `${name}: the rectangle`);
      const program = useWebGpu ? cl.shader.gpuProgram : cl.shader.glProgram;
      const fragment = useWebGpu ? program.fragment.source : program.fragment;
      assert.match(fragment, /0\.5, 0\.25, 1\.0/, `${name}: its own fragment`);
      if (!useWebGpu) assert.match(program.vertex, /#version 300 es/, `${name}: the world-rect vertex, GLSL ES 3.00 as its fragment`);
      // Cached by default (shader.cache): the holder of the mesh and the target's sprite is on the stage.
      assert.ok(onStage.includes(cl.worldHolder), `${name}: on the stage`);
      assert.equal(px._layerRuntime[name], cl.worldHolder, `${name}: the layer's display object`);
      assert.equal(s.customLayerRenderQueues?.[id], undefined, `${name}: no sprite queue`);
    }
    assert.equal(Object.keys(px.customLayers.byId[Layer.get('floor').id].sharedSources).length, 0, 'no pictures');
    assert.deepEqual(Object.keys(px.customLayers.byId[Layer.get('pictured').id].sharedSources), ['grain']);
  });
}

test('a worldRect layer takes no sprites, with or without pictures', () => {
  scene();
  const metas = Layer.getSerializableData().metadata.layers;
  for (const name of ['floor', 'pictured']) {
    const meta = metas.find((m) => m && m.name === name);
    assert.equal(meta.hasRenderQueue, false, `${name}: no render queue`);
    assert.equal(meta.maxItems, 0, `${name}: no items`);
  }
});
