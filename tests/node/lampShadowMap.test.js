// DX-SHADOW3D, F7 option C: a lamp's shadow map in the floor's terms (lampShadowMap.js), on its formulas. DX-LAMPPANO: the
// panorama's two halves (the ceiling's the world mirrored in the lamp's height) and the landing compressed to the horizon.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LAMP_MAP_MAX_STRETCH, LAMP_PACK_SIZE, LAMP_PANO_INNER, LAMP_RECT_UNIT, lampColumnGrid, lampColumnIndex, lampRectCode,
  lampTileSide, packLampTiles,
  lampMapColumnsVertex, lampMapColumnsWgsl, lampMapVertex, lampMapWgsl, lampTileLayout, writeLampTile, writeLampTileOwner,
} from '../../src/render/lampShadowMap.js';
import {
  VOLUME_LAMP_CACHE_FRAGMENT, VOLUME_LAMP_FRAGMENT, volumeLampVertex, volumeLampWgsl, writeVolumeLampTerms,
} from '../../src/render/volumeShadowMap.js';
import { lampLanding, lampPanoLanding, lampPanoTexel, lampPanoUv, lampRayDepth, lampVolumeRayT } from '../reference/lightMapsJs.mjs';
import { readEngineShader } from './engineShaderSources.mjs';
import { lutBaseFloats } from '../../src/render/frameBase.js';
import { MAPS_HEIGHTS, MAPS_TWIN } from '../../src/render/mapsTable.js';
import { HEIGHT_UNITS } from '../../src/render/spriteMaps.js';
import { runWgsl, wgslEntry, wgslTexture } from '../helpers/wgslRun.mjs';
import { MATRICES, frameTable, wgslCall } from '../helpers/spriteRun.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { runGlsl } from '../helpers/glslAsWgsl.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

// N-699: the lamps' map's WGSL forms run on the CPU (tests/helpers/wgslRun.mjs), so the tests below hold where a caster's
// points land in a lamp's tile and what the map keeps, not the lines that say it. Their numbers are float32: compared
// within a thousandth. The GLSL twins have no run in Node: their interface is held (glslDeclarations), their arithmetic by
// the WGSL's run.
const near = (actual, expected, what, eps = 1e-3) =>
  [].concat(expected).forEach((e, i) => assert.ok(Math.abs([].concat(actual)[i] - e) <= eps, `${what}[${i}]: ${[].concat(actual)} ≈ ${[].concat(expected)}`));
const HEIGHT_SCALE_Y = 0.75;
const GROUND_SCALE_Y = 0.5;

/**
 * The CPU runs one pixel, without neighbours: here the volumes' fragment's dpdx and dpdy of its point give `dqx` and `dqy`,
 * the point's steps across the screen (two directions in its face's plane).
 */
function withCpuDerivatives(wgsl, dqx, dqy) {
  const vec = (v) => `vec3<f32>(${v.map((x) => x.toFixed(6)).join(', ')})`;
  return wgsl.split('dpdx(in.vLampP)').join(vec(dqx)).split('dpdy(in.vLampP)').join(vec(dqy));
}

/** withCpuDerivatives for a GLSL twin: its dFdx and dFdy of the point. */
function withCpuDerivativesGlsl(glsl, dqx, dqy) {
  const vec = (v) => `vec3(${v.map((x) => x.toFixed(6)).join(', ')})`;
  return glsl.split('dFdx(vLampP)').join(vec(dqx)).split('dFdy(vLampP)').join(vec(dqy));
}

/** An f32 from its bits. */
const bitsFloat = (bits) => new Float32Array(new Uint32Array([bits >>> 0]).buffer)[0];

test('a point lands along the lamp\'s ray: on the floor it stays, higher it goes farther, at half the height twice as far', () => {
  const out = new Float64Array(2);
  lampLanding(130, 100, 0, 100, 100, 150, out);
  assert.deepEqual(Array.from(out), [130, 100], 'a floor point is its own landing');
  lampLanding(130, 100, 75, 100, 100, 150, out);
  close(out[0], 160);
  close(out[1], 100);
  // A car under a lamp at 150 px casts a short shadow, under one at 40 px a long one (plan F7's check).
  const tall = lampLanding(110, 100, 20, 100, 100, 150, new Float64Array(2))[0] - 110;
  const low = lampLanding(110, 100, 20, 100, 100, 40, new Float64Array(2))[0] - 110;
  assert.ok(low > 5 * tall, `${low} against ${tall}`);
});

test('every point of one ray from the lamp lands on the same floor point, so the map keeps the nearest one', () => {
  // The ray from a lamp at (0, 0, 100) through (10, 0, 50) goes on to (20, 0, 0): all land at x = 20.
  const a = lampLanding(10, 0, 50, 0, 0, 100, new Float64Array(2));
  const b = lampLanding(20, 0, 0, 0, 0, 100, new Float64Array(2));
  const c = lampLanding(15, 0, 25, 0, 0, 100, new Float64Array(2));
  close(a[0], 20);
  close(b[0], 20);
  close(c[0], 20);
});

test('DX-LAMPPANO: a point above the lamp lands as its mirror, and one at the lamp\'s height at the most stretch', () => {
  const up = lampLanding(110, 100, 175, 100, 100, 150, new Float64Array(2));
  const mirror = lampLanding(110, 100, 125, 100, 100, 150, new Float64Array(2));
  close(up[0], mirror[0]);
  close(lampLanding(110, 100, 150, 100, 100, 150, new Float64Array(2))[0], 100 + 10 * LAMP_MAP_MAX_STRETCH);
});

test('DX-LAMPPANO: a landing goes linearly into its half within the reach, the rest of the world into the ring', () => {
  const out = new Float64Array(2);
  assert.deepEqual(Array.from(lampPanoUv(0, 0, 300, out)), [0.5, 0.5], 'the lamp at the centre');
  lampPanoUv(300, 0, 300, out);
  close(out[0], 0.5 + 0.5 * LAMP_PANO_INNER, 1e-12);
  lampPanoUv(150, 0, 300, out);
  close(out[0], 0.5 + 0.25 * LAMP_PANO_INNER, 1e-12);
  // Continuous across the reach, rising towards the edge (the horizon) and never past it.
  const at = (r) => lampPanoUv(r, 0, 300, new Float64Array(2))[0];
  assert.ok(Math.abs(at(300.001) - at(299.999)) < 1e-5);
  assert.ok(at(600) > at(300) && at(6000) > at(600) && at(1e9) < 1);
  close(at(600), 0.5 + 0.5 * (LAMP_PANO_INNER + (1 - LAMP_PANO_INNER) * 0.5), 1e-12);
});

test('N-276: a place in a half tile gives its landing back, within the reach and in the ring', () => {
  const uv = new Float64Array(2);
  const back = new Float64Array(2);
  for (const [dx, dy] of [[30, -40], [0, 0], [-250, 10], [600, 900], [-5000, 20]]) {
    lampPanoUv(dx, dy, 260, uv);
    lampPanoLanding(uv[0], uv[1], 260, back);
    close(back[0], dx, 1e-7 * Math.max(1, Math.abs(dx)));
    close(back[1], dy, 1e-7 * Math.max(1, Math.abs(dy)));
  }
});

test('N-276: a volume\'s texel is where its own ray meets the face, whatever point of the face the fragment stood for', () => {
  // A house's front (the plane y = 400) under a lamp at (410, 460), 50 px up, its reach 260; the house is taller than the
  // lamp, so its top vertices are drawn at the stretch's cap and its front's inside was interpolated far nearer the lamp
  // than the front is. Each texel's ray meets the front where lampLanding lands the front's point there, inside the reach
  // and in the ring past it, from any point of the face (one above the lamp too) and its normal.
  const uv = new Float64Array(2);
  const land = new Float64Array(2);
  for (const z of [0, 5, 25, 45, 49]) {
    lampLanding(330, 400, z, 410, 460, 50, land);
    lampPanoUv(land[0] - 410, land[1] - 460, 260, uv);
    const t = lampVolumeRayT(500, 400, 70, 0, 1, 0, uv[0], uv[1], 410, 460, 50, 260);
    close(50 * (1 - t), z, 1e-6);
  }
  // A roof above the lamp meets every ray behind the lamp: nothing for the floor's half. One under it: where the ray
  // comes down to its height.
  lampPanoUv(-30, -100, 260, uv);
  assert.ok(lampVolumeRayT(400, 380, 80, 0, 0, 1, uv[0], uv[1], 410, 460, 50, 260) <= 0);
  close(lampVolumeRayT(400, 380, 20, 0, 0, 1, uv[0], uv[1], 410, 460, 50, 260), 0.6, 1e-9);
  // Edge-on (the ray in the face's plane: a wall along the ray), the point's own place.
  close(lampVolumeRayT(410, 300, 30, 1, 0, 0, 0.5, 0.25, 410, 460, 50, 260), 0.4, 1e-12);
  // The shaders write that depth and that place, not the vertices': the map and its cache (E-508). The WGSL form runs: its
  // lampVolumeT is lampVolumeRayT, the face's normal the cross of the point's two screen steps, for the front (normal +y:
  // steps along x and down), the roofs (normal +z) and the edge-on wall (normal +x).
  const LAMP = [410, 460, 50, 260];
  const FRONT = [[1, 0, 0], [0, 0, -1]];
  const ROOF = [[1, 0, 0], [0, 1, 0]];
  const wgsl = volumeLampWgsl(readEngineShader('meshUvFill.wgsl'));
  const lampT = (q, [dqx, dqy], tuv) => wgslCall(wgsl, 'lampVolumeT(q, dqx, dqy, tuv, lamp)', { q, dqx, dqy, tuv, lamp: LAMP }, { returns: 'f32' });
  for (const z of [0, 25, 49]) {
    lampLanding(330, 400, z, 410, 460, 50, land);
    lampPanoUv(land[0] - 410, land[1] - 460, 260, uv);
    near(lampT([500, 400, 70], FRONT, [uv[0], uv[1]]), lampVolumeRayT(500, 400, 70, 0, 1, 0, uv[0], uv[1], ...LAMP), `the front at ${z}`, 1e-5);
  }
  lampPanoUv(-30, -100, 260, uv);
  assert.ok(lampT([400, 380, 80], ROOF, [uv[0], uv[1]]) <= 0, 'a roof above the lamp');
  near(lampT([400, 380, 20], ROOF, [uv[0], uv[1]]), 0.6, 'a roof under it', 1e-5);
  near(lampT([410, 300, 30], [[0, 1, 0], [0, 0, 1]], [0.5, 0.25]), 0.4, 'edge-on', 1e-5);
  // The map's texel and depth from that t (the light pass reads 1 / (1 + t), lampRayDepth's place along the ray), the
  // volume's entity, and the depth written; the cache's second colour the depth's float, its high byte first.
  lampLanding(330, 400, 25, 410, 460, 50, land);
  lampPanoUv(land[0] - 410, land[1] - 460, 260, uv);
  const t = lampVolumeRayT(500, 400, 70, 0, 1, 0, uv[0], uv[1], ...LAMP);
  const pixel = { vLampP: [500, 400, 70], vTileUvW: [uv[0], uv[1], 1], vLamp: LAMP, vSunId: 7 };
  // The GLSL twins (WebGL) run the same pixel, their outputs under the WGSL's names.
  const glslRun = (glsl, [dqx, dqy], vary) => {
    const { out, discarded } = runGlsl(withCpuDerivativesGlsl(glsl, dqx, dqy), 'fragment', vary, {}, { pick: true });
    return { discarded, out: out && { color: out.finalColor, depth: out.gl_FragDepth, depthBits: out.depthBits } };
  };
  const runs = [
    ['mainFragLamp', (steps, vary) => runWgsl(withCpuDerivatives(wgsl, ...steps), 'mainFragLamp', vary)],
    ['mainFragLampCache', (steps, vary) => runWgsl(withCpuDerivatives(wgsl, ...steps), 'mainFragLampCache', vary)],
    ['VOLUME_LAMP_FRAGMENT', (steps, vary) => glslRun(VOLUME_LAMP_FRAGMENT, steps, vary)],
    ['VOLUME_LAMP_CACHE_FRAGMENT', (steps, vary) => glslRun(VOLUME_LAMP_CACHE_FRAGMENT, steps, vary)],
  ];
  for (const [entry, run] of runs) {
    const { out, discarded } = run(FRONT, pixel);
    assert.equal(discarded, false, entry);
    near(out.color, [1 / (1 + t), 1, 0, 7 / 255], `${entry}: the texel`, 1e-5);
    near(out.depth, (64 - 1 / t) / 63, `${entry}: the depth written`, 1e-5);
    if (entry.startsWith('main')) assert.equal(wgslEntry(wgsl, entry).outputs.depth.at, 'frag_depth', `${entry} writes its depth`);
    // Past the tile, and a roof above the lamp: nothing.
    assert.equal(run(FRONT, { ...pixel, vTileUvW: [-1, -1, 1] }).discarded, true, `${entry}: past the tile`);
    const roof = new Float64Array(2);
    lampPanoUv(-30, -100, 260, roof);
    assert.equal(run(ROOF, { ...pixel, vLampP: [400, 380, 80], vTileUvW: [roof[0], roof[1], 1] }).discarded, true, `${entry}: above the lamp`);
    if (out.depthBits) {
      const b = out.depthBits.map((v) => Math.round(v * 255));
      assert.equal(bitsFloat(((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0), out.depth, 'the cache keeps the depth written, bit for bit');
    }
  }
  // The GLSL twins (WebGL): their interface (their arithmetic and depth run above).
  for (const glsl of [VOLUME_LAMP_FRAGMENT, VOLUME_LAMP_CACHE_FRAGMENT]) {
    const d = glslDeclarations(glsl);
    assert.deepEqual([d.functions.lampVolumeT, d.in.vLampP, d.in.vTileUvW, d.in.vLamp, d.in.vSunId], ['float', 'vec3', 'vec3', 'vec4', 'float']);
    assert.ok(d.flat.has('vLamp') && d.flat.has('vSunId'), 'the lamp and the entity, flat');
    // N-699: kept pin: the derivatives before any discard (taken after one, only a GPU tells them undefined).
    assert.ok(glsl.indexOf('dFdx(vLampP)') < glsl.indexOf('discard'), 'the derivatives before any discard');
  }
  const cache = glslDeclarations(VOLUME_LAMP_CACHE_FRAGMENT);
  assert.deepEqual([cache.out.finalColor, cache.out.depthBits, cache.locations.finalColor, cache.locations.depthBits], ['vec4', 'vec4', 0, 1]);
});

test('DX-LAMPPANO: a point higher than the lamp reads the ceiling, where a taller caster nearer the lamp lands with it', () => {
  // A lamp at (0, 0, 20), reach 600. A wall point at x 200, 60 px up; a fence post at x 50, 35 px up, on the same ray
  // (20 + (60 - 20) x 50 / 200 = 30 under the post's top): the post's point on that ray (30 px) lands where the wall's does.
  const wall = lampPanoTexel(200, 0, 60, 0, 0, 20, 600);
  const post = lampPanoTexel(50, 0, 30, 0, 0, 20, 600);
  assert.equal(wall.half, 1);
  assert.equal(post.half, 1);
  close(wall.u, post.u, 1e-12);
  close(wall.v, post.v, 1e-12);
  assert.equal(lampPanoTexel(200, 0, 10, 0, 0, 20, 600).half, 0, 'a point under the lamp reads the floor');
});

test('the tiles: two halves each, as many a row as fit', () => {
  assert.deepEqual(lampTileLayout(48, 256), { perRow: 8, width: 4096, height: 1536, size: 256 });
  assert.deepEqual(lampTileLayout(1, 256), { perRow: 1, width: 512, height: 256, size: 256 });
});

test('DX-LAMPPANO: the columns\' grid has three rows a cell side, each band two triangles', () => {
  const grid = lampColumnGrid(2);
  assert.equal(grid.length, 2 * 2 * 6 * 4);
  assert.deepEqual(Array.from(grid.slice(0, 24)).filter((_, i) => i % 4 === 2), [0, 0.5, 1, 1, 0.5, 0]);
  const index = lampColumnIndex(2);
  assert.equal(index.length, 2 * 2 * 12);
  assert.ok(Math.max(...index) === 2 * 2 * 6 - 1);
});

test('N-196, E-551: lampShadowTile auto gives each lamp the side its own reach and the shadow resolution ask', () => {
  // The reach's diameter on 0.8 of a half at most 2 floor px a texel at resolution 1, in steps of 16 texels: 660 px want
  // 412.5 texels, 416; 1800 want 1125, the most, 1024.
  assert.equal(lampTileSide(330, 1, 1), 416);
  assert.equal(lampTileSide(900, 1, 1), 1024);
  assert.equal(lampTileSide(330, 0.5, 1), 208, 'half the resolution, half the texels');
  assert.equal(lampTileSide(330, 1, 0.5), 208, 'a budget\'s scale of a half, the same');
  assert.equal(lampTileSide(30, 0.25, 1), 64, 'the least for a lamp that casts');
  assert.equal(lampTileSide(0, 1, 1), LAMP_RECT_UNIT, 'a tile that casts nothing takes a step');
  // Predator's: a street lamp's shadows (400 px), a house's lamp (632), a fire (1000), at shadowResolution 0.25.
  assert.deepEqual([400, 632, 1000].map((r) => lampTileSide(r, 0.25, 1)), [128, 208, 320]);
});

test('E-551: the tiles go into shelves, the largest first, side by side, none over another', () => {
  const sides = [128, 256, 128, 64, 208];
  const rects = new Float32Array(sides.length * 3);
  sides.forEach((s, t) => { rects[t * 3 + 2] = s; });
  packLampTiles(rects, sides.length, new Int32Array(sides.length), 1024);
  // 256 (512 wide) then 208 (416) on the first shelf; 128, 128, 64 on the second, under it.
  assert.deepEqual(Array.from(rects), [0, 256, 128, 0, 0, 256, 256, 256, 128, 512, 256, 64, 512, 0, 208]);
  assert.deepEqual(Array.from(LAMP_PACK_SIZE), [928, 384]);
  for (let a = 0; a < sides.length; a++) {
    const [ax, ay, as] = rects.subarray(a * 3, a * 3 + 3);
    assert.ok(ax % LAMP_RECT_UNIT === 0 && ay % LAMP_RECT_UNIT === 0 && ax + 2 * as <= 1024 && ay + as <= LAMP_PACK_SIZE[1]);
    for (let b = a + 1; b < sides.length; b++) {
      const [bx, by, bs] = rects.subarray(b * 3, b * 3 + 3);
      assert.ok(ax + 2 * as <= bx || bx + 2 * bs <= ax || ay + as <= by || by + bs <= ay, `tiles ${a} and ${b} overlap`);
    }
  }
});

test('E-551: a tile\'s rect rides in one float exactly, and the light pass\'s decode gives it back', () => {
  const decode = (code) => {
    const side = Math.floor(code / 65536);
    const rest = code - side * 65536;
    const y = Math.floor(rest / 256);
    return [(rest - y * 256) * 16, y * 16, side * 16];
  };
  for (const [x0, y0, side] of [[0, 0, 64], [4080, 4080, 1024], [1536, 272, 208], [48, 3968, 16]]) {
    const code = lampRectCode(x0, y0, side);
    assert.ok(code < 2 ** 24 && Math.fround(-(code + 1)) === -(code + 1), 'exact as the tag, a float32');
    assert.deepEqual(decode(code), [x0, y0, side]);
  }
});

test('N-211: a texel keeps the place along the ray, finest around the lamp\'s height, nearer the lamp more', async () => {
  close(lampRayDepth(20, 20), 1);
  close(lampRayDepth(0, 20), 0.5, 1e-12);
  // Nearer the lamp's height on both halves: more (a caster between a point and its lamp holds more than the point).
  assert.ok(lampRayDepth(15, 20) > lampRayDepth(10, 20) && lampRayDepth(25, 20) > lampRayDepth(30, 20));
  // The bench's person against the barn's wall under a 20 px lamp: wall 26 px up, the person's point on that ray 24.2 px:
  // in heights under a 2 px step apart, here 14 of the texel's 255 steps.
  assert.ok((lampRayDepth(24.2, 20) - lampRayDepth(26, 20)) * 255 > 10);
});

test('E-389, E-453: the volumes go into every lamp tile in one draw, an instance a tile, a mesh left out whole by its reach', () => {
  // The batch draws each mesh's vertices once through its index buffer (E-453); the lamps' map draws that with an
  // instance a tile in use, so each triangle reaches each tile with the same vertices, tile after tile.
  // The tiles' texture: each tile's lamp in row 0 and, under it in row 1, the entity whose own volume casts nothing for it.
  const width = 3;
  const data = new Float32Array(width * 8);
  writeLampTile(data, 1, 10, 20, 30, 40);
  writeLampTileOwner(data, width, 1, 4242);
  assert.deepEqual(Array.from(data.subarray(4, 8)), [10, 20, 30, 40]);
  assert.deepEqual(Array.from(data.subarray((width + 1) * 4, (width + 2) * 4)), [4242, 0, 0, 0]);
  // N-699: the WGSL form (volumeLampWgsl) runs. Two lamps: tile 1's at (300, 400), 60 px up, its reach 200, whose owner is
  // entity 4; tile 2's at (100, 380), 90 px up, reach 250, no owner. Row 2 holds the draws' lists (E-508): entry 2 tile
  // 2's, its half at (0, 0) of side 128; entry 3 tile 1's, its half at (2, 1) sides of 64 (E-551: in units of its side).
  const W = 4;
  const tiles = new Float32Array(W * 3 * 4);
  const lamps = { 1: [300, 400, 60, 200], 2: [100, 380, 90, 250] };
  writeLampTile(tiles, 1, ...lamps[1]);
  writeLampTile(tiles, 2, ...lamps[2]);
  writeLampTileOwner(tiles, W, 1, 4);
  writeLampTileOwner(tiles, W, 2, -1);
  const entries = { 2: [2, 0, 0, 128], 3: [1, 2, 1, 64] };
  for (const [at, entry] of Object.entries(entries)) tiles.set(entry, (2 * W + Number(at)) * 4);
  const wgsl = volumeLampWgsl(readEngineShader('meshUvFill.wgsl'));
  // A draw whose list starts at entry 2 (uLampVolume.x), the floor drawn half as tall (its w: 1 / groundScaleY); the
  // volumes' floor (uSunShadow.z 1), a px of height 1 / heightScaleY px (w).
  const invG = 1 / GROUND_SCALE_Y;
  const sunShadow = { uSunShadow: [0, 0, 1, 1 / HEIGHT_SCALE_Y], uLampVolume: [2, 0, 0, invG] };
  const resources = { sunShadow, uPoseTable: wgslTexture(8, 5, new Float32Array(8 * 5 * 4)), uLampTiles: wgslTexture(W, 3, tiles), ...MATRICES };
  // A mesh vertex (E-453's record): its local point, its height (U), the entity's anchor, its reach, its body.
  const vertex = (instance, { local = [6, -4], u = 30, xy = [280, 190], reach = 40, body = 3 } = {}) => runWgsl(
    wgsl,
    'mainVert',
    { aVert0: [...local, u, 0], aVert1: [...xy, 1, 0], aVert2: [0, reach, -1, body], aVert3: [0, 0, 0, 0], lampInstance: instance },
    resources,
  ).out;
  // Where it lands, as the lamps' map keeps it: along its lamp's ray (lampLanding), into its half tile (lampPanoUv), drawn
  // with w = (E - z) / E; its point in 3D and its lamp for the fragment's ray (N-276).
  const expectLanding = (out, entry, { local = [6, -4], u = 30, xy = [280, 190], body = 3 } = {}, what = '') => {
    const lamp = lamps[entry[0]];
    const p = [xy[0] + local[0], (xy[1] + local[1]) * invG, Math.max(u, 0) / HEIGHT_SCALE_Y];
    const w = Math.max(lamp[2] - p[2], lamp[2] / 64) / lamp[2];
    const at = lampLanding(p[0], p[1], p[2], lamp[0], lamp[1], lamp[2], new Float64Array(2));
    const tuv = lampPanoUv(at[0] - lamp[0], at[1] - lamp[1], lamp[3], new Float64Array(2));
    const px = [(entry[1] + tuv[0]) * entry[3], (entry[2] + tuv[1]) * entry[3]];
    near(out.position, [px[0] * w, px[1] * w, (64 * w - 1) / 63, w], `${what}: its place in the tile`);
    near(out.vTileUvW, [tuv[0] * w, tuv[1] * w, w], `${what}: the half's own coordinates`, 1e-5);
    near(out.vLampP, p, `${what}: its point in 3D`);
    near(out.vLamp, lamp, `${what}: its lamp`, 0);
    assert.equal(out.vSunId, body + 1, `${what}: its entity`);
  };
  const clipped = (out, what) => assert.deepEqual(out.position, [2, 2, 0, 1], what);
  // The instance picks its entry of the draw's list, the entry its tile and half: one draw, every tile.
  expectLanding(vertex(1), entries[3], {}, 'instance 1');
  expectLanding(vertex(0), entries[2], {}, 'instance 0');
  // The height is the vertex's own (its U), none below the floor.
  expectLanding(vertex(1, { u: 12 }), entries[3], { u: 12 }, 'a lower vertex');
  expectLanding(vertex(1, { u: -5 }), entries[3], { u: -5 }, 'a vertex under the floor');
  // A tile's owner casts nothing for it (its entity's own lamp), and for any other tile as any mesh does.
  clipped(vertex(1, { body: 4 }), 'the owner, for its own lamp');
  expectLanding(vertex(0, { body: 4 }), entries[2], { body: 4 }, 'the owner, for another lamp');
  // The cull reads the mesh's reach (the same in each of its vertices), not a vertex's own place: its anchor 260 floor px
  // from tile 1's lamp is in with a reach of 40 (200 + 40 · 2), out with 20, whichever vertex, so a triangle is kept or left
  // out whole.
  const far = { xy: [300, (400 - 260) * GROUND_SCALE_Y] };
  expectLanding(vertex(1, { ...far, reach: 40 }), entries[3], far, 'a mesh within its reach');
  clipped(vertex(1, { ...far, reach: 20 }), 'a mesh past its reach');
  clipped(vertex(1, { ...far, reach: 20, local: [0, 120] }), 'past its reach, a vertex near the lamp too');
  // Its interface: the instance's number, no vertex number or corner; the tiles' texture, no tile or owner uniform.
  const entry = wgslEntry(wgsl, 'mainVert');
  assert.deepEqual(entry.inputs.lampInstance, { at: 'instance_index', type: 'u32' });
  assert.deepEqual(Object.keys(entry.inputs), ['aVert0', 'aVert1', 'aVert2', 'aVert3', 'lampInstance']);
  assert.deepEqual([entry.resources.uLampTiles, entry.resources.uLampOwner], ['2:6', undefined]);
  // The GLSL twin (WebGL): its interface; its arithmetic (gl_InstanceID's entry, the cull, the landing) is the WGSL's, run
  // above.
  const glsl = glslDeclarations(volumeLampVertex(readEngineShader('meshUvFill.vert.glsl')));
  assert.deepEqual([glsl.uniform.uLampVolume, glsl.uniform.uLampTiles, glsl.uniform.uLampOwner], ['vec4', 'sampler2D', undefined]);
  assert.deepEqual(Object.keys(glsl.in), ['aVert0', 'aVert1', 'aVert2', 'aVert3'], 'no vertex of a tile\'s own');
  assert.deepEqual([glsl.out.vLampP, glsl.out.vTileUvW, glsl.out.vLamp, glsl.out.vSunId], ['vec3', 'vec3', 'vec4', 'float']);
  // The draw's terms: its list's first entry (no tile of its own any more), written only when they change.
  const sun = new Float32Array(4);
  const lamp = new Float32Array(4);
  const scales = new Float64Array([0.5, 2]);
  assert.equal(writeVolumeLampTerms(sun, lamp, 47, 8, 256, scales), true);
  assert.deepEqual(Array.from(sun), [0, 0, 1, 0.5]);
  assert.deepEqual(Array.from(lamp), [47, 8, 256, 2]);
  assert.equal(writeVolumeLampTerms(sun, lamp, 47, 8, 256, scales), false, 'unchanged: the group is not updated');
});

// The lamp the card and column runs below cast towards: tile 1's, at floor (180, 60), 70 px up, its reach 300; its half of
// the tiles' atlas at (64, 32), 128 texels a side (the tiles' texture's row 1: owner, x0, y0, side).
const CARD_LAMP = [180, 60, 70, 300];
const CARD_RECT = [-1, 64, 32, 128];
const cardTiles = () => {
  const tiles = new Float32Array(2 * 2 * 4);
  writeLampTile(tiles, 1, ...CARD_LAMP);
  writeLampTileOwner(tiles, 2, 1, ...CARD_RECT);
  return wgslTexture(2, 2, tiles);
};
/** A 64 x 64 frame trimmed to its opaque part, its lowest opaque row 54. */
const CARD_TRIM = [8, 4, 48, 50];

/**
 * One stamp row's vertex in a lamps' map WGSL (lampMapWgsl's or lampMapColumnsWgsl's mainVert) for the floor's half of
 * CARD_LAMP's tile: `at` the vertex's own inputs (a card's aQuad, a column's aCell and aBlock), the row's caster (its frame's
 * base, its pose, shadowH and the foot's offset and z in `shadow`, its record's code in `depth`) and its light's fade.
 */
function lampRow(source, at, { xy = [100, 50], scale = [1.5, 1.25], anchor = [0.5, 1], shadow = [1.2, 0, 0, 0], base = [0, 0], fade = 1, depth = 0 } = {}, resources = {}) {
  return runWgsl(
    source,
    'mainVert',
    { ...at, aInstXY: xy, aInstScale: scale, aInstAnchor: anchor, aInstRotCS: [1, 0], aInstDepth: depth, aInstTintBits: 5, aInstTexId: 0,
      aInstTileInv: [0, 0], aInstTileOff: [0, 0], aInstShadow: shadow, aInstLight: [0, 0, 2, fade] },
    {
      uTexLut: frameTable(64, 64, { trim: CARD_TRIM, base }), uLampTiles: cardTiles(),
      uniforms: { uSunK: [0, 0, 0, HEIGHT_SCALE_Y], uGroundInvScaleY: 1 / GROUND_SCALE_Y, uTileWorld: [0, 0, 0, 0], uCam: [0, 0, 1, 0] },
      ...MATRICES,
      ...resources,
    },
  ).out;
}

/**
 * Where a lamp's card puts the vertex at `q` of its strip (lampCardStrip: q.x across the picture, q.y 0, 0.5, 1 its rows), in
 * CARD_LAMP's floor half: the card stands on its foot (N-530: under the lowest opaque row at anchorY 1, else on its anchor;
 * N-531: moved by the foot's offset; a measured base's edge towards the lamp), faces the lamp, never mirrored; its heights
 * run from the caster's z through the whole picture's (each a row of the picture counted from the lowest row), the middle
 * row where its landing crosses the reach, none past 63/64 of the lamp's height; each lands along the lamp's ray.
 * @returns {{ px: number[], w: number, z: number, local: number[] }} its place in the tile's atlas, its w, height, picture point
 */
function lampCardLanding(q, { xy = [100, 50], scale = [1.5, 1.25], anchor = [0.5, 1], shadow = [1.2, 0, 0, 0], base = [0, 0] } = {}) {
  const [lx, ly, E, reach] = CARD_LAMP;
  const inv = 1 / GROUND_SCALE_Y;
  const atAnchor = Math.abs(anchor[1] - 1) >= 1e-3;
  const footRow = atAnchor ? anchor[1] * 64 : CARD_TRIM[1] + CARD_TRIM[3];
  const zPerRow = (CARD_TRIM[3] * Math.abs(scale[1]) / HEIGHT_SCALE_Y) * shadow[0];
  let footCol = (anchor[0] + shadow[1]) * 64;
  const foot = [xy[0] + shadow[1] * 64 * scale[0], (xy[1] + (footRow - anchor[1] * 64) * scale[1] + shadow[2] * 64 * scale[1]) * inv];
  const toLamp = () => {
    const d = Math.sqrt((lx - foot[0]) ** 2 + (ly - foot[1]) ** 2);
    return [(lx - foot[0]) / d, (ly - foot[1]) / d];
  };
  if (base[0] >= 1) {
    // A measured base (frameBase.js lutBaseFloats: its column + 1, its radius): an ellipse, the card on its edge towards
    // the lamp; its centre on the anchor (N-530), else one depth radius north of the lowest row over the base's column.
    const rx = Math.abs(base[1]) * Math.abs(scale[0]);
    const ry = 0.6 * base[1] * Math.abs(scale[1]);
    if (!atAnchor) {
      footCol = base[0] - 1 + shadow[1] * 64;
      foot[1] -= ry;
    }
    foot[0] = xy[0] + (footCol - anchor[0] * 64) * scale[0];
    const u = toLamp();
    const edge = Math.sqrt(rx * rx * u[0] * u[0] + ry * ry * u[1] * u[1]);
    foot[0] += u[0] * edge;
    foot[1] += u[1] * edge;
  }
  const dir = toLamp();
  const across = dir[1] >= 0 ? [dir[1], -dir[0]] : [-dir[1], dir[0]];
  const col = (CARD_TRIM[0] + q[0] * CARD_TRIM[2] - footCol) * scale[0];
  const p = [foot[0] + col * across[0], foot[1] + col * across[1]];
  const top = E * (1 - 1 / 64);
  const zA = Math.min(shadow[3], top);
  const zB = Math.min(shadow[3] + zPerRow, top);
  const zR = Math.min(Math.max(E * (1 - Math.sqrt((p[0] - lx) ** 2 + (p[1] - ly) ** 2) / reach), zA), zB);
  const z = q[1] < 0.25 ? zA : q[1] < 0.75 ? zR : zB;
  const land = lampLanding(p[0], p[1], z, lx, ly, E, new Float64Array(2));
  const tuv = lampPanoUv(land[0] - lx, land[1] - ly, reach, new Float64Array(2));
  return {
    px: [CARD_RECT[1] + tuv[0] * CARD_RECT[3], CARD_RECT[2] + tuv[1] * CARD_RECT[3]],
    w: Math.max(E - z, E / 64) / E,
    z,
    local: [q[0], 1 - (z - shadow[3]) / zPerRow],
  };
}

/** A caster record's code as a row's depth float carries it (DX-CASTER: -(code + 1)): its kinds and its opacity in 255ths. */
const casterCode = (sunKind, lampKind, opacity) => -((sunKind | (lampKind << 3) | (opacity << 7)) + 1);

test('N-413: the lamps\' map takes each stamp row\'s fade (its light\'s w) out of the caster\'s opacity, cards and columns', () => {
  // The cards' WGSL form runs: a caster of no record of its own (opacity 1) and one whose record takes out 128 / 255 of the
  // light, each under its light's fade, clamped to 0..1 (vColor.g, the map's texel's opacity).
  const shadow = readEngineShader('instancedSpriteShadow.wgsl');
  const cards = lampMapWgsl(shadow);
  for (const [depth, opacity] of [[0, 1], [casterCode(1, 1, 128), 128 / 255]]) {
    for (const fade of [0.4, 1.7]) {
      near(lampRow(cards, { aQuad: [0, 0.5] }, { depth, fade }).vColor, [1, opacity * Math.min(fade, 1), 1, 1], `a card, opacity ${opacity}, fade ${fade}`, 1e-6);
    }
  }
  // A render's column (lampMapColumnsWgsl): a caster set to cast its solid (lamp kind 2), every texel opaque and 40 px high
  // on its twin page (the maps table's window at its frame's own texels), the same fade.
  const units = 40 * HEIGHT_UNITS;
  const twin = new Float32Array(8 * 8 * 4);
  for (let t = 0; t < 64; t++) twin.set([Math.floor(units / 256) / 255, (units % 256) / 255, 127 / 255, 127 / 255], t * 4);
  const maps = {
    uTexture: wgslTexture(8, 8, new Float32Array(8 * 8 * 4).fill(1)),
    uMaps: wgslTexture(8, 8, twin),
    uMapsLut: wgslTexture(1, 1, new Float32Array([0, 0, MAPS_TWIN | MAPS_HEIGHTS, 0])),
  };
  const columns = lampMapColumnsWgsl(shadow);
  const cell = { aCell: [0.25, 0.25, 0.5, 0], aBlock: [0, 0, 1, 0] };
  near(lampRow(columns, cell, { depth: casterCode(0, 2, 128), fade: 0.4 }, maps).vColor, [1, (128 / 255) * 0.4, 1, 1], 'a column, faded', 1e-6);
  near(lampRow(columns, cell, { depth: casterCode(0, 2, 255), fade: 1.7 }, maps).vColor, [1, 1, 1, 1], 'a column, its fade clamped', 1e-6);
  // The GLSL twins (WebGL): the row's light and the colour it goes out in; their arithmetic is the WGSL's, run above.
  for (const src of [lampMapVertex, lampMapColumnsVertex].map((f) => f(readEngineShader('instancedSpriteShadow.vert.glsl')))) {
    const d = glslDeclarations(src);
    assert.deepEqual([d.in.aInstLight, d.out.vColor], ['vec4', 'vec4']);
  }
});

// N-530 (the owner, 2026-12-08): a lamp's card stands as the sun's does (sunShadowMap.test.js): on the lowest opaque row at
// anchorY 1, else on its anchor, its height still the whole picture's, each height's row counted from the lowest row.
test('N-530: the lamps\' card stands on its anchor unless anchorY is 1, the whole picture standing', () => {
  // The cards' WGSL form (lampMapWgsl) runs; lampCardLanding says where each of its strip's vertices goes.
  const wgsl = lampMapWgsl(readEngineShader('instancedSpriteShadow.wgsl'));
  const measured = new Float32Array(2);
  lutBaseFloats({ cx: 30, rx: 6 }, measured, 0);
  const card = (row, what) => {
    for (const q of [[0, 0], [1, 0.5], [0.5, 1]]) {
      const out = lampRow(wgsl, { aQuad: q }, row);
      const { px, w, z, local } = lampCardLanding(q, row);
      // Drawn with w (E-374: its clip z keeps the point nearest the lamp's height).
      near(out.position, [px[0] * w, px[1] * w, (64 * w - 1) / 63, w], `${what}, q ${q}: its place in the tile`);
      near(out.vSunZ, z, `${what}, q ${q}: its height`);
      // The picture's point it draws: its row from the lowest row, the whole picture over the card's height.
      near(out.vLocal, local, `${what}, q ${q}: its picture point`, 1e-4);
    }
  };
  card({}, 'anchorY 1: on the lowest opaque row');
  card({ anchor: [0.5, 0.5] }, 'anchorY 0.5: on the anchor');
  // N-531: setSprite's anchorX, anchorY without a frame move the foot and the column over it.
  card({ shadow: [1.2, 0.1, -0.05, 0] }, 'a foot offset');
  // DX-WORLD3D 1c: a caster 10 px up stands its card from there.
  card({ shadow: [1.2, 0, 0, 10] }, 'a caster above the floor');
  // A measured base: on its edge towards the lamp, its centre one radius north of the lowest row, or on the anchor.
  card({ base: Array.from(measured) }, 'a measured base');
  card({ base: Array.from(measured), anchor: [0.5, 0.5] }, 'a measured base on the anchor');
  // The GLSL twin (WebGL): its interface; its arithmetic is the WGSL's, run above.
  const glsl = glslDeclarations(lampMapVertex(readEngineShader('instancedSpriteShadow.vert.glsl')));
  assert.deepEqual([glsl.in.aQuad, glsl.in.aInstAnchor, glsl.in.aInstShadow, glsl.uniform.uSunK, glsl.uniform.uLampTiles], ['vec2', 'vec2', 'vec4', 'vec4', 'sampler2D']);
  assert.deepEqual([glsl.out.vSunZ, glsl.out.vTileUvW, glsl.out.vLocal], ['float', 'vec3', 'vec2']);
});
