// N-563: a frame that holds a sprite whose texture repeats is drawn with second programs, which read the atlas at the mip
// level of the place before the repeats come off (repeatPrograms.js); a frame without one with the batch's own programs,
// their text as it always was. Checked on real batches of both backends in every pass that reads the atlas (the colour's, the
// unshaded ones', the face map's and the G-buffer's), and on the programs' wait: none draws before it is compiled. (The
// frames of Pixi's queues: keyedCustomLayersPixi.test.js.)
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TextureSource } from '../../src/vendor/pixi.min.js';
import { InstancedSpriteBatch, AUX_UNSHADED, AUX_UNSHADED_EDGE } from '../../src/render/instancedSpriteBatch.js';
import { mipmapBiasSource } from '../../src/render/mipmapBias.js';
import { RepeatPrograms, repeatReadsGlsl, repeatReadsWgsl } from '../../src/render/repeatPrograms.js';
import { readEngineShader, spriteGlslShaders } from './engineShaderSources.mjs';

// GlProgram.from probes shader precision on a canvas; Node has none, and a context of null is enough.
globalThis.document ??= { createElement: () => ({ getContext: () => null }) };

/** A renderer whose programs compile when the test says (`compiled`), counting what was asked of it. */
function fakeRenderer() {
  const r = { compiled: false, started: [], asked: 0 };
  r.shader = {
    weedLinkAhead: (program) => r.started.push(program),
    weedLinksRunning: () => {
      r.asked++;
      return r.compiled ? 0 : 1;
    },
  };
  r.pipeline = {
    weedTwinPipelines: (program, twin) => {
      r.asked++;
      if (!r.started.includes(twin)) r.started.push(twin);
      return r.compiled;
    },
  };
  return r;
}

function makeBatch({ useWebGpu, programs, pixelDepth = false, floorMark = false, stencilMark = false, gbuf = false }) {
  const biased = (source) => mipmapBiasSource(source, -1);
  const gl = spriteGlslShaders();
  const shaders = useWebGpu
    ? { sprite: biased(readEngineShader('instancedSprite.wgsl')) }
    : { ...gl, spriteFrag: biased(gl.spriteFrag), faceFrag: readEngineShader('faceMap.frag.glsl') };
  const records = { maxSize: 16384, make: (bits, width, height, label) => new TextureSource({ width, height, label }), upload() {}, scatter() {} };
  const storage = { maxStorageBytes: 1 << 30, scatter() {} };
  const batch = new InstancedSpriteBatch({
    capacity: 64,
    label: 'n563',
    useWebGpu,
    shaders,
    split: true,
    statics: useWebGpu ? storage : records,
    pixelDepth: pixelDepth ? { maps: new TextureSource({ width: 1, height: 1 }) } : null,
    depthFaces: pixelDepth,
    floorMark,
    stencilMark,
    gbuf,
    repeatPrograms: programs,
  });
  batch.unshadedOn = gbuf;
  return batch;
}

/** Frames that repeat until every second program is asked for (one starts a frame), and one more. */
function drawRepeating(batch) {
  for (let i = 0; i < 16; i++) batch._pointPrograms(REPEATS);
}

/** The fragment text of a shader's program, and what identifies the program. */
const programOf = (shader) => shader.glProgram || shader.gpuProgram;
const fragmentOf = (shader) => (shader.glProgram ? shader.glProgram.fragment : shader.gpuProgram.fragment.source);
/** The atlas reads whose mip level the GPU takes from the coordinate it is given. */
const ownLevelReads = (text) => (text.match(/texture\(uTexture|textureSample(?:Bias)?\(uTexture/g) || []).length;

/** A batch's drawing shaders by name, its passes for the light made ("light": the face map's and the G-buffer's). */
function shadersOf(batch) {
  const maps = new TextureSource({ width: 1, height: 1 });
  if (batch.gbuf) {
    batch.gbufMesh(0.75, 0.75, maps, 1e9);
    batch.unshadedPass(0.75, 0.75, maps);
  }
  batch.faceMesh(0.75, 0.75, maps);
  const out = {};
  for (const name of ['_rowShader', '_edgeRowShader', '_opRowShader', '_vdepthRowShader', '_markRowShader']) {
    if (batch[name] !== null) out[name] = batch[name];
  }
  batch._aux.forEach(({ row }, kind) => {
    if (row !== null) out[`${kind === AUX_UNSHADED || kind === AUX_UNSHADED_EDGE ? 'unshaded' : 'light'} pass ${kind}`] = row;
  });
  return out;
}

const REPEATS = { repeats: new Uint32Array([1]) };
const NONE = { repeats: new Uint32Array([0]) };

const KINDS = [
  { name: 'flat', stencilMark: true },
  { name: 'pixel depth', pixelDepth: true, floorMark: true, gbuf: true },
];

for (const useWebGpu of [false, true]) {
  const backend = useWebGpu ? 'WebGPU' : 'WebGL';
  for (const kind of KINDS) {
    test(`${backend}, ${kind.name}: every pass that draws the colour takes a second program for a frame that repeats, and its own again after`, () => {
      const renderer = fakeRenderer();
      const programs = new RepeatPrograms(renderer, useWebGpu);
      const batch = makeBatch({ useWebGpu, programs, ...kind });
      const shaders = shadersOf(batch);
      const own = Object.fromEntries(Object.entries(shaders).map(([name, s]) => [name, programOf(s)]));
      assert.ok(Object.keys(own).length >= (kind.pixelDepth ? 7 : 3), `the passes are made: ${Object.keys(own)}`);

      batch._pointPrograms(NONE);
      assert.equal(renderer.started.length, 0, 'a batch with no repeated texture makes no second program');
      for (const [name, s] of Object.entries(shaders)) assert.equal(programOf(s), own[name], name);

      for (let i = 0, last = 0; i < 4; i++) {
        batch._pointPrograms(REPEATS);
        assert.ok(renderer.started.length - last <= 1, 'a frame starts one compile at most');
        last = renderer.started.length;
      }
      drawRepeating(batch);
      const started = renderer.started.length;
      assert.ok(started > 0, 'the second programs start compiling');
      drawRepeating(batch);
      assert.equal(renderer.started.length, started, 'each once');
      for (const [name, s] of Object.entries(shaders)) assert.equal(programOf(s), own[name], `${name}: not before it is compiled`);

      renderer.compiled = true;
      batch._pointPrograms(REPEATS);
      for (const [name, s] of Object.entries(shaders)) {
        if (ownLevelReads(useWebGpu ? own[name].fragment.source : own[name].fragment) === 0) {
          assert.equal(programOf(s), own[name], `${name}: reads no atlas`);
          continue;
        }
        assert.notEqual(programOf(s), own[name], `${name}: on its second program`);
        assert.equal(ownLevelReads(fragmentOf(s)), 1, `${name}: the one read left to the GPU's level is weedRead's, of the sprites that repeat nothing`);
        assert.match(fragmentOf(s), /weedRead\((?:in\.vAtlasUV, in\.vRepeat, in\.vPlace, )?-?[\d.]+\)/, name);
        if (useWebGpu) assert.deepEqual(programOf(s).gpuLayout, own[name].gpuLayout, `${name}: the same bindings`);
      }
      const asked = renderer.asked;
      batch._pointPrograms(REPEATS);
      assert.equal(renderer.asked, asked, 'nothing is asked once they draw');

      batch._pointPrograms(NONE);
      for (const [name, s] of Object.entries(shaders)) assert.equal(programOf(s), own[name], `${name}: its own again`);
    });
  }
}

for (const useWebGpu of [false, true]) {
  test(`${useWebGpu ? 'WebGPU' : 'WebGL'}: the depth programs made again and again leave no more second programs behind`, () => {
    const renderer = fakeRenderer();
    renderer.compiled = true;
    const programs = new RepeatPrograms(renderer, useWebGpu);
    const batch = makeBatch({ useWebGpu, programs, pixelDepth: true });
    const cycle = () => {
      for (const faces of [false, true]) {
        batch.setDepthFaces(faces);
        drawRepeating(batch);
        assert.match(fragmentOf(batch.mesh.shader), /weedRead\(/, 'the programs made now are on their second ones too');
      }
    };
    cycle();
    const kept = [renderer.started.length, programs._twins.size, programs._plain.size];
    for (let i = 0; i < 5; i++) cycle();
    assert.deepEqual([renderer.started.length, programs._twins.size, programs._plain.size], kept);
  });
}

// On WebGL ANGLE compiles a program of two targets (the G-buffer's) again at its first draw, 0.2 to 0.3 s with nothing
// drawn: its twin links at load with it, and draws once before it the first time it draws, so a repeated texture that
// shows later finds both compiled.
test('WebGL: the G-buffer\'s twins link at load and draw once with each program\'s first draw, then never again', () => {
  const renderer = fakeRenderer();
  const programs = new RepeatPrograms(renderer, false);
  const batch = makeBatch({ useWebGpu: false, programs, pixelDepth: true, gbuf: true });
  const maps = new TextureSource({ width: 1, height: 1 });
  const pass = batch.gbufMesh(0.75, 0.75, maps, 1e9);
  const own = pass.children.length > 0 ? pass.children.map((m) => m.shader.glProgram) : [pass.shader.glProgram];
  batch.prepareGbufTwins();
  const twins = own.map((program) => programs._twins.get(program)?.twin);
  assert.ok(twins.every((twin) => twin && renderer.started.includes(twin)), 'each twin\'s link started at load');

  batch.mesh.geometry.instanceCount = 0;
  assert.equal(batch.warmGbufTwins(pass), false, 'a frame with nothing to draw draws nothing (ANGLE skips it)');
  batch.mesh.geometry.instanceCount = 3;
  assert.equal(batch.warmGbufTwins(pass), true, 'the first frame that draws');
  const drawn = pass.children.length > 0 ? pass.children.map((m) => m.shader.glProgram) : [pass.shader.glProgram];
  assert.deepEqual(drawn, twins, 'the twins for that one draw');
  batch.unwarmGbufTwins();
  const back = pass.children.length > 0 ? pass.children.map((m) => m.shader.glProgram) : [pass.shader.glProgram];
  assert.deepEqual(back, own, 'the programs back for the frame\'s own draw');
  assert.equal(batch.warmGbufTwins(pass), false, 'never again');

  const gpu = makeBatch({ useWebGpu: true, programs: new RepeatPrograms(fakeRenderer(), true), pixelDepth: true, gbuf: true });
  const gpuPass = gpu.gbufMesh(0.75, 0.75, maps, 1e9);
  gpu.mesh.geometry.instanceCount = 3;
  assert.equal(gpu.warmGbufTwins(gpuPass), false, 'WebGPU builds its pipelines without a stop: nothing to warm');
});

test('the second program keeps the mip bias of each read, and its text is the first one\'s but for the reads', () => {
  const glsl = mipmapBiasSource(readEngineShader('instancedSprite.frag.glsl'), -1);
  const second = repeatReadsGlsl(glsl);
  assert.match(second, /vec4 t = weedRead\(-1\.000\);/);
  assert.equal(second.slice(second.indexOf('void main')).replace('weedRead(-1.000)', 'texture(uTexture, weedAt(), -1.000)'),
    glsl.slice(glsl.indexOf('void main')));
  const wgsl = mipmapBiasSource(readEngineShader('instancedSprite.wgsl'), -1);
  assert.equal((repeatReadsWgsl(wgsl).match(/let t = weedRead\(in\.vAtlasUV, in\.vRepeat, in\.vPlace, -1\.000\);/g) || []).length, 2);
  assert.equal(repeatReadsGlsl('void main() { finalColor = vec4(1.0); }'), null);
});
