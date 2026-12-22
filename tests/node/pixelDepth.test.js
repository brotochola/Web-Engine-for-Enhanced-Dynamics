/** DX-DEPTH (F5 v2): the depth the entities' pixels write and test (src/render/pixelDepth.js), on the real code. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FLOOR_MARK_BIAS,
  PIXEL_DEPTH_FLOOR_STEPS,
  PIXEL_DEPTH_MARGIN,
  PIXEL_DEPTH_PAINTER_STEPS,
  WHOLE_PIXEL_TEXEL_PX,
  pixelDepthFragment,
  pixelDepthTerms,
  pixelDepthVertex,
  pixelDepthWgsl,
} from '../../src/render/pixelDepth.js';
import { pixelDepthValue } from '../reference/renderMathJs.mjs';
import { additiveFragGlsl } from '../../src/render/shaderVariants.js';
import { spriteIndexedWgsl } from '../../src/render/spriteIndexed.js';
import { MAPS_HEIGHTS, MAPS_TWIN, MAPS_UNSHADED } from '../../src/render/mapsTable.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { floatBits, runWgsl, wgslEntries, wgslEntry, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';

const shader = readEngineShader;

// N-691: the depth programs' WGSL runs on the CPU (tests/helpers/wgslRun.mjs): these tests hold the depth a pixel writes,
// which pass keeps it and the colour it draws, not the lines that say so; the GLSL twins' interface is held by their
// declarations (glslDeclarations), their arithmetic by the WGSL's run. A pin kept says why. The runs' numbers are float32.
const near = (actual, expected, what, eps = 1e-6) =>
  [].concat(expected).forEach((e, i) => assert.ok(Math.abs([].concat(actual)[i] - e) <= eps, `${what}[${i}]: ${[].concat(actual)} ≈ ${[].concat(expected)}`));

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
// The depth terms these runs take: the floor drawn half as tall, a px of height 0.8 px up, a 600 px view from y 100.
const TERMS = Array.from(pixelDepthTerms(new Float32Array(4), 0.5, 0.8, 100, 600));
/** The floor place a floor y (floor px) has in the depth (0..1 over the view's span), as the pixels clamp it. */
const floorPlace = (floorY) => Math.min(Math.max((floorY - TERMS[2]) * TERMS[3], 0), 1);

/** The texture table with one 64 x 64 frame (textureId 0) and its two flags texels: `soft` (not plain), `additive`. */
const frameLut = ({ soft = false, additive = false } = {}) =>
  wgslTexture(5, 1, new Float32Array([64, 64, 0, 0, 1, 1, 0, 0, 64, 64, 0, 0, soft ? 1 : 0, 0, 0, 0, additive ? 1 : 0, 0, 0, 0]));

/** The maps table's texel for textureId 0 (mapsTable.js): its window in the twin page and its marks. */
const mapsLut = (marks, x = 0, y = 0) => wgslTexture(1, 1, new Float32Array([x, y, marks, 0]));

/**
 * A sprite WGSL as a source with the G-buffer's words leaves it (the batch's row stream): aInstGbuf, the entity's word and
 * its zIndex band, before mainVert's first statement.
 */
function withWords(wgsl, word, band) {
  const body = '  var out: VertexOut;\n';
  assert.equal(wgsl.split(body).length, 2, 'mainVert\'s first statement');
  return wgsl.replace(body, `${body}  let aInstGbuf = vec3<f32>(${word}.0, ${band}.0, 0.0);\n`);
}

/**
 * The CPU runs one pixel, without neighbours: fwidth (the atlas texels a screen px, read for the whole pixel and the twin
 * page's level) stands for `rate` here.
 */
function atRate(wgsl, rate) {
  return `fn weedCpuFwidth(v: vec2<f32>) -> vec2<f32> { return vec2<f32>(${rate.toFixed(6)}); }\n${wgsl.split('fwidth(').join('weedCpuFwidth(')}`;
}

/** One instance's vertex at the quad's bottom middle (its foot), at (10, 300), instance 200 (its painter step 200 & 127: 72), tint `tint` (0xAARRGGBB). */
function runVertex(source, { tint = 0xff336699, lut = frameLut(), maps = mapsLut(0), extra = {} } = {}) {
  return runWgsl(
    source,
    'mainVert',
    { aQuad: [0.5, 1], aInstXY: [10, 300], weedInstance: 200, aInstScale: [1, 1], aInstAnchor: [0.5, 1], aInstRotCS: [1, 0], aInstDepth: 0.5,
      aInstTintBits: floatBits(tint), aInstTexId: 0, aInstTileInv: [0, 0], aInstTileOff: [0, 0], ...extra },
    { uTexLut: lut, uMapsLut: maps, uniforms: { uDepth: TERMS },
      globalUniforms: { uProjectionMatrix: IDENTITY, uWorldTransformMatrix: IDENTITY }, localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, 1] } },
  ).out;
}

/**
 * One pixel of a fragment entry: the atlas's texel (premultiplied rgb and alpha), the tint's alpha, the foot's y (world
 * px) and painter step, the words (the entity's word, its band), vPlain; with faces, the vertex's floor place (floor px).
 */
function runPixel(source, entry, { texel = [1, 1, 1, 1], tint = 1, foot = 300, painter = 5, word = 0, band = 3, plain = 0, floor = null } = {}) {
  return runWgsl(
    source,
    entry,
    { vLocal: [0.5, 0.5], vColor: [1, 1, 1, tint], vWorld: [10, 300], vAtlasUV: [0, 0, 1, 1], vRepeat: [0, 0, 0], vPlace: [0, 0],
      vDepthFoot: [foot * TERMS[0], painter, 1, 0], vPlain: plain, vMapsWin: [0, 0, 0, 0],
      ...('vDepthWord' in wgslStruct(source, 'VertexOut') ? { vDepthWord: [word, band] } : {}), ...(floor !== null ? { vDepthFloor: floor } : {}) },
    { uTexture: wgslTexture(1, 1, new Float32Array(texel)), uniforms: { uDepth: TERMS } },
  );
}

test('a higher zIndex band is in front whatever the floor place, a nearer place in front within a band', () => {
  assert.ok(pixelDepthValue(1, 0, 0) < pixelDepthValue(0, 1, 127), 'band first');
  assert.ok(pixelDepthValue(0, 0.6, 0) < pixelDepthValue(0, 0.5, 127), 'then the floor place');
  assert.ok(pixelDepthValue(3, 0.5, 9) < pixelDepthValue(3, 0.5, 8), 'then the painter: a later row in front on a tie');
  assert.ok(pixelDepthValue(0, 0, 0) < 1, 'below the cleared depth');
  assert.equal(pixelDepthValue(7, 1, 127), 0);
  for (const v of [pixelDepthValue(2, 0.37, 77), pixelDepthValue(5, 0.91, 3)]) {
    assert.equal(Math.fround(v), v, 'a float32 the depth buffer keeps');
    assert.equal(Number.isInteger(v * 2 ** 23), true, '23 bits');
  }
});

test('the floor span covers the view and its margin', () => {
  const t = pixelDepthTerms(new Float32Array(4), 0.5, 0.8, 100, 600);
  assert.equal(t[0], 2);
  assert.equal(t[2], 200 - PIXEL_DEPTH_MARGIN);
  assert.ok(Math.abs(t[3] - 1 / (1200 + 2 * PIXEL_DEPTH_MARGIN)) < 1e-9);
});

test('the opaque pass keeps the opaque pixels and the edge pass the others, in both languages', () => {
  // The vertex: its foot's floor place and its painter step (the instance's index, 7 bits), flat for its pixels.
  const plain = pixelDepthWgsl(shader('instancedSprite.wgsl'));
  assert.deepEqual(wgslEntry(plain, 'mainVert').inputs.weedInstance, { at: 'instance_index', type: 'u32' });
  near(runVertex(plain).vDepthFoot, [300 * TERMS[0], 200 & 127, 1, 0], 'vDepthFoot');
  // Each pass's pixel: at alpha 0.5 and up (not glowing) the opaque pass's, else the edge pass's, each at its depth: its
  // zIndex band (the words' second float), its floor place, its painter step (renderMathJs.mjs pixelDepthValue).
  const wgsl = pixelDepthWgsl(shader('instancedSprite.wgsl'), { gbuf: true });
  assert.deepEqual(wgslEntries(wgsl).fragment, ['mainFrag', 'mainFragEdge', 'mainFragAdd', 'mainFragAddEdge']);
  assert.deepEqual(wgslEntry(wgsl, 'mainFragEdge').outputs, { color: { at: 0, type: 'vec4<f32>' }, depth: { at: 'frag_depth', type: 'f32' } });
  // N-462: a glowing (unshaded) pixel, the edge pass's, goes in front of anything at its floor place: one floor step
  // nearer, at the last painter step.
  const u = floorPlace(300 * TERMS[0]);
  const glowing = pixelDepthValue(3, Math.min(u + 1 / (PIXEL_DEPTH_FLOOR_STEPS - 1), 1), PIXEL_DEPTH_PAINTER_STEPS - 1);
  for (const [alpha, word, opaque, depth, what] of [
    [1, 0, true, pixelDepthValue(3, u, 5), 'opaque'], [0.5, 0, true, pixelDepthValue(3, u, 5), 'alpha 0.5'],
    [0.3, 0, false, pixelDepthValue(3, u, 5), 'alpha 0.3'], [1, 1 << 21, false, glowing, 'glowing'],
  ]) {
    const texel = [alpha, alpha, alpha, alpha];
    const [keeps, drops] = opaque ? ['mainFrag', 'mainFragEdge'] : ['mainFragEdge', 'mainFrag'];
    assert.equal(runPixel(wgsl, drops, { texel, word }).discarded, true, `${what}: not ${drops}'s`);
    const kept = runPixel(wgsl, keeps, { texel, word });
    assert.equal(kept.discarded, false, `${what}: ${keeps}'s`);
    near(kept.out.depth, depth, `${what}: its depth`, 1e-9);
  }
  // The GLSL twins: what they declare; their arithmetic is the WGSL's, run above.
  const frag = glslDeclarations(pixelDepthFragment(shader('instancedSprite.frag.glsl'), { gbuf: true }));
  assert.deepEqual([frag.in.vDepthWord, frag.in.vPainter, frag.in.vFootFloor, frag.uniform.uDepth], ['vec2', 'vec2', 'float', 'vec4']);
  assert.ok(['vDepthWord', 'vPainter', 'vFootFloor'].every((name) => frag.flat.has(name)), 'flat, as each instance gives them');
  const vert = glslDeclarations(pixelDepthVertex(shader('instancedSprite.vert.glsl'), { gbuf: true }));
  assert.deepEqual([vert.in.aInstGbuf, vert.out.vPainter, vert.out.vDepthWord], ['vec3', 'vec2', 'vec2']);
});

test('N-185: an entity past 65 534 stands in its own zIndex band: the vertex sends its band without the id\'s high part', () => {
  // The words' y: the band in bits 0-7, the id's high part (floor(entity / 65535), up to 16) over it (gbufWord.js).
  const wgsl = pixelDepthWgsl(shader('instancedSprite.wgsl'), { gbuf: true });
  for (const high of [0, 1, 16]) near(runVertex(withWords(wgsl, 7, high * 256 + 3)).vDepthWord, [7, 3], `high part ${high}`);
  // The GLSL twin's line (its arithmetic is the WGSL's, run above): the whole y read as the band drew such entities in
  // the front band, over the houses they stood behind (the barrio past 48 800 people).
  assert.ok(pixelDepthVertex(shader('instancedSprite.vert.glsl'), { gbuf: true })
    .includes('vDepthWord = vec2(aInstGbuf.x, mod(aInstGbuf.y, 256.0));'));
});

test('H-EDGE: each pass leaves before the twin page and the depth for the pixels it draws nothing for, in both languages', () => {
  const frag = shader('instancedSprite.frag.glsl');
  // The opaque pass keeps no pixel under alpha 0.5; the edge pass draws one of alpha 0 as nothing (premultiplied 0, no
  // depth written), nor a solid one of a plain frame's instance (no soft or glowing texel, no emissive word: it cannot
  // glow), so neither needs the twin page's texel or the depth for them. Which pixels each pass keeps, and their depth,
  // run in the test above.
  // N-691: kept pin: where the pass leaves is its cost (no twin texel read, no depth written for a pixel it drops) and its
  // derivatives' uniform control flow (the level read before the discard): the output is the same, only a GPU tells.
  for (const [edge, early] of [[false, 'if (ad < 0.5) discard;'], [true, 'if (ad <= 0.0 || (ad >= 0.5 && vPlain > 0.5)) discard;']]) {
    for (const gbuf of [false, true]) {
      const src = pixelDepthFragment(frag, { edge, gbuf });
      const at = src.indexOf(early);
      assert.ok(at > 0, `edge ${edge}, gbuf ${gbuf}: ${early}`);
      assert.ok(at > src.indexOf('float ad = texture(uTexture, vec3(uvd, vRepeat.z)).a * abs(vColor.a);'), 'after the alpha');
      // E-422: the read, a frame with heights' alone.
      // E-596: on the level its rate asks for (twinLevel, before the discard: derivatives in uniform control flow).
      assert.ok(at < src.indexOf('twinHeights(vMapsWin) ? twinRawAt(twinCoord(uvd, vMapsWin), twinL)'), 'before the twin page (E-496: through its window)');
      assert.ok(at > src.indexOf('int twinL = twinLevel(fwidth(uvd * vec2(textureSize(uTexture, 0))));'), 'the level before the discard');
      assert.ok(at < src.indexOf('gl_FragDepth ='), 'before the depth');
      assert.equal(src.split('texture(uTexture, vec3(uvd, vRepeat.z))').length, 2, 'the alpha read once in the depth body');
    }
  }
  const wgsl = pixelDepthWgsl(shader('instancedSprite.wgsl'), { gbuf: true });
  const early = wgsl.indexOf('if (select(ad < 0.5, ad <= 0.0 || (ad >= 0.5 && in.vPlain > 0.5), edge)) { discard; }');
  assert.ok(early > wgsl.indexOf('let ad = textureSample(uTexture, uSampler, uvd, weedPage(in.vRepeat)).a * abs(in.vColor.a);'), 'after the alpha');
  assert.ok(early < wgsl.indexOf('if (twinHeights(in.vMapsWin)) { md = twinRawAt(twinCoord(uvd, in.vMapsWin), twinL); }'), 'before the twin page (E-496: through its window)');
  assert.ok(early > wgsl.indexOf('let twinL = twinLevel(rate, i32(in.vMapsWin.w));'), 'the level before the discard');
  // The rate (fwidth) read once in the entry, in uniform control flow, before the colour and the depth body.
  // N-691: kept pin: derivatives in uniform control flow, which only a GPU's compiler checks.
  assert.match(wgsl, /fn mainFrag\(in: VertexOut\) -> WeedDepthOut \{\n  var o: WeedDepthOut;\n  let rate = weedAtlasRate\(in\);[^}]*weedPixelDepth\(in, false, rate\)/);
  assert.match(wgsl, /fn mainFragEdge\(in: VertexOut\) -> WeedDepthOut \{\n  var o: WeedDepthOut;\n  let rate = weedAtlasRate\(in\);[^}]*weedPixelDepth\(in, true, rate\)/);
  // The colour's textureSample still comes first, in uniform control flow.
  assert.match(wgsl, /o\.color = mainFragColor\(in\);\n  let d = weedPixelDepth\(in, true, rate\);/);
  // E-467: the twin page's last level from the vertex, not a texture query in every pixel: the vertex hands its pixels the
  // frame's window in the twin page and marks (the maps table's texel), the page's last level in w (a page of one level here).
  const v = runVertex(pixelDepthWgsl(shader('instancedSprite.wgsl')), { maps: mapsLut(MAPS_TWIN | MAPS_HEIGHTS, 3, 4) });
  near(v.vMapsWin, [3, 4, MAPS_TWIN | MAPS_HEIGHTS, 0], 'vMapsWin');
  // N-691: kept pin: no level count in the pixel is the pass's cost (a quarter of its time on the Radeon), not its output.
  assert.ok(!/fn twinLevel[^}]*textureNumLevels/.test(wgsl), 'no level count in the pixel');
});

// N-480: the opaque pass's pixels write depth, so the light composite lights them as the entity; each is drawn whole
// (the texture's alpha out of its colour, the tint's kept), so an edge pixel carries none of the floor under it, where a
// texel covers at most WHOLE_PIXEL_TEXEL_PX screen px (the uv's rate, read before any discard). The edge pass, the
// additive variant and an additive instance (alpha 0 out) keep their colour.
test('N-480: the opaque pass draws each pixel whole, the edge pass blends, in both languages', () => {
  assert.equal(WHOLE_PIXEL_TEXEL_PX, 8);
  // The arithmetic: a premultiplied edge pixel of texture alpha t and tint alpha k comes out the texture's colour at alpha
  // k; an additive one (alpha 0) as it was.
  const wholePixel = ([r, g, b, a], tint) => (a > 0 ? [r * (Math.abs(tint) / a), g * (Math.abs(tint) / a), b * (Math.abs(tint) / a), Math.abs(tint)] : [r, g, b, a]);
  const sprite = (rgb, t, k) => [...rgb.map((c) => c * t * k), t * k];
  for (const [t, k] of [[0.6, 1], [0.75, 0.8], [1, 0.7]]) {
    const out = wholePixel(sprite([0.2, 0.5, 0.9], t, k), k);
    [0.2 * k, 0.5 * k, 0.9 * k, k].forEach((v, i) => assert.ok(Math.abs(out[i] - v) < 1e-12, `t ${t}, k ${k}`));
  }
  assert.deepEqual(wholePixel([0.3, 0.2, 0.1, 0], -1), [0.3, 0.2, 0.1, 0]);
  // The WGSL draws it so: the opaque pass's pixel (the stepped and the faces' programs, and the vertex-depth one) whole
  // where a texel covers WHOLE_PIXEL_TEXEL_PX screen px or fewer (its rate 1 / WHOLE_PIXEL_TEXEL_PX texels a px and up),
  // as it was where texels are smaller; the edge pass's, and an additive one's, as it was at any rate.
  const raw = shader('instancedSprite.wgsl');
  const colour = (r) => r.out.color ?? r.out;
  const full = 1 / WHOLE_PIXEL_TEXEL_PX;
  const rgb = [0.2, 0.5, 0.9];
  for (const [name, options] of [['stepped', {}], ['faces', { faces: true, cull: 'flat' }], ['vertex depth', { faces: true, cull: 'heights' }]]) {
    const w = pixelDepthWgsl(raw, { gbuf: true, ...options });
    for (const [t, k] of [[0.6, 1], [0.75, 0.8]]) {
      const texel = [...rgb.map((c) => c * t), t];
      near(colour(runPixel(atRate(w, full), 'mainFrag', { texel, tint: k })), wholePixel(sprite(rgb, t, k), k), `${name}: t ${t}, k ${k}, whole`);
      near(colour(runPixel(atRate(w, full * 0.96), 'mainFrag', { texel, tint: k })), sprite(rgb, t, k), `${name}: t ${t}, k ${k}, smaller texels`);
    }
    // An additive frame (N-418: its alpha 0 out) through the opaque pass: as it was.
    near(colour(runPixel(atRate(w, 1), 'mainFrag', { texel: [...rgb, 1], tint: -1 })), [...rgb, 0], `${name}: an additive frame`);
    near(colour(runPixel(atRate(w, 1), 'mainFragAdd', { texel: [...rgb, 1], tint: 1 })), [...rgb, 0], `${name}: the additive entry`);
  }
  const edge = pixelDepthWgsl(raw, { gbuf: true });
  near(colour(runPixel(atRate(edge, 1), 'mainFragEdge', { texel: [...rgb.map((c) => c * 0.4), 0.4] })), sprite(rgb, 0.4, 1), 'the edge pass blends');
  // N-691: kept pin: the rate is the derivative (fwidth) of the atlas's texel place, read first in each program, before any
  // discard (derivatives in uniform control flow): a GPU's, which the runs above stand a fixed rate in for.
  const frag = shader('instancedSprite.frag.glsl');
  const rate = 'vec2 weedTexelRate = fwidth(weedUv() * vec2(textureSize(uTexture, 0)));';
  for (const gbuf of [false, true]) {
    for (const opaque of [pixelDepthFragment(frag, { gbuf }), pixelDepthFragment(frag, { gbuf, faces: true }), pixelDepthFragment(frag, { gbuf, vertexDepth: true })]) {
      const main = opaque.indexOf('void main() {');
      assert.ok(opaque.indexOf(rate) > main && opaque.indexOf(rate) < opaque.indexOf('discard;', main), 'the rate first');
    }
  }
  assert.match(edge, /return fwidth\(weedUv\([^)]*\) \* vec2<f32>\(textureDimensions\(uTexture\)\)\);/);
  // N-691: kept pin: the GLSL additive variant (a program of its own, no WGSL twin) reads no rate and is drawn as it was.
  const additive = pixelDepthFragment(additiveFragGlsl(frag));
  assert.ok(!additive.includes('weedTexelRate'), 'the additive variant as it was');
});

// N-482: the floor mark's program (lightEdges.js): the rows the face map writes as the floor (no entity id, not unshaded,
// no maps, no face) at the opaque pass's depth for them less FLOOR_MARK_BIAS: more than a 24-bit depth's step (so the
// pixel itself passes a less test against its own depth), under two painter steps (so what stands in front at the same
// floor place does not). Such a row has no heights, so the vertex writes that depth (its formula the pixel's, on the flat
// vFootFloor, or with faces the vertex-depth program's) and sends every other row away; the pixel only cuts at 0.5 and
// writes no depth, so the early depth test holds. Both languages; it needs the words.
test('N-482: the floor mark keeps the rows lit as the floor, the vertex writing their depth less a hair, in both languages', () => {
  const vert = shader('instancedSprite.vert.glsl');
  const frag = shader('instancedSprite.frag.glsl');
  const raw = shader('instancedSprite.wgsl');
  assert.ok(FLOOR_MARK_BIAS > 1 / 16777215 && FLOOR_MARK_BIAS < 2 / 8388608, 'between a depth step and two painter steps');
  // The WGSL runs: a row lit as the floor (no entity in its word, not unshaded, no maps, no face) at its foot, band 3,
  // instance 200, gets the opaque pass's depth for it (the pixel's, renderMathJs.mjs pixelDepthValue: stepped, or with
  // faces continuous) less FLOOR_MARK_BIAS, from its vertex; every other row goes off the target.
  const u = floorPlace(300 * TERMS[0]);
  for (const faces of [false, true]) {
    const w = pixelDepthWgsl(raw, { gbuf: true, faces, cull: 'floorMark' });
    const row = (word, options = {}) => runVertex(withWords(w, word, 3), options).position;
    near(row(0)[2], pixelDepthValue(3, u, 200 & 127, faces) - FLOOR_MARK_BIAS, `faces ${faces}: the floor's depth less the bias`, faces ? 3e-8 : 1e-9);
    for (const [what, word, options] of [
      ['an entity', 5, {}], ['unshaded', 1 << 21, {}], ['with maps', 0, { maps: mapsLut(MAPS_TWIN) }],
      ['an unshaded frame', 0, { maps: mapsLut(MAPS_UNSHADED) }], ['a face', 0, { extra: { aInstTileOff: [0.5, 0] } }],
    ]) {
      assert.deepEqual(row(word, options), [2, 2, 2, 1], `faces ${faces}: ${what} is no floor`);
    }
    // The pixel only cuts at 0.5 (its colour not written) and writes no depth: the early depth test holds.
    assert.deepEqual(wgslEntries(w).fragment, ['mainFragFloorMark', 'mainFragAddFloorMark'], 'the mark\'s entries alone');
    assert.deepEqual(Object.values(wgslEntry(w, 'mainFragFloorMark').outputs), [{ at: 0, type: 'vec4<f32>' }], 'no depth of its own');
    assert.equal(runPixel(w, 'mainFragFloorMark', { texel: [0.3, 0.3, 0.3, 0.3] }).discarded, true, 'under 0.5');
    near(runPixel(w, 'mainFragFloorMark', { texel: [0.6, 0.6, 0.6, 0.6] }).out, [0.6, 0.6, 0.6, 0.6], 'at 0.5 and up');
    assertBalanced(w, `floor mark WGSL faces ${faces}`);
  }
  assert.deepEqual(wgslEntries(pixelDepthWgsl(raw, { gbuf: true })).fragment, ['mainFrag', 'mainFragEdge', 'mainFragAdd', 'mainFragAddEdge'], 'none without the cull');
  // The GLSL twins: what they declare; their arithmetic is the WGSL's, run above.
  assert.equal(glslDeclarations(pixelDepthVertex(vert, { gbuf: true })).out.vFootFloor, 'float');
  for (const faces of [false, true]) {
    const v = pixelDepthVertex(vert, { gbuf: true, faces, cull: 'floorMark' });
    const d = glslDeclarations(v);
    assert.deepEqual([d.out.vFootFloor, d.flat.has('vFootFloor'), d.functions.twinHas, d.functions.twinUnshaded], ['float', true, 'bool', 'bool']);
    assert.equal(glslDeclarations(pixelDepthFragment(frag, { gbuf: true, faces })).in.vFootFloor, 'float');
    assertBalanced(v, `floor mark vertex faces ${faces}`);
  }
  // N-691: kept pin: a GLSL program that writes gl_FragDepth turns the early depth test off; only the GPU's cost shows it.
  const mark = pixelDepthFragment(frag, { floorMark: true });
  assert.ok(!mark.includes('gl_FragDepth') && !mark.includes('weedTexelRate'), 'no depth of its own, its colour not written');
  assert.throws(() => pixelDepthFragment(frag, { floorMark: true, edge: true }), /floor mark/);
  assert.throws(() => pixelDepthVertex(vert, { cull: 'floorMark' }), /floor mark/);
  assert.throws(() => pixelDepthWgsl(raw, { cull: 'floorMark' }), /floor mark/);
});

// E-378: with a nearest atlas (no mipmaps) a plain frame's texel alphas are 0 or 128/255 and up, so at a tint alpha of 1
// every pixel is the opaque pass's or nothing: the edge pass leaves those instances out in the vertex, before any pixel.
// Under 1, a texel of 128 to 254 (FRAME_HALF) falls under 0.5 and is the edge pass's: those instances stay.
test('the edge pass leaves out a plain frame\'s instance at a tint alpha of 1 when the atlas is nearest', () => {
  // The WGSL vertex runs (the GLSL's twin): a plain frame's instance (its flags texel's bit clear) at a tint alpha of 1 goes
  // off the target with the option; at 0.8, or a soft frame's, it stays; without the option every one stays. With the
  // words, an unshaded word clears vPlain first, so a glowing instance is drawn.
  const raw = shader('instancedSprite.wgsl');
  const OFF = [2, 2, 2, 1];
  for (const faces of [false, true]) {
    const at = (options, run = {}) => runVertex(pixelDepthWgsl(raw, { faces, ...options }), run).position;
    assert.notDeepEqual(at({}), OFF, `faces ${faces}: none without the option`);
    assert.deepEqual(at({ plainEdge: true }), OFF, `faces ${faces}: the cull`);
    assert.notDeepEqual(at({ plainEdge: true }, { tint: 0xcc336699 }), OFF, `faces ${faces}: under a tint alpha of 1`);
    assert.notDeepEqual(at({ plainEdge: true }, { lut: frameLut({ soft: true }) }), OFF, `faces ${faces}: a soft frame`);
    const glowing = withWords(pixelDepthWgsl(raw, { gbuf: true, faces, plainEdge: true }), 1 << 21, 0);
    assert.notDeepEqual(runVertex(glowing).position, OFF, `faces ${faces}: after vPlain is final`);
  }
  // The GLSL twin: what it declares with the option.
  for (const gbuf of [false, true]) {
    const d = glslDeclarations(pixelDepthVertex(shader('instancedSprite.vert.glsl'), { gbuf, faces: true, plainEdge: true }));
    assert.deepEqual([d.out.vPlain, d.flat.has('vPlain'), d.uniform.uColor], ['float', true, 'vec4']);
  }
  assert.throws(() => pixelDepthVertex('out vec2 vPlace;\nvoid main() {\n  gl_Position = vec4(clip.xy, aInstDepth, 1.0);\n}\n',
    { plainEdge: true }), /instA and uColor/);
});

// DX-FACEDEPTH: a face's plane depth from its vertices (linear on the screen), its innerZ in the painter's 7 bits, no
// floor() of the floor place; the opaque pass in two programs, the frames with heights writing gl_FragDepth and every other
// instance the depth its vertices wrote (E-378), in both languages. Without faces, the programs are as they were.
test('faces: the plane depth comes from the vertex, innerZ breaks ties, and only frames with heights write their depth', async () => {
  const { FACE_INNER_Z_TIE } = await import('../../src/render/pixelDepth.js');
  const { FACE_CODE_SCALE, encodeFaceHeight, encodeFaceNormal } = await import('../../src/render/faceMap.js');
  const vert = shader('instancedSprite.vert.glsl');
  const frag = shader('instancedSprite.frag.glsl');
  const raw = shader('instancedSprite.wgsl');
  // The WGSL runs (the GLSL's twin). A face row (faceMap.js's codes in its tile offset: its normal, here facing the camera,
  // its height 10 px and innerZ 2), at its foot: its floor place is its plane's there (10 px up, heightScaleY px a px, on the
  // floor's y) plus innerZ · FACE_INNER_Z_TIE (N-271), its painter step 0; a row without a face keeps its foot's.
  const faceRow = { extra: { aInstTileOff: [encodeFaceNormal(0, 1, 0) / FACE_CODE_SCALE, encodeFaceHeight(10, 2) / FACE_CODE_SCALE] } };
  const heights = { maps: mapsLut(MAPS_TWIN | MAPS_HEIGHTS) };
  const faceFloor = (300 + 0.8 * 10) * TERMS[0] + 2 * FACE_INNER_Z_TIE;
  const flat = pixelDepthWgsl(raw, { faces: true, cull: 'flat' });
  const faceVertex = runVertex(flat, { ...faceRow, ...heights });
  near(faceVertex.vDepthFloor, faceFloor, 'a face\'s floor place', 1e-3);
  near(faceVertex.vDepthFoot[1], 0, 'a face\'s painter step');
  near(runVertex(flat, heights).vDepthFloor, 300 * TERMS[0], 'a row without a face');
  // The opaque pass in two programs: 'flat' draws the frames with heights (their pixels write their depth), 'heights'
  // every other one, at the depth its vertex wrote: continuous with faces (no floor() of the floor place).
  assert.deepEqual(runVertex(flat).position, [2, 2, 2, 1], 'flat: a frame without heights is the other program\'s');
  const vertexDepth = pixelDepthWgsl(raw, { faces: true, cull: 'heights' });
  assert.deepEqual(runVertex(vertexDepth, heights).position, [2, 2, 2, 1], 'heights: a frame with heights is the other\'s');
  near(runVertex(vertexDepth, faceRow).position[2], pixelDepthValue(0, floorPlace(faceFloor), 0, true), 'the vertex\'s depth', 3e-8);
  // Its pixels: with faces the floor place is the vertex's, continuous; without, in steps (the test of the passes above).
  const place = 600.3;
  assert.notEqual(pixelDepthValue(3, floorPlace(place), 5, true), pixelDepthValue(3, floorPlace(place), 5), 'a place between two steps');
  near(runPixel(pixelDepthWgsl(raw, { gbuf: true, faces: true, cull: 'flat' }), 'mainFrag', { floor: place }).out.depth,
    pixelDepthValue(3, floorPlace(place), 5, true), 'a pixel\'s depth with faces', 3e-8);
  // The vertex-depth program's pixel keeps the opaque, unshaded-free ones, and writes no depth of its own (early depth).
  const keep = pixelDepthWgsl(raw, { gbuf: true, faces: true, cull: 'heights' });
  assert.deepEqual(wgslEntries(keep).fragment, ['mainFrag', 'mainFragAdd'], 'no edge entry');
  assert.deepEqual(Object.values(wgslEntry(keep, 'mainFrag').outputs), [{ at: 0, type: 'vec4<f32>' }], 'no depth of its own');
  assert.equal(runPixel(keep, 'mainFrag', { texel: [0.3, 0.3, 0.3, 0.3] }).discarded, true, 'under 0.5');
  assert.equal(runPixel(keep, 'mainFrag', { texel: [1, 1, 1, 1], word: 1 << 21 }).discarded, true, 'glowing');
  assert.equal(runPixel(keep, 'mainFrag', { texel: [0.6, 0.6, 0.6, 0.6] }).discarded, false, 'opaque');
  // What the programs declare: vDepthFloor with faces alone, every output at a location of its own within 16.
  const w = pixelDepthWgsl(raw, { gbuf: true, faces: true, cull: 'flat' });
  const outputs = wgslEntry(w, 'mainVert').outputs;
  assert.deepEqual(outputs.vDepthFloor, { at: 6, type: 'f32' });
  assert.deepEqual(wgslEntries(w).fragment, ['mainFrag', 'mainFragEdge', 'mainFragAdd', 'mainFragAddEdge']);
  const locs = Object.values(outputs).map((o) => o.at).filter((at) => typeof at === 'number');
  assert.ok(Math.max(...locs) <= 15 && new Set(locs).size === locs.length, 'within 16 outputs, each its own');
  for (const gbuf of [false, true]) {
    assert.equal(pixelDepthVertex(vert, { gbuf }), pixelDepthVertex(vert, { gbuf, faces: false, cull: 'heights' }), 'no faces: no cull');
    assert.equal(glslDeclarations(pixelDepthVertex(vert, { gbuf })).out.vDepthFloor, undefined);
    assert.equal(glslDeclarations(pixelDepthVertex(vert, { gbuf, faces: true, cull: 'flat' })).out.vDepthFloor, 'float');
    assert.equal(glslDeclarations(pixelDepthFragment(frag, { gbuf, faces: true })).in.vDepthFloor, 'float');
    // N-691: kept pin: a GLSL program that writes gl_FragDepth turns the early depth test off; only the GPU's cost shows it.
    assert.doesNotMatch(pixelDepthFragment(frag, { gbuf, vertexDepth: true }), /gl_FragDepth/, 'the vertex-depth program keeps early depth');
  }
  // The values (N-271): a face's floor place is its plane's plus innerZ · FACE_INNER_Z_TIE. In a view whose depth spans
  // 3300 floor px (zoom 1.2, 720 px: pixelDepthTerms' view / floorScaleY + 2048), a poster (innerZ 1) whose plane rounds
  // 0.07 floor px behind its wall's is in front of it, and a thing 2 floor px in front of a wall is in front of what is
  // stuck on it at innerZ 7 (1.75 floor px).
  assert.equal(FACE_INNER_Z_TIE, 0.25);
  const range = 3300;
  const face = (floorPx, innerZ) => pixelDepthValue(0, (2000 + floorPx + innerZ * FACE_INNER_Z_TIE) / range, 0, true);
  assert.ok(face(-0.07, 1) < face(0, 0), 'the poster is nearer than its wall');
  assert.ok(face(0, 7) > face(2, 0), 'a thing 2 floor px in front of the wall is nearer than its trim');
  // The row carries innerZ in its height's top bits; the normal is any face's.
  assert.equal(encodeFaceHeight(10, 2) >>> 21, 2);
  assert.ok(encodeFaceNormal(0, 1, 0) > 0);
});

/** The source without its comments, which may hold a lone parenthesis ("1)") that the compiler never reads. */
function code(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function assertBalanced(source, label) {
  const body = code(source);
  for (const [open, close] of [['(', ')'], ['{', '}'], ['[', ']']]) {
    let depth = 0;
    for (const ch of body) {
      if (ch === open) depth++;
      else if (ch === close && --depth < 0) break;
    }
    assert.equal(depth, 0, `${label}: unbalanced ${open}${close}`);
  }
}

test('every depth variant the batch builds is balanced, in both languages (an unbalanced formula drew no entity)', () => {
  const bools = [false, true];
  for (const vert of ['instancedSprite.vert.glsl']) {
    for (const gbuf of bools) {
      for (const faces of bools) {
        for (const cull of faces ? ['none', 'flat', 'heights'] : ['none']) {
          assertBalanced(pixelDepthVertex(shader(vert), { gbuf, faces, cull }), `${vert} gbuf ${gbuf} faces ${faces} cull ${cull}`);
        }
      }
    }
  }
  for (const frag of ['instancedSprite.frag.glsl']) {
    for (const gbuf of bools) {
      for (const edge of bools) {
        for (const faces of bools) {
          assertBalanced(pixelDepthFragment(shader(frag), { edge, gbuf, faces }), `${frag} edge ${edge} gbuf ${gbuf} faces ${faces}`);
        }
      }
      assertBalanced(pixelDepthFragment(shader(frag), { gbuf, vertexDepth: true }), `${frag} gbuf ${gbuf} vertexDepth`);
    }
  }
  const plain = shader('instancedSprite.wgsl');
  for (const [name, source, poseAlphas] of [['instancedSprite.wgsl', plain, [false]], ['indexed', spriteIndexedWgsl(plain), bools]]) {
    for (const poseAlpha of poseAlphas) {
      for (const gbuf of bools) {
        for (const faces of bools) {
          for (const cull of ['none', 'flat', 'heights']) {
            assertBalanced(pixelDepthWgsl(source, { poseAlpha, gbuf, faces, cull }), `${name} poseAlpha ${poseAlpha} gbuf ${gbuf} faces ${faces} cull ${cull}`);
          }
        }
      }
    }
  }
});

// E-378 on WebGPU: one vertex entry serves every entry of a module, so the edge program gets a module of its own whose
// vertex leaves out a plain frame's instance at a tint alpha of 1 (the GLSL cull's twin).
test("the WebGPU edge module leaves out a plain frame's instance at a tint alpha of 1 when the atlas is nearest", () => {
  const cull = 'if (out.vPlain > 0.5 && instA * localUniforms.uColor.a >= 1.0) { out.position = vec4<f32>(2.0, 2.0, 2.0, 1.0); }';
  const plain = shader('instancedSprite.wgsl');
  // The plain module's vertex runs in the test above. N-691: kept pin: the indexed form's vertex reads its rows from the
  // statics (spriteIndexed.js); that the cull is in its vertex entry, after vPlain is final, is held on its text.
  for (const [name, source] of [['indexed', spriteIndexedWgsl(plain)]]) {
    for (const gbuf of [false, true]) {
      for (const faces of [false, true]) {
        assert.ok(!pixelDepthWgsl(source, { gbuf, faces }).includes(cull), `${name}: none without the option`);
        const edge = pixelDepthWgsl(source, { gbuf, faces, plainEdge: true });
        const at = edge.indexOf(cull);
        assert.ok(at > 0, `${name}, gbuf ${gbuf}, faces ${faces}: the cull`);
        assert.ok(at > edge.lastIndexOf('out.vPlain = '), 'after vPlain is final');
        assert.ok(at < edge.indexOf('@fragment'), 'in the vertex entry');
      }
    }
  }
  assert.throws(() => pixelDepthWgsl(plain.split('let instA = ').join('let instAlpha = '), { plainEdge: true }), /instA and uColor/);
});
