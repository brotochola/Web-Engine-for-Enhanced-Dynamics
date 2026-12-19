// N-691: the G-buffer's depth is checked by what its programs do or declare, not by how their lines are written: the WGSL
// forms run on the CPU (wgslRun.mjs: mainVert for an instance, the fragments for a pixel) against the colour pass's depth
// (renderMathJs.mjs pixelDepthValue); WebGL has no CPU run, so the GLSL twins' interfaces are reflected
// (glslDeclarations.mjs), and their lines that only GLSL has are pinned.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GBUF_SPLIT_PIXEL, GBUF_SPLIT_VERTEX, PIXEL_DEPTH_FLOOR_STEPS, FACE_INNER_Z_TIE, gbufDepthFragment, gbufDepthVertex, gbufDepthWgsl,
} from '../../src/render/pixelDepth.js';
import { depthFootCode, depthFootY, pixelDepthValue } from '../reference/renderMathJs.mjs';
import {
  FACE_CODE_SCALE, encodeFaceHeight, encodeFaceNormal, faceGbufFragment, faceMapVertex, faceMapWgsl, faceUnshadedFragment, gbufAttributeWgsl,
} from '../../src/render/faceMap.js';
import { spriteIndexedVertex, spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { twinTexels } from '../../src/render/spriteMaps.js';
import { MAPS_HEIGHTS, MAPS_TWIN, MAPS_UNSHADED } from '../../src/render/mapsTable.js';
import { GBUF_FLAGS, GBUF_FOOT_NONE, gbufWord } from '../../src/render/gbufWord.js';
import { floatBits, runWgsl, wgslEntry, wgslReflect, wgslTexture } from '../helpers/wgslRun.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { readEngineShader } from './engineShaderSources.mjs';

const shader = readEngineShader;
const count = (s, part) => s.split(part).length - 1;

// ---- N-691: the runs (faceMap.test.js has their like) ----

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** The G-buffer's uFaceSpace: heightScaleY, floorScaleY, the view's top floor place, 1 / its span (pixelDepthTerms'). */
const SPACE = [0.5, 0.8, 10, 0.004];
const INV_FLOOR = 1 / SPACE[1];
/** The colour pass's depth (continuous with faces, stepped without) of a floor place, a zIndex band and a painter step. */
const depthAt = (floorY, band, painter, faces = true) => pixelDepthValue(band, (floorY - SPACE[2]) * SPACE[3], painter, faces);
const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b));
/** Where an instance goes that a program does not draw: off the target. */
const OFF_TARGET = [2, 2, 2, 1];

/** The texture table's three texels of a w x h frame (frameBase.js): its size, the whole page, its trim, `base` the third's zw. */
const frameTable = (w, h, base = [0, 0]) => wgslTexture(3, 1, new Float32Array([w, h, 0, 0, 1, 1, 0, 0, w, h, base[0], base[1]]));
/** A face row's code as its tile offset carries it: code / FACE_CODE_SCALE in a float32. */
const rowCode = (code) => Math.fround(code / FACE_CODE_SCALE);
const f32Bits = (f) => new Uint32Array(new Float32Array([f]).buffer)[0];
/** An instance: a 10 x 20 frame's top left at (100, 50), unturned, white, an entity's (4) words, the 300th drawn. */
const INSTANCE = {
  aQuad: [0, 0], aInstXY: [100, 50], aInstScale: [1, 1], aInstAnchor: [0, 0], aInstRotCS: [1, 0], tint: 0xffffffff,
  aInstTexId: 0, aInstTileInv: [0, 0], aInstTileOff: [0, 0], aInstGbuf: [gbufWord(4, 0, 0), 2, GBUF_FOOT_NONE], weedInstance: 300,
};

/** mainVert of a module, plain or indexed (its statics from the instance, row 0); `marks` its frame's in the maps table. */
function vertexRun(source, instance = {}, { frame = frameTable(10, 20), marks = 0 } = {}) {
  const declared = wgslEntry(source, 'mainVert').inputs;
  const i = { ...INSTANCE, ...instance };
  const resources = {
    uTexLut: frame,
    uMapsLut: wgslTexture(1, 1, new Float32Array([1, 1, marks, 0])),
    uniforms: { uFaceSpace: SPACE },
    globalUniforms: { uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY },
    localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, 1] },
  };
  if (declared.aInstSlot) {
    resources.uStatics = new Uint32Array([
      f32Bits(i.aInstScale[0]), f32Bits(i.aInstScale[1]), f32Bits(i.aInstAnchor[0]), f32Bits(i.aInstAnchor[1]),
      0, i.tint, f32Bits(i.aInstTexId), f32Bits(i.aInstTileInv[0]),
      f32Bits(i.aInstTileInv[1]), f32Bits(i.aInstTileOff[0]), f32Bits(i.aInstTileOff[1]), 0,
    ]);
  }
  const inputs = { ...i, aInstTintBits: floatBits(i.tint), aInstSlot: 0 };
  return runWgsl(source, 'mainVert', Object.fromEntries(Object.entries(inputs).filter(([name]) => name in declared)), resources).out;
}

/** A 3 x 3 twin page (spriteMaps.js twinTexels), every texel opaque at `height` px; a window at (1, 1) reads its centre. */
function twinPage(height) {
  const texels = twinTexels(new Float32Array(9).fill(height), new Float32Array(27).fill(0.5), new Uint8Array(9).fill(1), 3, 3);
  return wgslTexture(3, 3, Float32Array.from(texels, (b) => b / 255));
}
const win = (marks) => [1, 1, marks, 0];

/** A texel of an entity's sprite: the floor place its vertex wrote (60), band 2, painter step 17, 40 px down the world. */
const TEXEL = { vGbuf: [gbufWord(4, 0, 0), 2], vGbufFloor: 60, vGbufPainter: [17, 70, 0], vWorld: [0, 40], vFootY: 40, vRenderLift: [0, 0] };

/** A fragment `entry` for one pixel of a 1 x 1 frame (its texture's alpha `alpha`), over TEXEL's varyings (those it has). */
function pixelRun(source, entry, vary = {}, { alpha = 1, page } = {}) {
  const resources = { uTexture: wgslTexture(1, 1, new Float32Array([1, 1, 1, alpha])), uniforms: { uFaceSpace: SPACE } };
  if (page) resources.uMaps = page;
  const declared = wgslEntry(source, entry).inputs;
  const all = { vColor: [1, 1, 1, 1], vAtlasUV: [0, 0, 1, 1], vPlace: [0.5, 0.5], vNormalTurn: [1, 0, 1, 1], vMapScale: 1, ...TEXEL, ...vary };
  return runWgsl(source, entry, Object.fromEntries(Object.entries(all).filter(([name]) => name in declared)), resources);
}

/** The G-buffer's WGSL sources as the batch makes them: the one pass with the unshaded entries, and the indexed form. */
function gbufSources() {
  const words = gbufAttributeWgsl(shader('instancedSprite.wgsl'));
  return [
    ['plain', faceMapWgsl(words, { gbuf: true, unshaded: true })],
    ['indexed', spriteIndexedWgsl(faceMapWgsl(words, { gbuf: true }))],
  ];
}

// N-274: the G-buffer's one pass (the face map and the ids map) takes the colour pass's depth, so the light reads the
// surface the canvas shows at each texel: before, a wall the painter drew after a house in front of it gave the house its
// shading and its shadows.

test('N-274: the G-buffer\'s vertex passes on the floor place and painter step the colour pass\'s depth works out', () => {
  // GLSL: the two outputs, declared once (the floor place across the quad, the painter's terms flat), in every form;
  // their lines are the WGSL twin's (facesDepthCoreGlsl, GBUF_FOOT_RY_GLSL), which runs below.
  const vertex = gbufDepthVertex(faceMapVertex(shader('instancedSprite.vert.glsl'), { gbuf: true }));
  for (const [form, v] of [['plain', vertex], ['indexed', spriteIndexedVertex(vertex)]]) {
    assert.equal(count(v, 'out float vGbufFloor;'), 1, form);
    assert.equal(count(v, 'flat out vec3 vGbufPainter;'), 1, form);
    const d = glslDeclarations(v);
    assert.deepEqual([d.out.vGbufFloor, d.out.vGbufPainter, d.uniform.uFaceSpace], ['float', 'vec3', 'vec4'], form);
    assert.ok(d.flat.has('vGbufPainter') && !d.flat.has('vGbufFloor'), form);
  }
  assert.throws(() => gbufDepthVertex('void main() {\n}\n'), /G-buffer's depth/);
  // WGSL, plain and indexed alike.
  for (const [form, source] of gbufSources()) {
    const w = gbufDepthWgsl(source);
    // A face (a wall facing the camera, 40 px high at its position, innerZ 3): every corner on the face map's own plane,
    // brought nearer by its innerZ, painter step 0; its painter's terms its foot's.
    const wall = { aInstTileOff: [rowCode(encodeFaceNormal(0, 1, 0)), rowCode(encodeFaceHeight(40, 3))] };
    const at = vertexRun(w, wall);
    assert.ok(close(at.vGbufFloor, (50 + SPACE[0] * 40) * INV_FLOOR + 3 * FACE_INNER_Z_TIE), `${form}: a face at its position: ${at.vGbufFloor}`);
    const corner = vertexRun(w, { ...wall, aQuad: [1, 1] });
    assert.ok(close(corner.vGbufFloor, (corner.vWorld[1] + SPACE[0] * corner.vFaceZ) * INV_FLOOR + 3 * FACE_INNER_Z_TIE), `${form}: its plane`);
    assert.ok(close(corner.vGbufFloor, at.vGbufFloor), `${form}: a wall facing the camera is one floor place`);
    assert.deepEqual(at.vGbufPainter, [0, 50 * INV_FLOOR, 0], `${form}: a face's painter step`);
    // N-450: a sprite on the foot the painter sorts it at (a decoration's depth foot code), its painter step its
    // instance's low bits; N-262: its feet's half depth (frameBase.js: 0.6 rx at its scale x).
    const code = depthFootCode(12);
    const foot = depthFootY(50, 0, 0, 0, code) * INV_FLOOR;
    const sorted = vertexRun(w, { aInstTileOff: [0, rowCode(code)], aInstScale: [-2, 1] }, { frame: frameTable(10, 20, [6, 4]) });
    assert.equal(sorted.vGbufFloor, foot, `${form}: its painter's foot`);
    assert.ok(close(sorted.vGbufPainter[0], 300 % 128) && close(sorted.vGbufPainter[1], foot), `${form}: ${sorted.vGbufPainter}`);
    assert.ok(close(sorted.vGbufPainter[2], 0.6 * 4 * 2), `${form}: its feet's half depth`);
    assert.equal(vertexRun(w, {}, { frame: frameTable(10, 20, [-6, 4]) }).vGbufPainter[2], 0, `${form}: a round trunk's: none`);
    // A sprite lying on the floor (its surface): each corner at its own floor place.
    const lying = vertexRun(w, { aQuad: [1, 1], aInstGbuf: [gbufWord(4, GBUF_FLAGS.FLOOR, 0), 2, GBUF_FOOT_NONE] });
    assert.ok(close(lying.vGbufFloor, 70 * INV_FLOOR), `${form}: lying on the floor`);
  }
  // The indexed form reads the instance from its statics: every output the plain form's.
  const [[, plain], [, indexed]] = gbufSources();
  for (const row of [{ aQuad: [1, 1], aInstTileOff: [0, rowCode(depthFootCode(-7.5))], aInstScale: [2, 1] }, { aQuad: [1, 0], aInstTileOff: [rowCode(encodeFaceNormal(1, 1, 0)), rowCode(encodeFaceHeight(25, 2))] }]) {
    assert.deepEqual(vertexRun(gbufDepthWgsl(indexed), row), vertexRun(gbufDepthWgsl(plain), row));
  }
});

test('N-274: the G-buffer\'s fragment writes that depth for every texel past its alpha cut', () => {
  // N-691: kept pin: in GLSL the depth is a write in main, which has ways out (the unshaded texel's return, the discards
  // past the cut): where it goes is GLSL's alone (the WGSL entry sets its depth member first, run below).
  for (const unshaded of [false, true]) {
    const f = gbufDepthFragment(faceGbufFragment(shader('faceMap.frag.glsl'), { unshaded }));
    const cut = f.indexOf('  if (cover < 0.5) discard;\n');
    const write = f.indexOf('  gl_FragDepth = weedGbufDepth(uv);\n');
    assert.ok(cut > 0 && write > cut, 'right after the cut');
    const main = f.indexOf('void main() {');
    assert.ok(f.indexOf('return;', main) < 0 || f.indexOf('return;', main) > write, 'before any return');
    assert.equal(count(f, 'gl_FragDepth'), 1);
    const d = glslDeclarations(f);
    assert.deepEqual([d.in.vGbufFloor, d.in.vGbufPainter, d.functions.weedGbufDepth], ['float', 'vec3', 'float']);
    assert.ok(d.flat.has('vGbufPainter'));
  }
  // WGSL (weedGbufDepth, the GLSL's twin): the floor place the vertex wrote, or where the frame has heights the pixel's
  // own (at its sprite's scale), within its feet's footprint (N-262); the colour pass's formula, the band of its words.
  const words = gbufAttributeWgsl(shader('instancedSprite.wgsl'));
  const w = gbufDepthWgsl(faceMapWgsl(words, { gbuf: true, unshaded: true }));
  const depth = (vary, opts) => pixelRun(w, 'mainFragGbuf', vary, opts).out.depth;
  const page = twinPage(12.5);
  const heights = win(MAPS_TWIN | MAPS_HEIGHTS);
  assert.ok(close(depth({}), depthAt(60, 2, 17)), 'the floor place the vertex wrote');
  const own = (40 + SPACE[0] * 12.5 * 2) * INV_FLOOR;
  assert.ok(close(depth({ vMapsWin: heights, vMapScale: 2 }, { page }), depthAt(own, 2, 17)), 'its own height');
  assert.ok(close(depth({ vMapsWin: heights, vMapScale: 2, vGbufPainter: [17, 64, 1] }, { page }), depthAt(65, 2, 17)), 'within its feet');
  assert.ok(close(depth({ vMapsWin: win(MAPS_TWIN) }, { page }), depthAt(60, 2, 17)), 'a normal map alone: the vertex\'s');
  assert.ok(pixelRun(w, 'mainFragGbuf', {}, { alpha: 0.4 }).discarded, 'under the cut: nothing');
  // An unshaded pixel takes the vertex's place (its sheet's mark, or its word's bit without the unshaded pass), and
  // without the pass the face texel's early way out still writes the depth.
  const noPass = gbufDepthWgsl(faceMapWgsl(words, { gbuf: true }));
  const sheet = pixelRun(noPass, 'mainFragGbuf', { vMapsWin: win(MAPS_UNSHADED | MAPS_TWIN | MAPS_HEIGHTS) }, { page }).out;
  assert.deepEqual(Array.from(sheet.face, (v) => Math.round(v * 255)), [1, 0, 0, 0]);
  assert.ok(close(sheet.depth, depthAt(60, 2, 17)), 'its sheet\'s mark');
  const word = { vGbuf: [gbufWord(4, GBUF_FLAGS.UNSHADED, 0), 2], vMapsWin: heights };
  assert.ok(close(pixelRun(noPass, 'mainFragGbuf', word, { page }).out.depth, depthAt(60, 2, 17)), 'its word\'s bit');
});

test('N-274: the G-buffer\'s WGSL writes frag_depth from the one pass\'s entry, its vertex outputs at free locations', () => {
  // The values: the two tests above run them.
  for (const [form, source] of gbufSources()) {
    const w = gbufDepthWgsl(source);
    assert.deepEqual(wgslEntry(w, 'mainFragGbuf').outputs.depth, { at: 'frag_depth', type: 'f32' }, form);
    assert.equal(count(w, '@builtin(instance_index) weedInstance: u32'), 1, form);
    const { inputs, outputs } = wgslEntry(w, 'mainVert');
    assert.deepEqual(inputs.weedInstance, { at: 'instance_index', type: 'u32' }, form);
    assert.deepEqual([outputs.vGbufFloor, outputs.vGbufPainter], [{ at: 8, type: 'f32' }, { at: 14, type: 'vec3<f32>' }], form);
    const members = wgslReflect(w).getStructInfo('VertexOut').members;
    const flat = (name) => members.find((m) => m.name === name).attributes.some((a) => a.name === 'interpolate' && a.value === 'flat');
    assert.ok(flat('vGbufPainter') && !flat('vGbufFloor'), `${form}: the painter's terms one an instance`);
    // N-262: no new output for the foot (the 16 are taken): within 16, each its own.
    const locations = Object.values(outputs).map((o) => o.at).filter((at) => typeof at === 'number');
    assert.ok(Math.max(...locations) <= 15 && new Set(locations).size === locations.length, `${form}: within 16 outputs, each its own: ${locations}`);
  }
});

test('N-274: in that depth a texel nearer the camera on the floor, or on a higher band, wins (less)', () => {
  // pixelDepthValue's continuous form is the G-buffer's (DEPTH_FORMULA_FACES): the house in front of a wall the painter
  // drew later is the smaller depth, so the depth test keeps it whatever the draw order.
  const wallBehind = pixelDepthValue(0, 0.40, 0, true);
  const houseInFront = pixelDepthValue(0, 0.42, 0, true);
  assert.ok(houseInFront < wallBehind);
  assert.ok(pixelDepthValue(1, 0.1, 0, true) < pixelDepthValue(0, 0.9, 0, true), 'a higher zIndex band first');
});

test('N-266: the G-buffer\'s and the unshaded passes take the colour pass\'s formula: stepped without faces, continuous with them', () => {
  // WGSL, run: the one pass's and the unshaded pass's depth, a floor place within one step (the GLSL's formula is the same
  // template, DEPTH_FORMULA or DEPTH_FORMULA_FACES).
  const wgsl = faceMapWgsl(gbufAttributeWgsl(shader('instancedSprite.wgsl')), { gbuf: true, unshaded: true });
  const place = { vGbufFloor: 60.1 };
  const byFaces = {};
  for (const faces of [false, true]) {
    const w = gbufDepthWgsl(wgsl, { faces });
    const want = depthAt(60.1, 2, 17, faces);
    byFaces[faces] = pixelRun(w, 'mainFragGbuf', place).out.depth;
    assert.ok(close(byFaces[faces], want), `faces ${faces}: the one pass`);
    assert.ok(close(pixelRun(w, 'mainFragUnshaded', place).out.depth, want), `faces ${faces}: the unshaded pass`);
  }
  assert.ok(!close(byFaces.false, byFaces.true), 'the floor place in steps without faces, continuous with them');
  // In the stepped form two places within one step tie and the painter's order decides, as on the canvas: the later
  // instance in front. The continuous form let the place decide, so a lamp post 3 px before a person lost rows to them.
  const step = 1 / (PIXEL_DEPTH_FLOOR_STEPS - 1);
  const u = 3000 * step;
  assert.ok(pixelDepthValue(0, u + step * 0.2, 2, false) > pixelDepthValue(0, u + step * 0.1, 9, false), 'stepped: the painter');
  assert.ok(pixelDepthValue(0, u + step * 0.2, 2, true) < pixelDepthValue(0, u + step * 0.1, 9, true), 'continuous: the place');
});

test('N-266: with pixel depth the unshaded pass is the colour pass\'s two passes, opaque writing and edges testing', () => {
  // GLSL: the depth's inputs only with depth, and each program writes it once (its discards are faceUnshadedFragment's,
  // whose WGSL twin runs below).
  const plain = glslDeclarations(faceUnshadedFragment());
  assert.deepEqual([plain.in.vMapScale, plain.uniform.uFaceSpace], [undefined, undefined]);
  for (const edge of [false, true]) {
    const f = gbufDepthFragment(faceUnshadedFragment({ depth: true, edge }));
    const d = glslDeclarations(f);
    assert.deepEqual([d.in.vMapScale, d.uniform.uFaceSpace, d.in.vGbufFloor], ['float', 'vec4', 'float'], `edge ${edge}`);
    assert.ok(d.flat.has('vMapScale'), `edge ${edge}`);
    assert.equal(count(f, 'gl_FragDepth = weedGbufDepth(uv);'), 1, `edge ${edge}`);
  }
  // WGSL, without depth: every texel, its colour if unshaded, black with its alpha if not.
  const words = gbufAttributeWgsl(shader('instancedSprite.wgsl'));
  const noDepth = faceMapWgsl(words, { gbuf: true, unshaded: true });
  const unshaded = { vGbuf: [gbufWord(4, GBUF_FLAGS.UNSHADED, 0), 2] };
  assert.deepEqual(pixelRun(noDepth, 'mainFragUnshaded', {}, { alpha: 0.25 }), { out: [0, 0, 0, 0.25], discarded: false });
  assert.deepEqual(pixelRun(noDepth, 'mainFragUnshaded', unshaded, { alpha: 0.25 }).out, [1, 1, 1, 0.25], 'its texel\'s colour (premultiplied in the atlas)');
  // With depth: the opaque one keeps the solid texels that are not unshaded, black, writing the depth; the edge one the
  // soft and the unshaded ones, with the depth for its test. Both entries write the one pass's depth.
  const w = gbufDepthWgsl(noDepth);
  for (const entry of ['mainFragUnshaded', 'mainFragUnshadedEdge']) {
    assert.deepEqual(wgslEntry(w, entry).outputs, { color: { at: 0, type: 'vec4<f32>' }, depth: { at: 'frag_depth', type: 'f32' } }, entry);
  }
  const want = depthAt(60, 2, 17);
  const opaque = pixelRun(w, 'mainFragUnshaded');
  assert.ok(!opaque.discarded && close(opaque.out.depth, want));
  assert.deepEqual(opaque.out.color, [0, 0, 0, 1], 'opaque: black');
  assert.ok(pixelRun(w, 'mainFragUnshaded', {}, { alpha: 0.25 }).discarded, 'opaque: no soft texel');
  assert.ok(pixelRun(w, 'mainFragUnshaded', unshaded).discarded, 'opaque: no unshaded texel');
  assert.ok(pixelRun(w, 'mainFragUnshadedEdge').discarded, 'edge: no solid lit texel');
  const soft = pixelRun(w, 'mainFragUnshadedEdge', {}, { alpha: 0.25 }).out;
  assert.deepEqual(soft.color, [0, 0, 0, 0.25], 'edge: a soft texel');
  const glow = pixelRun(w, 'mainFragUnshadedEdge', unshaded).out;
  assert.deepEqual(glow.color, [1, 1, 1, 1], 'edge: an unshaded texel, its colour');
  for (const out of [soft, glow, pixelRun(w, 'mainFragGbuf').out]) assert.ok(close(out.depth, want), 'the same depth');
});

test('E-378: with pixel depth the G-buffer pass is two programs, each sending the other\'s instances away first thing', () => {
  const vert = faceMapVertex(shader('instancedSprite.vert.glsl'), { gbuf: true });
  for (const faces of [true, false]) {
    // GLSL: the vertex program writes gl_Position.z (its formula the template the WGSL's run takes), the per-pixel one
    // leaves it alone; the cull's lines are gbufSplitCullGlsl, whose WGSL twin runs below.
    const pixel = gbufDepthVertex(vert, { split: GBUF_SPLIT_PIXEL, faces });
    const vertex = gbufDepthVertex(vert, { split: GBUF_SPLIT_VERTEX, faces });
    assert.equal(count(vertex, 'gl_Position.z = ('), 1);
    assert.equal(count(pixel, 'gl_Position.z'), 0);
    // N-691: kept pin: GLSL reads a global before the statics set it as 0, and compiles; WGSL cannot read a let before it
    // is declared (the indexed modules below parse and run).
    const indexed = spriteIndexedVertex(vertex);
    assert.ok(indexed.indexOf('aInstTexId = weedAnimTex(weedS1);') < indexed.indexOf('bool gbufVertex'));
  }
  // WGSL: which program draws an instance. A frame with heights has a depth a pixel (the per-pixel program); any other
  // its vertices' (the vertex program), but without faces the depth steps, so a face or a sprite lying on the floor,
  // whose depth varies over its quad, is per pixel too. The other program sends it off the target first thing.
  const face = { aInstTileOff: [rowCode(encodeFaceNormal(0, 1, 0)), rowCode(encodeFaceHeight(40))] };
  const lying = { aInstGbuf: [gbufWord(4, GBUF_FLAGS.FLOOR, 0), 2, GBUF_FOOT_NONE] };
  for (const faces of [true, false]) {
    for (const [form, source] of gbufSources()) {
      const programs = { vertex: gbufDepthWgsl(source, { faces, split: GBUF_SPLIT_VERTEX }), pixel: gbufDepthWgsl(source, { faces, split: GBUF_SPLIT_PIXEL }) };
      const what = `faces ${faces}, ${form}`;
      assert.equal(wgslEntry(programs.vertex, 'mainFragGbuf').outputs.depth, undefined, `${what}: the vertex module writes no frag_depth`);
      assert.ok(wgslEntry(programs.pixel, 'mainFragGbuf').outputs.depth, `${what}: the per-pixel one does`);
      for (const [kind, instance, marks, drawnBy] of [
        ['heights', {}, MAPS_TWIN | MAPS_HEIGHTS, 'pixel'],
        ['no heights', {}, 0, 'vertex'],
        ['a face', face, 0, faces ? 'vertex' : 'pixel'],
        ['lying', lying, 0, faces ? 'vertex' : 'pixel'],
      ]) {
        const other = drawnBy === 'pixel' ? 'vertex' : 'pixel';
        const cut = vertexRun(programs[other], instance, { marks });
        assert.deepEqual([cut.position, cut.vWorld], [OFF_TARGET, [0, 0]], `${what}, ${kind}: the ${other} program sends it away first`);
        const kept = vertexRun(programs[drawnBy], instance, { marks });
        assert.notDeepEqual(kept.position, OFF_TARGET, `${what}, ${kind}: the ${drawnBy} program draws it`);
        // The vertex program's depth is the one its fragments would work out; the per-pixel one leaves z alone.
        const z = drawnBy === 'vertex' ? depthAt(kept.vGbufFloor, 2, kept.vGbufPainter[0], faces) : 0;
        assert.ok(close(kept.position[2], z), `${what}, ${kind}: z ${kept.position[2]} for ${z}`);
      }
    }
  }
  // Without a split, as N-274 made it: every instance.
  assert.equal(count(gbufDepthVertex(vert), 'gbufVertex'), 0);
  for (const [form, source] of gbufSources()) {
    for (const marks of [0, MAPS_TWIN | MAPS_HEIGHTS]) {
      assert.notDeepEqual(vertexRun(gbufDepthWgsl(source), {}, { marks }).position, OFF_TARGET, `${form}, marks ${marks}`);
    }
  }
});
