/** DX-LAYERSUN: the sun's factor on a layer's alpha; N-468: a black layer at Sun.shadowOpacity as dark as the sun's map. */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { Collider } from '../../src/components/collider.js';
import { RigidBody } from '../../src/components/rigidBody.js';
import { Transform } from '../../src/components/transform.js';
import { Query } from '../../src/core/query.js';
import { Sun } from '../../src/core/sun.js';
import { normalizeAlphaBySun } from '../../src/core/layer.js';
import { LIGHTING_DEFAULTS, SUN_DEFAULTS, WASM_DEFAULTS } from '../../src/util/configDefaults.js';
import { bindEntityIdWidth, resolveEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { createSceneSharedBuffers } from '../../src/util/sceneSharedBuffers.js';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { IDENTITY, MATRICES, spriteGlslVertexRun, spriteVertexRun } from '../helpers/spriteRun.mjs';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';
import { floatBits, runWgsl } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

function bootSun(config = {}, baseAmbient = 0) {
  Sun.initializeStaged(new SharedArrayBuffer(Sun.BYTE_LENGTH));
  Sun.initFromConfig({ ...SUN_DEFAULTS, enabled: true, ...config });
  Sun._setBaseAmbient(baseAmbient);
}

/**
 * The floor in the sun's map shadow as a share of the sunlit floor, in luminance: lightingBasic's floor light is
 * min(baseAmbient + the sun's colour × its intensity × its visibility + the night light, 1) a channel, and a full shadow
 * leaves 1 - shadowAlpha of the sun visible. Lamps left out.
 */
function mapShadowShare(baseAmbient) {
  const rgb = (c) => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
  const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const night = new Float32Array(3);
  Sun.nightLightRGB(night);
  const sun = rgb(Sun.color).map((v) => v * Sun.intensity);
  const ambient = Math.fround(baseAmbient);
  const lit = sun.map((s, i) => Math.min(ambient + s + night[i], 1));
  const shade = sun.map((s, i) => Math.min(ambient + s * (1 - Sun.shadowAlpha) + night[i], 1));
  return luma(shade) / luma(lit);
}

beforeEach(() => Sun.unbind());
afterEach(() => Sun.unbind());

test('N-468: a black layer at Sun.shadowOpacity leaves the floor as dark as the sun\'s map, at every hour and config', () => {
  const night = { intensity: 0.3, color: 0x4a6cff, from: 0.4, to: 0.1 };
  let checked = 0;
  for (const shadowAlpha of [0.25, 0.7, 1]) {
    for (const baseAmbient of [0, 0.05, 0.2, 0.5]) {
      for (const nightConfig of [SUN_DEFAULTS.night, night]) {
        bootSun({ shadowAlpha, night: nightConfig }, baseAmbient);
        for (let h = 0; h < 24; h += 0.25) {
          Sun.setTimeOfDay(h);
          if (!(Sun.intensity > Sun.SHADOW_MIN_INTENSITY)) {
            assert.equal(Sun.shadowOpacity, 0, `hour ${h}`);
            continue;
          }
          const share = mapShadowShare(baseAmbient);
          assert.ok(Math.abs(1 - Sun.shadowOpacity - share) < 1e-6, `hour ${h}: layer ${1 - Sun.shadowOpacity}, map ${share}`);
          checked++;
        }
        Sun.unbind();
      }
    }
  }
  assert.ok(checked > 500);
});

test('N-468: Sun.shadowOpacity no longer pales with the shadow\'s length, and is shadowAlpha with no other light', () => {
  bootSun({ shadowAlpha: 0.7, color: 0xffffff, colors: [{ hour: 0, color: 0xffffff }] }, 0);
  Sun.setTimeOfDay(12);
  assert.ok(Math.abs(Sun.shadowOpacity - 0.7) < 1e-6, 'noon');
  Sun.setTimeOfDay(17.5);
  assert.ok(Math.abs(Sun.shadowOpacity - 0.7) < 1e-6, 'a long shadow');
  Sun._setBaseAmbient(0.1);
  Sun.intensity = 0.6;
  assert.ok(Math.abs(Sun.shadowOpacity - (0.7 * 0.6) / 0.7) < 1e-6, 'against the ambient: the sun\'s share');
  Sun._setBaseAmbient(0.2);
  Sun.intensity = 1;
  // The sunlit floor at 1.2 is drawn at 1, the shadow at 0.5: half as bright, not 0.5 / 1.2.
  assert.ok(Math.abs(Sun.shadowOpacity - 0.5) < 1e-6, 'the light pass\'s clamp at 1');
  Sun.shadowAlpha = 0.1;
  assert.equal(Sun.shadowOpacity, 0, 'a shadow that is still brighter than 1 is drawn as the sunlit floor');
  Sun.shadowAlpha = 0.7;
  Sun.color = 0x000000;
  assert.equal(Sun.shadowOpacity, 0, 'a black sun lights nothing a shadow could take out');
});

test('the map draws whenever the sun casts and shadowAlpha is above 0, whatever a layer\'s opacity', async () => {
  // A strong sun over a bright ambient saturates the shadowed floor (shadowOpacity 0), and a face in the shadow still
  // darkens: the map's gate reads shadowAlpha.
  bootSun({ shadowAlpha: 0.1, color: 0xffffff, colors: [{ hour: 0, color: 0xffffff }] }, 0.5);
  Sun.setTimeOfDay(12);
  assert.equal(Sun.shadowOpacity, 0);
  const { PixiShadowMaps } = await import('../../src/render/pixi/shadowMaps.js');
  const { emptyLightSlotViews } = await import('../../src/render/lightSlots.js');
  let drew = 0;
  const maps = Object.create(PixiShadowMaps.prototype);
  maps._volumesCast = () => true;
  maps._drawSunMap = () => ++drew > 0;
  maps._clearSunMapIfEmpty = () => {};
  maps.worker = {
    gpuCasterBatch: {},
    _useWebGpu: false,
    _engineShaders: { shadowVert: 'void main() {}' },
    // LW-3: the empty light slot Pixi reads before pre-render's first publish (no rows).
    _lightRead: emptyLightSlotViews(),
    _sunMapOn: true,
    _lampMapOn: false,
    lampMap: { mapDrew: false },
    lighting: { shadowPixelScale: () => 1 },
  };
  maps._drawMaps();
  assert.equal(drew, 1, 'the map draws');
  assert.equal(maps.sunMapDrew, true);
  Sun.shadowAlpha = 0;
  maps._drawMaps();
  assert.equal(drew, 1, 'no shadowAlpha, no map');
});

/** A scene with no entity types (emptyScene.test.js's), its lighting as given, through createSceneSharedBuffers. */
function sunScene(lighting) {
  Query.reset();
  const scene = {
    totalEntityCount: 1,
    nextComponentId: 3,
    registeredClasses: [],
    componentPools: {
      Transform: { ComponentClass: Transform },
      RigidBody: { ComponentClass: RigidBody },
      Collider: { ComponentClass: Collider },
    },
    config: {
      worldWidth: 4000,
      worldHeight: 2000,
      canvasWidth: 1280,
      canvasHeight: 720,
      particle: { maxParticlesPerThread: 0, decals: false },
      decoration: { maxDecorations: 0, maxAttachedDecorationsPerEntity: 0 },
      bullet: { maxBullets: 0, maxImpactsPerFrame: 64 },
      physics: { maxJoints: 0 },
      spatial: { cellSize: 128, maxNeighbors: 8, maxEntitiesPerCell: 8, rowsPerBlock: 2, numberOfSpatialWorkers: 1 },
      lighting: { enabled: false, maxLights: 10, shadows: false, maxFlashes: 0, ...lighting },
      logic: { staggeredUpdates: false },
      debug: { maxDebugDrawEntries: 1 },
      navigation: { enabled: false },
      renderer: { maxVisibleRenderables: 0 },
      layers: {},
      wasm: { ...WASM_DEFAULTS },
      entityIdWidth: resolveEntityIdWidth({}, 1),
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
  bindEntityIdWidth(scene.config.entityIdWidth);
  const log = console.log;
  console.log = () => {};
  try {
    createSceneSharedBuffers(scene);
  } finally {
    console.log = log;
  }
  return scene;
}

test('N-468: the scene gives the Sun its lighting.baseAmbient, in the buffer the workers read', () => {
  const lit = sunScene({ baseAmbient: 0.2, sun: { enabled: true } });
  assert.equal(new Float32Array(lit.buffers.sunData)[Sun.F32.BASE_AMBIENT], Math.fround(0.2));
  Sun.unbind();
  const byDefault = sunScene({ sun: { enabled: true } });
  assert.equal(new Float32Array(byDefault.buffers.sunData)[Sun.F32.BASE_AMBIENT], Math.fround(LIGHTING_DEFAULTS.baseAmbient));
  Sun._setBaseAmbient(-1);
  assert.equal(Sun._float32[Sun.F32.BASE_AMBIENT], 0, 'no negative ambient');
});

test('Sun.shadowOpacity is 0 with no sun, the sun off, and at or under the threshold', () => {
  assert.equal(Sun.shadowOpacity, 0);
  bootSun();
  Sun.setTimeOfDay(12);
  assert.ok(Sun.shadowOpacity > 0);
  Sun.intensity = 0.09;
  assert.equal(Sun.shadowOpacity, 0);
  Sun.intensity = 0.11;
  assert.ok(Sun.shadowOpacity > 0);
  Sun.enabled = false;
  assert.equal(Sun.shadowOpacity, 0);
});

test('alphaFactor: shadow, night and the ramp, both ways', () => {
  bootSun({ night: { intensity: 0.3, color: 0x5473f2, from: 0.4, to: 0.1 } });
  Sun.setTimeOfDay(12);
  assert.equal(Sun.alphaFactor('shadow'), Sun.shadowOpacity);
  assert.equal(Sun.alphaFactor('night'), 0);
  Sun.setTimeOfDay(22);
  assert.equal(Sun.alphaFactor('shadow'), 0);
  assert.equal(Sun.alphaFactor('night'), 1);

  Sun.intensity = 0.25;
  assert.ok(Math.abs(Sun.alphaFactor({ from: 0.1, to: 0.4 }) - 0.5) < 1e-6);
  assert.ok(Math.abs(Sun.alphaFactor({ from: 0.4, to: 0.1 }) - 0.5) < 1e-6);
  Sun.intensity = 0.05;
  assert.equal(Sun.alphaFactor({ from: 0.1, to: 0.4 }), 0);
  assert.equal(Sun.alphaFactor({ from: 0.4, to: 0.1 }), 1);
  Sun.intensity = 0.9;
  assert.equal(Sun.alphaFactor({ from: 0.1, to: 0.4 }), 1);
  assert.equal(Sun.alphaFactor({ from: 0.4, to: 0.1 }), 0);
  assert.equal(Sun.alphaFactor({ from: 0.5, to: 0.5 }), 1, 'from = to is a step');
});

test('normalizeAlphaBySun keeps the three forms and refuses the rest, by name', () => {
  assert.equal(normalizeAlphaBySun('a', undefined), null);
  assert.equal(normalizeAlphaBySun('a', null), null);
  assert.equal(normalizeAlphaBySun('a', 'shadow'), 'shadow');
  assert.equal(normalizeAlphaBySun('a', 'night'), 'night');
  assert.deepEqual(normalizeAlphaBySun('a', { from: 1, to: 0, extra: 1 }), { from: 1, to: 0 });
  assert.throws(() => normalizeAlphaBySun('shadows', 'noon'), /layer "shadows" alphaBySun/);
  assert.throws(() => normalizeAlphaBySun('shadows', { from: 1 }), /layer "shadows" alphaBySun/);
});

test('every instanced sprite and mesh fill shader, both dialects, takes the layer alpha', () => {
  const read = readEngineShader;
  // An instance of alpha 128 under the layer's alpha (its uColor), each shader's vertex run (N-699): WebGPU's, and WebGL's
  // (runGlsl, identity matrices).
  const tint = floatBits(0x80ffffff);
  const glslMatrices = { uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY, uTransformMatrix: IDENTITY };
  const glslRuns = {
    instancedSprite: (uColor) => spriteGlslVertexRun(read('instancedSprite.vert.glsl'), { tint: 0x80ffffff }, { uniforms: { uColor } }),
    colliderFill: (uColor) => runGlsl(read('colliderFill.vert.glsl'), 'vertex', { aRow2: [0, 0, tint, 0] }, { ...glslMatrices, uColor }, { pick: true }).out,
    meshUvFill: (uColor) => runGlsl(read('meshUvFill.vert.glsl'), 'vertex', { aVert2: [tint, 0, 0, 0] }, { ...glslMatrices, uColor }, { pick: true }).out,
  };
  const runs = {
    instancedSprite: (local) => spriteVertexRun(read('instancedSprite.wgsl'), { tint: 0x80ffffff }, { resources: { localUniforms: local } }),
    colliderFill: (local) => runWgsl(read('colliderFill.wgsl'), 'mainVert', { aRow2: [0, 0, tint, 0] }, { ...MATRICES, localUniforms: local }).out,
    meshUvFill: (local) => runWgsl(read('meshUvFill.wgsl'), 'mainVert', { aVert2: [tint, 0, 0, 0] }, { ...MATRICES, localUniforms: local }).out,
  };
  for (const [name, run] of Object.entries(runs)) {
    for (const alpha of [1, 0.5, 0.2]) {
      const { vColor } = run({ uTransformMatrix: IDENTITY, uColor: [1, 1, 1, alpha] });
      assert.ok(Math.abs(vColor[3] - (128 / 255) * alpha) < 1e-6, `${name}, the layer's alpha ${alpha}: ${vColor}`);
      const gl = glslRuns[name]([1, 1, 1, alpha]).vColor;
      assert.ok(Math.abs(gl[3] - (128 / 255) * alpha) < 1e-6, `${name} (GLSL), the layer's alpha ${alpha}: ${gl}`);
    }
    assert.equal(glslDeclarations(read(`${name}.vert.glsl`)).uniform.uColor, 'vec4', name);
  }
});
