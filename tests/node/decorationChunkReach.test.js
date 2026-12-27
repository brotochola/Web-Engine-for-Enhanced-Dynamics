// N-141, E-728: a gather keeps every decoration that shows in the view it is asked for, however far from its position it is
// drawn (a tree from its foot, a cloud's shadow), and how far one reaches is no reason to gather the others: each chunk
// (src/render/decorationChunks.js) keeps the largest reach of what it holds (DecorationPool.decorationReach), and the view is
// grown for the rows of chunks with a far-reaching one near it, for no other.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { Decoration } from '../../src/core/decoration.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { DECO_CHUNK_PX, DecorationChunks } from '../../src/render/decorationChunks.js';
import { DecorationCopy } from '../../src/render/decorationCopy.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { installAtlas } from '../helpers/atlas.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

const D = DecorationComponent;
const W = 6000;
const H = 4000;
const N = 3000;
const FRAMES = { tuft: { w: 20, h: 40 }, tree: { w: 200, h: 600 }, dot: { w: 10, h: 10 } };
/** 2 000 px across, drawn around its position: its corner is 1 414.2 px away. */
const HUGE = { texture: 'dot', anchorX: 0.5, anchorY: 0.5, scaleX: 200, scaleY: 200 };
/** In the middle of the world, 1 000 x 500 px: rows of chunks 2 and 3 (1 024 to 2 048), and no tuft of the next ones reaches it. */
const VIEW = [2500, 1500, 3500, 2000];

/** A world with `tufts` tufts over it, in chunks fed by the renderer's copy. gather(x0, y0, x1, y1) is a frame: the slots in view. */
function withField(tufts, fn) {
  installAtlas({ animations: Object.fromEntries(Object.keys(FRAMES).map((name) => [name, 1])), frames: FRAMES });
  buildPoolScene({ decorations: N, entities: 4, maxAttached: 8, world: [W, H] });
  const rnd = mulberry32(0x728);
  for (let k = 0; k < tufts; k++) Decoration.spawn({ x: rnd() * W, y: rnd() * H, texture: 'tuft' });
  const copy = new DecorationCopy(N, 4);
  const chunks = new DecorationChunks(N, W, H);
  const out = new Uint32Array(N);
  const outKeys = new Float32Array(N);
  const gather = (x0, y0, x1, y1) => {
    copy.takeMarks(0);
    chunks.update(copy.changed, copy.changedCount, DecorationChunks.worldOwned);
    return Array.from(out.subarray(0, chunks.gather(x0, y0, x1, y1, out, outKeys)));
  };
  try {
    fn({ gather, chunks, rnd });
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
}

/** Each chunk's largest reach, worked out from the columns of what is filed in it. */
function reachesOf(chunks) {
  const out = new Float32Array(chunks.counts.length);
  for (let i = 0; i < N; i++) {
    const c = chunks.chunkOf[i];
    if (c >= 0) out[c] = Math.max(out[c], Math.ceil(DecorationPool.decorationReach(i)));
  }
  return out;
}

/** The largest of `chunkReach` in each row of chunks. */
const rowsOf = (chunks, chunkReach) => Array.from({ length: chunks.rows }, (_, row) =>
  Math.max(...chunkReach.subarray(row * chunks.cols, (row + 1) * chunks.cols)));

test('a huge decoration that cannot show changes nothing of what is gathered, in the rows it shares with the view too', () =>
  withField(2000, ({ gather }) => {
    const before = gather(...VIEW);
    assert.ok(before.length > 40);
    for (const [x, y] of [[500, 3900], [500, 1800], [5900, 1600], [5900, 3900]]) {
      Decoration.spawn({ ...HUGE, x, y });
      assert.deepEqual(gather(...VIEW), before, `one at ${x}, ${y}`);
    }
  }));

test('one that hangs from an entity is not in the chunks, and grows nothing', () =>
  withField(2000, ({ gather }) => {
    const before = gather(...VIEW);
    Decoration.spawn({ ...HUGE, parent: 2 });
    assert.deepEqual(gather(...VIEW), before);
  }));

test('one is gathered while its edge shows, from any side, past the world\'s edges and sorted far from where it stands', () =>
  withField(500, ({ gather }) => {
    const [x0, y0, x1, y1] = VIEW;
    const listed = (config, view = VIEW) => {
      const id = Decoration.spawn(config);
      const found = gather(...view).includes(id);
      Decoration.despawn(id);
      return found;
    };
    // The top 10 px of a tree whose foot is 590 px under the view; a few px of its side.
    assert.ok(listed({ texture: 'tree', x: 3000, y: y1 + 590 }), 'a tree under the view');
    assert.ok(listed({ texture: 'tree', x: x0 - 95, y: 1900 }), 'beside it, left');
    assert.ok(listed({ texture: 'tree', x: x1 + 95, y: 1900 }), 'and right');
    for (const [x, y] of [[x0 - 990, 1800], [x1 + 990, 1800], [3000, y0 - 990], [3000, y1 + 990], [x0 - 990, y0 - 990], [x1 + 990, y1 + 990]]) {
      assert.ok(listed({ ...HUGE, x, y }), `a huge one at ${x}, ${y}`);
      assert.ok(listed({ ...HUGE, x, y, sortOffsetY: y < 2000 ? 1500 : -1500 }), `sorted 1 500 px from ${x}, ${y}`);
    }
    for (const [x, y] of [[x0 - 1420, 1800], [x1 + 1420, 1800], [3000, y0 - 1420], [3000, y1 + 1420]]) {
      assert.ok(!listed({ ...HUGE, x, y }), `out of reach at ${x}, ${y}`);
    }
    assert.ok(listed({ ...HUGE, x: -950, y: -950 }, [0, 0, 800, 600]), 'off the world\'s corner');
    assert.ok(listed({ ...HUGE, x: W + 950, y: H + 950 }, [W - 800, H - 600, W, H]), 'off the opposite one');
  }));

test('one whose size is not a number hides none of its neighbours', () =>
  withField(500, ({ gather }) => {
    const at = { x: VIEW[0] - 990, y: 1800 };
    const id = Decoration.spawn({ ...HUGE, ...at });
    const broken = Decoration.spawn({ ...HUGE, ...at, scaleX: NaN });
    Decoration.spawn({ ...at, texture: 'tuft' });
    assert.ok(gather(...VIEW).includes(id));
    Decoration.setScaleX(broken, 1);
    Decoration.setScaleX(broken, NaN);
    assert.ok(gather(...VIEW).includes(id));
    Decoration.despawn(broken);
    assert.ok(gather(...VIEW).includes(id));
  }));

test('a still camera notices one that starts or stops reaching the view, and its row is not cached again', () =>
  withField(500, ({ gather, chunks }) => {
    const picture = (name) => SpriteSheetRegistry.getAnimationIndex('bigAtlas', name);
    // 10 x 500 px around a point 400 px under the view, in a row the view does not read.
    const id = Decoration.spawn({ texture: 'dot', anchorX: 0.5, anchorY: 0.5, scaleY: 50, x: 3000, y: VIEW[3] + 400, swaySkew: true, swayAmplitude: 0 });
    const without = gather(...VIEW);
    assert.ok(!without.includes(id));
    const versions = Array.from(chunks.rowVersion);
    const changes = {
      'its sway\'s shear': [() => Decoration.setSwayAmplitude(id, 2), () => Decoration.setSwayAmplitude(id, 0)],
      size: [() => Decoration.setScaleY(id, 90), () => Decoration.setScaleY(id, 50)],
      anchor: [() => Decoration.setAnchorY(id, 1), () => Decoration.setAnchorY(id, 0.5)],
      offset: [() => Decoration.setOffsetY(id, -200), () => Decoration.setOffsetY(id, 0)],
      picture: [() => Decoration.setTextureId(id, picture('tree')), () => Decoration.setTextureId(id, picture('dot'))],
      shear: [() => Decoration.setSkew(id, 2, 0), () => Decoration.setSkew(id, 0, 0)],
    };
    for (const [name, [reach, leave]] of Object.entries(changes)) {
      reach();
      assert.ok(gather(...VIEW).includes(id), `${name}: it reaches the view`);
      assert.ok(chunks.changed, name);
      gather(...VIEW);
      assert.ok(!chunks.changed, `${name}: the next frame is the same`);
      leave();
      assert.deepEqual(gather(...VIEW), without, `${name}: it no longer does`);
      assert.ok(chunks.changed, name);
      gather(...VIEW);
      assert.ok(!chunks.changed, `${name}: the next frame is the same`);
    }
    assert.deepEqual(Array.from(chunks.rowVersion), versions, 'no row changed');
  }));

test('a chunk\'s reach falls when the one that reached farthest goes, moves or shrinks, alone or in a burst', () =>
  withField(2000, ({ gather, chunks, rnd }) => {
    const settled = (what) => {
      gather(0, 0, W, H);
      const want = reachesOf(chunks);
      assert.deepEqual(chunks.chunkReach, want, what);
      assert.deepEqual(Array.from(chunks.rowReach), rowsOf(chunks, want), `${what}: the rows'`);
    };
    /** More changes in the frame than are filed one by one. */
    const burst = () => {
      for (let i = 0, k = 0; k < 600; i++) {
        if (D.active[i] === 0) continue;
        Decoration.setPosition(i, D.x[i], D.y[i] + rnd() - 0.5);
        k++;
      }
    };
    const c = Math.floor(1000 / DECO_CHUNK_PX) * (chunks.cols + 1);
    settled('grass');
    for (const more of [() => {}, burst]) {
      const id = Decoration.spawn({ ...HUGE, x: 1000, y: 1000 });
      more();
      settled('spawned');
      assert.equal(chunks.chunkReach[c], 1415);
      Decoration.setScale(id, 2);
      more();
      settled('shrunk');
      assert.ok(chunks.chunkReach[c] < 60);
      Decoration.setScale(id, 200);
      Decoration.setPosition(id, 5000, 3000);
      more();
      settled('grown and moved');
      assert.ok(chunks.chunkReach[c] < 60);
      Decoration.despawn(id);
      more();
      settled('gone');
      Decoration.despawn(Decoration.spawn({ ...HUGE, x: 1000, y: 1000 }));
      const again = Decoration.spawn({ ...HUGE, x: 1000, y: 1000 });
      gather(0, 0, W, H);
      Decoration.despawn(again);
      assert.equal(Decoration.spawn({ texture: 'tuft', x: 1000, y: 1000 }), again);
      more();
      settled('its slot a tuft\'s');
    }
    chunks.clear();
    assert.equal(Math.max(...chunks.chunkReach, ...chunks.rowReach), 0, 'cleared');
  }));

test('through a random game: all that shows is gathered, and nothing farther from the view than its row of chunks reaches', () =>
  withField(1500, ({ gather, chunks, rnd }) => {
    const live = [];
    for (let i = 0; i < N; i++) if (D.active[i] !== 0) live.push(i);
    const pick = () => live[(rnd() * live.length) | 0];
    const between = (lo, hi) => lo + rnd() * (hi - lo);
    /** One dot in twenty is huge. */
    const size = (texture) => (texture === 'dot' && rnd() < 0.05 ? between(40, 150) : between(0.5, 1.5));
    const change = () => {
      const r = rnd();
      if (r < 0.2 || live.length < 50) {
        const texture = ['tuft', 'tree', 'dot'][(rnd() * 3) | 0];
        const id = Decoration.spawn({
          x: between(-300, W + 300), y: between(-300, H + 300), texture, scaleX: size(texture), scaleY: size(texture),
          sortOffsetY: rnd() < 0.1 ? between(-700, 700) : 0, ...(rnd() < 0.05 ? { parent: (rnd() * 4) | 0 } : null),
        });
        if (id >= 0) live.push(id);
      } else if (r < 0.4) {
        const k = (rnd() * live.length) | 0;
        Decoration.despawn(live[k]);
        live[k] = live[live.length - 1];
        live.pop();
      } else if (r < 0.6) Decoration.setPosition(pick(), between(-300, W + 300), between(-300, H + 300));
      else if (r < 0.8) Decoration.setScale(pick(), size(), size());
      else if (r < 0.85) Decoration.setOffsetX(pick(), between(-200, 200));
      else if (r < 0.9) Decoration.setAnchorY(pick(), rnd());
      else if (r < 0.95) Decoration.setSkew(pick(), between(-1, 1), between(-1, 1));
      else Decoration.setSortOffsetY(pick(), between(-700, 700));
    };
    let reached = 0;
    for (let f = 0; f < 150; f++) {
      // Every 15th frame more changes than are filed one by one.
      for (let k = f % 15 === 14 ? 900 : 1 + ((rnd() * 30) | 0); k > 0; k--) change();
      for (let v = 0; v < 3; v++) {
        const x0 = between(-200, W);
        const y0 = between(-200, H);
        const x1 = x0 + between(200, 2500);
        const y1 = y0 + between(200, 1500);
        const listed = new Set(gather(x0, y0, x1, y1));
        const chunkReach = reachesOf(chunks);
        const rowReach = rowsOf(chunks, chunkReach);
        for (let c = 0; c < chunkReach.length; c++) assert.ok(chunks.chunkReach[c] >= chunkReach[c], `chunk ${c}`);
        for (let i = 0; i < N; i++) {
          if (!DecorationChunks.worldOwned(i)) continue;
          const near = (r) => D.x[i] + r > x0 && D.x[i] - r < x1 && D.y[i] + r > y0 && D.y[i] - r < y1;
          if (near(DecorationPool.decorationReach(i))) {
            assert.ok(listed.has(i), `frame ${f}: slot ${i} shows`);
            if (!near(0)) reached++;
          } else if (!near(rowReach[Math.floor(chunks.chunkOf[i] / chunks.cols)])) {
            assert.ok(!listed.has(i), `frame ${f}: slot ${i} is farther than its row reaches`);
          }
        }
        assert.equal(gather(x0, y0, x1, y1).length, listed.size);
        assert.equal(chunks.changed, false, 'the same view, nothing changed');
      }
    }
    assert.ok(reached > 1000, 'many show from out of the view');
  }));
