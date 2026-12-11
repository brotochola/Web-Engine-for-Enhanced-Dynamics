// E-610: the engine's solids kernel (wasm/solidSegments.c) takes a solid's edges four at a time in float, from the light,
// and leaves to the double body what float cannot answer. On random solids it must leave the bins, the owners and the flag
// the one-edge-at-a-time kernel (wasm/test/solidSegments.c's f32x4) leaves, bit for bit, where the bounds are tightest: a
// radius on an end or beside it, a light on an edge's line, sizes and worlds over many orders, a NaN end, a rotation that is
// none. The named cases are in solidSegmentsWasm.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';

import { POLAR_BINS } from '../../src/render/visibility/angularSweep.js';
import { mulberry32 } from '../bench/benchMath.js';
import { SHIPPED, createSolidSegmentsKernel } from '../helpers/solidSegmentsKernel.mjs';

const OWNER = 7;
const kernel = await createSolidSegmentsKernel();
const solidByte = kernel.layout.regions.solids.byte;

/** A closed outline of n edges about the origin, round or jagged, either way round, its chain in order or shuffled. */
function randomOutline(rng, n, size) {
  const seg = new Float32Array(kernel.memory.buffer, solidByte, n * 4);
  const chain = new Int32Array(kernel.memory.buffer, solidByte + n * 16, n);
  const turn = rng() < 0.5 ? 1 : -1;
  const jagged = rng() < 0.4;
  const snap = rng() < 0.2;
  const radii = Array.from({ length: n }, () => size * (jagged ? 0.4 + 0.6 * rng() : 1));
  const point = (i) => {
    const a = ((i % n) / n) * Math.PI * 2 * turn;
    const p = [Math.cos(a) * radii[i % n], Math.sin(a) * radii[i % n]];
    return snap ? p.map((v) => Math.round(v * 4) / 4) : p;
  };
  for (let i = 0; i < n; i++) {
    seg.set([...point(i), ...point(i + 1)], i * 4);
    if (rng() < 0.02) seg[i * 4] = NaN;
    chain[i] = i;
  }
  if (rng() < 0.4) {
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [chain[i], chain[j]] = [chain[j], chain[i]];
    }
  }
  return seg;
}

/** The solid's pose and a light near or far from it. */
function randomCall(rng, size) {
  const world = 10 ** (rng() * 6);
  const angle = rng() < 0.1 ? 0 : rng() * Math.PI * 2;
  const stretch = rng() < 0.03 ? rng() * 3 : 1;
  const x = (rng() - 0.5) * world;
  const y = (rng() - 0.5) * world;
  const away = size * 10 ** (rng() * 5 - 2.5);
  const towards = rng() * Math.PI * 2;
  return {
    x, y, c: Math.fround(Math.cos(angle)) * stretch, s: Math.fround(Math.sin(angle)) * stretch,
    offX: rng() < 0.3 ? size * rng() : 0,
    lx: x + Math.cos(towards) * away,
    ly: rng() < 0.1 ? y : y + Math.sin(towards) * away,
    radius: rng() < 0.5 ? (away + size) * 4 : away * 2 * rng() + size * rng(),
  };
}

/** The light on (or almost on) the line of an edge, at times, and its radius the distance of that edge's end, or beside it. */
function onAnEnd(rng, call, seg, n) {
  const o = Math.floor(rng() * n) * 4;
  const place = (u, v) => [call.x + call.c * (call.offX + u) - call.s * v, call.y + call.s * (call.offX + u) + call.c * v];
  const p = place(seg[o], seg[o + 1]);
  const q = place(seg[o + 2], seg[o + 3]);
  if (rng() < 0.5) {
    const t = 10 ** (rng() * 5 - 3);
    call.lx = q[0] + (q[0] - p[0]) * t + (q[1] - p[1]) * t * 1e-3 * (rng() - 0.5);
    call.ly = q[1] + (q[1] - p[1]) * t;
  }
  const dx = q[0] - call.lx;
  const dy = q[1] - call.ly;
  const radius = Math.sqrt(dx * dx + dy * dy) * (1 + (rng() - 0.5) * 10 ** (-3 - rng() * 12));
  if (radius > 0) call.radius = radius;
}

function raster(fn, n, call) {
  kernel.clear(call.radius);
  const hits = fn(kernel.ctxByte, solidByte, solidByte + n * 16, n, call.x, call.y, call.c, call.s, call.offX, 0, call.lx, call.ly,
    call.radius * call.radius, OWNER);
  return { hit: hits > 0, active: kernel.active[0], dist: Float32Array.from(kernel.dist), owner: Int32Array.from(kernel.owner) };
}

/** These edges ([x0, y0, x1, y1], local) as one solid, its chain in order. */
function place(edges) {
  new Float32Array(kernel.memory.buffer, solidByte, edges.length * 4).set(edges.flat());
  new Int32Array(kernel.memory.buffer, solidByte + edges.length * 16, edges.length).set(edges.map((_, i) => i));
  return edges.length;
}

/** Both kernels on these edges agree; returns whether they stamped a bin. */
function sameEdges(edges, call, what) {
  const n = place(edges);
  const one = raster(kernel.fns.f32x4, n, call);
  assert.deepEqual(raster(kernel.fns[SHIPPED], n, call), one, what);
  return one.active === 1;
}

/** A light with an entity beside it, turned: the float placing rounds on every term. */
function nearPose(rng) {
  const angle = rng() * Math.PI * 2;
  const lx = (rng() - 0.5) * 2000;
  const ly = (rng() - 0.5) * 2000;
  return {
    lx, ly, x: lx + (rng() - 0.5) * 200, y: ly + (rng() - 0.5) * 200, c: Math.cos(angle), s: Math.sin(angle), offX: 0, radius: 1000,
  };
}

/** A point given from the light, in the solid's own floats, and those floats back in doubles from the light. */
const toLocal = (call, [u, v]) => {
  const dx = u + call.lx - call.x;
  const dy = v + call.ly - call.y;
  return [Math.fround(call.c * dx + call.s * dy), Math.fround(call.c * dy - call.s * dx)];
};
const fromLight = (call, [u, v]) => [call.x + call.c * u - call.s * v - call.lx, call.y + call.s * u + call.c * v - call.ly];

test('random solids, four edges at a time, leave the bins one at a time leaves, bit for bit', () => {
  const rng = mulberry32(0xe610);
  const seen = { stamped: 0, bins: 0, outOfRange: 0 };
  for (let k = 0; k < 12000; k++) {
    const n = 1 + Math.floor(rng() * 90);
    const size = 10 ** (rng() * 5 - 2);
    const seg = randomOutline(rng, n, size);
    const call = randomCall(rng, size);
    if (rng() < 0.4) onAnEnd(rng, call, seg, n);
    const one = raster(kernel.fns.f32x4, n, call);
    const four = raster(kernel.fns[SHIPPED], n, call);
    assert.deepEqual(four, one, `case ${k}: ${n} edges, ${JSON.stringify(call)}`);
    if (one.active) seen.stamped++;
    if (!one.hit) seen.outOfRange++;
    for (let b = 0; b < POLAR_BINS; b++) if (one.owner[b] === OWNER) seen.bins++;
  }
  assert.ok(seen.stamped > 4000 && seen.bins > 400000 && seen.outOfRange > 500, JSON.stringify(seen));
});

test('ends on every bin edge, half a pixel from the light, in every lane', () => {
  // Long edges: the bin past the near end is within raySegT's slack, so a span a bin longer or shorter shows. One spans two
  // bins (the four take it), the others a sixth of a turn (too many for them).
  const twoBins = (-1.5 * Math.PI * 2) / POLAR_BINS;
  const short = [0.5, 0, 4000 * Math.cos(twoBins), 4000 * Math.sin(twoBins)];
  const opens = [50.5, 86.6, 0.5, 0];
  const closes = [0.5, 0, 50.5, -86.6];
  const away = [0.5, 0, 100.5, 0];
  let stamped = 0;
  for (let k = 0; k < POLAR_BINS; k++) {
    const angle = -Math.PI + (k * Math.PI * 2) / POLAR_BINS;
    for (const nudge of [0, 1e-7, -1e-7, 1e-5, -1e-5, 2e-5, -2e-5]) {
      const call = { x: 0, y: 0, c: Math.cos(angle + nudge), s: Math.sin(angle + nudge), offX: 0, lx: 0, ly: 0, radius: 5000 };
      for (const edge of [short, opens, closes]) {
        for (let lane = 0; lane < 4; lane++) {
          const edges = [away, away, away, away];
          edges[lane] = edge;
          if (sameEdges(edges, call, `bin edge ${k}, ${nudge} rad past it, lane ${lane}`)) stamped++;
        }
      }
    }
  }
  assert.equal(stamped, POLAR_BINS * 7 * 3 * 4);
});

test('rays at the slack of raySegT, four edges a call', () => {
  const rng = mulberry32(0x51ac);
  const { cos, sin } = kernel.tables;
  let kept = 0;
  for (let k = 0; k < 3000; k++) {
    const call = nearPose(rng);
    const edges = [];
    for (let tries = 0; edges.length < 4 && tries < 400; tries++) {
      // An edge whose end a bin's centre ray passes by a ten-thousandth of its length, or almost.
      const b = Math.floor(rng() * POLAR_BINS);
      const t = 20 + rng() * 300;
      const length = 5 + rng() * 80;
      const turn = Math.atan2(sin[b], cos[b]) + 0.3 + rng() * 2.5;
      const over = 1e-4 * length;
      const end = [t * cos[b] - over * Math.cos(turn), t * sin[b] - over * Math.sin(turn)];
      const start = [end[0] - length * Math.cos(turn), end[1] - length * Math.sin(turn)];
      const local = [toLocal(call, start), toLocal(call, end)];
      const [p, q] = local.map((at) => fromLight(call, at));
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const u = (p[0] * sin[b] - p[1] * cos[b]) / (cos[b] * dy - sin[b] * dx);
      if (Math.abs(u - (1 + 1e-4)) > 3e-7) continue;
      const facing = p[0] * q[1] - p[1] * q[0] < 0;
      edges.push(facing ? [...local[0], ...local[1]] : [...local[1], ...local[0]]);
    }
    if (edges.length < 4) continue;
    kept++;
    sameEdges(edges, call, `case ${k}`);
  }
  assert.ok(kept > 2500, `${kept} cases`);
});

test('edges an ulp apart: each bin keeps the nearest', () => {
  const rng = mulberry32(0x0e61);
  let stamped = 0;
  for (let k = 0; k < 3000; k++) {
    const call = nearPose(rng);
    const a = rng() * Math.PI * 2;
    const t = 5 + rng() * 300;
    const half = 1 + rng() * 60;
    const turn = a + Math.PI / 2 + (rng() - 0.5) * 2;
    const mid = [Math.cos(a) * t, Math.sin(a) * t];
    const ends = [
      toLocal(call, [mid[0] + Math.cos(turn) * half, mid[1] + Math.sin(turn) * half]),
      toLocal(call, [mid[0] - Math.cos(turn) * half, mid[1] - Math.sin(turn) * half]),
    ].flat();
    const ulps = () => ends.map((v) => Math.fround(v * (1 + (Math.floor(rng() * 5) - 2) * 6e-8)));
    if (sameEdges([ulps(), ulps(), ulps(), ulps(), ulps(), ulps(), ulps(), ulps()], call, `case ${k}`)) stamped++;
  }
  assert.ok(stamped > 2500, `${stamped} cases`);
});
