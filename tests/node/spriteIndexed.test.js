import test from 'node:test';
import assert from 'node:assert/strict';

import { lpcPieceAsset, pieceClipFrame } from '../../src/core/animationClips.js';
import { CAST_VIEW } from '../../src/components/shadowCaster.js';
import { packAnimClips } from '../../src/render/animClipTable.js';
import { DECO_RUN_COUNT_SHIFT } from '../../src/render/decorationGpuSway.js';
import { faceMapVertex, faceMapWgsl } from '../../src/render/faceMap.js';
import { lutBaseFloats } from '../../src/render/frameBase.js';
import {
  CASTER_WAY_VIEW_AUTO, CASTER_WAY_VIEW_FROM_CAMERA, GPU_INDEXED_STATIC_FLOATS, GPU_STATIC_FLOATS, KEYED_FRAME_MIRROR,
  KEYED_FRAME_TURN_SHIFT, PIECE_CAST_LAYER0,
} from '../../src/render/gpuQueueLayout.js';
import { lampMapVertex, lampMapWgsl } from '../../src/render/lampShadowMap.js';
import { PIECE_CLIP_TEXELS, PIECE_STEP_LAYERS } from '../../src/render/pieceClipTable.js';
import { gbufDepthVertex, gbufDepthWgsl, pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { sunMapTerms, sunMapVertex, sunMapWgsl } from '../../src/render/sunShadowMap.js';
import {
  ANIM_CLIPS_BINDING,
  STATICS_TEXELS_PER_ROW,
  STATICS_TEX_ROW,
  STATICS_TEX_ROW_SHIFT,
  spriteIndexedVertex,
  spriteIndexedWgsl,
  spriteRowsWgsl,
  staticsTextureHeight,
} from '../../src/render/spriteIndexed.js';
import { glslAsWgsl, glslFunction, glslProgramWgsl } from '../helpers/glslAsWgsl.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { MATRICES, f32Bits, spriteGlslVertexRun, spriteRowVertexRun, spriteVertexRun, wgslCall } from '../helpers/spriteRun.mjs';
import { runWgsl, wgslEntries, wgslEntry, wgslPart, wgslReflect, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { castClip, tableStepWord } from '../reference/pieceClipJs.mjs';
import {
  CORNERS, SLAB_ROWS, baseShare, groundPoint, groundTop, layerPoint, layerTip, layerTurn, standShare, tiltCode, tiltK,
} from '../reference/pieceGroundJs.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

// E-162: the indexed sprite vertex shader takes its statics from three texels of a statics row (WebGL) or three
// vec4<u32> of a storage buffer (WebGPU), the row from one instance attribute (the slot; E-186: no depth, a constant 0).
// tests/bench/spriteIndexedCompileCheck.mjs compiles both in a browser. N-699: the WGSL forms run on the CPU
// (tests/helpers/wgslRun.mjs), the GLSL forms' functions too (tests/helpers/glslAsWgsl.mjs reads them into WGSL), against
// the JS of the piece layers' ground (tests/reference/pieceGroundJs.mjs) and of the clip table (pieceClipJs.mjs); what
// only a GLSL main says stays a pin, marked.

const shipped = readEngineShader('instancedSprite.vert.glsl');
const shippedWgsl = readEngineShader('instancedSprite.wgsl');
const shippedShadow = readEngineShader('instancedSpriteShadow.vert.glsl');
const shippedShadowWgsl = readEngineShader('instancedSpriteShadow.wgsl');
const STATICS = ['aInstScale', 'aInstAnchor', 'aInstDepth', 'aInstTexId', 'aInstTileInv', 'aInstTileOff'];

const near = (actual, expected, what, eps = 1e-3) => {
  const a = [actual].flat();
  const e = [expected].flat();
  assert.equal(a.length, e.length, what);
  a.forEach((v, i) => assert.ok(Math.abs(v - e[i]) <= eps * Math.max(1, Math.abs(e[i])), `${what}: ${a} ≈ ${e}`));
};

/** The keyed caster rows' forms: the sun's card and the lamps' strip, GLSL and WGSL. */
const castForms = () => ({
  sunGlsl: sunMapVertex(spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true })),
  lampGlsl: lampMapVertex(spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true, light: true })),
  sunWgsl: sunMapWgsl(spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true })),
  lampWgsl: lampMapWgsl(spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true, light: true })),
});

test('a statics row is three RGBA texels: the 11 words of the split statics and a zero', () => {
  assert.equal(STATICS_TEXELS_PER_ROW * 4, GPU_INDEXED_STATIC_FLOATS);
  assert.equal(GPU_INDEXED_STATIC_FLOATS, GPU_STATIC_FLOATS + 1);
  assert.equal(1 << STATICS_TEX_ROW_SHIFT, STATICS_TEX_ROW);
  assert.deepEqual([0, 1, 1024, 1025, 300000].map(staticsTextureHeight), [1, 1, 1, 2, 293]);
});

test('the indexed shader reads the slot and the texture, and fills every static', () => {
  const out = spriteIndexedVertex(shipped);
  const decl = glslDeclarations(out);
  for (const name of [...STATICS, 'aInstTintBits']) assert.equal(decl.in[name], undefined, `${name} is no attribute`);
  assert.deepEqual(['aQuad', 'aInstXY', 'aInstRotCS', 'aInstSlot'].map((name) => decl.in[name]), ['vec2', 'vec2', 'vec2', 'float'],
    'the attributes it keeps, and the slot, an attribute of its own name');
  assert.equal(decl.uniform.uStatics, 'usampler2D');
  assert.equal(decl.uniform.uFirstInstance, undefined, 'nothing depends on where a chunk starts');
  assert.equal(out.split('void main() {').length, 2, 'one main');
  // Every static from its row (spriteRun.mjs staticsRow), run: what the plain form draws from the same values; no depth.
  const instance = { aQuad: [1, 1], aInstScale: [-2, 1.5], aInstAnchor: [0.25, 0.75], aInstTileInv: [0.5, 0.25], aInstTileOff: [3, 4], aInstDepth: 7 };
  assert.deepEqual(spriteGlslVertexRun(out, instance), spriteGlslVertexRun(shipped, { ...instance, aInstDepth: 0 }));
  assert.equal(spriteGlslVertexRun(shipped, instance).gl_Position[2], 7, 'the plain form\'s depth, which the indexed one drops');
  // The tint's bits as the uint they are: no float between the texture and the shader (a signalling NaN's bits, 0xff800001:
  // alpha ff, red 80, blue 01, keep their bytes); nothing read by the instance's index (its entry's inputs).
  near(spriteGlslVertexRun(out, { tint: 0xff800001 }).vColor, [0x80 / 255, 0, 1 / 255, 1], 'a NaN pattern\'s tint', 1e-6);
  assert.deepEqual(Object.keys(wgslEntry(glslProgramWgsl(out, 'vertex'), 'weedGlslMain').inputs).sort(), ['weedIn_aInstRotCS', 'weedIn_aInstSlot', 'weedIn_aInstXY', 'weedIn_aQuad']);
});

test('the rewrite refuses a shader it does not know', () => {
  assert.throws(() => spriteIndexedVertex(shipped.replace('in vec2 aInstTileOff;', '')), /aInstTileOff/);
  assert.throws(() => spriteIndexedVertex(shipped.replace('void main() {', 'void notMain() {')), /void main/);
  assert.throws(() => spriteIndexedVertex(shipped.replace('floatBitsToUint(aInstTintBits)', 'floatBitsToUint(aInstTexId)')), /tintBits/);
});

test('the indexed WGSL reads the slot and the storage buffer: every static from its row, the tint\'s bits as they are', () => {
  const out = spriteIndexedWgsl(shippedWgsl);
  const inputs = wgslEntry(out, 'mainVert').inputs;
  for (const name of [...STATICS, 'aInstTintBits']) assert.equal(inputs[name], undefined, `${name} is no input`);
  assert.deepEqual(['aQuad', 'aInstXY', 'aInstRotCS', 'aInstSlot'].map((name) => inputs[name]?.type), ['vec2<f32>', 'vec2<f32>', 'vec2<f32>', 'f32']);
  const locations = Object.values(inputs).map((i) => i.at);
  assert.equal(new Set(locations).size, locations.length, `one input a location: ${locations}`);
  assert.deepEqual(wgslResources(out).uStatics, { at: '2:4', type: 'array<vec4<u32>>', access: 'read' });
  assert.deepEqual(wgslEntries(out).vertex, ['mainVert'], 'one vertex entry');
  // Every static from its row (spriteRun.mjs staticsRow): what the plain form draws from the same values; no depth (E-186).
  const instance = { aQuad: [1, 1], aInstScale: [-2, 1.5], aInstAnchor: [0.25, 0.75], aInstTileInv: [0.5, 0.25], aInstTileOff: [3, 4], aInstDepth: 7 };
  assert.deepEqual(spriteVertexRun(out, instance), spriteVertexRun(shippedWgsl, { ...instance, aInstDepth: 0 }));
  assert.equal(spriteVertexRun(shippedWgsl, instance).position[2], 7, 'the plain form\'s depth, which the indexed one drops');
  // A tint whose bits are a signalling NaN's (0xff800001: alpha ff, red 80, blue 01) keeps its bytes.
  near(spriteVertexRun(out, { tint: 0xff800001 }).vColor, [0x80 / 255, 0, 1 / 255, 1], 'a NaN pattern\'s tint', 1e-6);
  assert.throws(() => spriteIndexedWgsl(shippedWgsl.replace('  @location(9) aInstTileOff: vec2<f32>,\n', '')), /aInstTileOff/);
  assert.throws(() => spriteIndexedWgsl(shippedWgsl.replace('bitcast<u32>(aInstTintBits)', 'bitcast<u32>(aInstTexId)')), /tintBits/);
});

// E-191: the shadow vertex shader for the sun's pass over keyed instances: the statics from the texture as the sprite's,
// the shadow terms still an attribute, no light of its own (the pass's uLight decides) and the tint set, read nowhere.
test('the shadow form reads the statics by key, keeps the shadow terms, and has no light of its own', () => {
  const out = spriteIndexedVertex(shippedShadow, { shadow: true });
  const decl = glslDeclarations(out);
  for (const name of [...STATICS, 'aInstTintBits', 'aInstLight']) assert.equal(decl.in[name], undefined, `${name} is no attribute`);
  assert.deepEqual([decl.in.aInstShadow, decl.in.aInstSlot], ['vec4', 'float'], 'the shadow terms and the slot, attributes');
  assert.deepEqual(decl.const.aInstLight, { type: 'vec4', value: 'vec4(0.0)' }, 'no light of its own');
  assert.equal(out.split('void main() {').length, 2, 'one main');
  // Its statics from the texture, run: 'a keyed caster row casts what the instances' program casts' below.
  // N-699: kept pin: globals set before main reads them; a CPU run's globals start at 0 and a GPU's are undefined, so no
  // run tells these lines missing.
  assert.match(out, /^\s+aInstDepth = 0\.0;\n\s+aInstTintBits = 0\.0;\n/m, 'no depth, the tint set');
  assert.throws(() => spriteIndexedVertex(shippedShadow.replace('in vec4 aInstLight;', ''), { shadow: true }), /aInstLight/);
  assert.throws(() => spriteIndexedVertex(shippedShadow), /tintBits/, 'the sprite form refuses the shadow shader');
});

// E-191 step 2: keyed caster rows (a pose, a key, the shadow terms; a stamp row adds its light) carry no rotation: the
// rotation is a constant, the light a stamp row's attribute and the sun row's constant zero.
test('the caster rows\' forms have no rotation, and the stamp form keeps the row\'s light', () => {
  const instances = glslDeclarations(spriteIndexedVertex(shippedShadow, { shadow: true }));
  const sun = spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true });
  const stamp = spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true, light: true });
  for (const out of [sun, stamp]) {
    const decl = glslDeclarations(out);
    assert.deepEqual(decl.const.aInstRotCS, { type: 'vec2', value: 'vec2(1.0, 0.0)' }, 'no rotation attribute');
    // DX-SHADOW3D (plan §17.2): the row's frame, when it carries one, replaces the sprite's and mirrors it. B3: a u32
    // word (gpuQueueLayout.js KEYED_FRAME_ID): a piece's cast code is no frame; N-297's turn code from its bits.
    assert.deepEqual(['aInstXY', 'aInstSlot', 'aInstShadow', 'aInstFrame', 'aInstRotCS'].map((name) => decl.in[name]),
      ['vec2', 'float', 'vec4', 'uint', undefined]);
    // The statics, the frame the light sees, its mirror and its turn code, run (WebGL's and WebGPU's): 'a keyed caster row
    // casts what the instances' program casts' below.
  }
  assert.equal(instances.in.aInstFrame, undefined, 'the instances carry no frame');
  assert.equal(instances.in.aInstRotCS, 'vec2', 'the instances\' form keeps the rotation');
  assert.deepEqual(glslDeclarations(sun).const.aInstLight, { type: 'vec4', value: 'vec4(0.0)' }, 'a sun row has no light');
  assert.equal(glslDeclarations(stamp).in.aInstLight, 'vec4', 'a stamp row\'s light is an attribute');
  assert.throws(
    () => spriteIndexedVertex(shippedShadow.replace('in vec2 aInstRotCS;', ''), { shadow: true, casterRows: true }),
    /aInstRotCS/
  );
});

// E-220: the same three shadow forms in WGSL (WebGPU's keyed sun pass and keyed caster rows): the statics from the
// storage buffer, the slot an input at a free location, the shadow terms still an input, and constants for what a form
// has no stream for (no light of its own in the sun forms, no rotation in the caster rows').
test('the shadow WGSL forms read the statics by key and keep what each pass streams', () => {
  const forms = {
    sun: [spriteIndexedWgsl(shippedShadowWgsl, { shadow: true }), ['aQuad', 'aInstXY', 'aInstSlot', 'aInstRotCS', 'aInstShadow']],
    sunRows: [spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true }), ['aQuad', 'aInstXY', 'aInstSlot', 'aInstFrame', 'aInstShadow']],
    stampRows: [
      spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true, light: true }),
      ['aQuad', 'aInstXY', 'aInstSlot', 'aInstFrame', 'aInstShadow', 'aInstLight'],
    ],
  };
  for (const [form, [out, inputs]] of Object.entries(forms)) {
    const declared = wgslEntry(out, 'mainVert').inputs;
    assert.deepEqual(Object.keys(declared).sort(), [...inputs].sort(), `${form}: its inputs`);
    const locations = Object.values(declared).map((i) => i.at);
    assert.equal(new Set(locations).size, locations.length, `${form}: one input a location (${locations})`);
    const resources = wgslResources(out);
    assert.deepEqual(resources.uStatics, { at: '2:4', type: 'array<vec4<u32>>', access: 'read' }, form);
    // DX-ONEPATH item 4: the caster's record by key, from its own storage buffer.
    const ways = form === 'sun' ? undefined : { at: '2:10', type: 'array<vec4<u32>>', access: 'read' };
    assert.deepEqual(resources.uCasterWays, ways, `${form}: the records' buffer`);
  }
  assert.throws(() => spriteIndexedWgsl(shippedShadowWgsl), /TileUniforms|tintBits/, 'the sprite form refuses the shadow WGSL');
});

/** The sun map's uniforms (sunShadowMap.test.js's): no lamp, the camera at the origin, a sun up and to the right. */
const SUN_TERMS = sunMapTerms([0.3, -0.6, 0.7], new Float32Array(6));
const SUN_UNIFORMS = {
  uSun: [0, 0, 3, 1], uLight: [0, 0, 0, 0], uCam: [0, 0, 1, 0], uGroundInvScaleY: 2,
  uSunK: [SUN_TERMS[0], SUN_TERMS[1], 0, 0.75], uSunPerp: Array.from(SUN_TERMS.subarray(2, 6)),
};
/** A frame's three texels in the texture table (spriteRun.mjs frameTable's), untrimmed, its uv the whole atlas. */
const frameTexels = (w, h, base = [0, 0]) => [w, h, 0, 0, 1, 1, 0, 0, w, h, base[0], base[1]];
/** spriteIndexedWgsl declares weedTurnCode in a keyed form; the instances' plain source has none (sunShadowMap.test.js). */
const withTurnCode = (wgsl, code) => wgsl.replace('  var out: VertexOut;\n', `  var out: VertexOut;\n  let weedTurnCode = ${code.toFixed(1)};\n`);

// E-395, DX-SHADOW3D (plan §17.2), N-297, DX-ONEPATH item 4: a keyed caster row casts its statics as the instances' program
// casts the same values; a frame in its word (one above the textureId: 0, none) replaces the sprite's, mirrored by its bit,
// turned by its turn code; a caster's record with a frame of its own (not a piece root's) casts that one; its key, the slot.
test('a keyed caster row casts what the instances\' program casts, its frame, mirror, turn and record over its statics', () => {
  const rows = spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true });
  const plain = (code) => withTurnCode(shippedShadowWgsl, code);
  // Two frames: 0 a render whose rows lean back (frameBase.js: N-297's turn code turns it), 1 a plain 32 x 48 one.
  const base = new Float32Array(2);
  lutBaseFloats({ contact: 40.3, heightPerRow: 1.2 }, base, 0);
  const uTexLut = wgslTexture(6, 1, new Float32Array([...frameTexels(64, 64, Array.from(base)), ...frameTexels(32, 48)]));
  const row = { aInstXY: [100, 50], aInstShadow: [1.2, 0, 0, 0] };
  const sprite = { aInstScale: [1.5, 1.25], aInstAnchor: [0.5, 1] };
  const resources = { uTexLut, uniforms: SUN_UNIFORMS, ...MATRICES };
  const plainRun = (q, code, { texId = 0, depth = 0, scale = sprite.aInstScale } = {}) => runWgsl(plain(code), 'mainVert', {
    aQuad: q, ...row, ...sprite, aInstScale: scale, aInstRotCS: [1, 0], aInstDepth: depth, aInstTintBits: 0, aInstTexId: texId,
    aInstTileInv: [0, 0], aInstTileOff: [0, 0], aInstLight: [0, 0, 0, 0],
  }, resources).out;
  // The row's statics: the sprite's, its textureId 5 (no frame in the table: it casts nothing of its own).
  const statics = [f32Bits(1.5), f32Bits(1.25), f32Bits(0.5), f32Bits(1), 0, 0, f32Bits(5), 0, 0, 0, 0, 0];
  const rowRun = (q, frame, { slot = 0, ways = [0, 0, 0, 0], source = rows } = {}) => runWgsl(source, 'mainVert', { aQuad: q, ...row, aInstSlot: slot, aInstFrame: frame >>> 0 }, {
    ...resources,
    uStatics: new Uint32Array(Array.from({ length: slot + 1 }, () => statics).flat()),
    uCasterWays: new Uint32Array(Array.from({ length: slot + 1 }, () => ways).flat()),
    uAnimClips: new Uint32Array(4),
  }).out;
  const landing = (out) => [...out.position, ...out.vWorld, ...out.vAtlasUV, ...out.vLocal, ...out.vColor];
  // The WebGL rows' form, run the same (spriteGlslVertexRun): the statics and the records textures, a texel a key.
  const glslRows = spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true });
  const glslRowRun = (q, frame, { slot = 0, ways = [0, 0, 0, 0], source = glslRows, texels = statics } = {}) => {
    const keys = (texels) => new Uint32Array(Array.from({ length: slot + 1 }, () => texels).flat());
    const { gl_Position: position, ...out } = spriteGlslVertexRun(source, {}, {
      uniforms: SUN_UNIFORMS,
      resources: { uTexLut, uStatics: wgslTexture(3 * (slot + 1), 1, keys(texels)), uCasterWays: wgslTexture(slot + 1, 1, keys(ways)), uAnimClips: wgslTexture(1, 1, new Uint32Array(4)) },
      inputs: { aQuad: q, ...row, aInstSlot: slot, aInstFrame: frame >>> 0 },
    });
    return { position, ...out };
  };
  for (const q of CORNERS) {
    for (const [lang, run] of [['WGSL', rowRun], ['GLSL', glslRowRun]]) {
      near(landing(run(q, 1)), landing(plainRun(q, 0)), `${lang}: frame 0, corner ${q}`);
      near(landing(run(q, 2)), landing(plainRun(q, 0, { texId: 1 })), `${lang}: frame 1, corner ${q}`);
      near(landing(run(q, 2 | KEYED_FRAME_MIRROR)), landing(plainRun(q, 0, { texId: 1, scale: [-1.5, 1.25] })), `${lang}: mirrored, corner ${q}`);
      near(landing(run(q, 1 | (40 << KEYED_FRAME_TURN_SHIFT))), landing(plainRun(q, 40)), `${lang}: turned 40 steps, corner ${q}`);
      // A piece's cast code is no frame: not frame 1 (N-709, below: nothing at all).
      assert.notDeepEqual(landing(run(q, 2 | PIECE_CAST_LAYER0)), landing(run(q, 2)), `${lang}: a cast code, corner ${q}`);
      // DX-ONEPATH item 4: a record (its top bit) with its own frame (its second word, one above the textureId) and a code
      // (the depth float's -(code + 1)): a sun kind that casts no sprite shadow (3), full opacity (255 from bit 7).
      const code = 3 | (255 << 7);
      const record = [(0x80000000 | code) >>> 0, 2, 0, 0];
      near(landing(run(q, 0, { ways: record })), landing(plainRun(q, 0, { texId: 1, depth: -(code + 1) })), `${lang}: the record's frame, corner ${q}`);
      // The record's frame over the row's own (frame 0, mirrored): neither its frame nor its mirror.
      near(landing(run(q, 1 | KEYED_FRAME_MIRROR, { ways: record })), landing(plainRun(q, 0, { texId: 1, depth: -(code + 1) })), `${lang}: the record's frame over the row's, corner ${q}`);
    }
    // WebGL's instances' form (E-191: the statics by key, no frame word, no depth), its statics' textureId 1.
    const texels = [...statics.slice(0, 6), f32Bits(1), ...statics.slice(7)];
    const instances = spriteIndexedVertex(shippedShadow, { shadow: true });
    near(landing(glslRowRun(q, 0, { source: instances, texels })), landing(plainRun(q, 0, { texId: 1 })), `GLSL instances' form, corner ${q}`);
  }
  assert.notDeepEqual(landing(plainRun([1, 0], 40)), landing(plainRun([1, 0], 0)), 'the turn code turns the render');
  assert.notDeepEqual(landing(plainRun([1, 0], 0, { texId: 1, depth: -(3 | (255 << 7)) - 1 })), landing(plainRun([1, 0], 0, { texId: 1, depth: -(2 | (255 << 7)) - 1 })),
    'the code\'s kind matters');
  // E-395: the sun map's caster id, the row's entity: its key (its slot), one up.
  assert.equal(rowRun([0, 0], 1, { slot: 7, source: sunMapWgsl(rows) }).vSunId, 8, 'the row\'s key');
  assert.equal(glslRowRun([0, 0], 1, { slot: 7, source: sunMapVertex(glslRows) }).vSunId, 8, 'GLSL: the row\'s key');
});

// N-709: a caster row whose texture id comes out -1 (a piece's cast code over a sprite's statics, which the light slot's
// rows, a frame or two behind the statics, give a slot that went from a character to a sprite; a frame word with no
// id) has no frame: the shadow forms' head rounds the id down, so the table's guard skips it and
// the card has no size. Truncated, -0.5 was 0: it cast texture 0's frame.
test('N-709: a caster row with texture id -1 casts nothing, not texture 0', () => {
  const rows = spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true });
  // Two plain frames: 0 a 32 x 48 one, 1 a 64 x 64 one.
  const uTexLut = wgslTexture(6, 1, new Float32Array([...frameTexels(32, 48), ...frameTexels(64, 64)]));
  const sprite = (texId) => [f32Bits(1.5), f32Bits(1.25), f32Bits(0.5), f32Bits(1), 0, 0, f32Bits(texId), 0, 0, 0, 0, 0];
  const corners = (frame, texId, source = rows) => CORNERS.map((q) => runWgsl(source, 'mainVert', {
    aQuad: q, aInstXY: [100, 50], aInstShadow: [1.2, 0, 0, 0], aInstSlot: 0, aInstFrame: frame >>> 0,
  }, {
    uTexLut, uniforms: SUN_UNIFORMS, ...MATRICES, uStatics: new Uint32Array(sprite(texId)), uCasterWays: new Uint32Array(4),
    uAnimClips: new Uint32Array(4),
  }).out.position);
  const area = (p) => Math.abs((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[2][0] - p[0][0]) * (p[1][1] - p[0][1]));
  assert.ok(area(corners(1, 1)) > 1e-4, 'frame 0 casts a card');
  assert.ok(area(corners(0, 0)) > 1e-4, 'statics of texture 0 cast a card');
  for (const [what, frame, texId] of [
    ['a piece\'s cast code over a sprite\'s statics', PIECE_CAST_LAYER0, 1],
    ['a frame word with a turn and no id', 1 << KEYED_FRAME_TURN_SHIFT, 1],
    ['a frame word mirrored with no id', KEYED_FRAME_MIRROR, 1],
  ]) {
    for (const source of [rows, sunMapWgsl(rows)]) {
      const at = corners(frame, texId, source);
      for (const p of at) near(p, at[0], `${what}: every corner at one point`, 1e-9);
    }
  }
  // The GLSL twin's head: the same rounding, its id run on the CPU (glslAsWgsl).
  const tidLine = /^ {2}int tid = (.+);$/m.exec(shippedShadow);
  assert.ok(tidLine, 'the GLSL head\'s texture id');
  const glsl = glslAsWgsl(`int weedTid(float aInstTexId) {\n  return ${tidLine[1]};\n}\n`, { functions: ['weedTid'] });
  for (const [id, tid] of [[-1, -1], [0, 0], [3, 3], [2.9999, 3]]) {
    assert.equal(wgslCall(glsl, 'weedTid(id)', { id }, { returns: 'i32' }), tid, `GLSL: ${id}`);
  }
});

// DX-ONEPATH: no full caster row is a piece (the CPU expansion is gone): the full rows' maps' cards are the shipped
// source's, with no piece branch; the keyed rows' cast a root's layers (PIECE_CAST_GLSL).
test('the full rows\' map cards have no piece branch', () => {
  const fns = (wgsl) => wgslReflect(wgsl).functions.map((f) => f.name);
  assert.equal(glslFunction(sunMapVertex(shippedShadow), 'weedPieceCast'), null, 'the sun\'s');
  assert.equal(glslFunction(lampMapVertex(shippedShadow), 'weedPieceCast'), null, 'the lamps\'');
  assert.ok(!fns(sunMapWgsl(shippedShadowWgsl)).includes('weedPieceCast'), 'the sun\'s, WGSL');
  assert.ok(!fns(lampMapWgsl(shippedShadowWgsl)).includes('weedPieceCast'), 'the lamps\', WGSL');
  for (const [form, out] of Object.entries(castForms())) {
    assert.ok(form.endsWith('Wgsl') ? fns(out).includes('weedPieceCast') : glslFunction(out, 'weedPieceCast'), `${form}: the keyed rows' cast`);
  }
});

/** The piece layers' ground functions of each cast form, and the globals (GLSL) or WeedCast (WGSL) they read. */
const GROUND_FNS = ['weedPiecePoint', 'weedPieceGroundTop', 'weedPieceStandShare', 'weedPieceGroundPoint', 'weedPieceBaseShare'];
const GROUND_GLOBALS = ['weedPieceOff', 'weedPieceRot', 'weedPieceScale', 'weedPieceAnchor', 'weedPieceSeam', 'weedPieceTip', 'weedPieceTiltK',
  'weedPieceTilted', 'weedPieceSlab'];

/**
 * A cast form's ground functions as a run: (layer L, corner q, across) gives weedPieceGroundPoint's vec4, and (L) its
 * stand share, ground top and base share. The layer's terms as weedPieceRead and weedPieceCast leave them for an unturned
 * root (pieceGroundJs.mjs's layer): its offset, turn and mirror (a y scale of -1), anchor, seam, tip, tilt and slab.
 */
function groundRun(form, source) {
  const wgsl = form.endsWith('Wgsl');
  const module = wgsl ? wgslPart(source, ['WeedCast', ...GROUND_FNS]) : glslAsWgsl(source, { functions: GROUND_FNS, globals: GROUND_GLOBALS });
  const prelude = wgsl
    ? `let c = WeedCast(true, off, rot, scale, anchor, 0.0, true, seam, ${SLAB_ROWS}.0, flags.x > 0.5, flags.y, tip);`
    : 'weedPieceOff = off; weedPieceRot = rot; weedPieceScale = scale; weedPieceAnchor = anchor; weedPieceSeam = seam; ' +
      `weedPieceTip = tip; weedPieceTilted = flags.x > 0.5; weedPieceTiltK = flags.y; weedPieceSlab = ${SLAB_ROWS}.0;`;
  const c = wgsl ? 'c, ' : '';
  const terms = (L) => ({
    off: L.foot, rot: layerTurn(L), scale: [1, L.mirror ? -1 : 1], anchor: [L.ax ?? 0.5, L.ay ?? 1], seam: [L.seamX ?? 0, L.seamY],
    tip: layerTip(L), flags: [L.tilt ? 1 : 0, tiltK(L)], trim: [0, 0, L.w, L.h], size: [L.w, L.h],
  });
  return {
    point: (L, q, across) => wgslCall(module, `weedPieceGroundPoint(${c}q, trim, size, weedPieceStandShare(${c}trim, size), across)`,
      { ...terms(L), q, across }, { prelude }),
    shares: (L) => wgslCall(module, `vec4<f32>(weedPieceStandShare(${c}trim, size), weedPieceGroundTop(${c}trim, size), ` +
      `weedPieceBaseShare(${wgsl ? 'c' : ''}), 0.0)`, terms(L), { prelude }),
  };
}

/** Layers (pieceGroundJs.mjs's): a body standing on its row, tipping, lying; a turned pose's body and head, mirrored; a
 * body gone over by a tilt (45 degrees), and lying by one (90) drawn half a turn round; a mirrored fall the least span holds. */
const rad = (deg) => (deg * Math.PI) / 180;
const LAYERS = {
  standing: { w: 10, h: 40, turn: 0, foot: [0, -32], seamX: 0, seamY: -32 },
  tipping: { w: 10, h: 40, turn: rad(35), foot: [3, -32], seamX: 3, seamY: -32 },
  lying: { w: 10, h: 40, turn: rad(90), foot: [0, -32], seamX: 0, seamY: -32 },
  body: { w: 12, h: 44, turn: rad(55), mirror: true, foot: [-6, -5], seamX: -6, seamY: -5 },
  head: { w: 14, h: 14, ay: 58 / 14, turn: rad(55), mirror: true, foot: [-6, -5], seamX: -6, seamY: -5 },
  goneOver: { w: 12, h: 42, turn: 0, foot: [0, 0], seamX: 0, seamY: 0, tilt: 45 },
  lyingOver: { w: 12, h: 35, turn: Math.PI, foot: [0, 0], seamX: 0, seamY: 0, tilt: 90 },
  // The owner, 2026-12-08: a turned layer keeps three quarters of its width across the light (lpcTilt.test.js's body at
  // 62 degrees, its across the screen's x, where its terms alone give it less).
  stick: { w: 21, h: 48, ax: 13 / 21, turn: rad(62), mirror: true, foot: [3, -3], seamX: 3, seamY: -3 },
};
/** Across the light: the sun's (sunMapTerms' perp) up and to the right, the screen's x (a sun behind), and against it. */
const ACROSS = [[0.707, 0.707], [1, 0], [-0.707, 0.707]];

// N-486, N-489, N-515, N-487: the casters' maps stand a grounded layer on its seam: each corner casts from where it is
// over the floor, its width (from the seam's x) across the light by how much it stands, the slab its least height; a
// tilted step stands its tilt's cosine of its drawn height; ShadowCaster.baseRadius's share, 1 - lean. Each form's
// functions run against tests/reference/pieceGroundJs.mjs (whose landings tests/node/lpcTilt.test.js holds); the colour
// forms have none.
test('the casters\' maps land a grounded layer\'s corners where pieceGroundJs puts them, GLSL and WGSL, sun and lamps', () => {
  for (const [form, source] of Object.entries(castForms())) {
    const run = groundRun(form, source);
    for (const [name, L] of Object.entries(LAYERS)) {
      near(run.shares(L), [standShare(L), groundTop(L), baseShare(L), 0], `${form}, ${name}: stand share, ground top, base share`);
      for (const across of ACROSS) {
        for (const q of [...CORNERS, [0.25, 0.6]]) {
          near(run.point(L, q, across), groundPoint(L, q, standShare(L), across), `${form}, ${name}, across ${across}, point ${q}`);
        }
      }
    }
  }
  const colour = [spriteIndexedVertex(shipped, { poseBlock: 4096 }), spriteRowsWgsl(spriteIndexedWgsl(shippedWgsl), 4096)];
  for (const name of GROUND_FNS.slice(1)) assert.equal(glslFunction(colour[0], name), null, `the colour GLSL has no ${name}`);
  assert.equal(wgslStruct(colour[1], 'WeedPieceTerms').grounded, undefined, 'the colour WGSL reads no ground');
});

/**
 * A character of one piece that dies in four directions (tests/node/lpcShadowView.test.js's, with a tilt): it stands; facing
 * the camera it goes over (tilted 45 degrees) and lies (tilted 90, drawn once: shadow.view 'fromCamera'); its side falls
 * are turned poses; facing away it goes over and stays.
 */
function dyingDoc() {
  const layer = { layers: [{ p: 'body' }] };
  return {
    format: 'lpc-extended',
    version: 4,
    pieces: { body: { rect: [0, 0, 16, 32], at: [21, 30], pivot: [8, 16] } },
    frames: {
      stand: layer,
      over: { ...layer, tilt: 45 },
      lieDown: { ...layer, tilt: 90, shadow: { view: 'fromCamera' } },
      lieSide: { ...layer, turn: 90 },
    },
    actions: {
      die: {
        loop: false,
        directions: {
          down: [{ f: 'stand', t: 100 }, { f: 'over', t: 100 }, { f: 'lieDown', t: 200 }],
          left: [{ f: 'stand', t: 100 }, { f: 'lieSide', t: 200 }],
          right: [{ f: 'stand', t: 100 }, { f: 'lieSide', t: 200 }],
          up: [{ f: 'stand', t: 100 }, { f: 'over', t: 200 }],
        },
      },
    },
  };
}
const ANIM_PIECE_ROOT = 0x80000000;
/** A root's statics words 0 to 3 (its scale, its anchor) and 4 to 7 (its clock at `units`, its tint, its clip). */
const rootStatics = (clip, units, scale = [1.5, 1.25], anchor = [0.3, 0.8]) => ({
  s0: { u32: [f32Bits(scale[0]), f32Bits(scale[1]), f32Bits(anchor[0]), f32Bits(anchor[1])] },
  s1: { u32: [(ANIM_PIECE_ROOT | units) >>> 0, 0xff000000, clip << 16, 0] },
});
const UNITS = [0, 150, 250, 1e5];
const CLIP_TABLE = `@group(2) @binding(${ANIM_CLIPS_BINDING}) var<storage, read> uAnimClips: array<vec4<u32>>;\n`;
const CLIP_TEXEL = `${CLIP_TABLE}fn weedClipTexel(at: u32) -> vec4<u32> { return uAnimClips[at]; }\n`;
const READ_GLOBALS = ['weedPieceOff', 'weedPieceRot', 'weedPieceScale', 'weedPieceAnchor', 'weedPieceTex', 'weedPieceA8', 'weedPieceLayerCount', 'uAnimNowMs'];
const GROUND_READ_GLOBALS = ['weedPieceGrounded', 'weedPieceTilted', 'weedPieceTiltK', 'weedPieceSeamX', 'weedPieceSeamY', 'weedPieceSlab'];

/**
 * The dying character's clip table, each clip's box moved (an Adobe-shaped root's: a .lpc clip's is 0, its pivot the
 * ground point) so a root's pivot (its anchor's point of the box) is off the ground and the seam's row not 0.
 */
function dyingTable(asset) {
  const { data } = packAnimClips([], [], null, [null, asset]);
  const f32 = new Float32Array(data.buffer, data.byteOffset, data.length);
  for (let clip = 0; clip < data[3]; clip++) f32.set([-12, -40, 10, 0], (data[2] + clip * PIECE_CLIP_TEXELS) * 4 + 8);
  return data;
}
/**
 * Where pieceRowRun's row stands and how it is turned; its instance, an entity's (its G-buffer word's low bits, gbufWord.js,
 * entity 5's) standing on no other row's foot (the words' z).
 */
const ROW_XY = [200, 120];
const ROW_CS = [Math.cos(0.3), Math.sin(0.3)];
const ROW_INSTANCE = { aInstXY: ROW_XY, aInstRotCS: ROW_CS, aInstScale: [1.5, 1.25], aInstAnchor: [0.3, 0.8], aInstGbuf: [6, 0, -1e30] };
/**
 * A by-row program (WebGL's or WebGPU's) run whole for corner `aQuad` of queue row 7, standing at ROW_XY turned by ROW_CS:
 * a piece root of `data`'s clip `clip` with its clock at `units` (rootStatics' words; the clip table WebGPU's buffer,
 * WebGL's texture), or with `root` false a sprite of the same scale and anchor. `uniforms` by name.
 * @returns {Record<string, number|number[]>} its outputs by name
 */
function pieceRowRun(source, { data, clip = 0, units = 0, root = true, aQuad = [1, 1], uniforms = {} }) {
  const { s0, s1 } = rootStatics(clip, units);
  const statics = [...s0.u32, ...(root ? s1.u32 : [0, 0xff000000, 0, 0]), 0, 0, 0, 0];
  const instance = { ...ROW_INSTANCE, aQuad };
  if (source.includes('@vertex')) {
    return spriteRowVertexRun(source, instance, { statics, row: 7, word: 7, uniforms, resources: { uAnimClips: data }, inputs: { aInstGbuf: instance.aInstGbuf } });
  }
  const rows = Math.ceil(data.length / 4 / 1024);
  const texels = new Uint32Array(1024 * rows * 4);
  texels.set(data);
  return spriteGlslVertexRun(source, instance, {
    statics, row: 7, inputs: { aInstRow: 7 }, uniforms: { uAnimNowMs: 0, ...uniforms }, resources: { uAnimClips: wgslTexture(1024, rows, texels) },
  });
}
/** The terms the step a root's clock shows says (its frame's tilt or turn), from the asset and the table's box. */
function stepTerms(asset, data, clip, units, scale, anchor) {
  const word = tableStepWord(data, clip, units);
  const frame = dyingDoc().frames[asset.frameNames[asset.stepFrame[asset.clipFrameStart[clip] + pieceClipFrame(asset, clip, units, false)]]];
  const box = new Float32Array(data.buffer, data.byteOffset, data.length).subarray((data[2] + clip * PIECE_CLIP_TEXELS) * 4 + 8);
  // A version 4 file's frames rest on the ground row: a tilted step stands on the ground point, a turned pose on its row.
  const pivotY = box[1] + (box[3] - box[1]) * anchor[1];
  return {
    layers: word & PIECE_STEP_LAYERS, grounded: !!(frame.tilt || frame.turn), tilted: !!frame.tilt,
    tiltK: frame.tilt ? (tiltCode(frame.tilt) - 1) / 0xfffe : 1, seamY: -pivotY * scale[1], slab: Math.max(SLAB_ROWS * Math.abs(scale[1]), 1e-3),
    turned: !!frame.turn,
  };
}
// N-486, N-489, N-515: every form that reads a piece layer takes the count from the step's count word's low half (less
// its view and turned-pose bits); the casters' forms its ground code from the high half: grounded, tilted (a code without
// the turned-pose flag) and the tilt's cosine; the seam's row from the ground in the root's space (scaled), a turned
// pose's seam x under the layer's pivot; the slab, two cell rows. Run against the asset (dyingDoc) through the clip table.
test('the piece forms read the step\'s count and ground code from the clip table, GLSL and WGSL', () => {
  const asset = lpcPieceAsset('dying', dyingDoc());
  const data = dyingTable(asset);
  const forms = castForms();
  const runs = {
    colourGlsl: glslAsWgsl(spriteIndexedVertex(shipped, { poseBlock: 4096 }), { functions: ['weedPieceStep', 'weedPieceRead'], globals: READ_GLOBALS, given: CLIP_TEXEL, returns: { weedClipTexel: 'uvec4' } }),
    colourWgsl: CLIP_TABLE + wgslPart(spriteRowsWgsl(spriteIndexedWgsl(shippedWgsl), 4096), ['WeedPieceTerms', 'weedPieceStep', 'weedPieceRead']),
  };
  for (const form of ['sunGlsl', 'lampGlsl']) {
    runs[form] = glslAsWgsl(forms[form], { functions: ['weedPieceStep', 'weedPieceRead'], globals: [...READ_GLOBALS, ...GROUND_READ_GLOBALS], given: CLIP_TEXEL, returns: { weedClipTexel: 'uvec4' } });
  }
  for (const form of ['sunWgsl', 'lampWgsl']) runs[form] = CLIP_TABLE + wgslPart(forms[form], ['WeedPieceTerms', 'weedPieceStep', 'weedPieceRead']);
  const resources = { uAnimClips: data };
  for (const [form, module] of Object.entries(runs)) {
    const wgsl = form.endsWith('Wgsl');
    const ground = !form.startsWith('colour');
    const call = (expr, args) => wgslCall(module, expr, args, { prelude: wgsl ? 'let t = weedPieceRead(s0, s1, 0u);' : 'let ok = weedPieceRead(s0, s1, 0u);', resources });
    for (const [clip, name] of asset.clipNames.entries()) {
      for (const units of UNITS) {
        for (const scale of [[1.5, 1.25], [-1, 2]]) {
          const at = `${form}, ${name} at ${units}, scale ${scale}`;
          const expected = stepTerms(asset, data, clip, units, scale, [0.3, 0.8]);
          const args = rootStatics(clip, units, scale);
          const count = call(wgsl ? 'vec4<f32>(f32(t.layers))' : 'vec4<f32>(f32(weedPieceLayerCount))', args)[0];
          assert.equal(count, expected.layers, `${at}: the count`);
          if (!ground) continue;
          const g = wgsl
            ? call('vec4<f32>(select(0.0, 1.0, t.grounded), select(0.0, 1.0, t.tilted), t.tiltK, t.slab)', args)
            : call('vec4<f32>(select(0.0, 1.0, weedPieceGrounded), select(0.0, 1.0, weedPieceTilted), weedPieceTiltK, weedPieceSlab)', args);
          near(g, [+expected.grounded, +expected.tilted, expected.tiltK, expected.slab], `${at}: grounded, tilted, the tilt's cosine, the slab`, 1e-5);
          const seam = call(wgsl ? 'vec4<f32>(t.seamX, t.seamY, t.off.x, 0.0)' : 'vec4<f32>(weedPieceSeamX, weedPieceSeamY, weedPieceOff.x, 0.0)', args);
          near(seam.slice(0, 2), [expected.turned ? seam[2] : 0, expected.seamY], `${at}: the seam`, 1e-5);
        }
      }
    }
  }
  assert.equal(stepTerms(asset, data, asset.clipNameToId['die/left'], 1e5, [1, 1], [0.5, 1]).turned, true, 'a turned pose is read');
  near(stepTerms(asset, data, asset.clipNameToId['die/up'], 1e5, [1, 1], [0.5, 1]).tiltK, Math.SQRT1_2, 'a tilt\'s cosine', 1e-4);
});

// DX-GPUANIM phase 6 step 7, N-486, N-515: a keyed caster row casts a piece root's layer turned by the root's turn (its row's
// shadow offsets): its offset and turn, the seam turned with it, and the tip a tilted step tips by (the root's turn) or a
// turned pose's (the layer's). DX-LPCFACING FC-3: the clip it reads is the one the light sees (weedCastClip at the root's
// clock), the sun's ray and the caster's view for it.
test('a keyed caster row casts the root\'s layer turned with the root, from the clip the light sees, GLSL and WGSL', () => {
  const asset = lpcPieceAsset('dying', dyingDoc());
  const data = dyingTable(asset);
  const forms = castForms();
  const r = [Math.cos(0.4), Math.sin(0.4)];
  const turn = ([x, y]) => [r[0] * x - r[1] * y, r[1] * x + r[0] * y];
  const glsl = (source) => glslAsWgsl(source, {
    functions: ['weedPieceStep', 'weedPieceRead', 'weedCastClip', 'weedPieceCast'],
    globals: [...READ_GLOBALS, ...GROUND_READ_GLOBALS, 'weedPieceSeam', 'weedPieceTip', 'weedPiece', 'aInstScale', 'aInstAnchor', 'aInstTexId', 'aInstShadow'],
    given: CLIP_TEXEL, returns: { weedClipTexel: 'uvec4' },
  });
  const wgslRead = CLIP_TABLE + wgslPart(forms.sunWgsl, ['WeedPieceTerms', 'weedPieceStep', 'weedPieceRead']);
  const resources = { uAnimClips: data };
  const code = { u32: PIECE_CAST_LAYER0 >>> 0 };
  const down = asset.clipNameToId['die/down'];
  for (const [form, source] of Object.entries(forms)) {
    const wgsl = form.endsWith('Wgsl');
    const module = wgsl ? CLIP_TABLE + wgslPart(source, ['WeedPieceTerms', 'weedPieceStep', 'weedPieceRead', 'weedCastClip', 'WeedCast', 'weedPieceCast']) : glsl(source);
    for (const [view, ray] of [[CASTER_WAY_VIEW_AUTO, [-1, 0]], [CAST_VIEW.FROM_LIGHT, [-1, 0]], [CASTER_WAY_VIEW_FROM_CAMERA, [0.3, -0.9]], [CASTER_WAY_VIEW_AUTO, [0, 1]]]) {
      for (const [units, scale] of [[0, [1.5, 1.25]], [150, [1.5, 1.25]], [150, [-1.5, 1.25]], [1e5, [-1, 2]]]) {
        const at = `${form}, view ${view}, ray ${ray}, at ${units}, scale ${scale}`;
        const args = { ...rootStatics(down, units, scale), code, r, ray, view: { u32: view } };
        const call = (expr) => wgslCall(module, expr, args, wgsl
          ? { prelude: 'let c = weedPieceCast(s0, s1, code, r, ray, view);', resources }
          : { prelude: 'aInstShadow = vec4<f32>(1.0, r, 0.0); weedPieceCast(s0, s1, code, ray, view);', resources });
        const [sx, sy, tx, ty] = call(wgsl ? 'vec4<f32>(c.seam, c.tip)' : 'vec4<f32>(weedPieceSeam, weedPieceTip)');
        const [ox, oy, cx, cy] = call(wgsl ? 'vec4<f32>(c.off, c.rot)' : 'vec4<f32>(weedPieceOff, weedPieceRot)');
        // The layer of the clip the light sees, as weedPieceRead reads it in the root's own space.
        const seen = castClip(data, down, ray[0], ray[1], scale[0] < 0, view, units);
        const read = (expr) => wgslCall(wgslRead, expr, rootStatics(seen, units, scale), { prelude: 'let t = weedPieceRead(s0, s1, 0u);', resources });
        const [seamX, seamY, tilted] = read('vec4<f32>(t.seamX, t.seamY, select(0.0, 1.0, t.tilted), 0.0)');
        const [offX, offY, rotX, rotY] = read('vec4<f32>(t.off, t.rot)');
        near([ox, oy, cx, cy], [...turn([offX, offY]), ...turn([rotX, rotY])], `${at}: the layer turned with the root`, 1e-5);
        near([sx, sy], turn([seamX, seamY]), `${at}: the seam turned with the root`, 1e-5);
        near([tx, ty], tilted ? r : turn([rotX, rotY]), `${at}: the tip`, 1e-5);
      }
    }
  }
  // The light's clip matters here: lying facing the camera (marked fromCamera), a sun in the east casts the drawing
  // facing the camera while the caster's view is auto, the side's turned pose for fromLight.
  assert.notEqual(castClip(data, down, -1, 0, false, CASTER_WAY_VIEW_AUTO, 1e5), castClip(data, down, -1, 0, false, CAST_VIEW.FROM_LIGHT, 1e5));
});

// setSprite({ view }) and a `.lpc` frame's shadow.view (tests/reference/pieceClipJs.mjs holds weedCastClip's JS twin): the
// keyed casters' maps cast the clip drawn for a caster whose view for that light is fromCamera, and for one whose view is
// auto while the step drawn says so (its count word's PIECE_STEP_VIEW_FROM_CAMERA, at the root's clock); fromLight, the
// direction that faces the light.
test('the casters\' clip takes the view: fromCamera, or auto on a step marked fromCamera, casts the clip drawn', () => {
  const asset = lpcPieceAsset('dying', dyingDoc());
  const data = dyingTable(asset);
  const rays = [[-1, 0], [1, 0], [0, 1], [0.3, -0.9]];
  const views = [CASTER_WAY_VIEW_AUTO, CAST_VIEW.FROM_LIGHT, CASTER_WAY_VIEW_FROM_CAMERA];
  for (const [form, source] of Object.entries(castForms())) {
    const module = form.endsWith('Wgsl')
      ? CLIP_TABLE + wgslPart(source, ['weedPieceStep', 'weedCastClip'])
      : glslAsWgsl(source, { functions: ['weedPieceStep', 'weedCastClip'], globals: ['uAnimNowMs'], given: CLIP_TEXEL, returns: { weedClipTexel: 'uvec4' } });
    const call = rays.map((_, i) => `weedCastClip(clip, ray${i}, mirrored > 0.5, view, s1)`).join(', ');
    for (const clip of [asset.clipNameToId['die/down'], asset.clipNameToId['die/left']]) {
      for (const view of views) {
        for (const mirrored of [0, 1]) {
          for (const units of [0, 1e5]) {
            const args = { clip: { u32: clip }, mirrored, view: { u32: view }, s1: rootStatics(clip, units).s1 };
            rays.forEach((ray, i) => { args[`ray${i}`] = ray; });
            const got = wgslCall(module, `vec4<u32>(${call})`, args, { returns: 'vec4<u32>', resources: { uAnimClips: data } });
            const expected = rays.map(([rx, ry]) => castClip(data, clip, rx, ry, mirrored === 1, view, units));
            assert.deepEqual(got, expected, `${form}: ${asset.clipNames[clip]}, view ${view}, mirrored ${mirrored}, at ${units}`);
          }
        }
      }
    }
  }
});

// N-533: the G-buffer stands a card's pixels on vFootY (faceMapVertex), and a layer's own trimmed bottom is no foot (an
// .lpc head stood at its chin). A by-row G-buffer program stands every layer of a piece root on its character's feet (the
// root's place before the layer's offset), its points as high as the casters stand them: the rise over the root while the
// step stands, along the seam's tip times the tilt's cosine on a grounded step. The colour forms keep no foot and read no
// ground; the faceMap mark is gone from every by-row G-buffer form and stays a comment elsewhere.
test('a by-row G-buffer program stands a piece root\'s layers on the character\'s feet', () => {
  const gbufGlsl = spriteIndexedVertex(faceMapVertex(shipped, { gbuf: true }), { poseBlock: 4096 });
  const gbufWgsl = spriteRowsWgsl(spriteIndexedWgsl(faceMapWgsl(shippedWgsl, { gbuf: true })), 4096);
  const colourGlsl = spriteIndexedVertex(shipped, { poseBlock: 4096 });
  const colourWgsl = spriteRowsWgsl(spriteIndexedWgsl(shippedWgsl), 4096);
  const asset = lpcPieceAsset('dying', dyingDoc());
  const data = dyingTable(asset);
  const resources = { uAnimClips: data };
  const glslFoot = glslAsWgsl(gbufGlsl, {
    functions: ['weedPieceStep', 'weedPieceRead', 'weedPieceLayer', 'weedPieceFootY'],
    globals: [...READ_GLOBALS, ...GROUND_READ_GLOBALS, 'aInstXY', 'aInstRotCS', 'aInstScale', 'aInstAnchor', 'aInstTexId', 'weedRootXY', 'weedPieceRow',
      'weedPieceLayerIndex', 'weedTintBits', 'weedFootSeam', 'weedFootTip', 'weedFootK'],
    given: CLIP_TEXEL, returns: { weedClipTexel: 'uvec4' },
  });
  const wgslFoot = CLIP_TABLE + wgslPart(gbufWgsl, ['WeedPieceTerms', 'weedPieceStep', 'weedPieceRead', 'WeedPiece', 'weedPieceLayer', 'weedPieceFootY']);
  const root = [200, 120];
  const r = [Math.cos(0.3), Math.sin(0.3)];
  const turn = ([x, y]) => [r[0] * x - r[1] * y, r[1] * x + r[0] * y];
  const read = (clip, units, scale) => wgslCall(wgslFoot, 'vec4<f32>(t.seamX, t.seamY, select(0.0, 1.0, t.grounded), select(0.0, 1.0, t.tilted))',
    rootStatics(clip, units, scale), { prelude: 'let t = weedPieceRead(s0, s1, 0u);', resources });
  for (const [clip, name] of asset.clipNames.entries()) {
    for (const [units, scale] of UNITS.map((u, i) => [u, i % 2 ? [-1.5, 1.25] : [1.5, 1.25]])) {
      const args = { ...rootStatics(clip, units, scale), root, r };
      // The layer's foot terms: none standing; a grounded step's seam turned with the root, its tip, its tilt's cosine.
      const [seamX, seamY, grounded, tilted] = read(clip, units, scale);
      const k = stepTerms(asset, data, clip, units, scale, [0.3, 0.8]).tiltK;
      const wgslTerms = wgslCall(wgslFoot, 'vec4<f32>(p.footSeam, p.footK, f32(p.layers))', args, { prelude: 'let p = weedPieceLayer(s0, s1, 0u, root, r);', resources });
      const wgslTip = wgslCall(wgslFoot, 'vec4<f32>(p.footTip, p.rot)', args, { prelude: 'let p = weedPieceLayer(s0, s1, 0u, root, r);', resources });
      const layerRot = wgslTip.slice(2);
      const tip = !grounded ? [1, 0] : tilted ? r : layerRot;
      near(wgslTerms.slice(0, 3), [...(grounded ? turn([seamX, seamY]) : [0, 0]), k], `WGSL, ${name} at ${units}: the seam and the tilt's cosine`, 1e-5);
      near(wgslTip.slice(0, 2), tip, `WGSL, ${name} at ${units}: the tip`, 1e-5);
      const glslPrelude = 'aInstXY = root; aInstRotCS = r; weedPieceLayer(s0, s1, 0u);';
      near(wgslCall(glslFoot, 'vec4<f32>(weedFootSeam, weedFootK, select(0.0, 1.0, weedPieceRow))', args, { prelude: glslPrelude, resources }),
        [...wgslTerms.slice(0, 3), 1], `GLSL, ${name} at ${units}: the seam, the cosine, a layer`, 1e-5);
      near(wgslCall(glslFoot, 'vec4<f32>(weedFootTip, weedRootXY)', args, { prelude: glslPrelude, resources }), [...tip, ...root],
        `GLSL, ${name} at ${units}: the tip, the root's place before the layer moves it`, 1e-5);
    }
  }
  // The foot under a point: its y plus its height along the tip times the cosine (PIECE_GROUND_GLSL's h).
  for (const L of [LAYERS.standing, LAYERS.tipping, LAYERS.goneOver, LAYERS.lyingOver]) {
    for (const q of CORNERS) {
      const p = layerPoint(L, q);
      const world = [root[0] + p[0], root[1] + p[1]];
      const seam = [L.seamX ?? 0, L.seamY];
      const [tx, ty] = layerTip(L);
      const d = [p[0] - seam[0], p[1] - seam[1]];
      const expected = world[1] + tiltK(L) * (ty * d[0] - tx * d[1]) * tx;
      const args = { world, root, seam, t: [tx, ty], k: tiltK(L) };
      near(wgslCall(wgslFoot, 'weedPieceFootY(world, root, seam, t, k)', args, { returns: 'f32' }), expected, `WGSL foot, corner ${q}`);
      near(wgslCall(glslFoot, 'weedPieceFootY(world)', args, { returns: 'f32', prelude: 'weedRootXY = root; weedFootSeam = seam; weedFootTip = t; weedFootK = k;' }),
        expected, `GLSL foot, corner ${q}`);
      if (L === LAYERS.standing) near(expected, root[1] + L.seamY, 'standing, every point\'s foot is its row', 1e-9);
    }
  }
  // The mains, run whole for the root's layer: its vFootY the foot under each corner's point (at its place), from the
  // root's place before the layer moves it; standing, the root's row. A sprite's row keeps its own foot.
  for (const [lang, source] of [['GLSL', gbufGlsl], ['WGSL', gbufWgsl]]) {
    for (const [clip, name] of asset.clipNames.entries()) {
      for (const units of UNITS.slice(0, 3)) {
        const args = { ...rootStatics(clip, units), root: ROW_XY, r: ROW_CS };
        for (const q of CORNERS) {
          const out = pieceRowRun(source, { data, clip, units, aQuad: q });
          const world = (out.gl_Position ?? out.position).slice(0, 2);
          const foot = wgslCall(wgslFoot, 'weedPieceFootY(world, root, p.footSeam, p.footTip, p.footK)', { ...args, world },
            { prelude: 'let p = weedPieceLayer(s0, s1, 0u, root, r);', returns: 'f32', resources });
          near(out.vFootY, foot, `${lang}, ${name} at ${units}, corner ${q}: the foot under the point`);
          if (units === 0) near(out.vFootY, ROW_XY[1], `${lang}, ${name}: standing, the root's row`);
        }
      }
    }
  }
  // A sprite's row keeps a sprite's foot: the plain G-buffer programs' for the same instance.
  const plain = {
    GLSL: (q) => spriteGlslVertexRun(faceMapVertex(shipped, { gbuf: true }), { ...ROW_INSTANCE, aQuad: q }),
    WGSL: (q) => spriteVertexRun(faceMapWgsl(shippedWgsl, { gbuf: true }), { ...ROW_INSTANCE, aQuad: q }),
  };
  for (const [lang, source] of [['GLSL', gbufGlsl], ['WGSL', gbufWgsl]]) {
    for (const q of CORNERS) near(pieceRowRun(source, { data, root: false, aQuad: q }).vFootY, plain[lang](q).vFootY, `${lang}: a sprite's row, corner ${q}`);
  }
  // N-699: kept pin: the globals a sprite's row must find reset (N-656: no layer, layer 0 of 0); a CPU run's globals start
  // at 0 and a GPU's are undefined, so no run tells these lines missing.
  assert.ok(gbufGlsl.includes('  weedPieceRow = false;\n  weedPieceLayerIndex = 0u;\n  weedPieceLayerCount = 0u;\n  if ((weedS1.x & 0x80000000u) != 0u) weedPieceLayer('), 'a sprite row is no layer, layer 0 of 0 (N-656)');
  for (const [form, out] of Object.entries({ gbufGlsl, gbufWgsl })) assert.ok(!out.includes('weed:pieceFoot'), `${form}: the mark taken`);
  // The colour forms: no foot, no ground (the root kept for pixel depth only).
  assert.equal(glslFunction(colourGlsl, 'weedPieceFootY'), null, 'colourGlsl: no foot');
  assert.ok(!wgslReflect(colourWgsl).functions.some((f) => f.name === 'weedPieceFootY'), 'colourWgsl: no foot');
  assert.equal(wgslStruct(colourWgsl, 'WeedPiece').footTip, undefined, 'colourWgsl: no foot terms');
  assert.ok(faceMapVertex(shipped, { gbuf: true }).includes('  // weed:pieceFoot\n'), 'the face map leaves its mark for the piece forms');
  assert.ok(spriteIndexedVertex(faceMapVertex(shipped, { gbuf: true })).includes('  // weed:pieceFoot\n'), 'an indexed form not by row keeps it, a comment');
});

// N-534: with pixel depth a piece root's layer stands on the root (the painter's line, adobeRootSortLine.test.js), not on its
// own pivot: in the G-buffer's programs (their depth before the pieces) and the colour ones (the pieces before the depth).
test('a by-row program with pixel depth stands a piece root\'s layers\' depth on the character\'s feet', () => {
  const asset = lpcPieceAsset('dying', dyingDoc());
  const data = dyingTable(asset);
  const gbufGlsl = spriteIndexedVertex(gbufDepthVertex(faceMapVertex(shipped, { gbuf: true })), { poseBlock: 4096 });
  const gbufWgsl = spriteRowsWgsl(gbufDepthWgsl(spriteIndexedWgsl(faceMapWgsl(shippedWgsl, { gbuf: true }))), 4096);
  const rowGlsl = spriteIndexedVertex(shipped, { poseBlock: 4096 });
  const forms = {
    gbufGlsl,
    gbufWgsl,
    colourGlsl: pixelDepthVertex(rowGlsl, { faces: false }),
    colourFacesGlsl: pixelDepthVertex(rowGlsl, { faces: true, cull: 'heights' }),
    colourWgsl: spriteRowsWgsl(pixelDepthWgsl(spriteIndexedWgsl(shippedWgsl), { faces: true, cull: 'flat' }), 4096),
  };
  // Each program run whole for the root's layer (moved off the root by its offset): the foot its depth stands on (uDepth.x
  // 1: the G-buffer's from uFaceSpace.y) is the root's row, a sprite's row its own; pixelDepth.test.js runs the depth.
  const footOf = (form, out) => (form.startsWith('gbuf') ? out.vGbufPainter[1] : form.endsWith('Wgsl') ? out.vDepthFoot[0] : out.vFootFloor);
  const uniforms = { uDepth: [1, 1, 0, 1], uFaceSpace: [1, 1, 0, 1] };
  for (const [form, out] of Object.entries(forms)) {
    // One corner a step: the foot is the instance's, not its corner's.
    for (const [clip, name] of asset.clipNames.entries()) {
      for (const units of [0, 250]) near(footOf(form, pieceRowRun(out, { data, clip, units, uniforms })), ROW_XY[1], `${form}, ${name} at ${units}`);
    }
    near(footOf(form, pieceRowRun(out, { data, root: false, uniforms })), ROW_XY[1], `${form}: a sprite's row, its own`);
  }
  // Not by row (no pieces): the instance's own y, as before.
  for (const [form, source] of Object.entries({ 'not by row': pixelDepthVertex(spriteIndexedVertex(shipped)), 'a full row': pixelDepthVertex(shipped) })) {
    near(spriteGlslVertexRun(source, { ...ROW_INSTANCE, aQuad: [1, 1] }, { uniforms }).vFootFloor, ROW_XY[1], `${form}: its own y`);
  }
});

// N-656: all of a root's layers stand on its foot, so the painter step (an instance's low 7 bits) alone orders them. A
// root whose layers crossed a multiple of 128 drew the later ones behind (long hair behind the torso, by turns as the
// batch moved). The programs' step, evaluated here from their own text: a layer's is its root's, clamped so the last
// fits, plus its index; any other row's (index and count 0) is its own. DX-GPUDECO: an entity's attached decorations
// stand on its foot too (a tree's branches, which flickered in and out of each other as the batch moved): each takes
// its run's step the same way, from its attach texel's RUN word (weedDecoRun: its index | the run's length << 16).
test('a piece root\'s layers and an entity\'s attached decorations keep their order across a multiple of 128; any other row keeps its own step', () => {
  const rowGlsl = spriteIndexedVertex(shipped, { poseBlock: 4096 });
  const forms = {
    gbufGlsl: spriteIndexedVertex(gbufDepthVertex(faceMapVertex(shipped, { gbuf: true })), { poseBlock: 4096 }),
    colourGlsl: pixelDepthVertex(rowGlsl, { faces: false }),
    colourWgsl: spriteRowsWgsl(pixelDepthWgsl(spriteIndexedWgsl(shippedWgsl), { faces: true, cull: 'flat' }), 4096),
  };
  for (const [form, out] of Object.entries(forms)) {
    const wgsl = form.endsWith('Wgsl');
    const head = wgsl ? 'f32(min(min((weedInstance' : 'float(min(min((uint(gl_InstanceID)';
    const at = out.indexOf(head);
    assert.ok(at >= 0, `${form}: the layers' step`);
    let depth = 0, end = at + head.indexOf('(');
    do { depth += out[end] === '(' ? 1 : out[end] === ')' ? -1 : 0; end++; } while (depth > 0);
    const js = out.slice(at, end)
      .replace(wgsl ? /^f32/ : /^float/, '')
      .replace(wgsl ? /weedInstance/g : /uint\(gl_InstanceID\)/g, 'id')
      .replace(/weedPieceLayerIndex/g, 'j').replace(/weedPieceLayerCount/g, 'n').replace(/weedDecoRun/g, 'r')
      .replace(/(\d+)u\b/g, '$1').replace(/\bmin\(/g, 'Math.min(');
    const step = new Function('id', 'j', 'n', 'r', `return ${js};`);
    const run = (index, length) => (index | (length << DECO_RUN_COUNT_SHIFT)) >>> 0;
    for (let id = 0; id < 400; id++) assert.equal(step(id, 0, 0, 0), id & 127, `${form}: a row neither a piece nor attached, ${id}`);
    for (const n of [1, 2, 4, 6, 9, 16]) {
      for (let root = 0; root < 300; root++) {
        for (let j = 1; j < n; j++) {
          assert.ok(step(root + j, j, n, 0) > step(root + j - 1, j - 1, n, 0), `${form}: ${n} layers from ${root}, layer ${j}`);
          assert.ok(step(root + j, 0, 0, run(j, n)) > step(root + j - 1, 0, 0, run(j - 1, n)), `${form}: ${n} decorations from ${root}, the ${j}th`);
        }
        assert.ok(step(root + n - 1, n - 1, n, 0) <= 127, `${form}: ${n} layers from ${root}, the last fits`);
        assert.ok(step(root + n - 1, 0, 0, run(n - 1, n)) <= 127, `${form}: ${n} decorations from ${root}, the last fits`);
      }
    }
  }
  // A program that draws no rows (no pieces, no attached decorations) keeps the instance's own step.
  for (const [form, out] of Object.entries({ 'a full row': pixelDepthVertex(shipped, { faces: false }) })) {
    assert.ok(out.includes('float(gl_InstanceID & 127)') && !out.includes('weedDecoRun'), `${form}: its own step`);
  }
});

// N-487 (R-2263): a piece root's caster rows take its caster's record as a sprite's do: its code (the kinds, a kind none
// collapsing its layers in the maps' early outs; its opacity) and its base, not a frame of its own (a character of layers
// has none). The base stands the layers' card on its edge towards the light, a grounded layer's by how much it stands
// (weedPieceBaseShare, run against pieceGroundJs above). N-699: these stay pins: the lines sit in the maps' mains, and a
// piece root's whole caster row needs the root's layer placed as the CPU draws it, which no test here builds.
test('a piece root\'s caster rows take its record\'s code and base, not a frame of its own', () => {
  const { sunGlsl: sun, lampGlsl: lamp, sunWgsl, lampWgsl } = castForms();
  for (const [form, out] of Object.entries({ sun, lamp })) {
    // N-699: kept pin: as above.
    assert.ok(out.includes('\n  uvec4 weedW = texelFetch(uCasterWays, ivec2(weedRow & 1023, weedRow >> 10), 0);\n  if ((weedW.x & 0x80000000u) != 0u) {\n'),
      `${form}: every row's record, a piece root's too`);
    // N-699: kept pin: as above.
    assert.ok(out.includes('    if ((weedW.y & 1048575u) != 0u && (weedS1.x & 0x80000000u) == 0u) {\n      weedOwn = true;\n'), `${form}: no frame of its own for a root`);
  }
  // N-699: kept pin: as above.
  assert.ok(sun.includes('      wpLand += toSun * (castBaseRadius * weedPieceBaseShare());\n'), 'the sun: a grounded layer on its base\'s edge');
  // N-699: kept pin: as above.
  assert.ok(sun.includes('      vec2 wpFoot = vec2(aInstXY.x, (aInstXY.y - min(wpH, wpF)) * uGroundInvScaleY) + toSun * castBaseRadius;\n'), 'the sun: a layer on its base\'s edge');
  // N-699: kept pin: as above.
  assert.ok(lamp.includes('    wpFloor += wpDir * (castBaseRadius * weedPieceBaseShare());\n'), 'the lamps: a grounded layer on its base\'s edge');
  // N-699: kept pin: as above.
  assert.ok(lamp.includes('    foot += dir * (weedPieceGrounded ? castBaseRadius * weedPieceBaseShare() : castBaseRadius);\n'), 'the lamps\' card');
  for (const [form, out] of Object.entries({ sunWgsl, lampWgsl })) {
    // N-699: kept pin: as above.
    assert.ok(out.includes('    if ((weedW.y & 1048575u) != 0u && (weedS1.x & 0x80000000u) == 0u) {\n      weedOwn = true;\n'), `${form}: no frame of its own for a root`);
  }
  // N-699: kept pin: as above.
  assert.ok(sunWgsl.includes('        sunZ * uniforms.uSunK.xy + toSun * (castBaseRadius * weedPieceBaseShare(weedCast));\n'), 'the sun, WGSL: grounded');
  // N-699: kept pin: as above.
  assert.ok(sunWgsl.includes('      let wpFoot = vec2<f32>(aInstXY.x, (aInstXY.y - min(wpH, wpF)) * uniforms.uGroundInvScaleY) + toSun * castBaseRadius;\n'), 'the sun, WGSL');
  // N-699: kept pin: as above.
  assert.ok(lampWgsl.includes('      wpDir * (castBaseRadius * weedPieceBaseShare(weedCast));\n'), 'the lamps, WGSL: grounded');
  // N-699: kept pin: as above.
  assert.ok(lampWgsl.includes('    foot += dir * select(castBaseRadius, castBaseRadius * weedPieceBaseShare(weedCast), weedCast.grounded);\n'), 'the lamps\' card, WGSL');
});

// N-489, N-515, FC-3: where the maps' mains call the ground functions and the cast (run above) and with what: the sun's
// across and the lamps', the whole layer sampled, the grounded layer's own path in the lamps' floor half and the ceiling
// half's card from the row; the view from the caster's record. N-699: these stay pins, for the reason above.
test('the maps\' mains stand a grounded layer on its own path, across their light, with the caster\'s view', () => {
  const { sunGlsl: sun, lampGlsl: lamp, sunWgsl, lampWgsl } = castForms();
  // N-699: kept pin: as above.
  assert.ok(sun.includes('if (weedPiece && weedPieceGrounded) {\n      // N-489: from over the floor along the sun\'s ray (spriteIndexed.js PIECE_GROUND_GLSL).\n' +
    '      vec4 wpG = weedPieceGroundPoint(aQuad, aInstTrim, aInstSize, weedPieceStandShare(aInstTrim, aInstSize), uSunPerp.xy);\n'), 'the sun: a grounded layer on its own path, across the sun');
  // N-699: kept pin: as above.
  assert.ok(sun.includes('vec2 wpLand = vec2(aInstXY.x + wpG.x, (aInstXY.y + wpG.y) * uGroundInvScaleY) + wpG.w * uSunPerp.xy - sunZ * uSunK.xy;'), 'the sun: its width across the ray, lifted along it');
  // N-699: kept pin: as above.
  assert.ok(sun.includes('  vLocal = aQuad;\n') && !sun.includes('weedQuad') && !sun.includes('GroundQuad'), 'the sun: the whole layer sampled, no cut');
  // N-699: kept pin: as above.
  assert.ok(lamp.includes('if (weedPiece && weedPieceGrounded && uTileWorld.z < 0.5) {') &&
    lamp.includes('vec4 wpG = weedPieceGroundPoint(aQuad, aInstTrim, aInstSize, weedPieceStandShare(aInstTrim, aInstSize), wpAcross);') &&
    lamp.includes('vec2 wpFloor = vec2(aInstXY.x + wpG.x, (aInstXY.y + wpG.y) * uGroundInvScaleY) + wpG.w * wpAcross;'), 'the lamps: the floor\'s half, across the lamp\'s ray');
  // N-699: kept pin: as above.
  assert.ok(lamp.includes('(uTileWorld.z > 0.5 && aInstShadow.w + zPerRow <= lamp.z)') && !lamp.includes('weedPieceGrounded && zPerRow'), 'the lamps: no grounded layer left out');
  // N-699: kept pin: as above.
  assert.ok(lamp.includes('vec2 tuv = lampPanoUv(wpLand - lamp.xy, lamp.w);') && lamp.includes('vec2 tuv = lampPanoUv(land - lamp.xy, lamp.w);') &&
    !/\n\s*(land|w|lampQuad) = mix/.test(lamp), 'the lamps: the grounded layer\'s own outputs; the card\'s as before');
  // N-699: kept pin: as above.
  assert.ok(lamp.includes('    wpPt -= wpFrom;\n') && lamp.includes('      wpTop.y *= weedPieceTiltK;\n      wpBot.y *= weedPieceTiltK;\n'), 'the lamps\' ceiling half: N-486\'s card, a tilted step\'s heights');
  // N-699: kept pin: as above.
  assert.ok(sunWgsl.includes('  out.vLocal = aQuad;\n') && lampWgsl.includes('if (weedCast.on && weedCast.grounded && uniforms.uTileWorld.z < 0.5) {') &&
    lampWgsl.includes('wpTop.y *= weedCast.tiltK;'), 'WGSL: the sun\'s whole layer, the lamps\' floor half, a tilted step\'s heights');
  for (const [form, out] of Object.entries({ sunWgsl, lampWgsl })) {
    // N-699: kept pin: as above.
    assert.ok(out.includes('weedPieceGroundPoint(weedCast, aQuad, aInstTrim, aInstSize, weedPieceStandShare(weedCast, aInstTrim, aInstSize)'), `${form}: each corner from over the floor`);
  }
  // FC-3: the cast with the light's ray, the sun's or the row's lamp's (weedCastClip), and the caster's view for that light
  // from its record (setSprite({ view }): the sun's two low bits, the lamps' two above; auto with a frame of its own).
  // N-699: kept pin: as above.
  assert.ok(sunWgsl.includes('weedCast = weedPieceCast(weedS0, weedS1, aInstFrame, aInstShadow.yz, -uniforms.uSunK.xy, select(0u, (weedW.z >> 0u) & 3u, '), 'the sun, WGSL: its ray and view');
  // N-699: kept pin: as above.
  assert.ok(lampWgsl.includes('aInstShadow.yz, vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY) - textureLoad(uLampTiles') &&
    lampWgsl.includes('.xy, select(0u, (weedW.z >> 2u) & 3u, '), 'the lamps, WGSL: its ray and view');
  // N-699: kept pin: as above.
  assert.ok(sun.includes('-uSunK.xy, ((weedW.x & 0x80000000u) != 0u && (weedW.y & 1048575u) == 0u ? (weedW.z >> 0u) & 3u : 0u));'), 'the sun: its view');
  // N-699: kept pin: as above.
  assert.ok(lamp.includes(', ((weedW.x & 0x80000000u) != 0u && (weedW.y & 1048575u) == 0u ? (weedW.z >> 2u) & 3u : 0u));'), 'the lamps: theirs');
});
