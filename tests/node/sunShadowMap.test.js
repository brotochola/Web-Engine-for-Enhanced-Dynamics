// DX-SHADOW3D (the sun's map) on real code: the sun's terms, where a caster's picture point lands, the map's vertex
// shader made from the layer shadows' one, and the light pass's blocks for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SUN_MAP_ZMAX, sunMapColumnGrid, sunMapColumnIndex, sunMapMargins, sunMapTerms, sunMapVertex } from '../../src/render/sunShadowMap.js';
import { CASTER_WAY_SET, GPU_KEYED_STAMP_FLOATS } from '../../src/render/gpuQueueLayout.js';
import { PixiShadowMaps } from '../../src/render/pixi/shadowMaps.js';
import { Buffer, BufferUsage, State } from '../../src/vendor/pixi.min.js';
import { sunMapLanding } from '../reference/lightMapsJs.mjs';
import { lightingSource, shaderWithFlag } from '../../src/render/faceMap.js';
import { HEIGHT_PER_ROW_CODES, HEIGHT_PER_ROW_STEPS, lutBaseFloats } from '../../src/render/frameBase.js';
import { MAPS_HEIGHTS, MAPS_TWIN } from '../../src/render/mapsTable.js';
import { HEIGHT_UNITS } from '../../src/render/spriteMaps.js';
import { LIGHTING_DEFAULTS } from '../../src/util/configDefaults.js';
import { unknownConfigKeys } from '../../src/util/configKeys.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { runWgsl, wgslEntries, wgslEntry, wgslResources, wgslStruct, wgslTexture } from '../helpers/wgslRun.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { MATRICES, frameTable } from '../helpers/spriteRun.mjs';

const shader = (name) => readEngineShader(name);
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

// N-691: the sprite shadow's WGSL (and the sun map's forms of it) run on the CPU (tests/helpers/wgslRun.mjs), so these
// tests hold where a caster's points land and what the map keeps, not the lines that say it. Its numbers are float32:
// compared within a thousandth of a px. The GLSL twins have no run in Node: their interface is held (glslDeclarations),
// their arithmetic by the WGSL's run.
const near = (actual, expected, what, eps = 1e-3) =>
  [].concat(expected).forEach((e, i) => assert.ok(Math.abs([].concat(actual)[i] - e) <= eps, `${what}[${i}]: ${[].concat(actual)} ≈ ${[].concat(expected)}`));

// The sun these runs take: up, to the east and behind the casters (north: its right and the cards' never-mirrored
// direction are opposite), a floor drawn half as tall, a px of height 0.75 px up.
const SUN_TOWARDS = [0.3, -0.6, 0.7];
const HEIGHT_SCALE_Y = 0.75;
const GROUND_SCALE_Y = 0.5;
const TERMS = sunMapTerms(SUN_TOWARDS, new Float32Array(6));
const K_LEN = Math.sqrt(TERMS[0] * TERMS[0] + TERMS[1] * TERMS[1]);
const TO_SUN = [TERMS[0] / K_LEN, TERMS[1] / K_LEN];

/**
 * The shadow programs' uniforms for the sun's pass (pixi/shadowMaps.js sets them so): no lamp, the camera at the origin.
 * uSun.z, the old skewed sprite's length, is not 0: the sun's card must not read it.
 */
const SUN_UNIFORMS = {
  uSun: [0, 0, 3, 1],
  uLight: [0, 0, 0, 0],
  uCam: [0, 0, 1, 0],
  uGroundInvScaleY: 1 / GROUND_SCALE_Y,
  uSunK: [TERMS[0], TERMS[1], 0, HEIGHT_SCALE_Y],
  uSunPerp: Array.from(TERMS.subarray(2, 6)),
};

/**
 * A sprite shadow WGSL as a keyed source leaves it: spriteIndexedWgsl declares weedTurnCode (N-297: the frame's turn from
 * the sun's view, 0 none, 32 no turn, a step 0.75 degrees) before mainVert's first statement.
 */
function keyedTurn(wgsl, turnCode = 0) {
  const body = '  var out: VertexOut;\n';
  assert.equal(wgsl.split(body).length, 2, 'mainVert\'s first statement');
  return wgsl.replace(body, `${body}  let weedTurnCode = ${turnCode.toFixed(1)};\n`);
}

/** The texture table with one frame, textureId 0 (spriteRun.mjs frameTable), as the shadow programs read it. */
const frameLut = ({ size = [64, 64], trim = [0, 0, 64, 64], base = [0, 0] } = {}) => frameTable(size[0], size[1], { trim, base });

/**
 * One caster row's vertex run in a sprite shadow WGSL for the sun: `at` the vertex's own inputs (aQuad, or a column's aCell
 * and aBlock), `row` the instance's (defaults below), `resources` the frame's table and anything more.
 */
function runSunRow(source, at, row = {}, resources = {}) {
  const { xy = [100, 50], scale = [1.5, 1.25], anchor = [0.5, 1], shadow = [1.2, 0, 0, 0], depth = 0, tint = 0, frame = {} } = row;
  return runWgsl(
    source,
    'mainVert',
    { ...at, aInstXY: xy, aInstScale: scale, aInstAnchor: anchor, aInstRotCS: [1, 0], aInstDepth: depth, aInstTintBits: tint, aInstTexId: 0,
      aInstTileInv: [0, 0], aInstTileOff: [0, 0], aInstShadow: shadow, aInstLight: [0, 0, 0, 0] },
    { uTexLut: frameLut(frame), uniforms: SUN_UNIFORMS, ...MATRICES, ...resources },
  ).out;
}

/** A frame trimmed to its opaque part: 64 x 64, its lowest opaque row 54. */
const TRIMMED = { size: [64, 64], trim: [8, 4, 48, 50] };
const BOTTOM = 54;
const QUADS = [[0, 0], [1, 0], [0, 1], [1, 1], [0.25, 0.6]];
const contentOf = (q, trim = TRIMMED.trim) => [trim[0] + q[0] * trim[2], trim[1] + q[1] * trim[3]];

/** A render's base floats (frameBase.js lutBaseFloats). */
const renderBase = (base) => {
  const out = new Float32Array(2);
  lutBaseFloats(base, out, 0);
  return Array.from(out);
};

/**
 * Where a render's card puts a picture point (the view from the sun, N-297), in world px: it stands at its contact, that
 * far from the anchor towards the sun; its columns run along `perp` (the sun's right); a row above the contact is
 * `heightPerRow` px of height (times the caster's; in HEIGHT_PER_ROW_STEPS-ths, as frameBase.js keeps it) and the rest of
 * its screen px depth on the floor, away from the sun. Without a measured height per row every row is height. `turn` turns the sun's view by the frame's own (radians).
 */
function renderLanding({ q, xy = [100, 50], scale = [1.5, 1.25], anchor = [0.5, 1], height = 1.2, contactRow, heightPerRow = -1, turn = 0 }) {
  const inv = 1 / GROUND_SCALE_Y;
  const rot = ([x, y]) => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
  const toView = rot(TO_SUN);
  const perp = rot([TERMS[4], TERMS[5]]);
  const [cx, cy] = contentOf(q);
  const reach = (contactRow - anchor[1] * 64) * Math.abs(scale[1]) * inv;
  const foot = [xy[0] + toView[0] * reach, xy[1] * inv + toView[1] * reach];
  const rows = (contactRow - cy) * Math.abs(scale[1]);
  const measured = heightPerRow >= 0;
  const perRow = Math.round(heightPerRow * HEIGHT_PER_ROW_STEPS) / HEIGHT_PER_ROW_STEPS;
  const rowHeight = measured ? perRow * height : height / HEIGHT_SCALE_Y;
  const rowDepth = measured ? (1 - perRow * HEIGHT_SCALE_Y) * inv : 0;
  const col = (cx - anchor[0] * 64) * scale[0];
  const z = rows * rowHeight;
  const land = [0, 1].map((i) => foot[i] + col * perp[i] - toView[i] * rows * rowDepth - z * TERMS[i]);
  return { x: land[0], y: land[1] * GROUND_SCALE_Y, z };
}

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
  const wgsl = keyedTurn(shader('instancedSpriteShadow.wgsl'));
  const card = (row, foot, footCol, what) => {
    for (const q of QUADS) {
      const out = runSunRow(wgsl, { aQuad: q }, row);
      const [cx, cy] = contentOf(q);
      const scale = row.scale ?? [1.5, 1.25];
      const { x, y } = sunMapLanding(
        { footX: foot[0], footY: foot[1], localX: (cx - footCol) * scale[0], localY: (cy - BOTTOM) * Math.abs(scale[1]), heightScaleY: HEIGHT_SCALE_Y, height: 1.2 },
        TERMS,
        GROUND_SCALE_Y,
      );
      near(out.vWorld, [x, y], `${what}, quad ${q}`);
      // The picture stays whole: the quad's corner is the texture's, wherever it lands.
      near(out.vLocal, q, `${what}: vLocal`, 1e-6);
      assert.equal(out.vColor[3], 1, `${what}: the sun's alpha`);
    }
  };
  // The trim's bottom (the lowest opaque row): at anchorY 1 heights count up from it (a px of picture 1 / heightScaleY px of
  // height, times the caster's), and the foot is where it is drawn; its columns run along the never-mirrored perpendicular.
  // The old skewed sprite's length (uSun.z) moves nothing.
  card({ frame: TRIMMED }, [100, 50 + (BOTTOM - 64) * 1.25], 32, 'anchorY 1');
  // N-530: any other anchorY (not a render's frame, not a fixed card) stands it on the anchor's row; its heights still
  // count from the lowest row: a post's pedestal, drawn below its anchor, casts its width.
  card({ frame: TRIMMED, anchor: [0.5, 0.5] }, [100, 50], 32, 'anchorY 0.5');
  // N-531: setSprite({ anchorX, anchorY }) without a frame (aInstShadow.yz, fractions of the picture) moves the foot, and
  // the column over it with it.
  card({ frame: TRIMMED, shadow: [1.2, 0.1, -0.05, 0] }, [100 + 0.1 * 64 * 1.5, 50 + (BOTTOM - 64) * 1.25 - 0.05 * 64 * 1.25], 0.6 * 64, 'foot offset');

  // A measured base (an ellipse: frameBase.js lutBaseFloats, ry 0.6 rx for feet): the card stands on its edge towards the
  // sun (the ellipse's tangent across the sun's direction), its centre over the base's column one radius north of the
  // lowest row; on the anchor (N-530) the centre is there.
  const rx = 6 * 1.5;
  const ry = 0.6 * 6 * 1.25;
  const edge = Math.sqrt(rx * rx * TO_SUN[0] * TO_SUN[0] + ry * ry * TO_SUN[1] * TO_SUN[1]);
  const footOn = (centre) => [centre[0] + TO_SUN[0] * edge, (centre[1] / GROUND_SCALE_Y + TO_SUN[1] * edge) * GROUND_SCALE_Y];
  const feet = { ...TRIMMED, base: renderBase({ cx: 30, rx: 6 }) };
  card({ frame: feet }, footOn([100 + (30 - 32) * 1.5, 50 + (BOTTOM - 64) * 1.25 - ry * GROUND_SCALE_Y]), 30, 'an ellipse base');
  card({ frame: feet, anchor: [0.5, 0.5] }, footOn([100, 50]), 32, 'an ellipse base on its anchor');

  // A render's frame (its base a contact): the view from the sun. N-297: the base's first float keeps the contact's row
  // and the frame's height per row (frameBase.js HEIGHT_PER_ROW_CODES and _STEPS: lutBaseFloats writes it, the shader
  // reads it), so the card leans back; its columns take the sun's right (uSunPerp.zw, sunMapTerms out[4..5]); the row's
  // frame word's turn code (B3, spriteIndexed.js weedTurnCode) turns it by the frame's own turn from the sun.
  const render = (frame, expected, turnCode, what) => {
    const source = keyedTurn(shader('instancedSpriteShadow.wgsl'), turnCode);
    for (const q of QUADS) {
      const { x, y } = renderLanding({ q, ...expected });
      near(runSunRow(source, { aQuad: q }, { frame }).vWorld, [x, y], `${what}, quad ${q}`);
    }
  };
  const leaning = { ...TRIMMED, base: renderBase({ contact: 40.3, heightPerRow: 0.5 }) };
  render(leaning, { contactRow: 40.5, heightPerRow: 0.5 }, 0, 'a render');
  // A taller frame's rows (1.2 px of height each: its code past half the codes) on a frame turned 8 steps.
  const tall = { ...TRIMMED, base: renderBase({ contact: 40.3, heightPerRow: 1.2 }) };
  render(tall, { contactRow: 40.5, heightPerRow: 1.2, turn: (8 * 0.75 * Math.PI) / 180 }, 40, 'a render turned 8 steps');
  render({ ...TRIMMED, base: renderBase({ contact: 40.3 }) }, { contactRow: 40.5 }, 0, 'a render without its height per row');

  // The program's uniforms, in the order and types Pixi lays them out from the sun map's UniformGroup.
  const maps = new PixiShadowMaps({ _useWebGpu: true });
  maps._makeSunMapPasses();
  assert.deepEqual(
    Object.entries(wgslStruct(wgsl, 'ShadowUniforms')).map(([name, m]) => `${name}: ${m.type}`),
    Object.entries(maps.sunMapUniforms.uniformStructures).map(([name, u]) => `${name}: ${u.type}`),
  );

  // The GLSL twin (WebGL): its interface; its arithmetic is the WGSL's, run above.
  const src = shader('instancedSpriteShadow.vert.glsl');
  const glsl = glslDeclarations(src);
  assert.deepEqual([glsl.uniform.uSunK, glsl.uniform.uSunPerp, glsl.uniform.uGroundInvScaleY, glsl.uniform.uTexLut], ['vec4', 'vec4', 'float', 'sampler2D']);
  assert.deepEqual([glsl.in.aQuad, glsl.in.aInstAnchor, glsl.in.aInstShadow, glsl.out.vLocal, glsl.out.vWorld], ['vec2', 'vec2', 'vec4', 'vec2', 'vec2']);
  // N-691: kept pin: the GLSL reads frameBase.js's height-per-row code with literals of its own, which no run checks.
  assert.ok(src.includes(`float perRowCode = floor(fract(packed) * ${HEIGHT_PER_ROW_CODES}.0 + 0.5);`));
  assert.ok(src.includes(`float heightShare = clamp((perRowCode - 1.0) / ${HEIGHT_PER_ROW_STEPS}.0 * uSunK.w, 0.0, 1.0);`));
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

test('the map\'s vertex shader is the layer shadows\' with the same sun card, its height passed on', async () => {
  const { sunMapWgsl } = await import('../../src/render/sunShadowMap.js');
  // The WGSL form (sunMapWgsl) runs: the same landing points as the layer shadows' card, its height passed on (vSunZ),
  // and the depth that keeps the highest point (1 - height / SUN_MAP_ZMAX).
  const map = keyedTurn(sunMapWgsl(shader('instancedSpriteShadow.wgsl')));
  // DX-CASTER: a caster's own way (-(code + 1) in its depth float): a card (sun kind 1) taking out 128 / 255 of the light.
  const code = 1 | (128 << 7);
  for (const q of QUADS) {
    const out = runSunRow(map, { aQuad: q }, { frame: TRIMMED, depth: -(code + 1), tint: 41 });
    const [cx, cy] = contentOf(q);
    const expected = sunMapLanding(
      { footX: 100, footY: 50 + (BOTTOM - 64) * 1.25, localX: (cx - 32) * 1.5, localY: (cy - BOTTOM) * 1.25, heightScaleY: HEIGHT_SCALE_Y, height: 1.2 },
      TERMS,
      GROUND_SCALE_Y,
    );
    near(out.vWorld, [expected.x, expected.y], `quad ${q}: the layer shadows' landing`);
    near(out.vSunZ, expected.z, `quad ${q}: its height`);
    near(out.position[2], 1 - Math.min(expected.z / SUN_MAP_ZMAX, 1), `quad ${q}: the depth that keeps the highest`, 1e-6);
    // The caster's opacity rides in vColor.g into the map's texel (its G); DX-GBUF: its entity (the row's tint float + 1),
    // which the map keeps with its highest caster by the depth test.
    near(out.vColor, [1, 128 / 255, 1, 1], `quad ${q}: vColor`, 1e-6);
    assert.equal(out.vSunId, 42, `quad ${q}: the entity's id`);
  }
  // A frame with a height map (a render's: its base a contact) casts columns instead, unless its sheet casts its card for
  // the sun (its base's second float negative); a caster set to cast its solid (2), or a volume or none (3 and up), no card.
  const clipped = (row) => assert.deepEqual(runSunRow(map, { aQuad: [1, 0] }, row).position, [2, 2, 0, 1]);
  clipped({ frame: { ...TRIMMED, base: renderBase({ contact: 40.3, heightPerRow: 0.5 }) } });
  clipped({ frame: TRIMMED, depth: -(2 + 1) });
  clipped({ frame: TRIMMED, depth: -(3 + 1) });
  const own = runSunRow(map, { aQuad: [1, 0] }, { frame: { ...TRIMMED, base: renderBase({ contact: 40.3, heightPerRow: 0.5, card: true }) } });
  const { x, y } = renderLanding({ q: [1, 0], contactRow: 40.5, heightPerRow: 0.5 });
  near(own.vWorld, [x, y], 'a render that casts its card for the sun');

  // The GLSL form: its interface; its arithmetic is the WGSL's, run above.
  const src = sunMapVertex(shader('instancedSpriteShadow.vert.glsl'));
  const glsl = glslDeclarations(src);
  assert.deepEqual([glsl.uniform.uSunK, glsl.out.vSunZ, glsl.out.vSunId, glsl.functions.casterEntityId], ['vec4', 'float', 'float', 'float']);
  assert.ok(glsl.flat.has('vSunId'), 'the entity, flat');
  // N-691: kept pin: one main and one uSunK after the rewrite, which only a GLSL compiler would refuse.
  assert.equal(src.match(/void main\(\)/g).length, 1);
  assert.equal(src.match(/uniform vec4 uSunK;/g).length, 1, 'declared once');
  assert.throws(() => sunMapVertex('void main() {}'), /sun shadow map/);
});

// The light pass's WGSL without faces, as the renderer makes it (pixi/lighting.js: lightingSource, then its lights' cap).
const lightingWgsl = (sunMap) => lightingSource(shader('lightingBasic.wgsl'), { faces: false, sunMap }).replace(/MAX_LIGHTS/g, '64');

// The pass's uniforms: a 100 x 100 canvas at zoom 1 from the origin (world (50, 100) is its centre, the floor drawn half
// as tall), ambient 0.1, a white sun of 0.5, no light in any tile. With the map: its shadow's opacity 0.8, the map the
// screen's size.
const LIGHT_UNIFORMS = {
  uCameraPos: [0, 0], uZoom: 1, uViewport: [100, 100], uFullCanvasSize: [100, 100], uCameraRot: [1, 0],
  uBaseAmbient: 0.1, uSunIntensity: 0.5, uSunR: 1, uSunG: 1, uSunB: 1, uGroundInvScaleY: 1 / GROUND_SCALE_Y,
};
const sunMapUniforms = (k = [0, 0]) => ({ ...LIGHT_UNIFORMS, uSunMapK: [k[0], k[1], GROUND_SCALE_Y, 0.8], uSunMapRect: [1, 1, 0, 0] });

/** A sun map of one texel (every tap reads it). */
const oneTexelMap = (texel) => wgslTexture(1, 1, new Float32Array(texel));

/** The light pass's colour at the canvas's centre (mainFrag, a pixel of the floor). */
function lightAtCentre(sunMap, texel = null) {
  const resources = sunMap ? { uniforms: sunMapUniforms(), uSunMap: oneTexelMap(texel) } : { uniforms: LIGHT_UNIFORMS };
  return runWgsl(lightingWgsl(sunMap), 'mainFrag', { position: [50.5, 50.5, 0, 1] }, { ...resources, localUniforms: { uColor: [1, 1, 1, 1] } }).out;
}

/**
 * sunVisibility(p, selfId) run on the CPU: the pass's own entries reach it for a point above the floor only through the
 * face map, so the test adds an entry that calls it.
 */
function sunVisibilityAt(texel, p, selfId = 0, k = [0, 0]) {
  const probe = `${lightingWgsl(true)}
@fragment
fn weedSunProbe(@location(0) p: vec3<f32>, @location(1) selfId: f32) -> @location(0) vec4<f32> {
  return vec4<f32>(sunVisibility(p, selfId), 0.0, 0.0, 1.0);
}
`;
  return runWgsl(probe, 'weedSunProbe', { p, selfId }, { uniforms: sunMapUniforms(k), uSunMap: oneTexelMap(texel) }).out[0];
}

test('the map\'s height span is one number in the module, the map\'s shader and the light pass', async () => {
  const { sunMapWgsl } = await import('../../src/render/sunShadowMap.js');
  // The map's texel for a caster point 300 px high (its fragment, mainFragMap, run): R its height over SUN_MAP_ZMAX.
  const texel = runWgsl(
    sunMapWgsl(shader('instancedSpriteShadow.wgsl')),
    'mainFragMap',
    { vSunZ: 300, vSunId: 0, vColor: [1, 1, 1, 1], vAtlasUV: [0, 0, 1, 1], vLocal: [0.5, 0.5], vRepeat: [0, 0, 0] },
    { uTexture: wgslTexture(1, 1, new Float32Array([1, 1, 1, 1])) },
  ).out;
  near(texel, [300 / SUN_MAP_ZMAX, 1, 0, 0], 'the texel', 1e-6);
  // The light pass reads it on the same span: a point of an entity whose height and 2 px of bias are 1 px under it is in
  // its shade (what the shadow's opacity, 0.8, leaves), one 1 px over it is lit.
  near(sunVisibilityAt(texel, [50, 100, 297], 7), 0.2, 'under the caster', 1e-6);
  assert.equal(sunVisibilityAt(texel, [50, 100, 299], 7), 1, 'over it');
  // N-691: kept pin: the GLSL map and light pass write and read the span with a literal of their own, which no run checks.
  const span = `${SUN_MAP_ZMAX}.0`;
  assert.ok(shader('sunShadowMap.frag.glsl').includes(`/ ${span}`));
  const light = shaderWithFlag(shader('lightingBasic.frag.glsl'), 'SUNMAP', true);
  assert.ok(light.includes(`* ${span}`));
});

test('the light pass keeps its old sun term without the map and takes the map\'s with it', () => {
  // Without the map: ambient and the whole sun. With it: the same where the map is empty, what the shadow's opacity
  // leaves of the sun under a caster.
  near(lightAtCentre(false), [0.6, 0.6, 0.6, 1], 'no map', 1e-6);
  near(lightAtCentre(true, [0, 0, 0, 0]), [0.6, 0.6, 0.6, 1], 'an empty map', 1e-6);
  near(lightAtCentre(true, [0.5, 1, 0, 0]), [0.1 + 0.5 * 0.2, 0.2, 0.2, 1], 'under a caster', 1e-6);
  // The GLSL twin: the map's uniform and its reader in the pass with it alone; its sun term is the WGSL's, run above.
  const src = shader('lightingBasic.frag.glsl');
  const off = glslDeclarations(shaderWithFlag(shaderWithFlag(src, 'SUNMAP', false), '!SUNMAP', true));
  const on = glslDeclarations(shaderWithFlag(shaderWithFlag(src, 'SUNMAP', true), '!SUNMAP', false));
  assert.deepEqual([off.uniform.uSunMap, off.functions.sunVisibility], [undefined, undefined]);
  assert.deepEqual([on.uniform.uSunMap, on.functions.sunVisibility], ['sampler2D', 'float']);
});

// N-317: the map holds the screen alone. A roof near the screen's bottom lands its sun ray below the map; read there, the
// texture's clamp gave it the edge row's shade, stretched up the roof in vertical bands as the camera moved.
test('a sun ray that lands past the map\'s edge reads nothing there: lit, in both languages, before any tap', () => {
  // A map that shades everything (its one texel the highest caster), the sun's landing shift 3 px a px of height in x.
  const dark = [1, 1, 0, 0];
  const k = [3, 0];
  near(sunVisibilityAt(dark, [60, 100, 10], 0, k), 0.2, 'a landing on the map');
  // Its foot on the map, its ray landing past the map's left edge: lit, not the clamped edge texel's shade.
  assert.equal(sunVisibilityAt(dark, [60, 100, 30], 0, k), 1, 'a landing past the edge');
  // Its foot past the map's right edge, its ray landing on it: read there.
  near(sunVisibilityAt(dark, [130, 100, 30], 0, k), 0.2, 'a foot past the edge');
  assert.equal(sunVisibilityAt(dark, [50, 220, 0], 0, k), 1, 'past the bottom');
  // The GLSL twin keeps its reader; the bounds check is the WGSL's, run above.
  const glsl = glslDeclarations(lightingSource(shader('lightingBasic.frag.glsl'), { faces: true, sunMap: true, ids: true }));
  assert.deepEqual([glsl.functions.sunVisibility, glsl.functions.sunTap, glsl.functions.weedWorldToNorm], ['float', 'float', 'vec2']);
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
  // The march and its uniform with the option and faces alone.
  const declared = (flags) => {
    const d = glslDeclarations(lightingSource(src, { sunMap: false, ...flags }));
    return [d.functions.selfShadow, d.uniform.uSelfShadow];
  };
  assert.deepEqual(declared({ faces: true, selfShadow: true }), ['float', 'vec4']);
  assert.deepEqual(declared({ faces: true, selfShadow: false }), [undefined, undefined]);
  assert.deepEqual(declared({ faces: false, selfShadow: true }), [undefined, undefined]);
  // N-691: kept pin: the sun's direct share fades into the march's shade in faceLight, which no run reaches without the
  // face map's texels (selfShadowMarch.test.js holds the march itself).
  assert.match(steps, /selfShadow\(p, selfId\)/);
  assert.match(steps, /sunDirect \*= mix\(1\.0, selfSun, smoothstep\(0\.05, 0\.3, sunDirect\)\)/);
  // N-691: kept pin: without faces every block is cut, none left behind its mark (a flag lightingSource forgot).
  assert.doesNotMatch(lightingSource(src, { faces: false, sunMap: false, selfShadow: true }), /#if/);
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
  // The WGSL form (sunMapColumnsWgsl) runs: a cell of a render's frame, 8 x 8 texels, opaque, every texel 40 px high on its
  // height map (the twin page, its window at the frame's own texels: the maps table's 0, 0), the caster 10 px above the
  // floor (DX-WORLD3D 1c, aInstShadow.w), its height 1.2 times its sheet's.
  const { sunMapColumnsWgsl } = await import('../../src/render/sunShadowMap.js');
  const columns = keyedTurn(sunMapColumnsWgsl(shader('instancedSpriteShadow.wgsl')));
  const units = 40 * HEIGHT_UNITS;
  const page = (present) => {
    const twin = new Float32Array(8 * 8 * 4);
    for (let t = 0; t < 64; t++) twin.set([Math.floor(units / 256) / 255, (units % 256) / 255, present ? 127 / 255 : 0, present ? 127 / 255 : 0], t * 4);
    return twin;
  };
  const maps = (present = true, foot = null) => ({
    uTexture: wgslTexture(8, 8, new Float32Array(8 * 8 * 4).fill(1)),
    uMaps: wgslTexture(8, 8, page(present)),
    uMapsLut: wgslTexture(1, 1, new Float32Array([0, 0, MAPS_TWIN | MAPS_HEIGHTS, 0])),
    ...(foot ? { uFoot: foot } : {}),
  });
  const solid = renderBase({ contact: 40.3, heightPerRow: 0.5 });
  const row = (base, depth = 0) => ({ frame: { ...TRIMMED, base }, shadow: [1.2, 0, 0, 10], depth });
  // E-379: block (1, 0) of 2 x 2 (a large render draws as k x k instances of the grid), the cell at (0.25, 0.25) of it.
  const cell = (t, side) => ({ aCell: [0.25, 0.25, t, side], aBlock: [1, 0, 2, 0] });
  const quad = [0.625, 0.125];
  // The cell's floor point is its screen place moved down by its height (the faces' formula), on the floor's y.
  const z = 40 * 1.2 * 1.25;
  const [cx, cy] = contentOf(quad);
  const pix = [100 + (cx - 32) * 1.5, 50 + (cy - 64) * 1.25];
  const floorAt = [pix[0], (pix[1] + HEIGHT_SCALE_Y * z) / GROUND_SCALE_Y];
  // Its strip's width and end pads: a cell of the frame's SUN_MAP_COLUMNS a side over its blocks, on the floor.
  const cellFloor = [(48 * 1.5) / (SUN_MAP_COLUMNS * 2), (50 * 1.25) / (SUN_MAP_COLUMNS * 2) / GROUND_SCALE_Y];
  const halfWidth = 0.55 * Math.max(...cellFloor) + 0.5;
  const pad = 0.25 * Math.max(...cellFloor);
  // The column runs from the caster's z (its foot's landing) to that plus the cell's (its top's landing), along the ray.
  const lands = (h) => [floorAt[0] - h * TERMS[0], floorAt[1] - h * TERMS[1]];
  const across = [TO_SUN[1], -TO_SUN[0]];
  const world = (p) => [p[0], p[1] * GROUND_SCALE_Y];
  for (const [t, side, h, end] of [[0, 0, 10, 1], [1, 0, 10 + z, -1], [0, 1, 10, 1], [1, -1, 10 + z, -1]]) {
    const out = runSunRow(columns, cell(t, side), row(solid), maps());
    const p = lands(h);
    near(out.vWorld, world([0, 1].map((i) => p[i] + end * TO_SUN[i] * pad + across[i] * side * halfWidth)), `t ${t}, side ${side}`);
    near(out.vSunZ, h, `t ${t}: the height`);
    near(out.position[2], 1 - h / SUN_MAP_ZMAX, `t ${t}: the depth`, 1e-6);
    near(out.vLocal, quad, 'the block\'s cell in the frame', 1e-6);
  }
  // With a footprint row (the base's second float, + 1: frameBase.js writeFootprintRow, its count, then two vertices a
  // texel, floor px around the anchor): the cell swept north at its own height to the footprint's edge (here 60 floor px
  // north of the anchor, the strip half a cell past either end).
  const foot = wgslTexture(3, 1, new Float32Array([4, 0, 0, 0, -30, -60, 30, -60, 30, 10, -30, 10]));
  const north = 50 / GROUND_SCALE_Y - 60 * 1.25;
  const halfCell = 0.5 * cellFloor[1] + 0.5;
  for (const [t, y] of [[0, floorAt[1] + halfCell], [1, north - halfCell]]) {
    const out = runSunRow(columns, cell(t, 0), row([solid[0], 1]), maps(true, foot));
    near(out.vWorld, world([floorAt[0] - (10 + z) * TERMS[0], y - (10 + z) * TERMS[1]]), `the footprint's sweep, t ${t}`);
    near(out.vSunZ, 10 + z, `the footprint's sweep, t ${t}: its top's height`);
  }
  // A render (its base has a contact) casts columns, as does a caster set to cast its solid (DX-CASTER, kind 2), whatever
  // its frame; a picture of one view, maps or not, its card; a cell without a map (twinTexel.js twinPresent) none.
  const clipped = (base, depth, resources, what) => assert.deepEqual(runSunRow(columns, cell(1, 0), row(base, depth), resources).position, [2, 2, 0, 1], what);
  clipped([0, 0], 0, maps(), 'a picture of one view');
  clipped(solid, 0, maps(false), 'a cell without a map');
  clipped(renderBase({ contact: 40.3, card: true }), 0, maps(), 'a render whose sheet casts its card for the sun');
  near(runSunRow(columns, cell(1, 0), row([0, 0], -(2 + 1)), maps()).vSunZ, 10 + z, 'a caster set to cast its solid');
  // N-727: the second float of a picture of one view is its feet's radius (frameBase.js lutBaseFloats), no footprint's row:
  // set to cast its solid, its column goes down to the floor whatever footprints other sheets' renders have.
  const feet = new Float32Array(2);
  lutBaseFloats({ cx: 32, rx: 3, ry: 1.8 }, feet, 0);
  const rows = new Float32Array(3 * 3 * 4);
  for (let k = 0; k < 3; k++) rows.set([4, 0, 0, 0, -30, -60, 30, -60, 30, 10, -30, 10], k * 3 * 4);
  for (const t of [0, 1]) {
    const out = runSunRow(columns, cell(t, 0), row(Array.from(feet), -(2 + 1)), maps(true, wgslTexture(3, 3, rows)));
    const alone = runSunRow(columns, cell(t, 0), row(solid), maps());
    near(out.vWorld, alone.vWorld, `a picture of one view beside footprints, t ${t}`);
    near(out.vSunZ, alone.vSunZ, `a picture of one view beside footprints, t ${t}: the height`);
  }

  // The GLSL form: its interface; its arithmetic is the WGSL's, run above.
  const glsl = glslDeclarations(sunMapColumnsVertex(shader('instancedSpriteShadow.vert.glsl')));
  assert.deepEqual([glsl.in.aCell, glsl.in.aBlock, glsl.in.aQuad, glsl.out.vSunZ], ['vec4', 'vec4', undefined, 'float']);
  assert.deepEqual([glsl.uniform.uMaps, glsl.uniform.uFoot, glsl.uniform.uMapsLut], ['sampler2D', 'sampler2D', 'sampler2D']);
  assert.deepEqual([glsl.functions.footprintNorth, glsl.functions.twinPresent, glsl.functions.casterEntityId], ['float', 'bool', 'float']);
});

test('WebGPU: the map\'s cards\' and columns\' WGSL come from the shadow WGSL as the GLSL ones do', async () => {
  const { SUN_MAP_COLUMNS, sunMapWgsl, sunMapColumnsWgsl } = await import('../../src/render/sunShadowMap.js');
  const { sunShadowGpuProgram } = await import('../../src/render/webgpu/instancedSpriteWgsl.js');
  const { lightingGpuProgram } = await import('../../src/render/webgpu/pixiMeshWgsl.js');
  const wgsl = shader('instancedSpriteShadow.wgsl');
  // What the cards' and the columns' vertices compute (their heights, the renders' cards skipped, the blocks' cells, the
  // footprints' sweep) runs in the two tests above; here, what they declare.
  const map = sunMapWgsl(wgsl);
  const card = wgslEntry(map, 'mainVert');
  assert.deepEqual([card.outputs.vSunZ, card.outputs.vSunId], [{ at: 6, type: 'f32' }, { at: 8, type: 'f32' }]);
  assert.deepEqual(wgslEntries(map), { vertex: ['mainVert'], fragment: ['mainFrag', 'mainFragMap'], compute: [] }, 'the map\'s fragment');
  const columns = sunMapColumnsWgsl(wgsl);
  const column = wgslEntry(columns, 'mainVert');
  assert.deepEqual([column.inputs.aCell, column.inputs.aBlock, column.inputs.aQuad], [{ at: 0, type: 'vec4<f32>' }, { at: 12, type: 'vec4<f32>' }, undefined]);
  assert.deepEqual(column.outputs.vSunZ, { at: 6, type: 'f32' });
  assert.deepEqual(wgslEntries(columns).vertex, ['mainVert']);
  const resources = wgslResources(columns);
  assert.deepEqual([resources.uMaps, resources.uFoot].map((r) => `${r.at} ${r.type}`), ['2:5 texture_2d<f32>', '2:7 texture_2d<f32>']);
  // The columns read the atlas, the twin page and the footprints in the vertex stage: their layout says so.
  assert.deepEqual([column.resources.uTexture, column.resources.uMaps, column.resources.uFoot], ['2:0', '2:5', '2:7']);
  const GpuProgram = { from: (o) => o };
  const p = sunShadowGpuProgram(GpuProgram, columns, 'mainFragMap', 'c', { maps: true });
  assert.equal(`2:${p.layout[2].uMaps}`, resources.uMaps.at);
  assert.equal(`2:${p.layout[2].uFoot}`, resources.uFoot.at);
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
