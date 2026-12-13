#!/usr/bin/env node
// E-489: sampling a static flowfield, littleCity's way (every agent asks by name each tick) against a handle resolved
// once. Two fields alternating, a 256 x 256 field of 16 px cells, points spread over it and a little outside.
//
//   node tests/bench/staticFlowfieldSampleMicrobench.mjs [--output path] [--calls N]
//
// The handle case runs only where NavGrid has getStaticFlowfieldHandle (after E-489).

import assert from 'node:assert/strict';

import { NavGrid } from '../../src/core/navGrid.js';
import { mulberry32, parseArgs, timeIt, writeReport } from './microbenchHelpers.mjs';

const args = parseArgs();
const OUTPUT = args.output ? String(args.output) : null;
const CALLS = Number(args.calls ?? 4096);
const GRID = 256;
const CELL = 16;

function field(seed) {
  const rnd = mulberry32(seed);
  const vectors = new Int8Array(GRID * GRID * 2);
  for (let i = 0; i < vectors.length; i++) vectors[i] = ((rnd() * 255) | 0) - 127;
  return { gridWidth: GRID, gridHeight: GRID, cellSize: CELL, vectors };
}

NavGrid.registerStaticFlowfield('roads', field(1));
NavGrid.registerStaticFlowfield('sidewalk', field(2));
const NAMES = ['roads', 'sidewalk'];

const rnd = mulberry32(7);
const xs = new Float64Array(CALLS);
const ys = new Float64Array(CALLS);
for (let i = 0; i < CALLS; i++) {
  xs[i] = rnd() * GRID * CELL * 1.05 - 0.025 * GRID * CELL;
  ys[i] = rnd() * GRID * CELL * 1.05 - 0.025 * GRID * CELL;
}

const vec = { x: 0, y: 0 };
let sink = 0;
function byName() {
  for (let i = 0; i < CALLS; i++) {
    NavGrid.requestVectorFromStaticFlowfield(NAMES[i & 1], xs[i], ys[i], vec);
    sink += vec.x + vec.y;
  }
}

const cases = { byName: timeIt('static_flowfield_by_name', byName) };
const hasHandle = typeof NavGrid.getStaticFlowfieldHandle === 'function';
if (hasHandle) {
  const handles = new Int32Array([
    NavGrid.getStaticFlowfieldHandle('roads'),
    NavGrid.getStaticFlowfieldHandle('sidewalk'),
  ]);
  const out = new Float64Array(2);
  function byHandle() {
    for (let i = 0; i < CALLS; i++) {
      NavGrid.sampleStaticFlowfield(handles[i & 1], xs[i], ys[i], out);
      sink += out[0] + out[1];
    }
  }
  // Same answers as the by-name call, every point.
  for (let i = 0; i < CALLS; i++) {
    NavGrid.requestVectorFromStaticFlowfield(NAMES[i & 1], xs[i], ys[i], vec);
    NavGrid.sampleStaticFlowfield(handles[i & 1], xs[i], ys[i], out);
    assert.equal(out[0], vec.x);
    assert.equal(out[1], vec.y);
  }
  cases.byHandle = timeIt('static_flowfield_by_handle', byHandle);
}

const nsPerCall = {};
for (const [k, c] of Object.entries(cases)) {
  nsPerCall[k] = (c.ms * 1e6) / (c.iterations * CALLS);
  console.log(`${k}: ${nsPerCall[k].toFixed(2)} ns a call`);
}
const report = { feature: 'static-flowfield-sample', calls: CALLS, grid: [GRID, GRID], cellSize: CELL, nsPerCall, cases, sink };
if (OUTPUT) writeReport(OUTPUT, report);
