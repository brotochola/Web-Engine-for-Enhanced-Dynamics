// N-141: a decoration drawn from its foot (a tree, a wall piece) reaches past its position by up to the far corner of
// its sprite, so a cull that reads one point a decoration misses it at the bottom edge with its top still on screen. How
// far one reaches is DecorationPool.decorationReach: the renderer's chunks grow the view with it (decorationChunkReach.test.js),
// pre-render the parents' cull for the attached ones (decorationParentsWords.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';

import { DecorationComponent } from '../../src/components/decorationComponent.js';
import { DecorationPool } from '../../src/core/decorationPool.js';
import { Decoration } from '../../src/core/decoration.js';
import { SpriteSheetRegistry } from '../../src/core/spriteSheetRegistry.js';
import { DecorationCopy } from '../../src/render/decorationCopy.js';
import { decoAttachedPose } from '../../src/render/decorationGpuSway.js';
import { mulberry32 } from '../bench/microbenchHelpers.mjs';
import { installAtlas } from '../helpers/atlas.mjs';
import { buildPoolScene } from '../helpers/poolScene.mjs';

/** A texture 200 x 600 px for every id the test uses (0 to 7 of its bigAtlas), and a pebble's of 20 x 10 (8). */
function withTextureSize(fn) {
  const frames = Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`tree${k}`, { w: 200, h: 600 }]));
  frames.pebble = { w: 20, h: 10 };
  installAtlas({ animations: Object.fromEntries(Object.keys(frames).map((name) => [name, 1])), frames });
  try {
    return fn();
  } finally {
    SpriteSheetRegistry.clearForSceneUnload();
  }
}

test('N-141: a decoration\'s reach is its sprite\'s far corner from its anchor, plus its draw offset', () =>
  withTextureSize(() => {
    buildPoolScene({ decorations: 64 });
    const i = 5;
    DecorationComponent.textureId[i] = 3;
    DecorationComponent.anchorX[i] = 0.5;
    DecorationComponent.anchorY[i] = 1;
    DecorationComponent.scaleX[i] = -2; // a flip reaches as far
    DecorationComponent.scaleY[i] = 2;
    DecorationComponent.offsetX[i] = 3;
    DecorationComponent.offsetY[i] = 4;
    assert.equal(DecorationPool.decorationReach(i), Math.ceil(Math.sqrt(200 * 200 + 1200 * 1200) + 5));
  }));

test('a shear slides a corner by its slope, its own as well as its sway\'s: both count', () =>
  withTextureSize(() => {
    buildPoolScene({ decorations: 64 });
    // From their foot, 100 px to each side and 600 up.
    const plain = Math.ceil(Math.sqrt(100 * 100 + 600 * 600));
    const at = { x: 1000, y: 1000, texture: 'tree3' };
    const wall = Decoration.spawn(at);
    assert.equal(DecorationPool.decorationReach(wall), plain);
    Decoration.setSkew(wall, -0.5, 0.25);
    assert.equal(DecorationPool.decorationReach(wall), Math.ceil(Math.sqrt((100 + 0.5 * 600) ** 2 + (600 + 0.25 * 100) ** 2)));

    const grass = Decoration.spawn({ ...at, swaySkew: true, sway: false, swayAmplitude: 0.125 });
    Decoration.setSway(grass, true);
    assert.equal(DecorationPool.decorationReach(grass), Math.ceil(Math.sqrt((100 + 0.125 * 600) ** 2 + 600 * 600)));
    Decoration.setSwayAmplitude(grass, -2);
    assert.equal(DecorationPool.decorationReach(grass), Math.ceil(Math.sqrt((100 + 2 * 600) ** 2 + 600 * 600)));
    Decoration.setSway(grass, false);
    assert.equal(DecorationPool.decorationReach(grass), plain, 'one that holds still is not sheared');
  }));

test('a spawn, and every setter that changes it, leaves its reach in its column, up to a whole px', () =>
  withTextureSize(() => {
    buildPoolScene({ decorations: 64, entities: 4, maxAttached: 4 });
    for (const place of [{ x: 100, y: 100 }, { parent: 2 }]) {
      // From its foot, 100 px to each side and 600 up, its top sheared by half of that.
      const id = Decoration.spawn({ ...place, texture: 'tree1', swaySkew: true, swayAmplitude: 0.5 });
      let was = DecorationComponent.reach[id];
      assert.equal(was, Math.ceil(Math.sqrt(400 * 400 + 600 * 600)));
      const changes = {
        'the sway off': () => Decoration.setSway(id, false),
        scaleX: () => Decoration.setScaleX(id, 3),
        scaleY: () => Decoration.setScaleY(id, 2),
        scale: () => Decoration.setScale(id, 1.5),
        anchorX: () => Decoration.setAnchorX(id, 0.9),
        anchorY: () => Decoration.setAnchorY(id, 0.7),
        offsetX: () => Decoration.setOffsetX(id, 50),
        offsetY: () => Decoration.setOffsetY(id, -60),
        'the sway on': () => Decoration.setSway(id, true),
        'its amplitude': () => Decoration.setSwayAmplitude(id, 1),
        skew: () => Decoration.setSkew(id, 3, 0),
        skewX: () => Decoration.setSkewX(id, 0.5),
        skewY: () => Decoration.setSkewY(id, 2),
        picture: () => Decoration.setTextureId(id, SpriteSheetRegistry.getAnimationIndex('bigAtlas', 'pebble')),
      };
      for (const [name, change] of Object.entries(changes)) {
        change();
        const now = DecorationComponent.reach[id];
        assert.notEqual(now, was, name);
        assert.equal(now, DecorationPool.decorationReach(id), name);
        was = now;
      }
      Decoration.setScaleX(id, NaN);
      assert.equal(DecorationComponent.reach[id], 0, 'a size that is not a number');
      DecorationPool.despawn(id);
    }
    const ids = new Int32Array(2);
    assert.equal(Decoration.spawnMany({ x: [50, 60], y: [50, 60], texture: 'tree1', scaleX: [1, 4], scaleY: [1, 4], out: ids }), 2);
    assert.deepEqual(Array.from(ids, (id) => DecorationComponent.reach[id]), [609, 2434], 'a batch, each its own size');
    assert.equal(Decoration.spawnMany({ count: 3, x: 70, y: 70, texture: 'tree1', scaleX: 2, scaleY: 2 }), 3);
    assert.equal(DecorationComponent.reach.filter((r) => r === 1217).length, 3, 'a batch of one size');
  }));

test('the GPU draws no corner of a decoration farther from its position than its reach, whatever its size, turn, shear or sway', () =>
  withTextureSize(() => {
    const N = 400;
    buildPoolScene({ decorations: N });
    const rnd = mulberry32(0x141);
    const between = (lo, hi) => lo + rnd() * (hi - lo);
    const often = (v) => (rnd() < 0.5 ? v : 0);
    for (let i = 0; i < N; i++) {
      Decoration.spawn({
        x: between(0, 4000), y: between(0, 3000), texture: `tree${i % 8}`, scaleX: between(-3, 3), scaleY: between(-3, 3),
        anchorX: between(-0.2, 1.2), anchorY: between(-0.2, 1.2), offsetX: often(between(-90, 90)), offsetY: often(between(-90, 90)),
        rotation: often(between(-4, 4)), skewX: i % 4 === 0 ? between(-2, 2) : 0, skewY: i % 4 === 0 ? between(-2, 2) : 0,
        sway: rnd() < 0.6, swaySkew: rnd() < 0.5, swayAmplitude: between(-0.6, 0.6), swayFrequency: between(0.5, 4),
      });
    }
    const D = DecorationComponent;
    const copy = new DecorationCopy(N);
    const pose = new Float32Array(8);
    // A turn by an angle under 0.08 is drawn as (1, angle): that much longer than a turn.
    const longer = Math.sqrt(1 + 0.08 * 0.08);
    let closest = Infinity;
    for (let t = 0; t < 40; t++) {
      copy.takeMarks(1000 + t * 97);
      for (let i = 0; i < N; i++) {
        decoAttachedPose(copy.u, copy.f, i, copy.clocks, pose);
        const [x, y, c, s] = pose;
        const reach = DecorationPool.decorationReach(i);
        for (let k = 0; k < 4; k++) {
          // The sprite shader's corner (instancedSprite.vert.glsl): turned by the facing, or past 1.005 sheared by it.
          const lx = ((k & 1) - D.anchorX[i]) * 200 * D.scaleX[i];
          const ly = ((k >> 1) - D.anchorY[i]) * 600 * D.scaleY[i];
          const slope = (c - 1.5) / 0.49;
          const ky = slope / (1 - Math.abs(slope));
          const dx = c > 1.005 ? lx + ly * s : lx * c - ly * s;
          const dy = c > 1.005 ? ly + lx * ky : lx * s + ly * c;
          const far = Math.hypot(x + dx - D.x[i], y + dy - D.y[i]);
          assert.ok(far <= reach * longer + 0.01, `slot ${i}, corner ${k} at ${far} px, its reach ${reach}`);
          closest = Math.min(closest, reach - far);
        }
      }
    }
    assert.ok(closest < 1, 'and some corner comes within a px of it');
  }));
