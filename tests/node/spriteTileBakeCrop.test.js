import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SpriteRenderer,
  bakeWorldTileToLocalAt,
  packTileOffset01,
  unpackTileOffset01,
} from '../../src/components/spriteRenderer.js';
import { MeshRenderer } from '../../src/components/meshRenderer.js';
import { Transform } from '../../src/components/transform.js';
import { HAS_MESH, HAS_SPRITE } from '../../src/core/entityTypes.js';
import { SPRITE_TILE_MODE } from '../../src/util/configDefaults.js';

// bakeWorldTileToLocal freezes the crop a world-tiled entity shows: the texel under each of its points is the same
// before and after, wherever the sprite's anchor is and whatever offset setTile gave. The uv formulas are the shaders'
// (weedUv in shaderChunks.js, with the emit's tile multipliers): a sprite's local is 0..1 from its quad's corner, a
// mesh's is px from the body's position.

const fract = (v) => v - Math.floor(v);

function setup() {
  for (const C of [Transform, SpriteRenderer, MeshRenderer]) C.initializeArrays(new SharedArrayBuffer(C.getBufferSize(1)), 1);
  Transform.x = new Float32Array([1037]);
  Transform.y = new Float32Array([411]);
}

/** The atlas uv (one axis) at `q` (0..1) across a sprite's quad, as the emit and weedUv make it. */
function spriteUv(axis, q) {
  const S = SpriteRenderer;
  const x = axis === 'x';
  const half = x ? S.boundsHalfW[0] : S.boundsHalfH[0];
  const period = x ? S.repeatX[0] : S.repeatY[0];
  const off = unpackTileOffset01(x ? S.tileOffsetU[0] : S.tileOffsetV[0]);
  if (S.tileMode[0] === SPRITE_TILE_MODE.LOCAL) return fract((q * half * 2) / period + off);
  const world = (x ? Transform.x[0] : Transform.y[0]) + (q - (x ? S.anchorX[0] : S.anchorY[0])) * half * 2;
  return fract(world / period + off);
}

/** The same `local` px from a mesh's body. */
function meshUv(axis, local) {
  const M = MeshRenderer;
  const x = axis === 'x';
  const period = x ? M.repeatX[0] : M.repeatY[0];
  const off = unpackTileOffset01(x ? M.tileOffsetU[0] : M.tileOffsetV[0]);
  const at = M.tileMode[0] === SPRITE_TILE_MODE.LOCAL ? local : (x ? Transform.x[0] : Transform.y[0]) + local;
  return fract(at / period + off);
}

/** Distance of two uvs on the circle: 0.999 and 0.001 are neighbours. */
const apart = (a, b) => Math.min(Math.abs(a - b), 1 - Math.abs(a - b));

test('a baked sprite keeps its crop, with any anchor and offset', () => {
  for (const [anchorX, anchorY] of [[0.5, 1], [0.5, 0.5], [0, 0.25]]) {
    for (const [u0, v0] of [[0, 0], [0.25, 0.6]]) {
      setup();
      const S = SpriteRenderer;
      S.anchorX[0] = anchorX;
      S.anchorY[0] = anchorY;
      S.scaleX[0] = S.scaleY[0] = 1;
      S.boundsHalfW[0] = 24;
      S.boundsHalfH[0] = 40;
      S.repeatX[0] = S.repeatY[0] = 128;
      S.tileMode[0] = SPRITE_TILE_MODE.WORLD;
      S.tileOffsetU[0] = packTileOffset01(u0);
      S.tileOffsetV[0] = packTileOffset01(v0);
      const points = [0, 0.3, 1];
      const uvs = () => points.flatMap((q) => [spriteUv('x', q), spriteUv('y', q)]);
      const before = uvs();
      bakeWorldTileToLocalAt(0, HAS_SPRITE);
      assert.equal(S.tileMode[0], SPRITE_TILE_MODE.LOCAL);
      for (const when of ['baked', 'baked twice']) {
        uvs().forEach((uv, k) => assert.ok(apart(uv, before[k]) < 1e-4,
          `${when}, anchor ${anchorX} ${anchorY}, offset ${u0} ${v0}, value ${k}: ${before[k]} -> ${uv}`));
        bakeWorldTileToLocalAt(0, HAS_SPRITE);
      }
    }
  }
});

test('a baked mesh keeps its crop', () => {
  setup();
  const M = MeshRenderer;
  M.repeatX[0] = 128;
  M.repeatY[0] = 96;
  M.tileMode[0] = SPRITE_TILE_MODE.WORLD;
  M.tileOffsetU[0] = packTileOffset01(0.1);
  const points = [-30, 0, 45];
  const uvs = () => points.flatMap((p) => [meshUv('x', p), meshUv('y', p)]);
  const before = uvs();
  bakeWorldTileToLocalAt(0, HAS_MESH);
  assert.equal(M.tileMode[0], SPRITE_TILE_MODE.LOCAL);
  uvs().forEach((uv, k) => assert.ok(apart(uv, before[k]) < 1e-4, `value ${k}: ${before[k]} -> ${uv}`));
});
