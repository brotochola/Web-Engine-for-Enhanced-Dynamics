/**
 * N-185: the G-buffer's entity ids past 65 535 entities. The id used to be (entity % 65535) + 1 in 16 bits, so two entities
 * 65 535 apart shared it: each skipped the other's shadow in the maps and counted the other's heights in its self-shadow.
 * Now the id is entity + 1 up to the engine's 2^20 - 1 entities: the words carry its high part (y), the ids map keeps
 * its bits 16-19 in B, the shadow maps in G's low 4 bits (gbufWideIds), and the light pass reads them (WIDEIDS).
 *
 * Every step runs the engine's own code on the CPU (N-699), in GLSL and WGSL: the words from writeGbufWords
 * (gpuPackKeyedGbuf.test.js holds the wasm pack to it bit for bit), the ids map's texel from the face map's idsTexel, the
 * shadow maps' texel from their fragments, the light pass's ownTexel, sun tap and wallVisibility as functions
 * (glslAsWgsl.mjs reads the GLSL's), and the whole pass for the self-shadow's march over two entities' texels
 * (lightPassRun.mjs); texels stored as an RGBA8 target stores them.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { readEngineShader } from './engineShaderSources.mjs';
import { faceGbufFragment, faceMapWgsl, lightingSource } from '../../src/render/faceMap.js';
import { GBUF_FOOT_NONE, gbufEntityId, gbufIdLow, gbufWideIds, writeGbufWords } from '../../src/render/gbufWord.js';
import {
  MAP_TEXEL_WGSL, SUN_MAP_COLUMNS, VOLUME_MAP_FRAGMENT, mapTexelIds, sunMapColumnsWgsl, sunMapWgsl,
} from '../../src/render/sunShadowMap.js';
import { VOLUME_LAMP_CACHE_FRAGMENT, VOLUME_LAMP_FRAGMENT, volumeLampWgsl, volumeMapWgsl } from '../../src/render/volumeShadowMap.js';
import { LATHE_LAMP_FRAGMENT, LATHE_SUN_FRAGMENT, latheLampWgsl, latheSunWgsl } from '../../src/render/latheShadowMap.js';
import { lampMapColumnsWgsl, lampMapFragment, lampMapWgsl } from '../../src/render/lampShadowMap.js';
import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { WALL_ROW_ARGS, wallEdgeCode, wallRowTexels, writeWallRow } from '../../src/render/visibility/lampWallRow.js';
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';
import { glslAsWgsl, runGlsl } from '../helpers/glslAsWgsl.mjs';
import { lightPassGlslPixel, lightPassPixel } from '../helpers/lightPassRun.mjs';
import { wgslCall } from '../helpers/spriteRun.mjs';
import { wgslPart, wgslTexture } from '../helpers/wgslRun.mjs';

const MAX_ENTITY = 2 ** 20 - 2;
/** Entities whose old ids collided (5 and 5 + 65535), their neighbours 65 536 apart, and the last one. */
const ENTITIES = [5, 5 + 65535, 5 + 65536, 65534, 65535, 131070, MAX_ENTITY];

/** A texel as an RGBA8 target keeps it: each channel to its byte and back. */
const stored = (t) => Array.from(t, (v) => Math.round(Math.min(Math.max(v, 0), 1) * 255) / 255);

/** Entity e's instance words (x, y) as writeGbufWords makes them, self-shadow on. */
function wordsOf(e) {
  const out = new Float32Array(3);
  const flags = new Uint8Array(e + 1);
  const self = new Uint8Array(e + 1);
  self[e] = 1;
  writeGbufWords(out, 1, null, Uint32Array.of(e), e + 1, flags, self, null);
  assert.equal(out[2], Math.fround(GBUF_FOOT_NONE));
  return [out[0], out[1]];
}

const LIGHT = { WebGL: readEngineShader('lightingBasic.frag.glsl'), WebGPU: readEngineShader('lightingBasic.wgsl') };
const lightFlags = (wideIds, selfShadowMarch = 'steps') => ({
  faces: true, sunMap: true, lampMap: true, selfShadow: true, selfShadowMarch, ids: true, walls: true, wideIds,
});
const OPAQUE = wgslTexture(1, 1, new Float32Array([1, 1, 1, 1]));
// The GLSL functions' textures, declared for glslAsWgsl.
const GLSL_TEXTURES = '@group(0) @binding(0) var uSunMap: texture_2d<f32>;\n@group(0) @binding(1) var uWallRows: texture_2d<f32>;';

const BACKENDS = [
  {
    name: 'WebGL',
    pass: lightPassGlslPixel,
    /** idsTexel, as WGSL. */
    ids: () => glslAsWgsl(faceGbufFragment(readEngineShader('faceMap.frag.glsl')), { functions: ['idsTexel'] }),
    /** The light pass's reads: ownTexel, the sun's tap (as weedSunTap) and wallVisibility, as WGSL. */
    reads: (wide) => glslAsWgsl(lightingSource(LIGHT.WebGL, lightFlags(wide)), {
      functions: ['ownTexel', 'sunTap', 'wallAngle', 'wallVisibility'], globals: ['uWalls'],
      consts: ['WALL_BINS', 'WALL_VERT0', 'WALL_WALK'], given: GLSL_TEXTURES,
    }) + 'fn weedSunTap(c: vec2<i32>, size: vec2<i32>, above: f32, selfId: f32) -> f32 { return sunTap(c, size, above, selfId); }\n',
    walls: (uWalls) => ({ prelude: `uWalls = vec4<f32>(${uWalls.join(', ')});`, resources: {} }),
    /** The sprite casters' map fragment's texel for a caster point h of the map's height up, of entity id `id`. */
    mapTexel: (wide) => (h, id, opacity) => runGlsl(mapTexelIds(readEngineShader('sunShadowMap.frag.glsl'), wide), 'fragment', {
      vSunZ: h * 512, vSunId: id, vColor: [1, opacity, 1, 1], vAtlasUV: [0, 0, 1, 1], vLocal: [0.5, 0.5], vRepeat: [0, 0, 0],
    }, { uTexture: OPAQUE }, { pick: true }).out.finalColor,
  },
  {
    name: 'WebGPU',
    pass: lightPassPixel,
    ids: () => wgslPart(faceMapWgsl(readEngineShader('instancedSprite.wgsl'), { gbuf: true }), ['idsTexel']),
    reads: (wide) => wgslPart(lightingSource(LIGHT.WebGPU, lightFlags(wide)), [
      'LightingUniforms', 'uniforms', 'uSunMap', 'uWallRows', 'WALL_BINS', 'WALL_VERT0', 'WALL_WALK', 'ownTexel', 'sunMapLit',
      'wallAngle', 'wallVisibility',
    ]) + 'fn weedSunTap(c: vec2<i32>, size: vec2<i32>, above: f32, selfId: f32) -> f32 { return sunMapLit(c, size, above, selfId); }\n',
    walls: (uWalls) => ({ prelude: '', resources: { uniforms: { uWalls } } }),
    mapTexel: (wide) => (h, id, opacity) => wgslCall(mapTexelIds(MAP_TEXEL_WGSL, wide), 'weedMapTexel(z, idf, opacity)', { z: h * 512, idf: id, opacity }),
  },
];

/** Entity e's texel of the ids map, as a G-buffer pixel of it (not a render, all of it covered) stores it. */
const idsOf = (module, e) => stored(wgslCall(module, 'idsTexel(gbuf, false, 1.0)', { gbuf: wordsOf(e) }));

/** Whether the pass's ownTexel takes map texel `m` for the pixel of `selfId`'s own. */
const ownTexel = (reads, m, selfId) => wgslCall(reads, 'select(0.0, 1.0, ownTexel(m, selfId))', { m, selfId }, { returns: 'f32' }) === 1;

/** What the sun's tap leaves under map texel `m` (a caster above the point) at the pixel of `selfId`: 1 where it is its own. */
const sunTap = (reads, m, selfId) => wgslCall(reads, 'weedSunTap(vec2<i32>(0), vec2<i32>(1), 0.0, selfId)', { selfId },
  { returns: 'f32', resources: { uSunMap: wgslTexture(1, 1, new Float32Array(m)) } });

/**
 * The light pass's red for the pixel of entity `a` at texel (1, 1) of a 4 x 4 face map, a turned face 0 px up, with two
 * texels of entity `b` 100 px up beside it towards a low sun (2 and 3, 1): the self-shadow's march (`march`) over them.
 */
function marched(backend, wide, march, a, b) {
  const ids = backend.ids();
  const tall = [254 / 255, 254 / 255, 3 / 255, 32 / 255];
  const faces = Array.from({ length: 16 }, (_, i) => (i === 5 ? [200 / 255, 128 / 255, 0, 8 / 255] : i === 6 || i === 7 ? tall : [0, 0, 0, 0]));
  const idTexels = Array.from({ length: 16 }, (_, i) => (i === 5 ? idsOf(ids, a) : i === 6 || i === 7 ? idsOf(ids, b) : [0, 0, 0, 1]));
  // The canvas the size of its face map, a sun 11 degrees up from +x, the march's steps half a px, 8 of them.
  const uniforms = { uViewport: [4, 4], uFullCanvasSize: [4, 4], uFaceSun: [0.98, 0, 0.2, 1], uSelfShadow: [0.5, 8, 0, 0] };
  return backend.pass({ sunMap: true, selfShadow: true, selfShadowMarch: march, wideIds: wide }, {
    faces, idTexels, position: [1.5, 1.5], uniforms, source: LIGHT[backend.name],
  })[0];
}

/** The keyed caster rows' WGSL the maps' WebGPU programs start from. */
const keyedWgsl = (light) => spriteIndexedWgsl(readEngineShader('instancedSpriteShadow.wgsl'), { shadow: true, casterRows: true, light });

test('every map fragment the shadow maps draw with takes the wide ids, and narrow ones come back as they are', () => {
  const frag = readEngineShader('sunShadowMap.frag.glsl');
  for (const [name, source] of [
    ['sunShadowMap.frag.glsl', frag], ['lampMapFragment', lampMapFragment(frag)], ['VOLUME_MAP_FRAGMENT', VOLUME_MAP_FRAGMENT],
    ['VOLUME_LAMP_FRAGMENT', VOLUME_LAMP_FRAGMENT], ['VOLUME_LAMP_CACHE_FRAGMENT', VOLUME_LAMP_CACHE_FRAGMENT],
    ['LATHE_SUN_FRAGMENT', LATHE_SUN_FRAGMENT], ['LATHE_LAMP_FRAGMENT', LATHE_LAMP_FRAGMENT], ['MAP_TEXEL_WGSL', MAP_TEXEL_WGSL],
    // The WebGPU programs, whole, as shadowMaps.js, lampMap.js and latheCasters.js make them.
    ['latheSunWgsl', latheSunWgsl(keyedWgsl(false))], ['latheLampWgsl', latheLampWgsl(keyedWgsl(true))],
    ['sunMapWgsl', sunMapWgsl(keyedWgsl(false))], ['lampMapWgsl', lampMapWgsl(keyedWgsl(true))],
    ['sunMapColumnsWgsl', sunMapColumnsWgsl(keyedWgsl(false), SUN_MAP_COLUMNS)], ['lampMapColumnsWgsl', lampMapColumnsWgsl(keyedWgsl(true))],
    ['volumeMapWgsl', volumeMapWgsl(readEngineShader('meshUvFill.wgsl'))], ['volumeLampWgsl', volumeLampWgsl(readEngineShader('meshUvFill.wgsl'))],
  ]) {
    assert.equal(mapTexelIds(source, false), source, `${name}: as it is under 65 536 entities`);
    assert.notEqual(mapTexelIds(source, true), source, `${name}: its texel takes the id's bits 16-19`);
  }
  assert.throws(() => mapTexelIds('void main() {}', true), /without its texel/);
});

test('the scene\'s entity id width decides the wide ids', () => {
  try {
    assert.equal(bindEntityIdWidth(16), 16);
    assert.equal(gbufWideIds(), false);
    assert.equal(bindEntityIdWidth(32), 32);
    assert.equal(gbufWideIds(), true);
  } finally {
    bindEntityIdWidth(16);
  }
});

for (const backend of BACKENDS) {
  test(`${backend.name}: two entities 65 535 or 65 536 apart no longer share an id, in the ids map and the shadow maps`, () => {
    const ids = backend.ids();
    const reads = backend.reads(true);
    const mapTexel = backend.mapTexel(true);
    const maps = new Map(ENTITIES.map((e) => [e, stored(mapTexel(0.5, gbufEntityId(e), 1))]));
    for (const e of ENTITIES) {
      // The ids map's texel: the id's bits 16-19 in B over the self-shadow bit.
      const texel = idsOf(ids, e);
      const id = gbufEntityId(e);
      assert.deepEqual(texel.slice(0, 3).map((c) => Math.round(c * 255)), [(id >> 8) & 255, id & 255, 1 | ((id >> 16) << 1)], `entity ${e}: its ids texel`);
    }
    for (const a of ENTITIES) {
      for (const b of ENTITIES) {
        assert.equal(ownTexel(reads, maps.get(b), gbufEntityId(a)), a === b, `entity ${a}'s pixel under entity ${b}'s caster: ${a === b ? 'its own' : 'another\'s'}`);
        // The shade it leaves: none from its own caster, all of an opaque other's.
        assert.equal(sunTap(reads, maps.get(b), gbufEntityId(a)), a === b ? 1 : 0, `entity ${a} under ${b}: the shade`);
      }
    }
  });

  test(`${backend.name}: the self-shadow counts only the pixel's own entity's heights, past 65 535 too`, () => {
    // The pixel's id (from its ids texel) against the texels the march crosses, both marches: shaded by its own entity's
    // heights, lit beside another's 65 535 or 65 536 apart, or next to it.
    const others = [[5, 5 + 65535], [5 + 65535, 5 + 65536], [5 + 65536, 5], [65534, 65535], [65535, 131070], [131070, 65535], [MAX_ENTITY, MAX_ENTITY - 65535]];
    for (const march of ['steps', 'everyCell']) {
      const pairs = march === 'steps' ? others : others.slice(0, 2);
      const shaded = marched(backend, true, march, 5, 5);
      const lit = marched(backend, true, march, 5, 5 + 65535);
      assert.ok(shaded < lit, `${march}: its own heights shade it (${shaded} against ${lit})`);
      for (const [a, b] of pairs) {
        assert.equal(marched(backend, true, march, a, a), shaded, `${march}: entity ${a} over its own heights`);
        assert.equal(marched(backend, true, march, a, b), lit, `${march}: entity ${a} beside entity ${b}'s`);
      }
    }
  });

  test(`${backend.name}: a wall's own pixels and a caster's opacity under the wide ids`, () => {
    const reads = backend.reads(true);
    // OL-4: the wall's code keeps its 16-bit low id (gbufIdLow); the light pass compares it with the pixel's low part. A
    // square of walls 10 px around a lamp at the origin, entity e's; a floor point 4 px past one: its shadow (light behind
    // walls 0.45) unless the pixel is the wall's own.
    const texels = wallRowTexels(8);
    const rows = new Float32Array(4 * texels);
    const wallOf = (e) => {
      WALL_ROW_ARGS[0] = 0;
      WALL_ROW_ARGS[1] = 0;
      writeWallRow(rows, 0, new Float32Array([0, 10, 0, -10]), new Float32Array([-10, 0, 10, 0]), new Float32Array(4).fill(wallEdgeCode(gbufIdLow(e), 1)), 4);
      return rows.slice();
    };
    const { prelude, resources } = backend.walls([0, 0.45, 0, 0]);
    const behind = (e, selfId) => wgslCall(reads, 'wallVisibility(vec2<f32>(8.0, 8.0), 1.0, selfId)', { selfId },
      { returns: 'f32', prelude, resources: { ...resources, uWallRows: wgslTexture(texels, 1, wallOf(e)) } });
    for (const e of ENTITIES) {
      assert.equal(behind(e, gbufEntityId(e)), 1, `entity ${e}: its own wall`);
      assert.ok(Math.abs(behind(e + 1, gbufEntityId(e)) - 0.45) < 1e-6, `entity ${e}: the next one's wall`);
    }
    // A caster's opacity keeps 16 steps in the wide maps: what a tap leaves is within half a step of 1 - opacity.
    const mapTexel = backend.mapTexel(true);
    for (const opacity of [0, 0.25, 0.5, 0.7, 1]) {
      const left = sunTap(reads, stored(mapTexel(0.5, gbufEntityId(MAX_ENTITY), opacity)), gbufEntityId(3));
      assert.ok(Math.abs(left - (1 - opacity)) <= 0.5 / 15 + 1e-6, `opacity ${opacity}: leaves ${left}`);
    }
  });

  test(`${backend.name}: under 65 536 entities the light pass, the maps' texels and the ids are what they were`, () => {
    // N-699: kept pin: lightingSource's flags are text (#if blocks); a mark left over is text to look for.
    assert.ok(!/WIDEIDS/.test(lightingSource(LIGHT[backend.name], lightFlags(false))), 'no mark left');
    const ids = backend.ids();
    const mapTexel = backend.mapTexel(false);
    const reads = backend.reads(false);
    for (const e of [0, 5, 1000, 65534]) {
      const texel = idsOf(ids, e);
      // The old texel: R·256 + G the id, B the self-shadow bit alone.
      assert.equal(Math.round(texel[0] * 255) * 256 + Math.round(texel[1] * 255), (e % 65535) + 1, `entity ${e}: R, G`);
      assert.equal(Math.round(texel[2] * 255), 1, `entity ${e}: B`);
      const map = stored(mapTexel(0.5, e + 1, 0.7));
      assert.equal(Math.round(map[1] * 255), Math.round(Math.fround(0.7) * 255), `entity ${e}: 8 bits of opacity`);
      assert.equal(Math.round(map[2] * 255) * 256 + Math.round(map[3] * 255), e + 1, `entity ${e}: B, A`);
      assert.equal(ownTexel(reads, map, e + 1), true);
      // No high part read: a map texel's G (here the opacity, all 8 bits) does not reach its id.
      assert.equal(ownTexel(reads, [map[0], 1, map[2], map[3]], e + 1), true, `entity ${e}: G is the opacity alone`);
    }
    // A map texel's G is all opacity, 8 bits of it (the wide pass's 16 steps): what a tap leaves is 1 - its byte.
    const opaque = stored(mapTexel(0.5, 7, 0.7));
    assert.ok(Math.abs(sunTap(reads, opaque, 3) - (1 - opaque[1])) < 1e-6, 'the opacity in 8 bits');
    // The pixel's id is its ids texel's R·256 + G, B's high bits not read: the ids texel of an id past 65 535 (6 + 65 536)
    // marches as the id 6, its R and G, in the narrow pass, and as itself in the wide one.
    const shaded = marched(backend, false, 'steps', 5, 5);
    assert.ok(shaded < marched(backend, false, 'steps', 5, 6), 'its own heights shade it, another\'s do not');
    assert.equal(marched(backend, false, 'steps', 5 + 65536, 5), shaded, 'narrow: B\'s high bits not read');
    assert.notEqual(marched(backend, true, 'steps', 5 + 65536, 5), marched(backend, true, 'steps', 5, 5), 'wide: they are');
  });
}
