// M15, the core's packed words (the renderer's: packedWords.test.js): the painter's key, the entity and pool ids with
// their tags and stamps, the rings between workers, the particles' eases, LiquidFun's and the sound's words. Each field
// has room for the largest value the engine allows.
import test from 'node:test';
import assert from 'node:assert/strict';

import { checkFlags, checkLayout, checkRoundTrip, maskOf } from '../helpers/packedWord.mjs';
import { packSpatialPairStamp } from '../reference/spatialGather.mjs';
import { bindCommandRing, createCommandRingSab, drainCommandRing, enqueueSetLiquidFunEmit } from '../../src/box2d/box2dCommandRing.js';
import { COLUMN_ANIMATION_INDEX_MAX } from '../../src/core/atlas/frameIds.js';
import * as entityTypes from '../../src/core/entityTypes.js';
import { LIQUIDFUN_GROUP_FLAGS } from '../../src/core/liquidFun.js';
import { MESSAGE_HOLD_FRAMES, MESSAGE_STAMP_PENDING } from '../../src/core/messages.js';
import { SoundManager } from '../../src/core/soundManager.js';
import { popFl4, popU16, pushFl4, pushU16, resetFl4, resetU16 } from '../../src/util/atomicFreeList.js';
import {
  DECORATION_INNER_Z_MAX, DECORATION_INNER_Z_MIN, DECORATION_Y_SORT_SCALE, ENTITY_GLOW_SORT_BIAS, PARTICLE_EASE, PARTICLE_SORT_BIAS,
} from '../../src/util/configDefaults.js';
import {
  ENTITY_ID_WIDTH_16, ENTITY_ID_WIDTH_32, MAX_ENTITIES_U16, MAX_ENTITIES_U32, SPATIAL_STAMP_FRAME_MASK, bindEntityIdWidth,
  collisionPairKeyWide, collisionPairUnpackWide,
} from '../../src/util/entityIdWidth.js';
import { GPU_FLAG, GPU_MAX_FRAMES, PROXY_KIND } from '../../src/util/gpuParticleLayout.js';
import { bindListUpdateRing, createListUpdateRings, listUpdateRecordOffset, pushListUpdates } from '../../src/util/listUpdateRing.js';
import * as messageRing from '../../src/util/messageRing.js';
import { PARTICLE_EASE_SHIFT } from '../../src/util/particleTween.js';
import { MAX_POOL_SLOTS, MAX_POOL_SLOTS_U16 } from '../../src/util/poolSlotWidth.js';
import { orderSortKey, spriteYSortKey, zSortBand } from '../../src/util/sortIndexByKey.js';

const largest = (values) => Math.max(...Object.values(values));

test('the painter\'s key: zIndex over the pixel row over innerZ, exact as the float the queue holds', () => {
  const K = DECORATION_Y_SORT_SCALE;
  const key = (zIndex, y, inner, worldHeight) => Math.fround(orderSortKey(spriteYSortKey(y, K) + inner, zIndex, true, zSortBand(worldHeight)));
  // What sorts inside a pixel row (a decoration's innerZ, a particle, a glow) stays inside it.
  for (const inner of [DECORATION_INNER_Z_MIN, DECORATION_INNER_Z_MAX, PARTICLE_SORT_BIAS, ENTITY_GLOW_SORT_BIAS]) assert.ok(Math.abs(inner) < K);
  // The rows with an innerZ are at zIndex 0 (decorations, particles): one step of it shows up to 131 071 px from y 0.
  for (const y of [0, 3000, 100000, 131071]) {
    for (const s of [1, -1]) {
      assert.ok(key(0, s * y, 0, 131071) < key(0, s * y, 1, 131071) && key(0, s * y, -1, 131071) < key(0, s * y, 0, 131071), `innerZ at y ${s * y}`);
    }
  }
  assert.equal(key(0, 131072, 1, 131072), key(0, 131072, 0, 131072), 'and no farther: 24 bits');
  // A sprite or a character has its own zIndex and no innerZ: its neighbours are a pixel row (128) apart, which a float
  // keeps under 2^31. In a world of 3000 px that is zIndex 5589, in one of 10 000 px 1676.
  const H = 3000;
  const far = Math.floor(2 ** 31 / zSortBand(H)) - 1;
  assert.equal(far, 5589);
  assert.equal(Math.floor(2 ** 31 / zSortBand(10000)) - 1, 1676);
  for (const z of [1, 43, 100, far, -far]) {
    assert.ok(key(z, 0, 0, H) < key(z, 1, 0, H) && key(z, H - 1, 0, H) < key(z, H, 0, H), `a pixel row at zIndex ${z}`);
    assert.ok(key(z, H, 0, H) < key(z + 1, 0, 0, H), `the bands of zIndex ${z} and ${z + 1}`);
    assert.ok(key(z, H, 0, H) < key(z, H, ENTITY_GLOW_SORT_BIAS, H), `a glow over its sprite at zIndex ${z}`);
  }
  assert.ok(new Set([0, 1, 2, 3].map((y) => key(far * 2, y, 0, H))).size < 4, 'past it, pixel rows tie');
});

test('entity and pool ids: the free lists\' heads, the spatial stamp, the pair keys', () => {
  // A list of the most slots an index may name: the last one goes out and back whatever the tag, and the head stays in
  // Chrome's 31-bit Smi range (E-87, E-263).
  const lists = [
    ['u16', MAX_POOL_SLOTS_U16, Uint16Array, 16, resetU16, popU16, pushU16, 1],
    ['FL4', MAX_POOL_SLOTS, Uint32Array, 20, resetFl4, popFl4, pushFl4, 2],
  ];
  for (const [name, slots, Links, indexBits, reset, pop, push, countAt] of lists) {
    checkLayout(`${name} head`, 31, { index: [0, indexBits, slots], tag: [indexBits, 31 - indexBits, 2 ** (31 - indexBits) - 1] });
    const top = new Int32Array(new SharedArrayBuffer(16));
    const links = new Links(new SharedArrayBuffer(slots * Links.BYTES_PER_ELEMENT));
    reset(top, links, slots, 1);
    for (const tag of [0, 1, 2 ** (30 - indexBits) - 1, -(2 ** (30 - indexBits)), -1]) {
      top[0] = (tag * 2 ** indexBits) | slots;
      assert.equal(pop(top, links), slots - 1, `${name}, tag ${tag}`);
      push(top, links, slots - 1);
      assert.equal(pop(top, links), slots - 1);
      push(top, links, slots - 1);
      assert.ok(top[0] >= -(2 ** 30) && top[0] < 2 ** 30 && top[countAt] === slots, `${name} head ${top[0]}`);
    }
  }
  assert.ok(MAX_ENTITIES_U32 <= MAX_POOL_SLOTS);

  const stamp = { entity: [0, 20, MAX_ENTITIES_U32], frame: [20, 12, SPATIAL_STAMP_FRAME_MASK] };
  checkLayout('spatial stamp', 32, stamp);
  checkRoundTrip('spatial stamp', stamp, (v) => packSpatialPairStamp(v.frame, v.entity), (w) => ({ entity: w & 0xfffff, frame: w >>> 20 }));

  const out = { a: 0, b: 0 };
  for (const [width, most] of [[ENTITY_ID_WIDTH_16, MAX_ENTITIES_U16], [ENTITY_ID_WIDTH_32, MAX_ENTITIES_U32]]) {
    bindEntityIdWidth(width);
    const ids = [0, 1, most >> 1, most - 2, most - 1];
    const keys = new Set();
    for (const a of ids) for (const b of ids) if (a < b) {
      const key = collisionPairKeyWide(a, b);
      keys.add(key);
      assert.deepEqual({ ...collisionPairUnpackWide(key, out) }, { a, b }, `pair ${a}, ${b} at ${width} bits`);
    }
    assert.equal(keys.size, 10);
  }
  bindEntityIdWidth(ENTITY_ID_WIDTH_16);
});

test('the rings between workers: a despawn\'s bit, a message\'s stamp and its hold', () => {
  const ring = bindListUpdateRing(createListUpdateRings(2, 16), 1, 16);
  const last = MAX_ENTITIES_U32 - 1;
  assert.ok(pushListUpdates(ring, [last, 0], [255, 0], 2, [last], [255], 1));
  const read = (k) => ring.i32[listUpdateRecordOffset(ring, k)];
  assert.deepEqual([read(0), read(1), read(2)].map((w) => [w < 0, w & 0x7fffffff]), [[true, last], [true, 0], [false, last]]);

  checkLayout('message stamp', 32, { generation: [0, 16, 0xffff], pending: [Math.log2(MESSAGE_STAMP_PENDING), 1, 1] });
  // logicWorker.js _holdFast: the kind in the low byte, the frames it waited above.
  const kinds = Object.fromEntries(Object.entries(messageRing).filter(([name]) => name.startsWith('MESSAGE_KIND_')));
  assert.ok(Object.keys(kinds).length >= 3);
  checkLayout('held message', 32, { kind: [0, 8, largest(kinds)], frames: [8, 24, MESSAGE_HOLD_FRAMES] });
});

test('a particle\'s eases and a GPU particle\'s flags share a word', () => {
  const eases = Object.fromEntries(Object.entries(PARTICLE_EASE_SHIFT).map(([name, shift]) => [name, [shift, 4, largest(PARTICLE_EASE)]]));
  assert.equal(Object.keys(eases).length, 6);
  const frames = [GPU_FLAG.FRAMES_SHIFT, 3, GPU_MAX_FRAMES - 1];
  checkLayout('GPU particle eases and flags', 32, {
    ...eases,
    heighted: [Math.log2(GPU_FLAG.HEIGHTED), 1, 1], flipX: [Math.log2(GPU_FLAG.FLIP_X), 1, 1], flipY: [Math.log2(GPU_FLAG.FLIP_Y), 1, 1],
    frames,
  });
  assert.equal(GPU_FLAG.FRAMES_MASK, maskOf(frames));
  // Two texture ids a word (an atlas animation's index), and a proxy's kind over its layer (a Uint8).
  checkLayout('GPU particle textures', 32, { even: [0, 16, COLUMN_ANIMATION_INDEX_MAX], odd: [16, 16, COLUMN_ANIMATION_INDEX_MAX] });
  checkLayout('proxy kind and layer', 32, { layer: [0, 8, 255], kind: [8, 8, largest(PROXY_KIND)] });
});

test('LiquidFun\'s emit command, through the ring', () => {
  const fields = { textureId: [0, 16, COLUMN_ANIMATION_INDEX_MAX], trackGroup: [16, 1, 1], groupFlags: [17, 4, 7] };
  checkLayout('emit command', 24, fields);
  assert.equal(fields.groupFlags[2], Object.values(LIQUIDFUN_GROUP_FLAGS).reduce((sum, bit) => sum | bit, 0));
  const sab = createCommandRingSab(64);
  bindCommandRing(sab);
  checkRoundTrip('emit command', fields, (v) => {
    enqueueSetLiquidFunEmit(7, 0.5, 0xffffffff, v.textureId, 1, v.trackGroup, v.groupFlags);
    let packed = null;
    drainCommandRing(new Int32Array(sab), new Float32Array(sab), { setLiquidFunEmit: (word) => { packed = word; } });
    return packed;
    // weedjsPost.js setLiquidFunEmit's reads.
  }, (w) => ({ textureId: w & 0xffff, trackGroup: (w >>> 16) & 1, groupFlags: (w >>> 17) & 0xf }));
});

test('a voice\'s place, its channel\'s word, and an entity type\'s component bits', () => {
  checkLayout('voice: bus and list index', 31, { bus: [0, 8, SoundManager.MAX_CHANNELS - 1], index: [8, 23, SoundManager.LIST_CAP - 1] });
  checkLayout('channel: muted and maxVoices', 31, { flags: [0, 8, 1], maxVoices: [8, 23, SoundManager.LIST_CAP] });
  const has = Object.fromEntries(Object.entries(entityTypes).filter(([name]) => name.startsWith('HAS_')));
  assert.ok(Object.keys(has).length >= 9);
  // Bit 30 says the type is known.
  checkFlags('entity type', 30, has);
});
