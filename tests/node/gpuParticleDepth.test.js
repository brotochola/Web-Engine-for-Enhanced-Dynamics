// A GPU particle layer among the entities: its shaders with each particle's place in the depth (gpuParticleDepth.js), the
// sprites' place mark they test (placeMark.js) and the finished picture of a look layer (placedPicture.js), on the engine's
// real shader sources in both languages, and their formulas as numbers.
// N-699: the WGSL forms run on the CPU (wgslRun.mjs: a particle's mainVert over its recipe, a pass's fragment for a pixel)
// against the sprites' depth (renderMathJs.mjs pixelDepthValue); WebGL has no CPU run, so the GLSL forms' interfaces are
// reflected (glslDeclarations.mjs), and their lines that no interface shows are pinned.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GPU_PARTICLE_PASS, PARTICLE_PLACES_FRAGMENT, gpuParticlePasses, particleDepthText, particlePlacesVertex, particlePlacesWgsl,
  sortedParticleFragment, sortedParticleVertex, sortedParticleWgsl, unshadedParticleVertex, unshadedParticleWgsl,
} from '../../src/render/gpuParticleDepth.js';
import { gbufAttributeGlsl, gbufAttributeWgsl } from '../../src/render/faceMap.js';
import { PIXEL_DEPTH_FLOOR_STEPS, PIXEL_DEPTH_PAINTER_STEPS, pixelDepthTerms } from '../../src/render/pixelDepth.js';
import { NO_ZONE, entityZones, placeMarkVertex, placeMarkWgsl } from '../../src/render/placeMark.js';
import { spriteIndexedVertex, spriteIndexedWgsl, spriteRowsWgsl } from '../../src/render/spriteIndexed.js';
import { orderSortKey, spriteYSortKey, zSortBand } from '../../src/util/sortIndexByKey.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { GPU_FLAG, GPU_FRAME_MS, GPU_RECIPE, GPU_RECIPE_WORDS } from '../../src/util/gpuParticleLayout.js';
import { pixelDepthValue } from '../reference/renderMathJs.mjs';
import { runWgsl, wgslEntries, wgslEntry, wgslReflect, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { MATRICES, frameTable, spriteVertexRun } from '../helpers/spriteRun.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const count = (text, part) => text.split(part).length - 1;
const PASS = GPU_PARTICLE_PASS;

// ---- N-699: a particle's run (gpuParticle.wgsl and the passes' modules made from it) ----

/** A number's half float bits (exact for the few values used here: whole numbers and halves). */
function half(value) {
  if (value === 0) return 0;
  const size = Math.abs(value);
  const exponent = Math.floor(Math.log2(size));
  return (((exponent + 15) << 10) + Math.round((size / 2 ** exponent - 1) * 1024)) | (value < 0 ? 0x8000 : 0);
}
/** A half float range's word of one value: its low end, no span. */
const ENDLESS = 0x7c00;

/**
 * One call's recipe (gpuParticleLayout.js GPU_RECIPE) of one particle: born at 0 and endless, at (x, y), moving `vy` px a
 * frame down, of alpha `alpha` and scale 1, no frame drawn. `height`: heighted, `height` px up with `gravity` (0 floats it
 * there; a particle at 0 with gravity lies on the floor from its birth). `flags`: more of GPU_FLAG.
 */
function recipe({ x = 100, y = 300, vy = 0, alpha = 1, height = null, gravity = 0.5, flags = 0 } = {}) {
  const bits = new Uint32Array(GPU_RECIPE_WORDS);
  const floats = new Float32Array(bits.buffer);
  floats[GPU_RECIPE.X_F] = x;
  floats[GPU_RECIPE.Y_F] = y;
  bits[GPU_RECIPE.LIFE] = ENDLESS;
  bits[GPU_RECIPE.TURN] = half(vy);
  bits[GPU_RECIPE.ALPHA] = half(alpha);
  bits[GPU_RECIPE.SCALE_X] = half(1);
  bits[GPU_RECIPE.EASES] = ((height === null ? 0 : GPU_FLAG.HEIGHTED) | flags) >>> 0;
  if (height !== null) {
    bits[GPU_RECIPE.Z] = half(height);
    floats[GPU_RECIPE.GRAVITY_F] = gravity;
  }
  return bits;
}

/** The view's terms (pixelDepthTerms) of a 720 px view whose top is at 0, a camera of heightScaleY 1. */
const TERMS = pixelDepthTerms(new Float32Array(4), 1, 1, 0, 720);
/** A ground y's floor place, 0 to 1 down the view's span (pixelDepthTerms' terms). */
const placeOf = (y) => Math.min(Math.max((y * TERMS[0] - TERMS[2]) * TERMS[3], 0), 1);
/** The depth a particle at that place takes in `band`: one floor step nearer than a sprite on its row, the last painter step. */
const particleDepth = (y, band) => pixelDepthValue(band, placeOf(y) + 1 / (PIXEL_DEPTH_FLOOR_STEPS - 1), PIXEL_DEPTH_PAINTER_STEPS - 1, true);
const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
/** Where a particle goes that a program does not draw: off the target. */
const OFF_TARGET = [2, 2, 2, 1];
/** Ten frames after its birth. */
const NOW = 10 * GPU_FRAME_MS;

/**
 * mainVert of a particle module for the one particle of `bits` (recipe()) at corner `aQuad`, `now` ms on the ring's
 * epoch, the layer in zIndex `band`, a camera of heightScaleY `heightScale`; `uniforms` more of the module's own (those
 * it declares), `frame` a 10 x 20 frame for its picture (frameTable), `alpha` the layer's (the mesh's group alpha).
 * @returns {Record<string, number|number[]>} its outputs by name
 */
function particleRun(module, bits, { aQuad = [0.5, 0.5], now = NOW, band = 2, heightScale = 0, uniforms = {}, frame = false, alpha = 1 } = {}) {
  const members = wgslStruct(module, 'GpuParticleUniforms');
  const own = Object.fromEntries(Object.entries({ uDepth: TERMS, ...uniforms }).filter(([name]) => name in members));
  const resources = {
    ...MATRICES,
    localUniforms: { ...MATRICES.localUniforms, uColor: [1, 1, 1, alpha] },
    uniforms: { uGpuParticles: [now, 0, heightScale, band], ...own },
    uWords: new Uint32Array([0]),
    uRecipes: bits,
  };
  if (frame) resources.uTexLut = frameTable(10, 20);
  return runWgsl(module, 'mainVert', { aQuad, instance: 0 }, resources).out;
}

/** A pass's fragment `entry` for a pixel of a white texel of `texelAlpha`, the particle's colour `color`; `vary` more varyings. */
function particlePixel(module, entry, { color = [1, 1, 1, 1], texelAlpha = 1, vary = {} } = {}) {
  const texel = new Float32Array([texelAlpha, texelAlpha, texelAlpha, texelAlpha]);
  return runWgsl(module, entry, { vLocal: [0.5, 0.5], vColor: color, vAtlasUV: [0, 0, 1, 1], vPage: 0, ...vary }, { uTexture: wgslTexture(1, 1, texel) });
}

/** particleDepthText's GLSL as a number: the place (0 to 1) and band in, the depth (0 to 1) out. */
function depthOf(place, band) {
  const { locals, depth } = particleDepthText('let', 'place', 'band0');
  return new Function('place', 'band0', 'min', 'floor', 'round', 'clamp', 'max', `${locals}; return ${depth};`)(
    place, band, Math.min, Math.floor, Math.round, (v, lo, hi) => Math.min(hi, Math.max(lo, v)), Math.max,
  );
}

test('the draws of a layer: one as ever, the solid pixels apart among the entities, a look layer\'s picture and its places', () => {
  assert.deepEqual(gpuParticlePasses(false, false, false), [PASS.COLOUR]);
  assert.deepEqual(gpuParticlePasses(false, true, true), [PASS.COLOUR]);
  assert.deepEqual(gpuParticlePasses(true, false, false), [PASS.SOLID, PASS.SOFT]);
  assert.deepEqual(gpuParticlePasses(true, false, true), [PASS.SOFT], 'an additive layer has no solid pixels');
  assert.deepEqual(gpuParticlePasses(true, true, true), [PASS.COLOUR, PASS.PLACES]);
});

test('a particle further down the floor is nearer, and one floor step nearer than the sprite on its row', () => {
  let last = 2;
  for (const place of [0.1, 0.25, 0.5, 0.500 + 2 / PIXEL_DEPTH_FLOOR_STEPS, 0.75, 0.99]) {
    const depth = depthOf(place, 0);
    assert.ok(depth > 0 && depth < 1, `${place}: ${depth}`);
    assert.ok(depth < last, `${place} is nearer than the one before`);
    last = depth;
  }
  // The mark's sprite is at painter step 0 of its own place; a sprite one floor step down hides the particle again.
  const spriteAt = (place) => {
    const { depth } = particleDepthText('let', 'place', 'band0');
    return new Function('u', 'band', 'painter', 'min', 'floor', 'round', 'clamp', 'max', `return ${depth};`)(
      place, 0, 0, Math.min, Math.floor, Math.round, (v, lo, hi) => Math.min(hi, Math.max(lo, v)), Math.max,
    );
  };
  const step = 1 / (PIXEL_DEPTH_FLOOR_STEPS - 1);
  assert.ok(depthOf(0.5, 0) < spriteAt(0.5), 'in front of the sprite on its row');
  assert.ok(depthOf(0.5, 0) > spriteAt(0.5 + 3 * step), 'behind one standing lower');
});

/** What the top of a vertex main declares, twice if it does: a name declared again there does not compile. */
function declaredInMain(text) {
  const code = text.replace(/\/\/[^\n]*/g, '');
  const main = code.slice(code.search(/^(?:void main|fn mainVert)\(/m));
  return [...main.slice(0, main.indexOf('\n}\n')).matchAll(/^ {2}(?:float|int|uint|bool|[iu]?vec[234]|mat3|let|var) (\w+)\b/gm)].map((m) => m[1]);
}

test('what a pass adds to the vertex main has names of its own, in both languages', () => {
  const glsl = readEngineShader('gpuParticle.vert.glsl');
  const wgsl = readEngineShader('gpuParticle.wgsl');
  for (const [name, text, added] of [
    ['GLSL', glsl, 0], ['GLSL by depth', sortedParticleVertex(glsl, PASS.SOLID), 4], ['GLSL places', particlePlacesVertex(glsl), 1],
    ['GLSL unshaded', unshadedParticleVertex(glsl, true), 4],
    ['WGSL', wgsl, 0], ['WGSL by depth', sortedParticleWgsl(wgsl, PASS.SOLID), 4], ['WGSL places', particlePlacesWgsl(wgsl), 1],
    ['WGSL unshaded', unshadedParticleWgsl(wgsl, true), 4],
  ]) {
    const names = declaredInMain(text);
    assert.equal(names.length, declaredInMain(name.startsWith('GLSL') ? glsl : wgsl).length + added, name);
    assert.ok(names.includes('birth') && names.length > 30, `${name}: the reader sees main`);
    assert.deepEqual(names.filter((n, k) => names.indexOf(n) !== k), [], name);
  }
});

test('GLSL: the vertex shader with the particle\'s depth, and with its place in a quad wider by uPlacesPad', () => {
  // N-699: what each form declares. The place, the depth and the wider quad are the WGSL twins' lines (PLACE_WGSL,
  // particleDepthText, PLACES_WGSL), which run in 'WGSL: an entry a pass'.
  const source = readEngineShader('gpuParticle.vert.glsl');
  assert.equal(glslDeclarations(source).uniform.uDepth, undefined, 'the colour draw has no depth');
  const deep = glslDeclarations(sortedParticleVertex(source, PASS.SOFT));
  assert.deepEqual([deep.uniform.uDepth, deep.uniform.uPlacesPad, deep.out.vPlace], ['vec4', undefined, undefined]);
  const placed = glslDeclarations(particlePlacesVertex(source));
  assert.deepEqual([placed.uniform.uDepth, placed.uniform.uPlacesPad, placed.out.vPlace], ['vec4', 'float', 'float']);
  assert.ok(placed.flat.has('vPlace'), 'one place a particle');
});

test('GLSL: each pass of a plain layer keeps its pixels; the places\' one adds a place by its cover, and the cover', () => {
  const source = readEngineShader('gpuParticle.frag.glsl');
  // N-699: kept pin: sortedParticleFragment's discard is a GLSL line of its own that no declaration shows, and WebGL has
  // no CPU run (its WGSL twins, mainFragSolid and mainFragSoft, run in 'WGSL: an entry a pass').
  assert.match(sortedParticleFragment(source, PASS.SOLID), /if \(finalColor\.a < 0\.5\) discard;/);
  assert.match(sortedParticleFragment(source, PASS.SOFT), /if \(finalColor\.a >= 0\.5\) discard;/);
  // The places' fragment takes the vertex's flat place and writes one target; its sum is mainFragPlaces', which runs.
  const places = glslDeclarations(PARTICLE_PLACES_FRAGMENT);
  assert.deepEqual([places.in.vLocal, places.in.vColor, places.in.vPlace, places.out.finalPlace], ['vec2', 'vec4', 'float', 'vec4']);
  assert.ok(places.flat.has('vPlace'));
  assert.deepEqual(Object.keys(places.out), ['finalPlace']);
});

test('a particle that shows through everywhere (alpha under 0.5) is left out of the solid pass alone, in both languages', () => {
  const glsl = readEngineShader('gpuParticle.vert.glsl');
  const wgsl = readEngineShader('gpuParticle.wgsl');
  // N-699: kept pin: in GLSL the cut is a line of main that no declaration shows, and WebGL has no CPU run; the WGSL
  // twin's runs below.
  const gone = 'if (vColor.a < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);';
  const solidGlsl = sortedParticleVertex(glsl, PASS.SOLID);
  assert.equal(count(solidGlsl, gone), 1);
  assert.ok(solidGlsl.indexOf(gone) > solidGlsl.indexOf('  vColor = vec4(rgb') && solidGlsl.indexOf(gone) > solidGlsl.indexOf('gl_Position = vec4(clip.xy'), 'once its alpha and its place are set');
  assert.equal(count(sortedParticleVertex(glsl, PASS.SOFT), gone), 0);
  // WGSL, run: by the alpha it is drawn with (the layer's times its own), once its place is set: the solid pass sends a
  // faint one off the target, the soft pass draws it at its depth.
  const solid = sortedParticleWgsl(wgsl, PASS.SOLID);
  const soft = sortedParticleWgsl(wgsl, PASS.SOFT);
  const depth = particleDepth(300, 2);
  assert.deepEqual(particleRun(solid, recipe({ alpha: 0.25 })).position, OFF_TARGET, 'solid: a faint one, off');
  assert.deepEqual(particleRun(solid, recipe({ alpha: 0.75 }), { alpha: 0.5 }).position, OFF_TARGET, 'solid: faint in a faint layer, off');
  const kept = particleRun(solid, recipe({ alpha: 0.75 })).position;
  assert.ok(kept[0] === 100 && kept[1] === 300 && close(kept[2], depth), `solid: an opaque one, at its depth: ${kept}`);
  const faint = particleRun(soft, recipe({ alpha: 0.25 })).position;
  assert.ok(faint[0] === 100 && close(faint[2], depth), `soft: a faint one, at its depth: ${faint}`);
});

test('WGSL: an entry a pass', () => {
  const source = readEngineShader('gpuParticle.wgsl');
  const deep = sortedParticleWgsl(source, PASS.SOFT);
  const solid = sortedParticleWgsl(source, PASS.SOLID);
  const placed = particlePlacesWgsl(source);
  assert.deepEqual(wgslEntries(deep).fragment, ['mainFrag', 'mainFragAdd', 'mainFragSoft'], 'an additive layer keeps its own');
  assert.deepEqual(wgslEntries(solid).fragment, ['mainFrag', 'mainFragAdd', 'mainFragSolid']);
  assert.deepEqual(wgslEntries(placed).fragment, ['mainFrag', 'mainFragAdd', 'mainFragPlaces']);
  // Each pass's pixels: the solid ones (alpha 0.5 and up, the texel's times the particle's) or the others; additive
  // pixels whatever their alpha, which they write as 0.
  for (const [color, texelAlpha, keptBy] of [[[1, 1, 1, 0.4], 1, 'soft'], [[1, 1, 1, 0.5], 1, 'solid'], [[1, 1, 1, 0.6], 1, 'solid'], [[1, 1, 1, 1], 0.4, 'soft']]) {
    const what = `alpha ${color[3]} of a texel of ${texelAlpha}`;
    const c = color[3] * texelAlpha;
    for (const [module, entry, pass] of [[solid, 'mainFragSolid', 'solid'], [deep, 'mainFragSoft', 'soft']]) {
      const pixel = particlePixel(module, entry, { color, texelAlpha });
      assert.equal(pixel.discarded, pass !== keptBy, `${pass}: ${what}`);
      if (!pixel.discarded) assert.ok(close(pixel.out[3], c) && close(pixel.out[0], c), `${pass}: ${what}: ${pixel.out}`);
    }
    const added = particlePixel(deep, 'mainFragAdd', { color, texelAlpha });
    assert.ok(!added.discarded && added.out[3] === 0 && close(added.out[0], texelAlpha * color[3]), `additive: ${what}: ${added.out}`);
  }
  // The places' pixel: its place times its cover, its cover (its alpha, round its middle, a twentieth at the least).
  for (const [vLocal, cover] of [[[0.5, 0.5], 0.8], [[0.75, 0.5], 0.8 * 0.75], [[1, 1], 0.8 * 0.05]]) {
    const { out } = particlePixel(placed, 'mainFragPlaces', { color: [1, 1, 1, 0.8], vary: { vLocal, vPlace: -0.25 } });
    assert.ok([-0.25 * cover, cover, 0, cover].every((v, k) => close(out[k], v)), `at ${vLocal}: ${out}`);
  }
  // The uniforms and the place's varying: one each, the place flat at a location of its own.
  for (const module of [deep, placed]) assert.equal(wgslStruct(module, 'GpuParticleUniforms').uDepth.type, 'vec4<f32>');
  assert.equal(wgslStruct(placed, 'GpuParticleUniforms').uPlacesPad.type, 'f32');
  assert.equal(wgslStruct(deep, 'GpuParticleUniforms').uPlacesPad, undefined);
  assert.deepEqual(wgslEntry(placed, 'mainVert').outputs.vPlace, { at: 4, type: 'f32' });
  const vPlace = wgslReflect(placed).getStructInfo('VertexOut').members.find((m) => m.name === 'vPlace');
  assert.ok(vPlace.attributes.some((a) => a.name === 'interpolate' && a.value === 'flat'), 'one place a particle');
  // The vertex: a particle's depth is its ground y's place, in its layer's band, one floor step nearer than a sprite's on
  // its row. Its ground y where it stands, not where its height draws it, and where it walked once it landed; the place
  // pass's place is from the middle of the view.
  const flat = recipe({ vy: 4 }); // 340 px down at ten frames
  const flying = recipe({ height: 50, gravity: 0 }); // drawn 50 px higher
  const landed = recipe({ vy: 4, height: 0 }); // on the floor from its birth: it walks no step
  for (const [what, bits, groundY] of [['a flat one', flat, 340], ['one in the air', flying, 300], ['one that landed', landed, 300]]) {
    const at = particleRun(deep, bits, { band: 3, heightScale: 1 });
    assert.ok(close(at.position[2], particleDepth(groundY, 3)), `${what}: ${at.position[2]} for ${particleDepth(groundY, 3)}`);
    assert.ok(close(particleRun(placed, bits, { heightScale: 1 }).vPlace, placeOf(groundY) - 0.5), `${what}: its place`);
  }
  assert.ok(close(particleRun(deep, flying, { heightScale: 1 }).position[1], 250), 'drawn at its height');
  assert.ok(particleDepth(340, 3) < particleDepth(300, 3) && particleDepth(300, 3) < particleDepth(300, 2), 'lower, nearer; a higher band, nearer');
  // The places' quad: PLACES_SHARE (0.8) of the particle's round its middle, uPlacesPad world px wider on each side.
  const corner = (module, aQuad, uniforms = {}) => particleRun(module, flat, { aQuad, frame: true, uniforms }).position;
  const middle = corner(source, [0.5, 0.5]);
  for (const aQuad of [[1, 1], [0, 0], [1, 0]]) {
    const own = corner(source, aQuad);
    const place = corner(placed, aQuad, { uPlacesPad: 3 });
    for (let k = 0; k < 2; k++) {
      const want = middle[k] + (own[k] - middle[k]) * 0.8 + (aQuad[k] * 2 - 1) * 3;
      assert.ok(close(place[k], want), `corner ${aQuad}, axis ${k}: ${place[k]} for ${want}`);
    }
  }
});

// N-670: the unshaded particles are drawn on the canvas after the light, against the depth the layer's colour draws test
// there (the sprites' pixel depth or the place mark, N-665's twin in the unshaded target gone): the UNSHADED pass stands
// where the layer's SOFT pass does, the same place in the same band, and leaves the other particles out.
test('the unshaded pass stands where the layer\'s soft pass does, in both languages', () => {
  const glsl = readEngineShader('gpuParticle.vert.glsl');
  const wgsl = readEngineShader('gpuParticle.wgsl');
  // N-699: kept pin: GLSL's program is the SOFT pass's text and one cut, a line of main that no declaration shows (WebGL
  // has no CPU run); the WGSL twin's runs below.
  const othersOut = '  if ((bits & FLAG_UNSHADED) == 0u) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // not unshaded\n';
  const unshadedGlsl = unshadedParticleVertex(glsl, true);
  assert.equal(count(unshadedGlsl, othersOut), 1);
  assert.equal(unshadedGlsl.split(othersOut).join(''), sortedParticleVertex(glsl, PASS.SOFT));
  assert.equal(glslDeclarations(unshadedParticleVertex(glsl, false)).uniform.uDepth, undefined, 'a layer not among the entities draws at no depth');
  // WGSL, run: an unshaded particle where the SOFT pass draws it, in the layer's band; any other off the target.
  const soft = sortedParticleWgsl(wgsl, PASS.SOFT);
  const sorted = unshadedParticleWgsl(wgsl, true);
  const unshaded = recipe({ vy: 4, flags: GPU_FLAG.UNSHADED });
  for (const band of [2, 5]) {
    const at = particleRun(sorted, unshaded, { band });
    assert.deepEqual(at, particleRun(soft, unshaded, { band }), `band ${band}: the soft pass's`);
    assert.ok(close(at.position[2], particleDepth(340, band)), `band ${band}: the layer's`);
    assert.deepEqual(particleRun(sorted, recipe({ vy: 4 }), { band }).position, OFF_TARGET, `band ${band}: a lit one is not drawn`);
  }
  // Not among the entities: at no depth, the lit ones left out alike.
  const plain = unshadedParticleWgsl(wgsl, false);
  assert.equal(wgslStruct(plain, 'GpuParticleUniforms').uDepth, undefined);
  assert.deepEqual(particleRun(plain, unshaded).position, [100, 340, 0, 1]);
  assert.deepEqual(particleRun(plain, recipe({ vy: 4 })).position, OFF_TARGET);
});

test('the place mark\'s programs: the sprites\' by row, with and without the G-buffer words', () => {
  const glsl = placeMarkVertex(readEngineShader('instancedSprite.vert.glsl'));
  const wgsl = placeMarkWgsl(readEngineShader('instancedSprite.wgsl'));
  // The mark's uniforms; the zones' depth is its WGSL twin's line, which runs below.
  for (const gbuf of [false, true]) {
    const vertex = glslDeclarations(spriteIndexedVertex(gbuf ? gbufAttributeGlsl(glsl) : glsl, { poseBlock: 1024 }));
    assert.deepEqual([vertex.uniform.uDepth, vertex.uniform.uZones, vertex.uniform.uParticles], ['vec4', 'vec4', 'vec4'], `gbuf ${gbuf}`);
  }
  // WGSL, run by row: the instances under the zIndex 0 zone at the back (1), those over it in front (0), those in it at
  // the depth their row's place gives a sprite's pixel, painter step 0; after the position, which leaves z alone.
  const zones = [3, 15, 0, 0];
  const place = 0.25;
  const uniforms = { uZones: zones, uDepth: [1, 0, -place, 1], uParticles: [-1e6, -1e6, 1e6, 1e6] };
  for (const gbuf of [false, true]) {
    const module = spriteRowsWgsl(spriteIndexedWgsl(gbuf ? gbufAttributeWgsl(wgsl) : wgsl), 1024);
    assert.equal(wgslStruct(module, 'TileUniforms').uZones.type, 'vec4<f32>');
    for (const [weedInstance, z] of [[0, 1], [2, 1], [3, pixelDepthValue(0, place, 0, true)], [14, pixelDepthValue(0, place, 0, true)], [15, 0], [40, 0]]) {
      const at = spriteVertexRun(module, { weedInstance, aInstRow: 0 }, { uniforms }).position;
      assert.ok(close(at[2], z), `gbuf ${gbuf}, instance ${weedInstance}: z ${at[2]} for ${z}`);
    }
  }
});

test('the entities\' zones by zIndex: the first instance at 0, the first over it, the values under it', () => {
  const band = zSortBand(720);
  const key = (y, z) => orderSortKey(spriteYSortKey(y, DECORATION_Y_SORT_SCALE), z, true, band);
  const zones = new Float32Array(3);
  /** The instances of sprites [y, zIndex] in the painter's order, their rows shuffled, a root's layers in the high bits. */
  const zonesOf = (sprites) => {
    const order = sprites.map((s, row) => ({ key: key(s[0], s[1]), row })).sort((a, b) => a.key - b.key);
    const sortKey = Float32Array.from(sprites, (s) => key(s[0], s[1]));
    const words = Uint32Array.from(order, (o, i) => (o.row | ((i & 3) << 24)) >>> 0);
    entityZones(zones, words, words.length, sortKey, band);
    return [...zones];
  };
  assert.deepEqual(zonesOf([[10, 0], [700, 0], [300, 0]]), [0, 3, 0], 'all at 0: none under, none over');
  assert.deepEqual(zonesOf([[10, 1], [700, 0], [300, -1], [20, -1], [5, -3]]), [3, 4, 2]);
  assert.deepEqual(zonesOf([[10, 2], [700, 5]]), [0, 0, 0], 'all over');
  assert.deepEqual(zonesOf([[10, -2], [700, -1]]), [2, 2, 2], 'all under');
  const many = Array.from({ length: 12 }, (_, i) => [100, -12 + i]).concat([[50, 0]]);
  assert.deepEqual(zonesOf(many), [12, 13, 7], 'seven values under at most (the word\'s bits)');
  assert.ok(NO_ZONE > 1 << 20, 'past any frame\'s instances');
});

test('places hold in a 16-bit float from the middle of the view: a floor step of a 720 px view is told apart', () => {
  const terms = pixelDepthTerms(new Float32Array(4), 1, 1, 0, 720);
  const placeOf = (y) => (y * terms[0] - terms[2]) * terms[3] - 0.5;
  assert.ok(Math.abs(placeOf(360)) < 1e-6, 'the middle of the view is 0');
  // A half float has 11 bits: under 0.125 from the middle (the view's own rows) its step is 2^-14.
  assert.ok(Math.abs(placeOf(0)) < 0.25 && Math.abs(placeOf(720)) < 0.25);
  assert.ok(placeOf(361) - placeOf(360) > 2 ** -13, `${placeOf(361) - placeOf(360)}`);
});

test('E-203: decorations drawn from the copy count in the zones by their own key, whatever their slot', () => {
  const band = zSortBand(720);
  const key = (y, z) => orderSortKey(spriteYSortKey(y, DECORATION_Y_SORT_SCALE), z, true, band);
  const zones = new Float32Array(3);
  // Sprites [y, zIndex] (rows 0..) and decorations [y] (slots far past the rows), merged in the painter's order.
  const zonesOf = (sprites, decorations) => {
    const sortKey = Float32Array.from(sprites, (s) => key(s[0], s[1]));
    const decoKeys = new Float64Array(5000);
    const items = sprites.map((s, row) => ({ key: sortKey[row], word: row }));
    decorations.forEach((y, j) => {
      const slot = 4000 + j;
      decoKeys[slot] = y * DECORATION_Y_SORT_SCALE;
      items.push({ key: Math.fround(decoKeys[slot]), word: (0xff000000 | slot) >>> 0 });
    });
    items.sort((a, b) => a.key - b.key);
    const words = Uint32Array.from(items, (o) => o.word);
    entityZones(zones, words, words.length, sortKey, band, decoKeys);
    return [...zones];
  };
  assert.deepEqual(zonesOf([[10, 1], [300, -1]], [5, 50, 600]), [1, 4, 1], 'the decorations at zIndex 0, between');
  assert.deepEqual(zonesOf([[10, -2]], [5, 50]), [1, 3, 1], 'over a sprite under 0, none over');
  assert.deepEqual(zonesOf([], [5, 50]), [0, 2, 0], 'decorations alone');
});
