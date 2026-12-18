// A GPU particle layer among the entities: its shaders with each particle's place in the depth (gpuParticleDepth.js), the
// sprites' place mark they test (placeMark.js) and the finished picture of a look layer (placedPicture.js), on the engine's
// real shader sources in both languages, and their formulas as numbers.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GPU_PARTICLE_PASS, PARTICLE_PLACES_FRAGMENT, gpuParticlePasses, particleDepthText, particlePlacesVertex, particlePlacesWgsl,
  sortedParticleFragment, sortedParticleVertex, sortedParticleWgsl, unshadedParticleVertex, unshadedParticleWgsl,
} from '../../src/render/gpuParticleDepth.js';
import { gbufAttributeGlsl, gbufAttributeWgsl } from '../../src/render/faceMap.js';
import { PIXEL_DEPTH_FLOOR_STEPS, pixelDepthTerms } from '../../src/render/pixelDepth.js';
import { NO_ZONE, entityZones, placeMarkVertex, placeMarkWgsl } from '../../src/render/placeMark.js';
import { spriteIndexedVertex, spriteIndexedWgsl, spriteRowsWgsl } from '../../src/render/spriteIndexed.js';
import { orderSortKey, spriteYSortKey, zSortBand } from '../../src/util/sortIndexByKey.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { readEngineShader } from './engineShaderSources.mjs';

const count = (text, part) => text.split(part).length - 1;
const PASS = GPU_PARTICLE_PASS;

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
  const source = readEngineShader('gpuParticle.vert.glsl');
  const deep = sortedParticleVertex(source, PASS.SOFT);
  assert.equal(count(deep, 'gl_Position = vec4(clip.xy, 0.0, 1.0);'), 0);
  const placed = particlePlacesVertex(source);
  assert.equal(count(placed, 'flat out float vPlace;'), 1);
  assert.equal(count(placed, '* uPlacesPad;'), 1);
  for (const out of [deep, placed]) {
    assert.equal(count(out, 'uniform vec4 uDepth;'), 1);
    assert.match(out, /float place = clamp\(\(y \* uDepth\.x - uDepth\.z\) \* uDepth\.w, 0\.0, 1\.0\);/);
    assert.ok(out.indexOf('float place') > out.indexOf('y = y0 + vy * walk.x;'), 'after its ground y, where it landed too');
  }
});

test('GLSL: each pass of a plain layer keeps its pixels; the places\' one adds a place by its cover, and the cover', () => {
  const source = readEngineShader('gpuParticle.frag.glsl');
  assert.match(sortedParticleFragment(source, PASS.SOLID), /if \(finalColor\.a < 0\.5\) discard;/);
  assert.match(sortedParticleFragment(source, PASS.SOFT), /if \(finalColor\.a >= 0\.5\) discard;/);
  assert.match(PARTICLE_PLACES_FRAGMENT, /finalPlace = vec4\(vPlace \* cover, cover, 0\.0, cover\);/);
});

test('a particle that shows through everywhere (alpha under 0.5) is left out of the solid pass alone, in both languages', () => {
  const glsl = readEngineShader('gpuParticle.vert.glsl');
  const wgsl = readEngineShader('gpuParticle.wgsl');
  for (const [text, gone, alpha, place] of [
    [(pass) => sortedParticleVertex(glsl, pass), 'if (vColor.a < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);', '  vColor = vec4(rgb', 'gl_Position = vec4(clip.xy'],
    [(pass) => sortedParticleWgsl(wgsl, pass), 'if (out.vColor.a < 0.5) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); }', '  out.vColor = vec4<f32>(rgb', 'out.position = vec4<f32>(clip.xy'],
  ]) {
    const solid = text(PASS.SOLID);
    assert.equal(count(solid, gone), 1);
    assert.ok(solid.indexOf(gone) > solid.indexOf(alpha) && solid.indexOf(gone) > solid.indexOf(place), 'once its alpha and its place are set');
    assert.equal(count(text(PASS.SOFT), gone), 0);
  }
});

test('WGSL: an entry a pass', () => {
  const source = readEngineShader('gpuParticle.wgsl');
  const deep = sortedParticleWgsl(source, PASS.SOFT);
  assert.equal(count(deep, 'fn mainFragSoft('), 1);
  assert.equal(count(deep, 'if (c.a >= 0.5) { discard; }'), 1);
  const solid = sortedParticleWgsl(source, PASS.SOLID);
  assert.equal(count(solid, 'fn mainFragSolid('), 1);
  assert.equal(count(solid, 'if (c.a < 0.5) { discard; }'), 1);
  assert.equal(count(deep, 'fn mainFragAdd('), 1, 'an additive layer keeps its own');
  assert.equal(count(deep, 'out.position = vec4<f32>(clip.xy, 0.0, 1.0);'), 0);
  const placed = particlePlacesWgsl(source);
  assert.equal(count(placed, 'fn mainFragPlaces('), 1);
  assert.equal(count(placed, '* uniforms.uPlacesPad;'), 1);
  assert.equal(count(placed, '@location(4) @interpolate(flat) vPlace: f32'), 1);
  for (const out of [deep, placed]) {
    assert.equal(count(out, 'uDepth: vec4<f32>'), 1);
    assert.ok(out.indexOf('let place = ') > out.indexOf('y = y0 + vy * walk.x;'), 'after its ground y, where it landed too');
  }
});

// N-670: the unshaded particles are drawn on the canvas after the light, against the depth the layer's colour draws test
// there (the sprites' pixel depth or the place mark, N-665's twin in the unshaded target gone): the UNSHADED pass stands
// where the layer's SOFT pass does, the same place in the same band, and leaves the other particles out.
test('the unshaded pass stands where the layer\'s soft pass does, in both languages', () => {
  const glsl = readEngineShader('gpuParticle.vert.glsl');
  const wgsl = readEngineShader('gpuParticle.wgsl');
  const othersOut = [
    '  if ((bits & FLAG_UNSHADED) == 0u) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // not unshaded\n',
    '\n  if ((bits & FLAG_UNSHADED) == 0u) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); }',
  ];
  const unshaded = [unshadedParticleVertex(glsl, true), unshadedParticleWgsl(wgsl, true)];
  for (let k = 0; k < 2; k++) assert.equal(count(unshaded[k], othersOut[k]), 1);
  assert.equal(unshaded[0].split(othersOut[0]).join(''), sortedParticleVertex(glsl, PASS.SOFT));
  const soft = sortedParticleWgsl(wgsl, PASS.SOFT);
  assert.equal(unshaded[1].split(othersOut[1]).join(''), soft.slice(0, soft.indexOf('\n@fragment\nfn mainFragSoft(')));
  assert.equal(count(unshaded[0], '  float band = uGpuParticles.w;\n'), 1, 'the layer\'s band');
  assert.equal(count(unshaded[1], '  let band = uniforms.uGpuParticles.w;\n'), 1);
  for (const text of [unshadedParticleVertex(glsl, false), unshadedParticleWgsl(wgsl, false)]) {
    assert.equal(count(text, 'band'), 0, 'a layer not among the entities draws at no depth');
  }
});

test('the place mark\'s programs: the sprites\' by row, with and without the G-buffer words', () => {
  const glsl = placeMarkVertex(readEngineShader('instancedSprite.vert.glsl'));
  const wgsl = placeMarkWgsl(readEngineShader('instancedSprite.wgsl'));
  for (const gbuf of [false, true]) {
    const vertex = spriteIndexedVertex(gbuf ? gbufAttributeGlsl(glsl) : glsl, { poseBlock: 1024 });
    assert.equal(count(vertex, 'uniform vec4 uZones;'), 1);
    assert.ok(vertex.indexOf('gl_Position.z = instance < uZones.x') > vertex.indexOf('gl_Position = '), 'after the position');
    const module = spriteRowsWgsl(spriteIndexedWgsl(gbuf ? gbufAttributeWgsl(wgsl) : wgsl), 1024);
    assert.equal(count(module, 'uZones: vec4<f32>'), 1);
    assert.ok(module.indexOf('out.position.z = select(') > module.indexOf('out.position = '), 'after the position');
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
