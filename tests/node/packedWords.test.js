// M15: every word of the renderer that packs several fields has room for the largest value the engine allows in each
// (N-185 and Pixi's pipeline key, #12356, were a field that grew into its neighbour). Here, each word through its own
// pack and unpack, or its exported constants; its copies in C, GLSL and WGSL are in packedWordCopies.test.js, the words
// of the core (pools, rings, sound, physics, particles) in packedWordsCore.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';

import { animRecordClip, isAnimRecord } from '../reference/animRecord.mjs';
import { decodeGbufWord } from '../reference/shaderReads.mjs';
import { checkFlags, checkLayout, checkRoundTrip, maskOf } from '../helpers/packedWord.mjs';
import { FRAME_VIEW_FROM_CAMERA } from '../../src/core/animationClips.js';
import { ATLAS_FRAME_IDS_MAX } from '../../src/core/atlas/frameIds.js';
import { CAST_KIND, CAST_VIEW, SELF_SHADOW } from '../../src/components/shadowCaster.js';
import { ANIM_CLIP_MAX, ANIM_PIECE, ANIM_RECORD } from '../../src/render/animRecord.js';
import {
  FACE_CODE_SCALE, FACE_INNER_Z_MAX, FACE_INNER_Z_SHIFT, FACE_K_BIT, FACE_OCT_HALF, FACE_OCT_MID, FACE_ROW_Z_UNITS,
  FACE_Z_HEIGHT_MAX_CODE, FACE_Z_MAX_CODE, decodeFaceHeight, encodeFaceHeight, encodeFaceNormal,
} from '../../src/render/faceMap.js';
import * as frameBase from '../../src/render/frameBase.js';
import {
  GBUF_FLAGS, GBUF_FLAGS_SHIFT, GBUF_ID_MASK, GBUF_SELF_SHIFT, GBUF_UNSHADED_BIT, SPRITE_NORMALS, gbufWord,
} from '../../src/render/gbufWord.js';
import * as queue from '../../src/render/gpuQueueLayout.js';
import { GPU_KEYED_CHANGED, GPU_KEYED_TEX_ONLY } from '../../src/render/gpuPackClient.js';
import { LAMP_RECT_UNIT, lampRectCode } from '../../src/render/lampShadowMap.js';
import * as lightSlots from '../../src/render/lightSlots.js';
import * as maps from '../../src/render/mapsTable.js';
import * as piece from '../../src/render/pieceClipTable.js';
import { ROW_LAYER_SHIFT } from '../../src/render/spriteIndexed.js';
import {
  TILED_FLIP_D, TILED_FLIP_H, TILED_FLIP_V, TILED_GID_MASK, TILEMAP_GID_LAYERS_PER_DRAW, TILEMAP_GID_STACK_GID_MAX,
  TILEMAP_GID_STACK_LAYER_SHIFT, packGidStacksRgba8,
} from '../../src/render/tilemapGid.js';
import { wallEdgeCode } from '../../src/render/visibility/lampWallRow.js';
import { CLOCK_MASK } from '../../src/util/animationClock.js';
import { MAX_ENTITIES_U32 } from '../../src/util/entityIdWidth.js';
import { MAX_POOL_SLOTS } from '../../src/util/poolSlotWidth.js';
import { MAX_PIECE_CLIPS, MAX_PIECE_LAYERS } from '../../src/util/sceneLoadLimits.js';
import { resolveMaxVisibleRenderables } from '../../src/util/sceneSharedBuffers.js';

const largest = (values) => Math.max(...Object.values(values));
/** A float32 carries the word as it is. */
const inFloat = (word) => Math.fround(word) === word;

test('the checks fail on a field past its bits, an overlap, a word too wide and a carry', () => {
  assert.throws(() => checkLayout('w', 32, { a: [0, 4, 16] }), /4 bits hold 15 at most, the engine allows 16/);
  assert.throws(() => checkLayout('w', 32, { a: [0, 4, 15], b: [3, 4, 1] }), /b overlaps/);
  assert.throws(() => checkLayout('w', 24, { a: [20, 5, 1] }), /bit 24 of a word of 24/);
  const fields = { a: [0, 4, 15], b: [4, 4, 15] };
  const unpack = (w) => ({ a: w & 15, b: (w >> 4) & 15 });
  checkRoundTrip('w', fields, ({ a, b }) => a | (b << 4), unpack);
  assert.throws(() => checkRoundTrip('w', fields, ({ a, b }) => a * 2 + (b << 4), unpack));
  assert.throws(() => checkFlags('w', 8, { a: 1, b: 3 }));
});

test('the G-buffer word (gbufWord.js): the entity, its flags and selfShadow, in a float', () => {
  const fields = {
    id: [0, 16, 65535],
    normals: [GBUF_FLAGS_SHIFT, 2, largest(SPRITE_NORMALS)],
    floor: [GBUF_FLAGS_SHIFT + Math.log2(GBUF_FLAGS.FLOOR), 1, 1],
    unshaded: [GBUF_UNSHADED_BIT, 1, 1],
    selfShadow: [GBUF_SELF_SHIFT, 2, largest(SELF_SHADOW)],
  };
  checkLayout('G-buffer word', 24, fields);
  assert.equal(GBUF_ID_MASK, maskOf(fields.id));
  assert.equal(GBUF_FLAGS.NORMALS_MASK, maskOf([0, 2]));
  assert.equal(GBUF_FLAGS.UNSHADED * 2 ** GBUF_FLAGS_SHIFT, maskOf(fields.unshaded));
  // An entity's id is never 0, so an id of 0 stands for no entity, whose word is 0 whole.
  checkRoundTrip('G-buffer word', { ...fields, id: [0, 16, 65534] }, (v) => {
    const flags = v.normals | v.floor * GBUF_FLAGS.FLOOR | v.unshaded * GBUF_FLAGS.UNSHADED;
    const word = gbufWord(v.id, flags, v.selfShadow);
    assert.ok(inFloat(word));
    return word;
  }, (word) => {
    const d = decodeGbufWord(word);
    return { id: d.id - 1, normals: d.normals, floor: +d.floor, unshaded: +d.unshaded, selfShadow: d.selfShadow };
  });
  assert.equal(decodeGbufWord(gbufWord(MAX_ENTITIES_U32 - 1, 0, 0)).id, (MAX_ENTITIES_U32 - 1) % 65535 + 1, 'past 65 535 entities ids repeat');
});

test('a queue row\'s key and a by-row instance\'s word hold every row and layer a scene can ask for', () => {
  const rows = 2 ** ROW_LAYER_SHIFT;
  // The keys count every entity, the decorations, LiquidFun's particles and the engine's, then a slot a queue row
  // (keyedStaticsNeed).
  checkLayout('queue key', 32, {
    id: [0, 30, MAX_ENTITIES_U32 + 3 * MAX_POOL_SLOTS + rows],
    texOnly: [Math.log2(GPU_KEYED_TEX_ONLY), 1, 1],
    changed: [Math.log2(GPU_KEYED_CHANGED), 1, 1],
  });
  const most = (rows) => resolveMaxVisibleRenderables({ config: { renderer: { maxVisibleRenderables: rows } } });
  assert.equal(most(rows), rows, 'the most rows a scene may ask for');
  assert.throws(() => most(rows + 1), RangeError);
  checkLayout('row word', 32, { row: [0, ROW_LAYER_SHIFT, rows - 1], layer: [ROW_LAYER_SHIFT, 8, MAX_PIECE_LAYERS - 1] });
});

test('a keyed caster\'s frame word (gpuQueueLayout.js): any of them survives a Float32Array', () => {
  const sprite = {
    id: [0, 24, ATLAS_FRAME_IDS_MAX],
    turn: [queue.KEYED_FRAME_TURN_SHIFT, 6, queue.KEYED_FRAME_TURN],
    mirror: [31, 1, 1],
  };
  checkLayout('frame word', 32, { ...sprite, piece: [Math.log2(queue.PIECE_CAST_LAYER0), 1, 1] });
  assert.equal(queue.KEYED_FRAME_ID, maskOf(sprite.id));
  assert.equal(queue.KEYED_FRAME_MIRROR, maskOf(sprite.mirror));
  const pack = (v) => queue.frameWordFloat(v.id + v.turn * 2 ** queue.KEYED_FRAME_TURN_SHIFT + v.mirror * queue.KEYED_FRAME_MIRROR);
  checkRoundTrip('frame word', { ...sprite, id: [0, 24, queue.KEYED_FRAME_ID] }, (v) => {
    assert.ok(!Number.isNaN(pack(v)), 'a NaN could come out of a copy with other bits');
    return pack(v);
  }, (f) => {
    const word = queue.floatFrameWord(f);
    return { id: word & queue.KEYED_FRAME_ID, turn: (word >>> queue.KEYED_FRAME_TURN_SHIFT) & queue.KEYED_FRAME_TURN, mirror: word >>> 31 };
  });
  // A piece's: its layer, and the layers its root has, PIECE_CAST_ROOT_STEP apart.
  assert.ok(MAX_PIECE_LAYERS < queue.PIECE_CAST_ROOT_STEP, 'a layer stays under the root\'s step');
  const root = queue.PIECE_CAST_LAYER0 + queue.PIECE_CAST_ROOT_STEP * MAX_PIECE_LAYERS + MAX_PIECE_LAYERS;
  assert.ok(root < 2 ** 31 && !Number.isNaN(queue.frameWordFloat(root)) && queue.floatFrameWord(queue.frameWordFloat(root)) === root);
});

test('a caster\'s ways record and ShadowCaster.view', () => {
  const code = { sunKind: [0, 3, largest(CAST_KIND)], lampKind: [3, 3, largest(CAST_KIND)], orient: [6, 1, 1], alpha: [7, 8, 255], axis: [15, 6, 63] };
  checkLayout('caster code', 21, code);
  assert.equal(queue.CASTER_WAY_CODE, Object.values(code).reduce((sum, field) => sum + maskOf(field), 0));
  assert.equal(queue.CASTER_WAY_LATHE, CAST_KIND.LATHE);
  checkLayout('caster record, word 0', 32, {
    ...code,
    latheAlpha: [Math.log2(queue.CASTER_WAY_LATHE_ALPHA), 1, 1],
    scaleX: [Math.log2(queue.CASTER_WAY_SCALE_X), 1, 1],
    scaleY: [Math.log2(queue.CASTER_WAY_SCALE_Y), 1, 1],
    anchorX: [Math.log2(queue.CASTER_WAY_ANCHOR_X), 1, 1],
    anchorY: [Math.log2(queue.CASTER_WAY_ANCHOR_Y), 1, 1],
    radius: [Math.log2(queue.CASTER_WAY_RADIUS), 1, 1],
    radiusLow: [queue.CASTER_WAY_RADIUS_LOW_SHIFT, 4, 15],
    set: [Math.log2(queue.CASTER_WAY_SET), 1, 1],
  });
  // Word 1: the frame's id + 1, so the last frame the atlas may hold still fits; then an f16's high 12 bits.
  const frame = [0, queue.CASTER_WAY_FRAME_BITS, ATLAS_FRAME_IDS_MAX];
  checkLayout('caster record, word 1', 32, { frame, radiusHigh: [queue.CASTER_WAY_FRAME_BITS, 12, 0xfff] });
  assert.equal(queue.CASTER_WAY_FRAME, maskOf(frame));
  // N-492: footLength's whole px in the high four bits.
  const view = {
    sun: [0, 2, largest(CAST_VIEW)], lamps: [queue.CASTER_WAY_VIEW_LAMP_SHIFT, 2, largest(CAST_VIEW)],
    foot: [queue.CASTER_WAY_FOOT_SHIFT, 4, 15],
  };
  checkLayout('ShadowCaster.view', 8, view);
  assert.equal(queue.CASTER_WAY_VIEW, maskOf(view.sun) + maskOf(view.lamps) + maskOf(view.foot));
  assert.deepEqual([queue.CASTER_WAY_VIEW_AUTO, queue.CASTER_WAY_VIEW_FROM_CAMERA, FRAME_VIEW_FROM_CAMERA],
    [CAST_VIEW.AUTO, CAST_VIEW.FROM_CAMERA, CAST_VIEW.FROM_CAMERA]);
});

test('an animation record\'s two words (animRecord.js)', () => {
  checkLayout('record word 4', 32, { start: [0, 30, CLOCK_MASK], loop: [30, 1, 1], piece: [Math.log2(ANIM_PIECE), 1, 1] });
  const fields = { rate: [0, 16, 0xffff], clip: [16, 15, ANIM_CLIP_MAX], record: [Math.log2(ANIM_RECORD), 1, 1] };
  checkLayout('record word 6', 32, fields);
  assert.equal(MAX_PIECE_CLIPS - 1, ANIM_CLIP_MAX, 'a scene past the clips a record names does not load');
  checkRoundTrip('record word 6', fields, (v) => (v.record * ANIM_RECORD | v.clip << 16 | v.rate) >>> 0,
    (w) => ({ rate: w & 0xffff, clip: animRecordClip(w), record: +isAnimRecord(w) }));
  // A texture's float is no record: its sign bit is 0 up to the last frame id.
  assert.equal(isAnimRecord(queue.floatFrameWord(ATLAS_FRAME_IDS_MAX)), false);
});

test('a piece clip\'s words (pieceClipTable.js)', () => {
  const count = { layers: [0, 14, MAX_PIECE_LAYERS], fromCamera: [14, 1, 1], turned: [15, 1, 1], ground: [piece.PIECE_GROUND_SHIFT, 16, piece.PIECE_TILT_STEPS] };
  checkLayout('step count word', 32, count);
  assert.deepEqual([piece.PIECE_STEP_LAYERS, piece.PIECE_STEP_VIEW_FROM_CAMERA, piece.PIECE_STEP_TURNED_POSE],
    [maskOf(count.layers), maskOf(count.fromCamera), maskOf(count.turned)]);
  const layer = {
    texture: [0, 20, ATLAS_FRAME_IDS_MAX], alpha: [piece.PIECE_LAYER_ALPHA_SHIFT, 8, 255],
    form: [piece.PIECE_LAYER_FORM_SHIFT, 3, 7], general: [Math.log2(piece.PIECE_LAYER_GENERAL), 1, 1],
  };
  checkLayout('layer word', 32, layer);
  assert.equal(piece.PIECE_LAYER_TEXTURE, maskOf(layer.texture));
  const row = { actionRow: [0, 30, piece.PIECE_CLIP_ACTION_ROW], direction: [piece.PIECE_CLIP_DIRECTION_SHIFT, 2, 3] };
  checkLayout('clip row word', 32, row);
  assert.equal(piece.PIECE_CLIP_ACTION_ROW, maskOf(row.actionRow));
});

test('a face\'s codes (faceMap.js): its normal and its height, each in a float', () => {
  checkLayout('faceOct', 24, { u: [12, 12, FACE_OCT_MID + FACE_OCT_HALF], v: [0, 12, FACE_OCT_MID + FACE_OCT_HALF] });
  for (const n of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0.6, 0, -0.8], [-0.5, -0.5, -0.7]]) {
    const code = encodeFaceNormal(...n);
    assert.ok(code > 0 && code < 2 ** 24 && inFloat(code), `normal ${n}`);
  }
  const height = { height: [0, FACE_INNER_Z_SHIFT, FACE_Z_HEIGHT_MAX_CODE], innerZ: [FACE_INNER_Z_SHIFT, 3, FACE_INNER_Z_MAX] };
  checkLayout('faceZ', 24, height);
  checkRoundTrip('faceZ', height, (v) => encodeFaceHeight(v.height / FACE_ROW_Z_UNITS, v.innerZ), (code) => {
    assert.ok(inFloat(code));
    const d = decodeFaceHeight(code);
    return { height: d.height * FACE_ROW_Z_UNITS, innerZ: d.innerZ };
  });
  assert.equal(encodeFaceHeight(1e9, 99), encodeFaceHeight(FACE_Z_HEIGHT_MAX_CODE / FACE_ROW_Z_UNITS, FACE_INNER_Z_MAX), 'both clamp');
  // The face map's height: 15 bits under the fade's flag, two 8-bit channels.
  checkLayout('face map height', 16, { z: [0, 15, FACE_Z_MAX_CODE], k: [Math.log2(FACE_K_BIT), 1, 1] });
  // gpuPack's statics carry a code over FACE_CODE_SCALE: the division is exact.
  assert.equal(Math.fround((2 ** 24 - 1) / FACE_CODE_SCALE) * FACE_CODE_SCALE, 2 ** 24 - 1);
});

test('a lamp tile\'s rect, a wall edge and a tile\'s stack entry', () => {
  const rect = { x: [0, 8, 4096 / LAMP_RECT_UNIT - 1], y: [8, 8, 4096 / LAMP_RECT_UNIT - 1], side: [16, 7, 1024 / LAMP_RECT_UNIT] };
  checkLayout('lamp rect', 24, rect);
  checkRoundTrip('lamp rect', rect, (v) => {
    const code = lampRectCode(v.x * LAMP_RECT_UNIT, v.y * LAMP_RECT_UNIT, v.side * LAMP_RECT_UNIT);
    assert.ok(inFloat(-(code + 1)), 'its tag');
    return code;
  }, (c) => ({ x: c & 255, y: (c >> 8) & 255, side: c >> 16 }));

  checkLayout('wall edge', 24, { opacity: [0, 8, 255], id: [8, 16, 65535] });
  for (const [id, opacity] of [[65535, 1], [65535, 9], [1, 0], [1, 1]]) {
    const code = wallEdgeCode(id, opacity);
    assert.ok(inFloat(code) && code >> 8 === id && (code & 255) >= 1, `wall ${id} at ${opacity}`);
  }

  const entry = {
    gid: [0, TILEMAP_GID_STACK_LAYER_SHIFT, TILEMAP_GID_STACK_GID_MAX],
    layer: [TILEMAP_GID_STACK_LAYER_SHIFT, 3, TILEMAP_GID_LAYERS_PER_DRAW - 1],
    flipD: [Math.log2(TILED_FLIP_D), 1, 1], flipV: [Math.log2(TILED_FLIP_V), 1, 1], flipH: [Math.log2(TILED_FLIP_H), 1, 1],
  };
  checkLayout('tile stack entry', 32, entry);
  assert.equal(TILED_GID_MASK, maskOf(entry.gid) + maskOf(entry.layer));
  // A map of one tile, the same largest tile in every layer of a draw, flipped every way.
  const raw = (TILEMAP_GID_STACK_GID_MAX | TILED_FLIP_H | TILED_FLIP_V | TILED_FLIP_D) | 0;
  const layers = Array.from({ length: TILEMAP_GID_LAYERS_PER_DRAW }, () => Int32Array.of(raw));
  const { depth, bytes } = packGidStacksRgba8(layers, 1, { minX: 0, minY: 0, maxX: 1, maxY: 1 });
  const top = new Uint32Array(bytes.buffer);
  assert.equal(depth, TILEMAP_GID_LAYERS_PER_DRAW);
  for (let s = 0; s < depth; s++) {
    assert.equal((top[s] >>> TILEMAP_GID_STACK_LAYER_SHIFT) & 7, depth - 1 - s);
    assert.equal((top[s] & ~maskOf(entry.layer)) | 0, raw);
  }
  assert.throws(() => packGidStacksRgba8([Int32Array.of(TILEMAP_GID_STACK_GID_MAX + 1)], 1, { minX: 0, minY: 0, maxX: 1, maxY: 1 }), /GID/);
});

test('the renderer\'s flag words: each flag a bit of its own', () => {
  const flags = (module, prefix, but = []) => Object.fromEntries(Object.entries(module)
    .filter(([name, value]) => name.startsWith(prefix) && typeof value === 'number' && !but.includes(name)));
  const header = flags(queue, 'GPU_FLAG_');
  // LW-3: two of the nine went to the light slot's header (LIGHT_FLAG_*); their bits, 8 and 64, stay reserved. N-719's
  // cleanup: GPU_FLAG_SPLIT and GPU_FLAG_INDEXED, which nothing set or read, went too (bits 2 and 4 free).
  assert.ok(Object.keys(header).length >= 5);
  assert.equal(Object.values(header).some((bit) => bit === 8 || bit === 64), false, 'the reserved flags');
  checkFlags('GPU queue flags', 31, header);
  const light = flags(lightSlots, 'LIGHT_FLAG_');
  assert.ok(Object.keys(light).length >= 2);
  checkFlags('a light slot\'s flags', 31, light);
  checkFlags('a frame\'s alpha kinds', frameBase.TEX_LUT_FLAG_BITS, flags(frameBase, 'FRAME_'));
  checkFlags('a frame\'s maps', 24, flags(maps, 'MAPS_', ['MAPS_TABLE_MAX_ROWS']));
});
