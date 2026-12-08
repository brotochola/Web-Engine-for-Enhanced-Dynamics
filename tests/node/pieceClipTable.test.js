// DX-GPUANIM phase 6: the piece sections of the clip table (src/render/pieceClipTable.js). `readLayer` reads the table's
// words as the vertex shaders will; every frame and layer it gives for the .lpc fixture and for a uniform (Adobe
// shaped) asset must be the one the CPU path draws (animationClips.js pieceClipFrame and the placement of
// preRenderEmit.c adobe_root), under mirrored and stretched roots too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { AnimClipTable, packAnimClips } from '../../src/render/animClipTable.js';
import {
  PIECE_CLIP_TEXELS, PIECE_GROUND_SHIFT, PIECE_LAYER_ALPHA_SHIFT, PIECE_LAYER_FORM_SHIFT, PIECE_LAYER_GENERAL, PIECE_LAYER_TEXTURE,
  PIECE_POSITION_SCALE, PIECE_STEP_LAYERS, pieceClipBases, pieceClipMaxLayers,
} from '../../src/render/pieceClipTable.js';
import { ANIM_CLIP_MAX } from '../../src/render/animRecord.js';
import { ANIM_TABLE_TEXELS } from '../../src/render/spriteIndexed.js';
import { CLIP_UNIFORM, lpcPieceAsset, pieceClipFrame } from '../../src/core/animationClips.js';
import { decodeLpc } from '../../src/core/lpcFile.js';
import { clockFrame } from '../../src/util/animationClock.js';
import { LPC_FIXTURE as FIXTURE } from '../helpers/lpcFixture.mjs';

/** The layer instance `j` of global piece clip `g` after `units` of its clock, or null where the instance draws nothing. */
function readLayer(data, g, units, loop, j) {
  const f32 = new Float32Array(data.buffer, data.byteOffset, data.length);
  const slots = new Uint16Array(data.buffer, data.byteOffset, data.length * 2);
  assert.ok(g < data[3], 'a clip the table has');
  const row = (data[2] + g * PIECE_CLIP_TEXELS) * 4;
  const [lut, qWord, duration, loopStart, firstStep, steps, max] = data.subarray(row, row + 7);
  if (steps === 0) return null;
  let frame;
  if (lut === CLIP_UNIFORM) frame = clockFrame(units, loop, steps);
  else {
    let t = units;
    if (loop && t >= duration && duration > loopStart) t = loopStart + ((t - loopStart) % (duration - loopStart));
    else if (t > duration) t = duration;
    frame = slots[lut + Math.floor(t / (qWord & 0xffff))];
  }
  const step = (firstStep + frame) * 2;
  const first = data[step];
  // N-486: the count word's high half is the step's ground code (pieceStepGroundCodes); N-489: its low half's top bit
  // the turned-pose flag (pieceStepTurnedPoses).
  const count = data[step + 1] & PIECE_STEP_LAYERS;
  assert.ok(count <= max, 'the instance count holds every step');
  if (j >= count) return null;
  const at = (first + j) * 4;
  const w0 = data[at];
  const out = {
    frame,
    count,
    ground: data[step + 1] >>> PIECE_GROUND_SHIFT,
    texture: w0 & PIECE_LAYER_TEXTURE,
    anchor: [f32[at + 2], f32[at + 3]],
    box: [f32[row + 8], f32[row + 9], f32[row + 10], f32[row + 11]],
  };
  if ((w0 & PIECE_LAYER_GENERAL) !== 0) {
    const s = data[at + 1] * 4;
    out.general = true;
    out.a = [f32[s], f32[s + 1], f32[s + 2], f32[s + 3]];
    out.p = [f32[s + 4], f32[s + 5]];
    out.alpha = f32[s + 6];
  } else {
    const form = (w0 >>> PIECE_LAYER_FORM_SHIFT) & 7;
    const c0 = form & 2 ? -1 : 1;
    const c1 = form & 4 ? -1 : 1;
    out.general = false;
    out.a = form & 1 ? [0, c1, c0, 0] : [c0, 0, 0, c1];
    out.p = [(data[at + 1] << 16 >> 16) / PIECE_POSITION_SCALE, (data[at + 1] >> 16) / PIECE_POSITION_SCALE];
    out.alpha = Math.fround(((w0 >>> PIECE_LAYER_ALPHA_SHIFT) & 0xff) / 255);
  }
  return out;
}

/** The table's placement of a layer's corner (its frame's pixel cx, cy) under a root, in the root's space. */
function tableCorner(layer, size, cx, cy, [sx, sy], [anchorX, anchorY]) {
  const [minX, minY, maxX, maxY] = layer.box;
  const dx = cx - layer.anchor[0] * size[0];
  const dy = cy - layer.anchor[1] * size[1];
  const [a00, a01, a10, a11] = layer.a;
  const gx = Math.sign(sx);
  const gy = Math.sign(sy);
  return [
    (layer.p[0] - (minX + (maxX - minX) * anchorX)) * sx + gx * Math.abs(sx) * a00 * dx + gx * Math.abs(sy) * a01 * dy,
    (layer.p[1] - (minY + (maxY - minY) * anchorY)) * sy + gy * Math.abs(sx) * a10 * dx + gy * Math.abs(sy) * a11 * dy,
  ];
}

/** The CPU path's (adobe_root: the piece's row, then the sprite shader's quad), with the root unrotated at 0, 0. */
function cpuCorner(asset, clip, p, size, cx, cy, [sx, sy], [anchorX, anchorY]) {
  const timed = !!asset.clipTiming;
  const minX = asset.clipBoundsMinX[clip];
  const minY = asset.clipBoundsMinY[clip];
  const pivotX = timed ? 0 : minX + (asset.clipBoundsMaxX[clip] - minX) * anchorX;
  const pivotY = timed ? 0 : minY + (asset.clipBoundsMaxY[clip] - minY) * anchorY;
  const mirror = (sx < 0) !== (sy < 0) ? -1 : 1;
  const c = asset.pieceRotC[p];
  const s = asset.pieceRotS[p] * mirror;
  const lx = (cx - asset.pieceAnchorX[p] * size[0]) * asset.pieceScaleX[p] * sx;
  const ly = (cy - asset.pieceAnchorY[p] * size[1]) * asset.pieceScaleY[p] * sy;
  return [
    (asset.pieceX[p] - pivotX) * sx + lx * c - ly * s,
    (asset.pieceY[p] - pivotY) * sy + lx * s + ly * c,
  ];
}

const ROOT_SCALES = [[1, 1], [-1, 1], [1, -1], [-2, -2], [1.5, 1.5], [1, 1.3], [-0.7, 1.2]];
const ROOT_ANCHOR = [0.5, 0.9];

/** Every step of every clip of `asset` (global clips from `base`): the table's layers against the CPU path's. */
function checkAsset(data, asset, base, sizeOf, tolerance) {
  const maxLayers = pieceClipMaxLayers(asset);
  let checked = 0;
  let general = 0;
  for (let clip = 0; clip < asset.clipFrameCount.length; clip++) {
    const times = [];
    if (asset.clipTiming) {
      const duration = asset.clipTiming[clip * 6 + 2];
      for (let k = 0; k < asset.clipFrameCount[clip]; k++) {
        const start = asset.stepTime[asset.clipFrameStart[clip] + k];
        times.push(start, start + 1);
      }
      times.push(Math.max(0, duration - 1), duration, duration + 1, 3 * duration + 7);
    } else {
      for (let k = 0; k <= 2 * asset.clipFrameCount[clip] + 1; k++) times.push(k);
    }
    for (const loop of [true, false]) {
      for (const units of times) {
        const frame = pieceClipFrame(asset, clip, units, loop);
        const step = asset.clipFrameStart[clip] + frame;
        const first = asset.framePieceStart[step];
        const count = asset.framePieceCount[step];
        for (let j = 0; j < maxLayers[clip]; j++) {
          const layer = readLayer(data, base + clip, units, loop, j);
          if (j >= count) {
            assert.equal(layer, null, `clip ${clip} at ${units}: instance ${j} of ${count} layers draws nothing`);
            continue;
          }
          const p = first + j;
          assert.equal(layer.frame, frame, `clip ${clip} at ${units} ${loop}`);
          assert.equal(layer.texture, asset.pieceTextureId[p]);
          assert.equal(layer.alpha, asset.pieceAlpha[p]);
          checked++;
          if (layer.general) general++;
          // The placement does not depend on the clock: once a step is enough.
          if (units !== times[0] && loop === false) continue;
          const size = sizeOf(p);
          for (const scale of ROOT_SCALES) {
            for (const [cx, cy] of [[0, 0], [size[0], 0], [size[0], size[1]]]) {
              const want = cpuCorner(asset, clip, p, size, cx, cy, scale, ROOT_ANCHOR);
              const got = tableCorner(layer, size, cx, cy, scale, ROOT_ANCHOR);
              for (let k = 0; k < 2; k++) {
                assert.ok(Math.abs(got[k] - want[k]) <= tolerance, `clip ${clip} layer ${p} scale ${scale}: ${got} != ${want}`);
              }
            }
          }
        }
      }
    }
  }
  return { checked, general };
}

async function fixture() {
  const { doc } = await decodeLpc(readFileSync(FIXTURE), { decodeImages: false });
  const asset = lpcPieceAsset('w01', doc);
  const sprite = new Map(asset.rectSprites.map((s, k) => [s.name, k]));
  for (let p = 0; p < asset.pieceTextureId.length; p++) asset.pieceTextureId[p] = 1000000 + sprite.get(asset.pieceSpriteNames[p]); // B3: past 16 bits
  const sizes = asset.pieceSpriteNames.map((name) => asset.rectSprites[sprite.get(name)].rect.slice(2));
  return { asset, sizeOf: (p) => sizes[p] };
}

/** An Adobe shaped asset: uniform frames, no timing rows, off-grid positions, angles, scales and alphas. */
function uniformAsset() {
  const pieces = 9;
  const f32 = (f) => Float32Array.from({ length: pieces }, (_, p) => f(p));
  const rot = (p) => (p === 0 ? 0 : p * 0.41);
  return {
    clipFrameStart: Uint32Array.of(0, 3, 4),
    clipFrameCount: Uint16Array.of(3, 1, 0),
    clipFrameRate: Float32Array.of(24, 30, 24),
    clipBoundsMinX: Float32Array.of(-40, -10, 0),
    clipBoundsMinY: Float32Array.of(-90, -20, 0),
    clipBoundsMaxX: Float32Array.of(30, 10, 0),
    clipBoundsMaxY: Float32Array.of(4, 20, 0),
    framePieceStart: Uint32Array.of(0, 3, 0, 5),
    framePieceCount: Uint16Array.of(3, 2, 3, 4),
    pieceTextureId: Uint32Array.from({ length: pieces }, (_, p) => 0xfffff - p), // B3: the 20 bits' largest ids
    pieceX: f32((p) => (p === 0 ? -11.0625 : p * 3.3 - 11.07)),
    pieceY: f32((p) => (p === 0 ? -8 : -p * 5.9)),
    pieceRotC: f32((p) => Math.cos(rot(p))),
    pieceRotS: f32((p) => Math.sin(rot(p))),
    pieceScaleX: f32((p) => (p === 0 ? 1 : 1 + p * 0.07)),
    pieceScaleY: f32((p) => (p === 0 ? -1 : 1.1)),
    pieceAlpha: f32((p) => (p === 3 ? 0.3 : 1)),
    pieceAnchorX: f32((p) => 0.1 * p),
    pieceAnchorY: f32(() => 0.5),
  };
}

test('the fixture: every layer of every step is the CPU path\'s, compact where it is a quarter turn', async () => {
  const { asset, sizeOf } = await fixture();
  const { data, pieceClips, clips } = packAnimClips([0, 4], [4, 5], null, [null, asset]);
  assert.equal(pieceClips, asset.clipFrameCount.length);
  assert.deepEqual([...data.subarray(0, 8)], [0, clips, 2, pieceClips, 0, 4, 4, 5], 'the sheet clips stay where they were');
  const { checked, general } = checkAsset(data, asset, 0, sizeOf, 1e-3);
  assert.ok(checked > 20000);
  assert.ok(general > 0 && general < checked / 10, `the fixture has both forms (${general} general of ${checked})`);
});

test('two assets: global clips in id order; uniform clips, off-grid layers and alphas through side rows', async () => {
  const { asset: lpc, sizeOf } = await fixture();
  const uniform = uniformAsset();
  const assets = [null, uniform, null, lpc];
  const { base, clips } = pieceClipBases(assets);
  assert.deepEqual([...base], [-1, 0, -1, 3]);
  assert.equal(clips, 3 + lpc.clipFrameCount.length);
  const { data, rows } = packAnimClips([], [], null, assets);
  assert.equal(data.length, rows * ANIM_TABLE_TEXELS * 4);
  assert.deepEqual([...pieceClipMaxLayers(uniform)], [3, 4, 0]);
  const a = checkAsset(data, { ...uniform, clipFrameCount: Uint16Array.of(3, 1) }, 0, () => [20, 14], 1e-3);
  assert.ok(a.general > 0 && a.checked > a.general, 'its quarter turn stays compact');
  assert.equal(readLayer(data, 2, 0, true, 0), null, 'a clip with no frames draws nothing');
  checkAsset(data, lpc, 3, sizeOf, 1e-3);
});

test('no piece assets: the table is the sheet clips\' alone; ids past a record\'s 15 bits are left out', () => {
  const plain = packAnimClips([0, 4], [4, 5]);
  assert.deepEqual(packAnimClips([0, 4], [4, 5], null, [null]).data, plain.data);
  assert.deepEqual([plain.data[2], plain.data[3], plain.pieceClips], [0, 0, 0]);
  const wide = { ...uniformAsset(), clipFrameCount: new Uint16Array(ANIM_CLIP_MAX + 5) };
  assert.equal(packAnimClips([], [], null, [null, wide]).pieceClips, ANIM_CLIP_MAX + 1);
});

test('the table is rebuilt in place at the same size and keeps its clock', async () => {
  const { asset } = await fixture();
  let made = 0;
  const table = new AnimClipTable({ webgpu: true, makeBuffer: () => ({ id: ++made, update() {}, destroy() {} }) });
  table.setClips([0], [4], [null, asset]);
  assert.equal(made, 2, 'it grew');
  table.setNow(1234);
  table.setClips([0], [4], [null, asset]);
  assert.equal(made, 2);
  assert.equal(table.data[0], 1234);
  assert.equal(table.data[3], asset.clipFrameCount.length);
});
