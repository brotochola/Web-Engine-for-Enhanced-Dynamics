/** DX-FACES: what a decoration says about its face, what the shaders are made of, on the real sources. */
// N-691: the shaders are checked by what they do or declare, not by how their lines are written. The WGSL forms run on
// the CPU (wgslRun.mjs: mainVert for an instance, the face pass's fragments for a pixel, a module's function through an
// entry added for it); WebGL has no CPU run, so a GLSL twin's interface is reflected (glslDeclarations.mjs), a small GLSL
// function of numbers runs as JS (glslFunction below), and the lines its WGSL twin runs are left to that run.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { HEIGHT_UNITS, decodeOctahedral, encodeOctahedral, twinTexels } from '../../src/render/spriteMaps.js';
import {
  FACE_CODE_SCALE,
  FACE_FLAT_CODE,
  FACE_IDS_SELF,
  FACE_K_BIT,
  FACE_Z_MAX_CODE,
  lightingSource,
  decodeFaceNormal,
  encodeFaceHeight,
  encodeFaceNormal,
  faceFragmentGlsl,
  faceGbufFragment,
  faceMapVertex,
  faceMapWgsl,
  gbufAttributeWgsl,
  resolveFaces,
} from '../../src/render/faceMap.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { twinGlsl, twinPresent, twinWgsl, twinZ } from '../../src/render/twinTexel.js';
import { MAPS_HEIGHTS, MAPS_RELIEF, MAPS_TWIN, MAPS_UNSHADED } from '../../src/render/mapsTable.js';
import { GBUF_FLAGS, GBUF_FOOT_NONE, SPRITE_NORMALS, gbufIdHigh, gbufWord } from '../../src/render/gbufWord.js';
import { depthFootCode, depthFootY, pixelDepthValue, turnFrameNormal } from '../reference/renderMathJs.mjs';
import { pixelDepthFragment, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { sunMapColumnsVertex, sunMapColumnsWgsl } from '../../src/render/sunShadowMap.js';
import { lampMapColumnsVertex, lampMapColumnsWgsl } from '../../src/render/lampShadowMap.js';
import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { buildPoolScene } from '../helpers/poolScene.mjs';
import { floatBits, runWgsl, wgslEntry, wgslReflect, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const TWIN_GLSL = twinGlsl('heightAndNormal');
const TWIN_WGSL = twinWgsl('heightAndNormal');

const shader = readEngineShader;

const angleDeg = (a, b) => (Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI;

// ---- N-691: the runs ----

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** The texture table's three texels of a w x h frame (frameBase.js): its size, the whole page, its trim, `base` the third's zw. */
const frameTable = (w, h, base = [0, 0]) => wgslTexture(3, 1, new Float32Array([w, h, 0, 0, 1, 1, 0, 0, w, h, base[0], base[1]]));
/** A face row's code as its tile offset carries it: code / FACE_CODE_SCALE in a float32 (gpuPack.c TILE_OFF_SCALE). */
const rowCode = (code) => Math.fround(code / FACE_CODE_SCALE);
const f32Bits = (f) => new Uint32Array(new Float32Array([f]).buffer)[0];
/** An instance: a 10 x 20 frame's top left at (100, 50), unturned, white (its tint a u32), no words of its own. */
const INSTANCE = {
  aQuad: [0, 0], aInstXY: [100, 50], aInstScale: [1, 1], aInstAnchor: [0, 0], aInstRotCS: [1, 0], tint: 0xffffffff,
  aInstTexId: 0, aInstTileInv: [0, 0], aInstTileOff: [0, 0], aInstGbuf: [0, 0, GBUF_FOOT_NONE],
};
/** Where an instance goes that a program does not draw: off the target. */
const OFF_TARGET = [2, 2, 2, 1];

/**
 * mainVert of a face module, plain or indexed (spriteIndexedWgsl: the instance's statics then come from its row 0), for
 * one corner (aQuad) of one instance; `marks` its frame's in the maps table (its window at the twin page's (1, 1)).
 * @returns {Record<string, number|number[]>} its outputs by name
 */
function vertexRun(source, instance = {}, { faceSpace = [1, 1, 0, 0], frame = frameTable(10, 20), marks = 0 } = {}) {
  const declared = wgslEntry(source, 'mainVert').inputs;
  const i = { ...INSTANCE, ...instance };
  const resources = {
    uTexLut: frame,
    uMapsLut: wgslTexture(1, 1, new Float32Array([1, 1, marks, 0])),
    uniforms: { uFaceSpace: faceSpace },
    globalUniforms: { uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY },
    localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, 1] },
  };
  if (declared.aInstSlot) {
    // The statics in the queue's row order, three vec4<u32> a row (spriteIndexedWgsl's reads).
    resources.uStatics = new Uint32Array([
      f32Bits(i.aInstScale[0]), f32Bits(i.aInstScale[1]), f32Bits(i.aInstAnchor[0]), f32Bits(i.aInstAnchor[1]),
      0, i.tint, f32Bits(i.aInstTexId), f32Bits(i.aInstTileInv[0]),
      f32Bits(i.aInstTileInv[1]), f32Bits(i.aInstTileOff[0]), f32Bits(i.aInstTileOff[1]), 0,
    ]);
  }
  const inputs = { ...i, aInstTintBits: floatBits(i.tint), aInstSlot: 0 };
  return runWgsl(source, 'mainVert', Object.fromEntries(Object.entries(inputs).filter(([name]) => name in declared)), resources).out;
}

/**
 * A twin page of 3 x 3 texels as spriteMaps.js writes them (twinTexels), every one opaque: its height (px, or a function of
 * the texel's column) and its normal.
 */
function twinPage(height, normal = [0, 0, 1]) {
  const at = typeof height === 'function' ? height : () => height;
  const heights = Float32Array.from({ length: 9 }, (_, p) => at(p % 3));
  const normals = Float32Array.from({ length: 27 }, (_, k) => normal[k % 3]);
  const texels = twinTexels(heights, normals, new Uint8Array(9).fill(1), 3, 3);
  return wgslTexture(3, 3, Float32Array.from(texels, (b) => b / 255));
}

/** A frame's window in the twin page (its centre texel) with its marks (mapsTable.js MAPS_*), as the vertex hands it on. */
const win = (marks) => [1, 1, marks, 0];

/** An entity's words (gbufWord.js): its normals (SPRITE_NORMALS) and its surface, lying on the floor or standing. */
const words = (normals = SPRITE_NORMALS.AUTO, floor = false) => [gbufWord(4, normals | (floor ? GBUF_FLAGS.FLOOR : 0), 0), 0];

/** A face module's fragment `entry` for one pixel of a 1 x 1 frame (its texture's alpha `alpha`), over a plain sprite's varyings. */
function pixelRun(source, entry, vary = {}, { alpha = 1, page, faceSpace = [1, 1, 0, 0] } = {}) {
  const resources = { uTexture: wgslTexture(1, 1, new Float32Array([1, 1, 1, alpha])), uniforms: { uFaceSpace: faceSpace } };
  if (page) resources.uMaps = page;
  const base = { vColor: [1, 1, 1, 1], vAtlasUV: [0, 0, 1, 1], vPlace: [0.5, 0.5], vNormalTurn: [1, 0, 1, 1], vMapScale: 1 };
  return runWgsl(source, entry, { ...base, ...vary }, resources);
}

const bytes = (texel) => Array.from(texel, (v) => Math.round(v * 255));

/** A face row (normal up) of height z and innerZ k run at its position, where its plane adds nothing: the vertex's outputs. */
const faceHeightRead = (source, z, k) => vertexRun(source, { aInstTileOff: [rowCode(encodeFaceNormal(0, 0, 1)), rowCode(encodeFaceHeight(z, k))] });

/** A face texel's normal bytes, height (px) and k bit, read as the light pass reads them (its faceHeight's runs agree below). */
function faceParts(texel) {
  const [r, g, b, a] = bytes(texel);
  const q = b * 256 + a;
  return { oct: [r, g], z: (q % FACE_K_BIT) / 8, k: q >= FACE_K_BIT };
}

/** Runs `call`, a vec4<f32> expression of `args` (each a vec4<f32>, by name), through a fragment entry added to `source`. */
function wgslCall(source, call, args) {
  const params = Object.keys(args).map((name, i) => `@location(${i}) ${name}: vec4<f32>`).join(', ');
  const entry = `\n@fragment\nfn weedTestCall(${params}) -> @location(0) vec4<f32> {\n  return ${call};\n}\n`;
  return runWgsl(source + entry, 'weedTestCall', args).out;
}

/** The vertex outputs a WGSL module's VertexOut interpolates flat (one value an instance). */
function flatOutputs(source) {
  const members = wgslReflect(source).getStructInfo('VertexOut').members;
  return new Set(members.filter((m) => m.attributes?.some((a) => a.name === 'interpolate' && a.value === 'flat')).map((m) => m.name));
}

/** A GLSL vector for glslFunction: its components in an array, read by name (.x .. .w, .r .. .a). */
function vec(...parts) {
  const v = parts.flatMap((p) => (typeof p === 'object' ? [...p] : [p]));
  for (const names of ['xyzw', 'rgba']) [...names].forEach((n, k) => Object.defineProperty(v, n, { get: () => v[k] }));
  return v;
}

/**
 * A GLSL function of numbers and vectors' components as JS, so it runs on the CPU (WebGL has no CPU run): its
 * declarations `let`, its casts, unsigned literals and built-ins JS's, a vector a `vec`. `inputs`: the stage's inputs it
 * reads, by name, passed before its parameters. Enough for the face texel, its readers and the ids texel; anything else
 * throws as it is compiled or run. Its numbers are doubles: where the GPU's f32 rounds, the WGSL twin's run shows it.
 */
function glslFunction(source, name, inputs = []) {
  const found = new RegExp(`\\n\\w+ ${name}\\(([^)]*)\\) \\{\\n([\\s\\S]*?)\\n\\}`).exec(source);
  assert.ok(found, `the GLSL has a function ${name}`);
  const params = found[1].split(',').map((p) => p.trim().split(/\s+/).pop());
  const body = found[2]
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\b(?:float|u?int|bool|vec[234]) (\w+) =/g, 'let $1 =')
    .replace(/\b(\d+)u\b/g, '$1')
    .replace(/\bu?int\(/g, 'Math.trunc(')
    .replace(/\bfloat\(/g, 'Number(')
    .replace(/(?<![\w.])floor\(/g, 'Math.floor(');
  const run = new Function('vec2', 'vec3', 'vec4', 'clamp', 'mod', 'max', 'min', ...inputs, ...params, body);
  const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);
  const mod = (x, y) => x - y * Math.floor(x / y);
  return (...args) => run(vec, vec, vec, clamp, mod, Math.max, Math.min, ...args);
}

// N-271: 12 bits a component, so that pieces anchored apart on one wall keep one plane in the depth.
test('a normal comes back within a tenth of a degree, whichever way it looks, and no code has a zero half', () => {
  const out = [0, 0, 0];
  let seed = 7;
  const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < 20000; i++) {
    const v = [r(), r(), r()];
    const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    const n = v.map((c) => c / len);
    const code = encodeFaceNormal(n[0], n[1], n[2]);
    assert.ok(code >>> 12 > 0 && (code & 4095) > 0 && code < 1 << 24, `code ${code} would read as no face`);
    assert.ok(angleDeg(n, decodeFaceNormal(code, out)) < 0.1, `${n} came back as ${out}`);
  }
});

test('walls on the axes and at 45 degrees come back exact', () => {
  const s = Math.SQRT1_2;
  const out = [0, 0, 0];
  for (const n of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [s, s, 0], [-s, s, 0], [s, -s, 0], [-s, -s, 0]]) {
    decodeFaceNormal(encodeFaceNormal(n[0], n[1], n[2]), out);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(out[i] - n[i]) < 1e-12, `${n}: ${out}`);
  }
});

test('a normal need not be unit length, and a zero one is no face', () => {
  assert.equal(encodeFaceNormal(0, 0, 0), 0);
  assert.equal(encodeFaceNormal(3, 4, 0), encodeFaceNormal(0.6, 0.8, 0));
});

// DX-FACEDEPTH, N-271: 21 bits of height in 1/64 px (32 767 px) and innerZ in the top 3, clamped to 0..7.
test('a height is kept in 64ths of a px in 21 bits, the face\'s innerZ in the top 3', async () => {
  const { decodeFaceHeight, FACE_INNER_Z_SHIFT, FACE_Z_HEIGHT_MAX_CODE } = await import('../../src/render/faceMap.js');
  assert.equal(encodeFaceHeight(0), 0);
  assert.equal(encodeFaceHeight(1.25), 80);
  assert.equal(encodeFaceHeight(-3), 0);
  assert.equal(encodeFaceHeight(1e6), FACE_Z_HEIGHT_MAX_CODE);
  assert.equal(encodeFaceHeight(1.25, 3), (3 << FACE_INNER_Z_SHIFT) | 80);
  assert.equal(encodeFaceHeight(1.25, 9) >>> FACE_INNER_Z_SHIFT, 7, 'innerZ past 7 is 7');
  assert.equal(encodeFaceHeight(1.25, -4), 80, 'a negative innerZ (an attached piece\'s) is 0 on a face');
  assert.deepEqual(decodeFaceHeight(encodeFaceHeight(109.8, 2)), { height: 109.796875, innerZ: 2 });
  assert.ok(encodeFaceHeight(1e6, 7) < 1 << 24, 'a code is exact in a float32');
});

// DX-BARRIOS: no lighting.faces: a scene's light can take faces where it is lit (whether any decoration carries a
// normal is DecorationPool.facesInUse); no wrap, gain or sunDirect (Sun.skyLight).
test('resolveFaces: a lit scene\'s light takes faces, walls or not; an unlit one does not; no wrap, gain or sunDirect', () => {
  assert.deepEqual(resolveFaces(null), { enabled: false, heightScaleY: 1 });
  assert.equal(resolveFaces({ enabled: false }).enabled, false);
  assert.equal(resolveFaces({ enabled: true }).enabled, true);
  assert.equal(resolveFaces({ enabled: true, walls: true }).enabled, true, 'a scene with walls keeps them');
  // A scene may still carry the retired key (it is told so, and it stays in its config): nothing reads it.
  assert.equal(resolveFaces({ enabled: true, raycasted: true }).enabled, true, 'lighting.raycasted is not read');
  const on = resolveFaces({ enabled: true, faces: { enabled: false, wrap: 0.5 } });
  assert.equal(on.enabled, true, 'the old switch is not read');
  assert.deepEqual(Object.keys(on).sort(), ['enabled', 'heightScaleY']);
});

// DX-BARRIOS: a decoration with a normal turns the faces-in-use word on, for good; one without leaves it.
test('the first decoration with a face normal turns faces on, and nothing turns them off', async () => {
  buildPoolScene({ decorations: 8 });
  assert.equal(DecorationPool.facesInUse(), false);
  const plain = DecorationPool.spawn({ x: 1, y: 1 });
  assert.equal(DecorationPool.facesInUse(), false, 'no normal, no faces');
  DecorationPool.spawn({ x: 2, y: 2, faceNormalX: 0, faceNormalY: 0, faceNormalZ: 0 });
  assert.equal(DecorationPool.facesInUse(), false, 'a zero normal is no face');
  const face = DecorationPool.spawn({ x: 3, y: 3, faceNormalX: 0, faceNormalY: 1, faceNormalZ: 0, faceHeight: 10 });
  assert.equal(DecorationPool.facesInUse(), true);
  DecorationPool.despawn(face);
  DecorationPool.despawn(plain);
  assert.equal(DecorationPool.facesInUse(), true, 'for good');
});

test('without faces the light pass is the old one: no face code left in either shader', () => {
  const faceNames = (names) => names.filter((n) => n.startsWith('uFace') || n.startsWith('uSunMap'));
  const glsl = shader('lightingBasic.frag.glsl');
  const glOff = lightingSource(glsl, { faces: false, sunMap: false });
  const glOn = lightingSource(glsl, { faces: true, sunMap: false });
  assert.deepEqual(faceNames(Object.keys(glslDeclarations(glOff).uniform)), [], 'GLSL: no face or sun map uniform');
  assert.equal(glslDeclarations(glOff).functions.faceLight, undefined, 'GLSL: no faceLight');
  assert.equal(glslDeclarations(glOn).uniform.uFaceMap, 'sampler2D', 'GLSL: the face map with faces');
  const wgsl = shader('lightingBasic.wgsl');
  const wOff = lightingSource(wgsl, { faces: false, sunMap: false });
  const wOn = lightingSource(wgsl, { faces: true, sunMap: false });
  const resources = wgslResources(wOff);
  const members = Object.keys(wgslStruct(wOff, resources.uniforms.type));
  assert.deepEqual(faceNames([...Object.keys(resources), ...members]), [], 'WGSL: no face or sun map binding or uniform');
  assert.ok(!wgslReflect(wOff).functions.some((f) => f.name === 'faceLight'), 'WGSL: no faceLight');
  assert.equal(wgslResources(wOn).uFaceMap?.type, 'texture_2d<f32>', 'WGSL: the face map with faces');
  // N-691: kept pin: a flag's mark left uncut is a comment to either compiler, so no declaration or run shows it.
  for (const text of [glOff, glOn, wOff, wOn]) assert.doesNotMatch(text, /#if|#endif/);
});

test('the face map is made from every sprite vertex shader the batch uses', () => {
  // GLSL: the face's outputs in every form, flat where one value holds for the instance (their lines' WGSL twins run).
  const vert = faceMapVertex(shader('instancedSprite.vert.glsl'));
  for (const [form, v] of [['plain', vert], ['indexed', spriteIndexedVertex(vert)]]) {
    const d = glslDeclarations(v);
    assert.deepEqual([d.uniform.uFaceSpace, d.out.vFaceOct, d.out.vFaceZ], ['vec4', 'vec2', 'float'], form);
    assert.ok(d.flat.has('vFaceOct') && !d.flat.has('vFaceZ'), `${form}: the normal flat, the height across the quad`);
  }
  assert.throws(() => faceMapVertex('void main() {\n}\n'), /vPlace/);
  // WGSL: the same outputs and the fragment entry, in every form.
  const plain = faceMapWgsl(shader('instancedSprite.wgsl'));
  const indexed = spriteIndexedWgsl(plain);
  for (const [form, w] of [['plain', plain], ['indexed', indexed]]) {
    assert.equal(wgslEntry(w, 'mainFragFace').stage, 'fragment', form);
    const { outputs } = wgslEntry(w, 'mainVert');
    assert.deepEqual([outputs.vFaceOct, outputs.vFaceZ], [{ at: 6, type: 'vec2<f32>' }, { at: 7, type: 'f32' }], form);
    assert.ok(flatOutputs(w).has('vFaceOct') && !flatOutputs(w).has('vFaceZ'), form);
  }
  // The indexed form reads its instance from the statics and gives the plain form's every output: a face's plane at a
  // corner off its position included.
  const wall = {
    aQuad: [1, 1], aInstScale: [2, 1], aInstAnchor: [0.5, 1],
    aInstTileOff: [rowCode(encodeFaceNormal(0, 1, 0)), rowCode(encodeFaceHeight(40, 3))],
  };
  const out = vertexRun(plain, wall);
  assert.deepEqual(vertexRun(indexed, wall), out);
  assert.notEqual(out.vFaceZ, 0, 'a face');
  assert.throws(() => faceMapWgsl('struct S {}\n'), /uTileWorld/);
});

test('the height scale of the shaders is the encoder\'s', () => {
  // N-271: a face's code reaches the vertex as code / 65536 in a float32 (gpuPack.c TILE_OFF_SCALE), which it reads back
  // whole; its height is the low 21 bits in 1/64 px, innerZ above them. At the face's own position (where its plane adds
  // nothing), plain and indexed. (The GLSL vertex's lines take the same constants of faceMap.js.)
  // (Codes of 2^23 and up, innerZ 4 to 7: the test after this one, N-698.)
  const plain = faceMapWgsl(shader('instancedSprite.wgsl'));
  const indexed = spriteIndexedWgsl(plain);
  for (const [z, k] of [[100, 0], [100, 5], [0.015625, 3], [32767.984375, 3], [3.2, 1]]) {
    const { vFaceZ } = faceHeightRead(plain, z, k);
    assert.ok(Math.abs(vFaceZ - z) <= 1 / 128, `plain ${z}, ${k}: ${vFaceZ}`);
    assert.equal(faceHeightRead(indexed, z, k).vFaceZ, vFaceZ, `indexed ${z}, ${k}`);
  }
  // The face texel keeps a height in eighths of a px (faceTexel), which the light pass reads back (faceHeight): each
  // writer's run read by each reader's, both languages (the GLSL ones as JS), within an eighth.
  const glslWrite = glslFunction(faceFragmentGlsl(shader('faceMap.frag.glsl')), 'faceTexel');
  const glslRead = glslFunction(lightingSource(shader('lightingBasic.frag.glsl'), { faces: true, sunMap: false }), 'faceHeight');
  const light = lightingSource(shader('lightingBasic.wgsl'), { faces: true, sunMap: false });
  const wgslRead = (texel) => wgslCall(light, 'vec4<f32>(faceHeight(face), 0.0, 0.0, 0.0)', { face: texel })[0];
  for (const z of [0, 0.125, 12.5, 409.6, 4095.875]) {
    const texel = pixelRun(plain, 'mainFragFace', { vFaceOct: [0.5, 0.5], vFaceZ: z }).out;
    const glTexel = glslWrite(vec(0.5, 0.5), z, false);
    assert.deepEqual(bytes(glTexel), bytes(texel), `${z}: one texel in both languages`);
    for (const read of [wgslRead(texel), glslRead(vec(glTexel)), faceParts(texel).z]) {
      assert.ok(Math.abs(read - z) < 1 / 8, `${z}: read back as ${read}`);
    }
  }
  // 15 bits of height (FACE_Z_MAX_CODE eighths at most), the top bit a sprite's own normal (FACE_K_BIT), which the reader
  // leaves out of the height: both languages.
  for (const [z, k] of [[5000, false], [5000, true], [12.5, true]]) {
    const w = wgslCall(plain, 'faceTexel(a.xy, a.z, a.w > 0.5)', { a: [0.5, 0.5, z, k ? 1 : 0] });
    const g = glslWrite(vec(0.5, 0.5), z, k);
    assert.deepEqual(bytes(g), bytes(w), `${z}, ${k}`);
    assert.deepEqual(faceParts(w), { oct: [128, 128], z: Math.min(z * 8, FACE_Z_MAX_CODE) / 8, k }, `${z}, ${k}`);
    assert.equal(wgslRead(w), faceParts(w).z);
    assert.equal(glslRead(vec(g)), faceParts(w).z);
  }
  // DX-MAPS: a twin texel's height is in spriteMaps.js's units (twinTexel.js twinZ) as twinTexels writes it, in both
  // languages and on the CPU.
  const heights = [0, 12.5, 409.6, 0.3];
  const texels = twinTexels(new Float32Array(heights), new Float32Array(12).fill(1), new Uint8Array(4).fill(1), 4, 1);
  heights.forEach((h, i) => {
    const m = Array.from(texels.slice(i * 4, i * 4 + 4), (b) => b / 255);
    const cpu = twinZ(texels, i * 4);
    assert.ok(Math.abs(cpu - h) <= 0.5 / HEIGHT_UNITS, `${h}: ${cpu}`);
    assert.equal(wgslCall(TWIN_WGSL, 'vec4<f32>(twinZ(m), 0.0, 0.0, 0.0)', { m })[0], cpu, `${h}: WGSL`);
    assert.equal(glslFunction(TWIN_GLSL, 'twinZ')(vec(m)), cpu, `${h}: GLSL`);
  });
  // N-257: a frame's own heights where it has them (twinHeights), at its sprite's scale (N-194); a frame without (a normal
  // map alone) lies on the floor without words, and with words its surface says (the next tests). (The GLSL's twins.)
  const page = twinPage(12.5);
  const own = (source, vary) => faceParts(pixelRun(source, 'mainFragFace', { vMapScale: 2, ...vary }, { page }).out).z;  assert.equal(own(plain, { vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS) }), 25, 'its heights');
  assert.equal(own(plain, { vMapsWin: win(MAPS_TWIN) }), 0, 'a normal map alone');
  const withWords = faceMapWgsl(shader('instancedSprite.wgsl'), { gbuf: true });
  const entity = { vGbuf: words(), vWorld: [0, 50], vFootY: 50 };
  assert.equal(own(withWords, { ...entity, vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS) }), 25, 'its heights, with words');
});

// N-698 (found by N-691's run): a face's code of 2^23 and up (innerZ 4 to 7) is read as the whole number its float32
// holds. It was read u32(offset * 65536.0 + 0.5), where f32 rounds an odd code plus 0.5 to the even one above: 1/64 px
// high, and the highest (32 767.98 px at innerZ 7) wrapped to height 0. The GPU rounds as the run does.
test('a face code of 2^23 and up comes back whole (innerZ 4 to 7)', () => {
  const plain = faceMapWgsl(shader('instancedSprite.wgsl'));
  const indexed = spriteIndexedWgsl(plain);
  // 2^23 + 1, odd codes at innerZ 4 and 7, and the top one (2^24 - 1).
  for (const [z, k] of [[0.015625, 4], [0.015625, 7], [32767.984375, 7], [3.203125, 4]]) {
    const { vFaceZ } = faceHeightRead(plain, z, k);
    assert.equal(vFaceZ, z, `plain ${z}, ${k}`);
    assert.equal(faceHeightRead(indexed, z, k).vFaceZ, z, `indexed ${z}, ${k}`);
  }
  assert.equal(encodeFaceHeight(0.015625, 4), 2 ** 23 + 1);
  assert.equal(encodeFaceHeight(32767.984375, 7), 2 ** 24 - 1);
});

test('a decoration spawned with a face holds it, and its slot does not hand it to the next one', () => {
  buildPoolScene({ decorations: 8 });
  const D = DecorationComponent;
  const wall = DecorationPool.spawn({ x: 10, y: 20, faceNormalX: 0, faceNormalY: 1, faceNormalZ: 0, faceHeight: 40 });
  assert.equal(D.faceOct[wall], encodeFaceNormal(0, 1, 0));
  assert.equal(D.faceZ[wall], encodeFaceHeight(40));
  const plain = DecorationPool.spawn({ x: 10, y: 20 });
  assert.equal(D.faceOct[plain], 0, 'no normal, no face');
  assert.ok(DecorationPool.despawn(wall));
  const next = DecorationPool.spawn({ x: 1, y: 1 });
  assert.equal(next, wall, 'the test needs the slot back');
  assert.equal(D.faceOct[next], 0);
});

test('spawnMany takes a face per decoration', () => {
  buildPoolScene({ decorations: 8 });
  const D = DecorationComponent;
  const out = new Int32Array(3);
  const made = DecorationPool.spawnMany({
    x: [1, 2, 3],
    y: 5,
    faceNormalX: [1, 0, 0],
    faceNormalY: [0, 1, 0],
    faceNormalZ: [0, 0, 1],
    faceHeight: [10, 20, 30],
    out,
  });
  assert.equal(made, 3);
  assert.deepEqual([...out].map((i) => D.faceOct[i]), [encodeFaceNormal(1, 0, 0), encodeFaceNormal(0, 1, 0), encodeFaceNormal(0, 0, 1)]);
  assert.deepEqual([...out].map((i) => D.faceZ[i]), [640, 1280, 1920]);
});

// DX-MAPS on WebGPU: the face pass's WGSL reads the atlas's twin page at group 2's binding 5, and its programs' explicit
// layouts must name it, or the pipeline fails its validation ("Binding doesn't exist", seen on a real GPU).
test('the face programs name the twin page in their WebGPU layout', async () => {
  const { instancedSpriteGpuProgram, instancedSpriteIndexedGpuProgram } = await import('../../src/render/webgpu/instancedSpriteWgsl.js');
  const GpuProgram = { from: (o) => o };
  const wgsl = faceMapWgsl(readEngineShader('instancedSprite.wgsl'));
  const { uMaps } = wgslResources(wgsl);
  assert.deepEqual([uMaps.at, uMaps.type], ['2:5', 'texture_2d<f32>']);
  for (const make of [instancedSpriteGpuProgram, instancedSpriteIndexedGpuProgram]) {
    const plain = make(GpuProgram, wgsl, 'mainFragFace', 'p');
    assert.equal(plain.layout[2].uMaps, undefined, `${make.name}: the sprite pass has no maps`);
    assert.ok(!plain.gpuLayout[2].some((e) => e.binding === 5));
    const face = make(GpuProgram, wgsl, 'mainFragFace', 'p', { maps: true });
    assert.equal(`2:${face.layout[2].uMaps}`, uMaps.at, `${make.name}: the face pass's maps, where its WGSL binds them`);
    const entry = face.gpuLayout[2].find((e) => e.binding === 5);
    assert.equal(entry.texture.sampleType, 'unfilterable-float', 'read with textureLoad');
  }
});

// DX-GBUF (plan §5.4): with words, the face programs read each instance's (aInstGbuf) and its foot, and their GBUF block
// writes an entity's sprite as its normals and surface say; without, they are the face map's programs as they were.
test('the face programs take the G-buffer words only when the batch carries them', () => {
  const sprite = shader('instancedSprite.wgsl');
  // GLSL: the words' input and outputs only with words, in every form (their lines' WGSL twins run below).
  const vert = shader('instancedSprite.vert.glsl');
  const off = glslDeclarations(faceMapVertex(vert));
  assert.deepEqual([off.in.aInstGbuf, off.out.vGbuf, off.out.vFootY, off.out.vRenderLift], [undefined, undefined, undefined, undefined]);
  for (const [form, v] of [['plain', faceMapVertex(vert, { gbuf: true })], ['indexed', spriteIndexedVertex(faceMapVertex(vert, { gbuf: true }))]]) {
    const d = glslDeclarations(v);
    assert.deepEqual([d.in.aInstGbuf, d.out.vGbuf, d.out.vFootY, d.out.vRenderLift], ['vec3', 'vec2', 'float', 'vec2'], form);
    assert.ok(d.flat.has('vGbuf') && d.flat.has('vRenderLift') && !d.flat.has('vFootY'), form);
  }
  const frag = shader('faceMap.frag.glsl');
  assert.equal(glslDeclarations(faceFragmentGlsl(frag)).in.vGbuf, undefined);
  const fragWords = glslDeclarations(faceFragmentGlsl(frag, { gbuf: true }));
  assert.deepEqual([fragWords.in.vGbuf, fragWords.in.vFootY, fragWords.in.vRenderLift], ['vec2', 'float', 'vec2']);
  // N-691: kept pin: a flag's mark left uncut is a comment to the compiler, so no declaration shows a block not cut.
  for (const opts of [{}, { gbuf: true }, { unshaded: true }, { gbuf: true, unshaded: true }]) assert.doesNotMatch(faceFragmentGlsl(frag, opts), /#if|#endif/);
  // N-691: kept pin: faceMap.frag.glsl's main writes the FLAT code as a literal and has no CPU run (its WGSL twin takes
  // FACE_FLAT_CODE itself, and runs below).
  assert.ok(frag.includes(`vec2(${FACE_FLAT_CODE}.0 / 255.0)`), 'the FLAT code');
  // WGSL: the words' input and outputs only with words, in every form.
  const plainOff = wgslEntry(faceMapWgsl(sprite), 'mainVert');
  assert.deepEqual([plainOff.inputs.aInstGbuf, plainOff.outputs.vGbuf], [undefined, undefined]);
  const w = faceMapWgsl(sprite, { gbuf: true });
  for (const [form, source] of [['plain', w], ['indexed', spriteIndexedWgsl(w)]]) {
    const { inputs, outputs } = wgslEntry(source, 'mainVert');
    assert.deepEqual(inputs.aInstGbuf, { at: 12, type: 'vec3<f32>' }, form);
    assert.deepEqual(outputs.vGbuf, { at: 9, type: 'vec2<f32>' }, form);
    assert.ok(flatOutputs(source).has('vGbuf'), form);
  }
  assert.equal(gbufAttributeWgsl(w), w, 'declared once');
  assert.deepEqual(wgslEntry(gbufAttributeWgsl(sprite), 'mainVert').inputs.aInstGbuf, { at: 12, type: 'vec3<f32>' });
  // N-275: an owned decoration stands on its owner's foot (the words' z), any other row on its own: its quad's bottom, at
  // its scale. Plain and indexed alike.
  const row = { aInstAnchor: [0.5, 0.5], aInstScale: [1, 2] };
  for (const [form, source] of [['plain', w], ['indexed', spriteIndexedWgsl(w)]]) {
    assert.equal(vertexRun(source, { ...row, aInstGbuf: [gbufWord(3, 0, 0), 0, 77] }).vFootY, 77, `${form}: the owner's foot`);
    assert.equal(vertexRun(source, { ...row, aInstGbuf: [gbufWord(3, 0, 0), 0, GBUF_FOOT_NONE] }).vFootY, 70, `${form}: its own`);
  }
  // DX-UNSHADED: without the unshaded pass an unshaded pixel (its sheet's mark) writes the face map's code (1/255, 0),
  // with it nothing; the mark comes before the face branch (an unshaded face is unshaded); with the pass, the entity's word
  // (its bit 21) writes nothing either. A twin texel's normal bytes are no code (254.5 / 255 was one): only the mark.
  const face = { vFaceOct: [0.5, 0.5], vFaceZ: 10, vMapsWin: win(MAPS_UNSHADED) };
  for (const [gbuf, vary] of [[false, face], [true, { ...face, vGbuf: words() }]]) {
    const without = pixelRun(faceMapWgsl(sprite, { gbuf }), 'mainFragFace', vary);
    assert.deepEqual(bytes(without.out), [1, 0, 0, 0], `words ${gbuf}: the face map's code`);
    assert.ok(pixelRun(faceMapWgsl(sprite, { gbuf, unshaded: true }), 'mainFragFace', vary).discarded, `words ${gbuf}: nothing`);
  }
  const withPass = faceMapWgsl(sprite, { gbuf: true, unshaded: true });
  const unshadedWord = { vGbuf: [gbufWord(4, GBUF_FLAGS.UNSHADED, 0), 0] };
  assert.ok(pixelRun(withPass, 'mainFragFace', unshadedWord).discarded, 'the entity\'s word');
  assert.ok(!pixelRun(w, 'mainFragFace', unshadedWord).discarded, 'the word without the pass: the face map takes it');
  const code254 = wgslTexture(3, 3, new Float32Array(36).fill(254 / 255));
  const lit = pixelRun(withPass, 'mainFragFace', { vGbuf: words(), vMapsWin: win(MAPS_TWIN) }, { page: code254 });
  assert.ok(!lit.discarded && bytes(lit.out)[0] > 1, 'a texel of bytes 254 is lit as its normal says');
  // DX-GBUF: normals 'flat' write the FLAT code, lit as drawn at its height.
  const flat = pixelRun(w, 'mainFragFace', { vGbuf: words(SPRITE_NORMALS.FLAT), vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS) }, { page: twinPage(9) });
  assert.deepEqual(faceParts(flat.out), { oct: [FACE_FLAT_CODE, FACE_FLAT_CODE], z: 9, k: false });
});

// A colour program without pixel depth reads no words, yet the batch's geometry carries them: WebGL dropped the unread
// input and Pixi warned of aInstGbuf ("not present in the shader") in every map-mode scene without maps.
test('a GLSL colour program takes the G-buffer words, read or not, once, in every sprite form', async () => {
  const { gbufAttributeGlsl } = await import('../../src/render/faceMap.js');
  for (const name of ['instancedSprite.vert.glsl']) {
    for (const [form, src] of [['plain', shader(name)], ['indexed', spriteIndexedVertex(shader(name))]]) {
      const out = gbufAttributeGlsl(src);
      assert.equal(out.split('in vec3 aInstGbuf;').length, 2, `${name} ${form}: declared once`);
      // N-691: kept pin: GLSL alone (WGSL lays out the inputs it declares), and only WebGL's active attributes would
      // show an input it dropped unread.
      assert.ok(out.includes('  if (aInstGbuf.x < -1.0) gl_Position.x += aInstGbuf.y;\n'), `${name} ${form}: kept alive`);
      assert.equal(glslDeclarations(out).in.aInstGbuf, 'vec3', `${name} ${form}: at global scope`);
      assert.equal(gbufAttributeGlsl(out), out, `${name} ${form}: twice is once`);
    }
  }
  const face = faceMapVertex(shader('instancedSprite.vert.glsl'), { gbuf: true });
  assert.equal(gbufAttributeGlsl(face), face, 'a program that reads the words is left as it is');
  assert.throws(() => gbufAttributeGlsl('void main() {\n}\n'), /gl_Position/);
});

test('the light pass reads a FLAT pixel and the k bit in both languages, and masks the bit from a height', () => {
  // The height of a texel with the k bit (a sprite's own normal): the bit masked off, both languages run.
  const q = FACE_K_BIT + 800;
  const texel = [0.5, 0.5, Math.floor(q / 256) / 255, (q % 256) / 255];
  const wgsl = lightingSource(shader('lightingBasic.wgsl'), { faces: true, sunMap: true, selfShadow: true, lampMap: true });
  const glsl = lightingSource(shader('lightingBasic.frag.glsl'), { faces: true, sunMap: true, selfShadow: true, lampMap: true });
  assert.equal(wgslCall(wgsl, 'vec4<f32>(faceHeight(face), 0.0, 0.0, 0.0)', { face: texel })[0], 100);
  assert.equal(glslFunction(glsl, 'faceHeight')(vec(texel)), 100);
  // N-691: kept pin: faceLight, which tells a FLAT pixel (FACE_FLAT_CODE) and a sprite's own normal (FACE_K_BIT) and
  // lights both as drawn (lampDrawn), needs the lights' table, the light tiles and the maps to run.
  for (const [name, on] of [['GLSL', glsl], ['WGSL', wgsl]]) {
    assert.match(on, new RegExp(`face\\.r > ${FACE_FLAT_CODE - 0.5} / 255\\.0 && face\\.g > ${FACE_FLAT_CODE - 0.5} / 255\\.0`), `${name}: the FLAT code`);
    assert.match(on, new RegExp(`kRule = q >= ${FACE_K_BIT}\\.0`), `${name}: the k bit`);
    assert.match(on, /lampDrawn/, `${name}: the lamps lit as drawn`);
  }
});

test('the G-buffer in one pass (MRT) writes the face texel at location 0 and the ids texel at 1, in both languages', async () => {
  const frag = faceGbufFragment(shader('faceMap.frag.glsl'));
  const d = glslDeclarations(frag);
  assert.deepEqual([d.out.finalColor, d.locations.finalColor, d.out.finalIds, d.locations.finalIds], ['vec4', 0, 'vec4', 1]);
  // N-691: kept pin: a flag's mark left uncut is a comment to the compiler, so no declaration shows a block not cut.
  assert.doesNotMatch(frag, /#if/);
  const wgsl = faceMapWgsl(shader('instancedSprite.wgsl'), { gbuf: true });
  assert.deepEqual(wgslEntry(wgsl, 'mainFragGbuf').outputs, { face: { at: 0, type: 'vec4<f32>' }, ids: { at: 1, type: 'vec4<f32>' } });
  // N-510: a texel under half covered is cut from both targets; the face texel is the face pass's, and the ids texel's
  // alpha how much of the texel the sprite covers (its texture's alpha times its tint's), never under the first byte over
  // one half. (The GLSL main's twin.)
  const entity = { vGbuf: words(), vWorld: [0, 40], vFootY: 50, vRenderLift: [0, 0] };
  assert.ok(pixelRun(wgsl, 'mainFragGbuf', entity, { alpha: 0.4 }).discarded, 'under half: cut');
  for (const [alpha, tint, cover] of [[1, 1, 1], [1, 0.75, 0.75], [0.5, 1, 128 / 255]]) {
    const vary = { ...entity, vColor: [1, 1, 1, tint] };
    const { face, ids } = pixelRun(wgsl, 'mainFragGbuf', vary, { alpha }).out;
    assert.deepEqual(face, pixelRun(wgsl, 'mainFragFace', vary, { alpha }).out, `${alpha} x ${tint}: the face texel`);
    assert.ok(Math.abs(ids[3] - cover) < 1e-6, `${alpha} x ${tint}: covers ${ids[3]}`);
  }
  // The ids texel (idsTexel): the entity's id, entity + 1 (N-185: past 65 535 its high part in B's bits 1-4), and its
  // self-shadow (FACE_IDS_SELF: its word's on, or the asset's way on a render), the same in both languages (the GLSL as JS).
  // (Words of selfShadow 'off', 2^23 and up: the test after this one, N-698.)
  for (const [entity, self, isRender, cover] of [[4, 0, false, 0.75], [4, 0, true, 0.25], [70000, 1, false, 1], [-1, 1, true, 0.625], [301, 2, true, 1]]) {
    const { wgsl: w, glsl: g, want } = idsTexels(entity, self, isRender, cover);
    assert.deepEqual(w, want, `entity ${entity}, selfShadow ${self}, render ${isRender}: WGSL`);
    assert.deepEqual(g, want, `entity ${entity}, selfShadow ${self}, render ${isRender}: GLSL`);
  }
});

/**
 * The ids texel's bytes for an entity (-1: none) of a selfShadow (0 the asset's way, 1 on, 2 off), on a render or not,
 * covering `cover` of the texel: as the WGSL run writes them, as the GLSL (run as JS, in doubles) does, and as they should be.
 */
function idsTexels(entity, self, isRender, cover) {
  const gbuf = [gbufWord(entity, 0, self), entity < 0 ? 3 : gbufIdHigh(entity) * 256 + 3];
  const wgsl = faceMapWgsl(shader('instancedSprite.wgsl'), { gbuf: true });
  const glsl = glslFunction(faceGbufFragment(shader('faceMap.frag.glsl')), 'idsTexel');
  const id = entity + 1;
  const selfOn = id !== 0 && (self === 1 || (self === 0 && isRender));
  return {
    wgsl: bytes(wgslCall(wgsl, 'idsTexel(g.xy, g.z > 0.5, g.w)', { g: [...gbuf, isRender ? 1 : 0, cover] })),
    glsl: bytes(glsl(vec(gbuf), isRender, cover)),
    want: [(id >> 8) & 255, id & 255, (selfOn ? FACE_IDS_SELF : 0) | ((id >> 16) << 1), Math.round(Math.max(cover, 128 / 255) * 255)],
  };
}

// N-698 (found by N-691's run): a word of selfShadow 'off' (bit 23) is 2^23 and up, and is read as the whole number its
// float32 holds. It was read u32(x + 0.5), where f32 rounds an odd word plus 0.5 to the even one above: an entity whose
// id (its word's low part) is odd was named as the next one in the ids map, and its own shadow was no longer its own. The
// GPU rounds as the run does (the GLSL's JS run, in doubles, does not show it: wholeNumberReads.test.js holds its reads).
test('an entity whose selfShadow is off keeps its id in the ids map', () => {
  // Words 2^23 + 301, 2^23 + 1 and 2^23 + 65535 (the last low part), on a render and not.
  for (const [entity, isRender] of [[300, true], [0, false], [65534, true], [70000, false]]) {
    const { wgsl, glsl, want } = idsTexels(entity, 2, isRender, 1);
    assert.deepEqual(wgsl, want, `entity ${entity}: WGSL`);
    assert.deepEqual(glsl, want, `entity ${entity}: GLSL`);
  }
});

// E-457: the unshaded mask draws only the instances that can be unshaded (their word's unshaded bit, or their frame's sheet's
// mark in the maps table) and marks only the pixels where they add colour; every other pass keeps its vertices.
test('the unshaded mask leaves out the instances that cannot be unshaded, in every sprite form and both languages', async () => {
  const { faceUnshadedMaskFragment, unshadedMaskVertex } = await import('../../src/render/faceMap.js');
  // GLSL: the mask's vertex keeps the marks' functions at its top level, in every form (its cut is
  // UNSHADED_MASK_CUT_GLSL, whose WGSL twin runs below).
  const vert = faceMapVertex(shader('instancedSprite.vert.glsl'), { gbuf: true });
  const forms = [['plain', unshadedMaskVertex(vert)], ['indexed', spriteIndexedVertex(unshadedMaskVertex(vert))], ['by row', spriteIndexedVertex(unshadedMaskVertex(vert), { poseBlock: 1024 })]];
  for (const [form, mask] of forms) {
    const d = glslDeclarations(mask);
    assert.deepEqual([d.functions.twinUnshaded, d.functions.twinWindow], ['bool', 'vec4'], form);
  }
  assert.throws(() => unshadedMaskVertex('void main() {\n}\n'), /tid/);
  // A whole quad, no work a pixel: no input and no texture to read.
  const frag = glslDeclarations(faceUnshadedMaskFragment());
  assert.deepEqual([Object.keys(frag.in), Object.keys(frag.uniform)], [[], []]);
  // WGSL: an instance that cannot be unshaded goes off the target first thing (E-400: none of its other work done); one
  // whose word or whose frame's sheet is unshaded is drawn where the unshaded pass draws it. Plain and indexed.
  const sprite = shader('instancedSprite.wgsl');
  const lit = { aInstGbuf: [gbufWord(3, 0, 0), 0, GBUF_FOOT_NONE] };
  const unshaded = { aInstGbuf: [gbufWord(3, GBUF_FLAGS.UNSHADED, 0), 0, GBUF_FOOT_NONE] };
  const plainPass = faceMapWgsl(sprite, { gbuf: true, unshaded: true });
  for (const [form, mask, pass] of [
    ['plain', faceMapWgsl(sprite, { gbuf: true, unshaded: true, unshadedMask: true }), plainPass],
    ['indexed', spriteIndexedWgsl(faceMapWgsl(sprite, { gbuf: true, unshadedMask: true })), spriteIndexedWgsl(faceMapWgsl(sprite, { gbuf: true }))],
  ]) {
    const cut = vertexRun(mask, lit);
    assert.deepEqual([cut.position, cut.vWorld], [OFF_TARGET, [0, 0]], `${form}: cut first thing`);
    assert.deepEqual(vertexRun(mask, unshaded).position, vertexRun(pass, unshaded).position, `${form}: its word`);
    assert.deepEqual(vertexRun(mask, lit, { marks: MAPS_UNSHADED }).position, vertexRun(pass, lit).position, `${form}: its sheet`);
    assert.notDeepEqual(vertexRun(pass, lit).position, OFF_TARGET, `${form}: the unshaded pass keeps every instance`);
  }
  assert.notDeepEqual(vertexRun(faceMapWgsl(sprite, { unshadedMask: true })).position, OFF_TARGET, 'no words, no mask');
  // Its pixel: no colour, never cut.
  const mark = pixelRun(faceMapWgsl(sprite, { gbuf: true, unshadedMask: true }), 'mainFragUnshadedMask', {}, { alpha: 0 });
  assert.deepEqual([mark.discarded, mark.out], [false, [0, 0, 0, 0]]);
});

// DX-MAPS: one twinPresent (twinTexel.js) says "this twin texel holds a map" for every reader, in both languages, and it
// agrees with the texels spriteMaps.js writes: a mapped texel's normal bytes are 1..253, an unmapped texel is all zeros.
test('every reader of the twin page asks twinTexel.js whether a texel holds a map, and the texels agree', () => {
  const height = new Float32Array([0, 12.5, 40]);
  const normals = new Float32Array([0, 0, 1, 0.3, 0.2, 0.9, -1, 0, 0]);
  const texels = twinTexels(height, normals, new Uint8Array([1, 1, 0]), 3, 1);
  assert.equal(twinPresent(texels, 0), true, 'a height-0 opaque texel still holds a map (its normal)');
  assert.equal(twinPresent(texels, 4), true);
  assert.equal(twinPresent(texels, 8), false, 'a transparent pixel holds none');
  assert.equal(twinZ(texels, 4), 12.5);
  const oct = [0, 0];
  encodeOctahedral(0, 0, -1, oct, 0);
  assert.ok(oct[0] > 0 || oct[1] > 0, 'no normal encodes to two zero bytes');
  // The shaders' twinPresent and twinZ, run, read those texels as the CPU does.
  for (let at = 0; at < 12; at += 4) {
    const m = Array.from(texels.slice(at, at + 4), (b) => b / 255);
    const [present, z] = wgslCall(TWIN_WGSL, 'vec4<f32>(select(0.0, 1.0, twinPresent(m)), twinZ(m), 0.0, 0.0)', { m });
    assert.deepEqual([present === 1, z], [twinPresent(texels, at), twinZ(texels, at)], `texel ${at / 4}: WGSL`);
    assert.deepEqual([glslFunction(TWIN_GLSL, 'twinPresent')(vec(m)), glslFunction(TWIN_GLSL, 'twinZ')(vec(m))], [twinPresent(texels, at), twinZ(texels, at)], `texel ${at / 4}: GLSL`);
  }
  const sh = (n) => shader(n);
  const readers = {
    face: faceFragmentGlsl(sh('faceMap.frag.glsl'), { gbuf: true }),
    faceWgsl: faceMapWgsl(sh('instancedSprite.wgsl'), { gbuf: true }),
    depth: pixelDepthFragment(sh('instancedSprite.frag.glsl'), { gbuf: true }),
    depthWgsl: pixelDepthWgsl(sh('instancedSprite.wgsl'), { gbuf: true }),
    sun: sunMapColumnsVertex(sh('instancedSpriteShadow.vert.glsl')),
    sunWgsl: sunMapColumnsWgsl(sh('instancedSpriteShadow.wgsl')),
    lamp: lampMapColumnsVertex(sh('instancedSpriteShadow.vert.glsl')),
    lampWgsl: lampMapColumnsWgsl(sh('instancedSpriteShadow.wgsl')),
  };
  for (const [name, src] of Object.entries(readers)) {
    const defs = src.split(name.endsWith('Wgsl') ? 'fn twinPresent(' : 'bool twinPresent(').length - 1;
    assert.equal(defs, 1, `${name}: one twinPresent`);
    assert.ok(src.split('twinPresent(').length - 1 >= 2, `${name}: reads it`);
    const own = src.split(TWIN_GLSL).join('').split(TWIN_WGSL).join('');
    // N-691: kept pin: one presence test, twinTexel.js's, is a rule of how the readers are written; a reader's run would
    // agree with it today either way.
    assert.doesNotMatch(own, /\.b \+ m?d?\.a [<>]/, `${name}: no presence test of its own`);
  }
});

// N-258: a mirrored or rotated sprite's normals turn with it in the G-buffer pass. A mirrored car (flipX, a negative scale
// x) lit by a lamp on its left: its frame's normal that faces right must face left on the screen, as its pixels do.
test('a sprite\'s normals mirror with a negative scale and turn with its rotation, in both languages', async () => {
  const out = [0, 0, 0];
  assert.deepEqual(turnFrameNormal([0.6, 0.3, 0.74], 1, 0, 1, 1, out), [0.6, 0.3, 0.74], 'unturned: the same bits');
  assert.deepEqual(turnFrameNormal([0.6, 0.3, 0.74], 1, 0, -1, 1, out), [-0.6, 0.3, 0.74], 'flipX mirrors x');
  assert.deepEqual(turnFrameNormal([0.6, 0.3, 0.74], 1, 0, 1, -1, out), [0.6, -0.3, 0.74], 'flipY mirrors y');
  // A quarter turn on the screen (y down: x goes to screen down) takes a right-facing normal to camera-space down (y up).
  turnFrameNormal([1, 0, 0], 0, 1, 1, 1, out);
  assert.ok(Math.abs(out[0]) < 1e-12 && Math.abs(out[1] + 1) < 1e-12, `a quarter turn: ${out}`);
  // GLSL: the turn goes on to the fragment flat, which turns the map's normal with it (turnNormal); the WGSL twin runs.
  const vertDecl = glslDeclarations(faceMapVertex(shader('instancedSprite.vert.glsl'), { gbuf: true }));
  const fragDecl = glslDeclarations(faceFragmentGlsl(shader('faceMap.frag.glsl'), { gbuf: true }));
  assert.deepEqual([vertDecl.out.vNormalTurn, fragDecl.in.vNormalTurn, fragDecl.functions.turnNormal], ['vec4', 'vec4', 'vec3']);
  assert.ok(vertDecl.flat.has('vNormalTurn') && fragDecl.flat.has('vNormalTurn'));
  // WGSL, the vertex: the sprite's rotation's cosine and sine and its scale's signs; a shear turns none (DX-DECOSKEW's
  // marker, a cosine past 1.005).
  const w = faceMapWgsl(shader('instancedSprite.wgsl'), { gbuf: true });
  assert.deepEqual(wgslEntry(w, 'mainVert').outputs.vNormalTurn, { at: 13, type: 'vec4<f32>' });
  assert.ok(flatOutputs(w).has('vNormalTurn'));
  assert.deepEqual(vertexRun(w, { aInstRotCS: [0, 1], aInstScale: [-1, 1] }).vNormalTurn, [0, 1, -1, 1]);
  assert.deepEqual(vertexRun(w, { aInstRotCS: [1.2, 0.3], aInstScale: [1, -2] }).vNormalTurn, [1, 0, 1, -1], 'a shear');
  // The fragment: the frame's normal from the twin page, mirrored and turned as turnFrameNormal says, then into the floor's
  // space (a camera straight down: the floor's y is the camera's -y). With words and without.
  const n = [0.6, 0.3, 0.74];
  const page = twinPage(0, n);
  const noWords = faceMapWgsl(shader('instancedSprite.wgsl'));
  for (const turn of [[1, 0, -1, 1], [0, 1, 1, 1], [0.6, 0.8, 1, -1]]) {
    const t = turnFrameNormal(n.map((c) => c / Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])), turn[0], turn[1], turn[2], turn[3], [0, 0, 0]);
    const want = [t[0], -t[1], t[2]];
    for (const [what, source, vary] of [['words', w, { vGbuf: words() }], ['no words', noWords, {}]]) {
      const texel = pixelRun(source, 'mainFragFace', { ...vary, vMapsWin: win(MAPS_TWIN), vNormalTurn: turn }, { page, faceSpace: [0, 1, 0, 0] }).out;
      const got = decodeOctahedral(...bytes(texel).slice(0, 2));
      assert.ok(angleDeg(got, want) < 2, `${what}, turn ${turn}: ${got} for ${want}`);
    }
  }
  // Within WebGPU's 16 vertex outputs (locations 0..15), none used twice, in every face module.
  for (const source of [w, faceMapWgsl(shader('instancedSprite.wgsl'), { gbuf: true, unshaded: true, unshadedMask: true }), spriteIndexedWgsl(w)]) {
    const locations = Object.values(wgslEntry(source, 'mainVert').outputs).map((o) => o.at).filter((at) => typeof at === 'number');
    assert.ok(Math.max(...locations) <= 15, `${locations}`);
    assert.equal(new Set(locations).size, locations.length, `each output its own location: ${locations}`);
  }
});

// N-257: a sprite with a normal map and no height map (or a relief map) stands as its surface says in the G-buffer, pixel
// depth and the shadow maps: its frame's heights are read only where the maps table marks heights. OL-4: a sprite without
// heights stands as a card only where the camera shows height (uFaceSpace.x, heightScaleY, above 0); straight down or
// from the side it lies on the floor (and nothing divides by that 0).
test('a frame without heights takes its surface\'s height in the G-buffer, depth and the columns; with no height shown it lies on the floor', async () => {
  // The fragment, run (WGSL; faceMap.frag.glsl is its GLSL twin): heightScaleY 0.5, the pixel 20 px up the screen from its
  // foot, so a card's pixel stands 40 px high. (A card in the air under a flat camera, N-532: flatCameraHeight.test.js.)
  const sprite = shader('instancedSprite.wgsl');
  const w = faceMapWgsl(sprite, { gbuf: true });
  const SPACE = [0.5, 1, 0, 0];
  const FLAT_CAMERA = [0, 1, 0, 0];
  const at = { vWorld: [0, 60], vFootY: 80, vRenderLift: [0, 0] };
  const texelOf = (vary, { faceSpace = SPACE, page } = {}) => pixelRun(w, 'mainFragFace', { ...at, ...vary }, { faceSpace, page }).out;
  const z = (vary, opts) => faceParts(texelOf(vary, opts)).z;
  const page = twinPage(12.5);
  const normalOnly = win(MAPS_TWIN);
  assert.equal(z({ vGbuf: words(), vMapsWin: normalOnly }, { page }), 40, 'a normal map alone, standing: a card');
  assert.equal(z({ vGbuf: words(SPRITE_NORMALS.AUTO, true), vMapsWin: normalOnly }, { page }), 0, 'lying on the floor');
  assert.equal(z({ vGbuf: words(), vMapsWin: normalOnly }, { page, faceSpace: FLAT_CAMERA }), 0, 'no height shown');
  assert.equal(z({ vGbuf: words(), vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS), vMapScale: 2 }, { page }), 25, 'its own heights');
  // N-482: a row of no entity without maps (a decoration, a particle) is no face, its height over its foot (the line the
  // painter sorts it at) where the camera shows height, lit as the floor there. Without words, as it was: no foot read.
  assert.deepEqual(faceParts(texelOf({ vGbuf: [0, 0] })), { oct: [0, 0], z: 40, k: false });
  assert.equal(z({ vGbuf: [0, 0] }, { faceSpace: FLAT_CAMERA }), 0);
  assert.equal(wgslEntry(faceMapWgsl(sprite), 'mainFragFace').inputs.vFootY, undefined);
  const glslOff = glslDeclarations(faceFragmentGlsl(shader('faceMap.frag.glsl')));
  assert.deepEqual([glslOff.in.vFootY, glslOff.in.vRenderLift], [undefined, undefined], 'GLSL without words: no foot, no z');
  // DX-WORLD3D 1c: every texel of the G-buffer rises by the instance's z (vRenderLift.y): its maps' heights, normals
  // 'flat', a card, a row on its foot and a face; and under a flat camera none divides by its heightScaleY of 0.
  const heights = { page };
  for (const [what, vary, opts] of [
    ['maps', { vGbuf: words(), vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS) }, heights],
    ['flat', { vGbuf: words(SPRITE_NORMALS.FLAT), vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS) }, heights],
    ['card', { vGbuf: words() }, {}],
    ['on its foot', { vGbuf: [0, 0] }, {}],
    ['a face', { vFaceOct: [0.5, 0.5], vFaceZ: 7 }, {}],
  ]) {
    assert.equal(z({ ...vary, vRenderLift: [0, 30] }, opts), z(vary, opts) + 30, `${what}: raised by its z`);
    assert.ok(texelOf(vary, { ...opts, faceSpace: FLAT_CAMERA }).every(Number.isFinite), `${what}: a flat camera`);
  }
  // The Sobel (normals 'height') reads the frame's own heights or its relief (DX-RELIEF), and turns with the sprite; a
  // normal map alone keeps its own normals, as normals 'auto' do. Heights rising to the right: the normal leans left.
  const slope = twinPage((x) => 4 * x);
  const nx = (vary) => decodeOctahedral(...bytes(texelOf(vary, { page: slope, faceSpace: FLAT_CAMERA })).slice(0, 2))[0];
  const sobel = words(SPRITE_NORMALS.HEIGHT);
  assert.ok(nx({ vGbuf: sobel, vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS) }) < -0.9, 'heights: the Sobel');
  assert.ok(nx({ vGbuf: sobel, vMapsWin: win(MAPS_TWIN | MAPS_RELIEF) }) < -0.9, 'relief: the Sobel');
  assert.ok(nx({ vGbuf: sobel, vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS), vNormalTurn: [1, 0, -1, 1] }) > 0.9, 'turned with the sprite');
  assert.ok(Math.abs(nx({ vGbuf: sobel, vMapsWin: normalOnly })) < 0.02, 'a normal map alone: its own');
  assert.ok(Math.abs(nx({ vGbuf: words(), vMapsWin: win(MAPS_TWIN | MAPS_HEIGHTS) })) < 0.02, 'normals auto: its own');
  // N-482, N-505 (the vertex): a row with a painter's foot code (N-450's depth foot) stands on it, an owned decoration's
  // (its owner's id) too; a row of no entity without one on its own y; an entity's row on its quad's bottom; a foot in the
  // words' z stays; a face's code is no foot. Plain and indexed. (The GLSL vertex's FOOT_SORT_GLSL is its twin.)
  const code = depthFootCode(12.5);
  const sortRow = { aInstAnchor: [0.5, 0.5], aInstTileOff: [0, rowCode(code)] };
  const own = { aInstAnchor: [0.5, 0.5] };
  for (const [form, source] of [['plain', w], ['indexed', spriteIndexedWgsl(w)]]) {
    const foot = (row, gbuf) => vertexRun(source, { ...row, aInstGbuf: gbuf }).vFootY;
    assert.equal(foot(sortRow, [0, 0, GBUF_FOOT_NONE]), depthFootY(50, 0, 0, 0, code), `${form}: its painter's foot`);
    assert.equal(foot(sortRow, [gbufWord(3, 0, 0), 0, GBUF_FOOT_NONE]), depthFootY(50, 0, 0, 0, code), `${form}: an owned decoration's`);
    assert.equal(foot(own, [0, 0, GBUF_FOOT_NONE]), 50, `${form}: no entity, no code: its y`);
    assert.equal(foot(own, [gbufWord(3, 0, 0), 0, GBUF_FOOT_NONE]), 60, `${form}: an entity: its quad's bottom`);
    assert.equal(foot(sortRow, [0, 0, 77]), 77, `${form}: the words' foot`);
    const faceRow = { ...own, aInstTileOff: [rowCode(encodeFaceNormal(0, 1, 0)), rowCode(code)] };
    assert.equal(foot(faceRow, [0, 0, GBUF_FOOT_NONE]), 50, `${form}: a face's height is no foot`);
  }
  // Pixel depth (WGSL; depthBodyGlsl is its GLSL twin): only a frame with heights stands a pixel at its own height, a
  // normal map alone at its foot's floor place.
  const depth = pixelDepthWgsl(gbufAttributeWgsl(sprite), { gbuf: true });
  const uDepth = [1.25, 0.5, 10, 0.004];
  const depthOf = (marks) => runWgsl(depth, 'mainFrag', {
    vColor: [1, 1, 1, 1], vAtlasUV: [0, 0, 1, 1], vPlace: [0.5, 0.5], vWorld: [0, 40],
    vDepthFoot: [60, 5, 1, 0], vDepthWord: [gbufWord(4, 0, 0), 1], vMapsWin: win(marks),
  }, { uTexture: wgslTexture(1, 1, new Float32Array([1, 1, 1, 1])), uMaps: page, uniforms: { uDepth } }).out.depth;
  const u = (floorY) => (floorY - uDepth[2]) * uDepth[3];
  assert.ok(Math.abs(depthOf(MAPS_TWIN) - pixelDepthValue(1, u(60), 5)) < 1e-7, 'a normal map alone: its foot');
  const raised = (40 + uDepth[1] * 12.5) * uDepth[0];
  assert.ok(Math.abs(depthOf(MAPS_TWIN | MAPS_HEIGHTS) - pixelDepthValue(1, u(raised), 5)) < 1e-7, 'heights: its own');
  // N-691: kept pin: the sun's and the lamps' columns read heights only where the frame has them. Their runs need a
  // shadow pass's rows and uniforms (sunShadowMap.test.js runs the sun's); a normal map alone there (the maps table's
  // MAPS_TWIN without MAPS_HEIGHTS, clipped) would retire these four.
  assert.match(sunMapColumnsVertex(shader('instancedSpriteShadow.vert.glsl')), /float z = twinHeights\(win\) \? twinZ\(m\)/);
  assert.match(lampMapColumnsVertex(shader('instancedSpriteShadow.vert.glsl')), /float z = twinHeights\(win\) \? twinZ\(m\)/);
  // DX-WORLD3D 1c: a var, the caster's z added to it below.
  assert.match(sunMapColumnsWgsl(shader('instancedSpriteShadow.wgsl')), /var z = select\(0\.0, twinZ\(m\) \* height \* abs\(aInstScale\.y\), twinHeights\(win\)\);/);
  assert.match(lampMapColumnsWgsl(shader('instancedSpriteShadow.wgsl')), /let z = select\(0\.0, twinZ\(m\) \* height \* abs\(aInstScale\.y\), twinHeights\(win\)\);/);
});

// DX-FACEDEPTH: spawnMany takes innerZ one a decoration; a face carries it in its height's top bits (0..7), and it still
// sorts the decoration (DecorationComponent.innerZ) as it always did.
test('spawnMany takes innerZ a decoration, and a face carries it in its row', () => {
  buildPoolScene({ decorations: 8 });
  const D = DecorationComponent;
  const out = new Int32Array(3);
  const n = DecorationPool.spawnMany({
    x: [0, 1, 2], y: [0, 0, 0], innerZ: [0, 2, 9],
    faceNormalX: [0, 0, 0], faceNormalY: [1, 1, 1], faceNormalZ: [0, 0, 0], faceHeight: [20, 20, 20], out,
  });
  assert.equal(n, 3);
  assert.deepEqual([...out].map((i) => D.faceZ[i] >>> 21), [0, 2, 7], 'innerZ in the top bits, 7 at most');
  assert.deepEqual([...out].map((i) => (D.faceZ[i] & 2097151) / 64), [20, 20, 20], 'the height below');
  assert.deepEqual([...out].map((i) => D.innerZ[i]), [0, 2, 9], 'the sort keeps its own innerZ');
});
