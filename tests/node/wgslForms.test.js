// N-691: every WGSL module the renderer builds, the files of src/shaders as it holds them and the forms its rewrites
// make of them, parses as WebGPU's parser will (wgsl_reflect: a syntax error throws), and each of its vertex and fragment
// entries runs once on the CPU over zero inputs with no error (an unknown name or function on the path it takes). The
// browser compiles them too (tests/bench/spriteIndexedCompileCheck.mjs); this is the check no GPU is needed for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { faceMapWgsl } from '../../src/render/faceMap.js';
import { lampMapColumnsWgsl, lampMapWgsl } from '../../src/render/lampShadowMap.js';
import { latheLampWgsl, latheSunWgsl } from '../../src/render/latheShadowMap.js';
import { lightEdgesWgsl } from '../../src/render/lightEdges.js';
import { gbufDepthWgsl, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { pixelSnapWgsl } from '../../src/render/pixelSnap.js';
import { spriteIndexedWgsl, spriteRowsWgsl } from '../../src/render/spriteIndexed.js';
import { sunMapColumnsWgsl, sunMapWgsl } from '../../src/render/sunShadowMap.js';
import { volumeLampWgsl, volumeMapWgsl } from '../../src/render/volumeShadowMap.js';
import { runWgsl, wgslEntries } from '../helpers/wgslRun.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const FILES = fs.readdirSync(new URL('../../src/shaders/', import.meta.url)).filter((name) => name.endsWith('.wgsl'));
const sprite = readEngineShader('instancedSprite.wgsl');
const shadow = readEngineShader('instancedSpriteShadow.wgsl');
const mesh = readEngineShader('meshUvFill.wgsl');
const casterRows = (light) => spriteIndexedWgsl(shadow, { shadow: true, casterRows: true, light });

/** The forms the rewrites make, by a name for the messages. */
const FORMS = {
  'sprite, indexed': () => spriteIndexedWgsl(sprite),
  'sprite, by row': () => spriteRowsWgsl(spriteIndexedWgsl(sprite), 4096),
  'shadow, indexed': () => spriteIndexedWgsl(shadow, { shadow: true }),
  'shadow, caster rows': () => casterRows(false),
  'shadow, lamp rows': () => casterRows(true),
  'face map': () => faceMapWgsl(sprite),
  'face map, words': () => faceMapWgsl(sprite, { gbuf: true }),
  'face map, unshaded': () => faceMapWgsl(sprite, { gbuf: true, unshaded: true, unshadedMask: true }),
  'pixel depth': () => pixelDepthWgsl(sprite),
  'pixel depth, faces': () => pixelDepthWgsl(spriteIndexedWgsl(sprite), { faces: true, cull: 'flat' }),
  'pixel depth, heights': () => pixelDepthWgsl(spriteIndexedWgsl(sprite), { faces: true, cull: 'heights', plainEdge: true }),
  'G-buffer depth': () => gbufDepthWgsl(spriteIndexedWgsl(faceMapWgsl(sprite, { gbuf: true }))),
  'G-buffer depth, by row': () => spriteRowsWgsl(gbufDepthWgsl(spriteIndexedWgsl(faceMapWgsl(sprite, { gbuf: true }))), 4096),
  'sun map': () => sunMapWgsl(shadow),
  'sun map, caster rows': () => sunMapWgsl(casterRows(false)),
  'sun map columns': () => sunMapColumnsWgsl(casterRows(false)),
  'lamp map': () => lampMapWgsl(shadow),
  'lamp map, caster rows': () => lampMapWgsl(casterRows(true)),
  'lamp map columns': () => lampMapColumnsWgsl(casterRows(true)),
  'lathe, sun': () => latheSunWgsl(casterRows(false)),
  'lathe, lamps': () => latheLampWgsl(casterRows(true)),
  'volume map': () => volumeMapWgsl(mesh),
  'volume map, lamps': () => volumeLampWgsl(mesh),
  'pixel snap': () => pixelSnapWgsl(sprite),
};

/**
 * Entries that are parsed but not run over zero inputs: the interpreter needs their real tables to take a path at all
 * (out-of-range reads are its errors, not the shader's), and a test of their own runs them with those tables.
 */
const PARSED_ONLY = {
  'meshUvFill.wgsl mainVert': 'reads its pose table past a 1x1 texture (meshUvVerts.test.js has its poses)',
  'volume map mainVert': 'the mesh vertex: its pose table',
  'volume map, lamps mainVert': 'the mesh vertex: its pose table',
  'lightingBasic.wgsl mainFrag': 'needs its lights table and tiles (sunShadowMap.test.js runs it with them)',
};

function check(name, source) {
  const entries = wgslEntries(source);
  assert.ok(entries.vertex.length + entries.fragment.length + entries.compute.length > 0, `${name}: an entry`);
  for (const entry of [...entries.vertex, ...entries.fragment]) {
    if (PARSED_ONLY[`${name} ${entry}`]) continue;
    assert.doesNotThrow(() => runWgsl(source, entry), `${name}: ${entry} runs`);
  }
}

test('every WGSL file of src/shaders parses, and its entries run', () => {
  assert.ok(FILES.length >= 15, `${FILES.length} files`);
  for (const file of FILES) {
    // The decal stamp's vertex module takes its output struct from the fragment's file: the renderer joins the two
    // (pixi/decalStamps.js), and so does this. The fragment's file declares no binding of its own: it runs joined.
    if (file === 'decalStampFrag.wgsl') continue;
    if (file === 'decalStamp.wgsl') check(file, `${readEngineShader(file)}\n${readEngineShader('decalStampFrag.wgsl')}`);
    else check(file, readEngineShader(file));
  }
});

test('every form the rewrites make parses, and its entries run', () => {
  for (const [name, make] of Object.entries(FORMS)) check(name, make());
});
