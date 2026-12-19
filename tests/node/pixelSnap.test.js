// N-699: the snap is checked by where the programs draw, not by how their lines are written: the WGSL forms run on the CPU
// (tests/helpers/spriteRun.mjs: a sprite's mainVert for one corner; the particles' world point through wgslCall) under a
// camera at a fractional zoom and place, against snapLikeShader below; WebGL has no CPU run, so the GLSL twins are held by
// what they declare (their call takes the same squareTest of pixelSnap.js as the WGSL's), and by GLSL's own rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyParticleSnap, applyPixelSnap, particleSnapGlsl, particleSnapWgsl, particleUnsnapGlsl, particleUnsnapWgsl, pixelSnapGlsl, pixelSnapWgsl,
} from '../../src/render/pixelSnap.js';
import { pixelDepthTerms, pixelDepthWgsl } from '../../src/render/pixelDepth.js';
import { readEngineShader } from './engineShaderSources.mjs';
import { glslDeclarations } from '../helpers/glslDeclarations.mjs';
import { IDENTITY, spriteVertexRun, wgslCall } from '../helpers/spriteRun.mjs';

const read = readEngineShader;
const count = (s, part) => s.split(part).length - 1;

/** weedSnapXY as the shaders write it (column-major mat3: m[col][row]), in float64. */
function snapLikeShader(m, v, at = 0) {
  const px = m[0][0] * v[0] + m[1][0] * v[1] + m[2][0];
  const py = m[0][1] * v[0] + m[1][1] * v[1] + m[2][1];
  const dx = Math.floor(px + 0.5 - at) + at - px;
  const dy = Math.floor(py + 0.5 - at) + at - py;
  const det = m[0][0] * m[1][1] - m[1][0] * m[0][1];
  return [v[0] + (m[1][1] * dx - m[1][0] * dy) / det, v[1] + (m[0][0] * dy - m[0][1] * dx) / det];
}

// ---- N-699: the runs ----

/** The camera these runs draw under (pixiWorker: a = d = zoom, tx = -cameraX · zoom), column-major, at a fractional zoom. */
const ZOOM = 1.45;
const CAMERA = [1000.37, 500.21];
const M = [[ZOOM, 0, 0], [0, ZOOM, 0], [-CAMERA[0] * ZOOM, -CAMERA[1] * ZOOM, 1]];
const MATRICES = { globalUniforms: { uProjectionMatrix: IDENTITY, uWorldTransformMatrix: M.flat() }, localUniforms: { uTransformMatrix: IDENTITY, uColor: [1, 1, 1, 1] } };
/** A world point on the stage (M's px). */
const onStage = (v) => [M[0][0] * v[0] + M[1][0] * v[1] + M[2][0], M[0][1] * v[0] + M[1][1] * v[1] + M[2][1]];
/** The runs are float32 near 1000 world px: a stage px within this. */
const EPS = 2e-3;
const near = (a, b, what) => [0, 1].forEach((k) => assert.ok(Math.abs(a[k] - b[k]) <= EPS, `${what}: ${a} vs ${b}`));
/** How far a stage coordinate is from the pixel grid's corners (0) or its middles (`at` 0.5). */
const offGrid = (x, at = 0) => Math.abs(x - at - Math.round(x - at));

/** A 10 x 20 frame's corner `quad` (its top left at aInstXY) on the stage, turned by `rotCS` ((cos, sin), or a shear's). */
function spriteCorner(source, quad, rotCS = [1, 0], instance = {}) {
  const out = spriteVertexRun(source, { aInstXY: ORIGIN, aQuad: quad, aInstRotCS: rotCS, ...instance }, { resources: MATRICES });
  return out.position.slice(0, 2);
}
const ORIGIN = [1003.7, 507.45];
/** The frame's corner (1, 1) from its origin, turned or sheared as instancedSprite.wgsl does. */
const spun = (c, s) => [10 * c - 20 * s, 10 * s + 20 * c];
const sheared = (s) => [10 + 20 * s, 20];
const plus = (a, b) => [a[0] + b[0], a[1] + b[1]];

test('N-271, N-302: the sprite sources snap their drawn corners (axis-aligned) or origin, and keep aInstXY true', () => {
  const vert = pixelSnapGlsl(read('instancedSprite.vert.glsl'));
  const d = glslDeclarations(vert);
  assert.deepEqual([d.functions.weedSnapXY, d.functions.weedSnapWorld, d.uniform.uWorldTransformMatrix, d.uniform.uTransformMatrix], ['vec2', 'vec2', 'mat3', 'mat3']);
  assert.equal(count(vert, 'vec2 weedSnapXY(vec2 v, float at)'), 1);
  // N-699: kept pin: GLSL ES calls only a function declared above the call; WGSL's order is free (the run below).
  assert.ok(vert.indexOf('vec2 weedSnapWorld') < vert.indexOf('void main()'), 'the functions come before main');

  // The WGSL runs. An axis-aligned sprite (or one turned less than SNAP_SQUARE_SIN) puts each corner on the stage's
  // pixel grid; a turned or sheared one its origin, its shape kept.
  const wgsl = pixelSnapWgsl(read('instancedSprite.wgsl'));
  for (const [what, rot] of [['unturned', [1, 0]], ['turned under 1e-4', [1, 5e-5]]]) {
    for (const quad of [[0, 0], [1, 1]]) {
      const at = spriteCorner(wgsl, quad, rot);
      assert.ok(offGrid(at[0]) <= EPS && offGrid(at[1]) <= EPS, `${what}, corner ${quad}: on the grid (${at})`);
      near(at, onStage(snapLikeShader(M, plus(ORIGIN, quad[0] ? [10, 20] : [0, 0]))), `${what}, corner ${quad}`);
    }
  }
  // The nearest grid point, wherever on its pixel the corner falls (a stage px of 1.45 world px swept in eighths).
  for (let k = 0; k < 8; k++) {
    const xy = [ORIGIN[0] + (k * 1.45) / 8, ORIGIN[1] - (k * 1.45) / 8];
    near(spriteCorner(wgsl, [0, 0], [1, 0], { aInstXY: xy }), onStage(snapLikeShader(M, xy)), `the corner at ${xy}`);
  }
  const [c, s] = [Math.cos(0.3), Math.sin(0.3)];
  const origin = snapLikeShader(M, ORIGIN);
  near(spriteCorner(wgsl, [0, 0], [c, s]), onStage(origin), 'turned: the origin on the grid');
  near(spriteCorner(wgsl, [1, 1], [c, s]), onStage(plus(origin, spun(c, s))), 'turned: the corner off it, the shape kept');
  near(spriteCorner(wgsl, [1, 1], [1.5, 0.2]), onStage(plus(origin, sheared(0.2))), 'sheared: the same');
  assert.ok(offGrid(spriteCorner(wgsl, [1, 1], [c, s])[0]) > 0.01, 'a turned corner is not snapped');
  // aInstXY keeps the true place: pixel depth's foot, made from the snapped source, is the unsnapped y's.
  const terms = Array.from(pixelDepthTerms(new Float32Array(4), 0.5, 0.8, 100, 600));
  const depth = spriteVertexRun(pixelDepthWgsl(wgsl), { aInstXY: ORIGIN }, { uniforms: { uDepth: terms }, resources: MATRICES });
  assert.ok(Math.abs(depth.vDepthFoot[0] - ORIGIN[1] * terms[0]) <= 1e-3, `pixel depth's foot: ${depth.vDepthFoot[0]}`);

  assert.throws(() => pixelSnapGlsl('void main() {}'), /pixel snap/);
});

/**
 * A particle's corner in the world as a snapped particle WGSL places it: mainVert's `world`, its expression run on its own
 * through wgslCall (the particle's evaluation before it needs a ring), over the locals it reads.
 */
function particleWorld(wgsl, center, local, c, s) {
  const line = wgsl.split('\n').find((l) => l.trim().startsWith('let world = '));
  assert.ok(line, 'the particle WGSL sets its world point');
  const expression = line.trim().slice('let world = '.length, -1);
  return wgslCall(wgsl, expression, { center, local, c, s }, { returns: 'vec2<f32>', resources: MATRICES });
}

test('the particles snap as the sprites do: the corners of an unturned one, the middle of a turned one to the middle of a pixel', () => {
  const corner = [3, -2];
  for (const corners of [true, false]) {
    const d = glslDeclarations(particleSnapGlsl(read('gpuParticle.vert.glsl'), corners));
    assert.deepEqual([d.functions.weedSnapXY, d.functions.weedSnapWorld], ['vec2', 'vec2'], `GLSL, corners ${corners}`);
    const wgsl = particleSnapWgsl(read('gpuParticle.wgsl'), corners);
    // Unturned: its corner on the grid (with pixelSnapCorners), else its middle in the middle of a pixel.
    const unturned = onStage(particleWorld(wgsl, ORIGIN, corner, 1, 0));
    const middle = onStage(plus(particleWorld(wgsl, ORIGIN, corner, 1, 0), [-corner[0], -corner[1]]));
    if (corners) assert.ok(offGrid(unturned[0]) <= EPS && offGrid(unturned[1]) <= EPS, `unturned: its corner on the grid (${unturned})`);
    else assert.ok(offGrid(middle[0], 0.5) <= EPS && offGrid(middle[1], 0.5) <= EPS, `pixelSnapCorners false: its middle (${middle})`);
    // Turned: its middle in the middle of a pixel, its corner turned about it.
    const [c, s] = [0.8, 0.6];
    const world = particleWorld(wgsl, ORIGIN, corner, c, s);
    const turned = [corner[0] * c - corner[1] * s, corner[0] * s + corner[1] * c];
    near(onStage(world), onStage(plus(snapLikeShader(M, ORIGIN, 0.5), turned)), `turned, corners ${corners}`);
  }
});

test('DX-GPUDECALS: the particles\' snap undone gives back the source as it was, either way of corners; a source without it is kept', () => {
  const vert = read('gpuParticle.vert.glsl');
  const wgsl = read('gpuParticle.wgsl');
  for (const corners of [true, false]) {
    assert.equal(particleUnsnapGlsl(particleSnapGlsl(vert, corners)), vert);
    assert.equal(particleUnsnapWgsl(particleSnapWgsl(wgsl, corners)), wgsl);
  }
  assert.equal(particleUnsnapGlsl(vert), vert);
  assert.equal(particleUnsnapWgsl(wgsl), wgsl);
});

test('N-271: applyPixelSnap changes the backend\'s sprite and particle sources once', () => {
  const gl = { spriteVert: read('instancedSprite.vert.glsl'), gpuParticleVert: read('gpuParticle.vert.glsl'), sprite: 'untouched' };
  applyPixelSnap(gl, false);
  applyPixelSnap(gl, false);
  applyParticleSnap(gl, false);
  assert.equal(count(gl.spriteVert, 'vec2 weedSnapXY('), 1);
  assert.equal(count(gl.gpuParticleVert, 'vec2 weedSnapXY('), 1);
  assert.equal(gl.sprite, 'untouched');
  const gpu = { sprite: read('instancedSprite.wgsl'), gpuParticle: read('gpuParticle.wgsl') };
  applyPixelSnap(gpu, true);
  applyParticleSnap(gpu, true);
  assert.equal(count(gpu.sprite, 'fn weedSnapXY('), 1);
  assert.equal(count(gpu.gpuParticle, 'fn weedSnapXY('), 1);
});

test('N-271: the snap lands on the grid the packs used, and on whole pixels under a turned camera', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 2000; i++) {
    const zoom = 0.25 + rand() * 3.75;
    const cam = [rand() * 20000, rand() * 9000];
    const v = [cam[0] + rand() * 1500, cam[1] + rand() * 900];
    // The camera's transform (pixiWorker: a = d = zoom, tx = -cameraX * zoom): column-major.
    const m = [[zoom, 0, 0], [0, zoom, 0], [-cam[0] * zoom, -cam[1] * zoom, 1]];
    const s = snapLikeShader(m, v);
    for (let k = 0; k < 2; k++) {
      const packs = Math.round((v[k] - cam[k]) * zoom) / zoom + cam[k];
      assert.ok(Math.abs(s[k] - packs) < 1e-6, `axis ${k}: ${s[k]} vs ${packs}`);
    }
  }
  const rot = 0.4;
  const z = 1.7;
  const m = [[z * Math.cos(rot), z * Math.sin(rot), 0], [-z * Math.sin(rot), z * Math.cos(rot), 0], [312.25, -97.6, 1]];
  for (let i = 0; i < 200; i++) {
    const s = snapLikeShader(m, [rand() * 900, rand() * 600]);
    const px = m[0][0] * s[0] + m[1][0] * s[1] + m[2][0];
    const py = m[0][1] * s[0] + m[1][1] * s[1] + m[2][1];
    assert.ok(Math.abs(px - Math.round(px)) < 1e-6 && Math.abs(py - Math.round(py)) < 1e-6);
  }
});

// A turned dot 1.2 px wide, as a blast's debris at its smallest. Its middle in the middle of a pixel covers that pixel at
// every angle and place; on the corner of four it covered none of them seven times in ten, and all four the rest.
test('a turned particle about a pixel wide always draws one pixel', () => {
  const half = 0.6;
  const m = [[1, 0, 0], [0, 1, 0], [-40.37, -12.81, 1]];
  const pixelsOf = (v, angle, at) => {
    const [x, y] = snapLikeShader(m, v, at);
    const [cx, cy, c, s] = [x + m[2][0], y + m[2][1], Math.cos(angle), Math.sin(angle)];
    let covered = 0;
    for (let py = Math.floor(cy) - 2; py <= cy + 2; py++) {
      for (let px = Math.floor(cx) - 2; px <= cx + 2; px++) {
        const [dx, dy] = [px + 0.5 - cx, py + 0.5 - cy];
        if (Math.abs(dx * c + dy * s) <= half && Math.abs(dy * c - dx * s) <= half) covered++;
      }
    }
    return covered;
  };
  const onCorners = new Set();
  for (let i = 0; i < 500; i++) {
    const v = [60 + i * 0.173, 30 + i * 0.091];
    assert.equal(pixelsOf(v, i * 0.37, 0.5), 1);
    onCorners.add(pixelsOf(v, i * 0.37, 0));
  }
  assert.deepEqual([...onCorners].sort(), [0, 4], 'what the corner did');
});

// N-302: a floor of 16 px pieces edge to edge at zoom 1.2 (19.2 px on screen). Each piece's left edge is its origin, its
// right edge its origin plus 16. Origins rounded alone leave a column every fifth piece (a 0.8 px gap swallows a pixel
// centre); corners rounded put both sides of a shared edge on the same pixel.
test('N-302: corners on the grid leave no seam between pieces edge to edge at a fractional zoom, origins alone did', () => {
  for (const zoom of [1.2, 1.3, 1.45, 2.7]) {
    const cam = 1000.37;
    const m = [[zoom, 0, 0], [0, zoom, 0], [-cam * zoom, 0, 1]];
    const stageX = (x) => m[0][0] * x + m[2][0];
    const covered = (left, right) => {
      // Pixels whose centres a span covers, as the rasterizer fills them: [ceil(left - 0.5), ceil(right - 0.5)).
      const set = new Set();
      for (let p = Math.ceil(left - 0.5); p < Math.ceil(right - 0.5); p++) set.add(p);
      return set;
    };
    const holes = (corners) => {
      const all = new Set();
      let lo = Infinity;
      let hi = -Infinity;
      for (let c = 0; c < 60; c++) {
        const [l, r] = corners(1000 + c * 16);
        for (const p of covered(stageX(l), stageX(r))) all.add(p);
        lo = Math.min(lo, Math.ceil(stageX(l) - 0.5));
        hi = Math.max(hi, Math.ceil(stageX(r) - 0.5));
      }
      let n = 0;
      for (let p = lo; p < hi; p++) if (!all.has(p)) n++;
      return n;
    };
    const snap = (x) => snapLikeShader(m, [x, 0])[0];
    const byOrigin = holes((x) => [snap(x), snap(x) + 16]);
    const byCorner = holes((x) => [snap(x), snap(x + 16)]);
    assert.equal(byCorner, 0, `zoom ${zoom}: corners on the grid`);
    if (zoom === 1.2 || zoom === 1.45) assert.ok(byOrigin > 0, `zoom ${zoom}: origins alone left ${byOrigin} holes`);
  }
});

test('N-302: renderer.pixelSnapCorners false snaps every sprite\'s origin, its size on screen kept', () => {
  const gl = { spriteVert: read('instancedSprite.vert.glsl') };
  applyPixelSnap(gl, false, false);
  assert.equal(glslDeclarations(gl.spriteVert).functions.weedSnapWorld, 'vec2', 'GLSL: the snap (its call the WGSL twin\'s, run below)');
  const gpu = { sprite: read('instancedSprite.wgsl') };
  applyPixelSnap(gpu, true, false);
  // An unturned sprite at zoom 1.45: its origin on the grid, its far corner 14.5 x 29 px from it, off the grid; the
  // program applyPixelSnap made, and pixelSnapWgsl's with the corners off.
  for (const [what, wgsl] of [['applyPixelSnap', gpu.sprite], ['pixelSnapWgsl', pixelSnapWgsl(read('instancedSprite.wgsl'), false)]]) {
    const origin = spriteCorner(wgsl, [0, 0]);
    const far = spriteCorner(wgsl, [1, 1]);
    assert.ok(offGrid(origin[0]) <= EPS && offGrid(origin[1]) <= EPS, `${what}: its origin on the grid (${origin})`);
    near([far[0] - origin[0], far[1] - origin[1]], [10 * ZOOM, 20 * ZOOM], `${what}: its size on screen kept`);
  }
});
