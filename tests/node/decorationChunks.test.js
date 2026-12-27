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
  const copy = new DecorationCopy(N, 4);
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

test('a gather says when its list changed: planted, moved or cut in front of a still camera, and one for another as it pans', () => {
  buildPoolScene({ decorations: N, entities: 4, maxAttached: 8, world: [W, H] });
  const copy = new DecorationCopy(N, 4);
  const chunks = new DecorationChunks(N, W, H);
  const out = new Uint32Array(N);
  const outKeys = new Float32Array(N);
  /** A frame at view [x0, x1] x [900, 1100]: what it lists, and whether it says the list changed. */
  const frame = (x0, x1) => {
    copy.takeMarks(0);
    chunks.update(copy.changed, copy.changedCount, DecorationChunks.worldOwned);
    const n = chunks.gather(x0, 900, x1, 1100, out, outKeys);
    return [Array.from(out.subarray(0, n)), chunks.changed];
  };
  const a = Decoration.spawn({ x: 1100, y: 1000 });
  const b = Decoration.spawn({ x: 1400, y: 1000 });
  assert.deepEqual(frame(1000, 1200), [[a], true]);
  assert.deepEqual(frame(1000, 1200), [[a], false]);
  assert.deepEqual(frame(1300, 1500), [[b], true], 'as many, but another');
  assert.deepEqual(frame(1310, 1500), [[b], false], 'the same one');
  const c = Decoration.spawn({ x: 1400, y: 1050 });
  assert.deepEqual(frame(1310, 1500), [[b, c], true], 'planted');
  Decoration.setSortOffsetY(b, 60);
  assert.deepEqual(frame(1310, 1500), [[c, b], true], 'sorted after');
  Decoration.setPosition(c, 1450, 1050);
  assert.deepEqual(frame(1310, 1500)[0], [c, b], 'moved in the view');
  Decoration.setPosition(c, 1600, 1050);
  assert.deepEqual(frame(1310, 1500), [[b], true], 'moved out of it');
  Decoration.despawn(b);
  assert.deepEqual(frame(1310, 1500), [[], true], 'cut');
  assert.deepEqual(frame(1310, 1500), [[], false]);
  Decoration.despawnAll();
});

test('a row of any number of chunks merges whole, by key and then by slot, when it fills its scratch to the last word too', () => {
  const POOL = 2048;
  const out = new Uint32Array(POOL);
  const outKeys = new Float32Array(POOL);
  for (const wide of [1, 2, 3, 5, 8]) {
    for (const total of [1, 5, 1022, 1023, 1024, 1025, 2048]) {
      buildPoolScene({ decorations: POOL, entities: 4, maxAttached: 8, world: [W, H] });
      const copy = new DecorationCopy(POOL, 4);
      const chunks = new DecorationChunks(POOL, W, H);
      const rnd = mulberry32(0x728 + total * 16 + wide);
      // Side by side in `wide` chunks of the second row, their feet on 64 lines: many share a key with one of another chunk.
      const ids = [];
      for (let k = 0; k < total; k++) {
        ids.push(Decoration.spawn({ x: ((k % wide) + rnd()) * DECO_CHUNK_PX, y: DECO_CHUNK_PX + Math.floor(rnd() * 64) * 8 }));
      }
      copy.takeMarks(0);
      chunks.update(copy.changed, copy.changedCount, DecorationChunks.worldOwned);
      const n = chunks.gather(0, 0, W, H, out, outKeys);
      ids.sort((a, b) => keyOf(a) - keyOf(b) || a - b);
      assert.deepEqual(Array.from(out.subarray(0, n)), ids, `${total} in ${wide} chunks`);
      assert.deepEqual(Array.from(outKeys.subarray(0, n)), ids.map((i) => Math.fround(keyOf(i))), `the keys of ${total} in ${wide} chunks`);
      Decoration.despawnAll();
    }
  }
});

test('some infinitely far down hide none of their row, and bring none of another one twice', () => {
  buildPoolScene({ decorations: N, entities: 4, maxAttached: 8, world: [W, H] });
  const copy = new DecorationCopy(N, 4);
  const chunks = new DecorationChunks(N, W, H);
  const lost = () => Decoration.spawn({ x: 1.5 * DECO_CHUNK_PX, y: Infinity });
  const ids = [];
  lost();
  // Eight in each of two chunks of the last row but one, three in each of the last row's.
  for (const cx of [0, 1]) {
    for (let k = 0; k < 11; k++) ids.push(Decoration.spawn({ x: (cx + 0.5) * DECO_CHUNK_PX, y: (k < 8 ? H - 900 : H - 60) + 10 * k }));
  }
  lost();
  copy.takeMarks(0);
  chunks.update(copy.changed, copy.changedCount, DecorationChunks.worldOwned);
  const out = new Uint32Array(N);
  const n = chunks.gather(0, 0, W, 2 * H, out, new Float32Array(N));
  assert.deepEqual(Array.from(out.subarray(0, n)), ids.sort((a, b) => keyOf(a) - keyOf(b) || a - b));
  Decoration.despawnAll();
});

test('a camera past the world\'s edges sees what stands there', () => {
  buildPoolScene({ decorations: N, entities: 4, maxAttached: 8, world: [W, H] });
  const copy = new DecorationCopy(N, 4);
  const chunks = new DecorationChunks(N, W, H);
  const out = new Uint32Array(N);
  for (const [x, y] of [[-3000, 2000], [W + 3000, 2000], [3000, -3000], [3000, H + 3000], [-3000, -3000], [W + 3000, H + 3000]]) {
    const id = Decoration.spawn({ x, y });
    copy.takeMarks(0);
    chunks.update(copy.changed, copy.changedCount, DecorationChunks.worldOwned);
    assert.equal(chunks.gather(x - 500, y - 500, x + 500, y + 500, out, new Float32Array(N)), 1, `one at ${x}, ${y}`);
    assert.equal(out[0], id);
    assert.equal(chunks.gather(x + 500, y + 500, x + 1500, y + 1500, out, new Float32Array(N)), 0, 'and not from farther along');
    Decoration.despawn(id);
  }
  Decoration.despawnAll();
});

test('a mark that changes neither the chunk, the key nor the position leaves the row cache as it is', () => {
  buildPoolScene({ decorations: N, entities: 4, maxAttached: 8, world: [W, H] });
  const copy = new DecorationCopy(N, 4);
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
  // One raised by as much as it sorts lower: the same key in the same chunk, another place.
  assert.equal(chunks.gather(0, 0, 400, 90, out, outKeys), 0);
  Decoration.setPosition(b, 300, 80);
  Decoration.setSortOffsetY(b, 40);
  frame();
  assert.equal(chunks.gather(0, 0, 400, 90, out, outKeys), 1);
  assert.equal(out[0], b);
  Decoration.despawnAll();
  frame();
  chunks.clear();
  DecorationPool.despawnAll();
});

test('one whose place is not a number takes no other with it, one by one and in a burst', () => {
  buildPoolScene({ decorations: N, entities: 4, maxAttached: 8, world: [W, H] });
  const copy = new DecorationCopy(N, 4);
  const chunks = new DecorationChunks(N, W, H);
  const out = new Uint32Array(N);
  const outKeys = new Float32Array(N);
  const frame = () => {
    copy.takeMarks(0);
    chunks.update(copy.changed, copy.changedCount, DecorationChunks.worldOwned);
  };
  const seen = (...view) => Array.from(out.subarray(0, chunks.gather(...view, out, outKeys)));
  for (const others of [3, 1500]) {
    const lost = [Decoration.spawn({ x: 200, y: NaN }), Decoration.spawn({ x: NaN, y: 200 })];
    const ids = [];
    for (let k = 0; k < others; k++) ids.push(Decoration.spawn({ x: 10 + (k % 40) * 10, y: 10 + ((k * 7) % 400) }));
    frame();
    assert.equal(chunks.filed, others + 2);
    const inView = seen(5, 5, 450, 450);
    assert.deepEqual(inView.filter((i) => !lost.includes(i)), ids.sort((a, b) => keyOf(a) - keyOf(b) || a - b), `${others} beside them`);
    // Put somewhere, it shows there.
    Decoration.setPosition(lost[0], 1700, 1700);
    Decoration.setPosition(lost[1], 1710, 1710);
    frame();
    assert.deepEqual(seen(1650, 1650, 1750, 1750), lost);
    Decoration.despawnAll();
    frame();
    assert.equal(chunks.filed, 0);
  }
});
