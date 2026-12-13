/**
 * N-185: the G-buffer's entity ids past 65 535 entities. The id used to be (entity % 65535) + 1 in 16 bits, so two entities
 * 65 535 apart shared it: each skipped the other's shadow in the maps and counted the other's heights in its self-shadow.
 * Now the id is entity + 1 up to the engine's 2^20 - 1 entities: the words carry its high part (y), the ids map keeps
 * its bits 16-19 in B, the shadow maps in G's low 4 bits (gbufWideIds), and the light pass reads them (WIDEIDS).
 *
 * Every step runs the engine's own code: the words from writeGbufWords (gpuPackKeyedGbuf.test.js holds the wasm pack to
 * it bit for bit), the ids map's texel from the face map's idsTexel, the shadow maps' texel from their fragments, and the
 * light pass's reads from lightingBasic's ownTexel, sunTap, lampTap, selfId and the self-shadow's compare, in GLSL and
 * WGSL, each run as JS (runShader below) on texels stored as an RGBA8 target stores them.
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
import { bindEntityIdWidth } from '../../src/util/entityIdWidth.js';

const MAX_ENTITY = 2 ** 20 - 2;
/** Entities whose old ids collided (5 and 5 + 65535), their neighbours 65 536 apart, and the last one. */
const ENTITIES = [5, 5 + 65535, 5 + 65536, 65534, 65535, 131070, MAX_ENTITY];

const vecN = (...a) => {
  const v = a.length === 1 ? [a[0], a[0], a[0], a[0]] : a;
  return { x: v[0], y: v[1], z: v[2], w: v[3], r: v[0], g: v[1], b: v[2], a: v[3] };
};
const SCOPE = {
  vec2: vecN, vec3: vecN, vec4: vecN, ivec2: vecN,
  max: Math.max, min: Math.min, abs: Math.abs, floor: Math.floor,
  clamp: (v, lo, hi) => Math.min(Math.max(v, lo), hi),
  mod: (a, b) => a - b * Math.floor(a / b),
  select: (f, t, c) => (c ? t : f),
};

/** GLSL or WGSL text as JS: declarations, casts, literals, generics and `%` (a float's, positive here). */
function toJs(text) {
  return text
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\b(?:float|int|uint|bool|vec4|let|var) (\w+)(?:: [\w<>]+)? =/g, 'let $1 =')
    .replace(/\b(vec[234]|ivec2)<\w+>\(/g, '$1(')
    .replace(/\b([0-9]+)u\b/g, '$1')
    .replace(/\b(?:u32|i32|int|uint)\(/g, 'Math.trunc(')
    .replace(/\b(?:f32|float)\(/g, 'Number(');
}

/** A shader's function `name` run as JS, with `extra` (other functions, textures) in scope. */
function runShader(source, name, extra = {}) {
  const found = new RegExp(`(?:\\w+|fn) ${name}\\(([^)]*)\\)[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(source);
  assert.ok(found, `the shader has a function ${name}`);
  const params = found[1].split(',').map((p) => /(\w+)\s*:/.exec(p)?.[1] ?? p.trim().split(/\s+/).pop());
  const f = new Function('scope', ...params, `with (scope) {\n${toJs(found[2])}\n}`);
  const scope = { ...SCOPE, ...extra };
  return (...args) => f(scope, ...args);
}

/** A statement's right-hand side (`lhs = <expr>;`, the first line that sets it and reads `reads`) run as JS over `names`. */
function runExpression(source, lhs, names, reads = names[0]) {
  const line = source.split('\n').find((l) => new RegExp(`^\\s*(?:let |float )?${lhs} = `).test(l) && l.includes(reads));
  const found = line && /= ([^;]+);/.exec(line);
  assert.ok(found, `the shader sets ${lhs}`);
  const f = new Function('scope', ...names, `with (scope) { return ${toJs(found[1])}; }`);
  return (...args) => f(SCOPE, ...args);
}

/** A texel as an RGBA8 target keeps it: each channel to its byte and back. */
const stored = (t) => vecN(...[t.r, t.g, t.b, t.a].map((v) => Math.round(Math.min(Math.max(v, 0), 1) * 255) / 255));

/** Entity e's instance words (x, y) as writeGbufWords makes them, self-shadow on. */
function wordsOf(e) {
  const out = new Float32Array(3);
  const flags = new Uint8Array(e + 1);
  const self = new Uint8Array(e + 1);
  self[e] = 1;
  writeGbufWords(out, 1, null, Uint32Array.of(e), e + 1, flags, self, null);
  assert.equal(out[2], Math.fround(GBUF_FOOT_NONE));
  return { x: out[0], y: out[1] };
}

const BACKENDS = [
  {
    name: 'WebGL',
    ids: () => faceGbufFragment(readEngineShader('faceMap.frag.glsl')),
    light: (wideIds, selfShadowMarch = 'steps') => lightingSource(readEngineShader('lightingBasic.frag.glsl'), {
      faces: true, sunMap: true, lampMap: true, selfShadow: true, selfShadowMarch, ids: true, walls: true, wideIds,
    }),
    sunTap: 'sunTap',
    // The sprite casters' fragment: its last line writes the texel from h, id and vColor.
    mapTexel: (wide) => {
      const source = mapTexelIds(readEngineShader('sunShadowMap.frag.glsl'), wide);
      const f = runExpression(source, 'finalColor', ['h', 'id', 'vColor']);
      return (h, id, opacity) => f(h, id, vecN(1, opacity, 1, 1));
    },
  },
  {
    name: 'WebGPU',
    ids: () => faceMapWgsl(readEngineShader('instancedSprite.wgsl'), { gbuf: true }),
    light: (wideIds, selfShadowMarch = 'steps') => lightingSource(readEngineShader('lightingBasic.wgsl'), {
      faces: true, sunMap: true, lampMap: true, selfShadow: true, selfShadowMarch, ids: true, walls: true, wideIds,
    }),
    sunTap: 'sunMapLit',
    mapTexel: (wide) => {
      const f = runShader(mapTexelIds(MAP_TEXEL_WGSL, wide), 'weedMapTexel');
      return (h, id, opacity) => f(h * 512, id, opacity);
    },
  },
];

/** What the light pass of `backend` reads: the pixel's own id, whether a map texel is its own, the shade a tap leaves. */
function lightReads(backend, wide) {
  const light = backend.light(wide);
  const ownTexel = runShader(light, 'ownTexel');
  let tapped = null;
  const fetch = () => tapped;
  const sunTap = runShader(light, backend.sunTap, { ownTexel, texelFetch: fetch, textureLoad: fetch, uSunMap: null });
  return {
    selfId: runExpression(light, 'selfId', ['ids']),
    ownTexel,
    // A tap above the point (its R at 1 against 0 above): what the caster's shade leaves, 1 where it is the pixel's own.
    sunTap: (m, selfId) => {
      tapped = m;
      return sunTap(vecN(0, 0), vecN(1, 1), 0, selfId);
    },
    light,
  };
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
    const idsTexel = runShader(backend.ids(), 'idsTexel');
    const mapTexel = backend.mapTexel(true);
    const reads = lightReads(backend, true);
    const ids = new Map();
    for (const e of ENTITIES) {
      const texel = stored(idsTexel(wordsOf(e), false, 1));
      const selfId = reads.selfId(texel);
      assert.equal(selfId, gbufEntityId(e), `entity ${e}: the pixel's id`);
      ids.set(e, { selfId, map: stored(mapTexel(0.5, gbufEntityId(e), 1)) });
    }
    for (const a of ENTITIES) {
      for (const b of ENTITIES) {
        const own = reads.ownTexel(ids.get(b).map, ids.get(a).selfId);
        assert.equal(own, a === b, `entity ${a}'s pixel under entity ${b}'s caster: ${a === b ? 'its own' : 'another\'s'}`);
        // The shade it leaves: none from its own caster, all of an opaque other's.
        assert.equal(reads.sunTap(ids.get(b).map, ids.get(a).selfId), a === b ? 1 : 0, `entity ${a} under ${b}: the shade`);
      }
    }
  });

  test(`${backend.name}: the self-shadow counts only the pixel's own entity's heights, past 65 535 too`, () => {
    const idsTexel = runShader(backend.ids(), 'idsTexel');
    const { selfId } = lightReads(backend, true);
    // The self-shadow's march compares each texel it crosses (g, gi) with the pixel's id; both its forms do.
    const compares = ['steps', 'everyCell'].map((march) => {
      const lines = backend.light(true, march).split('\n').filter((l) => /abs\(floor\((g|gi)\.r \* 255\.0/.test(l));
      assert.equal(lines.length, 1, `the march by ${march}`);
      return lines[0];
    });
    for (const line of compares) {
      const v = /\((g|gi)\.r/.exec(line)[1];
      const other = toJs(/if \((abs\(.*\) > 0\.5)\)/.exec(line)[1]);
      const skips = new Function('scope', v, 'selfId', `with (scope) { return ${other}; }`);
      for (const a of ENTITIES) {
        const mine = selfId(stored(idsTexel(wordsOf(a), false, 1)));
        for (const b of ENTITIES) {
          const texel = stored(idsTexel(wordsOf(b), false, 1));
          assert.equal(skips(SCOPE, texel, mine), a !== b, `${v}: entity ${a}'s march over entity ${b}'s texel`);
        }
      }
    }
  });

  test(`${backend.name}: a wall's own pixels and a caster's opacity under the wide ids`, () => {
    const idsTexel = runShader(backend.ids(), 'idsTexel');
    const reads = lightReads(backend, true);
    // OL-4: the wall's code keeps its 16-bit low id (gbufIdLow); the light pass compares it with the pixel's low part.
    const owner = /} else if \((selfId > 0\.5 && abs\(owner - .*\) < 0\.5)\) \{/.exec(reads.light);
    assert.ok(owner, 'the wall owner compare');
    const ownWall = new Function('scope', 'owner', 'selfId', `with (scope) { return ${toJs(owner[1])}; }`);
    for (const e of ENTITIES) {
      const id = reads.selfId(stored(idsTexel(wordsOf(e), false, 1)));
      assert.equal(ownWall(SCOPE, gbufIdLow(e), id), true, `entity ${e}: its own wall`);
      assert.equal(ownWall(SCOPE, gbufIdLow(e + 1), id), false, `entity ${e}: the next one's wall`);
    }
    // A caster's opacity keeps 16 steps in the wide maps: what a tap leaves is within half a step of 1 - opacity.
    const mapTexel = backend.mapTexel(true);
    for (const opacity of [0, 0.25, 0.5, 0.7, 1]) {
      const left = reads.sunTap(stored(mapTexel(0.5, gbufEntityId(MAX_ENTITY), opacity)), gbufEntityId(3));
      assert.ok(Math.abs(left - (1 - opacity)) <= 0.5 / 15 + 1e-6, `opacity ${opacity}: leaves ${left}`);
    }
  });

  test(`${backend.name}: under 65 536 entities the light pass, the maps' texels and the ids are what they were`, () => {
    const narrow = backend.light(false);
    assert.ok(!/\* 65536\.0 - selfId|ids\.b \* 255\.0 \+ 0\.5\) \/ 2\.0|\/ 16\.0\) \/ 15\.0|65535\.0/.test(narrow), 'no high part read');
    assert.ok(!/WIDEIDS/.test(narrow), 'no mark left');
    const idsTexel = runShader(backend.ids(), 'idsTexel');
    const mapTexel = backend.mapTexel(false);
    const reads = lightReads(backend, false);
    for (const e of [0, 5, 1000, 65534]) {
      const texel = stored(idsTexel(wordsOf(e), true, 1));
      // The old texel: R·256 + G the id, B the self-shadow bit alone.
      assert.equal(Math.round(texel.r * 255) * 256 + Math.round(texel.g * 255), (e % 65535) + 1, `entity ${e}: R, G`);
      assert.equal(Math.round(texel.b * 255), 1, `entity ${e}: B`);
      assert.equal(reads.selfId(texel), e + 1);
      const map = stored(mapTexel(0.5, e + 1, 0.7));
      assert.equal(Math.round(map.g * 255), Math.round(0.7 * 255), `entity ${e}: 8 bits of opacity`);
      assert.equal(Math.round(map.b * 255) * 256 + Math.round(map.a * 255), e + 1, `entity ${e}: B, A`);
      assert.equal(reads.ownTexel(map, e + 1), true);
    }
  });
}
