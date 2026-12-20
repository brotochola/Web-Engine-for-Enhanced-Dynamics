import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GPU_SPRITE_FLOATS, GPU_CASTER_FLOATS, GPU_CASTER_LIGHT_FLOAT, GPU_QUEUE_VERSION, GPU_HDR_SPRITE, GPU_HDR_VERSION, GPU_HDR_FLAGS,
  GPU_HDR_GLOW, GPU_HDR_IXUP, GPU_HDR_IXUP_TEX, GPU_HEADER_INTS, GPU_FLAG_KEYED, GPU_INDEXED_SLOT_FLOATS,
  GPU_GLOW_ROW_WORDS, GPU_INDEXED_STATIC_FLOATS, GPU_INDEXED_TEX_ROW, GPU_PACKED_ROW_WORDS, gpuQueueCaps, gpuSpriteRegionFloats,
  GPU_GBUF_FLOATS, computeGpuQueueBufferSize,
  createGpuQueueViews, writeGpuQueueHeader, clearGpuQueueHeader, makePackContext, fillQueueIndices,
} from '../../src/render/gpuQueueLayout.js';
import { GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS } from '../../src/render/gpuPackClient.js';
import {
  INDEXED_SPRITES_MAX_WEBGL, INDEXED_SPRITES_MAX_WEBGPU, indexedSpritesEnabled,
} from '../../src/render/rendererBackend.js';
import {
  writeGpuSpriteRow,
  gatherInstancedRows,
  rewritePackedDepth,
} from '../helpers/gpuQueueReference.mjs';
import { packInstancedRows } from '../reference/gpuPackJs.mjs';

test('gpuQueue SAB views round-trip header and packed rows', () => {
  const lighting = { enabled: true, shadows: true, maxLights: 4, maxShadowCastingLights: 2, maxShadowsPerLight: 3, maxShadowsPerEntity: 1 };
  const caps = gpuQueueCaps(8, lighting, false, false, false, 8, true);
  assert.equal(caps.maxSprites, 8);
  assert.ok(caps.maxStamp >= 2);
  const sab = new ArrayBuffer(computeGpuQueueBufferSize(caps));
  const views = createGpuQueueViews(sab, caps);
  writeGpuQueueHeader(views.header, { sprite: 2, glow: 1 }, 0);
  assert.equal(views.header[GPU_HDR_SPRITE], 2);
  assert.equal(GPU_SPRITE_FLOATS, 15);
  assert.equal(GPU_CASTER_LIGHT_FLOAT, 18);
  assert.equal(GPU_CASTER_FLOATS, 22);
  assert.equal(views.header[GPU_HDR_VERSION], GPU_QUEUE_VERSION);
  // LW-3 (version 10): the shadow rows left for the light slots (lightSlots.js); a buffer holds the sprites' regions alone.
  assert.equal(GPU_QUEUE_VERSION, 11);
  // The sprite region: a keyed frame's instances, a queue row word each, then a slot each.
  assert.equal(views.spriteRows.length, 8 * GPU_PACKED_ROW_WORDS);
  assert.equal(views.spriteSlots.byteOffset, views.spriteRows.byteOffset + 8 * 4);
  assert.equal(views.spriteSlots.length, 8 * GPU_INDEXED_SLOT_FLOATS);
  assert.equal(views.glowU32.byteOffset, views.spriteSlots.byteOffset + 8 * 4, 'the glow region right after them');
  // The glow region: a queue row (a word) a glow row.
  assert.equal(views.glowU32.length, 8);
  views.glowU32[7] = 5;
  assert.equal(views.glowU32[7], 5);
  assert.equal(views.byteLength, sab.byteLength);
});

test('packInstancedRows writes 15 floats and packs tint+alpha', () => {
  const q = {
    count: 2,
    x: new Float32Array([10, 20]),
    y: new Float32Array([1, 2]),
    scaleX: new Float32Array([1, 1]),
    scaleY: new Float32Array([1, 2]),
    rotC: new Float32Array([1, 1]),
    rotS: new Float32Array([0, 0]),
    alpha: new Float32Array([1, 0.5]),
    tint: new Uint32Array([0xffffff, 0x00ff00]),
    textureId: new Uint32Array([3, 4]),
    anchorX: new Float32Array([0.5, 0.25]),
    anchorY: new Float32Array([1, 1]),
    type: new Uint8Array([0, 1]),
    sortKey: new Float32Array([0, 10]),
    alphaCutOff: new Uint8Array([1, 200]),
  };
  const dst = new Float32Array(4 * GPU_SPRITE_FLOATS);
  const dstU32 = new Uint32Array(dst.buffer);
  const ctx = makePackContext(q, { space: 0, depthDenom: 8, worldHeight: 100, type: q.type }, 8);
  const n = packInstancedRows(q, ctx, dst, dstU32, GPU_SPRITE_FLOATS, 8, false);
  assert.equal(n, 2);
  assert.equal(dst[0], 10);
  assert.equal(dst[1], 1);
  assert.equal(dst[10], 3);
  assert.equal(dst.length >= GPU_SPRITE_FLOATS, true);
  const a8 = (0.5 * 255 + 0.5) | 0;
  assert.equal(dstU32[GPU_SPRITE_FLOATS + 9], (((a8 & 255) << 24) | 0x00ff00) >>> 0);
});

test('fillQueueIndices skips glow type 3', () => {
  const type = new Uint8Array([0, 3, 1, 3, 0]);
  const out = new Uint32Array(8);
  const n = fillQueueIndices(type, 5, -1, 3, out);
  assert.equal(n, 3);
  assert.deepEqual(Array.from(out.subarray(0, n)), [0, 2, 4]);
});

test('indexed world pack matches sequential pack', () => {
  const q = {
    count: 2,
    x: new Float32Array([10, 20]),
    y: new Float32Array([1, 2]),
    scaleX: new Float32Array([1, 1]),
    scaleY: new Float32Array([1, 2]),
    rotC: new Float32Array([1, 1]),
    rotS: new Float32Array([0, 0]),
    alpha: new Float32Array([1, 0.5]),
    tint: new Uint32Array([0xffffff, 0x00ff00]),
    textureId: new Uint32Array([3, 4]),
    anchorX: new Float32Array([0.5, 0.25]),
    anchorY: new Float32Array([1, 1]),
    type: new Uint8Array([0, 1]),
    sortKey: new Float32Array([0, 10]),
    alphaCutOff: new Uint8Array([1, 200]),
    tileMulX: new Float32Array([0, 0]),
    tileMulY: new Float32Array([0, 0]),
  };
  const sequential = new Float32Array(2 * GPU_SPRITE_FLOATS);
  const sequentialU32 = new Uint32Array(sequential.buffer);
  const ctx = makePackContext(q, { space: 0, depthDenom: 8, worldHeight: 100, type: q.type }, 8);
  packInstancedRows(q, ctx, sequential, sequentialU32, GPU_SPRITE_FLOATS, 8, false);
  const indexed = new Float32Array(2 * GPU_SPRITE_FLOATS);
  const indexedU32 = new Uint32Array(indexed.buffer);
  const idx = new Uint32Array([0, 1]);
  const ctxI = makePackContext(q, {
    space: 0, depthDenom: 8, worldHeight: 100, type: q.type, indices: idx, indexCount: 2,
  }, 8);
  packInstancedRows(q, ctxI, indexed, indexedU32, GPU_SPRITE_FLOATS, 8, false);
  assert.deepEqual(Array.from(indexed), Array.from(sequential));
});

test('shadow pack writes caster extras', () => {
  const q = {
    count: 1,
    x: new Float32Array([5]),
    y: new Float32Array([6]),
    scaleX: new Float32Array([1]),
    scaleY: new Float32Array([1]),
    rotC: new Float32Array([1]),
    rotS: new Float32Array([0]),
    alpha: new Float32Array([1]),
    tint: new Uint32Array([0xffffff]),
    textureId: new Uint32Array([1]),
    anchorX: new Float32Array([0.5]),
    anchorY: new Float32Array([1]),
    shadowH: new Float32Array([2.5]),
    shadowOffX: new Float32Array([0.1]),
    shadowOffY: new Float32Array([0.2]),
  };
  const dst = new Float32Array(GPU_CASTER_FLOATS);
  const dstU32 = new Uint32Array(dst.buffer);
  const ctx = makePackContext(q, { space: 0, depthDenom: 1 }, 1);
  const n = packInstancedRows(q, ctx, dst, dstU32, GPU_CASTER_FLOATS, 1, true);
  assert.equal(n, 1);
  assert.equal(dst[15], 2.5);
  assert.ok(Math.abs(dst[16] - 0.1) < 1e-6);
  assert.ok(Math.abs(dst[17] - 0.2) < 1e-6);
});

test('writeGpuSpriteRow matches packInstancedRows for one SoA row', () => {
  const q = {
    count: 1,
    x: new Float32Array([12]),
    y: new Float32Array([34]),
    scaleX: new Float32Array([2]),
    scaleY: new Float32Array([3]),
    rotC: new Float32Array([0.8]),
    rotS: new Float32Array([0.6]),
    alpha: new Float32Array([0.25]),
    tint: new Uint32Array([0x112233]),
    textureId: new Uint32Array([7]),
    anchorX: new Float32Array([0.5]),
    anchorY: new Float32Array([1]),
    sortKey: new Float32Array([99]),
    alphaCutOff: new Uint8Array([40]),
    tileMulX: new Float32Array([0.5]),
    tileMulY: new Float32Array([0.25]),
    tileOffsetU: new Uint32Array([32768]),
    tileOffsetV: new Uint32Array([0]),
  };
  const packed = new Float32Array(GPU_SPRITE_FLOATS);
  const packedU32 = new Uint32Array(packed.buffer);
  const ctx = makePackContext(q, { sortKey: q.sortKey, worldHeight: 10000, depthDenom: 2 }, 1);
  packInstancedRows(q, ctx, packed, packedU32, GPU_SPRITE_FLOATS, 1, false);
  const direct = new Float32Array(GPU_SPRITE_FLOATS);
  const directU32 = new Uint32Array(direct.buffer);
  writeGpuSpriteRow(direct, directU32, 0, {
    x: 12, y: 34, sx: 2, sy: 3, ax: 0.5, ay: 1, rc: 0.8, rs: 0.6,
    a: 0.25, tint: 0x112233, tex: 7, invX: 0.5, invY: 0.25,
    u: 32768 * (1 / 65536), v: 0, cut: 40, sk: 99,
  }, { worldHeight: 10000, depthDenom: 2 });
  assert.deepEqual(Array.from(direct), Array.from(packed));
});

test('gatherInstancedRows permutes emit rows and copies shadow extras', () => {
  const src = new Float32Array(3 * GPU_SPRITE_FLOATS);
  src[0] = 10;
  src[GPU_SPRITE_FLOATS] = 20;
  src[2 * GPU_SPRITE_FLOATS] = 30;
  const dst = new Float32Array(2 * GPU_CASTER_FLOATS);
  const shadowQ = {
    shadowH: new Float32Array([1, 2, 3]),
    shadowOffX: new Float32Array([0.1, 0.2, 0.3]),
    shadowOffY: new Float32Array([4, 5, 6]),
  };
  const n = gatherInstancedRows(src, dst, [2, 0], 2, GPU_SPRITE_FLOATS, GPU_CASTER_FLOATS, shadowQ);
  assert.equal(n, 2);
  assert.equal(dst[0], 30);
  assert.equal(dst[GPU_CASTER_FLOATS], 10);
  assert.equal(dst[GPU_SPRITE_FLOATS], 3);
  assert.ok(Math.abs(dst[GPU_SPRITE_FLOATS + 1] - 0.3) < 1e-6);
  assert.equal(dst[GPU_SPRITE_FLOATS + 2], 6);
  assert.equal(dst[GPU_CASTER_LIGHT_FLOAT], 0);
  assert.equal(dst[GPU_CASTER_FLOATS - 1], 0);
  assert.equal(dst[GPU_CASTER_FLOATS + GPU_SPRITE_FLOATS], 1);
});

test('makePackContext reuses the out object', () => {
  const q = {
    count: 1,
    x: new Float32Array([1]),
    y: new Float32Array([2]),
    scaleX: new Float32Array([1]),
    scaleY: new Float32Array([1]),
    rotC: new Float32Array([1]),
    rotS: new Float32Array([0]),
    alpha: new Float32Array([1]),
    tint: new Uint32Array([0xffffff]),
    textureId: new Uint32Array([1]),
    anchorX: new Float32Array([0.5]),
    anchorY: new Float32Array([1]),
    type: new Uint8Array([0]),
  };
  const out = { stale: true, useScreen: true };
  const ctx = makePackContext(q, { space: 0, depthDenom: 4, type: q.type }, 4, out);
  assert.equal(ctx, out);
  assert.equal(ctx.useScreen, false);
  assert.equal(ctx.stale, true);
  const again = makePackContext(q, { space: 0, depthDenom: 8, type: q.type }, 8, out);
  assert.equal(again, out);
});

test('rewritePackedDepth writes painter-order clip Z', () => {
  const dst = new Float32Array(2 * GPU_SPRITE_FLOATS);
  dst[8] = 99;
  dst[GPU_SPRITE_FLOATS + 8] = 99;
  rewritePackedDepth(dst, 2, 3);
  assert.ok(Math.abs(dst[8] - (1 - 1 / 3)) < 1e-6);
  assert.ok(Math.abs(dst[GPU_SPRITE_FLOATS + 8] - (1 - 2 / 3)) < 1e-6);
});

test('the sprite region holds a keyed frame\'s words, a queue row and a slot an instance, with or without caps.indexedSprites', () => {
  const lighting = { enabled: true };
  for (const n of [1, 1000, 1024, 5000, 300000]) {
    // The halos added, so the glow region is there to follow the sprite region.
    const plain = gpuQueueCaps(n, lighting, false, true, false, n, true);
    const caps = gpuQueueCaps(n, lighting, true, true, false, n, true);
    assert.equal(plain.indexedSprites, false);
    assert.equal(caps.indexedSprites, true, 'Pixi\'s batch is told');
    assert.equal(GPU_PACKED_ROW_WORDS + GPU_INDEXED_SLOT_FLOATS, 2);
    assert.equal(gpuSpriteRegionFloats(n), 2 * n, 'two words an instance (17 when it kept room for the 15-float rows, the '
      + 'two streams and the indexed statics nothing writes)');
    for (const c of [plain, caps]) {
      const v = createGpuQueueViews(new ArrayBuffer(computeGpuQueueBufferSize(c)), c);
      // Each instance's queue row (what packKeyedAllByRowWasm writes there, a u32), then its slot.
      assert.equal(v.spriteRows.length, n * GPU_PACKED_ROW_WORDS);
      assert.equal(v.spriteSlots.byteOffset, v.spriteRows.byteOffset + n * 4);
      assert.equal(v.spriteSlots.length, n * GPU_INDEXED_SLOT_FLOATS);
      for (const gone of ['sprites', 'spritesU32', 'spriteStatic', 'spriteStaticU32', 'spriteRowStatics', 'spriteRowStaticsU32']) {
        assert.equal(gone in v, false, `no ${gone} view`);
      }
      assert.equal(v.glow.byteOffset, v.spriteSlots.byteOffset + v.spriteSlots.byteLength, 'the glow region right after');
      assert.equal(v.byteLength, computeGpuQueueBufferSize(c));
    }
    assert.equal(computeGpuQueueBufferSize(caps), computeGpuQueueBufferSize(plain), 'the same bytes');
  }
});

test('E-678: where Pixi packs (pixiPacks), the regions only pre-render\'s pack writes hold nothing; the light caps stay', () => {
  const lighting = { enabled: true, shadows: true, maxLights: 4, maxShadowCastingLights: 2 };
  const pixi = gpuQueueCaps(5000, lighting, false, false, true);
  const pre = gpuQueueCaps(5000, lighting);
  assert.equal(pre.maxPacked, 5000);
  assert.equal(pixi.maxPacked, 0);
  assert.equal(pixi.maxSprites, 5000);
  assert.equal(pixi.maxSun, pre.maxSun);
  assert.equal(pixi.maxStamp, pre.maxStamp);
  assert.equal(computeGpuQueueBufferSize(pixi), GPU_HEADER_INTS * 4, 'the header alone');
  const v = createGpuQueueViews(new ArrayBuffer(computeGpuQueueBufferSize(pixi)), pixi);
  for (const r of ['spriteRows', 'spriteSlots', 'glow', 'spriteGbuf', 'spriteIxUpdates', 'spriteIxTexUpdates']) {
    assert.equal(v[r].length, 0, r);
  }
  assert.equal(v.byteLength, GPU_HEADER_INTS * 4);
});

test('N-713\'s GPU queue follower: the glow region holds a word a queue row, where pre-render packs the halos added, lit or not; none with \'sorted\'', () => {
  const lighting = { enabled: true, shadows: true, maxLights: 4, maxShadowCastingLights: 2 };
  // A queue of 500 rows whose piece characters expand into 8 000 instances (16 layers a row).
  const rows = 500;
  const instances = 8000;
  const added = gpuQueueCaps(instances, lighting, true, true, false, rows, true);
  assert.equal(added.maxPacked, instances, 'the sprite region by instance');
  assert.equal(added.maxGlow, rows, 'the glow region by queue row');
  assert.equal(GPU_GLOW_ROW_WORDS, 1);
  const v = createGpuQueueViews(new ArrayBuffer(computeGpuQueueBufferSize(added)), added);
  assert.equal(v.glowU32.length, rows * GPU_GLOW_ROW_WORDS);
  assert.equal(v.glowU32.byteOffset, v.spriteRows.byteOffset + gpuSpriteRegionFloats(instances) * 4);
  assert.equal(v.spriteGbuf.byteOffset, v.glowU32.byteOffset + rows * 4, 'the G-buffer words right after it');
  assert.equal(v.byteLength, computeGpuQueueBufferSize(added));
  // The glows sorted among the entities ('sorted'), or Pixi packing: no glow region.
  const sorted = gpuQueueCaps(instances, lighting, true, true, false, rows, false);
  assert.equal(sorted.maxGlow, 0);
  assert.equal(computeGpuQueueBufferSize(added) - computeGpuQueueBufferSize(sorted), rows * 4, 'a word a queue row, no more');
  assert.equal(gpuQueueCaps(instances, lighting, false, false, true, rows, true).maxGlow, 0);
  // Lighting off, the halos added: the region too (pre-render lists them, Pixi draws them).
  assert.equal(gpuQueueCaps(instances, { enabled: false }, true, true, false, rows, true).maxGlow, rows);
  // Without the queue's rows (a queue without pieces) they are the instances.
  assert.equal(gpuQueueCaps(rows, lighting, true, true, false, undefined, true).maxGlow, rows);
});

test('the update lists hold an update and a texture update a queue row where pre-render runs the keyed pack, none elsewhere', () => {
  const lighting = { enabled: true, shadows: true, maxLights: 4, maxShadowCastingLights: 2 };
  // A queue of 500 rows whose piece characters expand into 8 000 instances (16 layers a row).
  const rows = 500;
  const instances = 8000;
  for (const indexed of [false, true]) {
    const keyed = gpuQueueCaps(instances, lighting, indexed, true, false, rows, false);
    assert.equal(keyed.maxIndexedUpdates, rows, 'a row\'s statics once, whatever its layers (8 000 by instance before)');
    const v = createGpuQueueViews(new ArrayBuffer(computeGpuQueueBufferSize(keyed)), keyed);
    // The keyed formats (gpuPackClient.js GPU_KEYED_ROW_WORDS, GPU_KEYED_TEX_WORDS), the texture updates after the updates.
    assert.equal(v.spriteIxUpdates.length, rows * GPU_KEYED_ROW_WORDS);
    assert.equal(v.spriteIxTexUpdates.length, rows * GPU_KEYED_TEX_WORDS);
    assert.equal(v.spriteIxTexUpdates.byteOffset, v.spriteIxUpdates.byteOffset + v.spriteIxUpdates.byteLength);
    assert.equal(v.byteLength, computeGpuQueueBufferSize(keyed));
    // N-719 item 2: the G-buffer words a queue row's (the pack writes a drawn row's at its row), 8 000 an instance's before.
    assert.equal(keyed.maxGbuf, rows);
    assert.equal(v.spriteGbuf.length, rows * GPU_GBUF_FLOATS);
    assert.equal(computeGpuQueueBufferSize(keyed), GPU_HEADER_INTS * 4 + instances * 2 * 4
      + rows * (GPU_GBUF_FLOATS + GPU_KEYED_ROW_WORDS + GPU_KEYED_TEX_WORDS) * 4, 'the header, two words an instance, the '
      + 'G-buffer words and the lists a row');
    // Not keyed (Pixi packs, or no keyed pack): no lists, indexed or not (nothing else writes them).
    assert.equal(gpuQueueCaps(instances, lighting, indexed, false, true, rows).maxIndexedUpdates, 0);
    assert.equal(gpuQueueCaps(instances, lighting, indexed, false, false, rows).maxIndexedUpdates, 0);
  }
  // Without the queue's rows (a queue without pieces) they are the sprites.
  assert.equal(gpuQueueCaps(rows, lighting, true, true).maxIndexedUpdates, rows);
});

test('N-713\'s light slot follower: the light slots\' caps count the queue\'s rows (a caster row a row), not its instances', () => {
  const rows = 500;
  const instances = 8000;
  for (const pixiPacks of [false, true]) {
    // No cap a light or an entity: every caster row to every casting light.
    const all = gpuQueueCaps(instances, { enabled: true, shadows: true, maxLights: 8, maxShadowCastingLights: 4 }, false,
      !pixiPacks, pixiPacks, rows);
    assert.equal(all.maxSun, rows);
    assert.equal(all.maxStamp, 4 * rows);
    assert.equal(all.maxStampLights, 4);
    // A light's cap and an entity's.
    const capped = gpuQueueCaps(instances, {
      enabled: true, shadows: true, maxLights: 8, maxShadowCastingLights: 4, maxShadowsPerLight: 300, maxShadowsPerEntity: 2,
    }, false, !pixiPacks, pixiPacks, rows);
    assert.equal(capped.maxSun, rows);
    assert.equal(capped.maxStamp, Math.min(4 * 300, 2 * rows));
    assert.equal(gpuQueueCaps(instances, { enabled: true, shadows: false }, false, !pixiPacks, pixiPacks, rows).maxSun, 0);
  }
  // Without the queue's rows (a queue without pieces) they are the sprites, as they were.
  const plain = gpuQueueCaps(rows, { enabled: true, shadows: true, maxLights: 8, maxShadowCastingLights: 4 });
  assert.equal(plain.maxSun, rows);
  assert.equal(plain.maxStamp, 4 * rows);
});

test('N-719: the header is the words the renderer reads, each its own, and a cleared header has no update list', () => {
  const words = [GPU_HDR_SPRITE, GPU_HDR_GLOW, GPU_HDR_FLAGS, GPU_HDR_VERSION, GPU_HDR_IXUP, GPU_HDR_IXUP_TEX];
  assert.equal(GPU_HEADER_INTS, words.length);
  assert.deepEqual([...words].sort((a, b) => a - b), words.map((_, i) => i), 'every word one of them');
  const caps = gpuQueueCaps(8, null, true, true);
  const views = createGpuQueueViews(new ArrayBuffer(computeGpuQueueBufferSize(caps)), caps);
  writeGpuQueueHeader(views.header, { sprite: 5, glow: 2, ixUpdates: 3, ixTexUpdates: 4 }, GPU_FLAG_KEYED);
  const want = [];
  for (const [word, v] of [[GPU_HDR_SPRITE, 5], [GPU_HDR_GLOW, 2], [GPU_HDR_FLAGS, GPU_FLAG_KEYED], [GPU_HDR_VERSION, GPU_QUEUE_VERSION],
    [GPU_HDR_IXUP, 3], [GPU_HDR_IXUP_TEX, 4]]) want[word] = v;
  assert.deepEqual(Array.from(views.header), want);
  writeGpuQueueHeader(views.header, { sprite: 1, glow: 0 }, 0);
  assert.equal(views.header[GPU_HDR_IXUP], -1, 'no list: the renderer takes every row');
  clearGpuQueueHeader(views.header);
  assert.equal(views.header[GPU_HDR_SPRITE], 0);
  assert.equal(views.header[GPU_HDR_IXUP], -1);
  assert.equal(views.header[GPU_HDR_VERSION], GPU_QUEUE_VERSION);
});

test('E-162: indexed frames always, for a queue every GPU of the backend holds', () => {
  assert.equal(indexedSpritesEnabled({ backend: 'webgl' }, 300000), true);
  assert.equal(indexedSpritesEnabled({ backend: 'webgpu' }, 300000), true);
  assert.equal(indexedSpritesEnabled({}, 300000), true);
  assert.equal(indexedSpritesEnabled(undefined, 300000), false);
  // WebGPU's default storage binding holds 2 795 520 statics rows (whole texture rows); WebGL's texture 4 096 rows of 1 024.
  assert.equal(INDEXED_SPRITES_MAX_WEBGPU * GPU_INDEXED_STATIC_FLOATS * 4 <= 134217728, true);
  assert.equal(INDEXED_SPRITES_MAX_WEBGL, 4096 * GPU_INDEXED_TEX_ROW);
  assert.equal(indexedSpritesEnabled({ backend: 'webgpu' }, INDEXED_SPRITES_MAX_WEBGPU), true);
  // Past what the GPU holds is a load error, not split frames.
  assert.throws(() => indexedSpritesEnabled({ backend: 'webgpu' }, INDEXED_SPRITES_MAX_WEBGPU + 1),
    /indexed sprite frames need 2 795 521 statics rows.*holds 2 795 520/);
  assert.equal(indexedSpritesEnabled({ backend: 'webgl' }, INDEXED_SPRITES_MAX_WEBGPU + 1), true);
  assert.throws(() => indexedSpritesEnabled({ backend: 'webgl' }, INDEXED_SPRITES_MAX_WEBGL + 1), /holds 4 194 304/);
  // The GPU's own limits move the ceiling (WebGL 16 384 a side).
  assert.equal(indexedSpritesEnabled({ backend: 'webgl' }, INDEXED_SPRITES_MAX_WEBGL + 1, { maxTextureSize: 16384 }), true);
});

// E-271: the identity fill writes only past the rows an earlier identity fill left, and a filtered fill of the same
// array makes the next identity fill write them all again.
test('fillQueueIndices keeps an identity and rewrites it after a filtered fill', () => {
  const out = new Uint32Array(8).fill(99);
  assert.equal(fillQueueIndices(null, 5, -1, -1, out), 5);
  assert.deepEqual([...out], [0, 1, 2, 3, 4, 99, 99, 99]);
  // Rows the identity holds are not written again: a stray value there would stay (only this function writes them).
  out[1] = 77;
  assert.equal(fillQueueIndices(null, 7, -1, -1, out), 7);
  assert.deepEqual([...out], [0, 77, 2, 3, 4, 5, 6, 99]);
  out[1] = 1;
  // A filtered fill overwrites the front, and the next identity fill writes every row.
  const types = new Uint8Array([3, 0, 3, 0, 0, 0, 0, 0]);
  assert.equal(fillQueueIndices(types, 8, -1, 3, out), 6);
  assert.deepEqual([...out.subarray(0, 6)], [1, 3, 4, 5, 6, 7]);
  assert.equal(fillQueueIndices(null, 8, -1, -1, out), 8);
  assert.deepEqual([...out], [0, 1, 2, 3, 4, 5, 6, 7]);
  // A shorter identity is the front of the longer one.
  assert.equal(fillQueueIndices(null, 3, -1, -1, out), 3);
  assert.deepEqual([...out], [0, 1, 2, 3, 4, 5, 6, 7]);
});
