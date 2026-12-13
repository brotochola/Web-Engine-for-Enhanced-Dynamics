// DX-SHADOW3D (the sun's map) on real code: the sun's terms, where a caster's picture point lands, the map's vertex
// shader made from the layer shadows' one, and the light pass's blocks for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SUN_MAP_ZMAX, sunMapColumnGrid, sunMapColumnIndex, sunMapMargins, sunMapTerms, sunMapVertex } from '../../src/render/sunShadowMap.js';
import { CASTER_WAY_SET, GPU_KEYED_STAMP_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { PixiShadowMaps } from '../../src/render/pixi/shadowMaps.js';
import { Buffer, BufferUsage, State } from '../../src/vendor/pixi.min.js';
import { sunMapLanding } from '../reference/lightMapsJs.mjs';
import { shaderWithFlag } from '../../src/render/faceMap.js';
import { HEIGHT_PER_ROW_CODES, HEIGHT_PER_ROW_STEPS } from '../../src/render/frameBase.js';
import { LIGHTING_DEFAULTS } from '../../src/util/configDefaults.js';
import { unknownConfigKeys } from '../../src/util/configKeys.js';
import { readEngineShader } from './engineShaderSources.mjs';

const shader = (name) => readEngineShader(name);
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('the sun\'s terms: a px of height shifts its landing away from the sun, and cards run across it', () => {
  // The sun to the south-east at 45°: (cos45·(1, 1)/√2, sin45).
  const s = Math.SQRT1_2;
  const t = sunMapTerms([s * s, s * s, s], new Float32Array(4));
  close(t[0], s, 1e-6);
  close(t[1], s, 1e-6);
  close(t[2] * t[0] + t[3] * t[1], 0, 1e-6);
  const noon = sunMapTerms([0, 0, 1], new Float32Array(4));
  assert.deepEqual(Array.from(noon), [0, 0, 1, 0], 'straight above: no shift');
  const low = sunMapTerms([1, 0, 0], new Float32Array(4));
  assert.ok(Number.isFinite(low[0]) && low[0] > 10, 'a sun on the horizon is clamped, not infinite');
});

test('a card\'s columns are never mirrored: the picture\'s right stays on the screen\'s right', () => {
  // From the south (behind the camera): the sun sees what the camera sees, the picture's right is the screen's.
  const south = sunMapTerms([0, 1, 1], new Float32Array(6));
  close(south[2], 1);
  close(south[3], 0);
  // From the north (behind the character): still the screen's right, where the sun's own right is the screen's left.
  const north = sunMapTerms([0, -1, 1], new Float32Array(6));
  close(north[2], 1);
  close(north[3], 0);
  close(north[4], -1, 1e-9);
  close(north[5], 0);
  // Due east (the perpendicular's x is 0): (y, -x) / h as it is, the north (y down).
  const east = sunMapTerms([1, 0, 1], new Float32Array(6));
  close(east[2], 0);
  close(east[3], -1);
});

test('the owner\'s convention (2026-12-06): a sun behind the caster turns its card without mirroring it; a render keeps the sun\'s right', () => {
  // The perpendicular the cards took before: to the right of someone at the sun looking at the caster.
  const sunRight = (x, y) => {
    const h = Math.sqrt(x * x + y * y);
    return [y / h, -x / h];
  };
  for (let deg = 0; deg < 360; deg += 7.5) {
    const a = (deg * Math.PI) / 180;
    // The sun's direction on the floor at 40 degrees up (y towards the camera: sin < 0 is behind the caster, the north).
    const x = Math.cos(a) * Math.cos(0.7);
    const y = Math.sin(a) * Math.cos(0.7);
    const t = sunMapTerms([x, y, Math.sin(0.7)], new Float32Array(6));
    const what = `sun at ${deg} degrees`;
    assert.ok(t[2] >= 0, `${what}: the columns' x is never negative (${t[2]})`);
    close(t[2] * x + t[3] * y, 0, 1e-6);
    close(Math.sqrt(t[2] * t[2] + t[3] * t[3]), 1, 1e-6);
    const old = sunRight(x, y);
    // The render's direction (out[4], out[5]) is the old one, bit for bit in the float32 the uniform carries.
    assert.equal(t[4], Math.fround(old[0]), `${what}: a render keeps the sun's right (x)`);
    assert.equal(t[5], Math.fround(old[1]), `${what}: a render keeps the sun's right (y)`);
    if (old[0] >= 0) {
      // In front of the caster (or due east or west): the same as before.
      assert.equal(t[2], t[4], `${what}: in front, as before (x)`);
      assert.equal(t[3], t[5], `${what}: in front, as before (y)`);
    } else {
      // Behind it: the opposite sense, the same line.
      assert.equal(t[2], -t[4], `${what}: behind, turned, not mirrored (x)`);
      assert.equal(t[3], -t[5], `${what}: behind, turned, not mirrored (y)`);
    }
  }
  // Four entries: the cards' direction alone, the rest of `out` untouched.
  const four = sunMapTerms([0.3, -0.8, 0.5], new Float32Array(4));
  assert.equal(four.length, 4);
  assert.ok(four[2] > 0);
});

test('the sun\'s shift stops at the longest shadow it is given (Sun.shadowMaxLengthRatio)', () => {
  const low = sunMapTerms([1, 0, 0.1], new Float32Array(4), 3);
  close(low[0], 3, 1e-6);
  close(low[1], 0, 1e-6);
  const high = sunMapTerms([1, 0, 1], new Float32Array(4), 3);
  close(high[0], 1, 1e-6, 'a shadow shorter than the cap keeps its length');
});

test('the layer shadows\' sun card stands on the lowest opaque row at anchorY 1, else on its anchor, heights from the lowest row', () => {
  const src = shader('instancedSpriteShadow.vert.glsl');
  // The trim's bottom (the lowest opaque row): at anchorY 1 heights count up from it, and the foot is where it is drawn.
  assert.match(src, /float bottom = aInstTrim\.y \+ aInstTrim\.w;/);
  // N-530: any other anchorY (not a render's frame, not a fixed card) stands it on the anchor's row; the picture stays whole.
  assert.match(src, /bool atAnchor = abs\(aInstAnchor\.y - 1\.0\) >= 1e-3 && aInstBase\.x >= 0\.0 && !castFixed;\n    float footRow = atAnchor \? aInstAnchor\.y \* aInstSize\.y : bottom;\n/);
  assert.match(src, /\n  vLocal = aQuad;\n/);
  assert.doesNotMatch(src, /cardQuad/);
  // A row above the lowest is height, a picture of one view standing upright (N-297: a render's rows are part depth).
  // N-530: counted from the lowest row on the anchor too: a post's pedestal, drawn below its anchor, casts its width.
  assert.match(src, /float rows = \(bottom - content\.y\) \* abs\(aInstScale\.y\);/);
  assert.match(src, /float rowDepth = 0\.0;\n    float rowHeight = height \/ uSunK\.w;/);
  assert.match(src, /float sunZ = rows \* rowHeight;/);
  // N-531: setSprite({ anchorX, anchorY }) without a frame (aInstShadow.yz) moves the foot, and the column over it with it.
  assert.match(src, /vec2 footOff = aInstShadow\.yz \* aInstSize \* aInstScale;\n    float footCol = anchor\.x \* aInstSize\.x;\n/);
  assert.match(src, /vec2 foot = vec2\(aInstXY\.x \+ footOff\.x, \(aInstXY\.y \+ \(footRow - aInstAnchor\.y \* aInstSize\.y\) \* aInstScale\.y \+ footOff\.y\) \* uGroundInvScaleY\);/);
  // A measured base: on the anchor its centre is there (the radius still to the edge towards the sun), else north of the row.
  assert.match(src, /footCol = atAnchor \? footCol : aInstBase\.x - 1\.0 \+ aInstShadow\.y \* aInstSize\.x;\n      foot\.x = aInstXY\.x \+ \(footCol - aInstAnchor\.x \* aInstSize\.x\) \* aInstScale\.x;\n      if \(!atAnchor\) foot\.y -= ry;/);
  // Its columns run along sunPerp: the sun's perpendicular, or a fixed card's axis (DX-CASTER).
  assert.match(src, /vec2 sunPerp = uSunPerp\.xy;/);
  assert.match(src, /vec2 land = foot \+ \(content\.x - footCol\) \* aInstScale\.x \* sunPerp - toView \* \(rows \* rowDepth\) - sunZ \* uSunK\.xy;/);
  // A base in the texture table's spare floats moves the foot: an ellipse's edge, or a render's lowest contact.
  assert.match(src, /aInstBase = t2\.zw;/);
  assert.match(src, /foot \+= toSun \* sqrt\(rx \* rx \* toSun\.x \* toSun\.x \+ ry \* ry \* toSun\.y \* toSun\.y\);/);
  assert.match(src, /foot = vec2\(aInstXY\.x, aInstXY\.y \* uGroundInvScaleY\) \+ toView \* reach;/);
  // N-297: a render's card leans back by its frame's height per row (the base's first float's fraction, frameBase.js
  // HEIGHT_PER_ROW_CODES and _STEPS) and turns by its frame's turn from the sun (its row's frame word's code: B3,
  // spriteIndexed.js weedTurnCode).
  assert.match(src, /float contactRow = floor\(packed\) \+ 0\.5;/);
  assert.match(src, new RegExp(`float perRowCode = floor\\(fract\\(packed\\) \\* ${HEIGHT_PER_ROW_CODES}\\.0 \\+ 0\\.5\\);`));
  assert.match(src, new RegExp(`float heightShare = clamp\\(\\(perRowCode - 1\\.0\\) / ${HEIGHT_PER_ROW_STEPS}\\.0 \\* uSunK\\.w, 0\\.0, 1\\.0\\);`));
  assert.match(src, /rowDepth = \(1\.0 - heightShare\) \* artInvScaleY;\n        rowHeight = heightShare \* height \/ uSunK\.w;/);
  assert.match(src, /float turnCode = weedTurnCode;/);
  // A render's frame is the view from the sun: its columns take the sun's right (uSunPerp.zw, sunMapTerms out[4..5]).
  assert.match(src, /\} else if \(aInstBase\.x < 0\.0\) \{\n(?: *\/\/[^\n]*\n)*      sunPerp = uSunPerp\.zw;\n/);
  // The old skewed sprite (stretched by shadowLengthRatio, turned on the screen) is gone from the sun's branch.
  assert.doesNotMatch(src, /uSun\.z/);
  const wgsl = shader('instancedSpriteShadow.wgsl');
  assert.match(wgsl, /let atAnchor = abs\(aInstAnchor\.y - 1\.0\) >= 1e-3 && aInstBase\.x >= 0\.0 && !castFixed;\n    let footRow = select\(bottom, aInstAnchor\.y \* aInstSize\.y, atAnchor\);\n/);
  assert.match(wgsl, /var rows = \(bottom - content\.y\) \* abs\(aInstScale\.y\);/);
  assert.match(wgsl, /\n  out\.vLocal = aQuad;\n/);
  assert.match(wgsl, /var sunZ = rows \* rowHeight;/);
  assert.match(wgsl, new RegExp(`let perRowCode = floor\\(fract\\(packed\\) \\* ${HEIGHT_PER_ROW_CODES}\\.0 \\+ 0\\.5\\);`));
  assert.match(wgsl, new RegExp(`let heightShare = clamp\\(\\(perRowCode - 1\\.0\\) / ${HEIGHT_PER_ROW_STEPS}\\.0 \\* uniforms\\.uSunK\\.w, 0\\.0, 1\\.0\\);`));
  assert.match(wgsl, /let turnCode = weedTurnCode;/);
  assert.match(wgsl, /\} else if \(aInstBase\.x < 0\.0\) \{\n(?: *\/\/[^\n]*\n)*      sunPerp = uniforms\.uSunPerp\.zw;\n/);
  assert.match(wgsl, /let land = foot \+ \(content\.x - footCol\) \* aInstScale\.x \* sunPerp - toView \* \(rows \* rowDepth\) - sunZ \* uniforms\.uSunK\.xy;/);
  assert.match(wgsl, /uSunK: vec4<f32>,\n  uSunPerp: vec4<f32>,\n\}/);
  assert.doesNotMatch(wgsl, /uSun\.z/);
});

test('a picture point lands its height times the terms away, on the floor drawn at groundScaleY', () => {
  const terms = sunMapTerms([0, 1, 1], new Float32Array(4)); // from the south, at 45°: ky = 1
  const foot = sunMapLanding({ footX: 100, footY: 50, localX: 0, localY: 0, heightScaleY: 0.5 }, terms, 0.5);
  assert.deepEqual(foot, { x: 100, y: 50, z: 0 });
  const top = sunMapLanding({ footX: 100, footY: 50, localX: 0, localY: -10, heightScaleY: 0.5 }, terms, 0.5);
  assert.equal(top.z, 20, '10 screen px up is 20 px of height when a px of height rises 0.5');
  close(top.y, 50 - 20 * 0.5, 1e-9);
  const side = sunMapLanding({ footX: 100, footY: 50, localX: 6, localY: 0, heightScaleY: 0.5 }, terms, 0.5);
  close(side.x, 106, 1e-9);
});

test('the map\'s vertex shader is the layer shadows\' with the same sun card, its height passed on', () => {
  const src = sunMapVertex(shader('instancedSpriteShadow.vert.glsl'));
  assert.match(src, /uniform vec4 uSunK;/);
  assert.match(src, /out float vSunZ;/);
  // Its columns run along sunPerp: the sun's perpendicular, or a fixed card's axis (DX-CASTER).
  assert.match(src, /vec2 sunPerp = uSunPerp\.xy;/);
  assert.match(src, /vec2 land = foot \+ \(content\.x - footCol\) \* aInstScale\.x \* sunPerp - toView \* \(rows \* rowDepth\) - sunZ \* uSunK\.xy;/);
  assert.match(src, /vSunZ = sunZ;/);
  // DX-CASTER: the caster's opacity rides in vColor.g into the map's texel (its G); DX-GBUF: its entity (the row's tint
  // float), which the map keeps with its highest caster by the depth test.
  assert.match(src, /vColor = vec4\(1\.0, castOpacity, 1\.0, 1\.0\);/);
  assert.match(src, /vSunId = casterEntityId\(aInstTintBits\);/);
  assert.equal(src.match(/void main\(\)/g).length, 1);
  assert.equal(src.match(/uniform vec4 uSunK;/g).length, 1, 'declared once');
  assert.throws(() => sunMapVertex('void main() {}'), /sun shadow map/);
});

test('the map\'s height span is one number in the module, the map\'s shader and the light pass', () => {
  const span = `${SUN_MAP_ZMAX}.0`;
  assert.ok(shader('sunShadowMap.frag.glsl').includes(`/ ${span}`));
  const light = shaderWithFlag(shader('lightingBasic.frag.glsl'), 'SUNMAP', true);
  assert.ok(light.includes(`* ${span}`));
});

test('the light pass keeps its old sun term without the map and takes the map\'s with it', () => {
  const src = shader('lightingBasic.frag.glsl');
  const off = shaderWithFlag(shaderWithFlag(src, 'SUNMAP', false), '!SUNMAP', true);
  const on = shaderWithFlag(shaderWithFlag(src, 'SUNMAP', true), '!SUNMAP', false);
  assert.doesNotMatch(off, /sunVisibility|uSunMap/);
  assert.match(off, /totalLight \+= sunColor \* uSunIntensity;/);
  assert.match(on, /totalLight \+= sunColor \* uSunIntensity \* sunVisibility\(vec3\(fragWorld, 0\.0\), 0\.0\);/);
  assert.doesNotMatch(on, /totalLight \+= sunColor \* uSunIntensity;/);
});

// N-317: the map holds the screen alone. A roof near the screen's bottom lands its sun ray below the map; read there, the
// texture's clamp gave it the edge row's shade, stretched up the roof in vertical bands as the camera moved.
test('a sun ray that lands past the map\'s edge reads nothing there: lit, in both languages, before any tap', async () => {
  const { lightingSource } = await import('../../src/render/faceMap.js');
  for (const [name, check, tap] of [
    ['lightingBasic.frag.glsl', 'if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;', 'lit += sunTap('],
    ['lightingBasic.wgsl', 'if (any(uv < vec2<f32>(0.0)) || any(uv > vec2<f32>(1.0))) { return 1.0; }', 'lit += sunMapLit('],
  ]) {
    const on = lightingSource(shader(name), { faces: true, sunMap: true, ids: true });
    const body = on.slice(on.search(/(float|fn) sunVisibility\(/));
    const at = body.indexOf(check);
    assert.ok(at > 0, `${name}: the bounds check`);
    assert.ok(at < body.indexOf(tap), `${name}: before the taps`);
    assert.ok(body.indexOf('weedWorldToNorm(') < at, `${name}: on the ray's landing point`);
  }
});

test('E-531: the shadow maps are the one way: lighting.sunShadows and lampShadows are no keys', () => {
  assert.equal('sunShadows' in LIGHTING_DEFAULTS, false);
  assert.equal('lampShadows' in LIGHTING_DEFAULTS, false);
  assert.deepEqual(unknownConfigKeys({ lighting: { sunShadows: 'map', lampShadows: 'map' } }).map((k) => k.path), ['lighting.sunShadows', 'lighting.lampShadows']);
});

test('lighting.selfShadow: the light pass steps towards the sun over the face map, only with faces', async () => {
  const { lightingSource } = await import('../../src/render/faceMap.js');
  const src = shader('lightingBasic.frag.glsl');
  const steps = lightingSource(src, { faces: true, sunMap: false, selfShadow: true });
  assert.match(steps, /selfShadow\(p, selfId\)/);
  assert.match(steps, /sunDirect \*= mix\(1\.0, selfSun, smoothstep\(0\.05, 0\.3, sunDirect\)\)/);
  assert.doesNotMatch(lightingSource(src, { faces: true, sunMap: false, selfShadow: false }), /selfShadow|uSelfShadow/);
  assert.doesNotMatch(lightingSource(src, { faces: false, sunMap: false, selfShadow: true }), /selfShadow|uSelfShadow|#if/);
  assert.equal(LIGHTING_DEFAULTS.selfShadow, false);
});

test('a caster with a height map casts columns: each cell where it is in 3D, the column under it to the floor', async () => {
  const { SUN_MAP_COLUMNS, sunMapColumnGrid, sunMapColumnIndex, sunMapColumnsVertex } = await import('../../src/render/sunShadowMap.js');
  const grid = sunMapColumnGrid(2);
  assert.equal(grid.length, 2 * 2 * 4 * 4);
  assert.deepEqual(Array.from(grid.subarray(0, 16)), [0.25, 0.25, 0, -1, 0.25, 0.25, 1, -1, 0.25, 0.25, 1, 1, 0.25, 0.25, 0, 1]);
  // E-376: four corners a cell, two triangles by index (the same two the six vertices drew: 0 1 2 and 0 2 3).
  assert.deepEqual(Array.from(sunMapColumnIndex(2).subarray(0, 12)), [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
  assert.equal(sunMapColumnIndex(SUN_MAP_COLUMNS).length, SUN_MAP_COLUMNS * SUN_MAP_COLUMNS * 6);
  assert.equal(Math.max(...sunMapColumnIndex(SUN_MAP_COLUMNS)), SUN_MAP_COLUMNS * SUN_MAP_COLUMNS * 4 - 1);
  const src = sunMapColumnsVertex(shader('instancedSpriteShadow.vert.glsl'));
  assert.match(src, /in vec4 aCell;/);
  // E-379: this instance's block of the frame (a large render draws as k x k instances of the grid).
  assert.match(src, /in vec4 aBlock;/);
  assert.match(src, /aQuad = \(aBlock\.xy \+ aCell\.xy\) \/ blocks;/);
  // The floor point under a cell is its screen place moved down by its height (the faces' formula), then the strip runs
  // from there (height 0) to where its ray lands (height z).
  assert.match(src, /vec2 base = vec2\(pix\.x, \(pix\.y \+ uSunK\.w \* z\) \* uGroundInvScaleY\);/);
  // A column's height runs from the caster's z (DX-WORLD3D 1c, aInstShadow.w: 0 on the floor) to that plus the cell's at its
  // top; a cell swept north to its footprint keeps its top (zA).
  assert.match(src, /vSunZ = mix\(zA, z, aCell\.z\);/);
  assert.match(src, /vec2 a = base - aInstShadow\.w \* uSunK\.xy;\n  z \+= aInstShadow\.w;\n  vec2 b = base - z \* uSunK\.xy;\n  float zA = aInstShadow\.w;/);
  assert.match(src, new RegExp(`/ \\(${SUN_MAP_COLUMNS}\\.0 \\* blocks\\);`));
  // With a footprint row (the base's second float, + 1): the cell swept north at its height to the footprint's edge.
  assert.match(src, /float footprintNorth\(int slot, float x\)/);
  assert.match(src, /if \(aInstBase\.y >= 1\.0\) \{/);
  // A render (its base has a contact) casts columns and no card, unless its sheet casts its card for the sun (a negative
  // second float); a picture of one view, maps or not, its card.
  // DX-CASTER: a caster's own kind first (2 its solid), else its sheet's (a render's contact, no card flag).
  assert.match(src, /bool solid = sunKind == 2 \|\| \(sunKind == 0 && aInstBase\.x < 0\.0 && aInstBase\.y >= 0\.0\);/);
  // A cell without a map (twinTexel.js twinPresent) casts no column.
  assert.match(src, /if \(!solid \|\| !twinPresent\(m\)/);
  assert.ok(
    sunMapVertex(shader('instancedSpriteShadow.vert.glsl')).includes(
      'if (sunKind >= 3 || sunKind == 2 || (sunKind == 0 && aInstBase.x < 0.0 && aInstBase.y >= 0.0)) {',
    ),
  );
});

test('WebGPU: the map\'s cards\' and columns\' WGSL come from the shadow WGSL as the GLSL ones do', async () => {
  const { SUN_MAP_COLUMNS, sunMapWgsl, sunMapColumnsWgsl } = await import('../../src/render/sunShadowMap.js');
  const { sunShadowGpuProgram } = await import('../../src/render/webgpu/instancedSpriteWgsl.js');
  const { lightingGpuProgram } = await import('../../src/render/webgpu/pixiMeshWgsl.js');
  const wgsl = shader('instancedSpriteShadow.wgsl');
  const map = sunMapWgsl(wgsl);
  assert.match(map, /@location\(6\) vSunZ: f32,/);
  assert.ok(map.includes('    out.vSunZ = sunZ;\n'), 'the card\'s height');
  assert.ok(map.includes('fn mainFragMap(in: VertexOut)'), 'the map\'s fragment');
  assert.ok(
    map.includes('    if (sunKind >= 3 || sunKind == 2 || (sunKind == 0 && aInstBase.x < 0.0 && aInstBase.y >= 0.0)) {'),
    'a render\'s frame skips its card unless it casts one',
  );
  const columns = sunMapColumnsWgsl(wgsl);
  assert.match(columns, /@location\(0\) aCell: vec4<f32>,/);
  assert.match(columns, /@location\(12\) aBlock: vec4<f32>,/);
  assert.ok(columns.includes('  let aQuad = (aBlock.xy + aCell.xy) / blocks;\n'));
  assert.match(columns, /@group\(2\) @binding\(5\) var uMaps: texture_2d<f32>;/);
  assert.ok(columns.includes('  out.vSunZ = mix(zA, z, aCell.z);\n'));
  assert.match(columns, /@group\(2\) @binding\(7\) var uFoot: texture_2d<f32>;/);
  assert.ok(columns.includes('fn footprintNorth(slot: i32, x: f32) -> f32 {'));
  assert.equal(columns.match(/fn mainVert\(/g).length, 1);
  // The columns read the atlas and the twin page in the vertex stage: their layout says so.
  const GpuProgram = { from: (o) => o };
  const p = sunShadowGpuProgram(GpuProgram, columns, 'mainFragMap', 'c', { maps: true });
  assert.equal(p.layout[2].uMaps, 5);
  assert.equal(p.layout[2].uFoot, 7);
  assert.ok(p.gpuLayout[2].some((e) => e.binding === 7));
  assert.ok(p.gpuLayout[2].find((e) => e.binding === 0).visibility === p.gpuLayout[2].find((e) => e.binding === 5).visibility);
  const lit = lightingGpuProgram(GpuProgram, 'x', 'l', true, true);
  assert.deepEqual([lit.layout[2].uFaceMap, lit.layout[2].uSunMap], [4, 5]);
});

test('E-379: a columns pass draws the rows that cast columns for its light, a large render as blocks of the grid', async () => {
  const { COLUMN_CELL_PX, compactKeyedColumnRows } = await import('../../src/render/sunShadowMap.js');
  // Keyed caster rows: x, y, the key (a slot of the statics: its texture and scale), the frame a light sees (0: the
  // sprite's own), the shadow terms; a caster's kinds in its record (casterWays.js).
  const F = 7;
  const L = 12;
  // The texture table: 0 a card (a standing base), 1 a small render (a contact, casts its solid), 2 a barn-sized render,
  // 3 a render that casts its card for the sun (its base's second float negative).
  const lut = new Float32Array(4 * L);
  const frame = (id, w, h, bx, by) => lut.set([w, h, 0, 0, 1, 1, 0, 0, w, h, bx, by], id * L);
  frame(0, 64, 64, 33, 6);
  frame(1, 100, 80, -11, 0);
  frame(2, 442, 442, -40, 0);
  frame(3, 90, 70, -9, -0.5);
  const rows = [];
  const statics = [];
  const ways = [];
  const row = (tex, sunKind, lampKind, scale = 1) => {
    const r = new Float32Array(F);
    r[0] = rows.length; // x, to know it back
    r[2] = rows.length; // the key
    statics.push(tex, scale, scale);
    ways.push(sunKind || lampKind ? (CASTER_WAY_SET | sunKind | (lampKind << 3) | (255 << 7)) >>> 0 : 0, 0, 0, 0);
    rows.push(r);
  };
  row(0, 0, 0); // a person: no columns
  row(1, 0, 0); // a small render: its columns
  row(2, 0, 0); // the barn: 3 x 3 blocks (442 px over 24 cells of 8 px)
  row(1, 1, 0); // a render set to cast its card for the sun: none for the sun
  row(0, 2, 0); // a sprite set to cast its height map: its columns
  row(3, 0, 0); // a render whose sheet casts its card for the sun: none for the sun, its columns for the lamps
  const src = new Float32Array(rows.length * F);
  rows.forEach((r, i) => src.set(r, i * F));
  const slots = new Float32Array(statics);
  const records = new Uint32Array(ways);
  const compact = (light, out, blocks) => compactKeyedColumnRows(src, rows.length, F, slots, lut, L, light, out, blocks, records);
  const out = new Float32Array(64 * F);
  const blocks = new Float32Array(64 * 4);
  const n = compact(0, out, blocks);
  assert.equal(n, 1 + 9 + 1);
  assert.deepEqual([...Array(n).keys()].map((i) => out[i * F]), [1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 4]);
  assert.deepEqual(Array.from(blocks.subarray(0, 4)), [0, 0, 1, 0]);
  assert.deepEqual(Array.from(blocks.subarray(4, 4 * 10)), [0, 0, 3, 0, 1, 0, 3, 0, 2, 0, 3, 0, 0, 1, 3, 0, 1, 1, 3, 0, 2, 1, 3, 0, 0, 2, 3, 0, 1, 2, 3, 0, 2, 2, 3, 0]);
  assert.deepEqual(Array.from(out.subarray(F, 2 * F)), Array.from(rows[2]), 'a block is its row, copied whole');
  assert.ok(Math.ceil(442 / (24 * COLUMN_CELL_PX)) === 3);
  // The lamps: the render that casts its card for the sun casts columns towards a lamp (its kind there is the sheet's).
  const lamps = compact(1, out, blocks);
  assert.deepEqual([...Array(lamps).keys()].map((i) => out[i * F]), [1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 5]);
  // Too little room: what fits is written, the count it needs comes back.
  const small = new Float32Array(4 * F);
  const smallBlocks = new Float32Array(4 * 4);
  assert.equal(compact(0, small, smallBlocks), 11);
  assert.deepEqual([0, 1, 2, 3].map((i) => small[i * F]), [1, 2, 2, 2]);
});

// E-461: the lamps' columns' ceiling half draws only the rows that may stand above their lamp, put first in their order.
test('lamp columns: the rows that may reach above their lamp go first, the ceiling draws only them', async () => {
  const { compactKeyedColumnRows, partitionLampCeilingRows } = await import('../../src/render/sunShadowMap.js');
  const F = GPU_KEYED_STAMP_FLOATS;
  const L = 12;
  // One render (a contact, a height map), 100 x 80 px, its highest point 40 px.
  const lut = new Float32Array(L);
  lut.set([100, 80, 0, 0, 1, 1, 0, 0, 100, 80, -11, 0]);
  const peaks = new Float32Array([40]);
  // Two lamps: tile 0 at 70 px, tile 1 at 30 px; tile 2 casts nothing.
  const tiles = new Float32Array(12);
  tiles.set([0, 0, 70, 200, 0, 0, 30, 200, 0, 0, 0, 0]);
  // Rows: x (to know it back), y, the key, frame 0 (the slot's), height scale, offsets, z; the light vec4 (z: tile + 1).
  const specs = [[0, 1, 0], [1, 1, 0], [0, 2, 0], [0, 1, 80], [1, 0.5, 0], [2, 1, 0]];
  const src = new Float32Array(specs.length * F);
  const statics = new Float32Array(specs.length * 3);
  specs.forEach(([tile, scale, z], i) => {
    src.set([i, 0, i, 0, 1, 0, 0, z], i * F);
    src[i * F + GPU_KEYED_STAMP_FLOATS - 2] = tile + 1;
    statics.set([0, 1, scale], i * 3);
  });
  // Under lamp 0 (70 px) the render at scale 1 (40 px) cannot reach it; at scale 2 (80 px) it can; lifted by 80 it can;
  // under lamp 1 (30 px) 40 px can, 20 px cannot; tile 2 casts nothing.
  const out = new Float32Array(16 * F);
  const blocks = new Float32Array(16 * 4);
  const n = compactKeyedColumnRows(src, specs.length, F, statics, lut, L, 1, out, blocks, null, peaks, tiles);
  assert.equal(n, 6);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => blocks[i * 4 + 3]), [0, 1, 1, 1, 0, 0]);
  const up = partitionLampCeilingRows(out, blocks, n, F, new Float32Array(16 * F), new Float32Array(16 * 4));
  assert.equal(up, 3);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => out[i * F]), [1, 2, 3, 0, 4, 5], 'each part in its own order');
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => blocks[i * 4 + 3]), [1, 1, 1, 0, 0, 0]);
  // Without the frames' heights every row may reach the ceiling, as before.
  const all = compactKeyedColumnRows(src, specs.length, F, statics, lut, L, 1, out, blocks, null, new Float32Array([Infinity]), tiles);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => blocks[i * 4 + 3]).slice(0, all), [1, 1, 1, 1, 1, 0]);
});

// N-317: the map reaches past the screen as far as the tallest point's ray lands from the point as drawn.
test('the sun map margins: below at noon by the tallest point rise, above for long shadows up the screen, aside', () => {
  const out = new Float64Array(4);
  const hs = 0.75;
  const g = 0.7;
  const s = 0.5;
  // Noon: a point lands on its own foot, heightScaleY · z below it as drawn.
  assert.deepEqual([...sunMapMargins([0, 0], 200, hs, g, s, out)], [0, 0, 0, 200 * hs * s]);
  // A sun on the camera's side, high: shadows go up, but less than the point rises: still below, less.
  const high = sunMapMargins([0, 0.5], 200, hs, g, s, out);
  assert.ok(Math.abs(high[3] - 200 * (hs - g * 0.5) * s) < 1e-9 && high[1] === 0);
  // A low sun on the camera's side: the shadow runs up the screen past the point: above.
  const low = sunMapMargins([0, 3], 200, hs, g, s, out);
  assert.ok(low[3] === 0 && Math.abs(low[1] - 200 * (g * 3 - hs) * s) < 1e-9);
  // From the left (kx < 0: the sun's direction points left): the landing runs right.
  const side = sunMapMargins([-1, 0], 100, hs, g, s, out);
  assert.ok(Math.abs(side[2] - 100 * s) < 1e-9 && side[0] === 0);
  // Nothing tall, no margin.
  assert.deepEqual([...sunMapMargins([0.3, -0.4], 0, hs, g, s, out)], [0, 0, 0, 0]);
  assert.ok(SUN_MAP_ZMAX >= 512, 'the tallest height a margin takes is the map cap');
});

// E-565: a columns pass's ring slots hold rows that all change at each use, drawn once (the sun) or twice (the lamps, with
// the ceiling). On WebGL they are STATIC: ANGLE (Direct3D 11) binds only a STATIC buffer directly, and never promoted a
// DYNAMIC slot of 1 024 rows or more, streaming its rows at every draw. WebGPU's buffers take no such hint.
test("a columns pass's ring slots are STATIC buffers on WebGL, plain ones on WebGPU", () => {
  // The keyed stamp rows' layout (the caster batch's keyed geometry).
  const casterLayout = {
    aQuad: { format: 'float32x2', stride: 8, offset: 0 },
    aInstXY: { format: 'float32x2', stride: GPU_KEYED_STAMP_FLOATS * 4, offset: 0 },
    aInstLight: { format: 'float32x4', stride: GPU_KEYED_STAMP_FLOATS * 4, offset: 28 },
  };
  for (const useWebGpu of [false, true]) {
    const maps = new PixiShadowMaps({ _useWebGpu: useWebGpu });
    for (const ceiling of [false, true]) {
      const columns = {
        // The programs stand in: a slot only hands them to its meshes.
        shader: { label: 'columns' },
        ...(ceiling ? { shaderCeil: { label: 'columns-ceiling' } } : {}),
        grid: new Buffer({ data: sunMapColumnGrid(), usage: BufferUsage.VERTEX }),
        index: sunMapColumnIndex(),
        state: new State(),
        blendMode: 'none',
        rows: new Float32Array(64 * GPU_KEYED_STAMP_FLOATS),
        blocks: new Float32Array(64 * 4),
        slots: [],
        ring: 0,
        label: ceiling ? 'lamp-map-columns' : 'sun-map-columns',
        layout: { attributes: casterLayout },
      };
      const slot = maps._columnsSlot(columns, 0);
      for (const buffer of [slot.rowBuffer, slot.blockBuffer]) {
        assert.equal((buffer.descriptor.usage & BufferUsage.STATIC) !== 0, !useWebGpu, `${buffer.label}, WebGPU ${useWebGpu}`);
        assert.ok((buffer.descriptor.usage & BufferUsage.VERTEX) !== 0 && (buffer.descriptor.usage & BufferUsage.COPY_DST) !== 0);
      }
      const attrs = slot.mesh.geometry.attributes;
      assert.equal(attrs.aBlock.buffer, slot.blockBuffer);
      assert.equal(attrs.aInstXY.buffer, slot.rowBuffer);
      assert.equal(attrs.aInstLight.buffer, slot.rowBuffer);
      assert.equal(attrs.aQuad, undefined, 'the grid, not the card quad');
      assert.equal(attrs.aCell.buffer, columns.grid);
      assert.equal(slot.host.children.length, ceiling ? 2 : 1);
      if (ceiling) {
        // E-461: the same slot's buffers, its own instance count (the rows that may reach above their lamp).
        const ceil = slot.host.children[1].geometry;
        assert.equal(ceil, slot.ceilGeometry);
        assert.notEqual(ceil, slot.mesh.geometry);
        for (const name of Object.keys(attrs)) assert.equal(ceil.attributes[name].buffer, attrs[name].buffer, `the ceiling's ${name}`);
      }
      slot.dispose();
    }
  }
});
