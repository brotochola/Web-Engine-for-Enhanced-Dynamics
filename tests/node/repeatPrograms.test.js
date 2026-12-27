// N-563: a frame that holds a sprite whose texture repeats is drawn with second programs, which read the atlas at the mip
// level of the place before the repeats come off (repeatPrograms.js); a frame without one with the batch's own programs,
// their text as it always was. Checked on real batches of both backends in every pass that reads the atlas (the colour's, the
// unshaded ones', the face map's and the G-buffer's), and on the programs' wait: none draws before it is compiled. (The
// frames of Pixi's queues: keyedCustomLayersPixi.test.js.)
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { GlProgram, TextureSource } from '../../src/vendor/pixi.min.js';
import { AUX_GBUF_WHOLE, InstancedSpriteBatch, SPLIT_SHARED_FLOATS } from '../../src/render/instancedSpriteBatch.js';
import { applyMipmapBias, mipmapBiasSource } from '../../src/render/mipmapBias.js';
import { applyPixelSnap } from '../../src/render/pixelSnap.js';
import { bindGpuPack } from '../../src/render/gpuPackClient.js';
import { gpuIndexedStaticRows } from '../../src/render/gpuQueueLayout.js';
import { sunMapWgsl } from '../../src/render/sunShadowMap.js';
import { lampMapWgsl } from '../../src/render/lampShadowMap.js';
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

/** A keyed batch's options (the opaque pass draws keyed frames only): its regions on a shared memory, and the pack's kernel. */
async function keyedOptions(capacity) {
  const memory = new WebAssembly.Memory({ initial: 128, maximum: 8192, shared: true });
  let top = 64;
  const alloc = (Ctor, n) => {
    top = (top + 63) & ~63;
    const view = new Ctor(memory.buffer, top, n);
    top += n * Ctor.BYTES_PER_ELEMENT;
    return view;
  };
  const keyRows = gpuIndexedStaticRows(64 + capacity);
  const keyed = {
    keyBase: 64,
    keyRows,
    updatesByte: alloc(Uint32Array, capacity * 16).byteOffset,
    heldByte: alloc(Uint32Array, keyRows * 12).byteOffset,
    marksByte: alloc(Uint32Array, (capacity + 31) >>> 5).byteOffset,
    markRows: capacity,
    headerByte: alloc(Uint32Array, 16).byteOffset,
    shadowByte: -1,
    texUpdatesByte: alloc(Uint32Array, capacity * 2).byteOffset,
  };
  const data = alloc(Float32Array, capacity * SPLIT_SHARED_FLOATS);
  const tableByte = alloc(Uint32Array, 32 * 4).byteOffset;
  const indexByte = alloc(Uint32Array, capacity).byteOffset;
  const resultsByte = alloc(Uint32Array, 40).byteOffset;
  const gpuPack = await bindGpuPack(memory, { tableByte, tableSlots: 4, indexByte, indexCap: capacity, resultsByte });
  return { keyed, data, gpuPack };
}

/**
 * A batch as the renderer makes it: its sources with a nearest atlas's pixel snap (`snap`) and the mip bias (`bias`,
 * renderer.mipmapBias: 0 leaves the reads as they are), as pixiWorker applies them; `keyed`, keyedOptions's, with the
 * opaque pass.
 */
function makeBatch({
  useWebGpu, programs, pixelDepth = false, plainEdge = false, depthFaces = pixelDepth, heightFrames = true, floorMark = false,
  stencilMark = false, gbuf = false, floorCover = false, premultiplyAlpha = true, bias = -1, snap = false, keyed = null,
}) {
  const shaders = useWebGpu
    ? { sprite: readEngineShader('instancedSprite.wgsl') }
    : { ...spriteGlslShaders(), faceFrag: readEngineShader('faceMap.frag.glsl') };
  if (snap) applyPixelSnap(shaders, useWebGpu);
  applyMipmapBias(shaders, bias);
  const records = { maxSize: 16384, make: (bits, width, height, label) => new TextureSource({ width, height, label }), upload() {}, scatter() {} };
  const storage = { maxStorageBytes: 1 << 30, scatter() {}, writeBlocks() {} };
  const batch = new InstancedSpriteBatch({
    capacity: 64,
    label: 'n563',
    useWebGpu,
    shaders,
    split: true,
    premultiplyAlpha,
    statics: useWebGpu ? storage : records,
    pixelDepth: pixelDepth ? { maps: new TextureSource({ width: 1, height: 1 }), plainEdge } : null,
    depthFaces,
    heightFrames,
    floorMark,
    stencilMark,
    gbuf,
    ...keyed,
    opaquePass: keyed === null ? null : useWebGpu ? { maxStorageBytes: 1 << 30 } : records,
    repeatPrograms: programs,
  });
  batch.unshadedOn = gbuf;
  batch.floorCoverOn = floorCover;
  return batch;
}

/** Frames that repeat until every second program is asked for (one starts a frame), and one more. */
function drawRepeating(batch) {
  for (let i = 0; i < 16; i++) batch._pointPrograms(REPEATS);
}

/** The fragment text of a shader's program, and what identifies the program. */
const programOf = (shader) => shader.glProgram || shader.gpuProgram;
const fragmentOf = (shader) => (shader.glProgram ? shader.glProgram.fragment : shader.gpuProgram.fragment.source);
/** The atlas reads whose mip level the GPU takes from the coordinate it is given, however they are written. */
const ownLevelReads = (text) => (text.match(/\btexture(?:Proj)?(?:Offset)?\s*\(\s*uTexture\b|\btextureSample(?:Bias)?\s*\(\s*uTexture\b/g) || []).length;

/**
 * A batch's drawing shaders by name, its passes for the light and the unshaded ones made (by their meshes' labels: the face
 * map, the G-buffer's three programs, the unshaded pass, its mask and its edge).
 */
function shadersOf(batch) {
  const maps = new TextureSource({ width: 1, height: 1 });
  if (batch.gbuf) {
    batch.gbufMesh(0.75, 0.75, maps, 1e9);
    // E-378: with pixel depth, the G-buffer's one program too, which a frame of few texels an instance draws with.
    batch.mesh.geometry.instanceCount = 1;
    batch.gbufMesh(0.75, 0.75, maps, 1);
    batch.mesh.geometry.instanceCount = 0;
    batch.unshadedPass(0.75, 0.75, maps);
  }
  batch.faceMesh(0.75, 0.75, maps);
  const out = {};
  for (const name of ['_rowShader', '_edgeRowShader', '_vdepthRowShader', '_markRowShader']) {
    if (batch[name] !== null) out[name] = batch[name];
  }
  if (batch.opaque.rowShader !== null) out['opaque.rowShader'] = batch.opaque.rowShader;
  for (const { row, meshes } of batch._aux) {
    if (row !== null) out[meshes[0].label] = row;
  }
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
        // N-699: kept pin: the twin's read is weedRead's, its bias a number: which mip level a read takes comes from the
        // pixel's neighbours (dFdx, dpdx), which a CPU run of one pixel does not have, so the program's text is the test.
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
        // N-699: kept pin: on the twin (weedRead's level comes from the pixel's neighbours: no CPU run sees it).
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
  batch.makeGbufPrograms(0.75, 0.75, maps, 1e9);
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

// N-739: Hold the Barn's first frame waited 0.7 s for this program and its twin.
test('WebGL: the G-buffer\'s program for a crowd links at load with its twin, where the batch has rows enough for a crowd', () => {
  const maps = new TextureSource({ width: 1, height: 1 });
  const load = (targetTexels) => {
    const renderer = fakeRenderer();
    const programs = new RepeatPrograms(renderer, false);
    const batch = makeBatch({ useWebGpu: false, programs, pixelDepth: true, gbuf: true });
    batch.makeGbufPrograms(0.75, 0.75, maps, targetTexels(batch.capacity));
    return { batch, renderer, crowd: batch._aux[AUX_GBUF_WHOLE].row };
  };
  const few = load((rows) => rows * 15);
  assert.ok(few.crowd, 'made at load');
  assert.equal(few.renderer.started.length, 3, 'the three programs\' twins start their links with them');
  few.batch.mesh.geometry.instanceCount = few.batch.capacity;
  const drawn = few.batch.gbufMesh(0.75, 0.75, maps, few.batch.capacity * 15);
  assert.equal(drawn.shader, few.crowd, 'a crowd\'s first frame draws with it');
  const many = load((rows) => rows * 768);
  assert.equal(many.crowd, null, 'a batch whose every row leaves 768 texels each never draws with it');
  assert.equal(many.renderer.started.length, 2);
});

test('the second program keeps the mip bias of each read, and its text is the first one\'s but for the reads', () => {
  const glsl = mipmapBiasSource(readEngineShader('instancedSprite.frag.glsl'), -1);
  const second = repeatReadsGlsl(glsl);
  // N-699: kept pin: the rewrite is of the text (a read's level from its neighbours is GPU-only): its line and the rest equal.
  assert.match(second, /vec4 t = weedRead\(-1\.000\);/);
  assert.equal(second.slice(second.indexOf('void main')).replace('weedRead(-1.000)', 'texture(uTexture, weedAt(), -1.000)'),
    glsl.slice(glsl.indexOf('void main')));
  const wgsl = mipmapBiasSource(readEngineShader('instancedSprite.wgsl'), -1);
  assert.equal((repeatReadsWgsl(wgsl).match(/let t = weedRead\(in\.vAtlasUV, in\.vRepeat, in\.vPlace, -1\.000\);/g) || []).length, 2);
  assert.equal(repeatReadsGlsl('void main() { finalColor = vec4(1.0); }'), null);
});

// N-663: the twin is a rewrite of the pass's text (GLSL_READ, WGSL_READ), and a read the rewrite did not know gave null,
// the answer for a pass that reads no atlas: that pass drew every frame with its first program and the line at each
// repeat's edge (N-563) came back with no error. Such a read throws now, naming the pass and the read; null is left for a
// pass with no read whose level the GPU takes.

const GLSL_PLAIN = mipmapBiasSource(readEngineShader('instancedSprite.frag.glsl'), -1);
const WGSL_PLAIN = mipmapBiasSource(readEngineShader('instancedSprite.wgsl'), -1);
const GLSL_LINE = 'vec4 t = texture(uTexture, weedAt(), -1.000);';
const WGSL_LINE = 'let t = textureSampleBias(uTexture, uSampler, weedUv(in.vAtlasUV, in.vRepeat, in.vPlace), weedPage(in.vRepeat), -1.000);';

/** `text` with its first `from` (which it must hold) made `to`. */
function written(text, from, to) {
  // N-699: kept pin: the premise that the engine's text has the read this test rewrites.
  assert.ok(text.includes(from), `the engine's shader reads ${from}`);
  return text.replace(from, () => to);
}

/** The error of a read the rewrite does not know: the pass, the pattern to teach, the read's line. */
const missOf = (pass, pattern, line) => (err) =>
  err.message.startsWith(`WeedJS: ${pass}: `) && err.message.includes(pattern) && err.message.endsWith(line);

test('a read the rewrite does not know throws, naming the pass and the read, where it gave no twin', () => {
  const glsl = {
    spaces: 'vec4 t = texture( uTexture, weedAt(), -1.000 );',
    'a variable': 'vec3 at = weedAt();\n  vec4 t = texture(uTexture, at, -1.000);',
    'a bias of another form': 'vec4 t = texture(uTexture, weedAt(), uBias);',
    'an offset read': 'vec4 t = textureOffset(uTexture, weedAt(), ivec2(0), -1.000);',
  };
  for (const [how, read] of Object.entries(glsl)) {
    const line = read.split('\n').pop().trim();
    assert.throws(() => repeatReadsGlsl(written(GLSL_PLAIN, GLSL_LINE, read), 'n663'), missOf('n663', 'GLSL_READ', line), how);
  }
  // The module's first entry's read changed: the other one rewritten and this one left is a miss too.
  const wgsl = {
    spaces: 'let t = textureSampleBias( uTexture, uSampler, weedUv(in.vAtlasUV, in.vRepeat, in.vPlace), weedPage(in.vRepeat), -1.000);',
    'a variable': 'let at = weedUv(in.vAtlasUV, in.vRepeat, in.vPlace);\n  let t = textureSampleBias(uTexture, uSampler, at, weedPage(in.vRepeat), -1.000);',
    'a bias of another form': 'let t = textureSampleBias(uTexture, uSampler, weedUv(in.vAtlasUV, in.vRepeat, in.vPlace), weedPage(in.vRepeat), uniforms.uBias);',
  };
  for (const [how, read] of Object.entries(wgsl)) {
    const line = read.split('\n').pop().trim();
    assert.throws(() => repeatReadsWgsl(written(WGSL_PLAIN, WGSL_LINE, read), 'n663'), missOf('n663', 'WGSL_READ', line), how);
  }
});

test('a miss throws as its twin is made: on WebGL at load for the programs prepared then, else in the first frame that repeats', () => {
  const glRead = 'vec4 t = texture(uTexture, weedAt(), uBias);';
  const fragment = written(GLSL_PLAIN, GLSL_LINE, glRead);
  const vertex = readEngineShader('instancedSprite.vert.glsl');
  // A WebGL program's name is the one GlProgram.from writes in its text.
  const glShader = () => ({ glProgram: GlProgram.from({ vertex, fragment, name: 'n663-pass' }) });
  assert.throws(() => new RepeatPrograms(fakeRenderer(), false).prepare([glShader()]), missOf('n663-pass-fragment', 'GLSL_READ', glRead));
  assert.throws(() => new RepeatPrograms(fakeRenderer(), false).point([glShader()], true), missOf('n663-pass-fragment', 'GLSL_READ', glRead));

  const gpuRead = 'let t = textureSampleBias(uTexture, uSampler, weedUv(in.vAtlasUV, in.vRepeat, in.vPlace), weedPage(in.vRepeat), uniforms.uBias);';
  const source = written(WGSL_PLAIN, WGSL_LINE, gpuRead);
  const gpuShader = {
    gpuProgram: { vertex: { source, entryPoint: 'mainVert' }, fragment: { source, entryPoint: 'mainFrag' }, layout: [], gpuLayout: [], name: 'n663-pass' },
  };
  const gpu = new RepeatPrograms(fakeRenderer(), true);
  gpu.prepare([gpuShader]);
  gpu.point([gpuShader], false);
  assert.throws(() => gpu.point([gpuShader], true), missOf('n663-pass', 'WGSL_READ', gpuRead), 'WebGPU makes its twins in the frames that repeat');
});

test('a pass with no read whose level the GPU takes has no twin (null); reads at a level of their own are left as they are', () => {
  assert.equal(repeatReadsGlsl('void main() { finalColor = vec4(1.0); }'), null);
  assert.equal(repeatReadsWgsl('@fragment\nfn mainFrag() -> @location(0) vec4<f32> {\n  return vec4<f32>(1.0);\n}\n'), null);
  // The sun's map reads its cards' cover at level 0: no line at a repeat to take off.
  const sun = readEngineShader('sunShadowMap.frag.glsl');
  // N-699: kept pin: the premise, a read at an explicit level in the text the rewrite leaves.
  assert.match(sun, /textureLod\(uTexture/);
  assert.equal(repeatReadsGlsl(sun), null);
  assert.equal(repeatReadsWgsl('fn f(uv: vec2<f32>, p: vec2<i32>) -> vec4<f32> {\n  let size = textureDimensions(uTexture, 0);\n'
    + '  return textureSampleLevel(uTexture, uSampler, uv, 0, 0.0) + textureLoad(uTexture, p, 0, 0)\n'
    + '    + textureSampleGrad(uTexture, uSampler, uv, 0, vec2<f32>(0.0), vec2<f32>(0.0));\n}\n'), null);
  // The shadow maps' modules (the gpuPass bench rewrites every pass's): the sprite entry's read rewritten, the cards' reads
  // at level 0 and by texel left.
  const shadow = readEngineShader('instancedSpriteShadow.wgsl');
  for (const module of [sunMapWgsl(shadow), lampMapWgsl(shadow)]) {
    // N-699: kept pin: the premise, reads at an explicit level or by texel in the text the rewrite leaves.
    assert.match(module, /textureSampleLevel\(uTexture|textureLoad\(uTexture/);
    assert.equal(ownLevelReads(repeatReadsWgsl(module)), 1, 'weedRead\'s read alone');
  }
});

// Every pass the engine builds over the sprites, in the batches it makes, with the mip bias (-1, the default) and without
// it (renderer.mipmapBias 0): each that reads the atlas at the GPU's level has its twin, with no such read of its own left.
const ENGINE_BATCHES = [
  { name: 'flat, stencil mark', stencilMark: true },
  { name: 'additive (the glows)', premultiplyAlpha: false },
  { name: 'nearest atlas (pixel snap)', snap: true },
  { name: 'keyed, opaque pass', keyed: true },
  { name: 'pixel depth, faces, floor mark, G-buffer', pixelDepth: true, floorMark: true, gbuf: true },
  { name: 'pixel depth, plain edges, floor cover', pixelDepth: true, depthFaces: false, plainEdge: true, gbuf: true, floorCover: true },
  { name: 'pixel depth, faces, no frame with heights', pixelDepth: true, heightFrames: false, gbuf: true },
];

for (const useWebGpu of [false, true]) {
  test(`${useWebGpu ? 'WebGPU' : 'WebGL'}: every sprite pass the engine builds that reads the atlas gets its twin, none of its own reads left`, async () => {
    const plain = new Set();
    for (const bias of [-1, 0]) {
      for (const { name: kind, keyed, ...options } of ENGINE_BATCHES) {
        const renderer = fakeRenderer();
        renderer.compiled = true;
        const programs = new RepeatPrograms(renderer, useWebGpu);
        const batch = makeBatch({ useWebGpu, programs, bias, ...options, keyed: keyed ? await keyedOptions(64) : null });
        if (keyed) assert.ok(batch.opaque.on, `${kind}: the opaque pass is made`);
        const shaders = shadersOf(batch);
        const own = Object.fromEntries(Object.entries(shaders).map(([pass, s]) => [pass, fragmentOf(s)]));
        drawRepeating(batch);
        for (const [pass, s] of Object.entries(shaders)) {
          const where = `${kind}, bias ${bias}: ${pass}`;
          if (ownLevelReads(own[pass]) === 0) {
            assert.equal(fragmentOf(s), own[pass], `${where}: reads no atlas, no twin`);
            plain.add(pass);
            continue;
          }
          // N-699: kept pin: on its twin (weedRead's level comes from the pixel's neighbours: no CPU run sees it).
          assert.match(fragmentOf(s), /weedRead\(/, `${where}: on its twin`);
          assert.equal(ownLevelReads(fragmentOf(s)), 1, `${where}: weedRead's read alone left to the GPU's level`);
        }
      }
    }
    assert.deepEqual([...plain], useWebGpu ? [] : ['n563-unshadedMask'], 'the one pass that reads no atlas: WebGL\'s unshaded mask');
  });
}
