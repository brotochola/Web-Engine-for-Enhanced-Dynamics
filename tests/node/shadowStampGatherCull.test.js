// E-563: a light past the ring walk's budget gathers without a branch on its range and skips the cells of its box that
// lie wholly past it. The casters here sit on and around the stamp grid's cell edges (256 px from the casters' minimum)
// and on the lights' range circles, at the point of each cell of a light's box nearest the light, the lights at cell corners, edges and centres, with budgets above the ring walk's
// (so the gather runs) and with and without maxShadowsPerEntity: the kernel writes what the reference writes, bit for bit.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { stampLightRangeWasm } from '../../src/render/shadowStampClient.js';
import { stampLightRange } from '../reference/shadowStamp.mjs';
import { MAX, rng, setup, specFor } from '../helpers/shadowStampFrames.mjs';
import { GPU_KEYED_CASTER_FLOATS } from '../../src/render/gpuQueueLayout.js';

const CELL = 256;

function edgeFrame(r, k, caps, dst) {
  const sun = dst.sun;
  const floats = GPU_KEYED_CASTER_FLOATS;
  const nSun = Math.min(caps.maxSun, MAX);
  const origin = -100 + k * 37;
  const lights = [];
  for (let i = 0; i < 12; i++) {
    const at = [0, 0.5, 1][i % 3] * CELL;
    const range = [CELL, CELL * 1.5, 400, 300.5][i % 4];
    lights.push({
      x: origin + CELL * (2 + (i % 5)) + at,
      y: origin + CELL * (2 + ((i * 3) % 5)) + [0, 0.5, 1][(i + k) % 3] * CELL,
      intensity: 1,
      rangeSq: range * range,
      maxShadows: 0,
    });
  }
  sun.fill(0, 0, (nSun + 1) * floats);
  for (let c = 0; c < nSun; c++) {
    const b = c * floats;
    let x;
    let y;
    const kind = c % 5;
    if (kind === 4) {
      // The point of a cell of a light's box nearest the light, on its edge or a hair inside: what the skip must not drop.
      const L = lights[(c >> 3) % lights.length];
      const reach = Math.ceil(Math.sqrt(L.rangeSq) / CELL) + 1;
      const x0 = origin + CELL * (Math.floor((L.x - origin) / CELL) + Math.floor(r() * (2 * reach + 1)) - reach);
      const y0 = origin + CELL * (Math.floor((L.y - origin) / CELL) + Math.floor(r() * (2 * reach + 1)) - reach);
      x = Math.min(Math.max(L.x, x0), x0 + CELL - 1e-3);
      y = Math.min(Math.max(L.y, y0), y0 + CELL - 1e-3);
    } else if (kind === 0) {
      // On a cell edge, a hair either side.
      x = origin + CELL * Math.floor(r() * 10) + [-1e-3, 0, 1e-3][c % 3];
      y = origin + r() * CELL * 10;
    } else if (kind === 1) {
      x = origin + r() * CELL * 10;
      y = origin + CELL * Math.floor(r() * 10) + [-1e-3, 0, 1e-3][c % 3];
    } else if (kind === 2) {
      // On a light's range circle, a hair either side.
      const L = lights[c % lights.length];
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(L.rangeSq) * (1 + [-1e-7, 0, 1e-7][c % 3]);
      x = L.x + Math.cos(a) * d;
      y = L.y + Math.sin(a) * d;
    } else {
      x = origin + r() * CELL * 10;
      y = origin + r() * CELL * 10;
    }
    // Caster 0 at the origin and none below it, so the grid's cells start there.
    x = c === 0 ? origin : Math.max(x, origin);
    y = c === 0 ? origin : Math.max(y, origin);
    sun[b] = x;
    sun[b + 1] = y;
    for (let f = 2; f < floats; f++) sun[b + f] = r();
  }
  return {
    nSun,
    lights,
    maxPerLight: [0, 100, 512][k % 3],
    maxPerEntity: k % 2 === 0 ? 0 : 3,
    lightBegin: 0,
    lightStride: 1,
    stampCap: caps.maxStamp,
    stampBase: 0,
  };
}

test('the gather that skips the cells past a light writes what stampLightRange writes', async () => {
  const { caps, dst, b, scratch } = await setup();
  const r = rng(0xce11);
  const stampBytes = new Uint8Array(dst.stamp.buffer, dst.stamp.byteOffset, dst.stamp.byteLength);
  const idxBytes = new Uint8Array(dst.stampLightIdx.buffer, dst.stampLightIdx.byteOffset, dst.stampLightIdx.byteLength);
  let stamped = 0;
  for (let k = 0; k < 24; k++) {
    const f = edgeFrame(r, k, caps, dst);
    const spec = specFor(f, dst, scratch);
    stampBytes.fill(0xa5);
    idxBytes.fill(0xa5);
    const jsCursor = stampLightRange(spec);
    const jsStamp = stampBytes.slice();
    const jsIdx = idxBytes.slice();
    stampBytes.fill(0xa5);
    idxBytes.fill(0xa5);
    const cursor = stampLightRangeWasm(b, spec);
    assert.equal(cursor, jsCursor, `frame ${k}: cursor`);
    assert.equal(stampBytes.findIndex((x, i) => x !== jsStamp[i]), -1, `frame ${k}: stamp rows`);
    assert.equal(idxBytes.findIndex((x, i) => x !== jsIdx[i]), -1, `frame ${k}: light indices`);
    stamped += cursor;
  }
  assert.ok(stamped > 5000, `the frames stamp something (${stamped} rows)`);
});
