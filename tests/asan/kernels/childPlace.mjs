/**
 * WS-7: pre-render's children passes (wasm/childPlace.c) under ASan. Each case is a compose then a placement on random
 * columns malloc'd at exactly their counts (an entity, a list entry or a row past the last one's bytes is a report): a
 * list of fans of four children (consecutive entities or not), single children and grandchildren, entries past the
 * entities and negative ones; bodies live and not, interpolated; rows of every type, row index entries stale or past the
 * rows; local rotations at the kernel's edges (NaN, past 8 192 rad; past musl's reduction, which hands the entry back and
 * is resumed as the worker does). The ASan kernel and the shipped one must write the same bytes.
 */
import fs from 'node:fs';
import path from 'node:path';

import { firstDifference, rng, snapshot } from '../asanCases.mjs';

const SIZES = [[1, 1, 1], [5, 4, 5], [9, 8, 4], [64, 60, 64], [301, 290, 200], [4096, 4000, 4096]];
const MODE_WIDE = 1;
const MODE_BODIES = 2;
const MODE_SORT_Y = 4;
const FRAMES = 16;

async function placeCase(ctx, seed, entities, listed, rows, mode) {
  const { session } = ctx;
  const { CHILD_PLACE_SLOTS } = await ctx.importRepo('src/wasm/kernelTables.js');
  const wide = (mode & MODE_WIDE) !== 0;
  const cols = {};
  const per = (name, Type, count = entities) => { cols[name] = session.alloc(Type, count, name); };
  per('list', Int32Array, listed);
  per('parent', wide ? Uint32Array : Uint16Array);
  for (const name of ['active', 'drawnApart', 'body', 'mark', 'sInherit']) per(name, Uint8Array);
  for (const name of ['x', 'y', 'rotC', 'rotS', 'z', 'localX', 'localY', 'localRot', 'localZ', 'heldX', 'heldY', 'heldRot',
    'heldZ', 'pX', 'pY', 'pRotC', 'pRotS', 'qX', 'qY', 'qRotC', 'qRotS', 'poseX', 'poseY', 'poseC', 'poseS', 'turn', 'cos',
    'sin', 'locX', 'locY', 'locZ', 'sAnchorX', 'sAnchorY', 'sScaleX', 'sScaleY', 'sFaceC', 'sFaceS']) per(name, Float32Array);
  for (const name of ['heldAt', 'marked', 'back', 'rowOf']) per(name, Int32Array);
  per('eLastTexture', Uint32Array);
  per('results', Int32Array, 8);
  for (const name of ['oX', 'oPy', 'oRotC', 'oRotS', 'oZ', 'oY']) per(name, Float32Array, rows);
  per('oIndex', Int32Array, rows);
  per('oType', Uint8Array, rows);
  per('eFrameW', Uint16Array, FRAMES);
  per('eFrameH', Uint16Array, FRAMES);
  const table = session.alloc(Uint32Array, CHILD_PLACE_SLOTS.length, 'table');
  const values = { held: 3, interpolate: (seed & 1), rows, eFrames: FRAMES, entities };
  const fill = () => {
    const r = rng(seed);
    const none = wide ? 0xffffffff : 0xffff;
    const roots = Math.max(1, entities >> 3);
    for (let e = 0; e < entities; e++) {
      cols.parent[e] = e < roots ? none : r() < 0.6 ? Math.floor(r() * roots) : r() < 0.9 ? Math.floor(r() * e) : none;
      cols.active[e] = r() < 0.95 ? 1 : 0;
      cols.drawnApart[e] = r() < 0.7 ? 1 : 0;
      cols.body[e] = (mode & MODE_BODIES) && r() < 0.3 ? 1 : 0;
      cols.mark[e] = 0;
      cols.sInherit[e] = r() < 0.5 ? 1 : 0;
      const a = (r() * 2 - 1) * Math.PI;
      for (const [name, value] of [['x', r() * 900], ['y', r() * 900], ['rotC', Math.cos(a)], ['rotS', Math.sin(a)], ['z', r() * 4],
        ['localX', r() * 40 - 20], ['localY', r() * 40 - 20], ['localZ', r() < 0.5 ? 0 : 3], ['heldX', r() * 40],
        ['heldY', r() * 40], ['heldZ', 0], ['pX', r() * 900], ['pY', r() * 900], ['pRotC', r() < 0.9 ? Math.cos(a) : 0],
        ['pRotS', r() < 0.9 ? Math.sin(a) : 0], ['qX', r() * 900], ['qY', r() * 900], ['qRotC', Math.cos(a + 0.1)],
        ['qRotS', Math.sin(a + 0.1)], ['sAnchorX', r() < 0.4 ? 0.5 : r()], ['sAnchorY', r() < 0.4 ? 1 : r()],
        ['sScaleX', r() + 0.5], ['sScaleY', r() + 0.5], ['sFaceC', 1], ['sFaceS', 0]]) {
        cols[name][e] = value;
      }
      const edge = r();
      cols.localRot[e] = edge < 0.85 ? a : edge < 0.9 ? NaN : edge < 0.95 ? 12345.5 : 3e6;
      cols.heldRot[e] = r() < 0.5 ? cols.localRot[e] : a * 0.5;
      cols.heldAt[e] = r() < 0.5 ? 3 : 2;
      cols.turn[e] = NaN;
      cols.rowOf[e] = r() < 0.8 ? Math.floor(r() * rows) : r() < 0.5 ? -1 : rows + 2;
      cols.eLastTexture[e] = r() < 0.8 ? Math.floor(r() * (FRAMES + 4)) : 0xffffff;
    }
    // The list: fans of four consecutive children of one parent, then anything (entries past the entities included).
    for (let i = 0; i < listed; i++) {
      const fan = (i >> 2) & 1;
      cols.list[i] = fan ? Math.min(entities - 1, (i & ~3) % entities + (i & 3)) : r() < 0.95 ? Math.floor(r() * entities) : r() < 0.5 ? -1 : entities + 1;
    }
    for (let row = 0; row < rows; row++) {
      cols.oIndex[row] = Math.floor(r() * entities);
      cols.oType[row] = r() < 0.8 ? 0 : r() < 0.5 ? 6 : 3;
      for (const name of ['oX', 'oPy', 'oRotC', 'oRotS', 'oZ', 'oY']) cols[name][row] = r() * 10;
    }
    for (let e = 0; e < entities; e++) if (cols.rowOf[e] >= 0 && cols.rowOf[e] < rows && r() < 0.7) cols.oIndex[cols.rowOf[e]] = e;
    for (let t = 0; t < FRAMES; t++) {
      cols.eFrameW[t] = 8 + Math.floor(r() * 100);
      cols.eFrameH[t] = 8 + Math.floor(r() * 100);
    }
    cols.results.fill(0);
    cols.marked.fill(0);
    cols.back.fill(0);
    CHILD_PLACE_SLOTS.forEach((name, s) => { table[s] = name in values ? values[name] : cols[name].byteOffset; });
  };
  const run = (compose, place) => {
    fill();
    // The worker's calls: the compose, resumed where it hands an angle back, then the placement.
    let e = compose(table.byteOffset, 0, listed, 0, mode & (MODE_WIDE | MODE_BODIES), 0.375);
    while (e < listed) {
      const c = cols.results[5];
      const lr = new Float32Array(Int32Array.of(cols.results[6]).buffer)[0];
      cols.turn[c] = lr;
      cols.cos[c] = Math.cos(lr);
      cols.sin[c] = Math.sin(lr);
      e = compose(table.byteOffset, e, listed, 0, mode & (MODE_WIDE | MODE_BODIES), 0.375);
    }
    const back = place(table.byteOffset, cols.results[0], mode, 0.375, 128);
    return {
      back,
      bytes: Object.values(cols).map((v) => snapshot(v)),
    };
  };
  const got = run(session.fn('place_compose'), session.fn('place_rows'));
  const module = await WebAssembly.compile(fs.readFileSync(path.join(ctx.root, 'src', 'wasm', 'engine.wasm')));
  const { exports } = await WebAssembly.instantiate(module, { env: { memory: session.memory } });
  const want = run(exports.place_compose, exports.place_rows);
  let mismatch = got.back === want.back ? null : `back ${got.back} against ${want.back}`;
  const names = Object.keys(cols);
  for (let k = 0; k < names.length && !mismatch; k++) {
    const at = firstDifference(got.bytes[k], want.bytes[k]);
    if (at >= 0) mismatch = `${names[k]}, byte ${at}`;
  }
  return { calls: 2, rows: listed, mismatch };
}

export default {
  name: 'childPlace',
  sources: ['wasm/childPlace.c'],
  exports: ['place_compose', 'place_rows'],

  async groups({ quick }) {
    return SIZES.map(([entities, listed, rows], s) => ({
      label: `${listed} listed of ${entities} entities, ${rows} rows`,
      cases: [0, MODE_BODIES, MODE_WIDE | MODE_SORT_Y, MODE_WIDE | MODE_BODIES | MODE_SORT_Y].flatMap((mode, m) =>
        Array.from({ length: quick ? 2 : 6 }, (_, i) => ({
          label: `mode ${mode}, world ${i}`,
          run: (ctx) => placeCase(ctx, 1 + s * 1000 + m * 100 + i, entities, listed, rows, mode),
        }))),
    }));
  },
};
