// The particles among the entities (src/render/pixi/sortedParticles.js, particleLayers.js), on the real Pixi worker (workerHarness)
// with real batches, its renderer not booted: where their draws go in the stage, what shows each frame, and that a look
// layer's places and their target are made when drawn and let go of with the picture.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GpuParticles } from '../../src/core/gpuParticles.js';
import { Layer } from '../../src/core/layer.js';
import { ParticleEmitter } from '../../src/core/particleEmitter.js';
import { CLOCK_BYTES, Time } from '../../src/core/timeScale.js';
import { GPU_PARTICLE_PASS } from '../../src/render/gpuParticleDepth.js';
import { InstancedSpriteBatch } from '../../src/render/instancedSpriteBatch.js';
import { HALO_TINT } from '../../src/render/haloPass.js';
import { NO_ZONE } from '../../src/render/placeMark.js';
import { RenderStep } from '../../src/render/renderStep.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';
import { GPU_FLAG } from '../../src/util/gpuParticleLayout.js';
import { fakeRingTextures } from '../helpers/fakeRingTextures.mjs';
import { shaderConstants } from '../helpers/packedWord.mjs';
import { seededRandom } from '../../src/util/utils.js';
import { Container, DOMAdapter, RenderTexture, Sprite, Texture, TextureSource, WebWorkerAdapter } from '../../src/vendor/pixi.min.js';
import { cloneWorker, loadWorker } from '../bench/workerHarness.mjs';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};

const shared = await loadWorker('pixiWorker.js', 'pixiRenderer');
DOMAdapter.set(WebWorkerAdapter);

const SHADERS = {
  ...spriteGlslShaders(),
  sprite: readEngineShader('instancedSprite.wgsl'),
  gpuParticle: readEngineShader('gpuParticle.wgsl'),
  gpuParticleVert: readEngineShader('gpuParticle.vert.glsl'),
  gpuParticleFrag: readEngineShader('gpuParticle.frag.glsl'),
  gpuParticleFragAdd: readEngineShader('gpuParticleAdditive.frag.glsl'),
};

function entitiesBatch(webgpu) {
  const texture = (bits, width, height, label) => new TextureSource({ width, height, label });
  return new InstancedSpriteBatch({
    capacity: 16,
    label: 'entities',
    split: true,
    useWebGpu: webgpu,
    shaders: SHADERS,
    depthTest: false,
    depthMask: false,
    statics: webgpu
      ? { maxStorageBytes: 1 << 30, scatter() {}, writeBlocks() {} }
      : { maxSize: 16384, make: texture, upload() {}, scatter() {} },
  });
}

/**
 * The worker with two sorted layers, `blood` (plain) and `fire` (a look over additive puffs), the entities' batch, and as
 * many particles of their own (`particles`). `lit`: a lit scene (the layers' unshaded draws); `pixelDepth`: the sprites
 * write their own depth (InstancedSpriteBatch.enablePixelDepth).
 */
function setup(webgpu, ySort = true, particles = 0, { lit = false, pixelDepth = false } = {}) {
  const layers = {
    blood: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 64 * 3, sortWithEntities: true, zIndex: 4 },
    fire: { kind: LAYER_KIND.PARTICLES, maxParticlesPerThread: 64 * 3, sortWithEntities: true, zIndex: 3, shader: { containerBlend: 'add' } },
  };
  Layer.reset();
  Layer.initializeFromConfig(layers, { decals: {}, castedShadows: {}, entities: {}, lighting: {} });
  GpuParticles.initializeFromConfig({ layers, renderer: { ySort }, particle: { maxParticlesPerThread: particles } });
  GpuParticles.writerSlot = 0;
  GpuParticles.layerOf('fire').look = true;
  const clock = new SharedArrayBuffer(CLOCK_BYTES);
  new Float32Array(clock, 0, 1)[0] = 1;
  Time.bind(clock);
  globalThis.rng = seededRandom(5, 'sorted-particles');

  const px = cloneWorker(shared);
  px.config = { renderer: { ySort }, worldHeight: 720 };
  px._useWebGpu = webgpu;
  px.canvasWidth = 1280;
  px.canvasHeight = 720;
  px._renderZoom = 1;
  px._renderCameraX = 0;
  px._renderCameraY = 0;
  px._layerRuntime = Object.create(null);
  px._newQueueThisFrame = 1;
  px.globalEntityCount = 8;
  px.lightingEnabled = lit;
  px.entitiesBatch = entitiesBatch(webgpu);
  if (pixelDepth) px.entitiesBatch.enablePixelDepth(Texture.WHITE.source);
  px._entitiesRoot = new Container();
  px._entitiesRoot.addChild(px.entitiesBatch.mesh);
  px.pixiApp = {
    renderer: {},
    stage: new Container(),
  };
  px._engineShaders = SHADERS;
  px.assets.resolveAtlasSource = () => Texture.WHITE.source;
  px.assets.texLutSource = Texture.WHITE.source;
  px.assets.gpuAnimStartSource = Texture.WHITE.source;
  px.particleLayers.batches = []; // the clone shares the array
  px.particleLayers._textures = webgpu ? null : fakeRingTextures();
  px.lighting.glowsInView = 0; // N-640: no light in view has a halo (the halo tests set one)
  px._registerLayerDisplayObject('entities', px._entitiesRoot);
  const drawn = [];
  px._submitRender = (what) => drawn.push({ container: what.container, target: what.target, scale: what.transform.a });
  const list = [];
  for (const name of ['blood', 'fire']) {
    const info = GpuParticles.layerOf(name);
    const blend = info.look ? 'add' : 'normal';
    const gpu = px.particleLayers.makeBatch(info, { blend, look: info.look, label: name });
    const cl = { layerId: info.id, layerName: name, gpu, rt: null, rtOut: null, displaySprite: null };
    if (info.look) {
      cl.rt = RenderTexture.create({ width: 640, height: 360 });
      cl.rtOut = RenderTexture.create({ width: 640, height: 360 });
      cl.displaySprite = new Sprite(cl.rtOut);
    }
    px._registerLayerDisplayObject(name, cl.displaySprite ?? (gpu.sorted ? new Container() : gpu.container), false);
    list.push(cl);
  }
  px.customLayers.list = list;
  px.particleLayers.initEntities();
  px.sortedParticles.init();
  const drawFrame = () => {
    px.particleLayers.update();
    px.sortedParticles.update();
  };
  return { px, blood: list[0], fire: list[1], drawFrame, drawn };
}

const shown = (px) => {
  const out = [];
  const walk = (node) => {
    if (!node.visible) return;
    if (node.children.length === 0 && !(node instanceof RenderStep)) out.push(node.label);
    else for (const child of node.children) walk(child);
  };
  walk(px._entitiesRoot);
  return out;
};
const emit = (layer) => ParticleEmitter.emit({ layer, count: 4, x: 100, y: 400, lifespan: 5000 });

for (const webgpu of [false, true]) {
  const api = webgpu ? 'WebGPU' : 'WebGL';

  test(`${api}: nothing live, nothing beside the entities; then the mark and each live layer's draws, after the sprites`, { concurrency: false }, () => {
    const { px, blood, fire, drawFrame } = setup(webgpu);
    const batch = px.entitiesBatch;
    batch.mesh.visible = true;
    batch.mesh.geometry.instanceCount = 3;
    drawFrame();
    assert.deepEqual(shown(px), [batch.mesh.label]);
    assert.equal(fire.displaySprite.renderable, false, 'its full-screen picture is not on the stage');

    emit('blood');
    drawFrame();
    const [solid, soft] = blood.gpu.passes.map((pass) => pass.container);
    assert.deepEqual(shown(px).slice(0, 2), [batch.mesh.label, 'entities-place'], 'the mark right after the sprites');
    assert.ok(solid.visible && soft.visible);
    assert.equal(blood.gpu.drawnParticles, 4);
    assert.ok(blood.gpu.passes[0].state.depthMask && !blood.gpu.passes[1].state.depthMask, 'the solid pixels write their depth');

    emit('fire');
    px._layerRuntime.fire.alpha = 0.5;
    drawFrame();
    const picture = px.sortedParticles.layers[1].picture;
    assert.equal(picture.soft.visible, true);
    assert.equal(picture.soft.alpha, 0.5, 'the layer\'s alpha');
    assert.equal(picture.soft.zIndex, 3);
    assert.equal(soft.zIndex, 4, 'the soft draws go by the layers\' zIndex');

    Layer._visible[blood.layerId] = 0;
    Layer._visible[fire.layerId] = 0;
    drawFrame();
    assert.deepEqual(shown(px), [batch.mesh.label], 'hidden layers draw nothing, nor the mark');
  });

  // N-640: while a layer shows particles, the halos leave the sprites' draw for one after the particles' (haloPass.js).
  test(`${api}: the halos after the live particles, at the mark's depth, and back in the sprites' draw without them`, { concurrency: false }, () => {
    const { px, drawFrame } = setup(webgpu);
    px._lightGlowAdd = false;
    const batch = px.entitiesBatch;
    batch.mesh.visible = true;
    batch.mesh.geometry.instanceCount = 3;
    drawFrame();
    const halos = batch.placeMark.haloMesh;
    const markBox = batch.placeMark._particles;
    assert.equal(batch.mesh.tint, HALO_TINT.ALL);
    assert.equal(shown(px).includes(halos.label), false, 'no particles: the sprites draw their halos');
    emit('blood');
    drawFrame();
    assert.equal(shown(px).includes(halos.label), false, 'no light in view with a halo: no halos\' draw');
    assert.equal(batch.mesh.tint, HALO_TINT.ALL);
    assert.ok(Math.abs(markBox[0]) < 1e29 && Math.abs(markBox[2]) < 1e29, `nor the mark over the whole view: ${markBox}`);
    px.lighting.glowsInView = 2;
    drawFrame();
    const drawn = shown(px);
    assert.equal(drawn.at(-1), halos.label, 'last, after every particle draw');
    assert.equal(batch.mesh.tint, HALO_TINT.SKIP);
    assert.equal(halos.tint, HALO_TINT.ONLY);
    assert.equal(halos.geometry, batch.mesh.geometry);
    assert.equal(halos.state.depthTest, true, 'tested against the mark');
    assert.equal(halos.state.depthMask, false);
    assert.ok(markBox[0] < -1e29 && markBox[1] < -1e29 && markBox[2] > 1e29 && markBox[3] > 1e29,
      `the mark holds every sprite, so a halo far from the particles stays behind what stands in front of it: ${markBox}`);
    px._lightGlowAdd = true;
    drawFrame();
    assert.equal(shown(px).includes(halos.label), false, 'halos added over everything: none here');
    assert.equal(batch.mesh.tint, HALO_TINT.ALL);
    assert.ok(Math.abs(markBox[0]) < 1e29 && Math.abs(markBox[2]) < 1e29, `without the halos, the mark only near the particles: ${markBox}`);
    px._lightGlowAdd = false;
    drawFrame();
    px.sortedParticles.destroyAll();
    assert.equal(batch.mesh.tint, HALO_TINT.ALL, 'let go of: the sprites draw their halos again');
    assert.equal(halos.parent, null);
  });

  test(`${api}: the particles' view is the mark's, and the zones come from the frame's keys only where a sprite has a zIndex`, { concurrency: false }, () => {
    const { px, blood, drawFrame } = setup(webgpu);
    px.entitiesBatch.mesh.visible = true;
    emit('blood');
    px._renderCameraY = 300;
    drawFrame();
    const mark = px.entitiesBatch.placeMark;
    assert.deepEqual([...mark._terms], [...blood.gpu._floorTerms]);
    assert.equal(mark._terms[2], 300 - 1024, 'the view\'s top less the margin');
    assert.deepEqual([...mark._zones], [0, NO_ZONE, 8, 0], 'all at zIndex 0; the entity count');
  });

  test(`${api}: the mark is drawn where the particles in view are, and everywhere under a look`, { concurrency: false }, () => {
    const { px, blood, drawFrame } = setup(webgpu);
    px.entitiesBatch.mesh.visible = true;
    emit('blood');
    drawFrame();
    const mark = px.entitiesBatch.placeMark;
    const [minX, minY, maxX, maxY] = blood.gpu.rings.find((ring) => ring.calls.count > 0).calls.box;
    assert.ok(minX < maxX && minY < maxY);
    assert.deepEqual([...mark._particles], [minX - 2, minY - 2, maxX + 2, maxY + 2].map(Math.fround), 'two screen px wider');
    emit('fire');
    drawFrame();
    assert.ok(mark._particles[0] < -1e29 && mark._particles[3] > 1e29, 'a look may put a pixel anywhere');
  });

  test(`${api}: a look layer's places go into a small texture, made when first drawn and let go of with its picture`, { concurrency: false }, () => {
    const { px, fire, drawFrame, drawn } = setup(webgpu);
    px._renderZoom = 2;
    emit('fire');
    drawFrame();
    const sorted = px.sortedParticles;
    const layer = sorted.layers[1];
    assert.equal(layer.places, null);
    sorted.drawPlaces(fire);
    const places = layer.places;
    assert.equal(places.source.format, 'rg16float');
    assert.deepEqual([places.width, places.height], [80, 45], 'a sixteenth of the canvas');
    const pass = fire.gpu.passes[1];
    assert.deepEqual(drawn, [{ container: pass.container, target: places, scale: 2 / 16 }], 'the same particles, the camera into it');
    assert.equal(fire.gpu.drawnParticles, 4);
    assert.equal(fire.gpu.rings[0].uniforms.uniforms.uPlacesPad, 4, 'half of one of its texels, in world px');
    assert.equal(layer.picture.soft.shader.resources.uPlaces, places.source);
    sorted.drawPlaces(fire);
    assert.equal(layer.places, places, 'kept');
    const source = places.source;
    sorted.releaseTarget(fire);
    assert.equal(source.destroyed, true);
    assert.equal(layer.picture.soft.shader.resources.uTexture, Texture.EMPTY.source, 'off the old picture');
    sorted.drawPlaces(fire);
    assert.notEqual(layer.places, places, 'the next draw makes them again');
  });

  test(`${api}: an emit with no layer draws among the sprites, its alpha the layer's own`, { concurrency: false }, () => {
    const { px, blood, drawFrame } = setup(webgpu, true, 128);
    px.entitiesBatch.mesh.visible = true;
    emit(undefined);
    px._entitiesRoot.alpha = 0.5;
    drawFrame();
    const { gpu } = px.particleLayers.entities;
    assert.equal(gpu.drawnParticles, 4);
    assert.equal(px.particleLayers.drawn, 4, 'what the stats say');
    const [solid, soft] = gpu.passes.map((pass) => pass.container);
    assert.ok(solid.visible && soft.visible, 'both draws, in the root of the entities');
    assert.deepEqual([solid.alpha, soft.alpha], [1, 1], 'the root has the alpha of the layer already');
    assert.equal(blood.gpu.passes[0].container.visible, false);
    emit('blood');
    drawFrame();
    assert.equal(px.particleLayers.drawn, 8);
  });

  test(`${api}: made again with the layers, the old draws leave the entities' root`, { concurrency: false }, () => {
    const { px, fire } = setup(webgpu);
    px.sortedParticles.drawPlaces(fire);
    const places = px.sortedParticles.layers[1].places.source;
    px.sortedParticles.destroyAll();
    assert.equal(places.destroyed, true);
    assert.deepEqual(px._entitiesRoot.children, [px.entitiesBatch.mesh]);
    px.sortedParticles.update(); // no layers: nothing to do
  });

  // N-670: a lit scene draws a sorted layer's unshaded particles (the bullets' tracers) once, on the canvas after the light,
  // where the canvas's depth (the place mark, or the sprites' own) holds what stands in front of them, and their layer's
  // other draws leave them out meanwhile. N-665 drew them a second time into the unshaded target, over a second mark and a
  // depth of its own (about 1 ms of GPU a frame in Predator); neither is made now.
  for (const pixelDepth of [false, true]) {
    const view = pixelDepth ? ', pixel depth' : '';
    test(`${api}${view}: the unshaded particles are drawn once, after the light, and only there while it shows`, { concurrency: false }, () => {
      const { px, blood, fire, drawFrame, drawn } = setup(webgpu, true, 0, { lit: true, pixelDepth });
      const batch = px.entitiesBatch;
      assert.equal(batch.pixelDepthOn, pixelDepth);
      batch.mesh.visible = true;
      batch.mesh.geometry.instanceCount = 3;
      // The lighting layer and its unshaded layer on the stage, as createLightingSystem puts them.
      const lighting = px.lighting;
      lighting._unshadedParticles = new Container(); // the clone shares the container
      lighting._unshadedParticles.visible = false;
      const stage = px.pixiApp.stage;
      stage.addChild(px._entitiesRoot);
      lighting.lightingRT = RenderTexture.create({ width: 1280, height: 720 });
      lighting.lightingMesh = new Container();
      lighting.lightingDisplaySprite = new Sprite(lighting.lightingRT);
      lighting.lightingDisplaySprite.zIndex = 4;
      stage.addChild(lighting.lightingDisplaySprite);
      lighting._createUnshadedLayer();
      const display = lighting.lightingDisplaySprite;
      const composite = lighting.unshadedComposite;
      const host = lighting._unshadedParticles;
      assert.deepEqual(stage.children.slice(-3), [display, composite, host], 'right after the unshaded layer');
      for (const { gpu } of [blood, fire]) {
        assert.equal(gpu.unshaded.state.depthTest, true, 'tested against the canvas\'s depth');
        assert.equal(gpu.unshaded.state.depthMask, false);
        assert.equal(gpu.unshaded.state.blendMode, gpu.passes[0].state.blendMode, 'blended as the layer\'s colour draws');
      }

      px._renderZoom = 2;
      px._renderCameraX = 10;
      px._renderCameraY = 20;
      ParticleEmitter.emit({ layer: 'blood', count: 2, x: 100, y: 400, lifespan: 5000, unshaded: true });
      emit('fire');
      drawFrame();
      lighting._renderUnshaded();
      const container = blood.gpu.unshaded.container;
      assert.deepEqual(drawn.filter((d) => d.target === lighting.unshadedRT), [], 'no unshaded sprite: nothing into the target');
      assert.equal(lighting.unshadedShown, false, 'nor its composite');
      assert.equal(host.visible, true);
      assert.deepEqual(host.children, [container], 'the layer with live unshaded particles');
      px._placeWorldCamera(px._entitiesRoot, 2, 10, 20, 0);
      const placed = (o) => [o.x, o.y, o.scale.x, o.scale.y, o.rotation];
      assert.deepEqual(placed(host), placed(px._entitiesRoot), 'with the camera of the entities\' root');
      assert.equal(batch.placeMark === null, pixelDepth, pixelDepth ? 'no mark: the sprites write their depth' : 'the mark');
      if (!pixelDepth) assert.equal(batch.placeMark.host.visible, true, 'on the canvas, for both draws');
      assert.deepEqual([blood.gpu.unshadedAfterLight, fire.gpu.unshadedAfterLight], [true, false]);
      drawnOnce(blood, fire, host, true);

      drawFrame();
      lighting._renderUnshaded();
      assert.deepEqual(host.children, [container], 'the same draw, nothing made a frame');

      // The lighting layer's zIndex moved (syncLayerPresentation moves it and the composite, and sorts the stage): the
      // particles follow, still after the composite.
      display.zIndex = 6;
      composite.zIndex = 6;
      stage.sortChildren();
      lighting._renderUnshaded();
      stage.sortChildren();
      assert.equal(host.zIndex, 6);
      assert.deepEqual(stage.children.slice(-3), [display, composite, host]);

      // An unshaded sprite: the target holds the sprites' unshaded pass alone, the composite shows, the particles go after.
      const atlas = px.assets.atlas;
      const sprites = new Container();
      batch.unshadedOn = true;
      px.assets.atlas = { unshaded: true };
      batch.unshadedPass = () => sprites;
      lighting._renderUnshaded();
      assert.equal(drawn.at(-1).target, lighting.unshadedRT);
      assert.equal(drawn.at(-1).container, sprites, 'the sprites\' pass, no particle');
      assert.equal(lighting.unshadedShown, true);
      assert.equal(host.visible, true);
      px.assets.atlas = atlas;
      batch.unshadedOn = false;
      delete batch.unshadedPass;

      // The lighting layer hidden: the colour draws keep them, lit.
      Layer._visible[Layer.lighting.id] = 0;
      lighting.renderLightingToTexture();
      assert.equal(host.visible, false);
      assert.deepEqual(host.children, []);
      assert.equal(blood.gpu.unshadedAfterLight, false);
      drawnOnce(blood, fire, host, false);
      Layer._visible[Layer.lighting.id] = 1;

      // The layer hidden, then its unshaded particles gone: nothing after the light.
      lighting._renderUnshaded();
      assert.deepEqual(host.children, [container]);
      Layer._visible[blood.layerId] = 0;
      drawFrame();
      lighting._renderUnshaded();
      assert.equal(host.visible, false);
      assert.equal(blood.gpu.unshadedAfterLight, false);
      Layer._visible[blood.layerId] = 1;
      Time._simNow[0] = 6000;
      Atomics.add(Time._simSeq, 0, 2);
      drawFrame();
      lighting._renderUnshaded();
      assert.equal(host.visible, false, 'past their life');
      assert.equal(blood.gpu.unshadedAfterLight, false);
      Time._simNow[0] = 0;
      Atomics.add(Time._simSeq, 0, 2);
      drawFrame();
      lighting._renderUnshaded();
      assert.deepEqual(host.children, [container]);

      if (webgpu) {
        // Their pipelines are the canvas's: built ahead with the others (pixiWorker _buildPipelinesAhead).
        const built = [];
        px.particleLayers.buildPipelinesAhead((mesh, shader, geometry, surface) => built.push([mesh, surface]), 'canvas', 'light');
        for (const { gpu } of [blood, fire]) {
          const mesh = gpu.rings[0].meshes[gpu.passes.indexOf(gpu.unshaded)];
          assert.ok(built.some(([m, surface]) => m === mesh && surface === 'canvas'), `${gpu.label}: built for the canvas`);
        }
      }

      // Made again with the layers: their draws leave the host with them.
      px.particleLayers.destroyAll();
      assert.equal(container.destroyed, true);
      assert.deepEqual(host.children, []);
      lighting.unshadedRT.destroy(true);
      lighting.lightingRT.destroy(true);
    });
  }
}

/**
 * Whether a pass's vertex shader draws a particle, unshaded or not, of alpha `alpha`, with uTowardsCamera.w at `after`:
 * the conditions its text moves a particle out of clip space under, after its colour is set, evaluated.
 */
function vertexDraws(mesh, unshaded, alpha, after) {
  const program = mesh.shader.glProgram ?? mesh.shader.gpuProgram;
  const text = typeof program.vertex === 'string' ? program.vertex : program.vertex.source;
  const from = text.search(/vColor = vec4(?:<f32>)?\(rgb, alpha \* /);
  const tail = text.slice(from, text.indexOf('\n}\n', from));
  const out = /^ {2}if \((.*)\) (?:gl_Position = vec4\(2\.0, 2\.0, 2\.0, 1\.0\);|\{ out\.position = vec4<f32>\(2\.0, 2\.0, 2\.0, 1\.0\); \})/gm;
  const conditions = [...tail.matchAll(out)].map((m) => m[1].replace(/\b(0x[0-9a-fA-F]+|\d+)u\b/g, '$1').replace(/\b(?:uniforms|out)\./g, ''));
  assert.ok(from > 0 && conditions.every((c) => /^[\w.&|!=<>() ]+$/.test(c)), `${mesh.label}: ${conditions}`);
  // The flags by the names the particle chunk declares (FLAG_UNSHADED).
  const constants = shaderConstants(text);
  const bits = unshaded ? GPU_FLAG.UNSHADED : 0;
  const holds = (c) => new Function('bits', 'uTowardsCamera', 'vColor', ...Object.keys(constants), `return ${c};`);
  return !conditions.some((c) => holds(c)(bits, { w: after }, { a: alpha }, ...Object.values(constants)));
}

/**
 * Every particle of `layers` is drawn once on the canvas side (the colour or places draws, or the unshaded one after the
 * light while `host` shows it), never in both: an unshaded one after the light exactly while `after`.
 */
function drawnOnce(...args) {
  const after = args.pop();
  const host = args.pop();
  for (const { gpu } of args) {
    const { meshes, uniforms } = gpu.rings[0];
    const flag = uniforms.uniforms.uTowardsCamera[3];
    const own = meshes.filter((m, p) => gpu.passes[p] !== gpu.unshaded && gpu.passes[p] !== gpu.light);
    const late = meshes[gpu.passes.indexOf(gpu.unshaded)];
    const shown = host.visible && host.children.includes(gpu.unshaded.container);
    for (const [unshaded, alpha] of [[true, 1], [true, 0.4], [false, 1], [false, 0.4]]) {
      const inOwn = own.some((m) => vertexDraws(m, unshaded, alpha, flag));
      const inLate = shown && vertexDraws(late, unshaded, alpha, flag);
      const label = `${gpu.label}: ${unshaded ? 'unshaded' : 'shaded'} at alpha ${alpha}`;
      assert.equal(Number(inOwn) + Number(inLate), 1, `${label}: drawn once`);
      assert.equal(inLate, unshaded && after && gpu.unshadedAfterLight, `${label}: after the light`);
    }
  }
}

test('without the entities\' y-sort a layer draws at its zIndex and says so once a layer', { concurrency: false }, () => {
  const warnings = [];
  const warn = console.warn;
  console.warn = (text) => warnings.push(text);
  try {
    const { px, blood } = setup(false, false);
    assert.equal(blood.gpu.sorted, false);
    assert.deepEqual(blood.gpu.passes.map((pass) => pass.kind), [GPU_PARTICLE_PASS.COLOUR]);
    assert.equal(px.sortedParticles.layers.length, 0);
    assert.equal(warnings.filter((text) => text.includes('sortWithEntities needs renderer.ySort')).length, 2);
  } finally {
    console.warn = warn;
  }
});

test('where the entities do not sort by y their own particles draw over the sprites, and nothing is said', { concurrency: false }, (t) => {
  const { px, drawFrame } = setup(false, false, 128);
  const warn = t.mock.method(console, 'warn', () => {});
  emit(undefined);
  drawFrame();
  const { gpu } = px.particleLayers.entities;
  assert.deepEqual(gpu.passes.map((pass) => pass.kind), [GPU_PARTICLE_PASS.COLOUR]);
  const [mesh, particles, halos, ...rest] = px._entitiesRoot.children;
  assert.ok(mesh === px.entitiesBatch.mesh && particles === gpu.container && rest.length === 0);
  // N-640: the halos over the particles, as the colour draw's twin, which the colour draw leaves them to.
  assert.equal(halos.label, 'entities-particles-halos');
  assert.equal(gpu.drawnParticles, 4);
  assert.equal(warn.mock.callCount(), 0);
});

test('without the y-sort the halos go over the entities\' own particles, in a twin of the sprites\' draw', { concurrency: false }, () => {
  const { px, drawFrame } = setup(false, false, 128);
  px._lightGlowAdd = false;
  px.lighting.glowsInView = 1;
  const batch = px.entitiesBatch;
  batch.mesh.visible = true;
  drawFrame();
  assert.equal(batch.mesh.tint, HALO_TINT.ALL, 'no particles yet');
  emit(undefined);
  drawFrame();
  const halos = px.particleLayers._halos;
  const twin = halos.twin;
  assert.ok(twin !== null && twin.visible && twin.parent === halos.host);
  assert.equal(twin.shader, batch.mesh.shader);
  assert.equal(twin.geometry, batch.mesh.geometry);
  assert.equal(twin.tint, HALO_TINT.ONLY);
  assert.equal(batch.mesh.tint, HALO_TINT.SKIP);
  px.particleLayers.destroyAll();
  assert.equal(twin.destroyed, true, 'the twin goes with the layers');
  assert.equal(batch.mesh.tint, HALO_TINT.ALL);
  assert.equal(halos.host.destroyed, true);
});

test('a look layer whose particles blend another way draws at its zIndex: places add up only as normal and add do', () => {
  const { px } = setup(false);
  const warn = console.warn;
  let said = '';
  console.warn = (text) => { said = text; };
  try {
    assert.equal(px.sortedParticles.takes(GpuParticles.layerOf('fire'), 'screen'), false);
    assert.match(said, /containerBlend/);
  } finally {
    console.warn = warn;
  }
});
