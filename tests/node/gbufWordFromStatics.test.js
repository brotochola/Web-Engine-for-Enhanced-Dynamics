// E-455 step 3: an indexed sprite program that reads the G-buffer words takes a statics frame's word from the slot's
// statics row (spriteIndexed.js gbufWordFromStaticsGlsl; its WGSL twin; applied by glProgramFrom and
// instancedSpriteIndexedGpuProgram): every read of the word goes through weedGbufWord, set from the instance's word or,
// where the instance carries GBUF_STATICS_MARK, from the statics row's last lane; the band and the foot stay the
// instance's. A shader that is not indexed, or reads no words, is left as it is; a second pass changes nothing.
// N-699: the WGSL programs run on the CPU (tests/helpers/spriteRun.mjs): a marked instance whose statics row carries the
// word draws as the same instance carrying the word itself. WebGL has no CPU run: the GLSL rewrite is the WGSL's twin
// (the same replaces), so its programs are held by what they declare, and by the one hazard GLSL alone has.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readEngineShader } from './engineShaderSources.mjs';
import {
  GBUF_STATICS_MARK, gbufWordFromStaticsGlsl, gbufWordFromStaticsWgsl, spriteIndexedVertex, spriteIndexedWgsl,
} from '../../src/render/spriteIndexed.js';
import { faceMapVertex, faceMapWgsl, gbufAttributeGlsl, gbufAttributeWgsl } from '../../src/render/faceMap.js';
import { pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { GBUF_FLAGS, GBUF_FOOT_NONE, GBUF_STATICS_HIGH_SHIFT, gbufIdHigh, gbufWord } from '../../src/render/gbufWord.js';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { wgslEntry } from '../helpers/wgslRun.mjs';
import { spriteGlslVertexRun, spriteVertexRun, staticsRow } from '../helpers/spriteRun.mjs';

const spriteVert = readEngineShader('instancedSprite.vert.glsl');
const spriteWgsl = readEngineShader('instancedSprite.wgsl');

/** Entity 70 000 (its id's high part 1), lying on the floor, unshaded, its self-shadow on: bits the programs act on. */
const ENTITY = 70000;
const WORD = gbufWord(ENTITY, GBUF_FLAGS.FLOOR | GBUF_FLAGS.UNSHADED, 1);
const HIGH = gbufIdHigh(ENTITY);
const BAND = 3;

/**
 * mainVert for one instance: `marked`, the batch's mark with the word in its statics row's last lane (the id's high part
 * at GBUF_STATICS_HIGH_SHIFT, as gpuPack.c's keyed updates write it); otherwise the instance carrying the word itself
 * (its y the band plus the high part · 256, as writeGbufWords makes it). The band and the foot are the instance's either way.
 */
function wordRun(source, marked) {
  if (!marked) return spriteVertexRun(source, { aInstGbuf: [WORD, BAND + HIGH * 256, GBUF_FOOT_NONE] });
  const statics = staticsRow({});
  statics[11] = (WORD + HIGH * 2 ** GBUF_STATICS_HIGH_SHIFT) >>> 0;
  return spriteVertexRun(source, { aInstGbuf: [GBUF_STATICS_MARK, BAND, GBUF_FOOT_NONE] }, { statics });
}

/**
 * The y an output carries on: the G-buffer's vGbuf the band with the id's high part (its ids map keeps the whole id),
 * pixel depth's vDepthWord the band alone (N-185: the whole y read as the band put an entity past 65 534 in the front band).
 */
const passedY = (passes) => (passes === 'vDepthWord' ? BAND : BAND + HIGH * 256);

/** wordRun for a WebGL program (spriteGlslVertexRun). */
function wordRunGlsl(source, marked) {
  if (!marked) return spriteGlslVertexRun(source, {}, { inputs: { aInstGbuf: [WORD, BAND + HIGH * 256, GBUF_FOOT_NONE] } });
  const statics = staticsRow({});
  statics[11] = (WORD + HIGH * 2 ** GBUF_STATICS_HIGH_SHIFT) >>> 0;
  return spriteGlslVertexRun(source, {}, { inputs: { aInstGbuf: [GBUF_STATICS_MARK, BAND, GBUF_FOOT_NONE] }, statics });
}

test('E-455 step 3: the indexed GLSL programs read the word through weedGbufWord, the plain ones are left alone', () => {
  // `passes`: the output that carries the words on, as in the WGSL twins' test below.
  const cases = [
    ['the G-buffer pass (face map, indexed)', spriteIndexedVertex(faceMapVertex(spriteVert, { gbuf: true })), 'vGbuf'],
    ['a colour program with pixel depth (indexed first)', pixelDepthVertex(spriteIndexedVertex(spriteVert), { gbuf: true, faces: false, cull: 'none' }), 'vDepthWord'],
    ['a colour program taking the words (indexed first)', gbufAttributeGlsl(spriteIndexedVertex(spriteVert)), null],
  ];
  for (const [label, source, passes] of cases) {
    assert.equal(glslDeclarations(source).in.aInstGbuf, 'vec3', `${label}: reads the words`);
    const out = gbufWordFromStaticsGlsl(source);
    assert.notEqual(out, source, `${label}: rewritten`);
    assert.equal(glslDeclarations(out).in.aInstGbuf, 'vec3', `${label}: the words still an input`);
    // Run: a marked instance draws as the one that carries its word (a read of weedGbufWord or weedGbufY before main sets
    // them, from the statics, would read 0 there).
    const own = wordRunGlsl(out, false);
    assert.deepEqual(wordRunGlsl(out, true), own, `${label}: the statics row's word, as the instance's own`);
    if (passes) {
      assert.deepEqual(own[passes], [WORD, passedY(passes)], `${label}: the word, and the band (with the id's high part for the G-buffer)`);
      assert.equal(wordRunGlsl(source, true)[passes][0], GBUF_STATICS_MARK, `${label}: before the rewrite, the mark`);
    }
    assert.equal(gbufWordFromStaticsGlsl(out), out, `${label}: a second pass changes nothing`);
  }
  // Not indexed, or no words: as it is.
  const plain = faceMapVertex(spriteVert, { gbuf: true });
  assert.equal(gbufWordFromStaticsGlsl(plain), plain, 'a plain instanced program');
  const noWords = spriteIndexedVertex(spriteVert);
  assert.equal(gbufWordFromStaticsGlsl(noWords), noWords, 'an indexed program without words');
  assert.equal(GBUF_STATICS_MARK + 0.5, -1.5, 'the mark under every word (an id + 1 and flags, never negative)');
});

test('E-455 step 3: the indexed WGSL programs read the word through weedGbufWord, the plain ones are left alone', () => {
  // `passes`: the output that carries the words on (the G-buffer's vGbuf, pixel depth's vDepthWord); a colour program
  // that takes the words without reading them draws the same either way.
  for (const [label, source, passes] of [
    ['the G-buffer pass (face map, indexed)', spriteIndexedWgsl(faceMapWgsl(spriteWgsl, { gbuf: true })), 'vGbuf'],
    ['a colour program with pixel depth (indexed first)', pixelDepthWgsl(gbufAttributeWgsl(spriteIndexedWgsl(spriteWgsl)), { gbuf: true }), 'vDepthWord'],
    ['a colour program taking the words', spriteIndexedWgsl(gbufAttributeWgsl(spriteWgsl)), null],
  ]) {
    assert.equal(wgslEntry(source, 'mainVert').inputs.aInstGbuf.type, 'vec3<f32>', `${label}: reads the words`);
    const out = gbufWordFromStaticsWgsl(source);
    // A marked instance draws as the one that carries its word: every read of the word, and of y, takes the statics'.
    const own = wordRun(out, false);
    assert.deepEqual(wordRun(out, true), own, `${label}: the statics row's word, as the instance's own`);
    if (passes) {
      assert.deepEqual(own[passes], [WORD, passedY(passes)], `${label}: the word, and the band (with the id's high part for the G-buffer)`);
      assert.equal(wordRun(source, true)[passes][0], GBUF_STATICS_MARK, `${label}: before the rewrite, the mark`);
    }
    assert.equal(gbufWordFromStaticsWgsl(out), out, `${label}: a second pass changes nothing`);
  }
  const plain = faceMapWgsl(spriteWgsl, { gbuf: true });
  assert.equal(gbufWordFromStaticsWgsl(plain), plain, 'a plain instanced program');
});
