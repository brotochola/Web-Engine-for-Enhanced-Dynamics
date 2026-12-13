import test from 'node:test';
import assert from 'node:assert/strict';

import { faceMapVertex, faceMapWgsl } from '../../src/render/faceMap.js';
import { GPU_INDEXED_STATIC_FLOATS, GPU_STATIC_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { lampMapVertex, lampMapWgsl } from '../../src/render/lampShadowMap.js';
import { gbufDepthVertex, gbufDepthWgsl, pixelDepthVertex, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { sunMapVertex, sunMapWgsl } from '../../src/render/sunShadowMap.js';
import {
  STATICS_TEXELS_PER_ROW,
  STATICS_TEX_ROW,
  STATICS_TEX_ROW_SHIFT,
  spriteIndexedVertex,
  spriteIndexedWgsl,
  spriteRowsWgsl,
  staticsTextureHeight,
} from '../../src/render/spriteIndexed.js';
import { readEngineShader } from './engineShaderSources.mjs';

// E-162: the indexed sprite vertex shader takes its statics from three texels of a statics row (WebGL) or three
// vec4<u32> of a storage buffer (WebGPU), the row from one instance attribute (the slot; E-186: no depth, a constant 0).
// tests/bench/spriteIndexedCompileCheck.mjs compiles both in a browser.

const shipped = readEngineShader('instancedSprite.vert.glsl');
const shippedWgsl = readEngineShader('instancedSprite.wgsl');
const shippedShadow = readEngineShader('instancedSpriteShadow.vert.glsl');
const shippedShadowWgsl = readEngineShader('instancedSpriteShadow.wgsl');
const STATICS = ['aInstScale', 'aInstAnchor', 'aInstDepth', 'aInstTexId', 'aInstTileInv', 'aInstTileOff'];

test('a statics row is three RGBA texels: the 11 words of the split statics and a zero', () => {
  assert.equal(STATICS_TEXELS_PER_ROW * 4, GPU_INDEXED_STATIC_FLOATS);
  assert.equal(GPU_INDEXED_STATIC_FLOATS, GPU_STATIC_FLOATS + 1);
  assert.equal(1 << STATICS_TEX_ROW_SHIFT, STATICS_TEX_ROW);
  assert.deepEqual([0, 1, 1024, 1025, 300000].map(staticsTextureHeight), [1, 1, 1, 2, 293]);
});

test('the indexed shader reads the slot and the texture, and fills every static', () => {
  const out = spriteIndexedVertex(shipped);
  for (const name of [...STATICS, 'aInstTintBits']) {
    assert.doesNotMatch(out, new RegExp(`^in \\w+ ${name};`, 'm'), `${name} is no attribute`);
  }
  for (const name of STATICS) assert.match(out, new RegExp(`^\\s+${name} = `, 'm'), `${name} is filled in main`);
  // The tint's bits as the uint they are: no float between the texture and the shader (a NaN pattern could change).
  assert.match(out, /^\s+uint tintBits = weedS1\.y;/m);
  assert.doesNotMatch(out, /floatBitsToUint\(aInstTintBits\)|aInstTintBits = /);
  for (const kept of ['aQuad', 'aInstXY', 'aInstRotCS']) assert.match(out, new RegExp(`^in vec2 ${kept};`, 'm'), `${kept} stays`);
  assert.match(out, /^in float aInstSlot;/m, 'the slot, an attribute of its own name');
  assert.match(out, /aInstDepth = 0\.0;/);
  assert.match(out, /^uniform highp usampler2D uStatics;/m);
  assert.doesNotMatch(out, /gl_InstanceID|uFirstInstance/, 'nothing depends on where a chunk starts');
  assert.equal(out.split('void main() {').length, 2, 'one main');
});

test('the rewrite refuses a shader it does not know', () => {
  assert.throws(() => spriteIndexedVertex(shipped.replace('in vec2 aInstTileOff;', '')), /aInstTileOff/);
  assert.throws(() => spriteIndexedVertex(shipped.replace('void main() {', 'void notMain() {')), /void main/);
  assert.throws(() => spriteIndexedVertex(shipped.replace('floatBitsToUint(aInstTintBits)', 'floatBitsToUint(aInstTexId)')), /tintBits/);
});

test('the indexed WGSL reads the slot and the storage buffer, the statics as lets of their names', () => {
  const out = spriteIndexedWgsl(shippedWgsl);
  const from = out.indexOf('fn mainVert(');
  const head = out.slice(from, out.indexOf(') -> VertexOut {', from));
  for (const name of [...STATICS, 'aInstTintBits']) assert.doesNotMatch(head, new RegExp(`\\b${name}:`), `${name} is no input`);
  for (const name of STATICS) assert.match(out, new RegExp(`^  let ${name} = `, 'm'), `${name} is a let`);
  for (const kept of ['aQuad', 'aInstXY', 'aInstRotCS']) {
    assert.match(head, new RegExp(`@location\\(\\d+\\) ${kept}: vec2<f32>,`), `${kept} is an input`);
  }
  assert.match(head, /@location\(\d+\) aInstSlot: f32,/, 'aInstSlot is an input, a float');
  const locations = [...head.matchAll(/@location\((\d+)\)/g)].map((m) => m[1]);
  assert.equal(new Set(locations).size, locations.length, `one input a location: ${locations}`);
  assert.match(out, /^@group\(2\) @binding\(4\) var<storage, read> uStatics: array<vec4<u32>>;/m);
  assert.match(out, /^  let tintBits = weedS1\.y;/m, 'the tint\'s bits as the u32 they are');
  assert.doesNotMatch(out, /aInstTintBits/);
  assert.match(out, /let aInstDepth = 0\.0;/);
  assert.equal(out.split('fn mainVert(').length, 2, 'one vertex entry');
  assert.throws(() => spriteIndexedWgsl(shippedWgsl.replace('  @location(9) aInstTileOff: vec2<f32>,\n', '')), /aInstTileOff/);
  assert.throws(() => spriteIndexedWgsl(shippedWgsl.replace('bitcast<u32>(aInstTintBits)', 'bitcast<u32>(aInstTexId)')), /tintBits/);
});

// E-191: the shadow vertex shader for the sun's pass over keyed instances: the statics from the texture as the sprite's,
// the shadow terms still an attribute, no light of its own (the pass's uLight decides) and the tint set, read nowhere.
test('the shadow form reads the statics by key, keeps the shadow terms, and has no light of its own', () => {
  const out = spriteIndexedVertex(shippedShadow, { shadow: true });
  for (const name of [...STATICS, 'aInstTintBits']) {
    assert.doesNotMatch(out, new RegExp(`^in \\w+ ${name};`, 'm'), `${name} is no attribute`);
  }
  for (const name of STATICS) assert.match(out, new RegExp(`^\\s+${name} = `, 'm'), `${name} is filled in main`);
  assert.match(out, /^\s+aInstTintBits = 0\.0;/m);
  assert.match(out, /^in vec4 aInstShadow;/m, 'the shadow terms, an attribute');
  assert.match(out, /^const vec4 aInstLight = vec4\(0\.0\);/m, 'no light of its own');
  assert.doesNotMatch(out, /^in vec4 aInstLight;/m);
  assert.match(out, /^in float aInstSlot;/m);
  assert.match(out, /aInstDepth = 0\.0;/);
  assert.equal(out.split('void main() {').length, 2, 'one main');
  assert.throws(() => spriteIndexedVertex(shippedShadow.replace('in vec4 aInstLight;', ''), { shadow: true }), /aInstLight/);
  assert.throws(() => spriteIndexedVertex(shippedShadow), /tintBits/, 'the sprite form refuses the shadow shader');
});

// E-191 step 2: keyed caster rows (a pose, a key, the shadow terms; a stamp row adds its light) carry no rotation: the
// rotation is a constant, the light a stamp row's attribute and the sun row's constant zero.
test('the caster rows\' forms have no rotation, and the stamp form keeps the row\'s light', () => {
  const sun = spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true });
  const stamp = spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true, light: true });
  for (const out of [sun, stamp]) {
    assert.match(out, /^const vec2 aInstRotCS = vec2\(1\.0, 0\.0\);/m, 'no rotation attribute');
    assert.doesNotMatch(out, /^in vec2 aInstRotCS;/m);
    assert.match(out, /^in vec2 aInstXY;/m);
    assert.match(out, /^in float aInstSlot;/m);
    assert.match(out, /^in vec4 aInstShadow;/m);
    for (const name of STATICS) assert.match(out, new RegExp(`^\\s+${name} = `, 'm'), `${name} is filled in main`);
    // DX-SHADOW3D (plan §17.2): the row's frame, when it carries one, replaces the sprite's and mirrors it. B3: a u32
    // word (gpuQueueLayout.js KEYED_FRAME_ID): a piece's cast code is no frame; N-297's turn code from its bits.
    assert.match(out, /^in uint aInstFrame;/m);
    assert.ok(out.includes('    aInstTexId = (aInstFrame & 1073741824u) != 0u ? -1.0 : float(aInstFrame & 16777215u) - 1.0;\n'), 'the frame the light sees');
    assert.ok(out.includes('    aInstScale.x = (aInstFrame & 2147483648u) != 0u ? -abs(aInstScale.x) : abs(aInstScale.x);\n'), 'mirrored by its bit');
    assert.ok(out.includes('    weedTurnCode = float((aInstFrame >> 24u) & 63u);\n'), 'its turn code');
  }
  assert.doesNotMatch(spriteIndexedVertex(shippedShadow, { shadow: true }), /aInstFrame/, 'the instances carry no frame');
  assert.match(sun, /^const vec4 aInstLight = vec4\(0\.0\);/m, 'a sun row has no light');
  assert.match(stamp, /^in vec4 aInstLight;/m, 'a stamp row\'s light is an attribute');
  assert.match(spriteIndexedVertex(shippedShadow, { shadow: true }), /^in vec2 aInstRotCS;/m, 'the instances\' form keeps it');
  assert.throws(
    () => spriteIndexedVertex(shippedShadow.replace('in vec2 aInstRotCS;', ''), { shadow: true, casterRows: true }),
    /aInstRotCS/
  );
});

// E-220: the same three shadow forms in WGSL (WebGPU's keyed sun pass and keyed caster rows): the statics from the
// storage buffer, the slot an input at a free location, the shadow terms still an input, and constants for what a form
// has no stream for (no light of its own in the sun forms, no rotation in the caster rows').
test('the shadow WGSL forms read the statics by key and keep what each pass streams', () => {
  const vertHead = (out) => {
    const from = out.indexOf('fn mainVert(');
    return out.slice(from, out.indexOf(') -> VertexOut {', from));
  };
  const forms = {
    sun: [spriteIndexedWgsl(shippedShadowWgsl, { shadow: true }), ['aQuad', 'aInstXY', 'aInstSlot', 'aInstRotCS', 'aInstShadow']],
    sunRows: [spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true }), ['aQuad', 'aInstXY', 'aInstSlot', 'aInstFrame', 'aInstShadow']],
    stampRows: [
      spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true, light: true }),
      ['aQuad', 'aInstXY', 'aInstSlot', 'aInstFrame', 'aInstShadow', 'aInstLight'],
    ],
  };
  for (const [form, [out, inputs]] of Object.entries(forms)) {
    const head = vertHead(out);
    const names = [...head.matchAll(/@location\((\d+)\) (\w+):/g)];
    assert.deepEqual(names.map((m) => m[2]).sort(), [...inputs].sort(), `${form}: its inputs`);
    const locations = names.map((m) => m[1]);
    assert.equal(new Set(locations).size, locations.length, `${form}: one input a location (${locations})`);
    assert.match(out, /^@group\(2\) @binding\(4\) var<storage, read> uStatics: array<vec4<u32>>;/m, form);
    // DX-GPUANIM phase 6 step 7: a caster row's piece layer sets its scale, anchor and texture (PIECE_CAST_WGSL);
    // DX-ONEPATH item 4: its caster's record its code (in the depth) and base radius (in the tile offset) too.
    const set = form === 'sun' ? [] : ['aInstScale', 'aInstAnchor', 'aInstDepth', 'aInstTexId', 'aInstTileOff'];
    for (const name of STATICS) {
      const kind = set.includes(name) ? 'var' : 'let';
      assert.match(out, new RegExp(`^  ${kind} ${name} = `, 'm'), `${form}: ${name} is a ${kind}`);
    }
    // E-395: a keyed caster row's tint float holds its entity (its key), which the shadow maps keep; the instances' none.
    if (form === 'sun') assert.match(out, /^  let aInstTintBits = 0\.0;/m, `${form}: the tint read nowhere`);
    else assert.match(out, /^  let aInstTintBits = aInstSlot;/m, `${form}: the row's entity, its key`);
    assert.equal(/^  let aInstRotCS = /m.test(out), form !== 'sun', `${form}: the rotation`);
    assert.equal(/^  let aInstLight = /m.test(out), form !== 'stampRows', `${form}: the light`);
    // DX-SHADOW3D (plan §17.2): a caster row's frame, when it carries one and its caster casts no frame of its own
    // (DX-ONEPATH item 4: the record's), replaces the sprite's and mirrors it.
    const rows = form !== 'sun';
    assert.equal(out.includes('if (aInstFrame != 0u && !weedOwn) {'), rows, `${form}: the row's frame`);
    assert.equal(out.includes('    aInstTexId = select(f32(aInstFrame & 16777215u) - 1.0, -1.0, (aInstFrame & 1073741824u) != 0u);'), rows,
      `${form}: its texture`);
    assert.equal(out.includes('    weedTurnCode = f32((aInstFrame >> 24u) & 63u);'), rows, `${form}: its turn code`);
    // DX-ONEPATH item 4: the caster's record by key, from its own storage buffer.
    assert.equal(out.includes('let weedW = uCasterWays[u32(aInstSlot + 0.5)];'), rows, `${form}: the caster's record`);
    assert.equal(out.includes('\n@group(2) @binding(10) var<storage, read> uCasterWays: array<vec4<u32>>;\n'), rows, `${form}: the records' buffer`);
    // DX-LPCFACING FC-3: with the light's ray, the sun's or the row's lamp's (weedCastClip), and the caster's view for that
    // light from its record (setSprite({ view }): the sun's two low bits, the lamps' two above).
    const ray = form === 'stampRows' ? 'vec2<f32>(aInstXY.x, aInstXY.y * uniforms.uGroundInvScaleY) - textureLoad(uLampTiles' : '-uniforms.uSunK.xy, select(0u, (weedW.z >> 0u) & 3u, ';
    assert.equal(out.includes(`weedCast = weedPieceCast(weedS0, weedS1, aInstFrame, aInstShadow.yz, ${ray}`), rows, `${form}: a piece root's layer`);
    if (form === 'stampRows') assert.ok(out.includes('.xy, select(0u, (weedW.z >> 2u) & 3u, '), `${form}: the lamps' view`);
    assert.equal(out.includes('select(abs(weedScale.x), -abs(weedScale.x), (aInstFrame & 2147483648u) != 0u)'), rows, `${form}: its mirror`);
  }
  assert.throws(() => spriteIndexedWgsl(shippedShadowWgsl), /TileUniforms|tintBits/, 'the sprite form refuses the shadow WGSL');
});

// DX-ONEPATH: no full caster row is a piece (the CPU expansion is gone): the full rows' maps' cards are the shipped
// source's, with no piece branch; the keyed rows' cast a root's layers (PIECE_CAST_GLSL).
test('the full rows\' map cards have no piece branch', () => {
  assert.ok(!sunMapVertex(shippedShadow).includes('weedPiece'), 'the sun\'s');
  assert.ok(!lampMapVertex(shippedShadow).includes('weedPiece'), 'the lamps\'');
  assert.ok(!sunMapWgsl(shippedShadowWgsl).includes('weedCast'), 'the sun\'s, WGSL');
  assert.ok(!lampMapWgsl(shippedShadowWgsl).includes('weedCast'), 'the lamps\', WGSL');
});

// N-486: a step's count word holds its ground code in its high half (pieceClipTable.js pieceStepGroundCodes): every form
// that reads a piece layer takes the count from the low half; the keyed casters' maps (the sun's card and the lamps'
// strip, GLSL and WGSL) stand a grounded layer on its seam. N-489: none leaves a lying layer out; the layer is a tipping
// card: each corner casts from where it is over the floor, its width (from the seam's x) across the light by how much it
// stands, the slab (two cell rows) its least height. N-515: a tilted step (a code without the turned-pose flag) stands on
// the ground point, tips by the root's turn, and stands its tilt's cosine of its drawn height (tests/node/lpcTilt.test.js
// has the landings' oracle).
test('the piece forms read the step\'s ground code; the casters\' maps stand a grounded layer on its floor row', () => {
  const colour = [spriteIndexedVertex(shipped, { poseBlock: 4096 }), spriteRowsWgsl(spriteIndexedWgsl(shippedWgsl), 4096)];
  assert.ok(colour[0].includes('weedPieceLayerCount = wpLayers.y & 16383u;\n  if (j >= weedPieceLayerCount) return false;'), 'the colour form\'s count (the low half less the view and turned-pose bits)');
  assert.ok(!colour[0].includes('weedPieceGrounded') && !colour[1].includes('grounded'), 'the colour forms read no ground');
  const sun = sunMapVertex(spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true }));
  const lamp = lampMapVertex(spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true, light: true }));
  const sunWgsl = sunMapWgsl(spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true }));
  const lampWgsl = lampMapWgsl(spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true, light: true }));
  for (const [form, out] of Object.entries({ sun, lamp })) {
    assert.ok(out.includes('weedPieceLayerCount = wpLayers.y & 16383u;\n  if (j >= weedPieceLayerCount) return false;'), `${form}: the count`);
    assert.ok(out.includes('bool wpTurned = (wpLayers.y & 32768u) != 0u;\n  weedPieceGrounded = wpGround != 0u;\n  weedPieceTilted = weedPieceGrounded && !wpTurned;\n'), `${form}: the ground code; tilted, a code without the turned-pose flag`);
    assert.ok(out.includes('weedPieceTiltK = weedPieceTilted ? float(wpGround - 1u) / 65534.0 : 1.0;'), `${form}: a tilt's cosine, 1 without one`);
    assert.ok(out.includes('weedPieceSeamX = wpTurned ? weedPieceOff.x : 0.0;'), `${form}: a turned pose's seam under its pivot`);
    assert.ok(out.includes('weedPieceSeamY = ((wpTurned ? float(int(wpGround) - 32768) * 0.0625 : 0.0) - wpPivot.y) * wpS.y;'), `${form}: a turned pose's row, a tilted step's ground`);
    assert.ok(out.includes('weedPieceTip = weedPieceTilted ? wpR : weedPieceRot;'), `${form}: a tilted step tips by the root's turn`);
    assert.ok(out.includes('weedPieceSeam = vec2(wpR.x * weedPieceSeamX - wpR.y * weedPieceSeamY, wpR.y * weedPieceSeamX + wpR.x * weedPieceSeamY);'), `${form}: the seam turned with the root`);
    assert.ok(out.includes('weedPieceSlab = max(2.0 * abs(wpS.y), 1e-3);'), `${form}: the slab, two cell rows`);
    assert.ok(!out.includes('weedPieceLow'), `${form}: no low cut`);
  }
  assert.ok(sun.includes('if (weedPiece && weedPieceGrounded) {'), 'the sun: a grounded layer on its own path');
  assert.ok(sun.includes('vec4 wpG = weedPieceGroundPoint(aQuad, aInstTrim, aInstSize, weedPieceStandShare(aInstTrim, aInstSize), uSunPerp.xy);'), 'the sun: each corner from over the floor, its width across the sun');
  assert.ok(lamp.includes('vec4 wpG = weedPieceGroundPoint(aQuad, aInstTrim, aInstSize, weedPieceStandShare(aInstTrim, aInstSize), wpAcross);'), 'the lamps: each corner from over the floor, its width across the lamp');
  assert.ok(sun.includes('vec2 wpLand = vec2(aInstXY.x + wpG.x, (aInstXY.y + wpG.y) * uGroundInvScaleY) + wpG.w * uSunPerp.xy - sunZ * uSunK.xy;'), 'the sun: its width across the ray, lifted along it');
  assert.ok(sun.includes('float x = clamp(weedPieceGroundTop(trim, size) / weedPieceSlab - 1.0, 0.0, 1.0);\n  return x * x;'), 'how much it stands, eased in');
  assert.ok(sun.includes('  return (weedPieceSeam.y - y) * weedPieceTiltK;\n'), 'its top: its real height');
  assert.ok(sun.includes(' * l.y) - weedPieceSeam;\n  vec2 t = weedPieceTip;\n  float u = t.x * d.x + t.y * d.y;\n  float v = t.y * d.x - t.x * d.y;\n  float h = v * t.x;\n'),
    'its tip; its offset from the seam across and up the layer as it would stand');
  assert.ok(sun.includes('  float lean = t.y * t.y * t.y * t.y;\n  float cw = lean * t.x + (1.0 - lean) * sign(t.x);\n  float wide = stand * u * cw;\n  float slab = weedPieceSlab * (1.0 - stand * abs(t.x));\n'), 'lean; its width, full length leaning to cos; its share of its x, from the seam\'s; the slab, thinned as it stands');
  assert.ok(sun.includes('  float facing = clamp(sign(t.x) * dot(across, t) * 5.0, -1.0, 1.0);\n'), 'its width\'s sense: the drawing\'s own beside the across');
  assert.ok(sun.includes('  return vec4(weedPieceSeam.x + lean * v * t.y + u * cw - wide, weedPieceSeam.y + max(-h, 0.0) - (1.0 - weedPieceTiltK) * max(h, 0.0) + lean * u * t.y, max(slab, weedPieceTiltK * h), wide * fw + (q.x - 0.5) * spread);\n'),
    'the floor point: towards under the drawn one by sin^4 of the tip (as drawn below the row), a tilt\'s rest of h deep; its height times the tilt\'s cosine; the slab at least; the width\'s sense, and the spread');
  assert.ok(sun.includes('  float fw = 1.0 + (facing - 1.0) * lean * lean * lean;\n  float du = trim.z * weedPieceScale.x * dot(t, weedPieceRot);\n  float span = (across.x * cw * (1.0 - stand) + across.y * lean * t.y + stand * cw * fw) * du;\n'),
    'the layer\'s across extent as the terms give it');
  assert.ok(sun.includes('  float least = weedPieceTilted ? 0.0 : 0.75 * stand * (1.0 - l8) * abs(du);\n  float spread = (span < 0.0 ? -1.0 : 1.0) * max(least - abs(span), 0.0);\n'),
    'an untilted layer\'s least across extent, three quarters of its width while it stands, none lying; the spread the rest');
  assert.ok(sun.includes('  vLocal = aQuad;\n') && !sun.includes('weedQuad') && !sun.includes('GroundQuad'), 'the sun: the whole layer sampled, no cut');
  assert.ok(lamp.includes('(uTileWorld.z > 0.5 && aInstShadow.w + zPerRow <= lamp.z)') && !lamp.includes('weedPieceGrounded && zPerRow'), 'the lamps: no grounded layer left out');
  assert.ok(lamp.includes('if (weedPiece && weedPieceGrounded && uTileWorld.z < 0.5) {'), 'the lamps: a grounded layer on its own path in the floor\'s half');
  assert.ok(lamp.includes('vec2 wpFloor = vec2(aInstXY.x + wpG.x, (aInstXY.y + wpG.y) * uGroundInvScaleY) + wpG.w * wpAcross;'), 'the lamps: its width across the lamp\'s ray');
  assert.ok(lamp.includes('vec2 tuv = lampPanoUv(wpLand - lamp.xy, lamp.w);') && lamp.includes('  vLocal = aQuad;\n'), 'the lamps: the grounded layer\'s own outputs');
  assert.ok(lamp.includes('vec2 tuv = lampPanoUv(land - lamp.xy, lamp.w);') && !/\n\s*(land|w|lampQuad) = mix/.test(lamp), 'the lamps: the card\'s outputs as before, nothing reassigned');
  assert.ok(lamp.includes('    wpPt -= wpFrom;\n'), 'the lamps\' ceiling half: N-486\'s card from the row');
  assert.ok(lamp.includes('      wpTop.y *= weedPieceTiltK;\n      wpBot.y *= weedPieceTiltK;\n'), 'the lamps\' ceiling half: a tilted step\'s heights');
  for (const [form, out] of Object.entries({ sunWgsl, lampWgsl })) {
    assert.ok(out.includes('wp.layers = wpLayers.y & 16383u;\n  if (j >= wp.layers) { return wp; }'), `${form}: the count`);
    assert.ok(out.includes('let wpTurned = (wpLayers.y & 32768u) != 0u;\n  wp.grounded = wpGround != 0u;\n  wp.tilted = wp.grounded && !wpTurned;\n'), `${form}: the ground code; tilted`);
    assert.ok(out.includes('wp.tiltK = select(1.0, f32(wpGround - 1u) / 65534.0, wp.tilted);'), `${form}: a tilt's cosine`);
    assert.ok(out.includes('wp.seamX = select(0.0, wp.off.x, wpTurned);'), `${form}: a turned pose's seam under its pivot`);
    assert.ok(out.includes('wp.seamY = (select(0.0, f32(i32(wpGround) - 32768) * 0.0625, wpTurned) - wpPivot.y) * wpS.y;'), `${form}: a turned pose's row, a tilted step's ground`);
    assert.ok(out.includes('let seam = vec2<f32>(r.x * t.seamX - r.y * t.seamY, r.y * t.seamX + r.x * t.seamY);') && out.includes('t.grounded, seam, t.slab, t.tilted, t.tiltK, select(rot, r, t.tilted)'), `${form}: the seam turned with the root, the slab, the tilt, the tip`);
    assert.ok(out.includes('wpTop.y *= weedCast.tiltK;') || form === 'sunWgsl', `${form}: the lamps' ceiling half, a tilted step's heights`);
    assert.ok(out.includes('wp.slab = max(2.0 * abs(wpS.y), 1e-3);'), `${form}: the slab, two cell rows`);
    assert.ok(out.includes('weedPieceGroundPoint(weedCast, aQuad, aInstTrim, aInstSize, weedPieceStandShare(weedCast, aInstTrim, aInstSize)'), `${form}: each corner from over the floor`);
    assert.ok(out.includes('  let facing = clamp(sign(t.x) * dot(across, t) * 5.0, -1.0, 1.0);\n'), `${form}: its width's sense`);
    assert.ok(out.includes('let x = clamp(weedPieceGroundTop(c, trim, size) / c.slab - 1.0, 0.0, 1.0);\n  return x * x;'), `${form}: how much it stands, eased in`);
    assert.ok(out.includes('  return (c.seam.y - y) * c.tiltK;\n'), `${form}: its top, its real height`);
    assert.ok(out.includes(' * l.y) - c.seam;\n  let t = c.tip;\n  let u = t.x * d.x + t.y * d.y;\n  let v = t.y * d.x - t.x * d.y;\n  let h = v * t.x;\n'), `${form}: its tip, across and up`);
    assert.ok(out.includes('  let lean = t.y * t.y * t.y * t.y;\n  let cw = lean * t.x + (1.0 - lean) * sign(t.x);\n  let wide = stand * u * cw;\n  let slab = c.slab * (1.0 - stand * abs(t.x));\n'), `${form}: lean, its width from the seam's; the slab`);
    assert.ok(out.includes('  return vec4<f32>(c.seam.x + lean * v * t.y + u * cw - wide, c.seam.y + max(-h, 0.0) - (1.0 - c.tiltK) * max(h, 0.0) + lean * u * t.y, max(slab, c.tiltK * h), wide * fw + (q.x - 0.5) * spread);\n'), `${form}: the floor point`);
    assert.ok(out.includes('  let least = select(0.75 * stand * (1.0 - l8) * abs(du), 0.0, c.tilted);\n  let spread = select(1.0, -1.0, span < 0.0) * max(least - abs(span), 0.0);\n'), `${form}: the least across extent, the spread`);
    assert.ok(!out.includes('.low') && !out.includes('weedQuad') && !out.includes('GroundQuad'), `${form}: no low cut, no corner cut`);
  }
  assert.ok(sunWgsl.includes('  out.vLocal = aQuad;\n'), 'the sun, WGSL: the whole layer sampled');
  assert.ok(lampWgsl.includes('if (weedCast.on && weedCast.grounded && uniforms.uTileWorld.z < 0.5) {'), 'the lamps, WGSL: the floor\'s half');
  assert.ok(colour[1].includes('wp.layers = wpLayers.y & 16383u;\n  if (j >= wp.layers) { return wp; }'), 'the colour WGSL\'s count');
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
  // GLSL: the root kept, the layer flagged, the foot terms set once the root's turn has composed the layer's.
  assert.ok(gbufGlsl.includes('  if (!weedPieceRead(s0, s1, j)) return;\n  weedRootXY = aInstXY;\n  weedPieceRow = true;\n'), 'the root\'s place, before the layer moves it');
  assert.ok(gbufGlsl.includes('  weedPieceRow = false;\n  weedPieceLayerIndex = 0u;\n  weedPieceLayerCount = 0u;\n  if ((weedS1.x & 0x80000000u) != 0u) weedPieceLayer('), 'a sprite row is no layer, layer 0 of 0 (N-656)');
  assert.ok(gbufGlsl.includes('weedPieceGrounded = wpGround != 0u;'), 'the G-buffer form reads the step\'s ground');
  assert.ok(gbufGlsl.includes('  weedFootTip = !weedPieceGrounded ? vec2(1.0, 0.0) : weedPieceTilted ? wpR : aInstRotCS;\n  weedFootK = weedPieceTiltK;\n'),
    'standing: straight up; a turned pose along the layer\'s turn; a tilted step along the root\'s, times its cosine');
  assert.ok(gbufGlsl.includes('  vec2 d = world - weedRootXY - weedFootSeam;\n  vec2 t = weedFootTip;\n  return world.y + weedFootK * (t.y * d.x - t.x * d.y) * t.x;\n'),
    'the foot: the point\'s y plus its height (PIECE_GROUND_GLSL\'s h)');
  assert.ok(gbufGlsl.includes('\n  if (weedPieceRow) vFootY = weedPieceFootY(world);\n'), 'a layer\'s vFootY, after a sprite\'s');
  // WGSL alike.
  assert.ok(gbufWgsl.includes('  let weedRow = u32(aInstSlot + 0.5) * 3u;\n  // N-533: the root\'s place (a layer\'s character\'s feet), before a layer moves aInstXY; and whether it is a layer.\n' +
    '  let weedRootXY = aInstXY;\n  var weedPieceRow = false;\n' +
    '  // N-656: which of its root\'s layers, of how many (PIECE_PAINTER_WGSL); 0 and 0 for any other row.\n' +
    '  var weedPieceLayerIndex = 0u;\n  var weedPieceLayerCount = 0u;\n  var weedFootSeam = vec2<f32>(0.0);\n'), 'WGSL: the root\'s place, the foot terms');
  assert.ok(gbufWgsl.includes('    weedPieceRow = true;\n    weedPieceLayerIndex = aInstRow >> 24u;\n    weedPieceLayerCount = weedPiece.layers;\n    weedFootSeam = weedPiece.footSeam;\n    weedFootTip = weedPiece.footTip;\n    weedFootK = weedPiece.footK;\n'), 'WGSL: a layer\'s terms');
  assert.ok(gbufWgsl.includes('  wp.footTip = select(vec2<f32>(1.0, 0.0), select(wp.rot, rot, t.tilted), t.grounded);\n  wp.footK = t.tiltK;\n'), 'WGSL: the tip and the cosine');
  assert.ok(gbufWgsl.includes('\n  if (weedPieceRow) { out.vFootY = weedPieceFootY(world, weedRootXY, weedFootSeam, weedFootTip, weedFootK); }\n'), 'WGSL: a layer\'s vFootY');
  for (const [form, out] of Object.entries({ gbufGlsl, gbufWgsl })) assert.ok(!out.includes('weed:pieceFoot'), `${form}: the mark taken`);
  // The colour forms: no foot, no ground (the root kept for pixel depth only).
  for (const [form, out] of Object.entries({ colourGlsl, colourWgsl })) {
    assert.ok(!out.includes('weedPieceFootY') && !out.includes('weedFoot'), `${form}: no foot`);
    assert.ok(!out.includes('weedPieceGrounded') && !out.includes('grounded'), `${form}: no ground`);
  }
  assert.ok(faceMapVertex(shipped, { gbuf: true }).includes('  // weed:pieceFoot\n'), 'the face map leaves its mark for the piece forms');
  assert.ok(spriteIndexedVertex(faceMapVertex(shipped, { gbuf: true })).includes('  // weed:pieceFoot\n'), 'an indexed form not by row keeps it, a comment');
});

// N-534: with pixel depth a piece root's layer stands on the root (the painter's line, adobeRootSortLine.test.js), not on its
// own pivot: in the G-buffer's programs (their depth before the pieces) and the colour ones (the pieces before the depth).
test('a by-row program with pixel depth stands a piece root\'s layers\' depth on the character\'s feet', () => {
  const glslFoot = '  float depthFootY = weedPieceRow ? weedRootXY.y : aInstXY.y;\n';
  const wgslFoot = '  var depthFootY = select(aInstXY.y, weedRootXY.y, weedPieceRow);\n';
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
  for (const [form, out] of Object.entries(forms)) {
    const foot = form.endsWith('Wgsl') ? wgslFoot : glslFoot;
    assert.equal(out.split(foot).length, 2, `${form}: the layer's depth on the root, once`);
    assert.ok(!out.includes('depthFootY = aInstXY.y;'), `${form}: no pivot of its own left`);
  }
  // Not by row (no pieces): the instance's own y, as before.
  assert.ok(pixelDepthVertex(spriteIndexedVertex(shipped)).includes('  float depthFootY = aInstXY.y;\n'), 'not by row: its own y');
  assert.ok(pixelDepthVertex(shipped).includes('  float depthFootY = aInstXY.y;\n'), 'a full row: its own y');
});

// N-656: all of a root's layers stand on its foot, so the painter step (an instance's low 7 bits) alone orders them. A
// root whose layers crossed a multiple of 128 drew the later ones behind (long hair behind the torso, by turns as the
// batch moved). The programs' step, evaluated here from their own text: a layer's is its root's, clamped so the last
// fits, plus its index; any other row's (index and count 0) is its own.
test('a piece root\'s layers keep their order across a multiple of 128; any other row keeps its own step', () => {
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
      .replace(/weedPieceLayerIndex/g, 'j').replace(/weedPieceLayerCount/g, 'n')
      .replace(/(\d+)u\b/g, '$1').replace(/\bmin\(/g, 'Math.min(');
    const step = new Function('id', 'j', 'n', `return ${js};`);
    for (let id = 0; id < 400; id++) assert.equal(step(id, 0, 0), id & 127, `${form}: a row not a piece, ${id}`);
    for (const n of [1, 2, 4, 6, 9, 16]) {
      for (let root = 0; root < 300; root++) {
        for (let j = 1; j < n; j++) {
          assert.ok(step(root + j, j, n) > step(root + j - 1, j - 1, n), `${form}: ${n} layers from ${root}, layer ${j}`);
        }
        assert.ok(step(root + n - 1, n - 1, n) <= 127, `${form}: ${n} layers from ${root}, the last fits`);
      }
    }
  }
});

// N-487 (R-2263): a piece root's caster rows take its caster's record as a sprite's do: its code (the kinds, a kind none
// collapsing its layers in the maps' early outs; its opacity) and its base, not a frame of its own (a character of layers
// has none). The base stands the layers' card on its edge towards the light, a grounded layer's by how much it stands.
test('a piece root\'s caster rows take its record\'s code and base, not a frame of its own', () => {
  const sun = sunMapVertex(spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true }));
  const lamp = lampMapVertex(spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true, light: true }));
  const sunWgsl = sunMapWgsl(spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true }));
  const lampWgsl = lampMapWgsl(spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true, light: true }));
  for (const [form, out] of Object.entries({ sun, lamp })) {
    assert.ok(out.includes('\n  uvec4 weedW = texelFetch(uCasterWays, ivec2(weedRow & 1023, weedRow >> 10), 0);\n  if ((weedW.x & 0x80000000u) != 0u) {\n'),
      `${form}: every row's record, a piece root's too`);
    assert.ok(out.includes('    if ((weedW.y & 1048575u) != 0u && (weedS1.x & 0x80000000u) == 0u) {\n      weedOwn = true;\n'), `${form}: no frame of its own for a root`);
    assert.ok(!out.includes('  if ((weedS1.x & 0x80000000u) == 0u) {\n    uvec4 weedW'), `${form}: no root left out`);
    assert.ok(out.includes('float weedPieceBaseShare() {\n  float s = weedPieceTilted ? 1.0 - weedPieceTiltK * weedPieceTiltK : weedPieceTip.y * weedPieceTip.y;\n  return 1.0 - s * s;\n}'), `${form}: the base's share, 1 - lean (1 - sin^4 of a tilt)`);
  }
  assert.ok(sun.includes('      wpLand += toSun * (castBaseRadius * weedPieceBaseShare());\n'), 'the sun: a grounded layer on its base\'s edge');
  assert.ok(sun.includes('      vec2 wpFoot = vec2(aInstXY.x, (aInstXY.y - min(wpH, wpF)) * uGroundInvScaleY) + toSun * castBaseRadius;\n'), 'the sun: a layer on its base\'s edge');
  assert.ok(lamp.includes('    wpFloor += wpDir * (castBaseRadius * weedPieceBaseShare());\n'), 'the lamps: a grounded layer on its base\'s edge');
  assert.ok(lamp.includes('    foot += dir * (weedPieceGrounded ? castBaseRadius * weedPieceBaseShare() : castBaseRadius);\n'), 'the lamps\' card');
  for (const [form, out] of Object.entries({ sunWgsl, lampWgsl })) {
    assert.ok(out.includes('\n  let weedW = uCasterWays[u32(aInstSlot + 0.5)];\n  if ((weedW.x & 0x80000000u) != 0u) {\n'), `${form}: every row's record`);
    assert.ok(out.includes('    if ((weedW.y & 1048575u) != 0u && (weedS1.x & 0x80000000u) == 0u) {\n      weedOwn = true;\n'), `${form}: no frame of its own for a root`);
    assert.ok(out.includes('fn weedPieceBaseShare(c: WeedCast) -> f32 {\n  let s = select(c.tip.y * c.tip.y, 1.0 - c.tiltK * c.tiltK, c.tilted);\n  return 1.0 - s * s;\n}'), `${form}: the base's share`);
  }
  assert.ok(sunWgsl.includes('        sunZ * uniforms.uSunK.xy + toSun * (castBaseRadius * weedPieceBaseShare(weedCast));\n'), 'the sun, WGSL: grounded');
  assert.ok(sunWgsl.includes('      let wpFoot = vec2<f32>(aInstXY.x, (aInstXY.y - min(wpH, wpF)) * uniforms.uGroundInvScaleY) + toSun * castBaseRadius;\n'), 'the sun, WGSL');
  assert.ok(lampWgsl.includes('      wpDir * (castBaseRadius * weedPieceBaseShare(weedCast));\n'), 'the lamps, WGSL: grounded');
  assert.ok(lampWgsl.includes('    foot += dir * select(castBaseRadius, castBaseRadius * weedPieceBaseShare(weedCast), weedCast.grounded);\n'), 'the lamps\' card, WGSL');
});

// setSprite({ view }) and a `.lpc` frame's shadow.view (tests/node/lpcShadowView.test.js holds weedCastClip's JS twin): the
// keyed casters' maps cast the clip drawn for a caster whose view for that light is fromCamera, and for one whose view is
// auto while the step drawn says so (its count word's PIECE_STEP_VIEW_FROM_CAMERA, at the root's clock); fromLight, the
// direction that faces the light.
test('the casters\' clip takes the view: fromCamera, or auto on a step marked fromCamera, casts the clip drawn', () => {
  const glsl = [false, true].map((light) => spriteIndexedVertex(shippedShadow, { shadow: true, casterRows: true, light }));
  const wgsl = [false, true].map((light) => spriteIndexedWgsl(shippedShadowWgsl, { shadow: true, casterRows: true, light }));
  for (const out of glsl) {
    const at = out.indexOf('uint weedCastClip(uint clip, vec2 ray, bool mirrored, uint view, uvec4 s1) {\n  if (view == 2u) return clip;\n');
    assert.ok(at >= 0, 'fromCamera: the clip drawn');
    assert.ok(out.indexOf('  if (view == 0u && (weedPieceStep(s1, clip).y & 16384u) != 0u) return clip;\n', at) > at, 'auto: a marked step');
    assert.ok(out.includes('weedCastClip((s1.z >> 16u) & 0x7fffu, ray, uintBitsToFloat(s0.x) < 0.0, view, s1)'), 'the root\'s clock');
  }
  for (const out of wgsl) {
    const at = out.indexOf('fn weedCastClip(clip: u32, ray: vec2<f32>, mirrored: bool, view: u32, s1: vec4<u32>) -> u32 {\n  if (view == 2u) { return clip; }\n');
    assert.ok(at >= 0, 'WGSL fromCamera: the clip drawn');
    assert.ok(out.indexOf('  if (view == 0u && (weedPieceStep(s1, clip).y & 16384u) != 0u) { return clip; }\n', at) > at, 'WGSL auto: a marked step');
  }
  // The view from the caster's record, the sun's two low bits and the lamps' two above, auto with a frame of its own.
  assert.ok(glsl[0].includes('-uSunK.xy, ((weedW.x & 0x80000000u) != 0u && (weedW.y & 1048575u) == 0u ? (weedW.z >> 0u) & 3u : 0u));'));
  assert.ok(glsl[1].includes(', ((weedW.x & 0x80000000u) != 0u && (weedW.y & 1048575u) == 0u ? (weedW.z >> 2u) & 3u : 0u));'));
});
