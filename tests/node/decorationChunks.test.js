// E-203: the decorations' chunks (src/render/decorationChunks.js). Through a long random game of spawns, despawns, slots
// used again, moves, sortOffsetY and innerZ changes and attachments, fed from the copy's marks frame by frame (a few a
// frame, one by one, and bursts that refile chunks whole), every chunk
// holds exactly the world-owned decorations whose foot is in it, in painter order (foot · DECORATION_Y_SORT_SCALE +
// innerZ, then slot); a view gathers the chunks that can hold its feet, rows from the top, chunks from the left, and so
// every decoration whose foot is in the view, each once.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { DECO_CHUNK_PX, DecorationChunks } from '../../src/render/decorationChunks.js';
import { DecorationCopy } from '../../src/render/decorationCopy.js';
import { DECORATION_Y_SORT_SCALE } from '../../src/util/configDefaults.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;
const W = 6000;
const H = 4000;
const N = 4000;

const keyOf = (i) => (D.y[i] + D.sortOffsetY[i]) * DECORATION_Y_SORT_SCALE + D.innerZ[i];

function checkChunks(chunks) {
  let filed = 0;
  for (let i = 0; i < N; i++) {
    const owned = DecorationChunks.worldOwned(i);
    assert.equal(chunks.chunkOf[i] !== -1, owned, `slot ${i} filed ${chunks.chunkOf[i]}, world-owned ${owned}`);
    if (!owned) continue;
    filed++;
    const foot = D.y[i] + D.sortOffsetY[i];
    const cx = Math.min(chunks.cols - 1, Math.max(0, Math.floor(D.x[i] / DECO_CHUNK_PX)));
    const cy = Math.min(chunks.rows - 1, Math.max(0, Math.floor(foot / DECO_CHUNK_PX)));
    assert.equal(chunks.chunkOf[i], cy * chunks.cols + cx, `slot ${i}'s chunk`);
  }
  assert.equal(chunks.filed, filed);
  for (let c = 0; c < chunks.counts.length; c++) {
    const list = chunks.lists[c];
    for (let k = 1; k < chunks.counts[c]; k++) {
      const a = list[k - 1];
      const b = list[k];
      const ka = keyOf(a);
      const kb = keyOf(b);
      assert.ok(ka < kb || (ka === kb && a < b), `chunk ${c} out of order at ${k}`);
    }
  }
}

test('chunks hold the world-owned decorations by foot, in painter order, through a random game', () => {
  buildPoolScene({ decorations: N, entities: 4, maxAttached: 8, world: [W, H] });
  const copy = new DecorationCopy(N, null);
  const chunks = new DecorationChunks(N, W, H);
  const rnd = mulberry32(0x203c);
  const live = [];
  const frame = () => {
    copy.takeMarks(0);
    chunks.update(copy.changed, copy.changedCount, DecorationChunks.worldOwned);
  };
  // A view gathers every foot in it, each once, in painter order across the chunks (key, then slot), each with its key's
  // float32; gather's cache of a row follows every change to its chunks (the same view checked each frame).
  const out = new Uint32Array(N);
  const outKeys = new Float32Array(N);
  let rnd2 = mulberry32(0x203d);
  const checkViews = (views) => {
    for (let v = 0; v < views; v++) {
      const x0 = rnd2() * W;
      const y0 = rnd2() * H;
      const x1 = x0 + rnd2() * 2500;
      const y1 = y0 + rnd2() * 1500;
      const n = chunks.gather(x0, y0, x1, y1, out, outKeys);
      const got = new Set(out.subarray(0, n));
      assert.equal(got.size, n, 'each once');
      let lastRow = -1;
      for (let k = 0; k < n; k++) {
        const row = Math.floor(chunks.chunkOf[out[k]] / chunks.cols);
        assert.ok(row >= lastRow, 'rows from the top');
        lastRow = row;
        assert.equal(outKeys[k], Math.fround(keyOf(out[k])), `slot ${out[k]}'s key`);
        if (k > 0) {
          const a = keyOf(out[k - 1]);
          const b = keyOf(out[k]);
          assert.ok(a < b || (a === b && out[k - 1] < out[k]), `painter order at ${k}`);
        }
      }
      for (let i = 0; i < N; i++) {
        if (!DecorationChunks.worldOwned(i)) continue;
        const inside = D.x[i] > x0 && D.x[i] < x1 && D.y[i] > y0 && D.y[i] < y1;
        assert.equal(got.has(i), inside, `slot ${i} ${inside ? 'in' : 'out of'} view`);
      }
      // E-203: the same view again, nothing changed between: the same list, and gather says so.
      const again = chunks.gather(x0, y0, x1, y1, out, outKeys);
      assert.equal(again, n, 'the same count');
      assert.equal(chunks.changed, false, 'an unchanged gather says so');
    }
  };

  for (let f = 0; f < 120; f++) {
    // Every 15th frame a burst past the one-by-one path's limit (a field planted, a cut): its chunks refiled whole.
    const changes = f % 15 === 14 ? 900 : 40;
    for (let k = 0; k < changes; k++) {
      const r = rnd();
      if (r < 0.35 || live.length < 50) {
        const i = Decoration.spawn({
          x: rnd() * (W + 400) - 200, y: rnd() * (H + 400) - 200, innerZ: (rnd() * 8) | 0,
          sortOffsetY: rnd() < 0.2 ? rnd() * 300 - 150 : 0, ...(rnd() < 0.1 ? { parent: (rnd() * 4) | 0 } : null),
        });
        if (i >= 0) live.push(i);
      } else if (r < 0.55) {
        const j = (rnd() * live.length) | 0;
        Decoration.despawn(live[j]);
        live[j] = live[live.length - 1];
        live.pop();
      } else if (r < 0.75) {
        Decoration.setPosition(live[(rnd() * live.length) | 0], rnd() * W, rnd() * H);
      } else if (r < 0.85) {
        Decoration.setSortOffsetY(live[(rnd() * live.length) | 0], rnd() * 600 - 300);
      } else if (r < 0.92) {
        Decoration.setInnerZ(live[(rnd() * live.length) | 0], (rnd() * 20 - 10) | 0);
      } else if (r < 0.94) {
        // A mark that files nothing again (a tint), and a move along x inside the chunk (the key stays).
        const a = live[(rnd() * live.length) | 0];
        Decoration.setTint(a, (rnd() * 0xffffff) | 0);
        const x = D.x[a];
        Decoration.setPosition(a, Math.floor(x / DECO_CHUNK_PX) * DECO_CHUNK_PX + rnd() * (DECO_CHUNK_PX - 1), D.y[a]);
      } else {
        // Ties: the same foot as another one.
        const a = live[(rnd() * live.length) | 0];
        const b = live[(rnd() * live.length) | 0];
        Decoration.setPosition(a, D.x[b] + 3, D.y[b]);
        Decoration.setSortOffsetY(a, D.sortOffsetY[b]);
        Decoration.setInnerZ(a, D.innerZ[b]);
      }
    }
    frame();
    checkChunks(chunks);
    rnd2 = mulberry32(0x203d);
    checkViews(3);
  }
  checkViews(50);
  assert.equal(chunks.gather(0, 0, W, H, new Uint32Array(7), new Float32Array(7)), 7, 'stops when out is full');
  Decoration.despawnAll();
  frame();
  assert.equal(chunks.filed, 0, 'despawnAll empties the chunks');
  chunks.clear();
  DecorationPool.despawnAll();
});

test('a mark that changes neither the chunk, the key nor the position leaves the row cache as it is', () => {
  buildPoolScene({ decorations: N, entities: 4, maxAttached: 8, world: [W, H] });
  const copy = new DecorationCopy(N, null);
  const chunks = new DecorationChunks(N, W, H);
  const frame = () => {
    copy.takeMarks(0);
    chunks.update(copy.changed, copy.changedCount, DecorationChunks.worldOwned);
  };
  const a = Decoration.spawn({ x: 100, y: 100 });
  const b = Decoration.spawn({ x: 300, y: 120 });
  frame();
  const out = new Uint32Array(N);
  const outKeys = new Float32Array(N);
  chunks.gather(0, 0, 1000, 1000, out, outKeys);
  const version = chunks.rowVersion[0];
  Decoration.setTint(a, 0x123456);
  Decoration.setAlpha(b, 0.5);
  frame();
  assert.equal(chunks.rowVersion[0], version, 'a tint and an alpha file nothing again');
  assert.equal(chunks.gather(0, 0, 1000, 1000, out, outKeys), 2);
  assert.equal(chunks.changed, false);
  // A move inside the chunk: filed again (the cache's copy of the position follows), and out of the view it leaves.
  Decoration.setPosition(a, 450, 100);
  frame();
  assert.notEqual(chunks.rowVersion[0], version);
  assert.equal(chunks.gather(0, 0, 400, 1000, out, outKeys), 1);
  assert.equal(out[0], b);
  Decoration.despawnAll();
  frame();
  chunks.clear();
  DecorationPool.despawnAll();
});
