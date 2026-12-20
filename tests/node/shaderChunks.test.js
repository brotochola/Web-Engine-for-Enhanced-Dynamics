import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { PIXI_GROUPS_WGSL, WEED_UV_GLSL, WEED_UV_WGSL, withShaderChunks } from '../../src/render/shaderChunks.js';
import { RENDER_TILES_WGSL, RENDER_VIEW_WGSL } from '../../src/render/renderViews.js';
import { UNSHADED_COMPOSITE_WGSL } from '../../src/render/unshadedComposite.js';
import { LAMP_CACHE_COPY_WGSL } from '../../src/render/volumeShadowMap.js';
import { LIGHT_EDGES_KINDS, lightEdgesWgsl } from '../../src/render/lightEdges.js';
import { buildLookPrelude, buildWorldRectWgsl } from '../../src/render/webgpu/wgslPrelude.js';
import { wgslEntry, wgslReflect } from '../helpers/wgslRun.mjs';
import { spriteVertexRun, wgslCall } from '../helpers/spriteRun.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

// N-303 CR-15: the Pixi groups header and weedUv are written once, in shaderChunks.js. A shader file includes them by
// name; the JS-written programs take the constants. When the copies went, every file resolved to its old text byte for
// byte, and so did every JS-written program.

const SHADER_DIR = new URL('../../src/shaders/', import.meta.url);
const FILES = fs.readdirSync(SHADER_DIR).sort();
const raw = (name) => fs.readFileSync(new URL(name, SHADER_DIR), 'utf8');

test('every include of the engine shaders resolves, and no file keeps a copy of a chunk', () => {
  let included = 0;
  for (const name of FILES) {
    const text = raw(name);
    included += (text.match(/^\/\/ #include /gm) || []).length;
    assert.doesNotMatch(withShaderChunks(text), /\/\/ #include /, name);
    for (const chunk of [PIXI_GROUPS_WGSL, WEED_UV_GLSL, WEED_UV_WGSL]) assert.ok(!text.includes(chunk), `${name} copies a chunk`);
  }
  assert.ok(included >= 16, `${included} includes`);
});

test('a WGSL mesh program gets the groups header, a sprite fragment weedUv, from the include', () => {
  for (const name of ['instancedSprite.wgsl', 'instancedSpriteShadow.wgsl', 'colliderFill.wgsl', 'meshUvFill.wgsl', 'lightingBasic.wgsl']) {
    assert.ok(readEngineShader(name).startsWith(`${PIXI_GROUPS_WGSL}\n`), name);
  }
  assert.ok(readEngineShader('instancedSprite.wgsl').includes(`${WEED_UV_WGSL}\n`));
  for (const name of ['instancedSprite.frag.glsl', 'colliderFill.frag.glsl', 'faceMap.frag.glsl']) {
    assert.ok(readEngineShader(name).includes(`${WEED_UV_GLSL}\n`), name);
  }
});

test('the JS-written WGSL programs start with the same groups header (after their enable directives, which WGSL takes first)', () => {
  const programs = [RENDER_VIEW_WGSL, RENDER_TILES_WGSL, UNSHADED_COMPOSITE_WGSL, LAMP_CACHE_COPY_WGSL,
    ...LIGHT_EDGES_KINDS.map((kind) => lightEdgesWgsl(kind)), buildLookPrelude(null, null), buildWorldRectWgsl('', null, null, [])];
  for (const program of programs) assert.ok(program.replace(/^(enable [\w, ]+;\n+)+/, '').startsWith(`${PIXI_GROUPS_WGSL}\n`));
});

/** E-600's weedPlace in JS: a corner's place in its frame, or the repeats counted from the world's origin or the quad's corner. */
function weedPlaceJs(local, world, tileInv, tileOff) {
  return [0, 1].map((k) => (tileInv[k] === 0 ? local[k] : (tileInv[k] > 0 ? world[k] : -local[k]) * tileInv[k] + tileOff[k]));
}
const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));

test('E-600: the fragment of a sprite asks nothing about its tiling: the vertex gives it the place and which axes repeat', () => {
  // N-699: WGSL's weedUv, run: the place in the frame, its whole repeats taken off on the axes that repeat, between the
  // frame's two corners in the atlas. It takes the vertex's varyings alone, nothing of the quad.
  const sprite = readEngineShader('instancedSprite.wgsl');
  const weedUv = wgslReflect(sprite).functions.find((f) => f.name === 'weedUv');
  assert.deepEqual(weedUv.arguments.map((a) => a.name), ['vAtlasUV', 'vRepeat', 'vPlace']);
  const uv = [0.1, 0.2, 0.3, 0.6];
  for (const [vPlace, vRepeat] of [[[0.25, 0.75], [0, 0, 0]], [[2.25, -0.25], [1, 1, 0]], [[2.25, 1.5], [1, 0, 3]]]) {
    const got = wgslCall(sprite, 'weedUv(vAtlasUV, vRepeat, vPlace)', { vAtlasUV: uv, vRepeat, vPlace }, { returns: 'vec2<f32>' });
    const want = [0, 1].map((k) => uv[k] + (uv[k + 2] - uv[k]) * (vPlace[k] - Math.floor(vPlace[k]) * vRepeat[k]));
    assert.ok(got.every((v, k) => close(v, want[k])), `place ${vPlace}, repeats ${vRepeat}: ${got} for ${want}`);
  }
  // GLSL's weedUv is WEED_UV_GLSL (the include, above), the twin of WEED_UV_WGSL's that ran; it reads the fragment's
  // varyings, which the sprite's fragment declares.
  const frag = glslDeclarations(readEngineShader('instancedSprite.frag.glsl'));
  assert.deepEqual([frag.functions.weedUv, frag.in.vAtlasUV, frag.in.vRepeat, frag.in.vPlace], ['vec2', 'vec4', 'vec3', 'vec2']);
  // N-699: kept pin: E-600's cost, no branch and no select a pixel (the colour pass spent a fifth of its time asking each
  // pixel), which no run tells from arithmetic; GLSL's weedUv reads its varyings as globals, so no declaration shows that
  // it reads nothing of the quad.
  const bodies = [[WEED_UV_GLSL, /vec2 weedUv\(\) \{\n([\s\S]*?)\n\}/], [WEED_UV_WGSL, /fn weedUv\([^)]*\) -> vec2<f32> \{\n([\s\S]*?)\n\}/]];
  for (const [chunk, fn] of bodies) assert.doesNotMatch(fn.exec(chunk)[1], /if |fract|select|vWorld|vLocal/);
  // The vertex gives the place and the repeats: each WGSL module's mainVert outputs vPlace and calls weedPlace, and the
  // sprite's, run, gives a corner's place by weedPlace's rule (JS above) on each axis.
  for (const name of ['instancedSprite.wgsl', 'instancedSpriteShadow.wgsl', 'colliderFill.wgsl']) {
    const source = readEngineShader(name);
    assert.equal(wgslEntry(source, 'mainVert').outputs.vPlace.type, 'vec2<f32>', name);
    const main = wgslReflect(source).functions.find((f) => f.name === 'mainVert');
    assert.ok([...main.calls].some((f) => f.name === 'weedPlace') && [...main.calls].some((f) => f.name === 'weedRepeats'), name);
  }
  for (const [tileInv, tileOff, repeats] of [[[0, 0], [0, 0], [0, 0]], [[0.125, -0.25], [0.5, 0.25], [1, 1]], [[0, 0.5], [0, 0.75], [0, 1]]]) {
    const out = spriteVertexRun(sprite, { aQuad: [1, 1], aInstTileInv: tileInv, aInstTileOff: tileOff });
    const want = weedPlaceJs(out.vLocal, out.vWorld, tileInv, tileOff);
    assert.ok(out.vPlace.every((v, k) => close(v, want[k])), `tileInv ${tileInv}: ${out.vPlace} for ${want}`);
    assert.deepEqual(out.vRepeat.slice(0, 2), repeats, `tileInv ${tileInv}`);
  }
  // GLSL: each vertex form declares the place it passes on and weedPlace (the include's WEED_PLACE_GLSL, the twin of the
  // WGSL's that ran).
  for (const name of ['instancedSprite.vert.glsl', 'instancedSpriteShadow.vert.glsl', 'colliderFill.vert.glsl']) {
    const d = glslDeclarations(readEngineShader(name));
    assert.deepEqual([d.out.vPlace, d.out.vRepeat, d.functions.weedPlace, d.functions.weedRepeats], ['vec2', 'vec3', 'vec2', 'vec3'], name);
  }
});

test('a source without includes comes back as it is; an unknown chunk throws a WeedJS error', () => {
  const plain = '@vertex fn main() {}\n// #included is not an include\n';
  assert.equal(withShaderChunks(plain), plain);
  assert.equal(withShaderChunks('a\n// #include weedUv.glsl\nb\n'), `a\n${WEED_UV_GLSL}\nb\n`);
  assert.throws(() => withShaderChunks('// #include nothing.wgsl\n'), /WeedJS: a shader includes "nothing\.wgsl", which is not an engine chunk/);
});
