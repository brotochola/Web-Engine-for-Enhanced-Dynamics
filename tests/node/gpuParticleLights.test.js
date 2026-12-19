// The particles' lights (src/render/gpuParticleLights.js): the two shaders' texts run as JS over recipes of every kind
// (tests/helpers/gpuParticleShaderRun.mjs) light from where the particle is drawn, as strong as it shows and with the
// radius its call gives; the light's draw of a layer shows while one is alive; and what the light pass draws of it.
import test from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { GPU_PARTICLE_PASS } from '../../src/render/gpuParticleDepth.js';
import { PARTICLE_LIGHT_FRAGMENT, particleLightVertex, particleLightWgsl } from '../../src/render/gpuParticleLights.js';
import { PixiParticleLayers } from '../../src/render/pixi/particleLayers.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { GPU_DRAW, GPU_LIGHT_MOST_PX } from '../../src/util/gpuParticleLayout.js';
import { seededRandom } from '../../src/util/utils.js';
import { RenderTexture, Texture } from '../../src/vendor/pixi.min.js';
import { fakeRingTextures } from '../helpers/fakeRingTextures.mjs';
import { particleShader } from '../helpers/gpuParticleShaderRun.mjs';
import { runWgsl } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';
import { PX_S } from '../helpers/particleUnits.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

const BUILT_INS = { decals: {}, castedShadows: {}, entities: {}, lighting: {} };
const SHADERS = {
  gpuParticle: readEngineShader('gpuParticle.wgsl'),
  gpuParticleVert: readEngineShader('gpuParticle.vert.glsl'),
  gpuParticleFrag: readEngineShader('gpuParticle.frag.glsl'),
  gpuParticleFragAdd: readEngineShader('gpuParticleAdditive.frag.glsl'),
};
const LAYERS = {
  sparks: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 256, blendMode: 'add' },
  fire: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 256, shader: { fragment: 'fire' } },
};

/** A scene with two layers of particles, the renderer's batches of them, and what it was told to draw. */
function setup({ webgpu = false, lighting = { enabled: true, particleLights: true } } = {}) {
  Layer.reset();
  Layer.initializeFromConfig(LAYERS, BUILT_INS, true);
  GpuParticles.initializeFromConfig({ layers: LAYERS, lighting, camera: { heightScaleY: 0.5 } });
  GpuParticles.writerSlot = 0;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(3, 'lights');

  const submitted = [];
  const px = {
    _useWebGpu: webgpu, _engineShaders: SHADERS, _groundScaleY: 0.5, canvasWidth: 800, canvasHeight: 600,
    _renderZoom: 2, _renderCameraX: 0, _renderCameraY: 0, _renderCameraRot: 0,
    // N-684: no queue frame's particle clock (the layers read the live one).
    _queueParticleClock: NaN,
    pixiApp: { renderer: {} },
    assets: { gpuAnimStartSource: Texture.WHITE.source, texLutSource: Texture.WHITE.source, resolveAtlasSource: () => Texture.WHITE.source },
    sortedParticles: { takes: () => false },
    _writeCameraRtTransform: (mx, { resolution }) => mx.set(2 * resolution, 0, 0, 2 * resolution, 0, 0),
    _submitRender: ({ container, target, clear, transform }) => submitted.push({ container, target, clear, scale: transform.a }),
  };
  const layers = new PixiParticleLayers(px);
  if (!webgpu) layers._textures = fakeRingTextures();
  const batches = {};
  for (const name of ['sparks', 'fire']) batches[name] = layers.makeBatch(GpuParticles.layerOf(name), { blend: 'add', look: name === 'fire', label: name });
  return {
    layers, batches, submitted,
    target: RenderTexture.create({ width: 400, height: 300 }),
    restore() {
      layers.destroyAll();
      GpuParticles.reset();
      Layer.reset();
      Time.unbind();
    },
  };
}

const spark = { layer: 'sparks', x: 100, y: 100, flat: true, lifespan: 1000, tint: 0xff8000 };

for (const [name, lights] of [['gpuParticle.vert.glsl', particleLightVertex], ['gpuParticle.wgsl', particleLightWgsl]]) {
  test(`${name}: a light stands where its particle is drawn, in its tint and alpha, with a radius of its call's`, () => {
    const { restore } = setup();
    try {
      const drawn = particleShader(name);
      const lit = particleShader(name, lights);
      const { recipeBits } = GpuParticles.layerOf('sparks').rings[0];
      const ring = { recipeBits };
      const words = new Uint32Array(1 << 10);
      const calls = [
        { ...spark, lightRadius: 60 },
        { ...spark, lightRadius: { min: 20, max: 200 }, vx: { min: -3 * PX_S, max: 3 * PX_S }, alpha: { from: 1, to: 0 }, tint: { from: 0xffffff, to: 0xff0000 } },
        { ...spark, flat: undefined, z: { min: 5, max: 50 }, vz: 3 * PX_S, bounces: 2, bounciness: 0.5, lightRadius: GPU_LIGHT_MOST_PX },
        { ...spark }, // none
      ];
      calls.forEach((cfg) => ParticleEmitter.emit({ count: 40, ...cfg }));
      const radii = calls.map(() => []);
      for (let call = 0; call < calls.length; call++) {
        for (let i = 0; i < 40; i++) {
          words[0] = (call << 12) | i;
          for (const now of [0, 300, 700]) {
            const particle = drawn.run(ring, words, 0, now);
            const light = lit.run(ring, words, 0, now);
            if (call === 3) {
              assert.equal(light, null, 'a particle with no light');
              assert.deepEqual([...lit.reads].sort(), [0, 1, 2, 3, 4], 'out after the five vec4 every particle reads');
              continue;
            }
            for (const key of ['x', 'y', 'z', 'alpha']) assert.equal(light[key], particle[key], key);
            assert.deepEqual(light.rgb, particle.rgb);
            assert.equal(lit.draws.has(GPU_DRAW.LIGHT), true);
            radii[call].push(light.radius);
          }
        }
      }
      // A radius is kept as 255 steps of its square root: within 1 % from 60 px up.
      const near = (a, b) => assert.ok(Math.abs(a - b) < 0.01 * b, `${a} for ${b}`);
      radii[0].forEach((radius) => near(radius, 60));
      near(radii[2][0], GPU_LIGHT_MOST_PX);
      assert.ok(Math.min(...radii[1]) >= 19 && Math.min(...radii[1]) < 40 && Math.max(...radii[1]) > 180 && Math.max(...radii[1]) < 202, 'all over the range');
      for (let i = 0; i < radii[1].length; i += 3) assert.equal(new Set(radii[1].slice(i, i + 3)).size, 1, 'one for a particle\'s life');
    } finally {
      restore();
    }
  });
}

/** A lamp's light at `p` of its radius (lightingBasic.frag.glsl): I / (I + d²) with I = (r / 10)², ended at r. */
function lamp(p, radius) {
  const intensity = (radius / 10) ** 2;
  const d = p * radius;
  return (intensity / (intensity + d * d)) * Math.max(1 - (d / radius) ** 4, 0) ** 2;
}
const LIGHT_AT = [0, 0.1, 0.5, 0.9, 1, 1.3];

test('both fragment shaders: a lamp\'s falloff, ended at the radius, and nothing of the target\'s alpha', () => {
  // GLSL (WebGL has no CPU run): its strength's expression as JS.
  const source = PARTICLE_LIGHT_FRAGMENT.slice(PARTICLE_LIGHT_FRAGMENT.lastIndexOf(') {'));
  const expression = /strength = (.*);/.exec(source)[1].replace(/vColor\.a/, 'alpha');
  const strength = (p, alpha = 1) => {
    const d2 = Math.min(p * p, 1);
    return new Function('d2', 'end', 'alpha', `return ${expression};`)(d2, 1 - d2 * d2, alpha);
  };
  for (const radius of [40, 900]) {
    for (const p of LIGHT_AT) assert.ok(Math.abs(strength(p) - lamp(p, radius)) < 1e-9, `at ${p} of ${radius} px: ${strength(p)} for ${lamp(p, radius)}`);
  }
  assert.equal(strength(0, 0.25), 0.25);
  // N-699: kept pin: GLSL's write of the light, a line of main that no declaration shows.
  assert.match(source, /\* strength, 0\.0\);/, 'the light pass\'s mark of the floor stays');
  // WGSL, run: the pixel at p of the radius (the quad's corners are at 1 on each axis), the particle's colour by the
  // lamp's light and its alpha, and alpha 0; none past the radius.
  const wgsl = particleLightWgsl(SHADERS.gpuParticle);
  const rgb = [0.5, 0.25, 1];
  for (const [p, alpha] of [...LIGHT_AT.map((at) => [at, 1]), [0, 0.25], [0.5, 0.5]]) {
    const pixel = runWgsl(wgsl, 'mainFragLight', { vLocal: [p * 0.6, -p * 0.8], vColor: [...rgb, alpha] });
    assert.equal(pixel.discarded, p >= 1, `at ${p}: none past the radius`);
    if (pixel.discarded) continue;
    const want = lamp(p, 40) * alpha;
    assert.ok(rgb.every((c, k) => Math.abs(pixel.out[k] - c * want) < 1e-6), `at ${p}, alpha ${alpha}: ${pixel.out} for ${want}`);
    assert.equal(pixel.out[3], 0, 'the light pass\'s mark of the floor stays');
  }
});

for (const webgpu of [false, true]) {
  test(`${webgpu ? 'WebGPU' : 'WebGL'}: a layer draws its lights while one is alive, over the light's target`, { concurrency: false }, () => {
    const { layers, batches, submitted, target, restore } = setup({ webgpu });
    const { light } = batches.sparks;
    try {
      assert.deepEqual(batches.sparks.passes.map((pass) => pass.kind), [GPU_PARTICLE_PASS.COLOUR, GPU_PARTICLE_PASS.LIGHT]);
      assert.equal(light.container.parent === batches.sparks.container, false, 'not with what the layer shows');
      const frame = () => {
        submitted.length = 0;
        layers.update();
        layers.drawLights(target, 0.5);
        return submitted.length;
      };
      assert.equal(frame(), 0, 'nothing emitted');
      ParticleEmitter.emit({ ...spark, count: 8 });
      assert.equal(frame(), 0, 'particles with no light');
      assert.equal(batches.sparks.drawnParticles, 8);

      ParticleEmitter.emit({ ...spark, count: 2, lightRadius: 50, lifespan: 400 });
      assert.equal(frame(), 1);
      assert.deepEqual([submitted[0].target === target, submitted[0].clear, submitted[0].scale], [true, false, 1], 'added, in the camera\'s view');
      assert.equal(light.container.visible, true);
      assert.equal(batches.fire.light.container.visible, false, 'a layer with none');

      Layer._alpha[batches.sparks.info.id] = 0.5;
      frame();
      assert.equal(light.container.alpha, 0.5, 'as faint as its layer');
      Layer._visible[batches.sparks.info.id] = 0;
      assert.equal(frame(), 0, 'a hidden layer lights nothing');
      Layer._visible[batches.sparks.info.id] = 1;
      assert.equal(frame(), 1);

      Time._advanceSimNow(500);
      assert.equal(frame(), 0, 'the lit ones are gone');
      assert.equal(batches.sparks.drawnParticles, 8, 'and the others still show');
    } finally {
      restore();
    }
    assert.equal(light.container.destroyed, true, 'its draw goes with the batch');
    assert.equal(layers._lights.children.length, 0);
  });
}

test('lighting.particleLights: off, or without lighting, no draw is made for them; the workers get the word', { concurrency: false }, () => {
  for (const lighting of [{}, { enabled: true }, { enabled: false, particleLights: true }]) {
    const { batches, restore } = setup({ lighting });
    try {
      assert.ok(batches.sparks.light === null);
      assert.equal(batches.sparks.passes.length, 1);
    } finally {
      restore();
    }
  }
  const { restore } = setup();
  try {
    const data = structuredClone(GpuParticles.getSerializableData());
    GpuParticles.lights = false;
    GpuParticles.initializeFromBuffers(data);
    assert.equal(GpuParticles.lights, true);
  } finally {
    restore();
  }
  assert.equal(GpuParticles.lights, false);
});

test('WebGPU: the lights\' pipelines are built ahead for the light\'s target, a look layer\'s too', { concurrency: false }, () => {
  const { layers, batches, restore } = setup({ webgpu: true });
  try {
    const built = [];
    layers.buildPipelinesAhead((mesh, shader, geometry, surface, blend) => built.push([mesh, surface, blend]), 'canvas', 'light');
    const { sparks: { rings: [sparks] }, fire: { rings: [fire] } } = batches;
    assert.ok(built[0][0] === sparks.meshes[0] && built[1][0] === sparks.light && built[2][0] === fire.light);
    assert.deepEqual(built.map(([, surface, blend]) => [surface, blend]), [['canvas', 'add'], ['light', 'add'], ['light', 'add']]);
  } finally {
    restore();
  }
});
