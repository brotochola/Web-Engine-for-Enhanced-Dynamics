// DX-POSTFUSE: pointwise SCREEN passes generated into one fragment (src/render/pointwisePass.js). N-699: the fused programs
// run on the CPU (tests/helpers/wgslRun.mjs; the GLSL through glslAsWgsl.mjs, its main too) against the passes worked out
// here; the picture on a GPU is tests/bench/screenIdentityCheck.mjs's.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Layer } from '../../src/core/layer.js';
import { fusePointwise, pointwiseProblem } from '../../src/render/pointwisePass.js';
import { assertLoadedShadersCompatible } from '../../src/render/rendererBackend.js';
import { buildLookPrelude } from '../../src/render/webgpu/wgslPrelude.js';
import { LAYER_KIND } from '../../src/util/configDefaults.js';

import { loadWorker, quietly } from '../bench/workerHarness.mjs';
import { glslAsWgsl, glslFunction } from '../helpers/glslAsWgsl.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { wgslCall } from '../helpers/spriteRun.mjs';
import { runWgsl, wgslEntries, wgslTexture } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const ENGINE = [{ name: 'uTime', type: 'f32' }, { name: 'uCanvasSize', type: 'vec2<f32>' }];
const GLSL_A = `precision mediump float;
varying vec2 vTextureCoord;
uniform float uAmount;
uniform float uTime;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float luma(vec3 c) { return dot(c, LUMA); }
vec4 weedPass(vec4 color, vec2 uv) {
  float l = luma(color.rgb) * uTime; // LUMA and luma in a comment stay as they are read
  return vec4(mix(vec3(l), color.rgb, uAmount), color.a);
}
`;
const GLSL_B = `precision mediump float;
uniform float uAmount;
uniform vec2 uCanvasSize;
const vec3 LUMA = vec3(1.0, 0.0, 0.0);
vec4 weedPass(vec4 color, vec2 uv) { return vec4(color.rgb * (1.0 - uAmount) * LUMA, color.a + uCanvasSize.x * 0.0); }
`;
const WGSL_A = `const LUMA = vec3<f32>(0.2126, 0.7152, 0.0722);
fn luma(c: vec3<f32>) -> f32 { return dot(c, LUMA); }
fn weedPass(color: vec4<f32>, uv: vec2<f32>) -> vec4<f32> {
  let u = customUniforms;
  return vec4<f32>(mix(vec3<f32>(luma(color.rgb)), color.rgb, u.uAmount + customUniforms.uAmountExtra), color.a);
}
`;
const WGSL_B = `fn weedPass(color: vec4f, uv: vec2f) -> vec4f { return vec4f(color.rgb * (1.0 - customUniforms.uAmount), color.a); }
`;

const member = (source, uniforms, layerName = 'grade') => ({ source, layerName, uniforms, uniformTypes: Object.fromEntries(uniforms.map((u) => [u, 'f32'])) });

// The passes above worked out here: A's grey (its luma times uTime in GLSL) mixed back by its amount, B's red times
// 1 - its amount; the fused draw runs the shown ones in order, each clamped to [0, 1].
const LUMA_A = [0.2126, 0.7152, 0.0722];
const mix = (a, b, t) => a * (1 - t) + b * t;
const passA = (c, amount, time) => {
  const l = (c[0] * LUMA_A[0] + c[1] * LUMA_A[1] + c[2] * LUMA_A[2]) * time;
  return [mix(l, c[0], amount), mix(l, c[1], amount), mix(l, c[2], amount), c[3]];
};
const passB = (c, amount, red) => [c[0] * (1 - amount), red ? 0 : c[1] * (1 - amount), red ? 0 : c[2] * (1 - amount), c[3]];
const clamp01 = (c) => c.map((v) => Math.min(Math.max(v, 0), 1));
const FRAME = [0.8, 0.4, 0.2, 0.9];
/** The switches, each pair: both, the first, the second, none. */
const SWITCHES = [[1, 1], [1, 0], [0, 1], [0, 0]];
const near = (got, want, what) => want.forEach((v, i) => assert.ok(Math.abs(got[i] - v) < 1e-5, `${what}: ${got} against ${want}`));

/**
 * The fused GLSL's main run on the CPU: texture2D gives `FRAME` and counts its reads (weedReads), gl_FragColor is a
 * private the test reads; the uniforms are set before the call.
 */
function glslFused(source) {
  const decl = glslDeclarations(source);
  const globals = Object.keys(decl.uniform).filter((n) => decl.uniform[n] !== 'sampler2D');
  const consts = Object.keys(decl.const);
  const functions = ['luma_0', 'weedPass_0', 'weedPass_1', 'main'].filter((n) => glslFunction(source.replace(/\/\/[^\n]*/g, ''), n));
  return glslAsWgsl(source, {
    functions, globals, consts, returns: { texture2D: 'vec4' },
    given: 'var<private> vTextureCoord: vec2<f32>;\nvar<private> gl_FragColor: vec4<f32>;\nvar<private> weedReads: f32;\nvar<private> uTexture: f32;\n' +
      `fn texture2D(t: f32, uv: vec2<f32>) -> vec4<f32> {\n  weedReads += 1.0;\n  return vec4<f32>(${FRAME.join(', ')});\n}`,
  });
}

test('what a source must have, and what it may not name', () => {
  assert.equal(pointwiseProblem(GLSL_A, false), null);
  assert.equal(pointwiseProblem(WGSL_A, true), null);
  assert.equal(pointwiseProblem(WGSL_B, true), null);
  assert.match(pointwiseProblem('void main() {}', false), /no vec4 weedPass\(vec4 color, vec2 uv\)/);
  assert.match(pointwiseProblem('fn other() {}', true), /no fn weedPass/);
  assert.match(pointwiseProblem(GLSL_A + 'void main() { gl_FragColor = vec4(1.0); }', false), /entry point of its own/);
  assert.match(pointwiseProblem(WGSL_A + '@fragment fn mainFrag() {}', true), /entry point of its own/);
  for (const name of ['uTexture', 'uScene', 'uSource', 'uGbufIds', 'gl_FragCoord']) {
    assert.match(pointwiseProblem(GLSL_A.replace('return vec4(mix', `float q = ${name}.x; return vec4(mix`), false), new RegExp(`names ${name}`));
  }
  assert.equal(pointwiseProblem('// weedPass reads uTexture here\n' + GLSL_A, false), null, 'a comment reads nothing');
});

test('two layers that use the same names are told apart; the engine\'s uniforms are declared once', () => {
  const f = fusePointwise([member(GLSL_A, ['uAmount']), member(GLSL_B, ['uAmount'], 'vignette')], false, ENGINE);
  const decl = glslDeclarations(f.source);
  assert.deepEqual(decl.uniform, { uTexture: 'sampler2D', uWeedOn_0: 'float', uWeedOn_1: 'float', uTime: 'float', uCanvasSize: 'vec2', uAmount_0: 'float', uAmount_1: 'float' });
  assert.deepEqual(Object.keys(decl.const), ['LUMA_0', 'LUMA_1']);
  assert.deepEqual(decl.functions, { luma_0: 'float', weedPass_0: 'vec4', weedPass_1: 'vec4', main: 'void' });
  // N-699: kept pin: a GLSL declaration twice is a compile error, which no CPU run sees.
  assert.equal(f.source.match(/uniform float uTime;/g).length, 1, 'shared and once');
  // N-699: kept pin: as above.
  assert.equal(f.source.match(/varying vec2 vTextureCoord;/g).length, 1);
  // N-699: kept pin: one precision, the highest (a WebGL 1 header line, no declaration).
  assert.equal(f.source.match(/precision (highp|mediump|lowp) float;/g).join(), 'precision highp float;');
  assert.deepEqual(f.on, ['uWeedOn_0', 'uWeedOn_1']);
  assert.deepEqual(f.uniforms, [{ name: 'uAmount_0', member: 0, uniform: 'uAmount' }, { name: 'uAmount_1', member: 1, uniform: 'uAmount' }]);
});

test('the fused GLSL reads the frame once and runs the passes in order, each behind its own switch, in [0, 1] between them', () => {
  const f = fusePointwise([member(GLSL_A, ['uAmount']), member(GLSL_B, ['uAmount'], 'vignette')], false, ENGINE);
  const glsl = glslFused(f.source);
  for (const [on0, on1] of SWITCHES) {
    // uTime 3: A's grey goes past 1, which the clamp takes back before B reads it.
    const args = { a0: 0.25, a1: 0.5, time: 3, size: [800, 600] };
    const prelude = `uAmount_0 = a0; uAmount_1 = a1; uTime = time; uCanvasSize = size; uWeedOn_0 = ${on0}.0; uWeedOn_1 = ${on1}.0; main();`;
    let want = FRAME;
    if (on0) want = clamp01(passA(want, 0.25, 3));
    if (on1) want = clamp01(passB(want, 0.5, true));
    near(wgslCall(glsl, 'gl_FragColor', args, { prelude }), want, `switches ${on0}, ${on1}`);
    assert.equal(wgslCall(glsl, 'weedReads', args, { prelude, returns: 'f32' }), 1, 'the frame read once');
  }
});

test('the fused WGSL: suffixed names and uniforms, an alias of customUniforms, no prefix confusion, entry point added', () => {
  const f = fusePointwise([member(WGSL_A, ['uAmount', 'uAmountExtra']), member(WGSL_B, ['uAmount'], 'vignette')], true, ENGINE);
  // The renderer's look prelude over the fused uniforms (screenLayers.js _fuse): its struct has the suffixed names only,
  // so a pass that read another name would not run.
  const names = ['uTime', 'uCanvasSize', 'uWeedOn_0', 'uWeedOn_1', 'uAmount_0', 'uAmountExtra_0', 'uAmount_1'];
  const map = Object.fromEntries(names.map((n, i) => [n, { offset: i, size: n === 'uCanvasSize' ? 2 : 1 }]));
  const wgsl = buildLookPrelude(map, { uCanvasSize: 'vec2<f32>' }) + f.source;
  assert.deepEqual(wgslEntries(wgsl).fragment, ['mainFrag']);
  for (const [on0, on1] of SWITCHES) {
    // Amounts 1.5 + 0.5: A mixes past the colour (2c - grey), out of [0, 1], which the clamp takes back before B reads it.
    const customUniforms = { uTime: 3, uCanvasSize: [800, 600], uWeedOn_0: on0, uWeedOn_1: on1, uAmount_0: 1.5, uAmountExtra_0: 0.5, uAmount_1: 0.5 };
    let want = FRAME;
    if (on0) want = clamp01(passA(want, 2, 1));
    if (on1) want = clamp01(passB(want, 0.5, false));
    const out = runWgsl(wgsl, 'mainFrag', { position: [0.5, 0.5, 0, 1], vTextureCoord: [0.5, 0.5] }, { customUniforms, uTexture: wgslTexture(1, 1, new Float32Array(FRAME)) }).out;
    near(out, want, `switches ${on0}, ${on1}`);
  }
  // N-699: kept pin: one read of the frame (a second read gives the same texel: no run sees it).
  assert.equal(f.source.match(/textureSample\(/g).length, 1);
});

test('a bad source is refused by name', () => {
  assert.throws(() => fusePointwise([member('void main() {}', [])], false, ENGINE), {
    message: 'WeedJS: layer "grade" is pointwise and it has no vec4 weedPass(vec4 color, vec2 uv).',
  });
});

test('one pass alone is generated the same way', () => {
  const f = fusePointwise([member(GLSL_B, ['uAmount'])], false, ENGINE);
  assert.equal(f.on.length, 1);
  const prelude = 'uAmount_0 = 0.5; uWeedOn_0 = 1.0; main();';
  near(wgslCall(glslFused(f.source), 'gl_FragColor', {}, { prelude }), clamp01(passB(FRAME, 0.5, true)), 'its main runs the pass');
});

// --- In the renderer ---

const BUILT_IN = { decals: { zIndex: 1 }, castedShadows: { zIndex: 2 }, entities: { zIndex: 3 }, lighting: { zIndex: 4 } };
const pointwise = (zIndex, extra = {}, shader = {}) => ({
  kind: LAYER_KIND.SCREEN,
  zIndex,
  shader: { fragment: 'grade', pointwise: true, uniforms: { uAmount: { value: 0.5, type: 'f32' } }, ...shader },
  ...extra,
});
const copyLook = (zIndex) => ({ kind: LAYER_KIND.SCREEN, zIndex, shader: { fragment: 'copy' } });
const COPY = 'precision mediump float;\nvarying vec2 vTextureCoord;\nuniform sampler2D uTexture;\nvoid main() { gl_FragColor = texture2D(uTexture, vTextureCoord); }\n';

const load = (layers) => {
  Layer.reset();
  Layer.initializeFromConfig(layers, BUILT_IN);
};

/** A Pixi worker with a stand-in renderer: the shaders it made, what each submit drew. */
async function pixiWith(layers, sources = {}) {
  load(layers);
  for (const name of Object.keys(layers)) Layer._metadata.layers[Layer.get(name).id].shaderFragment = sources[name] ?? GLSL_B;
  const px = await loadWorker('pixiWorker.js', 'pixiRenderer');
  px.config = { physics: {}, renderer: {}, particle: {} };
  px._useWebGpu = false;
  px._engineShaders = { lookVert: readEngineShader('fullscreenLook.vert.glsl') };
  px.canvasWidth = 800;
  px.canvasHeight = 600;
  const made = [];
  px.lookShaders.create = (source, texture, uniformDefs, name, layerName) => {
    const shader = { name, source, resources: { customUniforms: { uniforms: Object.fromEntries(Object.entries(uniformDefs).map(([k, d]) => [k, d.value])) }, uTexture: texture } };
    made.push(shader);
    return shader;
  };
  px.customLayers.list = [];
  px.screenLayers.passes = [];
  px.globalEntityCount = 0;
  px.pixiApp = { stage: { addChild() {}, sortChildren() {} }, renderer: { background: { colorRgba: [0, 0, 0, 1] } } };
  px._releaseTextureBindGroups = () => {};
  px._gpuLive = () => true;
  await quietly(() => px.customLayers.initialize({ config: px.config, layerData: Layer.getSerializableData(), customLayerRenderQueues: {} }));
  const draws = [];
  px._submitRender = (what) => {
    const shader = (what.container ?? what)?.shader ?? null;
    draws.push({ name: shader?.name ?? 'stage', reads: shader?.resources?.uTexture ?? null, into: what.target?.source ?? null });
  };
  return { px, draws, made };
}

test('consecutive pointwise layers are one draw; a look between them, or another resolution, starts another', async () => {
  const a = await pixiWith({ grade: pointwise(90), vignette: pointwise(100) });
  assert.equal(a.px.screenLayers.passes.length, 2, 'two layers');
  assert.deepEqual(a.px.screenLayers.steps.map((s) => s.layerName), ['grade+vignette'], 'one draw');
  assert.equal(a.made.length, 1, 'one shader');
  const b = await pixiWith({ grade: pointwise(80), blur: copyLook(90), vignette: pointwise(100) }, { blur: COPY });
  assert.deepEqual(b.px.screenLayers.steps.map((s) => s.layerName), ['grade', 'blur', 'vignette']);
  const c = await pixiWith({ grade: pointwise(80), vignette: pointwise(90, { resolution: 0.5 }) });
  assert.deepEqual(c.px.screenLayers.steps.map((s) => s.layerName), ['grade', 'vignette']);
});

test('the fused draw: one full-screen draw onto the canvas, reading the frame; hiding a member switches it off', async () => {
  const { px, draws } = await pixiWith({ grade: pointwise(90), vignette: pointwise(100) });
  px.screenLayers.present();
  assert.equal(draws.length, 2, 'the stage, then one draw');
  assert.equal(draws[1].into, null, 'the canvas');
  assert.equal(draws[1].reads, draws[0].into);
  const store = px.screenLayers.steps[0].uniformStore;
  assert.deepEqual([store.uWeedOn_0, store.uWeedOn_1], [1, 1]);
  Layer.get('grade').visible = false;
  px.screenLayers.present();
  assert.deepEqual([store.uWeedOn_0, store.uWeedOn_1], [0, 1]);
  assert.equal(px.screenLayers.shown(), true);
  Layer.get('vignette').visible = false;
  assert.equal(px.screenLayers.present(), false, 'none shown: the present is the stage\'s');
});

test('each member\'s uniforms land in the fused shader under its own name, and one layer\'s does not move the other\'s', async () => {
  const { px } = await pixiWith({ grade: pointwise(90), vignette: pointwise(100) });
  const store = px.screenLayers.steps[0].uniformStore;
  assert.equal(store.uAmount_0, 0.5);
  Layer.get('vignette').setUniform('uAmount', 0.125);
  px.screenLayers.present();
  assert.deepEqual([store.uAmount_0, store.uAmount_1], [0.5, 0.125]);
  Layer.get('grade').setUniform('uAmount', 0.75);
  px.screenLayers.present();
  assert.deepEqual([store.uAmount_0, store.uAmount_1], [0.75, 0.125]);
});

test('the engine\'s uniforms are the fused draw\'s: the canvas size, the texel size of the frame it reads', async () => {
  const { px } = await pixiWith({ grade: pointwise(90), vignette: pointwise(100) });
  px.screenLayers.present();
  const store = px.screenLayers.steps[0].uniformStore;
  assert.deepEqual(Array.from(store.uCanvasSize), [800, 600]);
  assert.deepEqual(Array.from(store.uTexelSize), [1 / 800, 1 / 600].map(Math.fround));
});

test('the config: pointwise is for a SCREEN layer of one fragment, and the loader names what is wrong with a source', () => {
  const refused = (layers, message) => assert.throws(() => load(layers), { message });
  refused({ grade: pointwise(90, { kind: LAYER_KIND.SPRITES }) }, /shader\.pointwise is for a LAYER_KIND\.SCREEN layer of one fragment/);
  refused({ grade: pointwise(90, {}, { passes: [{ fragment: 'a' }], fragment: undefined }) }, /shader\.pointwise is for/);
  refused({ grade: pointwise(90, {}, { pointwise: 'yes' }) }, /shader\.pointwise is "yes": true or false/);
  load({ grade: pointwise(90) });
  assert.equal(Layer._metadata.layers[Layer.get('grade').id].shaderPointwise, true);
  const check = (source) => assertLoadedShadersCompatible({
    backend: 'webgl', layers: { grade: pointwise(90) }, shaderAssets: { grade: '/grade.frag' }, loadedSources: { grade: source },
  });
  assert.doesNotThrow(() => check(GLSL_B));
  assert.throws(() => check(COPY), { message: /layer "grade" is pointwise and it has no vec4 weedPass\(vec4 color, vec2 uv\) \(shader "grade"\)/ });
});
